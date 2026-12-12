import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Knex } from 'knex';

/**
 * R-068 工具片二 B：旧数据导入核心（前置主数据 / 物料 / 往来 / BOM / 期初库存 / 应收应付期初）。
 *
 * 这里是设计里「B 路线：直接写表 + 对账」的落点。模块不注册 HTTP 路由、不进
 * R-079 的写端点登记表：唯一入口是本机的 `.local/tools/hs-legacy/import.mjs`，
 * 由 root 在开发机上手跑。写库只发生在 `apply`，只写设计点名的表与列，且一个
 * 数据域一个事务；`plan` 不连库，`dry-run` 在事务里跑完再回滚。
 *
 * 期初成本按设计必填（`costAmount`），正数行缺成本整批挡下；应收应付期初落到
 * `receivable_recons` / `payable_recons` 的 confirmed + legacy 行。
 *
 * 报告与日志只回来源键（旧内部 id / 旧编号）、字段名、错误码与条数；客户名、
 * 联系人、电话、地址与金额一律不回。
 */

export const LEGACY_IMPORT_CORE_VERSION = 'r068-tools2-c-1';

export const LEGACY_IMPORT_DOMAINS = [
  'unit',
  'item_category',
  'warehouse',
  'value_map',
  'item',
  'customer',
  'supplier',
  'bom',
  'stock_opening',
  'receivable_opening',
  'payable_opening',
] as const;
export type LegacyDomain = (typeof LEGACY_IMPORT_DOMAINS)[number];

const DOMAIN_LABEL: Readonly<Record<LegacyDomain, string>> = {
  unit: '单位',
  item_category: '物品类目',
  warehouse: '仓库',
  value_map: '取值映射',
  item: '物料',
  customer: '客户',
  supplier: '供应商',
  bom: 'BOM',
  stock_opening: '期初库存',
  receivable_opening: '应收期初',
  payable_opening: '应付期初',
};

const TRIAL_SLUGS: Readonly<Record<LegacyDomain, readonly string[]>> = {
  // 前置主数据用模板目录名（`仓库` 是旧系统列表域，格式与模板不同，故意不复用）。
  unit: ['单位', 'unit'],
  item_category: ['物品类目', '类目', 'item_category'],
  warehouse: ['warehouses', 'warehouse'],
  value_map: ['取值映射', '值映射', 'value_map'],
  item: ['物品', 'item'],
  customer: ['客户', 'customer'],
  supplier: ['供应商', 'supplier'],
  bom: ['BOM', 'bom'],
  stock_opening: ['期初', '期初库存', '库存金额汇总表', 'stock_opening', 'opening'],
  receivable_opening: ['应收期初', '应收期初余额', 'receivable_opening'],
  payable_opening: ['应付期初', '应付期初余额', 'payable_opening'],
};

const SLUG_TO_DOMAIN: Readonly<Record<string, LegacyDomain>> = Object.fromEntries(
  LEGACY_IMPORT_DOMAINS.flatMap((domain) => TRIAL_SLUGS[domain].map((slug) => [slug, domain] as const)),
);

/** 每类要写的表；`plan` 按这个清单打印落点。 */
export const DOMAIN_TABLES: Readonly<Record<LegacyDomain, readonly string[]>> = {
  unit: ['units', 'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues'],
  item_category: ['item_categories', 'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues'],
  warehouse: ['warehouses', 'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues'],
  value_map: ['legacy_value_maps', 'legacy_import_batches', 'legacy_import_issues'],
  item: ['items', 'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues'],
  customer: [
    'business_entities', 'customers', 'contacts', 'customer_addresses', 'biz_dict_entries',
    'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues',
  ],
  supplier: [
    'business_entities', 'suppliers', 'contacts', 'biz_dict_entries',
    'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues',
  ],
  bom: ['boms', 'bom_lines', 'bom_operations', 'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues'],
  stock_opening: [
    'stock_docs', 'stock_doc_lines', 'stock_balances',
    'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues',
  ],
  receivable_opening: ['receivable_recons', 'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues'],
  payable_opening: ['payable_recons', 'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues'],
};

export type LegacyIssueCode =
  | 'LEGACY_REQUIRED_EMPTY'
  | 'LEGACY_VALUE_UNMAPPED'
  | 'LEGACY_VALUE_INVALID'
  | 'LEGACY_CODE_DUPLICATE'
  | 'LEGACY_CODE_TAKEN'
  | 'LEGACY_MAPPING_CONFLICT'
  | 'LEGACY_REF_NOT_FOUND'
  | 'LEGACY_OPTIONAL_REF_NOT_FOUND'
  | 'LEGACY_ENTITY_CONFLICT'
  | 'LEGACY_COLUMN_MISSING'
  | 'LEGACY_LIMIT_EXCEEDED'
  | 'LEGACY_EMPTY_OPENING'
  | 'LEGACY_ZERO_QTY_SKIPPED'
  | 'LEGACY_OPENING_COST_MISSING'
  | 'LEGACY_AUX_UNIT_INCOMPLETE'
  | 'LEGACY_DEFAULT_BOM_DUPLICATED'
  | 'LEGACY_BALANCE_EXISTS';

export interface LegacyIssue {
  readonly sourceKey: string;
  readonly field: string;
  readonly code: LegacyIssueCode;
  readonly message: string;
}

/** 挡住整批的码：设计验收第 2 条「一条错整批不入」。 */
const BLOCKING: ReadonlySet<LegacyIssueCode> = new Set<LegacyIssueCode>([
  'LEGACY_REQUIRED_EMPTY',
  'LEGACY_VALUE_UNMAPPED',
  'LEGACY_VALUE_INVALID',
  'LEGACY_CODE_DUPLICATE',
  'LEGACY_CODE_TAKEN',
  'LEGACY_MAPPING_CONFLICT',
  'LEGACY_REF_NOT_FOUND',
  'LEGACY_ENTITY_CONFLICT',
  'LEGACY_DEFAULT_BOM_DUPLICATED',
  'LEGACY_BALANCE_EXISTS',
  'LEGACY_EMPTY_OPENING',
  'LEGACY_OPENING_COST_MISSING',
]);

const MESSAGE: Readonly<Record<LegacyIssueCode, string>> = {
  LEGACY_REQUIRED_EMPTY: '必填字段为空或超长',
  LEGACY_VALUE_UNMAPPED: '取值在 legacy_value_maps 里映射不上',
  LEGACY_VALUE_INVALID: '取值不符合目标列约束',
  LEGACY_CODE_DUPLICATE: '同一批导出件里旧编号重复',
  LEGACY_CODE_TAKEN: '新表已有同编号的行，且对照表里没有它',
  LEGACY_MAPPING_CONFLICT: '同一来源键已映射到另一个新值',
  LEGACY_REF_NOT_FOUND: '引用的物料 / 仓库 / 单位 / 分类 / BOM / 往来单位对不上',
  LEGACY_OPTIONAL_REF_NOT_FOUND: '可选引用（销售员 / 采购员）没迁进来，留空',
  LEGACY_ENTITY_CONFLICT: '同一实体已挂着另一条客户 / 供应商档案',
  LEGACY_COLUMN_MISSING: '新系统没有对应列，值留在导出件',
  LEGACY_LIMIT_EXCEEDED: '超出目标列允许的条数，多余的留在导出件',
  LEGACY_EMPTY_OPENING: '同一冻结日的期初导出件为空；清空已有期初要显式放行',
  LEGACY_ZERO_QTY_SKIPPED: '数量为零的行已跳过',
  LEGACY_OPENING_COST_MISSING: '期初成本必填：缺成本的物料 / 仓库行不导入',
  LEGACY_AUX_UNIT_INCOMPLETE: '辅助单位与换算率必须成对',
  LEGACY_DEFAULT_BOM_DUPLICATED: '同一成品有多个默认 BOM',
  LEGACY_BALANCE_EXISTS: '该物料 / 仓库 / 批次已有结存行',
};

const UNCHECKED = '__unchecked__';

// ---------------------------------------------------------------------------
// 导出件读取
// ---------------------------------------------------------------------------

export interface LoadedDomain {
  readonly domain: LegacyDomain;
  readonly dir: string;
  readonly file: string;
  readonly sha256: string;
  readonly manifestSha256: string;
  /** 导出批次开始时间（旧数据的审计时间缺失时用它，不用迁移运行时间）。 */
  readonly startedAt: string | null;
  readonly rows: readonly LegacyRawRow[];
  readonly sourceKeyField: string | null;
}

export interface LoadedExport {
  readonly dir: string;
  readonly exportBatch: string;
  readonly generatedAt: string | null;
  readonly startedAt: string | null;
  readonly domains: readonly LoadedDomain[];
}

export type LegacyRawRow = Readonly<Record<string, unknown>>;

export interface LoadExportOptions {
  readonly dir: string;
  /** 设计里的全局清单；不传时按 trial-01 的「一域一目录」布局自动发现。 */
  readonly manifest?: string | null;
  /** 只读这几类；缺省读全部。 */
  readonly domains?: readonly string[];
}

interface CanonicalManifestEntry {
  readonly domain: string;
  readonly file: string;
  readonly sha256?: string;
  readonly rows?: number;
  readonly sourceKeyField?: string;
}

interface CanonicalManifest {
  readonly version?: number;
  readonly exportBatch?: string;
  readonly generatedAt?: string;
  readonly startedAt?: string;
  readonly domains: readonly CanonicalManifestEntry[];
}

interface TrialPage {
  readonly page?: number;
  readonly file: string;
  readonly rows?: number;
  readonly sha256?: string;
}

interface TrialManifest {
  readonly domain?: string;
  readonly slug?: string;
  readonly rowCount?: number;
  readonly startedAt?: string;
  readonly pages?: readonly TrialPage[];
  readonly response?: { readonly listKey?: string };
}

function sha256Of(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8')) as unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeDomain(raw: string): LegacyDomain | undefined {
  const direct = LEGACY_IMPORT_DOMAINS.find((domain) => domain === raw);
  if (direct !== undefined) return direct;
  return SLUG_TO_DOMAIN[raw.trim()];
}

function wantedDomains(options: LoadExportOptions): ReadonlySet<LegacyDomain> | null {
  if (options.domains === undefined || options.domains.length === 0) return null;
  const wanted = new Set<LegacyDomain>();
  for (const raw of options.domains) {
    const domain = normalizeDomain(raw);
    if (domain === undefined) {
      throw new Error(`不认识的域：${raw}（可选：${LEGACY_IMPORT_DOMAINS.join(' / ')}）`);
    }
    wanted.add(domain);
  }
  return wanted;
}

function ensureInside(dir: string, relative: string): string {
  const root = path.resolve(dir);
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`清单里的文件跑出了导出目录：${relative}`);
  }
  return target;
}

function parseCsv(source: string): LegacyRawRow[] {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows.filter((cells) => cells.some((cell) => cell.trim() !== ''));
  if (header === undefined) return [];
  const names = header.map((name) => name.trim());
  return body.map((cells) => {
    const record: Record<string, unknown> = {};
    names.forEach((name, index) => {
      if (name !== '') record[name] = cells[index] ?? '';
    });
    return record;
  });
}

function parseDomainFile(dir: string, file: string): { rows: LegacyRawRow[]; sha256: string } {
  const target = ensureInside(dir, file);
  const bytes = readFileSync(target);
  const sha256 = sha256Of(bytes);
  const text = bytes.toString('utf8');
  let rows: LegacyRawRow[];
  if (file.toLowerCase().endsWith('.json')) {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error(`${file} 必须是 JSON 数组（设计：一域一文件，JSON 数组或 UTF-8 CSV）`);
    }
    rows = parsed.map((row, index) => {
      if (!isRecord(row)) throw new Error(`${file} 第 ${index + 1} 行不是对象`);
      return row;
    });
  } else if (file.toLowerCase().endsWith('.csv')) {
    rows = parseCsv(text);
  } else {
    throw new Error(`${file} 不是 .json 或 .csv`);
  }
  return { rows, sha256 };
}

function loadCanonical(options: LoadExportOptions, manifest: CanonicalManifest): LoadedExport {
  const wanted = wantedDomains(options);
  const manifestSha256 = sha256Of(readFileSync(options.manifest as string));
  const startedAt = manifest.startedAt ?? manifest.generatedAt ?? null;
  const domains: LoadedDomain[] = [];
  for (const entry of manifest.domains) {
    const domain = normalizeDomain(entry.domain);
    if (domain === undefined) {
      throw new Error(`清单里的域不认识：${entry.domain}`);
    }
    if (wanted !== null && !wanted.has(domain)) continue;
    const { rows, sha256 } = parseDomainFile(options.dir, entry.file);
    if (entry.sha256 !== undefined && entry.sha256 !== sha256) {
      throw new Error(`${entry.file} 的 sha256 与清单不符（清单 ${entry.sha256}，实际 ${sha256}）`);
    }
    if (entry.rows !== undefined && entry.rows !== rows.length) {
      throw new Error(`${entry.file} 的行数与清单不符（清单 ${entry.rows}，实际 ${rows.length}）`);
    }
    domains.push({
      domain,
      dir: path.resolve(options.dir),
      file: entry.file,
      sha256,
      manifestSha256,
      startedAt,
      rows,
      sourceKeyField: entry.sourceKeyField ?? null,
    });
  }
  const missing = wanted === null ? [] : [...wanted].filter(
    (domain) => !domains.some((loaded) => loaded.domain === domain),
  );
  if (missing.length > 0) {
    throw new Error(`清单里缺少要求的域：${missing.join(' / ')}`);
  }
  return {
    dir: path.resolve(options.dir),
    exportBatch: manifest.exportBatch ?? path.basename(path.resolve(options.dir)),
    generatedAt: manifest.generatedAt ?? null,
    startedAt,
    domains,
  };
}

function loadTrialManifest(
  exportDir: string,
  manifestPath: string,
  wanted: ReadonlySet<LegacyDomain> | null,
): LoadedDomain[] {
  const parsed = readJson(manifestPath) as TrialManifest;
  const slug = parsed.domain ?? parsed.slug ?? path.basename(path.dirname(manifestPath));
  const domain = normalizeDomain(slug);
  if (domain === undefined) {
    throw new Error(`单域清单的域不认识：${slug}`);
  }
  if (wanted !== null && !wanted.has(domain)) return [];
  const domainDir = path.dirname(manifestPath);
  const manifestSha256 = sha256Of(readFileSync(manifestPath));
  const pages = parsed.pages ?? [];
  const listKey = parsed.response?.listKey ?? 'list';
  const rows: LegacyRawRow[] = [];
  const pageHashes: string[] = [];
  for (const page of pages) {
    const target = ensureInside(domainDir, page.file);
    const bytes = readFileSync(target);
    const sha256 = sha256Of(bytes);
    if (page.sha256 !== undefined && page.sha256 !== sha256) {
      throw new Error(`${page.file} 的 sha256 与清单不符`);
    }
    pageHashes.push(sha256);
    const body = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
    const list = body[listKey];
    if (!Array.isArray(list)) {
      throw new Error(`${page.file} 没有 ${listKey} 数组`);
    }
    if (page.rows !== undefined && page.rows !== list.length) {
      throw new Error(`${page.file} 的行数与清单不符`);
    }
    for (const row of list) {
      if (!isRecord(row)) throw new Error(`${page.file} 有非对象行`);
      rows.push(row);
    }
  }
  if (parsed.rowCount !== undefined && parsed.rowCount !== rows.length) {
    throw new Error(`${domain} 的行数与清单不符（清单 ${parsed.rowCount}，实际 ${rows.length}）`);
  }
  return [{
    domain,
    dir: exportDir,
    file: path.relative(exportDir, manifestPath),
    sha256: sha256Of(pageHashes.join('\n')),
    manifestSha256,
    startedAt: parsed.startedAt ?? null,
    rows,
    sourceKeyField: domain === 'stock_opening' || domain === 'bom' ? 'sourceKey' : 'id',
  }];
}

