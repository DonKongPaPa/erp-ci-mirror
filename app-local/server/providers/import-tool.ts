import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import {
  databaseManagerToken,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';

import { parseCsv } from '../helpers/csv.js';
import {
  assertActiveCodes,
  assertApplicableFields,
  assertDictType,
  assertEntryValues,
  bizDictReaderToken,
  type BizDictType,
  BizDictRuleError,
  type DatabaseBizDictReader,
  isLockedDictType,
} from './biz-dict.js';
import {
  itemsMutationsToken,
  type ItemsMutations,
} from './items.js';
import {
  partnerMutationsToken,
  type PartnerMutations,
} from './partners.js';
import {
  importedQuotationInput,
  quotationMutationsToken,
  type QuotationMutations,
} from './quotations.js';
import {
  stockMutationsToken,
  type StockMutations,
} from './inventory.js';
import {
  bomsMutationsToken,
  type BomsMutations,
} from './boms.js';
import {
  employeeMutationsToken,
  type DatabaseEmployeeMutations,
} from './employees.js';

/**
 * R-068 工具加片：UTF-8 CSV 上传、进程内令牌、试运行与整批事务导入。
 *
 * 只收 CSV、只写已有表、只给 root（授权在路由层、读文件之前）。令牌 30 分钟过期、
 * 不落盘；commit 只能用一次。所有行级校验在试运行与确认导入之间共用同一份解析结果，
 * 写入全部复用 ItemsMutations / PartnerMutations / StockMutations / bizDict 写服务，
 * 并接受可选的事务参数，使整批落在同一个数据库事务里。
 */
export const IMPORT_KINDS = [
  'items',
  'partners',
  'warehouses',
  'bizDict',
  'openingStock',
  // RS-INV-010 / 017：出入库单列表导入，复用同一条三步通道；只建草稿，不过账。
  'stockDocs',
  // RS-SAL-032：报价单整单导入，一行一张草稿报价单；只建草稿，不发号外动作。
  'quotations',
  // RS-ITM-023：BOM 列表导入，一行一个配件行，同一 docNo 合成一张 BOM。
  'boms',
  // RS-SET-002：员工批量导入，一行一位新员工；工号由发号器分配，模板不收工号。
  'staff',
] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/**
 * 解析行预览（RS-SAL-007 / RS-PUR-017 / RS-INV-006）：只服务「把文件填进当前表单明细」，
 * 没有 token 可提交，也不写库。种类与整单导入分开，避免把行模板误当成整单模板；
 * 销售与采购订单分开，权限按各自单据的 create 判（见路由）。
 */
export const LINE_IMPORT_KINDS = [
  'salesOrderLines',
  'purchaseOrderLines',
  'stockDocLines',
] as const;
export type LineImportKind = (typeof LINE_IMPORT_KINDS)[number];
export type ParseImportKind = ImportKind | LineImportKind;

export type ImportIssueCode =
  | 'IMPORT_UNIT_NOT_FOUND'
  | 'IMPORT_CATEGORY_NOT_FOUND'
  | 'IMPORT_GROUP_NOT_FOUND'
  | 'IMPORT_DICT_TYPE_INVALID'
  | 'IMPORT_REQUIRED_EMPTY'
  | 'IMPORT_VALUE_INVALID'
  | 'IMPORT_OPENING_EXISTS'
  | 'IMPORT_EXTRA_COLUMN'
  | 'IMPORT_ZERO_QTY_SKIPPED'
  // RS-SET-002：员工导入的引用与账号冲突，逐行报出，不静默跳过。
  | 'IMPORT_DEPARTMENT_NOT_FOUND'
  | 'IMPORT_POSITION_NOT_FOUND'
  | 'IMPORT_GRADE_NOT_FOUND'
  | 'IMPORT_USERNAME_TAKEN';

export interface ImportIssue {
  readonly row: number;
  readonly code: ImportIssueCode;
  readonly message: string;
}
export interface ImportReport {
  readonly kind: ImportKind;
  readonly rowCount: number;
  readonly wouldCreate: number;
  readonly wouldSkip: number;
  readonly wouldUpdate: number;
  readonly errorCount: number;
  readonly issues: readonly ImportIssue[];
}
/** 预览里的一行：原值照回，能解析的编码给 id，问题挂在行上。 */
export interface ImportPreviewRow {
  readonly row: number;
  readonly values: Readonly<Record<string, string>>;
  readonly ids: Readonly<Record<string, string>>;
  readonly issues: readonly ImportIssue[];
}
export interface ImportPreviewItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly itemType: string;
  readonly categoryCode: string | null;
  readonly unitCode: string;
  readonly status: string;
}
export interface ImportPreviewWarehouse {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
}
export interface ImportPreview {
  readonly rows: readonly ImportPreviewRow[];
  /** 客户端用它给行内物料显示编码、名称与单位；不在已加载列表里也对得出来。 */
  readonly items: readonly ImportPreviewItem[];
  readonly warehouses: readonly ImportPreviewWarehouse[];
}
export interface ImportParseResult {
  readonly token: string;
  readonly rowCount: number;
  readonly headers: readonly string[];
  readonly issues: readonly ImportIssue[];
  /** 只有行种类带 preview 才有；整单导入的响应形状不变。 */
  readonly preview?: ImportPreview;
}
/** 只有这些码挡住整批；提示类的码（多余列、跳过零行）不挡。 */
const BLOCKING = new Set<ImportIssueCode>([
  'IMPORT_UNIT_NOT_FOUND',
  'IMPORT_CATEGORY_NOT_FOUND',
  'IMPORT_GROUP_NOT_FOUND',
  'IMPORT_DICT_TYPE_INVALID',
  'IMPORT_REQUIRED_EMPTY',
  'IMPORT_VALUE_INVALID',
  'IMPORT_OPENING_EXISTS',
  'IMPORT_DEPARTMENT_NOT_FOUND',
  'IMPORT_POSITION_NOT_FOUND',
  'IMPORT_GRADE_NOT_FOUND',
  'IMPORT_USERNAME_TAKEN',
]);
const MESSAGE: Readonly<Record<ImportIssueCode, string>> = {
  IMPORT_UNIT_NOT_FOUND: '计量单位不存在',
  IMPORT_CATEGORY_NOT_FOUND: '物料分类不存在',
  IMPORT_GROUP_NOT_FOUND: '分组字典不存在或未在用',
  IMPORT_DICT_TYPE_INVALID: '字典类型不在规定的九类里',
  IMPORT_REQUIRED_EMPTY: '必填列为空',
  IMPORT_VALUE_INVALID: '取值不符合约束',
  IMPORT_OPENING_EXISTS: '期初余额已存在',
  IMPORT_EXTRA_COLUMN: '多余的列已忽略',
  IMPORT_ZERO_QTY_SKIPPED: '数量为零的行已跳过',
  IMPORT_DEPARTMENT_NOT_FOUND: '部门不存在或未启用',
  IMPORT_POSITION_NOT_FOUND: '岗位不存在或未启用',
  IMPORT_GRADE_NOT_FOUND: '职级不存在或未启用',
  IMPORT_USERNAME_TAKEN: '登录名已被占用',
};

export type ImportRuleCode =
  | 'IMPORT_KIND_INVALID'
  | 'IMPORT_ENCODING_INVALID'
  | 'IMPORT_HEADER_INVALID'
  | 'IMPORT_DUPLICATE_KEY'
  | 'IMPORT_TOKEN_INVALID'
  | 'IMPORT_NOT_DRY_RUN'
  | 'IMPORT_VALIDATION_FAILED'
  | 'IMPORT_COMMIT_FAILED'
  | 'OPENING_ALREADY_IMPORTED'
  | 'NO_PERMISSION';

export class ImportRuleError extends Error {
  public constructor(
    readonly code: ImportRuleCode | ImportIssueCode,
    readonly issues: readonly ImportIssue[] = [],
  ) {
    super(`Import rule violated: ${code}`);
    this.name = 'ImportRuleError';
  }
}

