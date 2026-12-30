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
import { docFilesToken, type DocFiles } from './doc-files.js';
import { dateOnly } from '../helpers/date-only.js';

/**
 * R-019 MVP：物料、计量单位、物料分类的读服务与写服务。
 *
 * 读服务经 HTTP 读端点用，返回副本；写服务把校验、咨询锁与事务放在一起：
 * - 建、改都在事务开头取固定键的 `pg_advisory_xact_lock`，锁内重读引用的单位与
 *   分类，再写入。停用单位前也取同一把锁、重查引用，避免并发建物料绕过检查。
 * - 物料编码由 R-016 的发号服务在业务事务内领：物料 `CODE_PREFIXES.item`（M），
 *   产品 `CODE_PREFIXES.product`（P）。回滚即归还；唯一约束再兜一层。
 * - 编码与 id 不可改：写服务根本没有收它们的入参，端点还会拒掉请求体里的 `code`。
 *
 * 不提供删除。停用代替，且单位被引用时不许停用。
 */
const STRUCTURE_LOCK_KEY = 'hs-erp:items:structure';

export type ItemRuleCode =
  | 'invalid-input'
  | 'item-not-found'
  | 'unit-not-found'
  | 'category-not-found'
  | 'code-taken'
  | 'unit-code-taken'
  | 'category-code-taken'
  | 'item-code-immutable'
  | 'empty-patch'
  | 'unit-in-use'
  | 'unit-inactive'
  | 'category-inactive'
  | 'item-inactive'
  | 'invalid-parent'
  | 'limit-invalid'
  | 'aux-unit-invalid'
  | 'number-invalid'
  | 'category-too-deep'
  // RS-ITM-011：图片超过六张 / 附件 id 非法。
  | 'image-too-many'
  | 'file-invalid'
  // RS-INV-005（扫码窄读，与 R-022 第三批共用）：按条码/编码精确查一个，查不到或多条命中。
  | 'lookup-not-found'
  | 'lookup-ambiguous'
  // 2026-12-22 R133-02：只有 items.create 的账号新建物料时请求体带了两个基准价。
  | 'create-price-forbidden';