function loadTrialDirectory(options: LoadExportOptions): LoadedExport {
  const wanted = wantedDomains(options);
  const root = path.resolve(options.dir);
  const domains: LoadedDomain[] = [];
  for (const domain of LEGACY_IMPORT_DOMAINS) {
    if (wanted !== null && !wanted.has(domain)) continue;
    let loaded: LoadedDomain[] | null = null;
    for (const slug of TRIAL_SLUGS[domain]) {
      const manifestPath = path.join(root, slug, 'manifest.json');
      try {
        loaded = loadTrialManifest(root, manifestPath, new Set([domain]));
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
    }
    if (loaded !== null) domains.push(...loaded);
  }
  if (domains.length === 0) {
    throw new Error(`${root} 下没有可读的域（既不是设计清单，也不是 trial-01 布局）`);
  }
  const startedAt = domains
    .map((domain) => domain.startedAt)
    .filter((value): value is string => value !== null)
    .sort()[0] ?? null;
  return {
    dir: root,
    exportBatch: path.basename(root),
    generatedAt: null,
    startedAt,
    domains,
  };
}

/**
 * 读导出件并逐文件复核 sha256 与行数；不符直接停。
 * 两种布局：设计里的全局 `--manifest`（一域一文件），或 trial-01 的「一域一目录 + 页文件」。
 */
export function loadLegacyExport(options: LoadExportOptions): LoadedExport {
  if (options.manifest !== null && options.manifest !== undefined && options.manifest !== '') {
    const parsed: unknown = readJson(options.manifest);
    if (!isRecord(parsed)) throw new Error('清单不是 JSON 对象');
    if (Array.isArray(parsed.domains)) {
      return loadCanonical(options, parsed as unknown as CanonicalManifest);
    }
    if (Array.isArray(parsed.pages)) {
      const loaded = loadTrialManifest(
        path.resolve(options.dir),
        path.resolve(options.manifest),
        wantedDomains(options),
      );
      return {
        dir: path.resolve(options.dir),
        exportBatch: path.basename(path.resolve(options.dir)),
        generatedAt: null,
        startedAt: loaded[0]?.startedAt ?? null,
        domains: loaded,
      };
    }
    throw new Error('清单形状不认识：既没有 domains 也没有 pages');
  }
  return loadTrialDirectory(options);
}

// ---------------------------------------------------------------------------
// 行级映射
// ---------------------------------------------------------------------------

interface RowContext {
  readonly domain: LegacyDomain;
  readonly sourceKey: string;
  readonly issues: LegacyIssue[];
  blocked: boolean;
}

function newContext(domain: LegacyDomain, sourceKey: string, issues: LegacyIssue[]): RowContext {
  return { domain, sourceKey, issues, blocked: false };
}

function issue(context: RowContext, code: LegacyIssueCode, field: string): void {
  context.issues.push({ sourceKey: context.sourceKey, field, code, message: MESSAGE[code] });
  if (BLOCKING.has(code)) context.blocked = true;
}

function rawText(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean' || typeof raw === 'bigint') return String(raw);
  return null;
}

function hasValue(row: LegacyRawRow, keys: readonly string[]): boolean {
  return keys.some((key) => {
    const value = row[key];
    if (value === undefined || value === null) return false;
    if (typeof value === 'string') return value.trim() !== '';
    if (Array.isArray(value)) return value.length > 0;
    if (isRecord(value)) return Object.keys(value).length > 0;
    return true;
  });
}

function columnMissing(
  context: RowContext,
  row: LegacyRawRow,
  keys: readonly string[],
  field: string,
): void {
  if (hasValue(row, keys)) issue(context, 'LEGACY_COLUMN_MISSING', field);
}

function text(
  context: RowContext,
  raw: unknown,
  field: string,
  max: number,
  options: { readonly required?: boolean; readonly singleLine?: boolean } = {},
): string | null {
  if (raw === undefined || raw === null) {
    if (options.required === true) issue(context, 'LEGACY_REQUIRED_EMPTY', field);
    return null;
  }
  let value = rawText(raw)?.trim() ?? '';
  if (options.singleLine === true) value = value.replace(/\s+/gu, ' ');
  if (value === '') {
    if (options.required === true) issue(context, 'LEGACY_REQUIRED_EMPTY', field);
    return null;
  }
  if (value.length > max) {
    issue(context, 'LEGACY_REQUIRED_EMPTY', field);
    return null;
  }
  return value;
}

function number(
  context: RowContext,
  raw: unknown,
  field: string,
  options: { readonly min?: number; readonly max?: number; readonly integer?: boolean } = {},
): number | null {
  const rawValue = rawText(raw);
  if (raw === undefined || raw === null) return null;
  if (rawValue === null) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return null;
  }
  if (rawValue.trim() === '') return null;
  const value = Number(rawValue);
  if (!Number.isFinite(value)) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return null;
  }
  if (options.integer === true && !Number.isInteger(value)) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return null;
  }
  if (options.min !== undefined && value < options.min) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return null;
  }
  if (options.max !== undefined && value > options.max) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return null;
  }
  return Math.round(value * 10_000) / 10_000;
}

function boolish(raw: unknown): boolean | null {
  const value = rawText(raw);
  if (value === 'true' || value === '1' || value === '是') return true;
  if (value === 'false' || value === '0' || value === '否') return false;
  return null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/u;

/** 本地时区的 YYYY-MM-DD；导出批 startedAt 是 ISO 时刻，按本机时区切日。 */
function localDateOf(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function localDateFrom(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : localDateOf(parsed);
}

function dateOnly(context: RowContext, raw: unknown, field: string, fallback: string): string {
  const rawValue = rawText(raw);
  if (rawValue === null) {
    if (raw !== undefined && raw !== null) issue(context, 'LEGACY_VALUE_INVALID', field);
    return fallback;
  }
  if (rawValue.trim() === '') return fallback;
  if (/^\d{10,13}$/u.test(rawValue)) {
    const millis = Number(rawValue) < 10_000_000_000 ? Number(rawValue) * 1000 : Number(rawValue);
    const value = new Date(millis);
    if (Number.isNaN(value.getTime())) {
      issue(context, 'LEGACY_VALUE_INVALID', field);
      return fallback;
    }
    return localDateOf(value);
  }
  const value = rawValue.trim().slice(0, 10);
  if (!DATE.test(value)) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return fallback;
  }
  return value;
}

function timestamp(context: RowContext, raw: unknown, field: string, fallback: Date): Date {
  const rawValue = rawText(raw);
  if (rawValue === null) {
    if (raw !== undefined && raw !== null) issue(context, 'LEGACY_VALUE_INVALID', field);
    return fallback;
  }
  if (rawValue.trim() === '') return fallback;
  if (/^\d{10,13}$/u.test(rawValue)) {
    const millis = Number(rawValue) < 10_000_000_000 ? Number(rawValue) * 1000 : Number(rawValue);
    const value = new Date(millis);
    if (Number.isNaN(value.getTime())) {
      issue(context, 'LEGACY_VALUE_INVALID', field);
      return fallback;
    }
    return value;
  }
  const value = new Date(rawValue);
  if (Number.isNaN(value.getTime())) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return fallback;
  }
  return value;
}

function legacyKeyOf(
  domain: LegacyDomain,
  row: LegacyRawRow,
  sourceKeyField: string | null,
): string | null {
  const explicit = sourceKeyField === null ? null : rawText(row[sourceKeyField]);
  if (explicit !== null && explicit.trim() !== '') {
    return explicit.trim();
  }
  const id = rawText(row.id);
  if (id !== null && id.trim() !== '') {
    return id.trim();
  }
  const fallbackField = domain === 'item'
    ? 'code'
    : domain === 'customer'
      ? 'customerNo'
      : domain === 'supplier'
        ? 'code'
        : domain === 'bom'
          ? 'bomNo'
          : 'sourceKey';
  const fallback = rawText(row[fallbackField]);
  if (fallback !== null && fallback.trim() !== '') {
    return fallback.trim();
  }
  return null;
}

// ---------------------------------------------------------------------------
// 数据库查询辅助
// ---------------------------------------------------------------------------

interface RefItem {
  readonly id: string;
  readonly code: string;
  readonly status: string;
}

interface RefWarehouse {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
}

async function mappedId(db: Knex, domain: string, legacyKey: string): Promise<string | null> {
  const row = await db('legacy_code_mappings')
    .where({ domain, legacy_key: legacyKey })
    .first<{ new_id: string | null }>('new_id');
  return row?.new_id ?? null;
}

async function mappedRow(
  db: Knex,
  domain: string,
  legacyKey: string,
): Promise<{ new_code: string | null; new_id: string | null } | undefined> {
  return await db('legacy_code_mappings')
    .where({ domain, legacy_key: legacyKey })
    .first<{ new_code: string | null; new_id: string | null }>('new_code', 'new_id');
}

async function resolveItem(db: Knex, key: string): Promise<RefItem | undefined> {
  const mapped = await mappedId(db, 'item', key);
  if (mapped !== null) {
    return await db('items').where({ id: mapped }).first<RefItem>('id', 'code', 'status');
  }
  return await db('items').where({ code: key }).first<RefItem>('id', 'code', 'status');
}

async function resolveWarehouse(db: Knex, key: string): Promise<RefWarehouse | undefined> {
  const mapped = await mappedId(db, 'warehouse', key);
  if (mapped !== null) {
    return await db('warehouses').where({ id: mapped }).first<RefWarehouse>('id', 'code', 'name', 'status');
  }
  return await db('warehouses')
    .where({ code: key })
    .orWhere({ name: key })
    .first<RefWarehouse>('id', 'code', 'name', 'status');
}

async function resolvePartnerId(
  db: Knex,
  side: 'customer' | 'supplier',
  key: string,
): Promise<string | null> {
  const mapped = await mappedId(db, side, key);
  if (mapped !== null) {
    const found = await db(side === 'customer' ? 'customers' : 'suppliers').where({ id: mapped }).first<{ id: string }>('id');
    if (found !== undefined) return found.id;
  }
  const direct = await db(side === 'customer' ? 'customers' : 'suppliers')
    .where({ code: key })
    .first<{ id: string }>('id');
  return direct?.id ?? null;
}

function normalizedStatus(
  context: RowContext,
  raw: unknown,
  field: string,
  fallback: string,
): string {
  const value = rawText(raw)?.trim() ?? '';
  if (value === '') return fallback;
  if (value === 'active' || value === 'inactive') return value;
  issue(context, 'LEGACY_VALUE_INVALID', field);
  return fallback;
}

async function resolveUnitCode(db: Knex, legacyUnit: string): Promise<string | null> {
  const mapped = await db('legacy_value_maps')
    .where({ map_type: 'unit', legacy_value: legacyUnit })
    .first<{ new_value: string | null }>('new_value');
  const code = mapped?.new_value ?? '';
  if (code === '') return null;
  const unit = await db('units').where({ code }).first<{ code: string }>('code');
  return unit === undefined ? null : code;
}

async function resolveCurrency(db: Knex, legacyValue: string): Promise<string | null> {
  const row = await db('legacy_value_maps')
    .where({ map_type: 'currency', legacy_value: legacyValue })
    .first<{ new_value: string | null }>('new_value');
  const code = row?.new_value ?? null;
  return code === null || code === '' ? null : code;
}

async function entityByName(db: Knex, name: string): Promise<{ id: string } | undefined> {
  return await db('business_entities')
    .whereNull('unified_credit_code')
    .where({ name })
    .orderBy('id')
    .first<{ id: string }>('id');
}

async function entityByTaxId(db: Knex, taxId: string): Promise<{ id: string } | undefined> {
  return await db('business_entities')
    .where({ unified_credit_code: taxId })
    .first<{ id: string }>('id');
}

function stableDictCode(dictType: string, legacyValue: string, attempt = 0): string {
  const hash = createHash('sha256')
    .update(`${dictType}\u0000${legacyValue}\u0000${attempt}`)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();
  return `LG${hash}`;
}

async function planDict(
  planner: DictPlanner,
  dictType: string,
  rawValue: string | null,
): Promise<DictPlan | null> {
  if (rawValue === null || rawValue.trim() === '') return null;
  const legacyValue = rawValue.trim();
  const cacheKey = `${dictType}\u0000${legacyValue}`;
  const cached = planner.cache.get(cacheKey);
  if (cached !== undefined) return cached;

  let code: string | null = null;
  if (planner.db !== null) {
    const byName = await planner.db('biz_dict_entries')
      .where({ dict_type: dictType, name: legacyValue, status: 'active' })
      .first<{ code: string }>('code');
    if (byName !== undefined) code = byName.code;
    if (code === null) {
      const mapped = await planner.db('legacy_value_maps')
        .where({ map_type: `biz_dict:${dictType}`, legacy_value: legacyValue })
        .first<{ new_value: string | null }>('new_value');
      const mappedCode = mapped?.new_value ?? null;
      if (mappedCode !== null) {
        const exists = await planner.db('biz_dict_entries')
          .where({ dict_type: dictType, code: mappedCode, status: 'active' })
          .first<{ id: string }>('id');
        if (exists !== undefined) code = mappedCode;
      }
    }
  }
  if (code === null) {
    let attempt = 0;
    code = stableDictCode(dictType, legacyValue, attempt);
    if (planner.db !== null) {
      for (;;) {
        const clash = await planner.db('biz_dict_entries')
          .where({ dict_type: dictType, code })
          .first<{ name: string }>('name');
        if (clash === undefined || clash.name === legacyValue) break;
        attempt += 1;
        code = stableDictCode(dictType, legacyValue, attempt);
      }
    }
  }
  const plan: DictPlan = { dictType, legacyValue, name: legacyValue, code };
  planner.cache.set(cacheKey, plan);
  return plan;
}

async function ensureDictPlan(
  db: Knex,
  plan: DictPlan,
  actorId: string,
  now: Date,
): Promise<string> {
  const existing = await db('biz_dict_entries')
    .where({ dict_type: plan.dictType, code: plan.code })
    .first<{ id: string }>('id');
  let id = existing?.id;
  if (id === undefined) {
    id = randomUUID();
    await db('biz_dict_entries').insert({
      id,
      dict_type: plan.dictType,
      code: plan.code,
      name: plan.name,
      is_default: false,
      sort: 0,
      status: 'active',
      created_by_id: actorId,
      created_at: now,
      updated_at: now,
    });
  }
  await db('legacy_value_maps').insert({
    id: randomUUID(),
    map_type: `biz_dict:${plan.dictType}`,
    legacy_value: plan.legacyValue,
    new_value: plan.code,
    note: null,
  }).onConflict(['map_type', 'legacy_value']).merge(['new_value']);
  return id;
}


// ---------------------------------------------------------------------------
// 计划结构
// ---------------------------------------------------------------------------

interface ItemPlan {
  readonly kind: 'item';
  readonly sourceKey: string;
  readonly legacyKey: string;
  readonly id: string;
  readonly code: string;
  readonly values: Record<string, unknown>;
  readonly hidden: boolean;
}

interface EntityPlan {
  readonly id: string;
  readonly name: string;
  readonly unifiedCreditCode: string | null;
  readonly registeredAddress: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly exists: boolean;
}