interface KindSpec {
  readonly headers: readonly string[];
  readonly required: readonly string[];
  /** 文件内判重的业务键；返回空串表示没有键，不参与判重。 */
  readonly key: (row: Row) => string;
}
type Row = Readonly<Record<string, string>>;

const SPECS: Readonly<Record<ImportKind, KindSpec>> = {
  items: {
    headers: [
      'code', 'legacyCode', 'name', 'spec', 'unitCode', 'categoryCode',
      'category2Code', 'category3Code', 'purchasePrice', 'salesPrice',
      'stockMin', 'stockMax', 'barcode', 'brand', 'manufacturerModel',
      'leadTimeDays', 'note',
      // RS-ITM-004：带库存数量导入时，同一批生成并过账一张期初入库单。
      'warehouseCode', 'qty', 'batchNo', 'productionDate', 'expiryDate',
    ],
    required: ['name', 'unitCode'],
    key: (row) => row.code || row.legacyCode || '',
  },
  partners: {
    headers: [
      'code', 'legacyCode', 'partnerType', 'name', 'groupCode',
      'contactName', 'contactPhone', 'contactEmail', 'note',
    ],
    required: ['partnerType', 'name'],
    key: (row) => row.code || row.legacyCode || '',
  },
  warehouses: {
    headers: ['code', 'name', 'status', 'note'],
    required: ['code', 'name'],
    key: (row) => row.code,
  },
  bizDict: {
    headers: ['dictType', 'code', 'name', 'rate', 'sort', 'status'],
    required: ['dictType', 'code', 'name'],
    key: (row) => `${row.dictType}:${row.code}`,
  },
  openingStock: {
    headers: [
      'warehouseCode', 'itemCode', 'qty', 'batchNo', 'productionDate', 'expiryDate', 'note',
    ],
    required: ['warehouseCode', 'itemCode', 'qty'],
    key: (row) => `${row.warehouseCode}:${row.itemCode}:${row.batchNo}`,
  },
  stockDocs: {
    // 一行一张草稿单据；docNo 只是文件内判重的业务键，落库仍由发号器决定单号。
    headers: ['docNo', 'docType', 'docDate', 'warehouseCode', 'itemCode', 'qty', 'remark'],
    required: ['docType', 'warehouseCode', 'itemCode', 'qty'],
    key: (row) => row.docNo,
  },
  quotations: {
    // RS-SAL-032：一行一张草稿报价单，单行明细；docNo 只用于文件内判重与备注回查，单号走发号器。
    headers: [
      'docNo', 'customerCode', 'quoteDate', 'validUntil', 'warehouseCode',
      'itemCode', 'qty', 'price', 'taxRate', 'deliveryDate', 'note',
    ],
    required: ['customerCode', 'itemCode', 'qty'],
    key: (row) => row.docNo,
  },
  boms: {
    // 一行一个配件行；同一个 docNo 的多行合成一张 BOM，单号由发号器重发、不落这份 docNo。
    headers: [
      'docNo', 'version', 'productCode', 'effectiveFrom', 'effectiveTo',
      'dailyOutput', 'groupCode', 'remark', 'itemCode', 'qty', 'lossRate', 'note',
    ],
    required: ['docNo', 'version', 'productCode', 'effectiveFrom', 'itemCode', 'qty'],
    key: (row) => `${row.docNo}:${row.itemCode}`,
  },
  staff: {
    // RS-SET-002：列取员工现有字段。工号由发号器分配，不收；邮箱/手机不读不写。
    // department / position / grade 按标题或编码匹配现有档案，详见 planStaff。
    headers: ['name', 'username', 'department', 'position', 'grade', 'hiredOn', 'status'],
    required: ['name'],
    // 登录名是唯一键；账号服务把它存成小写，判重也按小写。没有登录名时用「姓名 + 部门」
    // 做文件内判重，拦住重复提交的同一行。
    key: (row) => row.username.toLowerCase() || `${row.name}:${row.department}`,
  },
};

/** 行模板：只回填当前表单的明细，没有整单字段（单号、日期、往来单位在表头）。 */
const ORDER_LINE_SPEC: KindSpec = {
  // 与订单明细的现有字段一致；单价是含税单价（端点上的 price）。
  headers: ['itemCode', 'qty', 'price', 'taxRate', 'deliveryDate', 'note'],
  required: ['itemCode', 'qty'],
  key: () => '',
};
const LINE_SPECS: Readonly<Record<LineImportKind, KindSpec>> = {
  salesOrderLines: ORDER_LINE_SPEC,
  purchaseOrderLines: ORDER_LINE_SPEC,
  stockDocLines: {
    // 出入库明细的必填是物料、仓库与数量；批次与税率可选。
    headers: ['itemCode', 'warehouseCode', 'qty', 'batchNo', 'taxRate', 'note'],
    required: ['itemCode', 'warehouseCode', 'qty'],
    key: () => '',
  },
};

export function isImportKind(value: string): value is ImportKind {
  return (IMPORT_KINDS as readonly string[]).includes(value);
}

export function isLineImportKind(value: string): value is LineImportKind {
  return (LINE_IMPORT_KINDS as readonly string[]).includes(value);
}

/** 物品导入行里可选的一段期初库存，交给库存写服务在批次事务末尾生成单据。 */
interface OpeningStock {
  readonly warehouseId: string;
  readonly qty: number;
  readonly batchNo: string;
  readonly productionDate: string | null;
  readonly expiryDate: string | null;
}

interface ImportSession {
  readonly kind: ParseImportKind;
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly createdAt: number;
  dryRunAt?: number;
}
const TOKEN_TTL_MS = 30 * 60 * 1000;

interface ImportLogger {
  info(bindings: Record<string, unknown>, message: string): void;
}

export interface ImportToolService {
  parse(
    kind: ParseImportKind,
    bytes: Uint8Array,
    contentType: string | undefined,
    options?: { readonly preview?: boolean },
  ): Promise<ImportParseResult>;
  dryRun(kind: ImportKind, token: string): Promise<ImportReport>;
  commit(
    kind: ImportKind,
    token: string,
    mode: 'skip' | 'update',
    actorId: string,
  ): Promise<ImportReport>;
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/u, '');
}

/** content-type 声明了非 UTF-8 字符集时直接拒收，不猜编码、不转码。 */
function assertUtf8(contentType: string | undefined, bytes: Uint8Array): string {
  const declared = /charset\s*=\s*"?([a-z0-9_-]+)"?/iu.exec(contentType ?? '')?.[1];
  if (declared !== undefined && !['utf-8', 'utf8'].includes(declared.toLowerCase())) {
    throw new ImportRuleError('IMPORT_ENCODING_INVALID');
  }
  try {
    return decodeUtf8(bytes);
  } catch {
    throw new ImportRuleError('IMPORT_ENCODING_INVALID');
  }
}

const rowOf = (headers: readonly string[], cells: readonly string[]): Row =>
  Object.fromEntries(headers.map((header, index) => [header, (cells[index] ?? '').trim()]));

const issue = (
  row: number,
  code: ImportIssueCode,
  detail?: string,
): ImportIssue => ({ row, code, message: MESSAGE[code] + (detail ? `: ${detail}` : '') });

type Action = (tx: DatabaseConnection, mode: 'skip' | 'update', actorId: string) => Promise<void>;

interface Plan {
  readonly report: ImportReport;
  actions: Action[];
  batchActions: Action[];
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
/** RS-SET-002：入职日期缺省用业务的「今天」，与员工入职端点同口径（Asia/Shanghai）。 */
function businessToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: string): string =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
/** 数量与单价的位数照列定义：decimal(18,4)，最多 14 位整数、4 位小数。 */
const DECIMAL_PATTERN = /^\d{1,14}(\.\d{1,4})?$/u;
/** 数量在订单与出入库单上必须大于零。 */
const QTY_PATTERN = /^\d{1,10}(\.\d{1,4})?$/u;
const RATE_PATTERN = /^\d{1,3}(\.\d{1,4})?$/u;

