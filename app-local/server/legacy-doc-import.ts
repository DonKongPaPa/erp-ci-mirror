import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Knex } from 'knex';

/**
 * R-068 工具片二第三片：采购 / 销售订单、入库 / 出库单的导入核心。
 *
 * 输入是 trial-02 的实际导出形态：列表域 `采购订单/` 等 + 明细域 `采购订单明细/`
 * （`index.jsonl` + `raw/<keyHash>.json`，行表在 `data.prodList`）。查找键是列表行的
 * `key`（= `billNo`），不是 `id` / `recId`。行身份按「父单 + 行序」，旧行 id 不落库。
 *
 * 写库只发生在 apply；一个单据域一个事务；历史完结单落 source_system='legacy' +
 * 完结态，未结单落进行中并保留已发生累计。金额与客户名不进日志 / 报告。
 */

export const LEGACY_DOC_IMPORT_VERSION = 'r068-tools2-c1';

export const LEGACY_DOC_DOMAINS = [
  'purchase_order',
  'sales_order',
  'stock_in',
  'stock_out',
] as const;
export type LegacyDocDomain = (typeof LEGACY_DOC_DOMAINS)[number];

const DOMAIN_LABEL: Readonly<Record<LegacyDocDomain, string>> = {
  purchase_order: '采购订单',
  sales_order: '销售订单',
  stock_in: '入库单',
  stock_out: '出库单',
};

const LIST_SLUG: Readonly<Record<LegacyDocDomain, string>> = {
  purchase_order: '采购订单',
  sales_order: '销售订单',
  stock_in: '入库单',
  stock_out: '出库单',
};

const DETAIL_SLUG: Readonly<Record<LegacyDocDomain, string>> = {
  purchase_order: '采购订单明细',
  sales_order: '销售订单明细',
  stock_in: '入库单明细',
  stock_out: '出库单明细',
};

const HEAD_TABLE: Readonly<Record<LegacyDocDomain, string>> = {
  purchase_order: 'purchase_orders',
  sales_order: 'sales_orders',
  stock_in: 'stock_docs',
  stock_out: 'stock_docs',
};

export const DOC_DOMAIN_TABLES: Readonly<Record<LegacyDocDomain, readonly string[]>> = {
  purchase_order: [
    'purchase_orders', 'purchase_order_lines',
    'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues',
  ],
  sales_order: [
    'sales_orders', 'sales_order_lines',
    'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues',
  ],
  stock_in: [
    'stock_docs', 'stock_doc_lines',
    'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues',
  ],
  stock_out: [
    'stock_docs', 'stock_doc_lines',
    'legacy_code_mappings', 'legacy_import_batches', 'legacy_import_issues',
  ],
};

export type DocIssueCode =
  | 'LEGACY_REQUIRED_EMPTY'
  | 'LEGACY_VALUE_INVALID'
  | 'LEGACY_CODE_TAKEN'
  | 'LEGACY_CODE_DUPLICATE'
  | 'LEGACY_REF_NOT_FOUND'
  | 'LEGACY_STATUS_UNMAPPED'
  | 'LEGACY_VALUE_UNMAPPED'
  | 'LEGACY_VALUE_CONFLICT'
  | 'LEGACY_OPTIONAL_REF_NOT_FOUND'
  | 'LEGACY_VALUE_TRUNCATED'
  | 'LEGACY_QTY_OVERFLOW'
  | 'LEGACY_DOC_DETAIL_MISMATCH'
  | 'LEGACY_DOC_LINES_MISSING'
  | 'LEGACY_LINK_ENDPOINT_MISSING';

export interface DocIssue {
  readonly sourceKey: string;
  readonly field: string;
  readonly code: DocIssueCode;
  readonly message: string;
}

const BLOCKING: ReadonlySet<DocIssueCode> = new Set<DocIssueCode>([
  'LEGACY_REQUIRED_EMPTY',
  'LEGACY_VALUE_INVALID',
  'LEGACY_CODE_TAKEN',
  'LEGACY_CODE_DUPLICATE',
  'LEGACY_REF_NOT_FOUND',
  'LEGACY_STATUS_UNMAPPED',
]);

const MESSAGE: Readonly<Record<DocIssueCode, string>> = {
  LEGACY_REQUIRED_EMPTY: '必填字段为空或超长',
  LEGACY_VALUE_INVALID: '取值不符合目标列约束',
  LEGACY_CODE_TAKEN: '新表已有同单号的行，且对照表里没有它',
  LEGACY_CODE_DUPLICATE: '同一批导出件里单号 / 行序重复',
  LEGACY_REF_NOT_FOUND: '引用的客户 / 供应商 / 物料 / 仓库对不上',
  LEGACY_STATUS_UNMAPPED: '旧状态映射不上新状态',
  LEGACY_VALUE_UNMAPPED: '单据类型映射不上新原因，按其他入库 / 其他出库处理',
  LEGACY_VALUE_CONFLICT: '同一单据上两个供应商字段都有值且不一致，按 supplierCode 落库',
  LEGACY_OPTIONAL_REF_NOT_FOUND: '可选引用（仓库等）对不上，留空',
  LEGACY_VALUE_TRUNCATED: '超长文本已截断到目标列宽',
  LEGACY_QTY_OVERFLOW: '已发生数量超过订购数量，原样迁入',
  LEGACY_DOC_DETAIL_MISMATCH: '明细回包与列表行对不上',
  LEGACY_DOC_LINES_MISSING: '明细未导出，单据头已迁、行待补',
  LEGACY_LINK_ENDPOINT_MISSING: '关联的一端在对照表里找不到，边不落库',
};

/** 入库类型：5=生产入库、0=采购入库、option2=其他入库；其余走 other_in + issue。 */
const STOCK_IN_TYPE_REASON: Readonly<Record<string, string>> = {
  'node.inventory.in.enterTypeOption2': 'other_in',
  '0': 'purchase_receipt',
  '5': 'production_receipt',
};
/**
 * 出库类型：option1 / billType 0=内部领用，option3 / billType 2=销售出库，
 * option4=采购退货，option6=其他出库；其余走 other_out + issue。
 */
const STOCK_OUT_TYPE_REASON: Readonly<Record<string, string>> = {
  'node.inventory.out.outTypeOption1': 'internal_use',
  'node.inventory.out.outTypeOption3': 'sales_issue',
  'node.inventory.out.outTypeOption4': 'purchase_return',
  'node.inventory.out.outTypeOption6': 'other_out',
  '0': 'internal_use',
  '2': 'sales_issue',
};

export type LegacyDocRow = Readonly<Record<string, unknown>>;

export interface LoadedDoc {
  readonly domain: LegacyDocDomain;
  readonly parentIndex: number;
  readonly key: string;
  readonly listRow: LegacyDocRow;
  readonly detail: LegacyDocRow | null;
  readonly lines: readonly LegacyDocRow[];
  readonly detailMismatch: boolean;
}

export interface LoadedDocDomain {
  readonly domain: LegacyDocDomain;
  readonly dir: string;
  readonly listManifest: string;
  readonly sha256: string;
  readonly manifestSha256: string;
  readonly startedAt: string | null;
  readonly docs: readonly LoadedDoc[];
}

export interface LoadedDocExport {
  readonly dir: string;
  readonly exportBatch: string;
  readonly startedAt: string | null;
  readonly domains: readonly LoadedDocDomain[];
}

interface PageEntry {
  readonly page?: number;
  readonly file: string;
  readonly rows?: number;
  readonly sha256?: string;
}