interface ContactPlan {
  readonly id: string;
  readonly legacyKey: string;
  readonly ownerType: 'customer' | 'supplier';
  readonly ownerId: string;
  readonly name: string;
  readonly title: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly socialMediaType: string | null;
  readonly socialAccount: string | null;
  readonly department: string | null;
  readonly decisionRole: string | null;
  readonly isPrimary: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface AddressPlan {
  readonly id: string;
  readonly legacyKey: string;
  readonly customerId: string;
  readonly address: string;
  readonly isDefault: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface DictPlan {
  readonly dictType: string;
  readonly legacyValue: string;
  readonly name: string;
  readonly code: string;
}

interface DictPlanner {
  readonly db: Knex | null;
  readonly cache: Map<string, DictPlan>;
}

interface GroupPlan {
  readonly dictType: string;
  readonly legacyKey: string;
  readonly code: string;
  readonly name: string;
}

interface PartnerPlan {
  readonly kind: 'customer' | 'supplier';
  readonly sourceKey: string;
  readonly legacyKey: string;
  readonly id: string;
  readonly code: string;
  readonly entity: EntityPlan;
  readonly values: Record<string, unknown>;
  readonly contact: ContactPlan | null;
  readonly addresses: readonly AddressPlan[];
  readonly group: GroupPlan | null;
  /** 本行要落 / 复用的字典项与 legacy_value_maps。 */
  readonly dicts: readonly DictPlan[];
}

interface BomLinePlan {
  readonly id: string;
  readonly lineNo: number;
  readonly itemId: string;
  readonly qty: number;
  readonly lossRate: number;
  readonly childBomId: string | null;
  readonly legacyKey: string;
}

interface BomOperationPlan {
  readonly id: string;
  readonly stepNo: number;
  readonly operationCode: string;
  readonly name: string;
  readonly unitWorkload: number | null;
  readonly workCenterId: string | null;
  readonly ownerUserId: string | null;
  readonly unitPrice: number | null;
  readonly note: string | null;
  readonly sourceKey: string;
}

interface BomPlan {
  readonly kind: 'bom';
  readonly sourceKey: string;
  readonly legacyKey: string;
  readonly id: string;
  readonly docNo: string;
  readonly values: Record<string, unknown>;
  lines: readonly BomLinePlan[];
  readonly operations: readonly BomOperationPlan[];
}

interface OpeningRowPlan {
  readonly id: string;
  readonly sourceKey: string;
  readonly legacyKey: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly qty: number;
  /** R068-08 未答前的写入通道：给定成本值就落 opening_cost，不猜来源口径。 */
  readonly openingCost: number | null;
  readonly openingCostCurrency: string | null;
  /** 同一冻结日的期初单里已有这一行：本次是更新数量，不是新建。 */
  readonly update: boolean;
}

interface OpeningPlan {
  readonly kind: 'stock_opening';
  readonly docId: string;
  readonly doc: Record<string, unknown>;
  readonly rows: readonly OpeningRowPlan[];
  /** 同一冻结日的 OPENING-YYYYMMDD 期初单已经存在，本次并进去。 */
  readonly existingDoc: boolean;
  /** 新导出件里已消失的旧行：删行、余额清零。 */
  readonly remove: readonly { readonly itemId: string; readonly warehouseId: string }[];
}

/** 前置主数据四类（单位 / 类目 / 仓库 / 取值映射）的公共形状：create=false 表示只补对照表。 */
interface UnitPlan {
  readonly kind: 'unit';
  readonly sourceKey: string;
  readonly legacyKey: string;
  readonly code: string;
  readonly name: string;
  readonly decimals: number;
  readonly status: string;
  readonly create: boolean;
}

interface CategoryPlan {
  readonly kind: 'item_category';
  readonly sourceKey: string;
  readonly legacyKey: string;
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly parentCode: string | null;
  parentId: string | null;
  readonly sort: number;
  readonly status: string;
  readonly create: boolean;
}

interface WarehousePlan {
  readonly kind: 'warehouse';
  readonly sourceKey: string;
  readonly legacyKey: string;
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
  readonly note: string;
  readonly create: boolean;
}

interface ValueMapPlan {
  readonly kind: 'value_map';
  readonly sourceKey: string;
  readonly mapType: string;
  readonly legacyValue: string;
  readonly newValue: string;
  readonly note: string | null;
  readonly create: boolean;
}

interface ReconOpeningRowPlan {
  readonly sourceKey: string;
  readonly legacyKey: string;
  readonly id: string;
  readonly docNo: string;
  readonly partnerId: string;
  readonly periodAmount: number;
  /** false = 同一冻结日同一往来单位已有期初单，本次只改期间金额。 */
  readonly create: boolean;
}

interface ReconOpeningPlan {
  readonly kind: 'receivable_opening' | 'payable_opening';
  readonly rows: readonly ReconOpeningRowPlan[];
  /** 新导出件里已消失的往来单位：删掉该冻结日的期初对账单与对照表。 */
  readonly remove: readonly { readonly id: string; readonly legacyKey: string }[];
  /** 同一冻结日已有期初单（空导出件保护用）。 */
  readonly existingCount: number;
}

type DomainPlan =
  | UnitPlan
  | CategoryPlan
  | WarehousePlan
  | ValueMapPlan
  | ItemPlan
  | PartnerPlan
  | BomPlan
  | OpeningPlan
  | ReconOpeningPlan;

interface DomainResult {
  readonly domain: LegacyDomain;
  readonly readRows: number;
  readonly plans: readonly DomainPlan[];
  readonly issues: readonly LegacyIssue[];
  readonly errorCount: number;
  readonly hiddenKeys: readonly string[];
  /** 对照表里已有映射、本次不碰的来源键（续跑跳过）。 */
  readonly mappedKeys: readonly string[];
}

interface PrepareContext {
  readonly db: Knex | null;
  readonly actorId: string;
  readonly now: Date;
  readonly batchStartedAt: Date;
  readonly frozenDate: string;
  readonly batchDate: string;
  readonly exportBatch: string;
  readonly allowEmptyOpening: boolean;
}

function resultOf(
  domain: LegacyDomain,
  readRows: number,
  plans: readonly DomainPlan[],
  issues: readonly LegacyIssue[],
  hiddenKeys: readonly string[] = [],
): DomainResult {
  return {
    domain,
    readRows,
    plans,
    issues,
    errorCount: issues.filter((entry) => BLOCKING.has(entry.code)).length,
    hiddenKeys,
    mappedKeys: [],
  };
}

// ---------------------------------------------------------------------------
// 物料
// ---------------------------------------------------------------------------

async function prepareItems(
  context: PrepareContext,
  rows: readonly LegacyRawRow[],
  sourceKeyField: string | null,
): Promise<DomainResult> {
  const issues: LegacyIssue[] = [];
  const plans: ItemPlan[] = [];
  const hiddenKeys: string[] = [];
  const mappedKeys: string[] = [];
  const seenCodes = new Set<string>();

  for (const row of rows) {
    const legacyKey = legacyKeyOf('item', row, sourceKeyField);
    if (legacyKey === null) {
      issues.push({ sourceKey: '', field: 'id', code: 'LEGACY_REQUIRED_EMPTY', message: MESSAGE.LEGACY_REQUIRED_EMPTY });
      continue;
    }
    if (context.db !== null && (await mappedId(context.db, 'item', legacyKey)) !== null) {
      mappedKeys.push(legacyKey);
      continue;
    }
    const rowContext = newContext('item', legacyKey, issues);
    const code = text(rowContext, row.code, 'code', 64, { required: true });
    const name = text(rowContext, row.name, 'name', 128, { required: true });
    const spec = text(rowContext, row.description ?? row.descItem, 'spec', 128, { singleLine: true });
    const englishName = text(rowContext, row.nameEn, 'englishName', 128);
    const barcode = text(rowContext, row.proBarCode, 'barcode', 64);
    const brand = text(rowContext, row.brand, 'brand', 64);
    const manufacturerModel = text(rowContext, row.produceModel, 'manufacturerModel', 128);
    const note = text(rowContext, row.remarks, 'note', 10_000);
    const categoryCode = text(rowContext, row.categoryCode, 'categoryCode', 32);
    const legacyUnit = text(rowContext, row.unit, 'unit', 128, { required: true });
    const basePurchasePrice = number(rowContext, row.orderPrice, 'basePurchasePrice', { min: 0 });
    const baseSalesPrice = number(rowContext, row.salePrice, 'baseSalesPrice', { min: 0 });
    const stockMin = number(rowContext, row.stockMin ?? row.stock_min, 'stockMin', { min: 0 });
    const stockMax = number(rowContext, row.stockMax ?? row.stock_max, 'stockMax', { min: 0 });
    if (stockMin !== null && stockMax !== null && stockMin > stockMax) {
      issue(rowContext, 'LEGACY_VALUE_INVALID', 'stockMax');
    }
    const auxUnitRaw = text(rowContext, row.auxUnitCode ?? row.auxUnit, 'auxUnitCode', 16);
    const unitRatio = number(rowContext, row.unitRatio ?? row.unit_ratio, 'unitRatio', { min: 0 });
    const purchaseLeadDays = number(
      rowContext,
      row.purchaseLeadDays ?? row.purchase_lead_days ?? row.leadTimeDays,
      'purchaseLeadDays',
      { integer: true, min: 0 },
    );
    const hidden = boolish(row.diasbleFlag) === true;
    const auxUnitFlag = boolish(row.unitFlag);

    let unitCode: string | null = null;
    if (legacyUnit !== null) {
      if (context.db === null) {
        unitCode = UNCHECKED;
      } else {
        unitCode = await resolveUnitCode(context.db, legacyUnit);
        if (unitCode === null) issue(rowContext, 'LEGACY_VALUE_UNMAPPED', 'unit');
      }
    }

    if (categoryCode !== null && context.db !== null) {
      const found = await context.db('item_categories').where({ code: categoryCode }).first<{ code: string }>('code');
      if (found === undefined) issue(rowContext, 'LEGACY_REF_NOT_FOUND', 'categoryCode');
    }

    let auxUnitCode: string | null = null;
    if (auxUnitRaw !== null && unitRatio === null) {
      issue(rowContext, 'LEGACY_AUX_UNIT_INCOMPLETE', 'unitRatio');
    } else if (auxUnitRaw === null && unitRatio !== null) {
      issue(rowContext, 'LEGACY_AUX_UNIT_INCOMPLETE', 'auxUnitCode');
    } else if (auxUnitRaw !== null && unitRatio !== null) {
      if (context.db === null) {
        auxUnitCode = UNCHECKED;
      } else {
        auxUnitCode = await resolveUnitCode(context.db, auxUnitRaw);
        if (auxUnitCode === null) issue(rowContext, 'LEGACY_VALUE_UNMAPPED', 'auxUnitCode');
      }
    }
    if (auxUnitFlag === true && auxUnitRaw === null) {
      issue(rowContext, 'LEGACY_AUX_UNIT_INCOMPLETE', 'unitFlag');
    }
    if (boolish(row.expirationFlag) === true) issue(rowContext, 'LEGACY_COLUMN_MISSING', 'expirationFlag');
    if (Number(row.attachmentCount ?? 0) > 0) issue(rowContext, 'LEGACY_COLUMN_MISSING', 'attachmentCount');
    columnMissing(rowContext, row, ['batchNo', 'shelfLifeDays', 'expiryDays', 'warnDays'], 'batchExpiry');
    columnMissing(rowContext, row, ['multiPrice', 'priceLevels'], 'multiPrice');
    columnMissing(rowContext, row, ['images', 'imageUrls'], 'images');

    if (code !== null) {
      if (seenCodes.has(code)) {
        issue(rowContext, 'LEGACY_CODE_DUPLICATE', 'code');
      } else {
        seenCodes.add(code);
        if (context.db !== null) {
          const taken = await context.db('items').where({ code }).first<{ id: string }>('id');
          if (taken !== undefined) issue(rowContext, 'LEGACY_CODE_TAKEN', 'code');
        }
      }
    }

    if (rowContext.blocked || code === null || name === null || unitCode === null) continue;
    if (hidden) hiddenKeys.push(legacyKey);

    const createdAt = timestamp(rowContext, row.addedTime, 'addedTime', context.batchStartedAt);
    const updatedAt = timestamp(rowContext, row.updatedTime, 'updatedTime', context.batchStartedAt);
    plans.push({
      kind: 'item',
      sourceKey: legacyKey,
      legacyKey,
      id: randomUUID(),
      code,
      hidden,
      values: {
        code,
        name,
        spec,
        item_type: 'material',
        category_code: categoryCode,
        unit_code: unitCode,
        status: hidden ? 'inactive' : 'active',
        legacy_code: null,
        note,
        created_by_id: context.actorId,
        created_at: createdAt,
        updated_at: updatedAt,
        english_name: englishName,
        stock_min: stockMin,
        stock_max: stockMax,
        base_purchase_price: basePurchasePrice,
        base_sales_price: baseSalesPrice,
        barcode,
        brand,
        manufacturer_model: manufacturerModel,
        aux_unit_code: auxUnitCode,
        unit_ratio: unitRatio,
        purchase_lead_days: purchaseLeadDays,
        inspection_required: false,
      },
    });
  }

  return { ...resultOf('item', rows.length, plans, issues, hiddenKeys), mappedKeys };
}

// ---------------------------------------------------------------------------
// 客户 / 供应商
// ---------------------------------------------------------------------------

interface EntityCache {
  readonly byKey: Map<string, EntityPlan>;
  readonly used: Set<string>;
}

async function planEntity(
  context: PrepareContext,
  cache: EntityCache,
  rowContext: RowContext,
  name: string,
  taxId: string | null,
  registeredAddress: string | null,
  row: LegacyRawRow,
): Promise<EntityPlan> {
  const key = taxId === null ? `name:${name}` : `tax:${taxId}`;
  let entity = cache.byKey.get(key);
  if (entity === undefined) {
    if (context.db !== null) {
      const found = taxId === null
        ? await entityByName(context.db, name)
        : await entityByTaxId(context.db, taxId);
      if (found !== undefined) {
        entity = {
          id: String(found.id),
          name,
          unifiedCreditCode: taxId,
          registeredAddress,
          createdAt: context.now,
          updatedAt: context.now,
          exists: true,
        };
      }
    }
    if (entity === undefined) {
      entity = {
        id: randomUUID(),
        name,
        unifiedCreditCode: taxId,
        registeredAddress,
        createdAt: timestamp(rowContext, row.addedTime, 'addedTime', context.batchStartedAt),
        updatedAt: timestamp(rowContext, row.updatedTime, 'updatedTime', context.batchStartedAt),
        exists: false,
      };
    }
    cache.byKey.set(key, entity);
  }
  if (cache.used.has(entity.id)) issue(rowContext, 'LEGACY_ENTITY_CONFLICT', 'entityId');
  cache.used.add(entity.id);
  return entity;
}

function normalizeCustomField(
  value: unknown,
  fallbackName: string,
): { name: string; value: string } | null {
  if (isRecord(value)) {
    const name = typeof value.name === 'string' ? value.name.trim() : '';
    const textValue = typeof value.value === 'string' ? value.value : null;
    if (name !== '' && textValue !== null) return { name, value: textValue };
    return null;
  }
  if (typeof value === 'string') return { name: fallbackName, value };
  if (typeof value === 'number' || typeof value === 'boolean') {
    return { name: fallbackName, value: String(value) };
  }
  return null;
}

function customFieldsOf(row: LegacyRawRow): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  const push = (value: unknown, fallbackName: string): void => {
    if (Array.isArray(value)) {
      for (const entry of value) {
        const normalized = normalizeCustomField(entry, fallbackName);
        if (normalized !== null) out.push(normalized);
      }
      return;
    }
    if (isRecord(value)) {
      if (typeof value.name === 'string' && typeof value.value === 'string') {
        out.push({ name: value.name, value: value.value });
        return;
      }
      for (const [key, entry] of Object.entries(value)) {
        const normalized = normalizeCustomField(entry, key);
        if (normalized !== null) out.push(normalized);
      }
      return;
    }
    const normalized = normalizeCustomField(value, fallbackName);
    if (normalized !== null) out.push(normalized);
  };

  if (Array.isArray(row.customFields)) {
    push(row.customFields, 'customFields');
  } else if (hasValue(row, ['customFields'])) {
    push(row.customFields, 'customFields');
  }
  const keys = [
    'property_value', 'propertyValue',
    'property_value1', 'property_value2', 'property_value3', 'property_value4', 'property_value5',
    'propertyValue1', 'propertyValue2', 'propertyValue3', 'propertyValue4', 'propertyValue5',
  ];
  for (const key of keys) {
    if (!hasValue(row, [key])) continue;
    const raw = row[key];
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try {
          push(JSON.parse(trimmed) as unknown, key);
          continue;
        } catch { /* 当普通文本 */ }
      }
    }
    push(raw, key);
  }
  return out;
}