/** 真实的日子：2 月 30 日、13 月这类正则过得去、日历过不去的值也要挡住。 */
function isDay(text: string): boolean {
  if (!DATE_PATTERN.test(text)) return false;
  const [year = 0, month = 0, day = 0] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

interface ItemRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly itemType: string;
  readonly categoryCode: string | null;
  readonly unitCode: string;
  readonly status: string;
}
interface WarehouseRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
}

/** 编码定位物品：业务编码优先，找不到再按旧编码；两种编码在同一个文件里都能用。 */
async function itemByCode(knex: Knex, code: string): Promise<ItemRow | undefined> {
  const columns = [
    'id', 'code', 'name', 'spec',
    'item_type as itemType', 'category_code as categoryCode',
    'unit_code as unitCode', 'status',
  ] as const;
  const query = () => knex('items').select(...columns);
  const byCode = (await query().where({ code }).first()) as ItemRow | undefined;
  if (byCode !== undefined) return byCode;
  return (await query().where({ legacy_code: code }).first()) as ItemRow | undefined;
}

export class DatabaseImportToolService implements ImportToolService {
  private readonly sessions = new Map<string, ImportSession>();

  public constructor(
    private readonly database: DatabaseManager,
    private readonly itemsMutations: ItemsMutations,
    private readonly partnerMutations: PartnerMutations,
    private readonly stockMutations: StockMutations,
    private readonly quotationMutations: QuotationMutations,
    private readonly boms: BomsMutations,
    private readonly dicts: DatabaseBizDictReader,
    private readonly employees: DatabaseEmployeeMutations,
    private readonly logger: ImportLogger,
  ) {}

  public async parse(
    kind: ParseImportKind,
    bytes: Uint8Array,
    contentType: string | undefined,
    options: { readonly preview?: boolean } = {},
  ): Promise<ImportParseResult> {
    const preview = options.preview === true;
    const lineKind: LineImportKind | undefined = isLineImportKind(kind) ? kind : undefined;
    // 行种类只能走预览；整单种类不带预览。两者混用说明调用方拿错了模板。
    if ((lineKind !== undefined) !== preview) throw new ImportRuleError('IMPORT_KIND_INVALID');
    const started = Date.now();
    const text = assertUtf8(contentType, bytes);
    const { headers, rows } = parseCsv(text);
    const spec = lineKind === undefined ? SPECS[kind as ImportKind] : LINE_SPECS[lineKind];
    const missing = spec.required.filter((name) => !headers.includes(name));
    if (missing.length > 0) throw new ImportRuleError('IMPORT_HEADER_INVALID');
    const objects = rows.map((cells) => rowOf(headers, cells));
    const seen = new Set<string>();
    for (const row of objects) {
      const key = spec.key(row);
      if (key !== '' && seen.has(key)) throw new ImportRuleError('IMPORT_DUPLICATE_KEY');
      if (key !== '') seen.add(key);
    }
    const extra = headers
      .filter((name) => !spec.headers.includes(name))
      .map((name) => issue(1, 'IMPORT_EXTRA_COLUMN', name));
    const token = randomUUID();
    const session: ImportSession = { kind, headers, rows, createdAt: Date.now() };
    this.sessions.set(token, session);
    this.log('parse', kind, rows.length, extra.map((entry) => entry.code), Date.now() - started);
    return {
      token,
      rowCount: rows.length,
      headers,
      issues: extra,
      ...(lineKind === undefined ? {} : { preview: await this.preview(lineKind, session) }),
    };
  }

  /**
   * RS-SAL-007 / RS-PUR-017 / RS-INV-006：预览把编码解析成 id，问题挂在行上。
   * 只读：不写库、不占期初锁；客户端拿到 id 后仍走现有建单/建明细路径。
   */
  private async preview(kind: LineImportKind, session: ImportSession): Promise<ImportPreview> {
    const knex = await this.database.connection().client<Knex>();
    const spec = LINE_SPECS[kind];
    const rows: ImportPreviewRow[] = [];
    const items = new Map<string, ImportPreviewItem>();
    const warehouses = new Map<string, ImportPreviewWarehouse>();
    const seenItems = new Set<string>();
    for (const [index, cells] of session.rows.entries()) {
      const number = index + 2;
      const values = rowOf(session.headers, cells);
      const text = (name: string): string => values[name] ?? '';
      const issues: ImportIssue[] = [];
      const ids: Record<string, string> = {};
      const invalid = (detail: string): void => {
        issues.push(issue(number, 'IMPORT_VALUE_INVALID', detail));
      };
      const missing = spec.required.filter((name) => text(name) === '');
      if (missing.length > 0) issues.push(issue(number, 'IMPORT_REQUIRED_EMPTY', missing.join(',')));
      if (text('qty') !== '' && !(QTY_PATTERN.test(text('qty')) && Number(text('qty')) > 0)) invalid('qty');
      if (text('price') !== '' && !DECIMAL_PATTERN.test(text('price'))) invalid('price');
      if (text('taxRate') !== '' && !(RATE_PATTERN.test(text('taxRate')) && Number(text('taxRate')) <= 100)) {
        invalid('taxRate');
      }
      if (text('deliveryDate') !== '' && !isDay(text('deliveryDate'))) invalid('deliveryDate');
      if (text('note').length > 500) invalid('note');
      if (text('itemCode') !== '') {
        const item = await itemByCode(knex, text('itemCode'));
        if (item === undefined || item.status !== 'active') {
          invalid('itemCode');
        } else {
          ids.itemId = item.id;
          items.set(item.id, {
            id: item.id,
            code: item.code,
            name: item.name,
            spec: item.spec,
            itemType: item.itemType,
            categoryCode: item.categoryCode,
            unitCode: item.unitCode,
            status: item.status,
          });
          // 订单同一张单里同一物料只能一行；出入库允许多行（不同批次）。
          if (kind === 'salesOrderLines' || kind === 'purchaseOrderLines') {
            if (seenItems.has(item.id)) invalid('itemCode duplicated');
            else seenItems.add(item.id);
          }
        }
      }
      if (kind === 'stockDocLines') {
        if (text('warehouseCode') !== '') {
          const warehouse = await knex<WarehouseRow>('warehouses')
            .select('id', 'code', 'name', 'status')
            .where({ code: text('warehouseCode') })
            .first();
          if (warehouse === undefined || warehouse.status !== 'active') {
            invalid('warehouseCode');
          } else {
            ids.warehouseId = warehouse.id;
            warehouses.set(warehouse.id, warehouse);
          }
        }
        if (text('batchNo').length > 64) invalid('batchNo');
      }
      rows.push({ row: number, values, ids, issues });
    }
    return {
      rows,
      items: [...items.values()],
      warehouses: [...warehouses.values()],
    };
  }

  private session(kind: ImportKind, token: string): ImportSession {
    const found = this.sessions.get(token);
    if (found === undefined || !isImportKind(found.kind) || found.kind !== kind || Date.now() - found.createdAt > TOKEN_TTL_MS) {
      if (found !== undefined) this.sessions.delete(token);
      throw new ImportRuleError('IMPORT_TOKEN_INVALID');
    }
    return found;
  }

  public async dryRun(kind: ImportKind, token: string): Promise<ImportReport> {
    const started = Date.now();
    const found = this.session(kind, token);
    // 先记账再校验：试运行即使回 422（如期初已导过）也算跑过，commit 才回同一条 422。
    found.dryRunAt = Date.now();
    const plan = await this.plan(kind, found, 'skip', token);
    this.log(
      'dry-run', kind, plan.report.rowCount,
      plan.report.issues.map((entry) => entry.code), Date.now() - started,
    );
    return plan.report;
  }