interface ListManifest {
  readonly rowCount?: number;
  readonly pages?: readonly PageEntry[];
  readonly response?: { readonly listKey?: string };
  readonly startedAt?: string;
}

interface IndexEntry {
  readonly parentIndex?: number;
  readonly keyHash?: string;
  readonly status?: string;
  readonly lines?: number;
}

function sha256Of(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8')) as unknown;
}

function ensureInside(dir: string, relative: string): string {
  const root = path.resolve(dir);
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`导出件路径跑出目录：${relative}`);
  }
  return target;
}

function wantedDomains(domains: readonly string[] | undefined): ReadonlySet<LegacyDocDomain> | null {
  if (domains === undefined || domains.length === 0) return null;
  const wanted = new Set<LegacyDocDomain>();
  for (const raw of domains) {
    const value = LEGACY_DOC_DOMAINS.find((domain) => domain === raw)
      ?? LEGACY_DOC_DOMAINS.find((domain) => LIST_SLUG[domain] === raw)
      ?? LEGACY_DOC_DOMAINS.find((domain) => DETAIL_SLUG[domain] === raw);
    if (value === undefined) {
      throw new Error(`不认识的单据域：${raw}（可选：${LEGACY_DOC_DOMAINS.join(' / ')}）`);
    }
    wanted.add(value);
  }
  return wanted;
}

function readList(root: string, domain: LegacyDocDomain): {
  rows: LegacyDocRow[];
  manifest: string;
  sha256: string;
  manifestSha256: string;
  startedAt: string | null;
} {
  const dir = path.join(root, LIST_SLUG[domain]);
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = readJson(manifestPath) as ListManifest;
  const pages = manifest.pages ?? [];
  const listKey = manifest.response?.listKey ?? 'list';
  const rows: LegacyDocRow[] = [];
  const hashes: string[] = [];
  for (const page of pages) {
    const target = ensureInside(dir, page.file);
    const bytes = readFileSync(target);
    const sha = sha256Of(bytes);
    if (page.sha256 !== undefined && page.sha256 !== sha) {
      throw new Error(`${page.file} 的 sha256 与清单不符`);
    }
    hashes.push(sha);
    const body = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
    const list = body[listKey];
    if (!Array.isArray(list)) throw new Error(`${page.file} 没有 ${listKey} 数组`);
    if (page.rows !== undefined && page.rows !== list.length) {
      throw new Error(`${page.file} 的行数与清单不符`);
    }
    for (const row of list) {
      if (!isRecord(row)) throw new Error(`${page.file} 有非对象行`);
      rows.push(row);
    }
  }
  if (manifest.rowCount !== undefined && manifest.rowCount !== rows.length) {
    throw new Error(`${LIST_SLUG[domain]} 的行数与清单不符（清单 ${manifest.rowCount}，实际 ${rows.length}）`);
  }
  return {
    rows,
    manifest: path.relative(root, manifestPath),
    sha256: sha256Of(hashes.join('\n')),
    manifestSha256: sha256Of(readFileSync(manifestPath)),
    startedAt: manifest.startedAt ?? null,
  };
}

function readDetails(root: string, domain: LegacyDocDomain): {
  byParent: Map<number, { detail: LegacyDocRow; lines: LegacyDocRow[] }>;
  manifestSha256: string;
  sha256: string;
  startedAt: string | null;
} {
  const dir = path.join(root, DETAIL_SLUG[domain]);
  const manifestPath = path.join(dir, 'manifest.json');
  const manifest = readJson(manifestPath) as { startedAt?: string };
  const indexText = readFileSync(path.join(dir, 'index.jsonl'), 'utf8');
  const byParent = new Map<number, { detail: LegacyDocRow; lines: LegacyDocRow[] }>();
  const hashes: string[] = [sha256Of(indexText)];
  for (const line of indexText.split(/\r?\n/u)) {
    if (line.trim() === '') continue;
    const entry = JSON.parse(line) as IndexEntry;
    if (entry.status !== 'ok' || entry.parentIndex === undefined || entry.keyHash === undefined) continue;
    const rawPath = ensureInside(path.join(dir, 'raw'), `${entry.keyHash}.json`);
    const bytes = readFileSync(rawPath);
    hashes.push(sha256Of(bytes));
    const body = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
    const data = isRecord(body.data) ? body.data : null;
    if (data === null) continue;
    const prodList = data.prodList;
    const lines = Array.isArray(prodList) ? prodList.filter(isRecord) : [];
    if (entry.lines !== undefined && entry.lines !== lines.length) {
      throw new Error(`${DETAIL_SLUG[domain]} 的明细行数与索引不符`);
    }
    byParent.set(entry.parentIndex, { detail: data, lines });
  }
  return {
    byParent,
    manifestSha256: sha256Of(readFileSync(manifestPath)),
    sha256: sha256Of(hashes.join('\n')),
    startedAt: manifest.startedAt ?? null,
  };
}

export function loadLegacyDocExport(options: {
  readonly dir: string;
  readonly domains?: readonly string[];
}): LoadedDocExport {
  const root = path.resolve(options.dir);
  const wanted = wantedDomains(options.domains);
  const domains: LoadedDocDomain[] = [];
  for (const domain of LEGACY_DOC_DOMAINS) {
    if (wanted !== null && !wanted.has(domain)) continue;
    const list = readList(root, domain);
    const details = readDetails(root, domain);
    const docs: LoadedDoc[] = list.rows.map((row, parentIndex) => {
      const key = rawText(row.key ?? row.billNo)?.trim() ?? '';
      const found = details.byParent.get(parentIndex);
      const detailBillNo = rawText(found?.detail.billNo)?.trim() ?? '';
      return {
        domain,
        parentIndex,
        key,
        listRow: row,
        detail: found?.detail ?? null,
        lines: found?.lines ?? [],
        detailMismatch: found !== undefined && detailBillNo !== '' && detailBillNo !== key,
      };
    });
    domains.push({
      domain,
      dir: path.join(root, LIST_SLUG[domain]),
      listManifest: list.manifest,
      sha256: sha256Of(`${list.sha256}\n${details.sha256}`),
      manifestSha256: sha256Of(`${list.manifestSha256}\n${details.manifestSha256}`),
      startedAt: [list.startedAt, details.startedAt].filter((value): value is string => value !== null).sort()[0] ?? null,
      docs,
    });
  }
  if (domains.length === 0) {
    throw new Error(`${root} 下没有可读的单据域`);
  }
  const startedAt = domains
    .map((domain) => domain.startedAt)
    .filter((value): value is string => value !== null)
    .sort()[0] ?? null;
  return {
    dir: root,
    exportBatch: path.basename(root),
    startedAt,
    domains,
  };
}

// ---------------------------------------------------------------------------
// 行级辅助
// ---------------------------------------------------------------------------

interface Context {
  readonly domain: LegacyDocDomain;
  readonly sourceKey: string;
  readonly issues: DocIssue[];
  blocked: boolean;
}

function issue(context: Context, code: DocIssueCode, field: string): void {
  context.issues.push({ sourceKey: context.sourceKey, field, code, message: MESSAGE[code] });
  if (BLOCKING.has(code)) context.blocked = true;
}

function rawText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return null;
}

function text(context: Context, value: unknown, field: string, max: number, required = false): string | null {
  const raw = rawText(value)?.trim() ?? '';
  if (raw === '') {
    if (required) issue(context, 'LEGACY_REQUIRED_EMPTY', field);
    return null;
  }
  if (raw.length > max) {
    issue(context, 'LEGACY_REQUIRED_EMPTY', field);
    return null;
  }
  return raw;
}