async function preparePartners(
  context: PrepareContext,
  rows: readonly LegacyRawRow[],
  sourceKeyField: string | null,
  kind: 'customer' | 'supplier',
): Promise<DomainResult> {
  const issues: LegacyIssue[] = [];
  const plans: PartnerPlan[] = [];
  const mappedKeys: string[] = [];
  const seenCodes = new Set<string>();
  const dictType = kind === 'customer' ? 'customer_group' : 'supplier_group';
  const codeField = kind === 'customer' ? 'customerNo' : 'code';
  const nameField = kind === 'customer' ? 'customerName' : 'name';
  const cache: EntityCache = { byKey: new Map(), used: new Set() };
  const planner: DictPlanner = { db: context.db, cache: new Map() };

  for (const row of rows) {
    const legacyKey = legacyKeyOf(kind, row, sourceKeyField);
    if (legacyKey === null) {
      issues.push({ sourceKey: '', field: 'id', code: 'LEGACY_REQUIRED_EMPTY', message: MESSAGE.LEGACY_REQUIRED_EMPTY });
      continue;
    }
    if (context.db !== null && (await mappedId(context.db, kind, legacyKey)) !== null) {
      mappedKeys.push(legacyKey);
      continue;
    }
    const rowContext = newContext(kind, legacyKey, issues);
    const code = text(rowContext, row[codeField], 'code', 32, { required: true });
    const name = text(rowContext, row[nameField], 'name', 128, { required: true });
    const registeredAddress = text(rowContext, row.registeredAddress, 'registeredAddress', 512);
    const licenseNo = text(rowContext, row.licenseNo, 'unifiedCreditCode', 64);
    const payeeAccountNo = kind === 'supplier'
      ? text(rowContext, row.payeeAccountNo ?? row.payee_account_no ?? row.accountNo, 'payeeAccountNo', 64)
      : null;
    const payeeBankName = kind === 'supplier'
      ? text(rowContext, row.payeeBankName ?? row.payee_bank_name ?? row.bankName, 'payeeBankName', 128)
      : null;
    const payeeBankCode = kind === 'supplier'
      ? text(rowContext, row.payeeBankCode ?? row.payee_bank_code ?? row.bankCode, 'payeeBankCode', 32)
      : null;

    if (code !== null) {
      if (seenCodes.has(code)) {
        issue(rowContext, 'LEGACY_CODE_DUPLICATE', 'code');
      } else {
        seenCodes.add(code);
        if (context.db !== null) {
          const table = kind === 'customer' ? 'customers' : 'suppliers';
          const taken = await context.db(table).where({ code }).first<{ id: string }>('id');
          if (taken !== undefined) issue(rowContext, 'LEGACY_CODE_TAKEN', 'code');
        }
      }
    }

    const dicts: DictPlan[] = [];
    const dictCodeFor = async (dictType: string, value: string | null): Promise<string | null> => {
      const plan = await planDict(planner, dictType, value);
      if (plan !== null) dicts.push(plan);
      return plan?.code ?? null;
    };

    const tradeTypeText = kind === 'customer' ? text(rowContext, row.tradeType, 'tradeType', 32) : null;
    const alias = kind === 'customer' ? text(rowContext, row.nameAlias, 'alias', 128) : null;
    const website = kind === 'customer' ? text(rowContext, row.website, 'website', 255) : null;
    const sourceCodeText = kind === 'customer'
      ? text(rowContext, row.sourceCode ?? row.customerSource, 'sourceCode', 32)
      : null;
    const levelCodeText = kind === 'customer'
      ? text(rowContext, row.levelCode ?? row.customerLevel, 'levelCode', 32)
      : null;
    const sizeCodeText = kind === 'customer'
      ? text(rowContext, row.sizeCode ?? row.companyScale ?? row.companySize, 'sizeCode', 32)
      : null;
    const legalPerson = kind === 'customer' ? text(rowContext, row.legalPerson, 'legalPerson', 128) : null;
    const followUpStatusText = kind === 'customer'
      ? text(rowContext, row.followStatus, 'followStatus', 32)
      : null;
    const tradeType = await dictCodeFor('trade_type', tradeTypeText);
    const sourceCode = await dictCodeFor('customer_source', sourceCodeText);
    const levelCode = await dictCodeFor('customer_level', levelCodeText);
    const sizeCode = await dictCodeFor('company_scale', sizeCodeText);
    const followUpStatusCode = await dictCodeFor('follow_up_status', followUpStatusText);

    let tagCodes: readonly string[] | null = null;
    if (kind === 'customer' && Array.isArray(row.labels)) {
      const codes: string[] = [];
      for (const label of row.labels) {
        const labelText = text(rowContext, label, 'labels', 32);
        if (labelText === null) continue;
        const codeValue = await dictCodeFor('customer_tag', labelText);
        if (codeValue !== null) codes.push(codeValue);
      }
      tagCodes = codes;
    } else if (kind === 'customer' && hasValue(row, ['labels'])) {
      issue(rowContext, 'LEGACY_VALUE_INVALID', 'labels');
    }

    let customFields: readonly { name: string; value: string }[] | null = null;
    if (kind === 'customer') {
      const fields = customFieldsOf(row);
      if (fields.length > 10) issue(rowContext, 'LEGACY_LIMIT_EXCEEDED', 'customFields');
      customFields = fields.slice(0, 10);
      if (customFields.length === 0) customFields = null;
    }

    // 客户复刻列与供应商税率 / 法人列：能落的列直接落，没有列的进 issues。
    if (kind === 'customer') {
      if (Number(row.contactRecord ?? 0) > 0) {
        issue(rowContext, 'LEGACY_COLUMN_MISSING', 'contactRecord');
      }
    } else {
      const taxRate = text(rowContext, row.propertyValue1 ?? row.property_value1, 'taxRate', 16);
      if (taxRate !== null) issue(rowContext, 'LEGACY_COLUMN_MISSING', 'taxRate');
      if (text(rowContext, row.legalRepresentative, 'legalRepresentative', 128) !== null) {
        issue(rowContext, 'LEGACY_COLUMN_MISSING', 'legalRepresentative');
      }
      if (boolish(row.disableFlag) === true) {
        issue(rowContext, 'LEGACY_VALUE_UNMAPPED', 'disableFlag');
      }
      columnMissing(rowContext, row, ['mallAuth', 'mallAccess'], 'mallAccess');
    }

    let entity: EntityPlan | null = null;
    if (name !== null) {
      entity = await planEntity(context, cache, rowContext, name, licenseNo, registeredAddress, row);
    }

    let group: GroupPlan | null = null;
    const groupName = text(rowContext, row.groupName, 'groupName', 64);
    if (groupName !== null) {
      const groupId = rawText(row.groupId);
      const groupKey = groupId === null || groupId.trim() === '' ? groupName : groupId.trim();
      const groupDict = await planDict(planner, dictType, groupName);
      if (groupDict !== null) {
        dicts.push(groupDict);
        group = { dictType, legacyKey: groupKey, code: groupDict.code, name: groupName };
      }
    }

    const socialMediaText = text(rowContext, row.socialMediaType, 'socialMediaType', 32);
    const socialMediaType = await dictCodeFor('social_media_type', socialMediaText);
    const decisionRoleText = text(rowContext, row.decisionRole, 'decisionRole', 32);
    const decisionRole = await dictCodeFor('decision_role', decisionRoleText);
    const contactMethodText = text(rowContext, row.contactMethod ?? row.contact_method, 'contactMethod', 32);
    const contactMethodCode = await dictCodeFor('contact_method', contactMethodText);
    if (contactMethodCode !== null) issue(rowContext, 'LEGACY_COLUMN_MISSING', 'contactMethod');

    let contact: ContactPlan | null = null;
    const contactName = text(rowContext, row.contacterName, 'contacterName', 128);
    if (contactName !== null) {
      contact = {
        id: randomUUID(),
        legacyKey: `${legacyKey}#contact:1`,
        ownerType: kind,
        ownerId: entity?.id ?? '',
        name: contactName,
        title: kind === 'supplier' ? text(rowContext, row.contacterTitle, 'contacterTitle', 128) : null,
        phone: text(rowContext, kind === 'customer' ? row.telNo : row.mobile, 'phone', 64),
        email: kind === 'supplier' ? text(rowContext, row.email, 'email', 254) : null,
        socialMediaType,
        socialAccount: text(rowContext, row.socialAccount, 'socialAccount', 128),
        department: text(rowContext, row.department ?? row.contactDepartment, 'department', 128),
        decisionRole,
        isPrimary: true,
        createdAt: timestamp(rowContext, row.addedTime, 'addedTime', context.batchStartedAt),
        updatedAt: timestamp(rowContext, row.updatedTime, 'updatedTime', context.batchStartedAt),
      };
    }

    const addresses: AddressPlan[] = [];
    if (kind === 'customer') {
      const address = text(rowContext, row.address ?? row.firstAddressStr, 'address', 512);
      if (address !== null) {
        addresses.push({
          id: randomUUID(),
          legacyKey: `${legacyKey}#address:1`,
          customerId: entity?.id ?? '',
          address,
          isDefault: true,
          createdAt: timestamp(rowContext, row.addedTime, 'addedTime', context.batchStartedAt),
          updatedAt: timestamp(rowContext, row.updatedTime, 'updatedTime', context.batchStartedAt),
        });
      }
    }

    // 销售员 / 采购员只有名称：按 employee 对照表查，查不到进 issues 不猜（设计 C12 / S10）。
    let personId: string | null = null;
    const personName = kind === 'customer'
      ? text(rowContext, row.employeeName, 'salesperson', 128)
      : text(rowContext, row.buyerName ?? row.buyer, 'buyer', 128);
    if (personName !== null) {
      if (context.db === null) {
        personId = UNCHECKED;
      } else {
        personId = await mappedId(context.db, 'employee', personName);
        if (personId === null) {
          issue(
            rowContext,
            'LEGACY_OPTIONAL_REF_NOT_FOUND',
            kind === 'customer' ? 'salesperson' : 'buyer',
          );
        }
      }
    }

    if (rowContext.blocked || code === null || name === null || entity === null) continue;

    // 同一实体只能挂一条客户 / 供应商档案（uq_customers_entity / uq_suppliers_entity）。
    if (context.db !== null) {
      const table = kind === 'customer' ? 'customers' : 'suppliers';
      const occupied = await context.db(table).where({ entity_id: entity.id }).first<{ id: string }>('id');
      if (occupied !== undefined) issue(rowContext, 'LEGACY_ENTITY_CONFLICT', 'entityId');
      if (rowContext.blocked) continue;
    }

    const createdAt = timestamp(rowContext, row.addedTime, 'addedTime', context.batchStartedAt);
    const updatedAt = timestamp(rowContext, row.updatedTime, 'updatedTime', context.batchStartedAt);
    const note = text(rowContext, row.remarks, 'note', 2000);
    const values: Record<string, unknown> = kind === 'customer'
      ? {
          id: entity.id,
          entity_id: entity.id,
          code,
          customer_group_code: group?.code ?? null,
          salesperson_user_id: personId,
          note,
          primary_contact_id: contact?.id ?? null,
          trade_type: tradeType,
          alias,
          website,
          source_code: sourceCode,
          level_code: levelCode,
          size_code: sizeCode,
          tag_codes: tagCodes === null ? null : JSON.stringify(tagCodes),
          legal_person: legalPerson,
          follow_up_status_code: followUpStatusCode,
          custom_fields: customFields === null ? null : JSON.stringify(customFields),
          created_by_id: context.actorId,
          created_at: createdAt,
          updated_at: updatedAt,
        }
      : {
          id: entity.id,
          entity_id: entity.id,
          code,
          supplier_group_code: group?.code ?? null,
          buyer_user_id: personId,
          payee_account_no: payeeAccountNo,
          payee_bank_name: payeeBankName,
          payee_bank_code: payeeBankCode,
          note,
          status: 'active',
          primary_contact_id: contact?.id ?? null,
          created_by_id: context.actorId,
          created_at: createdAt,
          updated_at: updatedAt,
        };

    plans.push({
      kind,
      sourceKey: legacyKey,
      legacyKey,
      id: entity.id,
      code,
      entity,
      values,
      contact,
      addresses,
      group,
      dicts,
    });
  }

  return { ...resultOf(kind, rows.length, plans, issues), mappedKeys };
}

// ---------------------------------------------------------------------------
// BOM
// ---------------------------------------------------------------------------

function bomLinesOf(row: LegacyRawRow): readonly LegacyRawRow[] {
  const lines = row.lines ?? row.bomLines ?? row.items;
  if (!Array.isArray(lines)) return [];
  return lines.filter(isRecord);
}

async function prepareBoms(
  context: PrepareContext,
  rows: readonly LegacyRawRow[],
  sourceKeyField: string | null,
): Promise<DomainResult> {
  const issues: LegacyIssue[] = [];
  const plans: BomPlan[] = [];
  const mappedKeys: string[] = [];
  const seenDocNo = new Set<string>();
  const defaultByProduct = new Set<string>();
  const lineChildKeys = new Map<string, string | null>();

  for (const row of rows) {
    const legacyKey = legacyKeyOf('bom', row, sourceKeyField);
    if (legacyKey === null) {
      issues.push({ sourceKey: '', field: 'id', code: 'LEGACY_REQUIRED_EMPTY', message: MESSAGE.LEGACY_REQUIRED_EMPTY });
      continue;
    }
    if (context.db !== null && (await mappedId(context.db, 'bom', legacyKey)) !== null) {
      mappedKeys.push(legacyKey);
      continue;
    }
    const rowContext = newContext('bom', legacyKey, issues);
    const docNo = text(rowContext, row.bomNo ?? row.docNo, 'docNo', 32, { required: true });
    const version = text(rowContext, row.version, 'version', 16, { required: true });
    const productKey = text(
      rowContext,
      row.productCode ?? row.productId ?? row.itemCode,
      'productCode',
      128,
      { required: true },
    );
    const dailyOutput = number(rowContext, row.dailyOutput, 'dailyOutput', { min: 0 });
    const isDefaultRaw = rawText(row.isDefault);
    const isDefault = boolish(row.isDefault);
    if (isDefault === null) {
      issue(
        rowContext,
        isDefaultRaw === null || isDefaultRaw.trim() === ''
          ? 'LEGACY_REQUIRED_EMPTY'
          : 'LEGACY_VALUE_INVALID',
        'isDefault',
      );
    }
    const effectiveFrom = dateOnly(
      rowContext,
      row.createdAt ?? row.effectiveFrom,
      'effectiveFrom',
      context.batchDate,
    );

    if (docNo !== null) {
      if (seenDocNo.has(docNo)) issue(rowContext, 'LEGACY_CODE_DUPLICATE', 'docNo');
      else seenDocNo.add(docNo);
      if (context.db !== null) {
        const taken = await context.db('boms').where({ doc_no: docNo }).first<{ id: string }>('id');
        if (taken !== undefined) issue(rowContext, 'LEGACY_CODE_TAKEN', 'docNo');
      }
    }

    let productId: string | null = null;
    if (productKey !== null) {
      if (context.db === null) {
        productId = UNCHECKED;
      } else {
        const item = await resolveItem(context.db, productKey);
        if (item === undefined) issue(rowContext, 'LEGACY_REF_NOT_FOUND', 'productCode');
        else productId = item.id;
      }
    }

    if (isDefault === true && productKey !== null) {
      if (defaultByProduct.has(productKey)) {
        issue(rowContext, 'LEGACY_DEFAULT_BOM_DUPLICATED', 'isDefault');
      } else {
        defaultByProduct.add(productKey);
      }
      if (context.db !== null && productId !== null) {
        const existing = await context.db('boms')
          .where({ product_id: productId, is_default: true, status: 'active' })
          .first<{ id: string }>('id');
        if (existing !== undefined) issue(rowContext, 'LEGACY_DEFAULT_BOM_DUPLICATED', 'isDefault');
      }
    }

    const rawLines = bomLinesOf(row);
    if (rawLines.length === 0) issue(rowContext, 'LEGACY_REQUIRED_EMPTY', 'lines');
    const lines: BomLinePlan[] = [];
    for (const [index, line] of rawLines.entries()) {
      const lineSourceKey = rawText(line.sourceKey);
      const lineKey = lineSourceKey === null || lineSourceKey === ''
        ? `${legacyKey}#${index + 1}`
        : lineSourceKey;
      const lineContext = newContext('bom', lineKey, issues);
      columnMissing(lineContext, line, ['brand', 'manufacturerModel', 'purchasePrice', 'basePurchasePrice'], 'lineAttributes');
      const itemKey = text(
        lineContext,
        line.itemCode ?? line.itemId ?? line.code,
        'itemCode',
        128,
        { required: true },
      );
      const rawQty = rawText(line.qty);
      if (rawQty === null || rawQty.trim() === '') {
        issue(lineContext, 'LEGACY_REQUIRED_EMPTY', 'qty');
      }
      const qty = number(lineContext, line.qty, 'qty', { min: 0 });
      const lossRate = number(
        lineContext,
        line.lossRate ?? line.loss_rate,
        'lossRate',
        { min: 0, max: 1 },
      );
      const lineNo = number(
        lineContext,
        line.lineNo ?? line.line_no,
        'lineNo',
        { integer: true, min: 0 },
      );
      const childRaw = rawText(line.childBomNo ?? line.childBomId ?? line.childBom);
      lineChildKeys.set(lineKey, childRaw === null || childRaw.trim() === '' ? null : childRaw.trim());
      let itemId: string | null = null;
      if (itemKey !== null) {
        if (context.db === null) {
          itemId = UNCHECKED;
        } else {
          const item = await resolveItem(context.db, itemKey);
          if (item === undefined) issue(lineContext, 'LEGACY_REF_NOT_FOUND', 'itemCode');
          else itemId = item.id;
        }
      }
      if (lineContext.blocked || itemId === null || qty === null) continue;
      lines.push({
        id: randomUUID(),
        lineNo: lineNo ?? index + 1,
        itemId,
        qty,
        lossRate: lossRate ?? 0,
        childBomId: null,
        legacyKey: lineKey,
      });
    }

    if (rowContext.blocked || docNo === null || version === null || productId === null) continue;
    const createdAt = timestamp(rowContext, row.createdAt, 'createdAt', context.batchStartedAt);
    const rawOperations = row.operations ?? row.bomOperations;
    const operations: BomOperationPlan[] = [];
    if (rawOperations !== undefined && rawOperations !== null) {
      const list = Array.isArray(rawOperations)
        ? rawOperations
        : typeof rawOperations === 'string'
          ? (() => { try { const parsed = JSON.parse(rawOperations) as unknown; return Array.isArray(parsed) ? parsed : null; } catch { return null; } })()
          : null;
      if (list === null) {
        issue(rowContext, 'LEGACY_VALUE_INVALID', 'operations');
      } else {
        for (const [index, rawOperation] of list.entries()) {
          if (!isRecord(rawOperation)) {
            issue(rowContext, 'LEGACY_VALUE_INVALID', 'operations');
            continue;
          }
          const sourceKeyRaw = rawText(rawOperation.sourceKey);
          const opKey = sourceKeyRaw === null || sourceKeyRaw.trim() === ''
            ? `${legacyKey}#op:${index + 1}`
            : sourceKeyRaw.trim();
          const opContext = newContext('bom', opKey, issues);
          const stepRaw = rawText(rawOperation.stepNo ?? rawOperation.step_no ?? rawOperation.orderNo);
          if (stepRaw === null || stepRaw.trim() === '') issue(opContext, 'LEGACY_REQUIRED_EMPTY', 'stepNo');
          const stepNo = number(opContext, rawOperation.stepNo ?? rawOperation.step_no ?? rawOperation.orderNo, 'stepNo', { integer: true, min: 0 });
          const operationCode = text(opContext, rawOperation.operationCode ?? rawOperation.opCode ?? rawOperation.code, 'operationCode', 64, { required: true });
          const name = text(opContext, rawOperation.name ?? rawOperation.operationName, 'name', 128, { required: true });
          const unitWorkload = number(opContext, rawOperation.unitWorkload ?? rawOperation.workload, 'unitWorkload', { min: 0 });
          const unitPrice = number(opContext, rawOperation.unitPrice ?? rawOperation.price, 'unitPrice', { min: 0 });
          const note = text(opContext, rawOperation.note ?? rawOperation.remark, 'note', 500);
          const workCenterKey = text(opContext, rawOperation.workCenterCode ?? rawOperation.workCenter, 'workCenterCode', 128);
          const ownerName = text(opContext, rawOperation.ownerName ?? rawOperation.owner, 'ownerName', 128);
          let workCenterId: string | null = null;
          if (workCenterKey !== null) {
            if (context.db === null) workCenterId = UNCHECKED;
            else {
              workCenterId = await mappedId(context.db, 'work_center', workCenterKey);
              if (workCenterId === null) {
                const found = await context.db('work_centers').where({ code: workCenterKey }).first<{ id: string }>('id');
                if (found !== undefined) workCenterId = found.id;
                else issue(opContext, 'LEGACY_OPTIONAL_REF_NOT_FOUND', 'workCenterCode');
              }
            }
          }
          let ownerUserId: string | null = null;
          if (ownerName !== null) {
            if (context.db === null) ownerUserId = UNCHECKED;
            else {
              ownerUserId = await mappedId(context.db, 'employee', ownerName);
              if (ownerUserId === null) issue(opContext, 'LEGACY_OPTIONAL_REF_NOT_FOUND', 'ownerName');
            }
          }
          if (opContext.blocked || stepNo === null || operationCode === null || name === null) continue;
          operations.push({
            id: randomUUID(),
            stepNo,
            operationCode,
            name,
            unitWorkload,
            workCenterId,
            ownerUserId,
            unitPrice,
            note,
            sourceKey: opKey,
          });
        }
      }
    }
    plans.push({
      kind: 'bom',
      sourceKey: legacyKey,
      legacyKey,
      id: randomUUID(),
      docNo,
      operations,
      values: {
        doc_no: docNo,
        version,
        product_id: productId,
        is_default: isDefault === true,
        effective_from: effectiveFrom,
        effective_to: null,
        daily_output: dailyOutput,
        status: 'active',
        remark: '',
        created_by_id: context.actorId,
        created_at: createdAt,
        updated_at: createdAt,
      },
      lines,
    });
  }

  // 子 BOM 第二遍：先有全部 BOM 头，再按 docNo -> 新 id 还原（设计 B12）。
  const byDocNo = new Map(plans.map((plan) => [plan.docNo, plan] as const));
  for (const plan of plans) {
    const resolved: BomLinePlan[] = [];
    for (const line of plan.lines) {
      const childKey = lineChildKeys.get(line.legacyKey) ?? null;
      if (childKey === null || childKey === '') {
        resolved.push(line);
        continue;
      }
      const child = byDocNo.get(childKey);
      if (child !== undefined) {
        resolved.push({ ...line, childBomId: child.id });
        continue;
      }
      let childId: string | null;
      if (context.db !== null) {
        childId = await mappedId(context.db, 'bom', childKey);
        if (childId === null) {
          const found = await context.db('boms').where({ doc_no: childKey }).first<{ id: string }>('id');
          if (found !== undefined) childId = found.id;
        }
      } else {
        childId = UNCHECKED;
      }
      if (childId === null) {
        issues.push({
          sourceKey: line.legacyKey,
          field: 'childBomNo',
          code: 'LEGACY_REF_NOT_FOUND',
          message: MESSAGE.LEGACY_REF_NOT_FOUND,
        });
        continue;
      }
      resolved.push({ ...line, childBomId: childId });
    }
    plan.lines = resolved;
  }

  return { ...resultOf('bom', rows.length, plans, issues), mappedKeys };
}

