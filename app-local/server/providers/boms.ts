import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  isUniqueConstraintViolation,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import { recordOperation, type OperationLogInput } from '../helpers/record-operation.js';

import { CODE_PREFIXES, codeServiceToken, type CodeService } from './codes.js';
import { docFilesToken, type DocFiles, type DocFileView } from './doc-files.js';
import { dateOnly } from '../helpers/date-only.js';

/**
 * R-019 波 2：BOM 头与行的读写、按生效日期选版、唯一与环校验。
 *
 * 所有写在一个事务里；默认位切换先取进程内咨询锁，部分唯一索引再兜一层并发。
 * `createdById` 只入库不回响应；两个基准价只在 explode 的 totals 上按动作裁。
 * 不提供删除：停用代替，版本失效靠 effectiveFrom / effectiveTo。
 */
const WRITE_LOCK_KEY = 'hs-erp:boms:write';
const MAX_VERSION_LENGTH = 16;
/** 与展开一致：保存时沿子链接查环也最多走 32 层。 */
const MAX_CHAIN_DEPTH = 32;
const NO_END = '9999-12-31';

export type BomRuleCode =
  | 'invalid-input'
  | 'bom-not-found'
  | 'version-taken'
  | 'product-invalid'
  | 'line-duplicated'
  | 'cycle'
  | 'not-effective'
  // R019-05：同一成品的在用版本生效区间不得重叠。
  | 'effective-overlap'
  | 'bom-inactive'
  | 'item-not-found'
  | 'file-not-found'
  | 'file-unavailable'
  | 'operation-invalid'
  | 'operation-step-taken'
  // RS-ITM-025：服务类物品不能进 BOM 配件行。
  | 'item-type-invalid';

export class BomRuleError extends Error {
  public constructor(
    readonly code: BomRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `BOM rule violated: ${code}`);
    this.name = 'BomRuleError';
  }
}

function fail(code: BomRuleCode, detail?: string): never {
  throw new BomRuleError(code, detail);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/u;

function date(value: unknown, field: string): string {
  if (typeof value !== 'string' || !DATE.test(value)) {
    return fail('invalid-input', field);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    return fail('invalid-input', field);
  }
  return value;
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max) {
    return fail('invalid-input', field);
  }
  return value;
}

function number(value: unknown, field: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fail('invalid-input', field);
  return parsed;
}

function quantity(value: unknown, field: string): number {
  const parsed = number(value, field);
  if (parsed <= 0) return fail('invalid-input', field);
  return parsed;
}

function rate(value: unknown, field: string): number {
  const parsed = number(value, field);
  if (parsed < 0 || parsed > 1) return fail('invalid-input', field);
  return parsed;
}

function nonNegative(value: unknown, field: string): number {
  const parsed = number(value, field);
  if (parsed < 0) return fail('invalid-input', field);
  return parsed;
}

export function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10_000) / 10_000;
}

function isoDate(value: string | Date): string {
  return dateOnly(value);
}