function truncatedText(context: Context, value: unknown, field: string, max: number): string | null {
  const raw = rawText(value)?.trim() ?? '';
  if (raw === '') return null;
  if (raw.length <= max) return raw;
  issue(context, 'LEGACY_VALUE_TRUNCATED', field);
  return raw.slice(0, max);
}

function numberValue(context: Context, value: unknown, field: string, options: { min?: number; integer?: boolean } = {}): number | null {
  if (value === undefined || value === null || rawText(value)?.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || (options.integer === true && !Number.isInteger(parsed))) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return null;
  }
  if (options.min !== undefined && parsed < options.min) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return null;
  }
  return Math.round(parsed * 10_000) / 10_000;
}

function localDateOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dateValue(context: Context, value: unknown, field: string, required = false): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) issue(context, 'LEGACY_REQUIRED_EMPTY', field);
    return null;
  }
  const rawValue = rawText(value);
  if (rawValue === null) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return null;
  }
  if (typeof value === 'number' || /^\d{10,13}$/u.test(rawValue)) {
    const millis = Number(rawValue) < 10_000_000_000 ? Number(rawValue) * 1000 : Number(rawValue);
    const date = new Date(millis);
    if (Number.isNaN(date.getTime())) {
      issue(context, 'LEGACY_VALUE_INVALID', field);
      return null;
    }
    return localDateOf(date);
  }
  const raw = rawValue.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(raw)) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return null;
  }
  return raw;
}

function timestampValue(context: Context, value: unknown, field: string, fallback: Date): Date {
  if (value === undefined || value === null || value === '') return fallback;
  const rawValue = rawText(value);
  if (rawValue === null) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return fallback;
  }
  const millis = typeof value === 'number'
    ? value
    : /^\d{10,13}$/u.test(rawValue)
      ? Number(rawValue)
      : Number.NaN;
  const date = Number.isNaN(millis) ? new Date(rawValue) : new Date(millis < 10_000_000_000 ? millis * 1000 : millis);
  if (Number.isNaN(date.getTime())) {
    issue(context, 'LEGACY_VALUE_INVALID', field);
    return fallback;
  }
  return date;
}

async function mappedId(db: Knex, domain: string, key: string): Promise<string | null> {
  const row = await db('legacy_code_mappings').where({ domain, legacy_key: key }).first<{ new_id: string | null }>('new_id');
  return row?.new_id ?? null;
}

async function resolveItem(db: Knex, code: string): Promise<string | null> {
  const mapped = await mappedId(db, 'item', code);
  if (mapped !== null) return mapped;
  const row = await db('items').where({ code }).first<{ id: string }>('id');
  return row?.id ?? null;
}

async function resolvePartner(db: Knex, kind: 'customer' | 'supplier', code: string): Promise<string | null> {
  const mapped = await mappedId(db, kind, code);
  if (mapped !== null) return mapped;
  const table = kind === 'customer' ? 'customers' : 'suppliers';
  const row = await db(table).where({ code }).first<{ id: string }>('id');
  return row?.id ?? null;
}

async function resolveWarehouse(db: Knex, value: string): Promise<string | null> {
  const mapped = await mappedId(db, 'warehouse', value);
  if (mapped !== null) return mapped;
  const row = await db('warehouses').where({ code: value }).orWhere({ name: value }).first<{ id: string }>('id');
  return row?.id ?? null;
}

/**
 * 行级仓库：先按行上的值解析仓库主数据，解析得到就用行仓库；
 * 解析不到（trial-02 的 `enterWarehouseCode` / `outWarehouseCode` 实际是父单号）
 * 回退单头仓库，并记一条非阻塞 issue。单头也没有仓库时才按原规则挡行。
 */
async function resolveLineWarehouse(
  options: PrepareOptions,
  lineContext: Context,
  line: LegacyDocRow,
  domain: LegacyDocDomain,
  headWarehouseId: string | null,
): Promise<string | null> {
  if (domain !== 'stock_in' && domain !== 'stock_out') return headWarehouseId;
  const raw = domain === 'stock_in' ? line.enterWarehouseCode : line.outWarehouseCode;
  const value = text(lineContext, raw, 'warehouseCode', 128);
  if (value === null) return headWarehouseId;
  if (options.db === null) return '__unchecked__';
  const resolved = await resolveWarehouse(options.db, value);
  if (resolved !== null) return resolved;
  issue(lineContext, 'LEGACY_OPTIONAL_REF_NOT_FOUND', 'warehouseCode');
  if (headWarehouseId !== null) return headWarehouseId;
  issue(lineContext, 'LEGACY_REF_NOT_FOUND', 'warehouseCode');
  return null;
}

/**
 * 出入库原因：往来侧优先（客户 / 供应商），其次按旧单据类型映射；
 * 类型查不到时落 other_in / other_out 并记非阻塞 issue。
 */
function stockReason(
  context: Context,
  domain: 'stock_in' | 'stock_out',
  partnerSide: 'customer' | 'supplier' | null,
  head: LegacyDocRow,
  hasOrder: boolean,
): string {
  if (domain === 'stock_in') {
    if (partnerSide === 'customer') return 'sales_return';
    const enter = rawText(head.enterType)?.trim() ?? '';
    const bill = rawText(head.billType)?.trim() ?? '';
    const mapped = STOCK_IN_TYPE_REASON[enter] ?? STOCK_IN_TYPE_REASON[bill];
    if (mapped !== undefined) return mapped;
    if (enter === '' && bill === '') return hasOrder ? 'purchase_receipt' : 'other_in';
    issue(context, 'LEGACY_VALUE_UNMAPPED', 'enterType');
    return 'other_in';
  }
  if (partnerSide === 'supplier') return 'purchase_return';
  const out = rawText(head.outType)?.trim() ?? '';
  const bill = rawText(head.billType)?.trim() ?? '';
  const mapped = STOCK_OUT_TYPE_REASON[out] ?? STOCK_OUT_TYPE_REASON[bill];
  if (mapped !== undefined) return mapped;
  if (out === '' && bill === '') return hasOrder ? 'sales_issue' : 'other_out';
  issue(context, 'LEGACY_VALUE_UNMAPPED', 'outType');
  return 'other_out';
}

// ---------------------------------------------------------------------------
// 计划结构
// ---------------------------------------------------------------------------

interface DocHeadPlan {
  readonly id: string;
  readonly domain: LegacyDocDomain;
  readonly legacyKey: string;
  readonly sourceKey: string;
  readonly values: Record<string, unknown>;
  readonly lines: readonly Record<string, unknown>[];
}

interface DocLinePatch {
  readonly domain: LegacyDocDomain;
  readonly headId: string;
  readonly sourceKey: string;
  readonly lines: readonly Record<string, unknown>[];
}

interface DocDomainResult {
  readonly domain: LegacyDocDomain;
  readonly readDocs: number;
  readonly plans: readonly DocHeadPlan[];
  readonly linePatches: readonly DocLinePatch[];
  readonly issues: readonly DocIssue[];
  readonly errorCount: number;
  readonly lineCount: number;
  readonly mappedKeys: readonly string[];
}

interface PrepareOptions {
  readonly db: Knex | null;
  readonly actorId: string;
  readonly now: Date;
  readonly batchStartedAt: Date;
}