// ---------------------------------------------------------------------------
// 前置主数据：单位 / 物品类目 / 仓库 / 取值映射
// ---------------------------------------------------------------------------

/**
 * 设计里 `legacy_value_maps.map_type` 的七类 + `biz_dict:<dictType>`。
 * 字典类型清单与 `providers/biz-dict.ts` 的 `BIZ_DICT_TYPES` 一致；
 * `tests/server/legacy-prereq-recon-opening.test.ts` 用真实字典类型逐类验证，
 * 新增类型时那条测试会先红。
 */
const BIZ_DICT_TYPES_FOR_MAP = [
  'project',
  'settlement',
  'supplier_group',
  'customer_group',
  'income_type',
  'expense_type',
  'invoice_type',
  'tax_rate',
  'fund_account',
  'bom_group',
  'customer_source',
  'company_scale',
  'customer_tag',
  'social_media_type',
  'decision_role',
  'contact_method',
  'drawing_type',
  'document_type',
  'payment_method',
  'purchase_payer',
  'sales_party',
  'reimbursement_type',
  'trade_type',
  'customer_level',
  'follow_up_status',
  'delivery_address',
  'quality_item',
  'quality_checklist',
  'seal_type',
  'quotation_method',
  'logistics_company',
  'delivery_method',
  'trade_terms',
] as const;

const VALUE_MAP_TYPES = new Set<string>([
  'order_status', 'stock_status', 'finance_status', 'unit', 'tax_rate', 'currency', 'doc_reason',
  ...BIZ_DICT_TYPES_FOR_MAP.map((type) => `biz_dict:${type}`),
]);

function rowKey(row: LegacyRawRow, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = rawText(row[key])?.trim() ?? '';
    if (value !== '') return value;
  }
  return null;
}

function planIssue(
  issues: LegacyIssue[],
  sourceKey: string,
  field: string,
  code: LegacyIssueCode,
): void {
  issues.push({ sourceKey, field, code, message: MESSAGE[code] });
}

async function prepareUnits(
  context: PrepareContext,
  rows: readonly LegacyRawRow[],
): Promise<DomainResult> {
  const issues: LegacyIssue[] = [];
  const plans: UnitPlan[] = [];
  const mappedKeys: string[] = [];
  const seenCode = new Set<string>();
  const seenLegacy = new Set<string>();

  for (const row of rows) {
    const sourceKey = rowKey(row, ['sourceKey', 'legacyValue', 'legacy_value', 'code']);
    if (sourceKey === null) {
      planIssue(issues, '', 'sourceKey', 'LEGACY_REQUIRED_EMPTY');
      continue;
    }
    const rowContext = newContext('unit', sourceKey, issues);
    const code = text(rowContext, row.code, 'code', 16, { required: true });
    const name = text(rowContext, row.name ?? row.unitName, 'name', 64, { required: true });
    const legacyValue = text(
      rowContext,
      row.legacyValue ?? row.legacy_value ?? code,
      'legacyValue',
      128,
      { required: true },
    );
    const decimals = number(rowContext, row.decimals, 'decimals', { integer: true, min: 0 }) ?? 3;
    const status = normalizedStatus(rowContext, row.status, 'status', 'active');

    if (code !== null) {
      if (seenCode.has(code)) planIssue(issues, sourceKey, 'code', 'LEGACY_CODE_DUPLICATE');
      else seenCode.add(code);
    }
    if (legacyValue !== null) {
      if (seenLegacy.has(legacyValue)) {
        planIssue(issues, sourceKey, 'legacyValue', 'LEGACY_CODE_DUPLICATE');
      } else {
        seenLegacy.add(legacyValue);
      }
    }

    let create = true;
    if (context.db !== null && code !== null && legacyValue !== null) {
      const valueMap = await context.db('legacy_value_maps')
        .where({ map_type: 'unit', legacy_value: legacyValue })
        .first<{ new_value: string | null }>('new_value');
      if (valueMap !== undefined && valueMap.new_value !== code) {
        planIssue(issues, sourceKey, 'legacyValue', 'LEGACY_MAPPING_CONFLICT');
      }
      const mapping = await mappedRow(context.db, 'unit', legacyValue);
      if (mapping !== undefined) {
        if (mapping.new_code !== code) {
          planIssue(issues, sourceKey, 'legacyValue', 'LEGACY_MAPPING_CONFLICT');
        } else {
          mappedKeys.push(legacyValue);
          continue;
        }
      }
      if (mapping === undefined) {
        const existing = await context.db('units').where({ code }).first<{ code: string }>('code');
        if (existing !== undefined) create = false;
      }
    }

    if (rowContext.blocked || code === null || name === null || legacyValue === null) continue;
    plans.push({ kind: 'unit', sourceKey, legacyKey: legacyValue, code, name, decimals, status, create });
  }

  return { ...resultOf('unit', rows.length, plans, issues), mappedKeys };
}

async function prepareCategories(
  context: PrepareContext,
  rows: readonly LegacyRawRow[],
): Promise<DomainResult> {
  const issues: LegacyIssue[] = [];
  const mappedKeys: string[] = [];
  const seenCode = new Set<string>();
  const seenLegacy = new Set<string>();
  let plans: CategoryPlan[] = [];

  for (const row of rows) {
    const sourceKey = rowKey(row, ['sourceKey', 'legacyKey', 'code']);
    if (sourceKey === null) {
      planIssue(issues, '', 'sourceKey', 'LEGACY_REQUIRED_EMPTY');
      continue;
    }
    const rowContext = newContext('item_category', sourceKey, issues);
    const code = text(rowContext, row.code, 'code', 32, { required: true });
    const name = text(rowContext, row.name ?? row.categoryName, 'name', 64, { required: true });
    const legacyKey = rowKey(row, ['sourceKey', 'legacyKey']) ?? code;
    const parentCode = text(rowContext, row.parentCode ?? row.parent, 'parentCode', 32);
    const sort = number(rowContext, row.sort, 'sort', { integer: true, min: 0 }) ?? 0;
    const status = normalizedStatus(rowContext, row.status, 'status', 'active');

    if (code !== null) {
      if (seenCode.has(code)) planIssue(issues, sourceKey, 'code', 'LEGACY_CODE_DUPLICATE');
      else seenCode.add(code);
    }
    if (legacyKey !== null) {
      if (seenLegacy.has(legacyKey)) {
        planIssue(issues, sourceKey, 'legacyKey', 'LEGACY_CODE_DUPLICATE');
      } else {
        seenLegacy.add(legacyKey);
      }
    }

    let create = true;
    if (context.db !== null && code !== null && legacyKey !== null) {
      const mapping = await mappedRow(context.db, 'item_category', legacyKey);
      if (mapping !== undefined) {
        if (mapping.new_code !== code) {
          planIssue(issues, sourceKey, 'legacyKey', 'LEGACY_MAPPING_CONFLICT');
        } else {
          mappedKeys.push(legacyKey);
          continue;
        }
      }
      if (mapping === undefined) {
        const existing = await context.db('item_categories').where({ code }).first<{ id: string }>('id');
        if (existing !== undefined) create = false;
      }
    }

    if (rowContext.blocked || code === null || name === null || legacyKey === null) continue;
    plans.push({
      kind: 'item_category',
      sourceKey,
      legacyKey,
      id: randomUUID(),
      code,
      name,
      parentCode,
      parentId: null,
      sort,
      status,
      create,
    });
  }

  // 父级第二遍：先在同批里找，再查库；父级不存在的行整行挡下。
  const byCode = new Map(plans.map((plan) => [plan.code, plan] as const));
  const blocked = new Set<string>();
  for (const plan of plans) {
    if (plan.parentCode === null) continue;
    if (plan.parentCode === plan.code) {
      planIssue(issues, plan.sourceKey, 'parentCode', 'LEGACY_VALUE_INVALID');
      blocked.add(plan.code);
      continue;
    }
    const parent = byCode.get(plan.parentCode);
    if (parent !== undefined) {
      plan.parentId = parent.id;
      continue;
    }
    if (context.db === null) {
      plan.parentId = UNCHECKED;
      continue;
    }
    const found = await context.db('item_categories')
      .where({ code: plan.parentCode })
      .first<{ id: string }>('id');
    if (found === undefined) {
      planIssue(issues, plan.sourceKey, 'parentCode', 'LEGACY_REF_NOT_FOUND');
      blocked.add(plan.code);
    } else {
      plan.parentId = found.id;
    }
  }

  // 环检测：只可能落在同批的父子链里。
  for (const plan of plans) {
    if (blocked.has(plan.code)) continue;
    const path: string[] = [];
    let current: CategoryPlan | undefined = plan;
    while (current !== undefined && current.parentCode !== null && byCode.has(current.parentCode)) {
      if (path.includes(current.code)) {
        for (const code of path.slice(path.indexOf(current.code))) {
          blocked.add(code);
          planIssue(issues, byCode.get(code)?.sourceKey ?? code, 'parentCode', 'LEGACY_VALUE_INVALID');
        }
        break;
      }
      path.push(current.code);
      current = byCode.get(current.parentCode);
    }
  }

  // 父级被挡下的子级一起挡下，避免只写半棵树。
  let propagated = true;
  while (propagated) {
    propagated = false;
    for (const plan of plans) {
      if (blocked.has(plan.code) || plan.parentCode === null) continue;
      const parent = byCode.get(plan.parentCode);
      if (parent !== undefined && blocked.has(parent.code)) {
        blocked.add(plan.code);
        planIssue(issues, plan.sourceKey, 'parentCode', 'LEGACY_REF_NOT_FOUND');
        propagated = true;
      }
    }
  }
  plans = plans.filter((plan) => !blocked.has(plan.code));

  return { ...resultOf('item_category', rows.length, plans, issues), mappedKeys };
}

async function prepareWarehouses(
  context: PrepareContext,
  rows: readonly LegacyRawRow[],
): Promise<DomainResult> {
  const issues: LegacyIssue[] = [];
  const plans: WarehousePlan[] = [];
  const mappedKeys: string[] = [];
  const seenCode = new Set<string>();
  const seenLegacy = new Set<string>();

  for (const row of rows) {
    const sourceKey = rowKey(row, ['sourceKey', 'legacyKey', 'code', 'name']);
    if (sourceKey === null) {
      planIssue(issues, '', 'sourceKey', 'LEGACY_REQUIRED_EMPTY');
      continue;
    }
    const rowContext = newContext('warehouse', sourceKey, issues);
    const code = text(rowContext, row.code, 'code', 32, { required: true });
    const name = text(rowContext, row.name ?? row.warehouseName, 'name', 128, { required: true });
    const legacyKey = rowKey(row, ['sourceKey', 'legacyKey']) ?? code ?? name;
    const status = normalizedStatus(rowContext, row.status, 'status', 'active');
    const note = text(rowContext, row.note ?? row.remarks, 'note', 500) ?? '';

    if (code !== null) {
      if (seenCode.has(code)) planIssue(issues, sourceKey, 'code', 'LEGACY_CODE_DUPLICATE');
      else seenCode.add(code);
    }
    if (legacyKey !== null) {
      if (seenLegacy.has(legacyKey)) {
        planIssue(issues, sourceKey, 'legacyKey', 'LEGACY_CODE_DUPLICATE');
      } else {
        seenLegacy.add(legacyKey);
      }
    }

    let create = true;
    if (context.db !== null && code !== null && legacyKey !== null) {
      const mapping = await mappedRow(context.db, 'warehouse', legacyKey);
      if (mapping !== undefined) {
        if (mapping.new_code !== code) {
          planIssue(issues, sourceKey, 'legacyKey', 'LEGACY_MAPPING_CONFLICT');
        } else {
          mappedKeys.push(legacyKey);
          continue;
        }
      }
      if (mapping === undefined) {
        const existing = await context.db('warehouses').where({ code }).first<{ id: string }>('id');
        if (existing !== undefined) create = false;
      }
    }

    if (rowContext.blocked || code === null || name === null || legacyKey === null) continue;
    plans.push({
      kind: 'warehouse',
      sourceKey,
      legacyKey,
      id: randomUUID(),
      code,
      name,
      status,
      note,
      create,
    });
  }

  return { ...resultOf('warehouse', rows.length, plans, issues), mappedKeys };
}