export class ItemRuleError extends Error {
  public constructor(
    readonly code: ItemRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Item rule violated: ${code}`);
    this.name = 'ItemRuleError';
  }
}

function fail(code: ItemRuleCode, detail?: string): never {
  throw new ItemRuleError(code, detail);
}

export interface ItemRecord {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly itemType: string;
  readonly categoryCode: string | null;
  readonly unitCode: string;
  readonly status: string;
  /** R019-06：隐藏 = 列表与选择器里默认不出现；停用仍只由 status 表达。 */
  readonly hidden: boolean;
  readonly legacyCode: string | null;
  readonly note: string | null;
  readonly createdById: string;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
  // 复刻波 0 加片。decimal 在 Postgres 里读回来可能是字符串，viewItem 统一转成 number。
  readonly englishName: string | null;
  readonly stockMin: number | null;
  readonly stockMax: number | null;
  readonly basePurchasePrice: number | null;
  readonly baseSalesPrice: number | null;
  readonly barcode: string | null;
  readonly brand: string | null;
  readonly manufacturerModel: string | null;
  readonly auxUnitCode: string | null;
  readonly unitRatio: number | null;
  readonly purchaseLeadDays: number | null;
  // RS-ITM-011：纯文本商品描述与按显示顺序排列的图片文件 id。
  readonly description: string | null;
  readonly imageFileIds: readonly string[] | null;
  /** R-070：来料必检开关，默认关；只记录，不拦没有检验单的入库。 */
  readonly inspectionRequired: boolean;
  // 复刻补齐 第 1 条：读时按 stockBalances 汇总，不在库里存；由端点按 stockView 裁。
  readonly currentStock?: number;
  readonly stockStatus?: 'belowMin' | 'aboveMax' | 'normal' | 'negative';
}

export interface UnitRecord {
  readonly code: string;
  readonly name: string;
  readonly decimals: number;
  readonly status: string;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

export interface CategoryRecord {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly status: string;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
  readonly sort: number;
  /** 从根到它自己；读的时候沿 parentId 算，不落库。 */
  readonly path?: readonly { readonly code: string; readonly name: string }[];
}

export interface DictionaryQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly q?: string;
  readonly status?: string;
  /** `root` 取顶层；其它值精确匹配父 id。 */
  readonly parentId?: string;
}

export interface ItemQuery extends DictionaryQuery {
  readonly itemType?: string;
  readonly categoryCode?: string;
  readonly brand?: string;
  readonly includeSubcategories?: boolean;
  readonly stockStatus?: 'belowMin' | 'aboveMax' | 'normal' | 'negative';
  /** 既有 status 参数的别名，两种写法并存。 */
  readonly displayStatus?: string;
  /** R019-06：不传等价于 `false`（只看未隐藏）；`all` 两者都回。 */
  readonly hidden?: 'false' | 'true' | 'all';
}

type StockStatus = 'belowMin' | 'aboveMax' | 'normal' | 'negative';

function derivedStatus(row: ItemRecord, qty: number): StockStatus {
  // R-086 第三批复刻（RS-HOM-003）：负库存单独一档，正常业务下不会出现。
  if (qty < 0) return 'negative';
  const min = row.stockMin === null || row.stockMin === undefined ? null : Number(row.stockMin);
  const max = row.stockMax === null || row.stockMax === undefined ? null : Number(row.stockMax);
  if (min !== null && qty < min) return 'belowMin';
  if (max !== null && qty > max) return 'aboveMax';
  return 'normal';
}

function withStock(
  row: ItemRecord,
  qtyByItem: ReadonlyMap<string, number>,
): ItemRecord {
  const currentStock = qtyByItem.get(row.id) ?? 0;
  return { ...row, currentStock, stockStatus: derivedStatus(row, currentStock) };
}

/**
 * 选项端点的窄行：标识、编码、名称、规格与已解析的单位名，加上明细要展示的五个主档属性
 * （RS-SAL-005：品牌、制造商型号、英文名称、条码、类目编码）与首图 id；不含价格等其它列。
 */
export interface ItemOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unit: string;
  readonly englishName: string | null;
  readonly barcode: string | null;
  readonly brand: string | null;
  readonly manufacturerModel: string | null;
  readonly categoryCode: string | null;
  /** RS-SAL-005：明细图片列只带首图 id，取物品 imageFileIds 的第一个；没有图片是 null。 */
  readonly itemImageFileId: string | null;
}

export interface ItemOptionsQuery {
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
}

export interface CreateItemInput {
  readonly name: string;
  readonly itemType: string;
  readonly spec?: string | null;
  readonly categoryCode?: string | null;
  readonly unitCode: string;
  readonly legacyCode?: string | null;
  readonly note?: string | null;
  readonly englishName?: string | null;
  readonly stockMin?: number | null;
  readonly stockMax?: number | null;
  readonly basePurchasePrice?: number | null;
  readonly baseSalesPrice?: number | null;
  readonly barcode?: string | null;
  readonly brand?: string | null;
  readonly manufacturerModel?: string | null;
  readonly auxUnitCode?: string | null;
  readonly unitRatio?: number | null;
  readonly purchaseLeadDays?: number | null;
  readonly description?: string | null;
  readonly imageFileIds?: readonly string[] | null;
  readonly fileIds?: readonly string[] | null;
}

export interface UpdateItemInput {
  readonly name?: string;
  readonly spec?: string | null;
  readonly itemType?: string;
  readonly categoryCode?: string | null;
  readonly unitCode?: string;
  readonly status?: string;
  /** R019-06：只改可见性的开关；已停用行也允许单独改它。 */
  readonly hidden?: boolean;
  readonly legacyCode?: string | null;
  readonly note?: string | null;
  readonly englishName?: string | null;
  readonly stockMin?: number | null;
  readonly stockMax?: number | null;
  readonly basePurchasePrice?: number | null;
  readonly baseSalesPrice?: number | null;
  readonly barcode?: string | null;
  readonly brand?: string | null;
  readonly manufacturerModel?: string | null;
  readonly auxUnitCode?: string | null;
  readonly unitRatio?: number | null;
  readonly purchaseLeadDays?: number | null;
  readonly description?: string | null;
  readonly imageFileIds?: readonly string[] | null;
  readonly fileIds?: readonly string[] | null;
}

export interface CreateUnitInput {
  readonly code: string;
  readonly name: string;
  readonly decimals?: number;
}

export interface UpdateUnitInput {
  readonly name?: string;
  readonly decimals?: number;
  readonly status?: string;
}

export interface CreateCategoryInput {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly parentId?: string | null;
  readonly sort?: number;
}

export interface UpdateCategoryInput {
  readonly name?: string;
  readonly parentId?: string | null;
  readonly status?: string;
  readonly sort?: number;
}

/** R-019 复刻补齐 第 2 条：物品详情的四段往来摘要；没权限的段由端点回空数组，不报 403。 */
export interface ItemRelationOrder {
  readonly orderNo: string;
  readonly orderDate: string;
  readonly qty: number;
  readonly amount: number | null;
}

export interface ItemStockTransaction {
  readonly docNo: string;
  readonly at: string;
  readonly qtyDelta: number;
  readonly balanceAfter: number;
}

export interface ItemBomSummary {
  readonly docNo: string;
  readonly version: string;
  readonly isDefault: boolean;
  readonly dailyOutput: number | null;
}

export interface ItemRelationOptions {
  readonly purchases: boolean;
  readonly purchasesPrice: boolean;
  readonly sales: boolean;
  readonly salesPrice: boolean;
  readonly stockTransactions: boolean;
  readonly boms: boolean;
}

export interface ItemRelations {
  readonly purchases: readonly ItemRelationOrder[];
  readonly sales: readonly ItemRelationOrder[];
  readonly stockTransactions: readonly ItemStockTransaction[];
  readonly boms: readonly ItemBomSummary[];
}

export interface ItemsReader {
  list(query: ItemQuery): Promise<Page<ItemRecord>>;
  /** 搜索下拉专用：q 匹配编码、名称、规格与条码，unit 是单位名（取不到时退回编码）。 */
  options(query: ItemOptionsQuery): Promise<Page<ItemOption>>;
  /**
   * RS-INV-005 / R-022 第三批的扫码窄读：按条码或编码**精确**匹配一个物品；
   * 查不到回 undefined（端点转 404），多条命中抛 lookup-ambiguous（端点转 422）。
   */
  lookup(code: string): Promise<ItemRecord | undefined>;
  detail(id: string): Promise<ItemRecord | undefined>;
  relations(
    id: string,
    options: ItemRelationOptions,
  ): Promise<ItemRelations | undefined>;
  listUnits(query: DictionaryQuery): Promise<Page<UnitRecord>>;
  unitDetail(code: string): Promise<UnitRecord | undefined>;
  listCategories(query: DictionaryQuery): Promise<Page<CategoryRecord>>;
  categoryDetail(id: string): Promise<CategoryRecord | undefined>;
}

export interface ItemsMutations {
  create(
    input: CreateItemInput,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<ItemRecord>;
  update(
    id: string,
    input: UpdateItemInput,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<ItemRecord>;
  /** RS-ITM-006：复制字段、重发编码；图片与附件引用都不复制（2026-12-02 裁决）。 */
  copy(
    id: string,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<ItemRecord>;
  createUnit(input: CreateUnitInput, op?: OperationContext): Promise<UnitRecord>;
  updateUnit(code: string, input: UpdateUnitInput, op?: OperationContext): Promise<UnitRecord>;
  createCategory(input: CreateCategoryInput, op?: OperationContext): Promise<CategoryRecord>;
  updateCategory(id: string, input: UpdateCategoryInput, op?: OperationContext): Promise<CategoryRecord>;
}

const iso = (value: string | Date): string =>
  value instanceof Date ? value.toISOString() : String(value);

const nullableText = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? null : trimmed;
};

const numberOrNull = (value: number | string | null | undefined): number | null =>
  value === undefined || value === null ? null : Number(value);

function viewItem(row: ItemRecord): ItemRecord {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    spec: row.spec ?? null,
    itemType: row.itemType,
    categoryCode: row.categoryCode ?? null,
    unitCode: row.unitCode,
    status: row.status,
    hidden: Boolean(row.hidden),
    legacyCode: row.legacyCode ?? null,
    note: row.note ?? null,
    createdById: row.createdById,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    englishName: row.englishName ?? null,
    stockMin: numberOrNull(row.stockMin),
    stockMax: numberOrNull(row.stockMax),
    basePurchasePrice: numberOrNull(row.basePurchasePrice),
    baseSalesPrice: numberOrNull(row.baseSalesPrice),
    barcode: row.barcode ?? null,
    brand: row.brand ?? null,
    manufacturerModel: row.manufacturerModel ?? null,
    auxUnitCode: row.auxUnitCode ?? null,
    unitRatio: numberOrNull(row.unitRatio),
    purchaseLeadDays: numberOrNull(row.purchaseLeadDays),
    description: row.description ?? null,
    imageFileIds: row.imageFileIds ?? null,
    inspectionRequired: Boolean(row.inspectionRequired),
    ...(row.currentStock === undefined
      ? {}
      : { currentStock: row.currentStock, stockStatus: row.stockStatus ?? 'normal' }),
  };
}

function viewUnit(row: UnitRecord): UnitRecord {
  return {
    code: row.code,
    name: row.name,
    decimals: Number(row.decimals),
    status: row.status,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** 从根到它自己；沿 parentId 往上取，缺父或成环就停，不让坏数据卡住读端点。 */
function categoryPath(
  row: CategoryRecord,
  byId: ReadonlyMap<string, CategoryRecord>,
): readonly { readonly code: string; readonly name: string }[] {
  const path: { code: string; name: string }[] = [];
  const seen = new Set<string>();
  let cursor: CategoryRecord | undefined = row;
  while (cursor !== undefined && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    path.unshift({ code: cursor.code, name: cursor.name });
    if (cursor.parentId === null || cursor.parentId === '') break;
    cursor = byId.get(cursor.parentId);
  }
  return path;
}

function viewCategory(
  row: CategoryRecord,
  all: readonly CategoryRecord[],
): CategoryRecord {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    parentId: row.parentId ?? null,
    status: row.status,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    sort: Number(row.sort ?? 0),
    path: categoryPath(row, new Map(all.map((entry) => [entry.id, entry]))),
  };
}

/** 状态与类型只认字面量；这不是人员信息，也不查其它角色的授权。 */
const STATUSES = ['active', 'inactive'] as const;
// RS-ITM-025：服务类物品能建、能进订单行；BOM 与出入库行各自的服务层会拒。
const ITEM_TYPES = ['material', 'product', 'service'] as const;

function status(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (!(STATUSES as readonly string[]).includes(value)) {
    return fail('invalid-input', field);
  }
  return value;
}

function itemType(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!(ITEM_TYPES as readonly string[]).includes(value)) {
    return fail('invalid-input', 'itemType');
  }
  return value;
}

function text(
  value: string | undefined,
  field: string,
  max: number,
  required = false,
): string | undefined {
  if (value === undefined) {
    if (required) return fail('invalid-input', field);
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) {
    return fail('invalid-input', field);
  }
  return trimmed;
}

function unitCode(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return text(value, 'unitCode', 16, true);
}

function categoryCode(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return text(value, 'categoryCode', 32, true) ?? null;
}

/* 复刻波 0 加片的服务层校验。越界一律抛规则码，由端点映射成 422。 */
type NumberInput = number | string | null | undefined;

const numeric = (value: NumberInput): number | null =>
  value === undefined || value === null ? null : Number(value);

function nonNegative(
  value: NumberInput,
  code: ItemRuleCode,
  field: string,
): number | null {
  const parsed = numeric(value);
  if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0)) {
    return fail(code, field);
  }
  return parsed;
}

/** 上下限都为负或下限大于上限：ITEM_LIMIT_INVALID。 */
function stockLimits(
  min: NumberInput,
  max: NumberInput,
): { readonly stockMin: number | null; readonly stockMax: number | null } {
  const stockMin = nonNegative(min, 'limit-invalid', 'stockMin');
  const stockMax = nonNegative(max, 'limit-invalid', 'stockMax');
  if (stockMin !== null && stockMax !== null && stockMin > stockMax) {
    return fail('limit-invalid', 'stockMin>stockMax');
  }
  return { stockMin, stockMax };
}

function leadDays(value: NumberInput): number | null {
  const parsed = numeric(value);
  if (
    parsed !== null &&
    (!Number.isInteger(parsed) || parsed < 0 || parsed > 3650)
  ) {
    return fail('number-invalid', 'purchaseLeadDays');
  }
  return parsed;
}

function unitRatioValue(value: NumberInput): number | null {
  const parsed = numeric(value);
  if (parsed !== null && (!Number.isFinite(parsed) || parsed <= 0)) {
    return fail('aux-unit-invalid', 'unitRatio');
  }
  return parsed;
}

/** 辅助单位与换算率要么都给、要么都不给（null 表示清空）。 */
function assertAuxPair(
  auxUnitCode: string | null,
  unitRatio: number | null,
): void {
  if ((auxUnitCode !== null) !== (unitRatio !== null)) {
    fail('aux-unit-invalid', 'auxUnitCode/unitRatio');
  }
}

function extText(
  value: string | null | undefined,
  field: string,
  max: number,
): string | null {
  if (value === undefined || value === null) return null;
  return text(value, field, max) ?? null;
}

/** RS-ITM-011：描述是纯文本，空串清成 null，换行原样保留（待确认 1 取甲）。 */
function descriptionText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  return value.length === 0 ? null : value;
}

/** 图片最多六张、附件最多十个；id 必须是非空字符串，越界分别给不同规则码。 */
function fileIdList(
  value: readonly string[] | null | undefined,
  max: number,
  code: ItemRuleCode,
): string[] | null {
  if (value === undefined || value === null) return null;
  if (value.length > max) return fail(code, max === 6 ? 'imageFileIds' : 'fileIds');
  if (value.some((id) => typeof id !== 'string' || id.trim().length === 0)) {
    return fail('file-invalid', max === 6 ? 'imageFileIds' : 'fileIds');
  }
  return [...value];
}

function pageOf<T>(
  rows: readonly T[],
  query: DictionaryQuery,
): Page<T> {
  const start = (query.page - 1) * query.pageSize;
  return { items: rows.slice(start, start + query.pageSize), total: rows.length };
}

function matches(row: Record<string, unknown>, q: string | undefined): boolean {
  if (q === undefined) return true;
  // RS-ITM-003：旧系统的关键字搜索含商品条码；同一条记录只走一次 OR，不会重复出行。
  return ['code', 'name', 'spec', 'legacyCode', 'barcode'].some((field) => {
    const value = row[field];
    return typeof value === 'string' && value.toLowerCase().includes(q.toLowerCase());
  });
}

/** 摘要端点每段最多回 50 条，按时间倒序；设计没有分页，超过的部分不在这里翻。 */
const RELATION_LIMIT = 50;

function dayText(value: string | Date): string {
  return dateOnly(value);
}

function timeText(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function amountOf(qty: number, price: number | string | null | undefined): number | null {
  if (price === null || price === undefined) return null;
  return Math.round(qty * Number(price) * 10_000) / 10_000;
}

export class DatabaseItemsReader implements ItemsReader {
  public constructor(private readonly database: DatabaseManager) {}

  public async list(query: ItemQuery): Promise<Page<ItemRecord>> {
    const [rows, balances] = await Promise.all([
      this.database.repository<ItemRecord>('items').findMany(),
      this.database.repository<{ itemId: string; qty: number | string }>(
        'stockBalances',
      ).findMany(),
    ]);
    const qtyByItem = new Map<string, number>();
    for (const balance of balances) {
      qtyByItem.set(
        balance.itemId,
        (qtyByItem.get(balance.itemId) ?? 0) + Number(balance.qty ?? 0),
      );
    }
    // includeSubcategories=1 时先把根类目的子孙码展开；不传时仍精确匹配。
    let categoryCodes: readonly string[] | undefined;
    if (query.categoryCode !== undefined && query.includeSubcategories === true) {
      categoryCodes = await this.subtreeCodes(query.categoryCode);
    }
    const effectiveStatus = query.displayStatus ?? query.status;
    // R019-06：不传或 `false` 只看未隐藏，`true` 只看已隐藏，`all` 两者都回。
    const hiddenFilter = query.hidden ?? 'false';
    const selected = rows.filter(
      (row) =>
        (effectiveStatus === undefined || row.status === effectiveStatus) &&
        (hiddenFilter === 'all' || Boolean(row.hidden) === (hiddenFilter === 'true')) &&
        (query.itemType === undefined || row.itemType === query.itemType) &&
        (query.categoryCode === undefined ||
          (categoryCodes === undefined
            ? row.categoryCode === query.categoryCode
            : categoryCodes.includes(row.categoryCode ?? ''))) &&
        (query.brand === undefined || row.brand === query.brand) &&
        (query.stockStatus === undefined ||
          derivedStatus(row, qtyByItem.get(row.id) ?? 0) === query.stockStatus) &&
        matches(row as unknown as Record<string, unknown>, query.q),
    );
    selected.sort((left, right) =>
      left.code < right.code ? -1 : left.code > right.code ? 1 : 0,
    );
    const result = pageOf(selected.map((row) => withStock(row, qtyByItem)), query);
    return { ...result, items: result.items.map(viewItem) };
  }

  public async options(query: ItemOptionsQuery): Promise<Page<ItemOption>> {
    const [rows, units] = await Promise.all([
      this.database.repository<ItemRecord>('items').findMany(),
      this.database.repository<UnitRecord>('units').findMany(),
    ]);
    const unitNames = new Map(units.map((unit) => [unit.code, unit.name] as const));
    const term = query.q?.toLowerCase();
    const selected = rows.filter(
      (row) =>
        row.status === 'active' &&
        // R019-06：选择器不出现隐藏物料；要选它先取消隐藏。
        !row.hidden &&
        // R-120：选择器的搜索词覆盖编码、名称、规格与条码（大小写不敏感）。
        (term === undefined ||
          [row.code, row.name, row.spec, row.barcode].some(
            (value) => typeof value === 'string' && value.toLowerCase().includes(term),
          )),
    );
    selected.sort((left, right) =>
      left.code < right.code ? -1 : left.code > right.code ? 1 : 0,
    );
    const result = pageOf(selected, query);
    return {
      ...result,
      items: result.items.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        spec: row.spec,
        unit: unitNames.get(row.unitCode) ?? row.unitCode,
        // RS-SAL-005：明细五列与首图随选项回包带出，选中后不用逐行再读物品。
        englishName: row.englishName ?? null,
        barcode: row.barcode ?? null,
        brand: row.brand ?? null,
        manufacturerModel: row.manufacturerModel ?? null,
        categoryCode: row.categoryCode ?? null,
        itemImageFileId: row.imageFileIds?.[0] ?? null,
      })),
    };
  }

  public async detail(id: string): Promise<ItemRecord | undefined> {
    const [row, balances] = await Promise.all([
      this.database.repository<ItemRecord>('items').findOne({ filter: { id } }),
      this.database
        .repository<{ itemId: string; qty: number | string }>('stockBalances')
        .findMany({ filter: { itemId: id } }),
    ]);
    if (row === undefined) return undefined;
    const qty = balances.reduce((sum, balance) => sum + Number(balance.qty ?? 0), 0);
    return viewItem(withStock(row, new Map([[id, qty]])));
  }

  public async lookup(code: string): Promise<ItemRecord | undefined> {
    // 精确匹配，不做模糊搜索；同一个码同时是两个物品的编码/条码就是 422，不挑第一个。
    const rows = await this.database.repository<ItemRecord>('items').findMany();
    const hits = rows.filter((row) => row.code === code || row.barcode === code);
    if (hits.length > 1) fail('lookup-ambiguous', code);
    return hits[0];
  }

  public async relations(
    id: string,
    options: ItemRelationOptions,
  ): Promise<ItemRelations | undefined> {
    const item = await this.database.repository<ItemRecord>('items').findOne({
      filter: { id },
    });
    if (item === undefined) return undefined;
    const [purchases, sales, stockTransactions, boms] = await Promise.all([
      options.purchases
        ? this.orderRelations('purchaseOrders', 'purchaseOrderLines', id, options.purchasesPrice)
        : [],
      options.sales
        ? this.orderRelations('salesOrders', 'salesOrderLines', id, options.salesPrice)
        : [],
      options.stockTransactions ? this.stockRelations(id) : [],
      options.boms ? this.bomRelations(id) : [],
    ]);
    return { purchases, sales, stockTransactions, boms };
  }

  private async orderRelations(
    orderCollection: 'purchaseOrders' | 'salesOrders',
    lineCollection: 'purchaseOrderLines' | 'salesOrderLines',
    itemId: string,
    showAmount: boolean,
  ): Promise<readonly ItemRelationOrder[]> {
    const lines = await this.database
      .repository<{
        orderId: string;
        itemId: string;
        qty: number | string;
        price: number | string | null;
      }>(lineCollection)
      .findMany({ filter: { itemId } });
    if (lines.length === 0) return [];
    const orders = await this.database
      .repository<{ id: string; orderNo: string; orderDate: string | Date }>(orderCollection)
      .findMany();
    const byId = new Map(orders.map((order) => [order.id, order]));
    return lines
      .flatMap((line) => {
        const order = byId.get(line.orderId);
        if (order === undefined) return [];
        const qty = Number(line.qty ?? 0);
        return [{
          orderNo: order.orderNo,
          orderDate: dayText(order.orderDate),
          qty,
          // 与订单详情一致：价格与金额只在持有该订单的 viewPrice 时出现；
          // 这里按主会话口径仍保留 amount 键，但没有授权时回 null。
          amount: showAmount ? amountOf(qty, line.price) : null,
        }];
      })
      .sort((left, right) =>
        left.orderDate < right.orderDate ? 1 : left.orderDate > right.orderDate ? -1 : 0,
      )
      .slice(0, RELATION_LIMIT);
  }

  private async stockRelations(itemId: string): Promise<readonly ItemStockTransaction[]> {
    const rows = await this.database
      .repository<{
        itemId: string;
        docNo: string;
        qtyDelta: number | string;
        balanceAfter: number | string;
        at: string | Date;
      }>('stockTransactions')
      .findMany({ filter: { itemId } });
    return rows
      .sort((left, right) => (String(left.at) < String(right.at) ? 1 : -1))
      .slice(0, RELATION_LIMIT)
      .map((row) => ({
        docNo: row.docNo,
        at: timeText(row.at),
        qtyDelta: Number(row.qtyDelta),
        balanceAfter: Number(row.balanceAfter),
      }));
  }

  private async bomRelations(productId: string): Promise<readonly ItemBomSummary[]> {
    const rows = await this.database
      .repository<{
        productId: string;
        docNo: string;
        version: string;
        isDefault: boolean;
        dailyOutput: number | string | null;
      }>('boms')
      .findMany({ filter: { productId } });
    return rows
      .sort((left, right) => {
        if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
        return left.docNo < right.docNo ? 1 : left.docNo > right.docNo ? -1 : 0;
      })
      .slice(0, RELATION_LIMIT)
      .map((row) => ({
        docNo: row.docNo,
        version: row.version,
        isDefault: row.isDefault,
        dailyOutput:
          row.dailyOutput === null || row.dailyOutput === undefined
            ? null
            : Number(row.dailyOutput),
      }));
  }

  public async listUnits(query: DictionaryQuery): Promise<Page<UnitRecord>> {
    const rows = await this.database.repository<UnitRecord>('units').findMany();
    const selected = rows.filter(
      (row) =>
        (query.status === undefined || row.status === query.status) &&
        matches(row as unknown as Record<string, unknown>, query.q),
    );
    selected.sort((left, right) =>
      left.code < right.code ? -1 : left.code > right.code ? 1 : 0,
    );
    const result = pageOf(selected, query);
    return { ...result, items: result.items.map(viewUnit) };
  }

  public async unitDetail(code: string): Promise<UnitRecord | undefined> {
    const row = await this.database
      .repository<UnitRecord>('units')
      .findOne({ filter: { code } });
    return row === undefined ? undefined : viewUnit(row);
  }

  public async listCategories(
    query: DictionaryQuery,
  ): Promise<Page<CategoryRecord>> {
    const rows = await this.database
      .repository<CategoryRecord>('itemCategories')
      .findMany();
    const selected = rows.filter(
      (row) =>
        (query.status === undefined || row.status === query.status) &&
        (query.parentId === undefined ||
          (query.parentId === 'root'
            ? row.parentId === null || row.parentId === ''
            : row.parentId === query.parentId)) &&
        matches(row as unknown as Record<string, unknown>, query.q),
    );
    selected.sort((left, right) =>
      left.code < right.code ? -1 : left.code > right.code ? 1 : 0,
    );
    const result = pageOf(selected, query);
    return {
      ...result,
      items: result.items.map((row) => viewCategory(row, rows)),
    };
  }

  public async categoryDetail(id: string): Promise<CategoryRecord | undefined> {
    const rows = await this.database
      .repository<CategoryRecord>('itemCategories')
      .findMany();
    const row = rows.find((entry) => entry.id === id);
    return row === undefined ? undefined : viewCategory(row, rows);
  }

  /** 根类目加全部子孙的 code；母子关系沿 parentId 读，坏链与环都不无限跑。 */
  private async subtreeCodes(code: string): Promise<readonly string[]> {
    const rows = await this.database
      .repository<CategoryRecord>('itemCategories')
      .findMany();
    const root = rows.find((entry) => entry.code === code);
    if (root === undefined) return [code];
    const byParent = new Map<string, CategoryRecord[]>();
    for (const row of rows) {
      const parent = row.parentId ?? '';
      byParent.set(parent, [...(byParent.get(parent) ?? []), row]);
    }
    const codes: string[] = [];
    const queue = [root];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (seen.has(current.id)) continue;
      seen.add(current.id);
      codes.push(current.code);
      for (const child of byParent.get(current.id) ?? []) queue.push(child);
    }
    return codes;
  }
}


/** R-079 接入：路由传来的会话操作人，与业务写入同事务追加一行。 */
export interface OperationContext {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
}

const ITEM_WHITELIST: readonly string[] = [
  'code', 'name', 'spec', 'itemType', 'categoryCode', 'unitCode', 'status', 'hidden',
  'legacyCode', 'note', 'englishName', 'stockMin', 'stockMax', 'barcode',
  'brand', 'manufacturerModel', 'auxUnitCode', 'unitRatio', 'purchaseLeadDays',
  'description', 'imageFileIds', 'fileIds',
];
const ITEM_SENSITIVE: readonly string[] = ['basePurchasePrice', 'baseSalesPrice'];
const CATEGORY_WHITELIST: readonly string[] = ['id', 'code', 'name', 'parentId', 'sort', 'status'];
const UNIT_WHITELIST: readonly string[] = ['code', 'name', 'decimals', 'status'];

function changesOf(
  before: Record<string, unknown>,
  values: Record<string, unknown>,
): { field: string; before?: unknown; after?: unknown }[] {
  return Object.entries(values)
    .filter(([field]) => field !== 'updatedAt')
    .map(([field, after]) => ({
      field,
      ...(before[field] === undefined ? {} : { before: before[field] }),
      after,
    }));
}

async function logOperation(
  knex: Knex,
  op: OperationContext | undefined,
  input: Omit<OperationLogInput, 'requestId' | 'whitelist' | 'sensitiveFields'>,
  whitelist: readonly string[],
  sensitiveFields: readonly string[],
): Promise<void> {
  if (op === undefined) return;
  await recordOperation(knex, op.actor, {
    ...input,
    requestId: op.requestId,
    whitelist,
    sensitiveFields,
  });
}

export class DatabaseItemsMutations implements ItemsMutations {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly docFiles: DocFiles,
  ) {}

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.database.connection()).client<Knex>();
  }

  public async create(
    input: CreateItemInput,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<ItemRecord> {
    return await this.inTransaction(transaction, async (tx) => {
      await this.lockStructure(tx);
      const name = text(input.name, 'name', 128, true)!;
      const type = itemType(input.itemType)!;
      const basicUnit = unitCode(input.unitCode)!;
      await this.requireUnit(tx, basicUnit);
      const { stockMin, stockMax } = stockLimits(input.stockMin, input.stockMax);
      const basePurchasePrice = nonNegative(
        input.basePurchasePrice,
        'number-invalid',
        'basePurchasePrice',
      );
      const baseSalesPrice = nonNegative(
        input.baseSalesPrice,
        'number-invalid',
        'baseSalesPrice',
      );
      const purchaseLeadDays = leadDays(input.purchaseLeadDays);
      const ratio = unitRatioValue(input.unitRatio);
      const auxUnitCode = input.auxUnitCode ?? null;
      assertAuxPair(auxUnitCode, ratio);
      if (auxUnitCode !== null) {
        await this.requireAuxUnit(tx, auxUnitCode, basicUnit);
      }
      const category = categoryCode(input.categoryCode);
      if (category !== null && category !== undefined) {
        await this.requireCategory(tx, category);
      }
      const description = descriptionText(input.description);
      const imageFileIds = fileIdList(input.imageFileIds, 6, 'image-too-many');
      const fileIds = fileIdList(input.fileIds, 10, 'file-invalid');
      const code = await this.codes.nextCode(
        tx,
        type === 'product' ? CODE_PREFIXES.product : CODE_PREFIXES.item,
      );
      const now = new Date();
      const row = await tx
        .repository<ItemRecord>('items')
        .createOne({
          values: {
            id: randomId(),
            code,
            name,
            spec: nullableText(input.spec),
            itemType: type,
            categoryCode: category ?? null,
            unitCode: basicUnit,
            status: 'active',
            legacyCode: nullableText(input.legacyCode),
            note: nullableText(input.note),
            englishName: extText(input.englishName, 'englishName', 128),
            stockMin,
            stockMax,
            basePurchasePrice,
            baseSalesPrice,
            barcode: extText(input.barcode, 'barcode', 64),
            brand: extText(input.brand, 'brand', 64),
            manufacturerModel: extText(input.manufacturerModel, 'manufacturerModel', 128),
            auxUnitCode,
            unitRatio: ratio,
            purchaseLeadDays,
            description,
            imageFileIds,
            createdById: actorId,
            createdAt: now,
            updatedAt: now,
          },
        })
        .catch((error: unknown) => {
          if (isUniqueConstraintViolation(error)) return fail('code-taken');
          throw error;
        });
      const knex = await this.knex(tx);
      if (fileIds !== null) {
        await this.docFiles.bind(knex, 'item', row.record.id, fileIds, actorId);
      }
      if (imageFileIds !== null) {
        await this.docFiles.bind(knex, 'item_image', row.record.id, imageFileIds, actorId);
      }
      await logOperation(
        knex, op,
        { docType: 'items', docId: row.record.id, action: 'create', changeSummary: { changed: [
          { field: 'name', after: name },
          { field: 'itemType', after: type },
          { field: 'unitCode', after: basicUnit },
          { field: 'status', after: 'active' },
          { field: 'code', after: code },
          { field: 'basePurchasePrice', after: basePurchasePrice },
          { field: 'baseSalesPrice', after: baseSalesPrice },
          { field: 'description', after: description },
          { field: 'imageFileIds', after: imageFileIds },
          { field: 'fileIds', after: fileIds },
          ...(['spec', 'categoryCode', 'legacyCode', 'note', 'stockMin', 'stockMax'] as const)
            .filter((field) => input[field] !== undefined)
            .map((field) => ({ field, after: input[field] })),
        ] } },
        ITEM_WHITELIST, ITEM_SENSITIVE,
      );
      return viewItem(row.record);
    });
  }

  public async update(
    id: string,
    input: UpdateItemInput,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<ItemRecord> {
    return await this.inTransaction(transaction, async (tx) => {
      await this.lockStructure(tx);
      const current = await this.requireItem(tx, id);
      // R019-06：隐藏只是可见性开关，已停用行也允许单独改它；其它字段仍按不变量 5。
      const onlyVisibility =
        Object.keys(input).length > 0 &&
        Object.keys(input).every((key) => key === 'hidden');
      if (
        current.status === 'inactive' &&
        input.status !== 'active' &&
        !onlyVisibility
      ) {
        return fail('item-inactive');
      }
      const basicUnit = input.unitCode === undefined
        ? current.unitCode
        : unitCode(input.unitCode)!;
      if (input.unitCode !== undefined) await this.requireUnit(tx, basicUnit);
      if (input.categoryCode !== undefined && input.categoryCode !== null) {
        await this.requireCategory(tx, input.categoryCode);
      }
      const merged = (patch: NumberInput, value: number | null): number | null =>
        patch === undefined ? value : patch === null ? null : Number(patch);
      const limits = stockLimits(
        merged(input.stockMin, current.stockMin),
        merged(input.stockMax, current.stockMax),
      );
      const purchasePrice = nonNegative(
        merged(input.basePurchasePrice, current.basePurchasePrice),
        'number-invalid',
        'basePurchasePrice',
      );
      const salesPrice = nonNegative(
        merged(input.baseSalesPrice, current.baseSalesPrice),
        'number-invalid',
        'baseSalesPrice',
      );
      const lead = leadDays(merged(input.purchaseLeadDays, current.purchaseLeadDays));
      const ratio = unitRatioValue(merged(input.unitRatio, current.unitRatio));
      const auxUnitCode = input.auxUnitCode === undefined
        ? current.auxUnitCode ?? null
        : input.auxUnitCode;
      assertAuxPair(auxUnitCode, ratio);
      if (auxUnitCode !== null) {
        await this.requireAuxUnit(tx, auxUnitCode, basicUnit);
      }
      const nextStatus = status(input.status, 'status');
      const description = input.description === undefined
        ? undefined
        : descriptionText(input.description);
      const imageFileIds = input.imageFileIds === undefined
        ? undefined
        : fileIdList(input.imageFileIds, 6, 'image-too-many');
      const fileIds = input.fileIds === undefined
        ? undefined
        : fileIdList(input.fileIds, 10, 'file-invalid');
      const { record } = await tx
        .repository<ItemRecord>('items')
        .updateOne({
          filter: { id },
          values: {
            ...(input.name === undefined
              ? {}
              : { name: text(input.name, 'name', 128, true)! }),
            ...(input.spec === undefined ? {} : { spec: nullableText(input.spec) }),
            ...(input.itemType === undefined ? {} : { itemType: itemType(input.itemType)! }),
            ...(input.categoryCode === undefined
              ? {}
              : { categoryCode: categoryCode(input.categoryCode) ?? null }),
            ...(input.unitCode === undefined ? {} : { unitCode: basicUnit }),
            ...(nextStatus === undefined ? {} : { status: nextStatus }),
            ...(input.hidden === undefined ? {} : { hidden: input.hidden }),
            ...(input.legacyCode === undefined
              ? {}
              : { legacyCode: nullableText(input.legacyCode) }),
            ...(input.note === undefined ? {} : { note: nullableText(input.note) }),
            ...(input.englishName === undefined
              ? {}
              : { englishName: extText(input.englishName, 'englishName', 128) }),
            ...(input.stockMin === undefined ? {} : { stockMin: limits.stockMin }),
            ...(input.stockMax === undefined ? {} : { stockMax: limits.stockMax }),
            ...(input.basePurchasePrice === undefined
              ? {}
              : { basePurchasePrice: purchasePrice }),
            ...(input.baseSalesPrice === undefined
              ? {}
              : { baseSalesPrice: salesPrice }),
            ...(input.barcode === undefined
              ? {}
              : { barcode: extText(input.barcode, 'barcode', 64) }),
            ...(input.brand === undefined
              ? {}
              : { brand: extText(input.brand, 'brand', 64) }),
            ...(input.manufacturerModel === undefined
              ? {}
              : { manufacturerModel: extText(input.manufacturerModel, 'manufacturerModel', 128) }),
            ...(input.auxUnitCode === undefined ? {} : { auxUnitCode }),
            ...(input.unitRatio === undefined ? {} : { unitRatio: ratio }),
            ...(input.purchaseLeadDays === undefined
              ? {}
              : { purchaseLeadDays: lead }),
            ...(description === undefined ? {} : { description }),
            ...(imageFileIds === undefined ? {} : { imageFileIds }),
            updatedAt: new Date(),
          },
        });
      const knex = await this.knex(tx);
      // 编辑按差量同步：只绑新增、只释放移除，已在当前组里的不重新 bind。
      const syncFiles = async (
        ownerType: string,
        before: readonly string[],
        after: readonly string[],
      ): Promise<void> => {
        const beforeSet = new Set(before);
        const afterSet = new Set(after);
        const added = after.filter((fileId) => !beforeSet.has(fileId));
        const removed = before.filter((fileId) => !afterSet.has(fileId));
        if (added.length > 0) {
          await this.docFiles.bindAdded(knex, ownerType, id, added, actorId);
        }
        if (removed.length > 0) {
          await this.docFiles.release(knex, ownerType, id, removed);
        }
      };
      if (fileIds !== undefined) {
        const before = (await this.docFiles.filesOf(knex, 'item', id)).map(
          (file) => file.id,
        );
        await syncFiles('item', before, fileIds ?? []);
      }
      if (imageFileIds !== undefined) {
        await syncFiles('item_image', current.imageFileIds ?? [], imageFileIds ?? []);
      }
      await logOperation(
        knex, op,
        { docType: 'items', docId: id, action: 'update',
          changeSummary: { changed: Object.keys(input).map((field) => {
            const after = field === 'basePurchasePrice' ? purchasePrice
              : field === 'baseSalesPrice' ? salesPrice
              : field === 'status' ? nextStatus
              : field === 'stockMin' ? limits.stockMin
              : field === 'stockMax' ? limits.stockMax
              : (input as unknown as Record<string, unknown>)[field];
            const before = (current as unknown as Record<string, unknown>)[field];
            return { field, ...(before === undefined ? {} : { before }), after };
          }) } },
        ITEM_WHITELIST, ITEM_SENSITIVE,
      );
      return viewItem(record);
    });
  }

  /**
   * RS-ITM-006：行末「复制」。字段照抄、编码由发号器重发、状态回 active；
   * 图片与附件引用都不复制（2026-12-02 主会话裁决：doc_files 是单 owner，
   * 复制引用会让两份业务对象争同一个文件）。停用物品也能复制；不碰原行。
   */
  public async copy(
    id: string,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<ItemRecord> {
    return await this.inTransaction(transaction, async (tx) => {
      await this.lockStructure(tx);
      const source = await this.requireItem(tx, id);
      const code = await this.codes.nextCode(
        tx,
        source.itemType === 'product' ? CODE_PREFIXES.product : CODE_PREFIXES.item,
      );
      const now = new Date();
      const { record } = await tx
        .repository<ItemRecord>('items')
        .createOne({
          values: {
            id: randomId(),
            code,
            name: source.name,
            spec: source.spec ?? null,
            itemType: source.itemType,
            categoryCode: source.categoryCode ?? null,
            unitCode: source.unitCode,
            status: 'active',
            legacyCode: source.legacyCode ?? null,
            note: source.note ?? null,
            englishName: source.englishName ?? null,
            stockMin: source.stockMin ?? null,
            stockMax: source.stockMax ?? null,
            basePurchasePrice: source.basePurchasePrice ?? null,
            baseSalesPrice: source.baseSalesPrice ?? null,
            barcode: source.barcode ?? null,
            brand: source.brand ?? null,
            manufacturerModel: source.manufacturerModel ?? null,
            auxUnitCode: source.auxUnitCode ?? null,
            unitRatio: source.unitRatio ?? null,
            purchaseLeadDays: source.purchaseLeadDays ?? null,
            description: source.description ?? null,
            // 图片引用不复制：新物品从 null 开始，附件同样不复制（新物品没有 item 绑定）。
            imageFileIds: null,
            inspectionRequired: Boolean(source.inspectionRequired),
            createdById: actorId,
            createdAt: now,
            updatedAt: now,
          },
        })
        .catch((error: unknown) => {
          if (isUniqueConstraintViolation(error)) return fail('code-taken');
          throw error;
        });
      await logOperation(
        await this.knex(tx), op,
        { docType: 'items', docId: record.id, action: 'copy',
          changeSummary: { changed: [
            { field: 'sourceId', before: id, after: record.id },
            { field: 'code', after: code },
            { field: 'status', after: 'active' },
            { field: 'imageFileIds', after: null },
          ] } },
        ITEM_WHITELIST, ITEM_SENSITIVE,
      );
      return viewItem(record);
    });
  }

  public async createUnit(input: CreateUnitInput, op?: OperationContext): Promise<UnitRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      await this.lockStructure(tx);
      const code = text(input.code, 'code', 16, true)!;
      const name = text(input.name, 'name', 64, true)!;
      const decimals = input.decimals ?? 0;
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 10) {
        return fail('invalid-input', 'decimals');
      }
      const now = new Date();
      const row = await tx
        .repository<UnitRecord>('units')
        .createOne({
          values: { code, name, decimals, status: 'active', createdAt: now, updatedAt: now },
        })
        .catch((error: unknown) => {
          if (isUniqueConstraintViolation(error)) return fail('unit-code-taken');
          throw error;
        });
      await logOperation(
        await this.knex(tx), op,
        { docType: 'units', docId: code, action: 'create', changeSummary: { changed: [
          { field: 'code', after: code },
          { field: 'name', after: name },
          { field: 'decimals', after: decimals },
          { field: 'status', after: 'active' },
        ] } },
        UNIT_WHITELIST, [],
      );
      return viewUnit(row.record);
    });
  }

  public async updateUnit(
    code: string,
    input: UpdateUnitInput,
    op?: OperationContext,
  ): Promise<UnitRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      await this.lockStructure(tx);
      const current = await this.requireUnit(tx, code);
      const nextStatus = status(input.status, 'status');
      if (
        nextStatus === 'inactive' &&
        (await this.itemCountByUnit(tx, code)) > 0
      ) {
        return fail('unit-in-use');
      }
      const decimals = input.decimals;
      if (
        decimals !== undefined &&
        (!Number.isInteger(decimals) || decimals < 0 || decimals > 10)
      ) {
        return fail('invalid-input', 'decimals');
      }
      if (
        input.name === undefined &&
        decimals === undefined &&
        nextStatus === undefined
      ) {
        return fail('empty-patch');
      }
      const { record } = await tx
        .repository<UnitRecord>('units')
        .updateOne({
          filter: { code },
          values: {
            ...(input.name === undefined ? {} : { name: text(input.name, 'name', 64, true)! }),
            ...(decimals === undefined ? {} : { decimals }),
            ...(nextStatus === undefined ? {} : { status: nextStatus }),
            updatedAt: new Date(),
          },
        });
      // 并发里另一条物料可能刚引用了它：提交前再查一次，引用数不为零就不让停用。
      if (nextStatus === 'inactive' && (await this.itemCountByUnit(tx, code)) > 0) {
        return fail('unit-in-use');
      }
      await logOperation(
        await this.knex(tx), op,
        { docType: 'units', docId: code, action: 'update',
          changeSummary: { changed: changesOf(
            { name: current.name, decimals: current.decimals, status: current.status },
            { name: input.name, decimals: input.decimals, status: nextStatus },
          ) } },
        UNIT_WHITELIST, [],
      );
      return viewUnit({ ...record, status: nextStatus ?? current.status });
    });
  }

  public async createCategory(
    input: CreateCategoryInput,
    op?: OperationContext,
  ): Promise<CategoryRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      await this.lockStructure(tx);
      const id = text(input.id, 'id', 64, true)!;
      const code = text(input.code, 'code', 32, true)!;
      const name = text(input.name, 'name', 64, true)!;
      const parentId = nullableText(input.parentId);
      if (parentId !== null && parentId === id) {
        return fail('invalid-parent');
      }
      if (parentId !== null) await this.checkCategoryDepth(tx, parentId, id);
      const sort = input.sort ?? 0;
      const now = new Date();
      const row = await tx
        .repository<CategoryRecord>('itemCategories')
        .createOne({
          values: { id, code, name, parentId, sort, status: 'active', createdAt: now, updatedAt: now },
        })
        .catch((error: unknown) => {
          if (isUniqueConstraintViolation(error)) return fail('category-code-taken');
          throw error;
        });
      const all = await tx
        .repository<CategoryRecord>('itemCategories')
        .findMany();
      await logOperation(
        await this.knex(tx), op,
        { docType: 'itemCategories', docId: id, action: 'create', changeSummary: { changed: [
          { field: 'id', after: id },
          { field: 'code', after: code },
          { field: 'name', after: name },
          { field: 'parentId', after: parentId },
          { field: 'sort', after: sort },
          { field: 'status', after: 'active' },
        ] } },
        CATEGORY_WHITELIST, [],
      );
      return viewCategory(row.record, all);
    });
  }

  public async updateCategory(
    id: string,
    input: UpdateCategoryInput,
    op?: OperationContext,
  ): Promise<CategoryRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      await this.lockStructure(tx);
      await this.requireCategoryById(tx, id);
      const parentId =
        input.parentId === undefined ? undefined : nullableText(input.parentId);
      if (parentId === id) {
        return fail('invalid-parent');
      }
      if (parentId !== undefined && parentId !== null) {
        await this.checkCategoryDepth(tx, parentId, id);
      }
      const nextStatus = status(input.status, 'status');
      const sort = input.sort ?? 0;
      if (
        input.name === undefined &&
        parentId === undefined &&
        nextStatus === undefined &&
        input.sort === undefined
      ) {
        return fail('empty-patch');
      }
      const { record } = await tx
        .repository<CategoryRecord>('itemCategories')
        .updateOne({
          filter: { id },
          values: {
            ...(input.name === undefined ? {} : { name: text(input.name, 'name', 64, true)! }),
            ...(parentId === undefined ? {} : { parentId }),
            ...(nextStatus === undefined ? {} : { status: nextStatus }),
            ...(input.sort === undefined ? {} : { sort }),
            updatedAt: new Date(),
          },
        });
      const all = await tx
        .repository<CategoryRecord>('itemCategories')
        .findMany();
      await logOperation(
        await this.knex(tx), op,
        { docType: 'itemCategories', docId: id, action: 'update',
          changeSummary: { changed: changesOf(
            {},
            Object.assign({}, { name: input.name, parentId, status: nextStatus, sort: input.sort }),
          ) } },
        CATEGORY_WHITELIST, [],
      );
      return viewCategory(record, all);
    });
  }

  private async inTransaction<T>(
    transaction: DatabaseConnection | undefined,
    work: (tx: DatabaseConnection) => Promise<T>,
  ): Promise<T> {
    if (transaction !== undefined) return await work(transaction);
    return await this.database.transaction(work);
  }

  /** 结构变更串行化；锁随事务结束释放。读端点不取锁。 */
  private async lockStructure(tx: DatabaseConnection): Promise<void> {
    if (tx.dialect !== 'postgres') return;
    const knex = await tx.client<Knex>();
    await knex.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [
      STRUCTURE_LOCK_KEY,
    ]);
  }

  private async requireItem(
    tx: DatabaseConnection,
    id: string,
  ): Promise<ItemRecord> {
    const row = await tx.repository<ItemRecord>('items').findOne({ filter: { id } });
    if (row === undefined) return fail('item-not-found');
    return row;
  }

  private async requireUnit(
    tx: DatabaseConnection,
    code: string,
  ): Promise<UnitRecord> {
    const row = await tx.repository<UnitRecord>('units').findOne({ filter: { code } });
    if (row === undefined) return fail('unit-not-found');
    if (row.status !== 'active') return fail('unit-inactive');
    return row;
  }

  private async requireCategoryById(
    tx: DatabaseConnection,
    id: string,
  ): Promise<CategoryRecord> {
    const row = await tx
      .repository<CategoryRecord>('itemCategories')
      .findOne({ filter: { id } });
    if (row === undefined) return fail('category-not-found');
    return row;
  }

  private async requireCategory(
    tx: DatabaseConnection,
    code: string,
  ): Promise<CategoryRecord> {
    const row = await tx
      .repository<CategoryRecord>('itemCategories')
      .findOne({ filter: { code } });
    if (row === undefined) return fail('category-not-found');
    if (row.status !== 'active') return fail('category-inactive');
    return row;
  }

  /** 辅助单位必须在用、不等于基本单位；失败都归 ITEM_AUX_UNIT_INVALID。 */
  private async requireAuxUnit(
    tx: DatabaseConnection,
    code: string,
    basicUnit: string,
  ): Promise<void> {
    if (code === basicUnit) return fail('aux-unit-invalid', 'auxUnitCode=basicUnit');
    const row = await tx.repository<UnitRecord>('units').findOne({ filter: { code } });
    if (row === undefined || row.status !== 'active') {
      return fail('aux-unit-invalid', 'auxUnitCode');
    }
  }

  /**
   * 沿父链查而不是只看直接父：碰到自己或已有环交 CATEGORY_INVALID_PARENT，
   * 父链已经到第三级再往下挂就是第四层，交 CATEGORY_TOO_DEEP。
   */
  private async checkCategoryDepth(
    tx: DatabaseConnection,
    parentId: string,
    selfId: string,
  ): Promise<void> {
    let cursor: string | null = parentId;
    const seen = new Set<string>();
    let depth = 1;
    while (cursor !== null && cursor !== '') {
      if (cursor === selfId || seen.has(cursor)) return fail('invalid-parent');
      seen.add(cursor);
      const parent = await this.requireCategoryById(tx, cursor);
      if (depth >= 3) return fail('category-too-deep');
      cursor = parent.parentId ?? null;
      depth += 1;
    }
  }

  private async itemCountByUnit(
    tx: DatabaseConnection,
    unitCode: string,
  ): Promise<number> {
    return await tx
      .repository<ItemRecord>('items')
      .count({ filter: { unitCode } });
  }
}

/** UUID v4，避免引入新依赖；业务编码由发号服务给。 */
function randomId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 12).join('')}`;
}

export const itemsReaderToken: ServiceToken<ItemsReader> =
  createServiceToken<ItemsReader>('app/items-reader');
export const itemsMutationsToken: ServiceToken<ItemsMutations> =
  createServiceToken<ItemsMutations>('app/items-mutations');

export default class ItemsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.items';

  public override register(): void {
    this.app.container.singleton(itemsReaderToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseItemsReader(database);
    });
    this.app.container.singleton(itemsMutationsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      const docFiles = this.app.container.resolve(docFilesToken);
      return new DatabaseItemsMutations(database, codes, docFiles);
    });
  }
}