  public async commit(
    kind: ImportKind,
    token: string,
    mode: 'skip' | 'update',
    actorId: string,
  ): Promise<ImportReport> {
    const started = Date.now();
    const found = this.session(kind, token);
    if (found.dryRunAt === undefined) throw new ImportRuleError('IMPORT_NOT_DRY_RUN');
    try {
      const plan = await this.plan(kind, found, mode, token);
      if (plan.report.errorCount > 0) {
        throw new ImportRuleError('IMPORT_VALIDATION_FAILED', plan.report.issues);
      }
      await this.database.transaction(async (tx) => {
        for (const action of plan.actions) await action(tx, mode, actorId);
        for (const action of plan.batchActions) await action(tx, mode, actorId);
      });
      this.sessions.delete(token);
      this.log(
        'commit', kind, plan.report.rowCount,
        plan.report.issues.map((entry) => entry.code), Date.now() - started,
      );
      return plan.report;
    } catch (error) {
      this.log(
        'commit-failed', kind, found.rows.length,
        error instanceof ImportRuleError ? error.issues.map((entry) => entry.code) : ['IMPORT_COMMIT_FAILED'],
        Date.now() - started,
      );
      if (error instanceof ImportRuleError) throw error;
      throw new ImportRuleError('IMPORT_COMMIT_FAILED');
    }
  }

  private log(
    event: string,
    kind: ParseImportKind,
    rowCount: number,
    codes: readonly string[],
    durationMs: number,
  ): void {
    // 只记类型、行数、错误码与耗时；任何原始单元格（姓名、电话、邮箱、公司名）都不进来。
    this.logger.info(
      { event, kind, rowCount, codes: [...new Set(codes)], durationMs },
      'import tool',
    );
  }

  private async plan(
    kind: ImportKind,
    session: ImportSession,
    mode: 'skip' | 'update',
    requestId: string,
  ): Promise<Plan> {
    const knex = await this.database.connection().client<Knex>();
    const issues: ImportIssue[] = [];
    const actions: Action[] = [];
    const batchActions: Plan['batchActions'] = [];
    let wouldCreate = 0;
    let wouldSkip = 0;
    let wouldUpdate = 0;
    for (const header of session.headers) {
      if (!SPECS[kind].headers.includes(header)) issues.push(issue(1, 'IMPORT_EXTRA_COLUMN', header));
    }
    const rows = session.rows.map((cells, index) => ({
      number: index + 2,
      value: rowOf(session.headers, cells),
    }));
    if (kind === 'openingStock') {
      await this.assertOpeningNotImported(knex, rows.map((entry) => entry.value));
    } else if (kind === 'items') {
      // 只有带数量的行才占「期初只能导一次」：纯档案导入不该被库存挡住。
      await this.assertOpeningNotImported(
        knex,
        rows.map((entry) => entry.value).filter((row) => Number(row.qty) > 0),
      );
    }
    if (kind === 'boms') {
      // RS-ITM-023：一行一个配件行，同一个 docNo 的多行合成一张 BOM。
      await this.planBoms(
        knex, rows, issues, batchActions, mode,
        () => wouldCreate++, () => wouldSkip++, () => wouldUpdate++,
      );
    } else {
    const partnerIds = new Map<string, string>();
    for (const { number, value } of rows) {
      const missing = SPECS[kind].required.filter((name) => value[name] === '');
      // 多联系人行只有联系人列、没有 name，仍允许（键必须指向已出现或已存在的单位）。
      const contactOnly = kind === 'partners' && value.name === '' && value.contactName !== '';
      if (missing.length > 0 && !contactOnly) {
        issues.push(issue(number, 'IMPORT_REQUIRED_EMPTY', missing.join(',')));
        continue;
      }
      try {
        if (kind === 'items') {
          await this.planItem(
            knex, value, number, mode, actions, batchActions,
            () => wouldCreate++, () => wouldSkip++, () => wouldUpdate++,
          );
        } else if (kind === 'partners') {
          await this.planPartner(knex, value, number, mode, contactOnly, actions, partnerIds, () => wouldCreate++, () => wouldSkip++, () => wouldUpdate++);
        } else if (kind === 'warehouses') {
          await this.planWarehouse(knex, value, number, mode, actions, () => wouldCreate++, () => wouldSkip++, () => wouldUpdate++);
        } else if (kind === 'bizDict') {
          await this.planDict(knex, value, number, mode, actions, () => wouldCreate++, () => wouldSkip++, () => wouldUpdate++);
        } else if (kind === 'stockDocs') {
          await this.planStockDoc(knex, value, number, batchActions, () => wouldCreate++);
        } else if (kind === 'quotations') {
          await this.planQuotation(
            knex, value, number, batchActions, requestId, () => wouldCreate++,
          );
        } else if (kind === 'staff') {
          await this.planStaff(
            value, number, requestId, actions, () => wouldCreate++,
          );
        } else {
          await this.planOpening(knex, value, number, issues, batchActions, () => wouldCreate++, () => wouldSkip++);
        }
      } catch (error) {
        if (error instanceof ImportRuleError) {
          issues.push(...error.issues);
        } else {
          throw error;
        }
      }
    }
    }
    const report: ImportReport = {
      kind,
      rowCount: session.rows.length,
      wouldCreate,
      wouldSkip,
      wouldUpdate,
      errorCount: issues.filter((entry) => BLOCKING.has(entry.code)).length,
      issues,
    };
    return { report, actions, batchActions };
  }