async function prepareValueMaps(
  context: PrepareContext,
  rows: readonly LegacyRawRow[],
): Promise<DomainResult> {
  const issues: LegacyIssue[] = [];
  const plans: ValueMapPlan[] = [];
  const mappedKeys: string[] = [];
  const seen = new Set<string>();

  for (const [index, row] of rows.entries()) {
    const sourceKey = rowKey(row, ['sourceKey', 'mapType', 'legacyValue'])
      ?? `${rawText(row.mapType) ?? ''}:${rawText(row.legacyValue) ?? ''}:${index + 1}`;
    const rowContext = newContext('value_map', sourceKey, issues);
    const mapType = text(rowContext, row.mapType ?? row.map_type, 'mapType', 32, { required: true });
    const legacyValue = text(
      rowContext,
      row.legacyValue ?? row.legacy_value,
      'legacyValue',
      128,
      { required: true },
    );
    const newValue = text(rowContext, row.newValue ?? row.new_value, 'newValue', 128, { required: true });
    const note = text(rowContext, row.note, 'note', 500);
    if (mapType !== null && !VALUE_MAP_TYPES.has(mapType)) {
      planIssue(issues, sourceKey, 'mapType', 'LEGACY_VALUE_INVALID');
    }
    const key = mapType === null || legacyValue === null ? null : `${mapType}\u0000${legacyValue}`;
    if (key !== null) {
      if (seen.has(key)) planIssue(issues, sourceKey, 'legacyValue', 'LEGACY_CODE_DUPLICATE');
      else seen.add(key);
    }

    const create = true;
    if (context.db !== null && mapType !== null && legacyValue !== null) {
      const existing = await context.db('legacy_value_maps')
        .where({ map_type: mapType, legacy_value: legacyValue })
        .first<{ new_value: string | null }>('new_value');
      if (existing !== undefined) {
        if (existing.new_value !== newValue) {
          planIssue(issues, sourceKey, 'legacyValue', 'LEGACY_MAPPING_CONFLICT');
        } else {
          mappedKeys.push(sourceKey);
          continue;
        }
      }
    }

    if (rowContext.blocked || mapType === null || legacyValue === null || newValue === null) continue;
    plans.push({ kind: 'value_map', sourceKey, mapType, legacyValue, newValue, note, create });
  }

  return { ...resultOf('value_map', rows.length, plans, issues), mappedKeys };
}

// ---------------------------------------------------------------------------
// 应收 / 应付期初
// ---------------------------------------------------------------------------

function reconDocNo(
  side: 'receivable' | 'payable',
  frozenDate: string,
  legacyKey: string,
): string {
  const prefix = side === 'receivable' ? 'AROPEN' : 'APOPEN';
  const hash = createHash('sha256').update(legacyKey).digest('hex').slice(0, 8).toUpperCase();
  return `${prefix}-${frozenDate.replaceAll('-', '')}-${hash}`;
}

async function prepareReconOpening(
  context: PrepareContext,
  rows: readonly LegacyRawRow[],
  domain: 'receivable_opening' | 'payable_opening',
): Promise<DomainResult> {
  const side = domain === 'receivable_opening' ? 'receivable' : 'payable';
  const table = side === 'receivable' ? 'receivable_recons' : 'payable_recons';
  const partnerDomain = side === 'receivable' ? 'customer' : 'supplier';
  const issues: LegacyIssue[] = [];
  const plans: ReconOpeningRowPlan[] = [];
  const mappedKeys: string[] = [];
  const seen = new Set<string>();
  const prefix = `opening:${side}:${context.frozenDate}:`;

  const existing = context.db === null
    ? []
    : await context.db(table)
        .where({ source_system: 'legacy' })
        .where('source_key', 'like', `${prefix}%`)
        .select<{ id: string; source_key: string; doc_no: string }[]>('id', 'source_key', 'doc_no');
  const existingByKey = new Map(existing.map((row) => [row.source_key, row] as const));

  if (existing.length > 0 && rows.length === 0 && !context.allowEmptyOpening) {
    planIssue(issues, `opening:${side}:${context.frozenDate}`, 'rows', 'LEGACY_EMPTY_OPENING');
    return resultOf(domain, 0, [], issues);
  }

  for (const row of rows) {
    const partnerKeyRaw = row.partnerCode ?? row.customerCode ?? row.supplierCode ?? row.partner;
    const legacyKey = rowKey(row, ['sourceKey', 'legacyKey'])
      ?? rawText(partnerKeyRaw)?.trim()
      ?? '';
    const sourceKey = `${prefix}${legacyKey}`;
    if (sourceKey.length > 128) {
      planIssue(issues, sourceKey.slice(0, 128), 'sourceKey', 'LEGACY_REQUIRED_EMPTY');
      continue;
    }
    const rowContext = newContext(domain, sourceKey, issues);
    const partnerKey = text(rowContext, partnerKeyRaw, 'partnerCode', 128, { required: true });
    if (partnerKey === null) continue;
    const rawAmount = row.periodAmount ?? row.amount;
    if (rawAmount === undefined || rawAmount === null || rawText(rawAmount)?.trim() === '') {
      planIssue(issues, sourceKey, 'periodAmount', 'LEGACY_REQUIRED_EMPTY');
    }
    const periodAmount = number(rowContext, rawAmount, 'periodAmount', { min: 0 });
    if (periodAmount !== null && Math.abs(Math.round(periodAmount * 100) - periodAmount * 100) > 1e-6) {
      planIssue(issues, sourceKey, 'periodAmount', 'LEGACY_VALUE_INVALID');
    }

    if (seen.has(sourceKey)) {
      planIssue(issues, sourceKey, 'partnerCode', 'LEGACY_CODE_DUPLICATE');
      continue;
    }
    seen.add(sourceKey);

    let partnerId: string | null;
    let create = true;
    let id: string = randomUUID();
    let docNo = reconDocNo(side, context.frozenDate, legacyKey);
    if (context.db === null) {
      partnerId = UNCHECKED;
    } else {
      partnerId = await resolvePartnerId(context.db, partnerDomain, partnerKey);
      if (partnerId === null) planIssue(issues, sourceKey, 'partnerCode', 'LEGACY_REF_NOT_FOUND');
      const existingRow = existingByKey.get(sourceKey);
      if (existingRow !== undefined) {
        create = false;
        id = existingRow.id;
        docNo = existingRow.doc_no;
      } else {
        const taken = await context.db(table).where({ doc_no: docNo }).first<{ id: string }>('id');
        if (taken !== undefined) planIssue(issues, sourceKey, 'docNo', 'LEGACY_CODE_TAKEN');
      }
    }

    if (rowContext.blocked || partnerId === null || periodAmount === null) continue;
    plans.push({ sourceKey, legacyKey, id, docNo, partnerId, periodAmount, create });
  }

  const present = new Set(plans.map((plan) => plan.sourceKey));
  const remove = existing
    .filter((row) => !present.has(row.source_key))
    .map((row) => ({ id: row.id, legacyKey: row.source_key.slice(prefix.length) }));

  const domainPlans: ReconOpeningPlan[] = plans.length === 0 && remove.length === 0
    ? []
    : [{ kind: domain, rows: plans, remove, existingCount: existing.length }];

  return { ...resultOf(domain, rows.length, domainPlans, issues), mappedKeys };
}

// ---------------------------------------------------------------------------
// 期初库存（数量 + 成本）
// ---------------------------------------------------------------------------

async function prepareOpening(
  context: PrepareContext,
  rows: readonly LegacyRawRow[],
  sourceKeyField: string | null,
): Promise<DomainResult> {
  const issues: LegacyIssue[] = [];
  const plans: OpeningRowPlan[] = [];
  const mappedKeys: string[] = [];
  const seen = new Set<string>();
  const seenBalances = new Set<string>();
  const existingDoc = context.db === null
    ? null
    : (await context.db('stock_docs')
        .where({ doc_no: `OPENING-${context.frozenDate.replaceAll('-', '')}`, source_system: 'legacy' })
        .first<{ id: string }>('id')) ?? null;
  const existingLines = context.db === null || existingDoc === null
    ? []
    : await context.db('stock_doc_lines')
        .where({ doc_id: existingDoc.id })
        .select<{ item_id: string; warehouse_id: string }[]>('item_id', 'warehouse_id');

  if (existingDoc !== null && rows.length === 0 && !context.allowEmptyOpening) {
    const issueEntry: LegacyIssue = {
      sourceKey: `opening:${context.frozenDate}`,
      field: 'rows',
      code: 'LEGACY_EMPTY_OPENING',
      message: MESSAGE.LEGACY_EMPTY_OPENING,
    };
    return resultOf('stock_opening', 0, [], [issueEntry]);
  }

  for (const row of rows) {
    const rawItem = row.itemCode ?? row.itemKey ?? row.itemId;
    const rawWarehouse = row.warehouseCode ?? row.warehouseName ?? row.warehouse;
    const fallbackKey = legacyKeyOf('stock_opening', row, sourceKeyField);
    const legacyKey = fallbackKey ?? `${rawText(rawItem) ?? ''}|${rawText(rawWarehouse) ?? ''}`;
    const rowContext = newContext('stock_opening', legacyKey, issues);
    const itemKey = text(rowContext, rawItem, 'itemCode', 128, { required: true });
    const warehouseKey = text(rowContext, rawWarehouse, 'warehouseCode', 128, { required: true });
    const rawQty = rawText(row.qty);
    if (rawQty === null || rawQty.trim() === '') {
      issue(rowContext, 'LEGACY_REQUIRED_EMPTY', 'qty');
    }
    const qty = number(rowContext, row.qty, 'qty', { min: 0 });
    const zero = qty === 0;
    const rawCost = row.openingCost ?? row.costAmount;
    const costMissing = rawCost === undefined
      || rawCost === null
      || rawText(rawCost)?.trim() === '';
    const openingCost = number(rowContext, rawCost, 'costAmount', { min: 0 });
    // 设计（工具片二）要求期初成本必填；0 数量行是清空/跳过，不要求成本。
    if (!zero && costMissing) {
      issue(rowContext, 'LEGACY_OPENING_COST_MISSING', 'costAmount');
    }
    const currencyRaw = text(rowContext, row.currency, 'currency', 16);
    let openingCostCurrency: string | null = currencyRaw;
    if (currencyRaw !== null && context.db !== null) {
      openingCostCurrency = await resolveCurrency(context.db, currencyRaw);
      if (openingCostCurrency === null) issue(rowContext, 'LEGACY_VALUE_UNMAPPED', 'currency');
    }
    if (openingCost !== null && openingCostCurrency === null && currencyRaw === null) {
      openingCostCurrency = 'CNY';
    }
    if (zero && existingDoc === null) {
      issue(rowContext, 'LEGACY_ZERO_QTY_SKIPPED', 'qty');
      continue;
    }
    if (rowContext.blocked || qty === null || itemKey === null || warehouseKey === null) continue;
    if (seen.has(legacyKey)) {
      issue(rowContext, 'LEGACY_CODE_DUPLICATE', 'sourceKey');
      continue;
    }
    seen.add(legacyKey);

    let itemId: string | null = null;
    let warehouseId: string | null = null;
    let update = false;
    if (context.db === null) {
      itemId = UNCHECKED;
      warehouseId = UNCHECKED;
    } else {
      const item = await resolveItem(context.db, itemKey);
      if (item === undefined) issue(rowContext, 'LEGACY_REF_NOT_FOUND', 'itemCode');
      else itemId = item.id;
      const warehouse = await resolveWarehouse(context.db, warehouseKey);
      if (warehouse === undefined) issue(rowContext, 'LEGACY_REF_NOT_FOUND', 'warehouseCode');
      else warehouseId = warehouse.id;
      if (itemId !== null && warehouseId !== null) {
        const existingLine = existingDoc === null
          ? undefined
          : await context.db('stock_doc_lines')
              .where({ doc_id: existingDoc.id, item_id: itemId, warehouse_id: warehouseId, batch_no: '' })
              .first<{ id: string }>('id');
        update = existingLine !== undefined;
        if (!update && !zero) {
          // 正数行没有期初行时：只有「已迁的期初键」允许更新数量；别的来源已有结存才是冲突。
          const imported = await mappedId(context.db, 'stock_balance', legacyKey);
          if (imported === null) {
            const balance = await context.db('stock_balances')
              .where({ item_id: itemId, warehouse_id: warehouseId, batch_no: '' })
              .first<{ qty: string }>('qty');
            if (balance !== undefined) issue(rowContext, 'LEGACY_BALANCE_EXISTS', 'qty');
          }
        }
      }
    }

    if (rowContext.blocked || itemId === null || warehouseId === null) continue;
    const balanceKey = `${itemId}|${warehouseId}`;
    if (seenBalances.has(balanceKey)) {
      issue(rowContext, 'LEGACY_BALANCE_EXISTS', 'itemCode');
      continue;
    }
    seenBalances.add(balanceKey);
    plans.push({
      id: randomUUID(),
      sourceKey: legacyKey,
      legacyKey,
      itemId,
      warehouseId,
      qty,
      openingCost,
      openingCostCurrency,
      update,
    });
  }

  const presentKeys = new Set(plans.map((row) => `${row.itemId}|${row.warehouseId}`));
  const remove = existingLines
    .map((line) => ({ itemId: line.item_id, warehouseId: line.warehouse_id }))
    .filter((line) => !presentKeys.has(`${line.itemId}|${line.warehouseId}`));
  const docId = existingDoc?.id ?? randomUUID();
  const totalQty = Math.round(plans.reduce((sum, row) => sum + row.qty, 0) * 10_000) / 10_000;
  const domainPlans: OpeningPlan[] = plans.length === 0 && remove.length === 0
    ? []
    : [{
        kind: 'stock_opening',
        docId,
        existingDoc: existingDoc !== null,
        remove,
        doc: {
          id: docId,
          doc_no: `OPENING-${context.frozenDate.replaceAll('-', '')}`,
          doc_type: 'in',
          reason: 'other_in',
          status: 'posted',
          remark: '期初入库',
          source_type: null,
          source_id: null,
          created_by_id: context.actorId,
          posted_at: context.now,
          posted_by_id: context.actorId,
          created_at: context.now,
          updated_at: context.now,
          doc_date: context.frozenDate,
          discount_amount: 0,
          total_qty: totalQty,
          print_count: 0,
          source_system: 'legacy',
          source_key: `opening:${context.frozenDate}`,
        },
        rows: plans,
      }];

  return { ...resultOf('stock_opening', rows.length, domainPlans, issues), mappedKeys };
}

// ---------------------------------------------------------------------------
// 写库
// ---------------------------------------------------------------------------

async function insertMapping(
  db: Knex,
  domain: string,
  legacyKey: string,
  newCode: string | null,
  newTable: string,
  newId: string,
): Promise<void> {
  await db('legacy_code_mappings').insert({
    id: randomUUID(),
    domain,
    legacy_key: legacyKey,
    new_code: newCode,
    new_table: newTable,
    new_id: newId,
    note: null,
  }).onConflict(['domain', 'legacy_key']).ignore();
}

/**
 * stock_balances 没有单列主键，`legacy_code_mappings.new_id` 只有 64 位；
 * 两个 UUID 拼起来 73 位会截断（22001）。用 (物料, 仓库) 的 sha256 表示，
 * 对账按同一算法重算。
 */
export function stockBalanceMappingId(itemId: string, warehouseId: string): string {
  return sha256Of(`${itemId}|${warehouseId}`);
}