function resultOf(
  domain: LegacyDocDomain,
  readDocs: number,
  plans: readonly DocHeadPlan[],
  linePatches: readonly DocLinePatch[],
  issues: readonly DocIssue[],
  lineCount: number,
  mappedKeys: readonly string[] = [],
): DocDomainResult {
  return {
    domain,
    readDocs,
    plans,
    linePatches,
    issues,
    errorCount: issues.filter((entry) => BLOCKING.has(entry.code)).length,
    lineCount,
    mappedKeys,
  };
}

/**
 * 供应商编号：`supplierCode` 优先，缺失时回退旧系统出库单上的 `fkSupplierNo`。
 * 两个字段都有值且不一致时按 `supplierCode` 落库，并记一条非阻塞 issue —— 不静默取后者。
 */
function supplierCodeOf(context: Context, head: LegacyDocRow): string | null {
  const supplierCode = text(context, head.supplierCode, 'supplierCode', 64);
  if (supplierCode !== null) {
    const fkSupplierNo = rawText(head.fkSupplierNo)?.trim() ?? '';
    if (fkSupplierNo !== '' && fkSupplierNo !== supplierCode) {
      issue(context, 'LEGACY_VALUE_CONFLICT', 'supplierCode');
    }
    return supplierCode;
  }
  return text(context, head.fkSupplierNo, 'fkSupplierNo', 64);
}