function isoTime(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** 纯日期的次日；只在已校验过的 YYYY-MM-DD 上调用。 */
function nextDay(value: string): string {
  const parsed = new Date(`${value}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + 1);
  return parsed.toISOString().slice(0, 10);
}

/** 区间两端都含当天；结束日为空表示此后一直生效。 */
function intervalsOverlap(
  row: { readonly effectiveFrom: string | Date; readonly effectiveTo: string | Date | null },
  from: string,
  to: string | null,
): boolean {
  const rowFrom = isoDate(row.effectiveFrom);
  const rowTo = row.effectiveTo === null ? NO_END : isoDate(row.effectiveTo);
  return rowFrom <= (to ?? NO_END) && from <= rowTo;
}

/** 冲突版本的生效区间，交给路由翻成中英文；格式见 routes/boms.ts 的 effectiveOverlapDetail。 */
function overlapDetail(row: BomHeader): string {
  return JSON.stringify({
    version: row.version,
    from: isoDate(row.effectiveFrom),
    to: row.effectiveTo === null ? null : isoDate(row.effectiveTo),
  });
}

function openEndedCopyDetail(version: string): string {
  return JSON.stringify({ open: true, version });
}

/** 工序区的空串与缺省都按 null 落库；读回时也按 null 出键。 */
function nullableText(value: string | null | undefined): string | null {
  return value === null || value === undefined || value === '' ? null : value;
}

function nullableNumber(value: number | string | null | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

/** 工序行落库的列映射；stepNo 与 sourceKey 的唯一性由服务层先校验、数据库兜底。 */
function operationRow(operation: BomOperationInput): Record<string, unknown> {
  return {
    step_no: operation.stepNo,
    operation_id: operation.operationId ?? null,
    operation_code: operation.operationCode,
    name: operation.name,
    unit_workload: operation.unitWorkload ?? null,
    work_center_id: operation.workCenterId ?? null,
    owner_user_id: operation.ownerUserId ?? null,
    unit_price: operation.unitPrice ?? null,
    note: operation.note ?? null,
    source_key: operation.sourceKey ?? null,
  };
}

export interface BomHeader {
  readonly id: string;
  readonly docNo: string;
  readonly version: string;
  readonly productId: string;
  readonly isDefault: boolean;
  readonly effectiveFrom: string | Date;
  readonly effectiveTo: string | Date | null;
  readonly dailyOutput: number | string | null;
  readonly status: string;
  readonly groupCode: string | null;
  readonly remark: string;
  readonly createdById: string;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

export interface BomLineRecord {
  readonly id: string;
  readonly bomId: string;
  readonly lineNo: number;
  readonly itemId: string;
  readonly qty: number | string;
  readonly lossRate: number | string;
  readonly childBomId: string | null;
  readonly note: string | null;
}

/** 内部读模型：带价格，但只在 explode 里按动作裁，不进 BomLine.item。 */
export interface BomItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
  readonly status: string;
  readonly itemType: string;
  readonly brand: string | null;
  readonly manufacturerModel: string | null;
  readonly basePurchasePrice: number | string | null;
}

export interface BomBrief {
  readonly bomId: string;
  readonly docNo: string;
  readonly version: string;
  readonly productId: string;
  readonly isDefault: boolean;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

export interface BomLineView {
  readonly id: string;
  readonly lineNo: number;
  readonly itemId: string;
  readonly qty: number;
  readonly lossRate: number;
  readonly childBomId: string | null;
  readonly note: string | null;
  readonly item: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly spec: string | null;
    readonly unitCode: string;
    readonly brand: string | null;
    readonly manufacturerModel: string | null;
    /** RS-ITM-020：只在持有 items.viewPurchasePrice 时出现；没有该动作时键不出现。 */
    readonly basePurchasePrice?: number | null;
  };
}

/** BOM 自带的工序区：operationCode / name 是保存时的快照，sourceKey 是导入稳定键。 */
export interface BomOperationRecord {
  readonly id: string;
  readonly bomId: string;
  readonly stepNo: number;
  readonly operationId: string | null;
  readonly operationCode: string;
  readonly name: string;
  readonly unitWorkload: number | string | null;
  readonly workCenterId: string | null;
  readonly ownerUserId: string | null;
  readonly unitPrice: number | string | null;
  readonly note: string | null;
  readonly sourceKey: string | null;
}

export interface BomOperationView {
  readonly id: string;
  readonly stepNo: number;
  readonly operationId: string | null;
  readonly operationCode: string;
  readonly name: string;
  readonly unitWorkload: number | null;
  readonly workCenterId: string | null;
  readonly workCenter: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly owner: { readonly userId: string; readonly name: string } | null;
  readonly unitPrice: number | null;
  readonly note: string | null;
  readonly sourceKey: string | null;
  readonly files: readonly DocFileView[];
}

export interface BomView {
  readonly id: string;
  readonly docNo: string;
  readonly version: string;
  readonly product: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly spec: string | null;
    readonly unitCode: string;
  };
  readonly isDefault: boolean;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly dailyOutput: number | null;
  readonly status: string;
  readonly groupCode: string | null;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly BomLineView[];
  readonly operations: readonly BomOperationView[];
  readonly files: readonly DocFileView[];
}

export interface BomQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly productId?: string;
  readonly status?: string;
  readonly effectiveOn?: string;
  readonly q?: string;
}

export interface BomLineInput {
  readonly itemId: string;
  readonly qty: number;
  readonly lossRate?: number;
  readonly childBomId?: string;
  readonly note?: string | null;
}

export interface BomOperationInput {
  readonly stepNo: number;
  readonly operationId?: string | null;
  readonly operationCode: string;
  readonly name: string;
  readonly unitWorkload?: number | null;
  readonly workCenterId?: string | null;
  readonly ownerUserId?: string | null;
  readonly unitPrice?: number | null;
  readonly note?: string | null;
  readonly sourceKey?: string | null;
  readonly fileIds?: readonly string[];
}

export interface CreateBomInput {
  readonly version: string;
  readonly productId: string;
  readonly isDefault?: boolean;
  readonly effectiveFrom: string;
  readonly effectiveTo?: string | null;
  readonly dailyOutput?: number | null;
  readonly groupCode?: string | null;
  readonly remark?: string;
  readonly fileIds?: readonly string[];
  readonly lines: readonly BomLineInput[];
  readonly operations?: readonly BomOperationInput[];
}

export interface UpdateBomInput {
  readonly version?: string;
  readonly isDefault?: boolean;
  readonly effectiveFrom?: string;
  readonly effectiveTo?: string | null;
  readonly dailyOutput?: number | null;
  readonly status?: string;
  readonly groupCode?: string | null;
  readonly remark?: string;
  readonly fileIds?: readonly string[];
  readonly lines?: readonly BomLineInput[];
  readonly operations?: readonly BomOperationInput[];
}

/** R019-05：源版本没有结束日期时，复制请求必须自己给一段不重叠的生效区间。 */
export interface CopyBomInput {
  readonly effectiveFrom?: string;
  readonly effectiveTo?: string | null;
}

/** 展开的递归实现只读这张窄接口，版本选取也只有这一处。 */
export interface BomStore {
  header(id: string): Promise<BomHeader | undefined>;
  effective(productId: string, asOf: string): Promise<BomHeader | undefined>;
  lines(bomId: string): Promise<readonly BomLineRecord[]>;
  item(id: string): Promise<BomItem | undefined>;
  files(bomId: string): Promise<readonly DocFileView[]>;
}

export interface BomsReader extends BomStore {
  list(query: BomQuery): Promise<{ readonly items: readonly BomView[]; readonly total: number }>;
  detail(id: string, showPurchasePrice?: boolean): Promise<BomView | undefined>;
}

export interface BomsMutations {
  create(
    input: CreateBomInput,
    actorId: string,
    op?: OperationContext,
    transaction?: DatabaseConnection,
  ): Promise<BomView>;
  update(
    id: string,
    input: UpdateBomInput,
    op?: OperationContext,
    transaction?: DatabaseConnection,
  ): Promise<BomView>;
  void(id: string, op?: OperationContext, reason?: string): Promise<BomView>;
  /** RS-ITM-023：复制生成一张新 BOM；重发单号、换新版本名，行与损耗率一起复制。 */
  copy(
    id: string,
    actorId: string,
    input?: CopyBomInput,
    op?: OperationContext,
  ): Promise<BomView>;
  /** 导入工具用：在调用方的事务里建 / 改，只回新 id / 不回读详情。 */
  createInTransaction(
    tx: DatabaseConnection,
    input: CreateBomInput,
    actorId: string,
    op?: OperationContext,
  ): Promise<string>;
  updateInTransaction(
    tx: DatabaseConnection,
    id: string,
    input: UpdateBomInput,
    op?: OperationContext,
  ): Promise<void>;
}

export function brief(header: BomHeader): BomBrief {
  return {
    bomId: header.id,
    docNo: header.docNo,
    version: header.version,
    productId: header.productId,
    isDefault: header.isDefault,
    effectiveFrom: isoDate(header.effectiveFrom),
    effectiveTo: header.effectiveTo === null ? null : isoDate(header.effectiveTo),
  };
}

function lineView(
  line: BomLineRecord,
  item: BomItem,
  showPurchasePrice = false,
): BomLineView {
  return {
    id: line.id,
    lineNo: line.lineNo,
    itemId: line.itemId,
    qty: Number(line.qty),
    lossRate: Number(line.lossRate),
    childBomId: line.childBomId,
    note: line.note,
    item: {
      id: item.id,
      code: item.code,
      name: item.name,
      spec: item.spec,
      unitCode: item.unitCode,
      brand: item.brand,
      manufacturerModel: item.manufacturerModel,
      ...(showPurchasePrice
        ? {
            basePurchasePrice:
              item.basePurchasePrice === null || item.basePurchasePrice === undefined
                ? null
                : Number(item.basePurchasePrice),
          }
        : {}),
    },
  };
}

function matches(header: BomHeader, query: BomQuery): boolean {
  const q = query.q?.toLowerCase();
  return (
    (query.productId === undefined || header.productId === query.productId) &&
    (query.status === undefined || header.status === query.status) &&
    (query.effectiveOn === undefined ||
      (isoDate(header.effectiveFrom) <= query.effectiveOn &&
        (header.effectiveTo === null ||
          isoDate(header.effectiveTo) >= query.effectiveOn))) &&
    (q === undefined ||
      header.docNo.toLowerCase().includes(q) ||
      header.version.toLowerCase().includes(q))
  );
}


/** R-079 接入：路由传来的会话操作人，与业务写入同事务追加一行。 */
export interface OperationContext {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
}

const BOM_WHITELIST: readonly string[] = [
  'docNo', 'version', 'productId', 'isDefault', 'effectiveFrom',
  'effectiveTo', 'dailyOutput', 'status', 'groupCode', 'remark',
];

async function logOperation(
  knex: Knex,
  op: OperationContext | undefined,
  input: Omit<OperationLogInput, 'requestId' | 'whitelist' | 'sensitiveFields'>,
): Promise<void> {
  if (op === undefined) return;
  await recordOperation(knex, op.actor, {
    ...input,
    requestId: op.requestId,
    whitelist: BOM_WHITELIST,
    sensitiveFields: [],
  });
}

export class DatabaseBomsReader implements BomsReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly docFiles: DocFiles,
  ) {}

  public async header(id: string): Promise<BomHeader | undefined> {
    return await this.database.repository<BomHeader>('boms').findOne({ filter: { id } });
  }

  /** 先按生效区间过滤，再取默认位、最后版本字典序最大；没有就是没有。 */
  public async effective(
    productId: string,
    asOf: string,
  ): Promise<BomHeader | undefined> {
    const rows = await this.database.repository<BomHeader>('boms')
      .findMany({ filter: { productId, status: 'active' } });
    const candidates = rows
      .filter((row) =>
        isoDate(row.effectiveFrom) <= asOf &&
        (row.effectiveTo === null || isoDate(row.effectiveTo) >= asOf) &&
        asOf <= NO_END,
      )
      .sort((left, right) => {
        if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
        if (left.version !== right.version) {
          return left.version < right.version ? 1 : -1;
        }
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
    return candidates[0];
  }

  public async lines(bomId: string): Promise<readonly BomLineRecord[]> {
    return await this.database.repository<BomLineRecord>('bomLines')
      .findMany({
        filter: { bomId },
        sort: {
          kind: 'sort',
          version: 1,
          items: [{ kind: 'field', path: ['lineNo'], direction: 'asc' }],
        },
      });
  }

  public async operations(bomId: string): Promise<readonly BomOperationRecord[]> {
    return await this.database.repository<BomOperationRecord>('bomOperations')
      .findMany({
        filter: { bomId },
        sort: {
          kind: 'sort',
          version: 1,
          items: [{ kind: 'field', path: ['stepNo'], direction: 'asc' }],
        },
      });
  }

  public async item(id: string): Promise<BomItem | undefined> {
    return await this.database.repository<BomItem>('items').findOne({ filter: { id } });
  }

  public async files(bomId: string): Promise<readonly DocFileView[]> {
    const knex = await this.database.connection().client<Knex>();
    return await this.docFiles.filesOf(knex, 'bom', bomId);
  }

  public async list(
    query: BomQuery,
  ): Promise<{ readonly items: readonly BomView[]; readonly total: number }> {
    const rows = (await this.database.repository<BomHeader>('boms').findMany())
      .filter((row) => matches(row, query))
      .sort((left, right) =>
        left.docNo < right.docNo ? -1 : left.docNo > right.docNo ? 1 : 0,
      );
    const start = (query.page - 1) * query.pageSize;
    const page = rows.slice(start, start + query.pageSize);
    const items = await Promise.all(page.map(async (row) => await this.view(row)));
    return { items, total: rows.length };
  }

  public async detail(
    id: string,
    showPurchasePrice = false,
  ): Promise<BomView | undefined> {
    const header = await this.header(id);
    return header === undefined
      ? undefined
      : await this.view(header, showPurchasePrice);
  }

  private async view(
    header: BomHeader,
    showPurchasePrice = false,
  ): Promise<BomView> {
    const product = await this.item(header.productId);
    if (product === undefined) return fail('product-invalid');
    const lines = await this.lines(header.id);
    const items = await Promise.all(lines.map(async (line) => {
      const item = await this.item(line.itemId);
      if (item === undefined) return fail('item-not-found');
      return item;
    }));
    const operations = await this.operations(header.id);
    return {
      id: header.id,
      docNo: header.docNo,
      version: header.version,
      product: {
        id: product.id, code: product.code, name: product.name,
        spec: product.spec, unitCode: product.unitCode,
      },
      isDefault: header.isDefault,
      effectiveFrom: isoDate(header.effectiveFrom),
      effectiveTo: header.effectiveTo === null ? null : isoDate(header.effectiveTo),
      dailyOutput: header.dailyOutput === null ? null : Number(header.dailyOutput),
      status: header.status,
      groupCode: header.groupCode ?? null,
      remark: header.remark,
      createdAt: isoTime(header.createdAt),
      updatedAt: isoTime(header.updatedAt),
      lines: lines.map((line, index) =>
        lineView(line, items[index], showPurchasePrice)),
      operations: await Promise.all(
        operations.map(async (operation) => await this.operationView(operation)),
      ),
      files: await this.files(header.id),
    };
  }

  /** 工序区读模型：负责人与工作中心只回标识与名称，附件按 owner 绑定取。 */
  private async operationView(operation: BomOperationRecord): Promise<BomOperationView> {
    const workCenterId = nullableText(operation.workCenterId);
    const ownerUserId = nullableText(operation.ownerUserId);
    const knex = await this.database.connection().client<Knex>();
    return {
      id: operation.id,
      stepNo: operation.stepNo,
      operationId: nullableText(operation.operationId),
      operationCode: operation.operationCode,
      name: operation.name,
      unitWorkload: nullableNumber(operation.unitWorkload),
      workCenterId,
      workCenter: workCenterId === null ? null : await this.workCenterSummary(workCenterId),
      owner: ownerUserId === null ? null : await this.ownerSummary(ownerUserId),
      unitPrice: nullableNumber(operation.unitPrice),
      note: operation.note,
      sourceKey: operation.sourceKey,
      files: await this.docFiles.filesOf(knex, 'bom_operation', operation.id),
    };
  }

  private async ownerSummary(userId: string): Promise<{ userId: string; name: string }> {
    const user = await this.database
      .repository<{ readonly id: string; readonly name?: string | null }>('user')
      .findOne({ filter: { id: userId } as never });
    return { userId, name: user?.name ?? userId };
  }

  private async workCenterSummary(
    id: string,
  ): Promise<{ id: string; code: string; name: string } | null> {
    const row = await this.database
      .repository<{ readonly id: string; readonly code?: string | null; readonly name?: string | null }>(
        'workCenters',
      )
      .findOne({ filter: { id } as never });
    return row === undefined
      ? null
      : { id, code: String(row.code ?? ''), name: String(row.name ?? '') };
  }
}

export class DatabaseBomsMutations implements BomsMutations {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly docFiles: DocFiles,
    private readonly reader: BomsReader,
  ) {}

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.database.connection()).client<Knex>();
  }

  public async create(
    input: CreateBomInput,
    actorId: string,
    op?: OperationContext,
  ): Promise<BomView> {
    const id = await this.inTransaction(undefined, async (tx) =>
      await this.createInTransaction(tx, input, actorId, op));
    return (await this.reader.detail(id)) ?? fail('bom-not-found');
  }

  /**
   * 导入工具用：在调用方的整批事务里建一张 BOM，只回新 id。
   * 不在这里读详情 —— 外层事务还没提交，走全局连接的 reader 看不到这一行。
   */
  public async createInTransaction(
    tx: DatabaseConnection,
    input: CreateBomInput,
    actorId: string,
    op?: OperationContext,
  ): Promise<string> {
      await this.lock(tx);
      await this.requireProduct(tx, input.productId);
      const from = date(input.effectiveFrom, 'effectiveFrom');
      const to = input.effectiveTo === undefined || input.effectiveTo === null
        ? null
        : date(input.effectiveTo, 'effectiveTo');
      if (to !== null && to < from) return fail('invalid-input', 'effectiveTo');
      await this.requireNoEffectiveOverlap(tx, input.productId, from, to);
      const version = text(input.version, 'version', MAX_VERSION_LENGTH);
      const dailyOutput = input.dailyOutput === undefined || input.dailyOutput === null
        ? null
        : nonNegative(input.dailyOutput, 'dailyOutput');
      const remark = input.remark === undefined ? '' : text(input.remark, 'remark', 1000);
      const groupCode = input.groupCode === undefined || input.groupCode === null
        ? null
        : text(input.groupCode, 'groupCode', 64);
      const isDefault = input.isDefault === true;
      const lines = await this.validateLines(tx, input.lines);
      // 先清掉别的默认再插：部分唯一索引不允许两条在用默认同时存在。
      if (isDefault) await this.clearOtherDefaults(tx, input.productId);
      const docNo = await this.codes.nextCode(tx, CODE_PREFIXES.bom);
      const now = new Date();
      const row = await tx.repository<BomHeader>('boms')
        .createOne({
          values: {
            id: randomId(),
            docNo,
            version,
            productId: input.productId,
            isDefault,
            effectiveFrom: from,
            effectiveTo: to,
            dailyOutput,
            status: 'active',
            groupCode,
            remark,
            createdById: actorId,
            createdAt: now,
            updatedAt: now,
          },
        })
        .catch((error: unknown) => {
          if (isUniqueConstraintViolation(error)) return fail('version-taken');
          throw error;
        });
      await this.replaceLines(tx, row.record.id, lines);
      await this.replaceOperations(
        tx,
        row.record.id,
        await this.validateOperations(tx, input.operations ?? []),
        actorId,
      );
      await logOperation(await this.knex(tx), op, {
        docType: 'boms', docId: row.record.id, action: 'create', changeSummary: { changed: [
          { field: 'docNo', after: docNo },
          { field: 'version', after: version },
          { field: 'productId', after: input.productId },
          { field: 'isDefault', after: isDefault },
          { field: 'effectiveFrom', after: from },
          { field: 'effectiveTo', after: to },
          { field: 'dailyOutput', after: dailyOutput },
          { field: 'status', after: 'active' },
          { field: 'groupCode', after: groupCode },
          { field: 'remark', after: remark },
        ] },
      });
      if (input.fileIds !== undefined) {
        await this.docFiles.bind(
          await tx.client<Knex>(), 'bom', row.record.id, input.fileIds, actorId,
        );
      }
      return row.record.id;
  }

  public async update(
    id: string,
    input: UpdateBomInput,
    op?: OperationContext,
  ): Promise<BomView> {
    await this.inTransaction(undefined, async (tx) =>
      await this.updateInTransaction(tx, id, input, op));
    return (await this.reader.detail(id)) ?? fail('bom-not-found');
  }

  /** 导入工具用：在调用方的整批事务里改一张 BOM，不读回详情。 */
  public async updateInTransaction(
    tx: DatabaseConnection,
    id: string,
    input: UpdateBomInput,
    op?: OperationContext,
  ): Promise<void> {
      await this.lock(tx);
      const current = await this.reader.header(id);
      if (current === undefined) return fail('bom-not-found');
      const currentFrom = isoDate(current.effectiveFrom);
      const currentTo = current.effectiveTo === null ? null : isoDate(current.effectiveTo);
      const from = input.effectiveFrom === undefined
        ? currentFrom
        : date(input.effectiveFrom, 'effectiveFrom');
      const to = input.effectiveTo === undefined
        ? currentTo
        : (input.effectiveTo === null ? null : date(input.effectiveTo, 'effectiveTo'));
      if (to !== null && to < from) return fail('invalid-input', 'effectiveTo');
      const status = input.status ?? current.status;
      if (status !== 'active' && status !== 'inactive') {
        return fail('invalid-input', 'status');
      }
      // 成品不可改：PATCH 的 schema 也不收 productId。
      const productId = current.productId;
      await this.requireProduct(tx, productId);
      // 只有区间变了、或从停用改回在用才校验；存量重叠的版本仍可改备注等无关字段。
      const rangeChanged = from !== currentFrom || to !== currentTo;
      const reactivated = status === 'active' && current.status !== 'active';
      if (status === 'active' && (rangeChanged || reactivated)) {
        await this.requireNoEffectiveOverlap(tx, productId, from, to, id);
      }
      const version = input.version === undefined
        ? current.version
        : text(input.version, 'version', MAX_VERSION_LENGTH);
      const dailyOutput = input.dailyOutput === undefined
        ? (current.dailyOutput === null ? null : Number(current.dailyOutput))
        : (input.dailyOutput === null ? null : nonNegative(input.dailyOutput, 'dailyOutput'));
      const remark = input.remark === undefined
        ? current.remark
        : text(input.remark, 'remark', 1000);
      const groupCode = input.groupCode === undefined
        ? current.groupCode
        : (input.groupCode === null ? null : text(input.groupCode, 'groupCode', 64));
      const isDefault = input.isDefault ?? current.isDefault;
      const lines = input.lines === undefined
        ? undefined
        : await this.validateLines(tx, input.lines, id);

      // 与建单同理：先让别的默认失效，再写自己，避免撞部分唯一索引。
      if (isDefault && status === 'active') {
        await this.clearOtherDefaults(tx, productId, id);
      }
      await tx.repository<BomHeader>('boms')
        .updateOne({
          filter: { id },
          values: {
            version,
            effectiveFrom: from,
            effectiveTo: to,
            dailyOutput,
            status,
            groupCode,
            remark,
            isDefault,
            updatedAt: new Date(),
          },
        })
        .catch((error: unknown) => {
          if (isUniqueConstraintViolation(error)) return fail('version-taken');
          throw error;
        });
      if (lines !== undefined) await this.replaceLines(tx, id, lines);
      if (input.operations !== undefined) {
        await this.replaceOperations(
          tx,
          id,
          await this.validateOperations(tx, input.operations),
          String(current.createdById),
        );
      }
      const actorId = String(current.createdById);
      if (input.fileIds !== undefined) {
        await this.docFiles.bind(
          await tx.client<Knex>(), 'bom', id, input.fileIds, actorId,
        );
      }
      await logOperation(await this.knex(tx), op, {
        docType: 'boms', docId: id, action: 'update', changeSummary: { changed: [
          { field: 'version', before: current.version, after: version },
          { field: 'status', before: current.status, after: status },
          { field: 'groupCode', before: current.groupCode, after: groupCode },
          { field: 'remark', before: current.remark, after: remark },
          { field: 'isDefault', before: current.isDefault, after: isDefault },
          ...(input.lines === undefined ? [] : [{ field: 'lines', after: 'replaced' }]),
          ...(input.operations === undefined ? [] : [{ field: 'operations', after: 'replaced' }]),
        ] },
      });
  }

  public async void(id: string, op?: OperationContext, reason?: string): Promise<BomView> {
    await this.inTransaction(undefined, async (tx) => {
      await this.lock(tx);
      const current = await this.reader.header(id);
      if (current === undefined) return fail('bom-not-found');
      await tx.repository<BomHeader>('boms').updateOne({
        filter: { id },
        values: { status: 'inactive', updatedAt: new Date() },
      });
      await logOperation(await this.knex(tx), op, {
        docType: 'boms', docId: id, action: 'void', reason,
        changeSummary: { changed: [
          { field: 'status', before: current.status, after: 'inactive' },
        ] },
      });
    });
    return (await this.reader.detail(id)) ?? fail('bom-not-found');
  }

  /**
   * RS-ITM-023 / R019-05：复制一张 BOM。单号由发号器重发、版本名换成 `<原版本>-copy[N]`；
   * 成品、日产量、分组、备注与明细（含损耗率）照抄，生效区间不照抄：
   * 请求带了区间就按请求建；没带时源版本有结束日取其次日、结束日为空；
   * 源版本此后一直生效又没带区间时，提示先给原版本设置结束日期。
   * 默认位、工序区与附件不复制，避免抢走原版的默认位、或把无关的工序与文件带进新版本。
   */
  public async copy(
    id: string,
    actorId: string,
    input?: CopyBomInput,
    op?: OperationContext,
  ): Promise<BomView> {
    const newId = await this.inTransaction(undefined, async (tx) => {
      await this.lock(tx);
      const current = await this.reader.header(id);
      if (current === undefined) return fail('bom-not-found');
      const currentTo = current.effectiveTo === null ? null : isoDate(current.effectiveTo);
      const requestedFrom = input?.effectiveFrom;
      const requestedTo = input?.effectiveTo;
      let from: string;
      let to: string | null;
      if (requestedFrom !== undefined || requestedTo !== undefined) {
        // 请求带了区间就按请求建，区间半套或结束日缺省是无效入参。
        if (requestedFrom === undefined) return fail('invalid-input', 'effectiveFrom');
        if (requestedTo === undefined) return fail('invalid-input', 'effectiveTo');
        from = date(requestedFrom, 'effectiveFrom');
        to = requestedTo === null ? null : date(requestedTo, 'effectiveTo');
        if (to !== null && to < from) return fail('invalid-input', 'effectiveTo');
      } else if (currentTo === null || currentTo >= NO_END) {
        // 源版本此后一直生效又没带区间：没有可推导的起点。
        return fail('effective-overlap', openEndedCopyDetail(current.version));
      } else {
        from = nextDay(currentTo);
        to = null;
      }
      const lines = (await this.reader.lines(id)).map((line) => ({
        itemId: line.itemId,
        qty: Number(line.qty),
        lossRate: Number(line.lossRate),
        ...(line.childBomId === null ? {} : { childBomId: line.childBomId }),
        note: line.note,
      }));
      return await this.createInTransaction(tx, {
        version: await this.nextCopyVersion(tx, current.productId, current.version),
        productId: current.productId,
        isDefault: false,
        effectiveFrom: from,
        effectiveTo: to,
        dailyOutput: current.dailyOutput === null ? null : Number(current.dailyOutput),
        groupCode: current.groupCode,
        ...(current.remark === '' ? {} : { remark: current.remark }),
        lines,
      }, actorId, op);
    });
    return (await this.reader.detail(newId)) ?? fail('bom-not-found');
  }

  /** 同一成品下版本名唯一：`-copy`、`-copy2`…… 直到空位；超长截断原版本部分。 */
  private async nextCopyVersion(
    tx: DatabaseConnection,
    productId: string,
    version: string,
  ): Promise<string> {
    for (let attempt = 1; attempt <= 99; attempt += 1) {
      const suffix = attempt === 1 ? '-copy' : `-copy${attempt}`;
      const candidate = `${version.slice(0, MAX_VERSION_LENGTH - suffix.length)}${suffix}`;
      const found = await tx.repository<BomHeader>('boms')
        .findOne({ filter: { productId, version: candidate } });
      if (found === undefined) return candidate;
    }
    return fail('version-taken', version);
  }

  private async inTransaction<T>(
    transaction: DatabaseConnection | undefined,
    work: (tx: DatabaseConnection) => Promise<T>,
  ): Promise<T> {
    return transaction === undefined
      ? await this.database.transaction(work)
      : await work(transaction);
  }

  /** 默认位切换串行化；锁随事务释放，部分唯一索引兜底。 */
  private async lock(tx: DatabaseConnection): Promise<void> {
    if (tx.dialect !== 'postgres') return;
    const knex = await tx.client<Knex>();
    await knex.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [WRITE_LOCK_KEY]);
  }

  private async requireProduct(
    tx: DatabaseConnection,
    id: string,
  ): Promise<void> {
    const row = await tx.repository<BomItem>('items').findOne({ filter: { id } });
    if (row === undefined || row.itemType !== 'product' || row.status !== 'active') {
      return fail('product-invalid');
    }
  }

  /**
   * R019-05：同一成品、状态在用的版本区间两两不重叠；更新时排除自身。
   * 停用的版本不参与比较。存量重叠不在这里清理，只有再次保存撞上才拒绝。
   */
  private async requireNoEffectiveOverlap(
    tx: DatabaseConnection,
    productId: string,
    from: string,
    to: string | null,
    excludeId?: string,
  ): Promise<void> {
    const rows = await tx.repository<BomHeader>('boms')
      .findMany({ filter: { productId, status: 'active' } });
    const conflict = rows
      .filter((row) => row.id !== excludeId && intervalsOverlap(row, from, to))
      .sort((left, right) => {
        const leftFrom = isoDate(left.effectiveFrom);
        const rightFrom = isoDate(right.effectiveFrom);
        if (leftFrom !== rightFrom) return leftFrom < rightFrom ? -1 : 1;
        if (left.version !== right.version) return left.version < right.version ? -1 : 1;
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      })[0];
    if (conflict !== undefined) return fail('effective-overlap', overlapDetail(conflict));
  }

  private async validateLines(
    tx: DatabaseConnection,
    lines: readonly BomLineInput[],
    ownerId?: string,
  ): Promise<readonly BomLineInput[]> {
    const seen = new Set<string>();
    for (const line of lines) {
      const itemId = text(line.itemId, 'itemId', 64);
      if (seen.has(itemId)) return fail('line-duplicated', itemId);
      seen.add(itemId);
      quantity(line.qty, 'qty');
      if (line.lossRate !== undefined) rate(line.lossRate, 'lossRate');
      if (line.note !== undefined && line.note !== null) {
        text(line.note, 'note', 500);
      }
      const item = await tx.repository<BomItem>('items')
        .findOne({ filter: { id: itemId } });
      if (item === undefined || item.status !== 'active') {
        return fail('item-not-found', itemId);
      }
      // RS-ITM-025：BOM 配件行只接物料 / 产品，服务类物品不能进（待确认 3 取甲）。
      if (item.itemType === 'service') {
        return fail('item-type-invalid', itemId);
      }
      if (line.childBomId !== undefined && line.childBomId !== null) {
        const child = await tx.repository<BomHeader>('boms')
          .findOne({ filter: { id: line.childBomId } });
        if (child === undefined) return fail('bom-not-found', line.childBomId);
        if (child.status !== 'active') return fail('bom-inactive', line.childBomId);
        await this.assertNoCycle(line.childBomId, ownerId, new Set<string>());
      }
    }
    return lines;
  }

  /**
   * 从新挂的子 BOM 对所有 childBomId 做深度优先：一张 BOM 可以有多条子链接，
   * 只看第一条会漏掉「指向自己的那行排在后面」的环。任一条路径走回 ownerId 就是环；
   * seen 跨分支共享，已走过的节点不会再通向 ownerId，也顺带挡住库里已有的环。
   */
  private async assertNoCycle(
    cursor: string,
    ownerId: string | undefined,
    seen: Set<string>,
  ): Promise<void> {
    const walk = async (id: string, depth: number): Promise<void> => {
      if (id === ownerId) return fail('cycle', id);
      if (depth > MAX_CHAIN_DEPTH) return fail('invalid-input', 'depth');
      if (seen.has(id)) return;
      seen.add(id);
      const header = await this.reader.header(id);
      if (header === undefined) return fail('bom-not-found', id);
      const lines = await this.reader.lines(header.id);
      for (const line of lines) {
        if (line.childBomId !== null && line.childBomId !== '') {
          await walk(line.childBomId, depth + 1);
        }
      }
    };
    await walk(cursor, 1);
  }

  private async clearOtherDefaults(
    tx: DatabaseConnection,
    productId: string,
    keepId?: string,
  ): Promise<void> {
    // 逐行按主键清，$ne 这类简写在 v3 上不稳；锁内重读，部分唯一索引兜底并发。
    const rows = await tx.repository<BomHeader>('boms').findMany({
      filter: { productId, status: 'active', isDefault: true },
    });
    for (const row of rows) {
      if (row.id === keepId) continue;
      await tx.repository<BomHeader>('boms').updateOne({
        filter: { id: row.id },
        values: { isDefault: false, updatedAt: new Date() },
      });
    }
  }

  private async validateOperations(
    tx: DatabaseConnection,
    operations: readonly BomOperationInput[],
  ): Promise<readonly BomOperationInput[]> {
    const steps = new Set<number>();
    const sources = new Set<string>();
    const normalized: BomOperationInput[] = [];
    for (const operation of operations) {
      const stepNo = operation.stepNo;
      if (!Number.isInteger(stepNo) || stepNo < 1) {
        return fail('invalid-input', 'stepNo');
      }
      if (steps.has(stepNo)) return fail('operation-step-taken', String(stepNo));
      steps.add(stepNo);
      const operationCode = text(operation.operationCode, 'operationCode', 64);
      const name = text(operation.name, 'name', 128);
      const operationId = nullableText(operation.operationId);
      if (operationId !== null) {
        // 只能引用在用工序；停用与不存在都按同一规则码回，不暴露目录细节。
        const row = await tx.repository<{ readonly active?: boolean | null }>('operations')
          .findOne({ filter: { id: operationId } as never });
        if (row === undefined || row.active !== true) {
          return fail('operation-invalid', operationId);
        }
      }
      const workCenterId = nullableText(operation.workCenterId);
      if (workCenterId !== null) text(workCenterId, 'workCenterId', 64);
      const ownerUserId = nullableText(operation.ownerUserId);
      if (ownerUserId !== null) text(ownerUserId, 'ownerUserId', 64);
      const sourceKey = nullableText(operation.sourceKey);
      if (sourceKey !== null) {
        text(sourceKey, 'sourceKey', 64);
        if (sources.has(sourceKey)) return fail('operation-invalid', sourceKey);
        sources.add(sourceKey);
      }
      const unitWorkload = operation.unitWorkload === undefined || operation.unitWorkload === null
        ? null
        : nonNegative(operation.unitWorkload, 'unitWorkload');
      const unitPrice = operation.unitPrice === undefined || operation.unitPrice === null
        ? null
        : nonNegative(operation.unitPrice, 'unitPrice');
      const note = operation.note === undefined || operation.note === null
        ? null
        : text(operation.note, 'note', 500);
      normalized.push({
        stepNo,
        operationId,
        operationCode,
        name,
        unitWorkload,
        workCenterId,
        ownerUserId,
        unitPrice,
        note,
        sourceKey,
        ...(operation.fileIds === undefined ? {} : { fileIds: operation.fileIds }),
      });
    }
    return normalized;
  }

  /**
   * 整单替换工序区，但带 sourceKey 的行按 (bomId, sourceKey) 更新而不是删了重插：
   * 旧系统导入与页面再次保存都靠这个稳定键保住行身份。没有 sourceKey 的行不参与匹配。
   */
  private async replaceOperations(
    tx: DatabaseConnection,
    bomId: string,
    operations: readonly BomOperationInput[],
    actorId: string,
  ): Promise<void> {
    const knex = await tx.client<Knex>();
    const existing = (await knex('bom_operations')
      .where({ bom_id: bomId })
      .select('id', 'source_key')) as unknown as {
        readonly id: string;
        readonly source_key: string | null;
      }[];
    const bySource = new Map<string, string>();
    for (const row of existing) {
      if (row.source_key !== null && row.source_key !== '') {
        bySource.set(String(row.source_key), String(row.id));
      }
    }
    const updates: { id: string; operation: BomOperationInput }[] = [];
    const inserts: { id: string; operation: BomOperationInput }[] = [];
    const keep = new Set<string>();
    for (const operation of operations) {
      const sourceKey = nullableText(operation.sourceKey);
      const matched = sourceKey === null ? undefined : bySource.get(sourceKey);
      if (matched !== undefined && !keep.has(matched)) {
        keep.add(matched);
        updates.push({ id: matched, operation });
      } else {
        const id = randomId();
        keep.add(id);
        inserts.push({ id, operation });
      }
    }
    const removed = existing
      .map((row) => String(row.id))
      .filter((id) => !keep.has(id));
    if (removed.length > 0) {
      await knex('bom_operations').whereIn('id', removed).delete();
      // 工序行删掉后解除附件绑定，避免 doc_files 指向不存在的 owner。
      await knex('doc_files')
        .where({ owner_type: 'bom_operation' })
        .whereIn('owner_id', removed)
        .update({ owner_id: null });
    }
    // 两段更新：先把保留行挪到临时负号，避免同单内互换 stepNo 时撞唯一约束。
    for (const [index, entry] of updates.entries()) {
      await knex('bom_operations')
        .where({ id: entry.id })
        .update({ step_no: -(index + 1) });
    }
    const now = new Date();
    try {
      for (const { id, operation } of updates) {
        await knex('bom_operations')
          .where({ id })
          .update({ ...operationRow(operation), updated_at: now });
        if (operation.fileIds !== undefined) {
          await this.docFiles.bind(
            knex, 'bom_operation', id, operation.fileIds, actorId,
          );
        }
      }
      for (const { id, operation } of inserts) {
        await knex('bom_operations').insert({
          id,
          bom_id: bomId,
          ...operationRow(operation),
          created_at: now,
          updated_at: now,
        });
        if (operation.fileIds !== undefined) {
          await this.docFiles.bind(
            knex, 'bom_operation', id, operation.fileIds, actorId,
          );
        }
      }
    } catch (error: unknown) {
      if (isUniqueConstraintViolation(error)) return fail('operation-step-taken');
      throw error;
    }
  }

  private async replaceLines(
    tx: DatabaseConnection,
    bomId: string,
    lines: readonly BomLineInput[],
  ): Promise<void> {
    const knex = await tx.client<Knex>();
    await knex('bom_lines').where({ bom_id: bomId }).delete();
    for (const [index, line] of lines.entries()) {
      await knex('bom_lines').insert({
        id: randomId(),
        bom_id: bomId,
        line_no: index + 1,
        item_id: line.itemId,
        qty: line.qty,
        loss_rate: line.lossRate ?? 0,
        child_bom_id: line.childBomId ?? null,
        note: line.note ?? null,
      });
    }
  }
}

/** UUID v4，不引入新依赖；业务编码由发号服务给。 */
function randomId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 12).join('')}`;
}

export const bomsReaderToken: ServiceToken<BomsReader> =
  createServiceToken<BomsReader>('app/boms-reader');
export const bomsMutationsToken: ServiceToken<BomsMutations> =
  createServiceToken<BomsMutations>('app/boms-mutations');

export default class BomsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.boms';

  public override register(): void {
    this.app.container.singleton(bomsReaderToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const docFiles = this.app.container.resolve(docFilesToken);
      return new DatabaseBomsReader(database, docFiles);
    });
    this.app.container.singleton(bomsMutationsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      const docFiles = this.app.container.resolve(docFilesToken);
      const reader = this.app.container.resolve(bomsReaderToken);
      return new DatabaseBomsMutations(database, codes, docFiles, reader);
    });
  }
}