async function writeDomain(
  db: Knex,
  result: DomainResult,
  context: PrepareContext,
): Promise<void> {
  if (result.domain === 'unit') {
    for (const plan of result.plans as readonly UnitPlan[]) {
      if (plan.create) {
        await db('units').insert({
          code: plan.code,
          name: plan.name,
          decimals: plan.decimals,
          status: plan.status,
          created_at: context.now,
          updated_at: context.now,
        });
      }
      await insertMapping(db, 'unit', plan.legacyKey, plan.code, 'units', plan.code);
      // 物料导入按 legacy_value_maps(map_type='unit') 解析旧单位名，必须同时写。
      await db('legacy_value_maps')
        .insert({
          id: randomUUID(),
          map_type: 'unit',
          legacy_value: plan.legacyKey,
          new_value: plan.code,
          note: null,
        })
        .onConflict(['map_type', 'legacy_value'])
        .merge(['new_value']);
    }
    return;
  }

  if (result.domain === 'item_category') {
    for (const plan of result.plans as readonly CategoryPlan[]) {
      if (plan.create) {
        await db('item_categories').insert({
          id: plan.id,
          code: plan.code,
          name: plan.name,
          parent_id: plan.parentId === UNCHECKED ? null : plan.parentId,
          sort: plan.sort,
          status: plan.status,
          created_at: context.now,
          updated_at: context.now,
        });
      }
      await insertMapping(
        db,
        'item_category',
        plan.legacyKey,
        plan.code,
        'item_categories',
        plan.id,
      );
    }
    return;
  }

  if (result.domain === 'warehouse') {
    for (const plan of result.plans as readonly WarehousePlan[]) {
      if (plan.create) {
        await db('warehouses').insert({
          id: plan.id,
          code: plan.code,
          name: plan.name,
          status: plan.status,
          note: plan.note,
          created_at: context.now,
          updated_at: context.now,
        });
      }
      await insertMapping(db, 'warehouse', plan.legacyKey, plan.code, 'warehouses', plan.id);
    }
    return;
  }

  if (result.domain === 'value_map') {
    for (const plan of result.plans as readonly ValueMapPlan[]) {
      if (!plan.create) continue;
      await db('legacy_value_maps').insert({
        id: randomUUID(),
        map_type: plan.mapType,
        legacy_value: plan.legacyValue,
        new_value: plan.newValue,
        note: plan.note,
      });
    }
    return;
  }

  if (result.domain === 'receivable_opening' || result.domain === 'payable_opening') {
    const plan = (result.plans as readonly ReconOpeningPlan[])[0];
    if (plan === undefined) return;
    const side = result.domain === 'receivable_opening' ? 'receivable' : 'payable';
    const table = side === 'receivable' ? 'receivable_recons' : 'payable_recons';
    const mappingDomain = side === 'receivable' ? 'receivable_recon' : 'payable_recon';
    for (const row of plan.rows) {
      const values: Record<string, unknown> = {
        id: row.id,
        doc_no: row.docNo,
        recon_date: context.frozenDate,
        expected_pay_date: null,
        ...(side === 'receivable'
          ? {
              customer_id: row.partnerId,
              reconciled_income_amount: 0,
              reconciled_invoice_amount: 0,
            }
          : {
              supplier_id: row.partnerId,
              invoice_type_code: null,
              reconciled_paid_amount: 0,
              reconciled_invoice_amount: 0,
            }),
        contact_name: null,
        phone: null,
        period_amount: row.periodAmount,
        status: 'confirmed',
        recon_status: 'unsettled',
        handler_user_id: null,
        project_code: null,
        remark: '期初',
        created_by_id: context.actorId,
        confirmed_at: context.now,
        created_at: context.now,
        updated_at: context.now,
        source_system: 'legacy',
        source_key: row.sourceKey,
      };
      if (row.create) {
        await db(table).insert(values);
      } else {
        await db(table).where({ id: row.id }).update({
          period_amount: row.periodAmount,
          status: 'confirmed',
          remark: '期初',
          source_system: 'legacy',
          source_key: row.sourceKey,
          confirmed_at: context.now,
          updated_at: context.now,
        });
      }
      await insertMapping(db, mappingDomain, row.sourceKey, row.docNo, table, row.id);
    }
    for (const gone of plan.remove) {
      await db(table).where({ id: gone.id }).del();
      await db('legacy_code_mappings')
        .where({ domain: mappingDomain, new_id: gone.id })
        .del();
    }
    return;
  }

  if (result.domain === 'item') {
    for (const plan of result.plans as readonly ItemPlan[]) {
      await db('items').insert({ ...plan.values, id: plan.id });
      await insertMapping(db, 'item', plan.legacyKey, plan.code, 'items', plan.id);
    }
    return;
  }

  if (result.domain === 'customer' || result.domain === 'supplier') {
    for (const plan of result.plans as readonly PartnerPlan[]) {
      const dictIds = new Map<string, string>();
      for (const dict of plan.dicts) {
        const dictKey = `${dict.dictType}\u0000${dict.code}`;
        if (dictIds.has(dictKey)) continue;
        dictIds.set(
          dictKey,
          await ensureDictPlan(db, dict, context.actorId, context.now),
        );
      }
      if (plan.group !== null) {
        const groupDict = plan.dicts.find(
          (dict) => dict.dictType === plan.group?.dictType && dict.legacyValue === plan.group?.name,
        );
        const dictId = groupDict === undefined
          ? null
          : dictIds.get(`${groupDict.dictType}\u0000${groupDict.code}`) ?? null;
        if (dictId !== null) {
          await insertMapping(
            db,
            `biz_dict:${plan.group.dictType}`,
            plan.group.legacyKey,
            plan.group.code,
            'biz_dict_entries',
            dictId,
          );
        }
      }
      if (!plan.entity.exists) {
        await db('business_entities').insert({
          id: plan.entity.id,
          name: plan.entity.name,
          entity_type: 'company',
          unified_credit_code: plan.entity.unifiedCreditCode,
          registered_address: plan.entity.registeredAddress,
          phone: null,
          email: null,
          created_at: plan.entity.createdAt,
          updated_at: plan.entity.updatedAt,
        });
      }
      if (plan.contact !== null) {
        await db('contacts').insert({
          id: plan.contact.id,
          owner_type: plan.contact.ownerType,
          owner_id: plan.contact.ownerId,
          name: plan.contact.name,
          title: plan.contact.title,
          phone: plan.contact.phone,
          email: plan.contact.email,
          social_media_type: plan.contact.socialMediaType,
          social_account: plan.contact.socialAccount,
          department: plan.contact.department,
          decision_role: plan.contact.decisionRole,
          is_primary: plan.contact.isPrimary,
          created_at: plan.contact.createdAt,
          updated_at: plan.contact.updatedAt,
        });
        await insertMapping(db, 'contact', plan.contact.legacyKey, null, 'contacts', plan.contact.id);
      }
      await db(plan.kind === 'customer' ? 'customers' : 'suppliers').insert(plan.values);
      for (const address of plan.addresses) {
        await db('customer_addresses').insert({
          id: address.id,
          customer_id: address.customerId,
          address: address.address,
          is_default: address.isDefault,
          status: 'active',
          created_at: address.createdAt,
          updated_at: address.updatedAt,
        });
        await insertMapping(
          db,
          'customer_address',
          address.legacyKey,
          null,
          'customer_addresses',
          address.id,
        );
      }
      await insertMapping(
        db,
        plan.kind,
        plan.legacyKey,
        plan.code,
        plan.kind === 'customer' ? 'customers' : 'suppliers',
        plan.id,
      );
    }
    return;
  }

  if (result.domain === 'bom') {
    for (const plan of result.plans as readonly BomPlan[]) {
      await db('boms').insert({ ...plan.values, id: plan.id });
      for (const line of plan.lines) {
        await db('bom_lines').insert({
          id: line.id,
          bom_id: plan.id,
          line_no: line.lineNo,
          item_id: line.itemId,
          qty: line.qty,
          loss_rate: line.lossRate,
          child_bom_id: line.childBomId,
          note: null,
        });
        await insertMapping(db, 'bom_line', line.legacyKey, null, 'bom_lines', line.id);
      }
      const bomCreatedAt = plan.values.created_at as Date;
      for (const operation of plan.operations) {
        await db('bom_operations').insert({
          id: operation.id,
          bom_id: plan.id,
          step_no: operation.stepNo,
          operation_id: null,
          operation_code: operation.operationCode,
          name: operation.name,
          unit_workload: operation.unitWorkload,
          work_center_id: operation.workCenterId,
          owner_user_id: operation.ownerUserId,
          unit_price: operation.unitPrice,
          note: operation.note,
          source_key: operation.sourceKey,
          created_at: bomCreatedAt,
          updated_at: bomCreatedAt,
        });
      }
      await insertMapping(db, 'bom', plan.legacyKey, plan.docNo, 'boms', plan.id);
    }
    return;
  }

  const plan = (result.plans as readonly OpeningPlan[])[0];
  if (plan === undefined) return;
  if (!plan.existingDoc) {
    await db('stock_docs').insert(plan.doc);
  }
  const zeroBalance = async (itemId: string, warehouseId: string): Promise<void> => {
    await db('stock_balances')
      .insert({
        item_id: itemId,
        warehouse_id: warehouseId,
        batch_no: '',
        qty: 0,
        opening_cost: null,
        opening_cost_currency: null,
      })
      .onConflict(['item_id', 'warehouse_id', 'batch_no'])
      .merge(['qty', 'opening_cost', 'opening_cost_currency']);
  };
  for (const row of plan.rows) {
    if (row.qty === 0) {
      // 快照纠正为 0：删行、余额清零。
      await db('stock_doc_lines')
        .where({ doc_id: plan.docId, item_id: row.itemId, warehouse_id: row.warehouseId, batch_no: '' })
        .del();
      await zeroBalance(row.itemId, row.warehouseId);
      await insertMapping(
        db,
        'stock_balance',
        row.legacyKey,
        null,
        'stock_balances',
        stockBalanceMappingId(row.itemId, row.warehouseId),
      );
      continue;
    }
    if (plan.existingDoc && row.update) {
      const updated = await db('stock_doc_lines')
        .where({ doc_id: plan.docId, item_id: row.itemId, warehouse_id: row.warehouseId, batch_no: '' })
        .update({ qty: row.qty });
      if (updated === 0) {
        await db('stock_doc_lines').insert({
          id: row.id,
          doc_id: plan.docId,
          item_id: row.itemId,
          warehouse_id: row.warehouseId,
          batch_no: '',
          qty: row.qty,
        });
      }
    } else {
      await db('stock_doc_lines').insert({
        id: row.id,
        doc_id: plan.docId,
        item_id: row.itemId,
        warehouse_id: row.warehouseId,
        batch_no: '',
        qty: row.qty,
      });
    }
    // 期初是快照：同一键再次导入时更新数量（不是忽略）。
    const balanceInsert: Record<string, unknown> = {
      item_id: row.itemId,
      warehouse_id: row.warehouseId,
      batch_no: '',
      qty: row.qty,
    };
    if (row.openingCost !== null) {
      balanceInsert.opening_cost = row.openingCost;
      balanceInsert.opening_cost_currency = row.openingCostCurrency;
    }
    await db('stock_balances')
      .insert(balanceInsert)
      .onConflict(['item_id', 'warehouse_id', 'batch_no'])
      .merge(row.openingCost === null ? ['qty'] : ['qty', 'opening_cost', 'opening_cost_currency']);
    await insertMapping(
      db,
      'stock_balance',
      row.legacyKey,
      null,
      'stock_balances',
      stockBalanceMappingId(row.itemId, row.warehouseId),
    );
  }
  for (const gone of plan.remove) {
    await db('stock_doc_lines')
      .where({ doc_id: plan.docId, item_id: gone.itemId, warehouse_id: gone.warehouseId, batch_no: '' })
      .del();
    await zeroBalance(gone.itemId, gone.warehouseId);
  }
  // 重新过账后的合计：留下来的行一起算。
  const lineRows = await db('stock_doc_lines')
    .where({ doc_id: plan.docId })
    .select<{ qty: string }[]>('qty');
  const totalQty = Math.round(lineRows.reduce((sum, row) => sum + Number(row.qty), 0) * 10_000) / 10_000;
  await db('stock_docs').where({ id: plan.docId }).update({
    total_qty: totalQty,
    source_key: `opening:${context.frozenDate}`,
    updated_at: context.now,
  });
  await insertMapping(
    db,
    'stock_doc',
    `opening:${context.frozenDate}`,
    String(plan.doc.doc_no),
    'stock_docs',
    plan.docId,
  );
}

// ---------------------------------------------------------------------------
// 批次与报告
// ---------------------------------------------------------------------------

export interface LegacyDomainReport {
  readonly domain: LegacyDomain;
  readonly label: string;
  readonly readRows: number;
  readonly wouldCreate: number;
  readonly wouldSkip: number;
  readonly wouldUpdate: number;
  readonly errorCount: number;
  readonly tables: readonly string[];
  readonly hiddenKeys?: readonly string[];
}

export interface LegacyImportReport {
  readonly mode: 'plan' | 'dry-run' | 'apply';
  readonly idemKey: string;
  readonly exportBatch: string;
  readonly domains: readonly LegacyDomainReport[];
  readonly issues: readonly LegacyIssue[];
  /** 本片不写 legacy_doc_links。 */
  readonly linkEdges: number;
  /** 金额不在本片计算，也不回显；固定 null。 */
  readonly amountTotal: number | null;
  readonly reconciledAt: string;
}

export interface RunImportOptions {
  readonly mode: 'plan' | 'dry-run' | 'apply';
  /** 迁移专用账号 id：物料 / BOM / 字典 / 期初单的 created_by_id 非空。 */
  readonly actorId?: string;
  /** 期初单据头日期（切换 / 冻结日）。期初域必填。 */
  readonly frozenDate?: string;
  readonly now?: Date;
  /** 可选的人工幂等键；每个域再派生一次，避免唯一键互相撞。 */
  readonly idem?: string;
  /** 空期初导出件放行：默认阻塞，显式放行才清空已有期初。 */
  readonly allowEmptyOpening?: boolean;
}

interface DomainReportWithIssues extends LegacyDomainReport {
  readonly issues: readonly LegacyIssue[];
}

function idemKeyFor(
  domain: LoadedDomain,
  exportBatch: string,
  override?: string,
  frozenDate?: string,
): string {
  if (override !== undefined && override !== '') {
    return sha256Of(`${override}\u0000${domain.domain}`);
  }
  return sha256Of(JSON.stringify({
    version: LEGACY_IMPORT_CORE_VERSION,
    exportBatch,
    domain: domain.domain,
    file: domain.file,
    sha256: domain.sha256,
    manifestSha256: domain.manifestSha256,
    rows: domain.rows.length,
    sourceKeyField: domain.sourceKeyField,
    // 期初是切换日快照：同一份导出件换冻结日是新的一批，不是重放。
    frozenDate: domain.domain === 'stock_opening'
      || domain.domain === 'receivable_opening'
      || domain.domain === 'payable_opening'
      ? frozenDate ?? null
      : null,
  }));
}

function countsOf(
  result: DomainResult,
  createRows: number,
  skipRows: number,
  updateRows: number,
): Record<string, unknown> {
  return {
    readRows: result.readRows,
    wouldCreate: createRows,
    wouldSkip: skipRows,
    wouldUpdate: updateRows,
    errorCount: result.errorCount,
  };
}

async function insertIssues(db: Knex, batchId: string, issues: readonly LegacyIssue[]): Promise<void> {
  await db('legacy_import_issues').where({ batch_id: batchId }).del();
  if (issues.length === 0) return;
  await db('legacy_import_issues').insert(issues.map((entry) => ({
    id: randomUUID(),
    batch_id: batchId,
    source_key: entry.sourceKey,
    field: entry.field,
    legacy_value: null,
    reason: entry.code,
    status: 'open',
  })));
}

interface PreparedBatch {
  readonly result: DomainResult;
  readonly create: readonly DomainPlan[];
  readonly createRows: number;
  readonly skipRows: number;
  readonly updateRows: number;
  readonly completedKeys: readonly string[];
}