async function prepareDoc(
  doc: LoadedDoc,
  context: Context,
  options: PrepareOptions,
): Promise<{ head: Record<string, unknown>; lines: Record<string, unknown>[] } | null> {
  const { domain, listRow, detail, lines } = doc;
  const key = doc.key;
  const head = { ...listRow, ...(detail ?? {}) };
  // 行表在 detail.data.prodList；detail 不存在时头照迁、行进 issue。
  if (detail === null) issue(context, 'LEGACY_DOC_LINES_MISSING', 'prodList');
  if (doc.detailMismatch) issue(context, 'LEGACY_DOC_DETAIL_MISMATCH', 'billNo');

  const record: Record<string, unknown> = {
    id: randomUUID(),
    source_system: 'legacy',
    source_key: key,
    created_by_id: options.actorId,
    created_at: timestampValue(context, head.addedTime, 'addedTime', options.batchStartedAt),
    updated_at: timestampValue(context, head.updatedTime, 'updatedTime', options.batchStartedAt),
  };

  let partnerSide: 'customer' | 'supplier' | null = null;
  let partnerCode: string | null = null;
  let partnerField = '';
  if (domain === 'purchase_order') {
    partnerSide = 'supplier';
    partnerField = 'supplierCode';
    partnerCode = supplierCodeOf(context, head);
  } else if (domain === 'sales_order') {
    partnerSide = 'customer';
    partnerField = 'customerNo';
    partnerCode = text(context, head.customerNo ?? head.customerCode ?? head.fkCustomerNo, 'customerNo', 64);
  } else if (domain === 'stock_in') {
    const supplierCode = supplierCodeOf(context, head);
    const customerCode = text(context, head.customerCode ?? head.customerNo ?? head.fkCustomerNo, 'customerCode', 64);
    if (supplierCode !== null) {
      partnerSide = 'supplier';
      partnerField = 'supplierCode';
      partnerCode = supplierCode;
    } else if (customerCode !== null) {
      partnerSide = 'customer';
      partnerField = 'customerCode';
      partnerCode = customerCode;
    }
  } else {
    const customerCode = text(context, head.customerNo ?? head.customerCode ?? head.fkCustomerNo, 'customerNo', 64);
    const supplierCode = supplierCodeOf(context, head);
    if (customerCode !== null) {
      partnerSide = 'customer';
      partnerField = 'customerNo';
      partnerCode = customerCode;
    } else if (supplierCode !== null) {
      partnerSide = 'supplier';
      partnerField = 'supplierCode';
      partnerCode = supplierCode;
    }
  }
  let partnerId: string | null = null;
  if (partnerCode !== null && partnerSide !== null) {
    if (options.db === null) partnerId = '__unchecked__';
    else {
      partnerId = await resolvePartner(options.db, partnerSide, partnerCode);
      if (partnerId === null) issue(context, 'LEGACY_REF_NOT_FOUND', partnerField);
    }
  }

  const warehouseName = text(context, head.warehouseName, 'warehouseName', 128);
  let warehouseId: string | null = null;
  if (warehouseName !== null) {
    if (options.db === null) warehouseId = '__unchecked__';
    else {
      warehouseId = await resolveWarehouse(options.db, warehouseName);
      if (warehouseId === null) {
        issue(
          context,
          domain === 'stock_in' || domain === 'stock_out'
            ? 'LEGACY_REF_NOT_FOUND'
            : 'LEGACY_OPTIONAL_REF_NOT_FOUND',
          'warehouseName',
        );
      }
    }
  }

  const included = numberValue(context, head.aggregateAmount, 'aggregateAmount', { min: 0 });
  const tax = numberValue(context, head.taxAllAmount, 'taxAllAmount', { min: 0 });
  const discount = numberValue(context, head.discountAmount, 'discountAmount', { min: 0 }) ?? 0;
  const lineQty = lines.reduce((sum, line) => sum + (Number(line.quantity ?? line.recQuantity ?? 0) || 0), 0);
  const totalQty = numberValue(context, head.totalQuantity, 'totalQuantity', { min: 0 }) ?? Math.round(lineQty * 10_000) / 10_000;
  const taxIncluded = included ?? 0;
  const taxTotal = tax ?? 0;
  const taxExcluded = Math.round((taxIncluded - taxTotal) * 10_000) / 10_000;

  if (domain === 'purchase_order' || domain === 'sales_order') {
    const state = rawText(head.state)?.trim() ?? '';
    if (state !== '0' && state !== '1') {
      issue(context, 'LEGACY_STATUS_UNMAPPED', 'state');
    }
    const doneOf = (line: LegacyDocRow): { qty: number; done: number } => ({
      qty: Number(line.quantity ?? 0) || 0,
      done: domain === 'purchase_order'
        ? Number(line.quantityDelivered ?? line.recQuantity ?? 0) || 0
        : Number(line.actualNum ?? line.outNum ?? line.receiverQuantity ?? 0) || 0,
    });
    const allDone = lines.length > 0 && lines.every((line) => {
      const { qty, done } = doneOf(line);
      return qty <= 0 || done >= qty;
    });
    const anyDone = lines.some((line) => doneOf(line).done > 0);
    const status = state === '1' || allDone
      ? (domain === 'purchase_order' ? 'received' : 'shipped')
      : anyDone
        ? (domain === 'purchase_order' ? 'partially_received' : 'partially_shipped')
        : 'ordered';
    record.order_no = key;
    record.order_date = dateValue(context, domain === 'purchase_order' ? head.purchaseOrderDate : head.saleOrderDate, 'orderDate', true);
    record.status = status;
    record.remark = text(context, head.prodAbstract, 'remark', 1000) ?? '';
    record.submitted_at = timestampValue(context, head.approvedTime, 'approvedTime', options.batchStartedAt);
    record.warehouse_id = warehouseId;
    record.contact_name = text(context, domain === 'purchase_order' ? head.supplierContacterName ?? head.ourContacterName : head.customerContacterName, 'contactName', 64);
    record.contact_phone = text(context, domain === 'purchase_order' ? head.supplierMobile ?? head.ourTelNo : head.customerTelNo, 'contactPhone', 64);
    record.delivery_address = text(context, head.deliveryAddress, 'deliveryAddress', 512);
    record.settlement_code = null;
    record.project_code = null;
    record.handler_user_id = null;
    record.total_qty = totalQty;
    record.tax_included_total = taxIncluded;
    record.tax_excluded_total = taxExcluded;
    record.tax_total = taxTotal;
    record.payable_total = taxIncluded;
    record.discount_amount = discount;
    record.latest_delivery_date = dateValue(context, head.latestDeliveryDate, 'latestDeliveryDate');
    if (domain === 'purchase_order') {
      record.supplier_id = partnerId;
      record.paid_amount = numberValue(context, head.payAmount, 'payAmount', { min: 0 }) ?? 0;
      record.invoiced_amount = numberValue(context, head.invoiceAmount, 'invoiceAmount', { min: 0 }) ?? 0;
    } else {
      record.customer_id = partnerId;
      record.customer_order_no = text(context, head.customerOrderNo, 'customerOrderNo', 64);
      record.received_amount = numberValue(context, head.payAmount, 'payAmount', { min: 0 }) ?? 0;
      record.invoiced_amount = numberValue(context, head.invoiceAmount, 'invoiceAmount', { min: 0 }) ?? 0;
    }
  } else {
    const hasPo = text(context, head.fkPurchaseOrderBillNo, 'fkPurchaseOrderBillNo', 64) !== null;
    const hasSo = text(context, head.fkSaleOrderBillNo, 'fkSaleOrderBillNo', 64) !== null;
    record.doc_no = key;
    record.doc_type = domain === 'stock_in' ? 'in' : 'out';
    record.reason = stockReason(
      context,
      domain === 'stock_in' ? 'stock_in' : 'stock_out',
      partnerSide,
      head,
      domain === 'stock_in' ? hasPo : hasSo,
    );
    record.status = 'posted';
    record.remark = text(context, head.prodAbstract ?? head.remarks, 'remark', 1000) ?? '';
    record.source_type = null;
    record.source_id = null;
    record.posted_at = timestampValue(context, head.approvedTime ?? head.addedTime, 'approvedTime', options.batchStartedAt);
    record.posted_by_id = options.actorId;
    record.doc_date = dateValue(context, domain === 'stock_in' ? head.enterDate : head.outDate, 'docDate', true);
    record.partner_id = partnerId;
    record.contact_name = text(context, head.customerContacterName ?? head.supplierContacterName ?? head.ourContacterName, 'contactName', 64);
    record.contact_phone = text(context, head.customerTelNo ?? head.supplierMobile, 'contactPhone', 64);
    record.delivery_address = text(context, domain === 'stock_in' ? head.enterAddress : head.outAddress, 'deliveryAddress', 512);
    record.customer_order_no = text(context, head.customerOrderNo, 'customerOrderNo', 64);
    record.project_code = null;
    record.handler_user_id = null;
    record.total_qty = totalQty;
    record.tax_included_total = taxIncluded;
    record.tax_excluded_total = taxExcluded;
    record.tax_total = taxTotal;
    record.payable_total = taxIncluded;
    record.discount_amount = discount;
    record.print_count = 0;
  }

  if (context.blocked) return null;

  const lineRecords: Record<string, unknown>[] = [];
  for (const [index, line] of lines.entries()) {
    const lineContext: Context = {
      domain,
      sourceKey: `${key}#${index + 1}`,
      issues: context.issues,
      blocked: false,
    };
    const itemCode = text(lineContext, line.productCode ?? line.prodNo ?? line.prodCustomNo, 'itemCode', 128, true);
    const qty = numberValue(lineContext, line.quantity ?? line.recQuantity, 'quantity', { min: 0 });
    if (qty === null && !lineContext.blocked) issue(lineContext, 'LEGACY_REQUIRED_EMPTY', 'quantity');
    let itemId: string | null = null;
    if (itemCode !== null) {
      if (options.db === null) itemId = '__unchecked__';
      else {
        itemId = await resolveItem(options.db, itemCode);
        if (itemId === null) issue(lineContext, 'LEGACY_REF_NOT_FOUND', 'itemCode');
      }
    }
    const lineWarehouseId = await resolveLineWarehouse(options, lineContext, line, domain, warehouseId);
    if (lineContext.blocked || itemId === null || qty === null) continue;
    const lineRecord: Record<string, unknown> = {
      id: randomUUID(),
      item_id: itemId,
      qty,
      tax_rate: numberValue(lineContext, line.taxRate, 'taxRate', { min: 0 }),
      tax_excluded_price: numberValue(lineContext, line.untaxedPrice, 'untaxedPrice', { min: 0 }),
      tax_excluded_amount: numberValue(lineContext, line.untaxedAmount, 'untaxedAmount', { min: 0 }),
      tax_amount: numberValue(lineContext, line.tax, 'tax', { min: 0 }),
      tax_included_amount: numberValue(lineContext, line.amount, 'amount', { min: 0 }),
      note: truncatedText(lineContext, line.remarks, 'remarks', 500),
    };
    if (domain === 'purchase_order' || domain === 'sales_order') {
      lineRecord.order_id = record.id;
      lineRecord.price = numberValue(lineContext, line.unitPrice ?? line.orderPrice, 'unitPrice', { min: 0 });
      if (domain === 'purchase_order') {
        const done = numberValue(lineContext, line.quantityDelivered ?? line.recQuantity, 'receivedQty', { min: 0 }) ?? 0;
        if (done > qty) issue(lineContext, 'LEGACY_QTY_OVERFLOW', 'receivedQty');
        lineRecord.received_qty = done;
        lineRecord.legacy_received_qty = done;
      } else {
        const done = numberValue(lineContext, line.actualNum ?? line.outNum ?? line.receiverQuantity, 'shippedQty', { min: 0 }) ?? 0;
        if (done > qty) issue(lineContext, 'LEGACY_QTY_OVERFLOW', 'shippedQty');
        lineRecord.shipped_qty = done;
        lineRecord.legacy_shipped_qty = done;
      }
      lineRecord.delivery_date = dateValue(lineContext, line.deliveryDeadlineDate, 'deliveryDeadlineDate');
    } else {
      lineRecord.doc_id = record.id;
      lineRecord.warehouse_id = lineWarehouseId;
      lineRecord.batch_no = '';
      lineRecord.tax_included_price = numberValue(lineContext, line.unitPrice ?? line.orderPrice, 'unitPrice', { min: 0 });
    }
    if (lineContext.blocked) continue;
    lineRecords.push(lineRecord);
  }

  if (context.blocked) return null;
  return { head: record, lines: lineRecords };
}

function lineTableOf(domain: LegacyDocDomain): { table: string; fk: string } {
  if (domain === 'purchase_order') return { table: 'purchase_order_lines', fk: 'order_id' };
  if (domain === 'sales_order') return { table: 'sales_order_lines', fk: 'order_id' };
  return { table: 'stock_doc_lines', fk: 'doc_id' };
}