  private async planItem(
    knex: Knex,
    value: Row,
    number: number,
    mode: 'skip' | 'update',
    actions: Action[],
    batchActions: Plan['batchActions'],
    created: () => void,
    skipped: () => void,
    updated: () => void,
  ): Promise<void> {
    const unit = (await knex('units').where({ code: value.unitCode }).first()) as { code: string } | undefined;
    if (unit === undefined) throw new ImportRuleError('IMPORT_UNIT_NOT_FOUND', [issue(number, 'IMPORT_UNIT_NOT_FOUND')]);
    const categoryCodes = [value.categoryCode, value.category2Code, value.category3Code].filter((code) => code !== '');
    for (const code of categoryCodes) {
      const found = (await knex('item_categories').where({ code }).first()) as { code: string } | undefined;
      if (found === undefined) {
        throw new ImportRuleError('IMPORT_CATEGORY_NOT_FOUND', [issue(number, 'IMPORT_CATEGORY_NOT_FOUND')]);
      }
    }
    const numeric = (name: string): number | null => {
      const raw = value[name] ?? '';
      if (raw === '') return null;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', name)]);
      }
      return parsed;
    };
    const prices = {
      basePurchasePrice: numeric('purchasePrice'),
      baseSalesPrice: numeric('salesPrice'),
      stockMin: numeric('stockMin'),
      stockMax: numeric('stockMax'),
    };
    const lead = numeric('leadTimeDays');
    if (lead !== null && !Number.isInteger(lead)) {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'leadTimeDays')]);
    }
    // RS-ITM-004：带数量的行在同一事务里生成并过账期初入库单，复用库存写服务，不改过账逻辑。
    // 老 CSV 没有这几列：rowOf 不会给出键，取空串而不是 undefined，否则 Number(undefined) 会误判。
    const qtyRaw = value.qty ?? '';
    const qty = qtyRaw === '' ? 0 : Number(qtyRaw);
    if (!Number.isFinite(qty) || qty < 0) {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'qty')]);
    }
    let opening: OpeningStock | undefined;
    if (qty > 0) {
      const invalid = (detail: string): never => {
        throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', detail)]);
      };
      const DATE = /^\d{4}-\d{2}-\d{2}$/u;
      const productionDate = value.productionDate ?? '';
      const expiryDate = value.expiryDate ?? '';
      const batchNo = value.batchNo ?? '';
      const warehouseCode = value.warehouseCode ?? '';
      for (const [field, text] of [
        ['productionDate', productionDate], ['expiryDate', expiryDate],
      ] as const) {
        if (text !== '' && !DATE.test(text)) invalid(field);
      }
      if (productionDate !== '' && expiryDate !== '' && expiryDate < productionDate) {
        invalid('expiryDate');
      }
      if (batchNo.length > 64) invalid('batchNo');
      if (warehouseCode === '') invalid('warehouseCode');
      const warehouse = (await knex('warehouses')
        .where({ code: warehouseCode }).first()) as { id: string; status: string } | undefined;
      if (warehouse === undefined || warehouse.status !== 'active') invalid('warehouseCode');
      opening = {
        warehouseId: warehouse!.id,
        qty,
        batchNo,
        productionDate: productionDate || null,
        expiryDate: expiryDate || null,
      };
    }
    const existing = (value.code !== ''
      ? await knex('items').where({ code: value.code }).first()
      : await knex('items').where({ legacy_code: value.legacyCode }).first()) as
      | { id: string }
      | undefined;
    const patch = {
      // RS-ITM-004：同编号覆盖要能把名称也改掉，否则「覆盖」只动了价格与备注。
      name: value.name,
      spec: value.spec || null,
      note: value.note || null,
      ...prices,
      barcode: value.barcode || null,
      brand: value.brand || null,
      manufacturerModel: value.manufacturerModel || null,
      purchaseLeadDays: lead,
    };
    if (existing !== undefined) {
      if (mode === 'update') {
        actions.push(async (tx, _mode, actorId) => {
          await this.itemsMutations.update(existing.id, patch, actorId, tx);
        });
        if (opening !== undefined) {
          batchActions.push(this.openingBatch(value, opening, number));
        }
        updated();
      } else {
        skipped();
      }
      return;
    }
    const input = {
      // name 由 patch 提供：它同时服务于新建与同编号覆盖。
      itemType: 'material',
      unitCode: value.unitCode,
      categoryCode: categoryCodes.at(-1) ?? null,
      legacyCode: value.legacyCode || null,
      ...patch,
    };
    actions.push(async (tx, _mode, actorId) => {
      await this.itemsMutations.create(input, actorId, tx);
    });
    if (opening !== undefined) {
      batchActions.push(this.openingBatch(value, opening, number));
    }
    created();
  }

  /** 批次动作在 item 落库之后跑，所以新建的物品也能拿到期初入库单。 */
  private openingBatch(value: Row, stock: OpeningStock, number: number): Action {
    return async (tx, _mode, actorId) => {
      const knex = await tx.client<Knex>();
      const stored = (value.code !== ''
        ? await knex('items').where({ code: value.code }).first()
        : await knex('items').where({ legacy_code: value.legacyCode }).first()) as
        | { id: string }
        | undefined;
      if (stored === undefined) {
        throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'itemCode')]);
      }
      const doc = await this.stockMutations.createDoc({
        docType: 'in',
        reason: 'other_in',
        remark: '期初入库',
        lines: [{
          itemId: stored.id,
          warehouseId: stock.warehouseId,
          batchNo: stock.batchNo,
          qty: stock.qty,
          productionDate: stock.productionDate,
          expiryDate: stock.expiryDate,
          note: null,
        }],
      }, actorId, tx);
      await this.stockMutations.post(doc.id, actorId, tx);
    };
  }

  private async planPartner(
    knex: Knex,
    value: Row,
    number: number,
    mode: 'skip' | 'update',
    contactOnly: boolean,
    actions: Action[],
    partnerIds: Map<string, string>,
    created: () => void,
    skipped: () => void,
    updated: () => void,
  ): Promise<void> {
    const key = value.code || value.legacyCode;
    const invalid = (detail: string): never => {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', detail)]);
    };
    if (value.contactPhone !== '' && !/^[0-9+\-() ]{6,20}$/u.test(value.contactPhone)) invalid('contactPhone');
    if (value.contactEmail !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.contactEmail)) invalid('contactEmail');
    const isCustomer = value.partnerType === 'customer';
    if (!contactOnly && value.partnerType !== 'customer' && value.partnerType !== 'supplier') {
      invalid('partnerType');
    }
    // R-096：编码在两张档案表上。非联系人行只按 partnerType 查对应档案；编码命中另一侧时
    // 报出原因（否则 skip 模式会静默丢行、update 模式会把分组写到别人的档案上）。
    // 联系人行没有自己的档案，才回退另一侧。
    const lookup = async (
      table: 'customers' | 'suppliers',
    ): Promise<{ id: string } | undefined> =>
      key === ''
        ? undefined
        : (await knex(table).select('id').where({ code: key }).first()) as
          { id: string } | undefined;
    const otherTable = isCustomer ? 'suppliers' : 'customers';
    let existing: { id: string } | undefined;
    if (contactOnly) {
      const preferred = value.partnerType === 'customer' || value.partnerType === 'supplier'
        ? (isCustomer ? 'customers' : 'suppliers')
        : undefined;
      existing = preferred === undefined
        ? (await lookup('customers') ?? await lookup('suppliers'))
        : (await lookup(preferred) ?? await lookup(preferred === 'customers' ? 'suppliers' : 'customers'));
    } else {
      existing = await lookup(isCustomer ? 'customers' : 'suppliers');
      if (existing === undefined && (await lookup(otherTable)) !== undefined) {
        invalid(
          `code ${key} belongs to the ${otherTable === 'customers' ? 'customer' : 'supplier'} `
          + `profile; partnerType is ${value.partnerType}`,
        );
      }
    }
    const knownId = existing?.id ?? partnerIds.get(key ?? '');
    if (contactOnly) {
      if (knownId === undefined) invalid('联系人行没有对应单位');
      const partnerId = knownId!;
      const contact = {
        name: value.contactName,
        phone: value.contactPhone || null,
        email: value.contactEmail || null,
      };
      actions.push(async (tx) => {
        const duplicate = await tx.repository('contacts').findOne({
          filter: { ownerId: partnerId, name: contact.name, phone: contact.phone ?? '' },
        });
        if (duplicate === undefined) await this.partnerMutations.createContact(partnerId, contact, tx);
      });
      skipped();
      return;
    }
    const groupType = isCustomer ? 'customer_group' : 'supplier_group';
    if (value.groupCode !== '') {
      try {
        await assertActiveCodes(this.database.connection(), groupType, [value.groupCode]);
      } catch (error) {
        if (error instanceof BizDictRuleError) {
          throw new ImportRuleError('IMPORT_GROUP_NOT_FOUND', [issue(number, 'IMPORT_GROUP_NOT_FOUND')]);
        }
        throw error;
      }
    }
    const sides = [isCustomer ? 'customers' : 'suppliers'] as const;
    const extras = isCustomer
      ? { customerGroupCode: value.groupCode || null }
      : { supplierGroupCode: value.groupCode || null };
    if (knownId !== undefined) {
      if (mode === 'update') {
        actions.push(async (tx) => {
          await this.partnerMutations.update(knownId, { note: value.note || null, ...extras }, sides, tx);
        });
        updated();
      } else {
        skipped();
      }
    } else {
      const contact = value.contactName === ''
        ? null
        : { name: value.contactName, phone: value.contactPhone || null, email: value.contactEmail || null };
      actions.push(async (tx, _mode, actorId) => {
        const created = await this.partnerMutations.create({
          name: value.name, isCustomer, isSupplier: !isCustomer, note: value.note || null, ...extras,
        }, sides, actorId, tx);
        // CSV 的 code 是旧系统已有的系统码：在同一事务里保留它，后续按码幂等。
        if (value.code !== '') {
          await tx.repository(isCustomer ? 'customers' : 'suppliers').updateOne({
            filter: { id: created.id }, values: { code: value.code },
          });
        }
        partnerIds.set(key ?? '', created.id);
        if (contact !== null) {
          const duplicate = await tx.repository('contacts').findOne({
            filter: { ownerId: created.id, name: contact.name, phone: contact.phone ?? '' },
          });
          if (duplicate === undefined) await this.partnerMutations.createContact(created.id, contact, tx);
        }
      });
      created();
    }
  }

  private async planWarehouse(
    knex: Knex,
    value: Row,
    number: number,
    mode: 'skip' | 'update',
    actions: Action[],
    created: () => void,
    skipped: () => void,
    updated: () => void,
  ): Promise<void> {
    const status = value.status === '' ? 'active' : value.status;
    if (status !== 'active' && status !== 'inactive') {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'status')]);
    }
    const existing = (await knex('warehouses').where({ code: value.code }).first()) as { id: string } | undefined;
    if (existing !== undefined) {
      if (mode === 'update') {
        actions.push(async (tx) => {
          await this.stockMutations.updateWarehouse(existing.id, {
            name: value.name, status, note: value.note || '',
          }, tx);
        });
        updated();
      } else {
        skipped();
      }
      return;
    }
    actions.push(async (tx) => {
      await this.stockMutations.createWarehouse({
        code: value.code, name: value.name, status, note: value.note || '',
      }, tx);
    });
    created();
  }

  private async planDict(
    knex: Knex,
    value: Row,
    number: number,
    mode: 'skip' | 'update',
    actions: Action[],
    created: () => void,
    skipped: () => void,
    updated: () => void,
  ): Promise<void> {
    let dictType: BizDictType;
    try {
      dictType = assertDictType(value.dictType);
    } catch {
      throw new ImportRuleError('IMPORT_DICT_TYPE_INVALID', [issue(number, 'IMPORT_DICT_TYPE_INVALID')]);
    }
    const rate = value.rate === '' ? undefined : Number(value.rate);
    if (rate !== undefined && (!Number.isFinite(rate) || rate < 0 || rate > 100)) {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'rate')]);
    }
    const sort = value.sort === '' ? 0 : Number(value.sort);
    if (!Number.isInteger(sort) || sort < 0) {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'sort')]);
    }
    const status = value.status === '' ? 'active' : value.status;
    if (status !== 'active' && status !== 'inactive') {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'status')]);
    }
    try {
      assertApplicableFields(dictType, { rate });
      assertEntryValues({ name: value.name, rate });
    } catch (error) {
      if (error instanceof BizDictRuleError) {
        throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID')]);
      }
      throw error;
    }
    const existing = (await knex('biz_dict_entries').where({ dict_type: dictType, code: value.code }).first()) as { id: string } | undefined;
    if (existing !== undefined) {
      if (mode === 'update') {
        // RS-SET-007：锁类型的已有条目不可改名、不可停用；这里先报行级错误，
        // 让试运行就能看到，而不是等整批写入时按 IMPORT_COMMIT_FAILED 收场。
        if (isLockedDictType(dictType)) {
          throw new ImportRuleError('IMPORT_VALUE_INVALID', [
            issue(number, 'IMPORT_VALUE_INVALID', `${dictType} is locked`),
          ]);
        }
        actions.push(async (tx) => {
          await this.dicts.update(existing.id, {
            name: value.name, rate: rate ?? null, sort, status,
          }, tx);
        });
        updated();
      } else {
        skipped();
      }
      return;
    }
    actions.push(async (tx, _mode, actorId) => {
      await this.dicts.create({
        dictType, code: value.code, name: value.name, rate, sort,
      }, actorId, tx);
    });
    created();
  }

  /**
   * RS-SET-002：员工批量导入，一行一位新员工。
   *
   * 工号不接受输入，由员工服务的发号器在事务里分配（E + 六位），所以「重复工号」不会因导入发生；
   * 姓名不是唯一键，同名允许。文件内判重键是登录名，没有登录名时用「姓名 + 部门」（见 SPECS.staff），
   * 完全相同的两行会在 parse 阶段按 IMPORT_DUPLICATE_KEY 整文件拒绝，避免重复提交。
   * 部门、岗位、职级按编码或标题匹配现有档案且必须启用；状态只收 active（导入只建在职员工），
   * 入职日期缺省用业务今天。写入走 hireInTransaction，和整批导入共用同一个事务。
   */
  private async planStaff(
    value: Row,
    number: number,
    requestId: string,
    actions: Action[],
    created: () => void,
  ): Promise<void> {
    const invalid = (detail: string): never => {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [
        issue(number, 'IMPORT_VALUE_INVALID', detail),
      ]);
    };
    // 账号服务把登录名存成小写；判重、回报与写入都用小写，避免大小写两套键。
    const username = (value.username ?? '').toLowerCase();
    if (username.length > 64) invalid('username');
    if (username !== '') {
      const taken = await this.database
        .repository<{ readonly id: string; readonly username: string }>('user')
        .findMany({ filter: { username } });
      if (taken.length > 0) {
        throw new ImportRuleError('IMPORT_USERNAME_TAKEN', [
          issue(number, 'IMPORT_USERNAME_TAKEN', username),
        ]);
      }
    }

    const departmentText = value.department ?? '';
    const departmentId = await this.staffDepartmentId(departmentText);
    if (departmentText !== '' && departmentId === null) {
      throw new ImportRuleError('IMPORT_DEPARTMENT_NOT_FOUND', [
        issue(number, 'IMPORT_DEPARTMENT_NOT_FOUND', departmentText),
      ]);
    }
    const positionText = value.position ?? '';
    const positionId = await this.staffRefId('positions', positionText);
    if (positionText !== '' && positionId === null) {
      throw new ImportRuleError('IMPORT_POSITION_NOT_FOUND', [
        issue(number, 'IMPORT_POSITION_NOT_FOUND', positionText),
      ]);
    }
    const gradeText = value.grade ?? '';
    const gradeId = await this.staffRefId('jobGrades', gradeText);
    if (gradeText !== '' && gradeId === null) {
      throw new ImportRuleError('IMPORT_GRADE_NOT_FOUND', [
        issue(number, 'IMPORT_GRADE_NOT_FOUND', gradeText),
      ]);
    }

    const status = (value.status ?? '') === '' ? 'active' : value.status;
    if (status !== 'active') invalid('status');
    const hiredOn = (value.hiredOn ?? '') === '' ? businessToday() : value.hiredOn;
    if (!isDay(hiredOn)) invalid('hiredOn');

    actions.push(async (tx, _mode, actorId) => {
      await this.employees.hireInTransaction(
        tx,
        {
          name: value.name,
          ...(username === '' ? {} : { username }),
          hiredOn,
          ...(departmentId === null ? {} : { primaryDepartmentId: departmentId }),
          ...(positionId === null ? {} : { positionId }),
          ...(gradeId === null ? {} : { gradeId }),
        },
        { id: actorId, requestId },
      );
    });
    created();
  }

  /** 部门按编码优先、标题其次匹配；标题重名或已停用都算找不到，不猜。 */
  private async staffDepartmentId(text: string): Promise<string | null> {
    if (text === '') return null;
    const repo = this.database.repository<{
      readonly id: string;
      readonly code: string;
      readonly title: string;
      readonly active: boolean;
    }>('departments');
    const byCode = await repo.findMany({ filter: { code: text } });
    if (byCode.length > 0) {
      return byCode.length === 1 && byCode[0].active ? byCode[0].id : null;
    }
    const byTitle = await repo.findMany({ filter: { title: text } });
    return byTitle.length === 1 && byTitle[0].active ? byTitle[0].id : null;
  }

  /** 岗位与职级：编码（id）优先、标题其次；重名或停用都算找不到。 */
  private async staffRefId(
    collection: 'positions' | 'jobGrades',
    text: string,
  ): Promise<string | null> {
    if (text === '') return null;
    const repo = this.database.repository<{
      readonly id: string;
      readonly title: string;
      readonly active: boolean;
    }>(collection);
    const byId = await repo.findMany({ filter: { id: text } });
    if (byId.length > 0) return byId[0].active ? byId[0].id : null;
    const byTitle = await repo.findMany({ filter: { title: text } });
    return byTitle.length === 1 && byTitle[0].active ? byTitle[0].id : null;
  }

  /**
   * RS-ITM-023：BOM 导入。一行一个配件行，同一个 docNo 合成一张 BOM；表头列每行重复，
   * 必须一致。物品编码先按 `items.code` 找，找不到再按 `legacy_code`。
   * skip：同成品同版本已存在就跳过；update：整单替换表头与配件行（工序与附件不动）。
   * docNo 只是文件内的分组键，落库单号仍由发号器重发。
   */
  private async planBoms(
    knex: Knex,
    rows: readonly { readonly number: number; readonly value: Row }[],
    issues: ImportIssue[],
    batchActions: Plan['batchActions'],
    mode: 'skip' | 'update',
    created: () => void,
    skipped: () => void,
    updated: () => void,
  ): Promise<void> {
    const requiredBroken = new Set<number>();
    for (const row of rows) {
      const missing = SPECS.boms.required.filter(
        (name) => (row.value[name] ?? '') === '',
      );
      if (missing.length > 0) {
        issues.push(issue(row.number, 'IMPORT_REQUIRED_EMPTY', missing.join(',')));
        requiredBroken.add(row.number);
      }
    }

    const groups = new Map<string, { number: number; value: Row }[]>();
    for (const row of rows) {
      const key = row.value.docNo ?? '';
      if (key === '') continue;
      const group = groups.get(key);
      if (group === undefined) groups.set(key, [row]);
      else group.push(row);
    }

    const DATE_DAY = /^\d{4}-\d{2}-\d{2}$/u;
    for (const group of groups.values()) {
      const first = group[0].value;
      let invalid = group.some((row) => requiredBroken.has(row.number));
      const failRow = (row: { readonly number: number }, detail: string): void => {
        issues.push(issue(row.number, 'IMPORT_VALUE_INVALID', detail));
        invalid = true;
      };

      // 表头列在同一个 docNo 的每一行必须一致；不一致的行单独报错，整组不建。
      for (const row of group) {
        if (requiredBroken.has(row.number)) continue;
        for (const field of [
          'version', 'productCode', 'effectiveFrom', 'effectiveTo',
          'dailyOutput', 'groupCode', 'remark',
        ] as const) {
          if ((row.value[field] ?? '') !== (first[field] ?? '')) {
            failRow(row, field);
          }
        }
      }

      const version = first.version ?? '';
      if (version === '' || version.length > 16) failRow(group[0], 'version');
      const effectiveFrom = first.effectiveFrom ?? '';
      if (!DATE_DAY.test(effectiveFrom)) failRow(group[0], 'effectiveFrom');
      const effectiveTo = first.effectiveTo ?? '';
      if (effectiveTo !== '' && !DATE_DAY.test(effectiveTo)) {
        failRow(group[0], 'effectiveTo');
      } else if (effectiveTo !== '' && effectiveTo < effectiveFrom) {
        failRow(group[0], 'effectiveTo');
      }
      const dailyOutput = (first.dailyOutput ?? '') === ''
        ? null
        : Number(first.dailyOutput);
      if (dailyOutput !== null && (!Number.isFinite(dailyOutput) || dailyOutput < 0)) {
        failRow(group[0], 'dailyOutput');
      }
      if ((first.groupCode ?? '').length > 64) failRow(group[0], 'groupCode');
      if ((first.remark ?? '').length > 1000) failRow(group[0], 'remark');

      const product = await this.itemByCode(knex, first.productCode ?? '');
      if (
        product === undefined ||
        product.status !== 'active' ||
        product.item_type !== 'product'
      ) {
        failRow(group[0], 'productCode');
      }

      const lines: {
        itemId: string;
        qty: number;
        lossRate: number;
        note: string | null;
      }[] = [];
      const seen = new Set<string>();
      for (const row of group) {
        if (requiredBroken.has(row.number)) continue;
        const value = row.value;
        const qty = Number(value.qty);
        if (!Number.isFinite(qty) || qty <= 0) failRow(row, 'qty');
        const lossRate = (value.lossRate ?? '') === '' ? 0 : Number(value.lossRate);
        if (!Number.isFinite(lossRate) || lossRate < 0 || lossRate > 1) {
          failRow(row, 'lossRate');
        }
        if ((value.note ?? '').length > 500) failRow(row, 'note');
        const item = await this.itemByCode(knex, value.itemCode ?? '');
        if (
          item === undefined ||
          item.status !== 'active' ||
          item.item_type === 'service'
        ) {
          failRow(row, 'itemCode');
        } else {
          if (seen.has(item.id)) failRow(row, 'itemCode');
          seen.add(item.id);
        }
        lines.push({
          itemId: item?.id ?? '',
          qty,
          lossRate,
          note: value.note || null,
        });
      }
      if (invalid || product === undefined) continue;

      const existing = (await knex('boms')
        .where({ product_id: product.id, version })
        .first()) as { id: string } | undefined;
      if (existing !== undefined) {
        if (mode === 'skip') {
          skipped();
          continue;
        }
        batchActions.push(async (tx) => {
          await this.boms.updateInTransaction(tx, existing.id, {
            version,
            effectiveFrom,
            effectiveTo: effectiveTo === '' ? null : effectiveTo,
            dailyOutput,
            groupCode: (first.groupCode ?? '') === '' ? null : first.groupCode,
            remark: first.remark ?? '',
            lines,
          });
        });
        updated();
        continue;
      }
      batchActions.push(async (tx, _mode, actorId) => {
        await this.boms.createInTransaction(tx, {
          version,
          productId: product.id,
          effectiveFrom,
          effectiveTo: effectiveTo === '' ? null : effectiveTo,
          dailyOutput,
          groupCode: (first.groupCode ?? '') === '' ? null : first.groupCode,
          remark: first.remark ?? '',
          lines,
        }, actorId);
      });
      created();
    }
  }

  private async itemByCode(
    knex: Knex,
    code: string,
  ): Promise<{ id: string; status: string; item_type: string } | undefined> {
    if (code === '') return undefined;
    return (
      ((await knex('items').where({ code }).first()) as
        | { id: string; status: string; item_type: string }
        | undefined) ??
      ((await knex('items').where({ legacy_code: code }).first()) as
        | { id: string; status: string; item_type: string }
        | undefined)
    );
  }

  /**
   * RS-INV-010 / 017：一行一张草稿出入库单，复用 StockMutations.createDoc。
   * 只建草稿、不过账：不写现存量、不写流水、不进金额公式；物品与仓库按编码定位。
   * docNo 只用于文件内判重与备注回查，落库单号仍走发号器。
   */
  private async planStockDoc(
    knex: Knex,
    value: Row,
    number: number,
    batchActions: Plan['batchActions'],
    created: () => void,
  ): Promise<void> {
    if (value.docType !== 'in' && value.docType !== 'out') {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'docType')]);
    }
    if (value.docDate !== '' && !/^\d{4}-\d{2}-\d{2}$/u.test(value.docDate)) {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'docDate')]);
    }
    const qty = Number(value.qty);
    if (!Number.isFinite(qty) || qty <= 0 || !/^\d{1,10}(\.\d{1,4})?$/u.test(value.qty)) {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'qty')]);
    }
    const warehouse = (await knex('warehouses').where({ code: value.warehouseCode }).first()) as
      | { id: string; status: string }
      | undefined;
    if (warehouse === undefined || warehouse.status !== 'active') {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'warehouseCode')]);
    }
    const item = (value.itemCode.includes('-')
      ? await knex('items').where({ code: value.itemCode }).first()
      : await knex('items').where({ legacy_code: value.itemCode }).first()) as
      | { id: string; status: string }
      | undefined;
    if (item === undefined || item.status !== 'active') {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'itemCode')]);
    }
    const docType = value.docType === 'in' ? 'in' as const : 'out' as const;
    const remark = [value.docNo, value.remark].filter((part) => part !== '').join(' ').slice(0, 500);
    batchActions.push(async (tx, _mode, actorId) => {
      await this.stockMutations.createDoc({
        docType,
        reason: docType === 'in' ? 'other_in' : 'other_out',
        docDate: value.docDate === '' ? null : value.docDate,
        remark,
        // R-119 第二片：导入工具建的是旧数据导入单，照现有口径打 legacy 来源标记，免走手工单审批闸门。
        sourceSystem: 'legacy',
        lines: [{ itemId: item.id, warehouseId: warehouse.id, qty }],
      }, actorId, tx);
    });
    created();
  }

  /**
   * RS-SAL-032：一行一张草稿报价单（单行明细），复用 QuotationMutations.create。
   * 客户、物料、仓库按编码定位；单号走发号器，docNo 只用于文件内判重与备注回查。
   */
  private async planQuotation(
    knex: Knex,
    value: Row,
    number: number,
    batchActions: Plan['batchActions'],
    requestId: string,
    created: () => void,
  ): Promise<void> {
    const invalid = (detail: string): never => {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', detail)]);
    };
    // 可选列可以整列不出现；取空串，避免 Number(undefined) 与 .length 误判。
    const text = (name: string): string => value[name] ?? '';
    for (const field of ['quoteDate', 'validUntil', 'deliveryDate'] as const) {
      if (text(field) !== '' && !isDay(text(field))) invalid(field);
    }
    if (text('validUntil') !== '' && text('quoteDate') !== '' && text('validUntil') < text('quoteDate')) {
      invalid('validUntil');
    }
    const qty = Number(text('qty'));
    if (!Number.isFinite(qty) || qty <= 0 || !QTY_PATTERN.test(text('qty'))) invalid('qty');
    const price = text('price') === '' ? null : Number(text('price'));
    if (price !== null && (!Number.isFinite(price) || price < 0 || !DECIMAL_PATTERN.test(text('price')))) {
      invalid('price');
    }
    const taxRate = text('taxRate') === '' ? null : Number(text('taxRate'));
    if (
      taxRate !== null &&
      (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100 || !RATE_PATTERN.test(text('taxRate')))
    ) {
      invalid('taxRate');
    }
    if (text('note').length > 500) invalid('note');
    const customer = (await knex('customers').select('id').where({ code: text('customerCode') }).first()) as
      | { id: string }
      | undefined;
    if (customer === undefined) invalid('customerCode');
    const item = await itemByCode(knex, text('itemCode'));
    if (item === undefined || item.status !== 'active') invalid('itemCode');
    let warehouseId: string | null = null;
    if (text('warehouseCode') !== '') {
      const warehouse = (await knex('warehouses').select('id', 'status').where({ code: text('warehouseCode') }).first()) as
        | { id: string; status: string }
        | undefined;
      if (warehouse === undefined || warehouse.status !== 'active') invalid('warehouseCode');
      warehouseId = warehouse!.id;
    }
    const remark = [text('docNo'), text('note')].filter((part) => part !== '').join(' ').slice(0, 1000);
    batchActions.push(async (tx, _mode, actorId) => {
      await this.quotationMutations.create(importedQuotationInput(customer!.id, {
        quoteDate: text('quoteDate') === '' ? undefined : text('quoteDate'),
        validUntil: text('validUntil') === '' ? null : text('validUntil'),
        warehouseId,
        remark: remark === '' ? null : remark,
        line: {
          itemId: item!.id,
          qty,
          price,
          taxRate,
          deliveryDate: text('deliveryDate') === '' ? null : text('deliveryDate'),
          note: text('note') === '' ? null : text('note'),
        },
      }), actorId, requestId, tx);
    });
    created();
  }

  private async assertOpeningNotImported(knex: Knex, rows: readonly Row[]): Promise<void> {
    const codes = [...new Set(rows.map((row) => row.warehouseCode).filter((code) => code !== ''))];
    if (codes.length === 0) return;
    const warehouses = (await knex('warehouses').select('id').whereIn('code', codes)) as readonly { id: string }[];
    const ids = warehouses.map((row) => row.id);
    if (ids.length === 0) return;
    const transactions = (await knex('stock_transactions').select('id').whereIn('warehouse_id', ids).limit(1)) as readonly unknown[];
    if (transactions.length > 0) throw new ImportRuleError('OPENING_ALREADY_IMPORTED');
    const balances = (await knex('stock_balances')
      .select('warehouse_id').whereIn('warehouse_id', ids).where('qty', '<>', 0).limit(1)) as readonly unknown[];
    if (balances.length > 0) throw new ImportRuleError('OPENING_ALREADY_IMPORTED');
  }

  private async planOpening(
    knex: Knex,
    value: Row,
    number: number,
    issues: ImportIssue[],
    batchActions: Plan['batchActions'],
    created: () => void,
    skipped: () => void,
  ): Promise<void> {
    const qty = Number(value.qty);
    if (!Number.isFinite(qty) || qty < 0) {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'qty')]);
    }
    if (qty === 0) {
      skipped();
      issues.push(issue(number, 'IMPORT_ZERO_QTY_SKIPPED'));
      return;
    }
    const DATE = /^\d{4}-\d{2}-\d{2}$/u;
    for (const field of ['productionDate', 'expiryDate'] as const) {
      if (value[field] !== '' && !DATE.test(value[field])) {
        throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', field)]);
      }
    }
    if (
      value.productionDate !== '' && value.expiryDate !== '' &&
      value.expiryDate < value.productionDate
    ) {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'expiryDate')]);
    }
    if (value.batchNo.length > 64) {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'batchNo')]);
    }
    const warehouse = (await knex('warehouses').where({ code: value.warehouseCode }).first()) as { id: string; status: string } | undefined;
    if (warehouse === undefined || warehouse.status !== 'active') {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'warehouseCode')]);
    }
    const item = (value.itemCode.includes('-')
      ? await knex('items').where({ code: value.itemCode }).first()
      : await knex('items').where({ legacy_code: value.itemCode }).first()) as
      | { id: string; status: string }
      | undefined;
    if (item === undefined || item.status !== 'active') {
      throw new ImportRuleError('IMPORT_VALUE_INVALID', [issue(number, 'IMPORT_VALUE_INVALID', 'itemCode')]);
    }
    const line = {
      itemId: item.id,
      warehouseId: warehouse.id,
      batchNo: value.batchNo,
      qty,
      productionDate: value.productionDate || null,
      expiryDate: value.expiryDate || null,
      note: value.note || null,
    };
    batchActions.push(async (tx, _mode, actorId) => {
      const doc = await this.stockMutations.createDoc({
        docType: 'in',
        reason: 'other_in',
        remark: '期初入库',
        lines: [line],
      }, actorId, tx);
      await this.stockMutations.post(doc.id, actorId, tx);
    });
    created();
  }
}

export const importToolToken: ServiceToken<ImportToolService> =
  createServiceToken<ImportToolService>('app/import-tool');

export default class ImportToolProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.import-tool';

  public override register(): void {
    this.app.container.singleton(importToolToken, () => {
      const logger: ImportLogger = this.app.container.has(loggingToken)
        ? this.app.container.resolve(loggingToken).getLogger('imports')
        : { info: (bindings, message) => console.info(message, bindings) };
      return new DatabaseImportToolService(
        this.app.container.resolve(databaseManagerToken),
        this.app.container.resolve(itemsMutationsToken),
        this.app.container.resolve(partnerMutationsToken),
        this.app.container.resolve(stockMutationsToken),
        this.app.container.resolve(quotationMutationsToken),
        this.app.container.resolve(bomsMutationsToken),
        this.app.container.resolve(bizDictReaderToken),
        this.app.container.resolve(employeeMutationsToken),
        logger,
      );
    });
  }
}