async function prepareDomain(
  loaded: LoadedDomain,
  context: PrepareContext,
): Promise<PreparedBatch> {
  let result: DomainResult;
  if (loaded.domain === 'unit') {
    result = await prepareUnits(context, loaded.rows);
  } else if (loaded.domain === 'item_category') {
    result = await prepareCategories(context, loaded.rows);
  } else if (loaded.domain === 'warehouse') {
    result = await prepareWarehouses(context, loaded.rows);
  } else if (loaded.domain === 'value_map') {
    result = await prepareValueMaps(context, loaded.rows);
  } else if (loaded.domain === 'item') {
    result = await prepareItems(context, loaded.rows, loaded.sourceKeyField);
  } else if (loaded.domain === 'customer' || loaded.domain === 'supplier') {
    result = await preparePartners(context, loaded.rows, loaded.sourceKeyField, loaded.domain);
  } else if (loaded.domain === 'bom') {
    result = await prepareBoms(context, loaded.rows, loaded.sourceKeyField);
  } else if (loaded.domain === 'stock_opening') {
    result = await prepareOpening(context, loaded.rows, loaded.sourceKeyField);
  } else {
    result = await prepareReconOpening(context, loaded.rows, loaded.domain);
  }

  if (loaded.domain === 'stock_opening') {
    const plan = (result.plans as readonly OpeningPlan[])[0];
    const rows = plan?.rows ?? [];
    return {
      result,
      create: plan === undefined ? [] : [plan],
      createRows: rows.filter((row) => row.qty > 0 && !row.update).length,
      skipRows: 0,
      updateRows: rows.filter((row) => row.qty === 0 || row.update).length,
      completedKeys: [...result.mappedKeys, ...rows.map((row) => row.legacyKey)],
    };
  }

  if (loaded.domain === 'receivable_opening' || loaded.domain === 'payable_opening') {
    const plan = (result.plans as readonly ReconOpeningPlan[])[0];
    const rows = plan?.rows ?? [];
    return {
      result,
      create: plan === undefined ? [] : [plan],
      createRows: rows.filter((row) => row.create).length,
      skipRows: 0,
      updateRows: rows.filter((row) => !row.create).length + (plan?.remove.length ?? 0),
      completedKeys: [...rows.map((row) => row.sourceKey), ...(plan?.remove.map((row) => row.legacyKey) ?? [])],
    };
  }

  if (
    loaded.domain === 'unit'
    || loaded.domain === 'item_category'
    || loaded.domain === 'warehouse'
    || loaded.domain === 'value_map'
  ) {
    const plans = result.plans as readonly (UnitPlan | CategoryPlan | WarehousePlan | ValueMapPlan)[];
    return {
      result,
      create: plans,
      createRows: plans.filter((plan) => plan.create).length,
      skipRows: result.mappedKeys.length + plans.filter((plan) => !plan.create).length,
      updateRows: 0,
      completedKeys: [
        ...result.mappedKeys,
        ...plans.map((plan) => (plan.kind === 'value_map' ? plan.sourceKey : plan.legacyKey)),
      ],
    };
  }

  const plans = result.plans as readonly (ItemPlan | PartnerPlan | BomPlan)[];
  return {
    result,
    create: plans,
    createRows: plans.length,
    skipRows: result.mappedKeys.length,
    updateRows: 0,
    completedKeys: [
      ...result.mappedKeys,
      ...plans.map((plan) => plan.legacyKey),
    ],
  };
}

function reportOf(
  loaded: LoadedDomain,
  result: DomainResult,
  createRows: number,
  skipRows: number,
  updateRows: number,
  issues: readonly LegacyIssue[],
  errorCount: number = result.errorCount,
): DomainReportWithIssues {
  return {
    domain: loaded.domain,
    label: DOMAIN_LABEL[loaded.domain],
    readRows: result.readRows,
    wouldCreate: createRows,
    wouldSkip: skipRows,
    wouldUpdate: updateRows,
    errorCount,
    tables: DOMAIN_TABLES[loaded.domain],
    hiddenKeys: result.hiddenKeys,
    issues,
  };
}

async function issuesOfBatch(db: Knex, batchId: string): Promise<LegacyIssue[]> {
  const rows = await db('legacy_import_issues')
    .where({ batch_id: batchId })
    .orderBy('source_key')
    .orderBy('field')
    .select<{ source_key: string; field: string; reason: string | null }[]>('source_key', 'field', 'reason');
  return rows.map((row) => {
    const code = (row.reason ?? 'LEGACY_VALUE_INVALID') as LegacyIssueCode;
    return {
      sourceKey: row.source_key,
      field: row.field,
      code,
      message: MESSAGE[code] ?? MESSAGE.LEGACY_VALUE_INVALID,
    };
  });
}

async function executeDomain(
  tx: Knex,
  loaded: LoadedDomain,
  options: {
    readonly actorId: string;
    readonly frozenDate: string;
    readonly batchDate: string;
    readonly now: Date;
    readonly idem?: string;
    readonly allowEmptyOpening?: boolean;
  },
  exportBatch: string,
  onPrepared?: (prepared: PreparedBatch) => void,
): Promise<DomainReportWithIssues> {
  const idemKey = idemKeyFor(loaded, exportBatch, options.idem, options.frozenDate);
  const started = loaded.startedAt === null ? null : new Date(loaded.startedAt);
  const context: PrepareContext = {
    db: tx,
    actorId: options.actorId,
    now: options.now,
    batchStartedAt: started !== null && !Number.isNaN(started.getTime()) ? started : options.now,
    frozenDate: options.frozenDate,
    batchDate: options.batchDate,
    exportBatch,
    allowEmptyOpening: options.allowEmptyOpening === true,
  };
  const prepared = await prepareDomain(loaded, context);
  onPrepared?.(prepared);
  const existingBatch = await tx('legacy_import_batches').where({ idem_key: idemKey }).first<{ id: string }>('id');
  const batchId = existingBatch?.id ?? randomUUID();
  if (existingBatch === undefined) {
    await tx('legacy_import_batches').insert({
      id: batchId,
      idem_key: idemKey,
      dir: loaded.dir,
      manifest_sha256: loaded.manifestSha256,
      phase: 'running',
      checkpoint: JSON.stringify({ completed: [] }),
      counts: JSON.stringify(countsOf(prepared.result, prepared.createRows, prepared.skipRows, prepared.updateRows)),
      started_at: options.now,
      finished_at: null,
    });
  }

  await insertIssues(tx, batchId, prepared.result.issues);

  if (prepared.result.errorCount > 0) {
    await tx('legacy_import_batches').where({ id: batchId }).update({
      phase: 'failed',
      counts: JSON.stringify(countsOf(prepared.result, prepared.createRows, prepared.skipRows, prepared.updateRows)),
      finished_at: options.now,
    });
    return reportOf(loaded, prepared.result, prepared.createRows, prepared.skipRows, prepared.updateRows, prepared.result.issues);
  }

  await writeDomain(tx, { ...prepared.result, plans: prepared.create }, context);
  await tx('legacy_import_batches').where({ id: batchId }).update({
    phase: 'completed',
    checkpoint: JSON.stringify({ completed: prepared.completedKeys }),
    counts: JSON.stringify(countsOf(prepared.result, prepared.createRows, prepared.skipRows, prepared.updateRows)),
    finished_at: options.now,
  });
  return reportOf(loaded, prepared.result, prepared.createRows, prepared.skipRows, prepared.updateRows, prepared.result.issues);
}

async function applyDomain(
  db: Knex,
  loaded: LoadedDomain,
  options: {
    readonly actorId: string;
    readonly frozenDate: string;
    readonly batchDate: string;
    readonly now: Date;
    readonly idem?: string;
    readonly allowEmptyOpening?: boolean;
  },
  exportBatch: string,
): Promise<DomainReportWithIssues> {
  const idemKey = idemKeyFor(loaded, exportBatch, options.idem, options.frozenDate);
  const finished = await db('legacy_import_batches')
    .where({ idem_key: idemKey })
    .first<{ id: string; phase: string; counts: Record<string, unknown> | null }>('id', 'phase', 'counts');
  if (finished !== undefined && finished.phase === 'completed') {
    const counts = finished.counts ?? {};
    const issues = await issuesOfBatch(db, finished.id);
    return {
      domain: loaded.domain,
      label: DOMAIN_LABEL[loaded.domain],
      readRows: Number(counts.readRows ?? loaded.rows.length),
      wouldCreate: Number(counts.wouldCreate ?? 0),
      wouldSkip: Number(counts.wouldSkip ?? 0),
      wouldUpdate: Number(counts.wouldUpdate ?? 0),
      errorCount: Number(counts.errorCount ?? 0),
      tables: DOMAIN_TABLES[loaded.domain],
      issues,
    };
  }

  const preparedRef: { current: PreparedBatch | null } = { current: null };
  try {
    return await db.transaction(async (tx) => await executeDomain(
      tx,
      loaded,
      options,
      exportBatch,
      (prepared) => { preparedRef.current = prepared; },
    ));
  } catch {
    // 写库中途出错：批次标失败，把已经算出的 issues 落到独立事务里；数据整批回滚。
    // 该域失败不挡住后面的域：返回 failed 报告，由 runLegacyImport 继续下一个域。
    const failed = preparedRef.current;
    const result: DomainResult = failed?.result ?? {
      domain: loaded.domain,
      readRows: loaded.rows.length,
      plans: [],
      issues: [],
      errorCount: 1,
      hiddenKeys: [],
      mappedKeys: [],
    };
    const createRows = failed?.createRows ?? 0;
    const skipRows = failed?.skipRows ?? 0;
    const updateRows = failed?.updateRows ?? 0;
    const issues = failed?.result.issues ?? [];
    await db.transaction(async (tx) => {
      const existing = await tx('legacy_import_batches').where({ idem_key: idemKey }).first<{ id: string }>('id');
      const batchId = existing?.id ?? randomUUID();
      const counts = JSON.stringify(countsOf(result, createRows, skipRows, updateRows));
      if (existing === undefined) {
        await tx('legacy_import_batches').insert({
          id: batchId,
          idem_key: idemKey,
          dir: loaded.dir,
          manifest_sha256: loaded.manifestSha256,
          phase: 'failed',
          checkpoint: JSON.stringify({ completed: [] }),
          counts,
          started_at: options.now,
          finished_at: options.now,
        });
      } else {
        await tx('legacy_import_batches').where({ id: batchId }).update({
          phase: 'failed',
          counts,
          finished_at: options.now,
        });
      }
      await insertIssues(tx, batchId, issues);
    }).catch(() => undefined);
    return reportOf(
      loaded,
      result,
      createRows,
      skipRows,
      updateRows,
      issues,
      Math.max(result.errorCount, 1),
    );
  }
}

async function planDomain(loaded: LoadedDomain): Promise<DomainReportWithIssues> {
  const context: PrepareContext = {
    db: null,
    actorId: '',
    now: new Date(0),
    batchStartedAt: loaded.startedAt === null ? new Date(0) : new Date(loaded.startedAt),
    frozenDate: '1970-01-01',
    batchDate: localDateFrom(loaded.startedAt) ?? '1970-01-01',
    exportBatch: '',
    allowEmptyOpening: false,
  };
  let result: DomainResult;
  if (loaded.domain === 'unit') {
    result = await prepareUnits(context, loaded.rows);
  } else if (loaded.domain === 'item_category') {
    result = await prepareCategories(context, loaded.rows);
  } else if (loaded.domain === 'warehouse') {
    result = await prepareWarehouses(context, loaded.rows);
  } else if (loaded.domain === 'value_map') {
    result = await prepareValueMaps(context, loaded.rows);
  } else if (loaded.domain === 'item') {
    result = await prepareItems(context, loaded.rows, loaded.sourceKeyField);
  } else if (loaded.domain === 'customer' || loaded.domain === 'supplier') {
    result = await preparePartners(context, loaded.rows, loaded.sourceKeyField, loaded.domain);
  } else if (loaded.domain === 'bom') {
    result = await prepareBoms(context, loaded.rows, loaded.sourceKeyField);
  } else if (loaded.domain === 'stock_opening') {
    result = await prepareOpening(context, loaded.rows, loaded.sourceKeyField);
  } else {
    result = await prepareReconOpening(context, loaded.rows, loaded.domain);
  }
  const createRows = loaded.domain === 'stock_opening'
    ? ((result.plans as readonly OpeningPlan[])[0]?.rows.length ?? 0)
    : loaded.domain === 'receivable_opening' || loaded.domain === 'payable_opening'
      ? ((result.plans as readonly ReconOpeningPlan[])[0]?.rows.length ?? 0)
      : result.plans.length;
  return reportOf(loaded, result, createRows, 0, 0, result.issues);
}

function exportIdemKey(data: LoadedExport): string {
  return sha256Of(JSON.stringify({
    version: LEGACY_IMPORT_CORE_VERSION,
    exportBatch: data.exportBatch,
    domains: data.domains.map((domain) => ({
      domain: domain.domain,
      file: domain.file,
      sha256: domain.sha256,
      manifestSha256: domain.manifestSha256,
      rows: domain.rows.length,
      sourceKeyField: domain.sourceKeyField,
    })),
  }));
}

/**
 * 跑导入。`plan` 不连库；`dry-run` 与 `apply` 一个数据域一个事务，
 * `dry-run` 在事务结束前回滚，表里不留任何行。
 */
export async function runLegacyImport(
  db: Knex | null,
  data: LoadedExport,
  options: RunImportOptions,
): Promise<LegacyImportReport> {
  const now = options.now ?? new Date();
  const domainReports: LegacyDomainReport[] = [];
  const allIssues: LegacyIssue[] = [];

  if (options.mode === 'plan') {
    for (const loaded of data.domains) {
      const report = await planDomain(loaded);
      domainReports.push(report);
      allIssues.push(...report.issues);
    }
    return {
      mode: 'plan',
      idemKey: exportIdemKey(data),
      exportBatch: data.exportBatch,
      domains: domainReports,
      issues: allIssues,
      linkEdges: 0,
      amountTotal: null,
      reconciledAt: now.toISOString(),
    };
  }

  if (db === null) throw new Error('dry-run / apply 需要数据库连接');
  if (options.actorId === undefined || options.actorId.trim() === '') {
    throw new Error('dry-run / apply 需要 --actor（迁移专用账号 id）：物料、BOM、字典与期初单的 created_by_id 非空');
  }
  if (data.domains.some((domain) =>
    domain.domain === 'stock_opening'
    || domain.domain === 'receivable_opening'
    || domain.domain === 'payable_opening')
    && (options.frozenDate === undefined || !DATE.test(options.frozenDate))) {
    throw new Error('期初库存与应收 / 应付期初需要 --frozen-date YYYY-MM-DD（切换 / 冻结日）');
  }
  const common = {
    actorId: options.actorId,
    frozenDate: options.frozenDate ?? now.toISOString().slice(0, 10),
    batchDate: localDateFrom(data.startedAt) ?? localDateFrom(data.generatedAt) ?? localDateOf(now),
    now,
    idem: options.idem,
    allowEmptyOpening: options.allowEmptyOpening === true,
  };

  if (options.mode === 'dry-run') {
    // 试运行要跨域看引用（BOM / 期初指向物料），所以整次放在一个事务里，
    // 全部跑完再回滚；不落任何批次、问题或数据行。
    try {
      await db.transaction(async (tx) => {
        for (const loaded of data.domains) {
          const report = await executeDomain(tx, loaded, common, data.exportBatch);
          domainReports.push(report);
          allIssues.push(...report.issues);
        }
        throw new RollbackAll();
      });
    } catch (error) {
      if (!(error instanceof RollbackAll)) throw error;
    }
    return {
      mode: 'dry-run',
      idemKey: exportIdemKey(data),
      exportBatch: data.exportBatch,
      domains: domainReports,
      issues: allIssues,
      linkEdges: 0,
      amountTotal: null,
      reconciledAt: now.toISOString(),
    };
  }

  for (const loaded of data.domains) {
    const report = await applyDomain(db, loaded, common, data.exportBatch);
    domainReports.push(report);
    allIssues.push(...report.issues);
  }
  return {
    mode: 'apply',
    idemKey: exportIdemKey(data),
    exportBatch: data.exportBatch,
    domains: domainReports,
    issues: allIssues,
    linkEdges: 0,
    amountTotal: null,
    reconciledAt: now.toISOString(),
  };
}

class RollbackAll extends Error {
  public constructor() {
    super('rollback');
    this.name = 'RollbackAll';
  }
}

/** 只给测试与调用方看：把报告压成一行一条，不含任何原始列值。 */
export function formatLegacyReport(report: LegacyImportReport): string {
  const lines = [
    `mode=${report.mode} idem=${report.idemKey} exportBatch=${report.exportBatch} domains=${report.domains.length} issues=${report.issues.length} linkEdges=${report.linkEdges} amountTotal=${report.amountTotal === null ? 'null' : report.amountTotal}`,
  ];
  for (const domain of report.domains) {
    lines.push(
      `${domain.domain} read=${domain.readRows} create=${domain.wouldCreate} skip=${domain.wouldSkip} errors=${domain.errorCount} tables=${domain.tables.join(',')}`,
    );
  }
  for (const entry of report.issues) {
    lines.push(`issue ${entry.sourceKey} ${entry.field} ${entry.code}`);
  }
  return lines.join('\n');
}