async function buildPatchLines(
  doc: LoadedDoc,
  headId: string,
  options: PrepareOptions,
  issues: DocIssue[],
): Promise<readonly Record<string, unknown>[] | null> {
  const { domain, lines } = doc;
  let headWarehouseId: string | null = null;
  if (domain === 'stock_in' || domain === 'stock_out') {
    if (options.db !== null) {
      const head = { ...doc.listRow, ...(doc.detail ?? {}) };
      const headWarehouse = rawText(head.warehouseName)?.trim() ?? '';
      if (headWarehouse !== '') headWarehouseId = await resolveWarehouse(options.db, headWarehouse);
    }
  }
  let blocked = false;
  const records: Record<string, unknown>[] = [];
  for (const [index, line] of lines.entries()) {
    const lineContext: Context = {
      domain,
      sourceKey: `${doc.key}#${index + 1}`,
      issues,
      blocked: false,
    };
    const itemCode = text(lineContext, line.productCode ?? line.prodNo ?? line.prodCustomNo, 'itemCode', 128, true);
    const qty = numberValue(lineContext, line.quantity ?? line.recQuantity, 'quantity', { min: 0 });
    if (qty === null && !lineContext.blocked) issue(lineContext, 'LEGACY_REQUIRED_EMPTY', 'quantity');
    let itemId: string | null = null;
    if (itemCode !== null) {
      if (options.db === null) itemId = '__unchecked__';
      else {
        itemId = await resolveItem(options.db, itemCode);
        if (itemId === null) issue(lineContext, 'LEGACY_REF_NOT_FOUND', 'itemCode');
      }
    }
    const lineWarehouseId = await resolveLineWarehouse(options, lineContext, line, domain, headWarehouseId);
    if (lineContext.blocked || itemId === null || qty === null) {
      blocked = true;
      continue;
    }
    const record: Record<string, unknown> = {
      id: randomUUID(),
      item_id: itemId,
      qty,
      tax_rate: numberValue(lineContext, line.taxRate, 'taxRate', { min: 0 }),
      tax_excluded_price: numberValue(lineContext, line.untaxedPrice, 'untaxedPrice', { min: 0 }),
      tax_excluded_amount: numberValue(lineContext, line.untaxedAmount, 'untaxedAmount', { min: 0 }),
      tax_amount: numberValue(lineContext, line.tax, 'tax', { min: 0 }),
      tax_included_amount: numberValue(lineContext, line.amount, 'amount', { min: 0 }),
      note: truncatedText(lineContext, line.remarks, 'remarks', 500),
    };
    if (domain === 'purchase_order' || domain === 'sales_order') {
      record.order_id = headId;
      record.price = numberValue(lineContext, line.unitPrice ?? line.orderPrice, 'unitPrice', { min: 0 });
      if (domain === 'purchase_order') {
        const done = numberValue(lineContext, line.quantityDelivered ?? line.recQuantity, 'receivedQty', { min: 0 }) ?? 0;
        if (done > qty) issue(lineContext, 'LEGACY_QTY_OVERFLOW', 'receivedQty');
        record.received_qty = done;
        record.legacy_received_qty = done;
      } else {
        const done = numberValue(lineContext, line.actualNum ?? line.outNum ?? line.receiverQuantity, 'shippedQty', { min: 0 }) ?? 0;
        if (done > qty) issue(lineContext, 'LEGACY_QTY_OVERFLOW', 'shippedQty');
        record.shipped_qty = done;
        record.legacy_shipped_qty = done;
      }
      record.delivery_date = dateValue(lineContext, line.deliveryDeadlineDate, 'deliveryDeadlineDate');
    } else {
      record.doc_id = headId;
      record.warehouse_id = lineWarehouseId;
      record.batch_no = '';
      record.tax_included_price = numberValue(lineContext, line.unitPrice ?? line.orderPrice, 'unitPrice', { min: 0 });
    }
    if (lineContext.blocked) {
      blocked = true;
      continue;
    }
    records.push(record);
  }
  return blocked ? null : records;
}

async function prepareDomain(
  domain: LegacyDocDomain,
  docs: readonly LoadedDoc[],
  options: PrepareOptions,
): Promise<DocDomainResult> {
  const issues: DocIssue[] = [];
  const plans: DocHeadPlan[] = [];
  const linePatches: DocLinePatch[] = [];
  const mappedKeys: string[] = [];
  const seenKeys = new Set<string>();
  const headTable = HEAD_TABLE[domain];

  for (const doc of docs) {
    const context: Context = {
      domain,
      sourceKey: doc.key === '' ? `parent:${doc.parentIndex}` : doc.key,
      issues,
      blocked: false,
    };
    if (doc.key === '') {
      issue(context, 'LEGACY_REQUIRED_EMPTY', 'key');
      continue;
    }
    const legacyKey = `${domain}:${doc.key}`;
    if (seenKeys.has(doc.key)) {
      issue(context, 'LEGACY_CODE_DUPLICATE', 'key');
      continue;
    }
    seenKeys.add(doc.key);
    if (options.db !== null) {
      const mapped = await mappedId(options.db, 'doc', legacyKey);
      if (mapped !== null) {
        mappedKeys.push(legacyKey);
        const { table, fk } = lineTableOf(domain);
        const existing = await options.db(table).where({ [fk]: mapped }).count<{ count: string }>('* as count').first();
        if (doc.lines.length > 0 && Number(existing?.count ?? 0) === 0) {
          const patchLines = await buildPatchLines(doc, mapped, options, issues);
          if (patchLines !== null && patchLines.length > 0) {
            linePatches.push({ domain, headId: mapped, sourceKey: doc.key, lines: patchLines });
          }
        }
        continue;
      }
      const taken = await options.db(headTable).where(domain === 'purchase_order' || domain === 'sales_order' ? { order_no: doc.key } : { doc_no: doc.key }).first<{ id: string }>('id');
      if (taken !== undefined) {
        issue(
          context,
          'LEGACY_CODE_TAKEN',
          domain === 'purchase_order' || domain === 'sales_order' ? 'order_no' : 'doc_no',
        );
      }
    }
    const prepared = await prepareDoc(doc, context, options);
    if (prepared === null || context.blocked) continue;
    plans.push({
      id: String(prepared.head.id),
      domain,
      legacyKey,
      sourceKey: doc.key,
      values: prepared.head,
      lines: prepared.lines,
    });
  }

  return resultOf(
    domain,
    docs.length,
    plans,
    linePatches,
    issues,
    plans.reduce((sum, plan) => sum + plan.lines.length, 0)
      + linePatches.reduce((sum, patch) => sum + patch.lines.length, 0),
    mappedKeys,
  );
}

// ---------------------------------------------------------------------------
// 写库与报告
// ---------------------------------------------------------------------------

async function insertMapping(db: Knex, domain: string, legacyKey: string, newCode: string, newTable: string, newId: string): Promise<void> {
  await db('legacy_code_mappings').insert({
    id: randomUUID(), domain, legacy_key: legacyKey, new_code: newCode, new_table: newTable, new_id: newId, note: null,
  }).onConflict(['domain', 'legacy_key']).ignore();
}

async function writeDomain(db: Knex, result: DocDomainResult): Promise<void> {
  for (const plan of result.plans) {
    if (plan.domain === 'purchase_order') {
      await db('purchase_orders').insert(plan.values);
      for (const line of plan.lines) await db('purchase_order_lines').insert(line);
    } else if (plan.domain === 'sales_order') {
      await db('sales_orders').insert(plan.values);
      for (const line of plan.lines) await db('sales_order_lines').insert(line);
    } else {
      await db('stock_docs').insert(plan.values);
      for (const line of plan.lines) await db('stock_doc_lines').insert(line);
    }
    await insertMapping(db, 'doc', plan.legacyKey, plan.sourceKey, HEAD_TABLE[plan.domain], plan.id);
  }
  for (const patch of result.linePatches) {
    const { table } = lineTableOf(patch.domain);
    for (const line of patch.lines) await db(table).insert(line);
    const totalQty = Math.round(patch.lines.reduce((sum, line) => sum + (Number(line.qty) || 0), 0) * 10_000) / 10_000;
    await db(HEAD_TABLE[patch.domain]).where({ id: patch.headId }).update({ total_qty: totalQty });
    await db('legacy_import_issues')
      .where({ source_key: patch.sourceKey, field: 'prodList', reason: 'LEGACY_DOC_LINES_MISSING' })
      .del();
  }
}

export interface DocDomainReport {
  readonly domain: LegacyDocDomain;
  readonly label: string;
  readonly readDocs: number;
  readonly wouldCreate: number;
  readonly wouldSkip: number;
  readonly lineCount: number;
  readonly errorCount: number;
  readonly tables: readonly string[];
}

export interface DocImportReport {
  readonly mode: 'plan' | 'dry-run' | 'apply';
  readonly idemKey: string;
  readonly exportBatch: string;
  readonly domains: readonly DocDomainReport[];
  readonly issues: readonly DocIssue[];
  readonly linkEdges: number;
  readonly amountTotal: null;
  readonly reconciledAt: string;
}

export interface RunDocImportOptions {
  readonly mode: 'plan' | 'dry-run' | 'apply';
  readonly actorId?: string;
  readonly now?: Date;
}

function idemKeyFor(domain: LoadedDocDomain, exportBatch: string): string {
  return sha256Of(JSON.stringify({
    version: LEGACY_DOC_IMPORT_VERSION,
    exportBatch,
    domain: domain.domain,
    sha256: domain.sha256,
    manifestSha256: domain.manifestSha256,
    docs: domain.docs.length,
  }));
}

function exportIdemKey(data: LoadedDocExport): string {
  return sha256Of(JSON.stringify({
    version: LEGACY_DOC_IMPORT_VERSION,
    exportBatch: data.exportBatch,
    domains: data.domains.map((domain) => ({
      domain: domain.domain, sha256: domain.sha256, manifestSha256: domain.manifestSha256, docs: domain.docs.length,
    })),
  }));
}

function countsOf(result: DocDomainResult, create: number, skip: number): Record<string, unknown> {
  return {
    readDocs: result.readDocs,
    wouldCreate: create,
    wouldSkip: skip,
    patchedLines: result.linePatches.reduce((sum, patch) => sum + patch.lines.length, 0),
    lineCount: result.lineCount,
    errorCount: result.errorCount,
  };
}

async function insertIssues(db: Knex, batchId: string, issues: readonly DocIssue[]): Promise<void> {
  await db('legacy_import_issues').where({ batch_id: batchId }).del();
  if (issues.length === 0) return;
  await db('legacy_import_issues').insert(issues.map((entry) => ({
    id: randomUUID(),
    batch_id: batchId,
    source_key: entry.sourceKey.slice(0, 128),
    field: entry.field,
    legacy_value: null,
    reason: entry.code,
    status: 'open',
  })));
}


async function issuesOfBatch(db: Knex, batchId: string): Promise<DocIssue[]> {
  const rows = await db('legacy_import_issues')
    .where({ batch_id: batchId })
    .orderBy('source_key')
    .orderBy('field')
    .select<{ source_key: string; field: string; reason: string | null }[]>('source_key', 'field', 'reason');
  return rows.map((row) => {
    const code = (row.reason ?? 'LEGACY_VALUE_INVALID') as DocIssueCode;
    return { sourceKey: row.source_key, field: row.field, code, message: MESSAGE[code] ?? MESSAGE.LEGACY_VALUE_INVALID };
  });
}

function reportOf(
  domain: LoadedDocDomain,
  result: DocDomainResult,
  create: number,
  skip: number,
  issues: readonly DocIssue[],
): DocDomainReport & { readonly issues: readonly DocIssue[] } {
  return {
    domain: domain.domain,
    label: DOMAIN_LABEL[domain.domain],
    readDocs: result.readDocs,
    wouldCreate: create,
    wouldSkip: skip,
    lineCount: result.lineCount,
    errorCount: result.errorCount,
    tables: DOC_DOMAIN_TABLES[domain.domain],
    issues,
  };
}

async function executeDomain(
  db: Knex,
  loaded: LoadedDocDomain,
  options: { readonly actorId: string; readonly now: Date; readonly exportBatch: string; readonly exportDir: string },
  onPrepared?: (prepared: DocDomainResult) => void,
): Promise<DocDomainReport & { readonly issues: readonly DocIssue[] }> {
  const idemKey = idemKeyFor(loaded, options.exportBatch);
  const started = loaded.startedAt === null ? null : new Date(loaded.startedAt);
  const prepared = await prepareDomain(loaded.domain, loaded.docs, {
    db,
    actorId: options.actorId,
    now: options.now,
    batchStartedAt: started !== null && !Number.isNaN(started.getTime()) ? started : options.now,
  });
  onPrepared?.(prepared);
  const existing = await db('legacy_import_batches').where({ idem_key: idemKey }).first<{ id: string }>('id');
  const batchId = existing?.id ?? randomUUID();
  if (existing === undefined) {
    await db('legacy_import_batches').insert({
      id: batchId,
      idem_key: idemKey,
      dir: options.exportDir,
      manifest_sha256: loaded.manifestSha256,
      phase: 'running',
      checkpoint: JSON.stringify({ completed: [] }),
      counts: JSON.stringify(countsOf(prepared, prepared.plans.length, prepared.mappedKeys.length)),
      started_at: options.now,
      finished_at: null,
    });
  }
  await insertIssues(db, batchId, prepared.issues);
  if (prepared.errorCount > 0) {
    await db('legacy_import_batches').where({ id: batchId }).update({
      phase: 'failed',
      counts: JSON.stringify(countsOf(prepared, prepared.plans.length, prepared.mappedKeys.length)),
      finished_at: options.now,
    });
    return reportOf(loaded, prepared, prepared.plans.length, prepared.mappedKeys.length, prepared.issues);
  }
  await writeDomain(db, prepared);
  await db('legacy_import_batches').where({ id: batchId }).update({
    phase: 'completed',
    checkpoint: JSON.stringify({ completed: [...prepared.mappedKeys, ...prepared.plans.map((plan) => plan.legacyKey)] }),
    counts: JSON.stringify(countsOf(prepared, prepared.plans.length, prepared.mappedKeys.length)),
    finished_at: options.now,
  });
  return reportOf(loaded, prepared, prepared.plans.length, prepared.mappedKeys.length, prepared.issues);
}

interface DocLinkCandidate {
  readonly fromDomain: 'purchase_order' | 'sales_order';
  readonly fromKey: string;
  readonly toDomain: 'stock_in' | 'stock_out';
  readonly toKey: string;
  readonly relation: 'order_to_inbound' | 'order_to_outbound';
  readonly field: string;
}

function planLinks(data: LoadedDocExport): DocLinkCandidate[] {
  const result: DocLinkCandidate[] = [];
  for (const domain of data.domains) {
    if (domain.domain !== 'stock_in' && domain.domain !== 'stock_out') continue;
    for (const doc of domain.docs) {
      const field = domain.domain === 'stock_in' ? 'fkPurchaseOrderBillNo' : 'fkSaleOrderBillNo';
      const fromKey = rawText(doc.listRow[field])?.trim() ?? rawText(doc.detail?.[field])?.trim() ?? '';
      if (fromKey === '') continue;
      result.push({
        fromDomain: domain.domain === 'stock_in' ? 'purchase_order' : 'sales_order',
        fromKey,
        toDomain: domain.domain,
        toKey: doc.key,
        relation: domain.domain === 'stock_in' ? 'order_to_inbound' : 'order_to_outbound',
        field,
      });
    }
  }
  return result;
}

async function applyLinks(
  db: Knex,
  data: LoadedDocExport,
  exportDir: string,
  now: Date,
): Promise<{ linkEdges: number; issues: DocIssue[] }> {
  const candidates = planLinks(data);
  const issues: DocIssue[] = [];
  let linkEdges = 0;
  const idemKey = sha256Of(JSON.stringify({
    version: LEGACY_DOC_IMPORT_VERSION,
    kind: 'links',
    exportBatch: data.exportBatch,
    domains: data.domains.map((domain) => `${domain.domain}:${domain.sha256}`),
  }));
  const existing = await db('legacy_import_batches').where({ idem_key: idemKey }).first<{ id: string }>('id');
  const batchId = existing?.id ?? randomUUID();
  if (existing === undefined) {
    await db('legacy_import_batches').insert({
      id: batchId,
      idem_key: idemKey,
      dir: exportDir,
      manifest_sha256: sha256Of(data.domains.map((domain) => domain.manifestSha256).join('\n')),
      phase: 'running',
      checkpoint: JSON.stringify({ completed: [] }),
      counts: JSON.stringify({ linkEdges: 0, missingEndpoints: 0 }),
      started_at: now,
      finished_at: null,
    });
  }
  for (const candidate of candidates) {
    const fromMapped = await mappedId(db, 'doc', `${candidate.fromDomain}:${candidate.fromKey}`);
    const toMapped = await mappedId(db, 'doc', `${candidate.toDomain}:${candidate.toKey}`);
    if (fromMapped === null || toMapped === null) {
      issues.push({
        sourceKey: `${candidate.toDomain}:${candidate.toKey}`,
        field: candidate.field,
        code: 'LEGACY_LINK_ENDPOINT_MISSING',
        message: MESSAGE.LEGACY_LINK_ENDPOINT_MISSING,
      });
      continue;
    }
    await db('legacy_doc_links').insert({
      id: randomUUID(),
      from_domain: candidate.fromDomain,
      from_source_key: candidate.fromKey,
      to_domain: candidate.toDomain,
      to_source_key: candidate.toKey,
      relation: candidate.relation,
    }).onConflict(['from_domain', 'from_source_key', 'to_domain', 'to_source_key', 'relation']).ignore();
    linkEdges += 1;
  }
  await insertIssues(db, batchId, issues);
  await db('legacy_import_batches').where({ id: batchId }).update({
    phase: issues.length === 0 ? 'completed' : 'failed',
    checkpoint: JSON.stringify({
      completed: candidates.filter((candidate) => !issues.some((entry) => entry.sourceKey === `${candidate.toDomain}:${candidate.toKey}`))
        .map((candidate) => `${candidate.fromDomain}:${candidate.fromKey}->${candidate.toDomain}:${candidate.toKey}`),
    }),
    counts: JSON.stringify({ linkEdges, missingEndpoints: issues.length }),
    finished_at: now,
  });
  return { linkEdges, issues };
}

export async function runLegacyDocImport(
  db: Knex | null,
  data: LoadedDocExport,
  options: RunDocImportOptions,
): Promise<DocImportReport> {
  const now = options.now ?? new Date();
  const reports: DocDomainReport[] = [];
  const issues: DocIssue[] = [];
  if (options.mode === 'plan') {
    for (const loaded of data.domains) {
      const prepared = await prepareDomain(loaded.domain, loaded.docs, {
        db: null, actorId: '', now: new Date(0), batchStartedAt: new Date(0),
      });
      const report = reportOf(loaded, prepared, prepared.plans.length, 0, prepared.issues);
      reports.push(report);
      issues.push(...prepared.issues);
    }
    return {
      mode: 'plan', idemKey: exportIdemKey(data), exportBatch: data.exportBatch,
      domains: reports, issues, linkEdges: planLinks(data).length, amountTotal: null, reconciledAt: now.toISOString(),
    };
  }
  if (db === null) throw new Error('dry-run / apply 需要数据库连接');
  if (options.actorId === undefined || options.actorId.trim() === '') {
    throw new Error('dry-run / apply 需要 --actor（迁移专用账号 id）');
  }
  let linkEdges = 0;
  if (options.mode === 'dry-run') {
    try {
      await db.transaction(async (tx) => {
        for (const loaded of data.domains) {
          const report = await executeDomain(tx, loaded, {
            actorId: options.actorId!, now, exportBatch: data.exportBatch, exportDir: data.dir,
          });
          reports.push(report);
          issues.push(...report.issues);
        }
        const links = await applyLinks(tx, data, data.dir, now);
        linkEdges = links.linkEdges;
        issues.push(...links.issues);
        throw new RollbackAll();
      });
    } catch (error) {
      if (!(error instanceof RollbackAll)) throw error;
    }
    return {
      mode: 'dry-run', idemKey: exportIdemKey(data), exportBatch: data.exportBatch,
      domains: reports, issues, linkEdges: linkEdges, amountTotal: null, reconciledAt: now.toISOString(),
    };
  }
  for (const loaded of data.domains) {
    const idemKey = idemKeyFor(loaded, data.exportBatch);
    const finished = await db('legacy_import_batches')
      .where({ idem_key: idemKey })
      .first<{ id: string; phase: string; counts: Record<string, unknown> | null }>('id', 'phase', 'counts');
    if (finished !== undefined && finished.phase === 'completed') {
      const counts = finished.counts ?? {};
      const batchIssues = await issuesOfBatch(db, finished.id);
      reports.push({
        domain: loaded.domain,
        label: DOMAIN_LABEL[loaded.domain],
        readDocs: Number(counts.readDocs ?? loaded.docs.length),
        wouldCreate: 0,
        wouldSkip: Number(counts.readDocs ?? loaded.docs.length),
        lineCount: Number(counts.lineCount ?? 0),
        errorCount: 0,
        tables: DOC_DOMAIN_TABLES[loaded.domain],
      });
      issues.push(...batchIssues);
      continue;
    }
    const report = await db.transaction(async (tx) => await executeDomain(tx, loaded, {
      actorId: options.actorId!, now, exportBatch: data.exportBatch, exportDir: data.dir,
    }));
    reports.push(report);
    issues.push(...report.issues);
  }
  const links = await db.transaction(async (tx) => await applyLinks(tx, data, data.dir, now));
  linkEdges = links.linkEdges;
  issues.push(...links.issues);
  return {
    mode: 'apply', idemKey: exportIdemKey(data), exportBatch: data.exportBatch,
    domains: reports, issues, linkEdges, amountTotal: null, reconciledAt: now.toISOString(),
  };
}

class RollbackAll extends Error {
  public constructor() { super('rollback'); this.name = 'RollbackAll'; }
}

export function formatDocImportReport(report: DocImportReport): string {
  const lines = [
    `mode=${report.mode} idem=${report.idemKey} exportBatch=${report.exportBatch} domains=${report.domains.length} issues=${report.issues.length} linkEdges=${report.linkEdges} amountTotal=null`,
  ];
  for (const domain of report.domains) {
    lines.push(`${domain.domain} docs=${domain.readDocs} create=${domain.wouldCreate} skip=${domain.wouldSkip} lines=${domain.lineCount} errors=${domain.errorCount} tables=${domain.tables.join(',')}`);
  }
  for (const entry of report.issues) lines.push(`issue ${entry.sourceKey} ${entry.field} ${entry.code}`);
  return lines.join('\n');
}
