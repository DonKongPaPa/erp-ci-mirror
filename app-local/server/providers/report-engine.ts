import { createHash, randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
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
import type { Knex } from 'knex';

import {
  recordOperation,
  type ChangeSummary,
  type OperationActor,
} from '../helpers/record-operation.js';

import {
  REPORT_DEFINITION_BY_KEY,
  REPORT_DEFINITIONS,
  type ReportColumn,
  type ReportColumnRef,
  type ReportDefinition,
  type ReportFilterSpec,
} from './report-definitions.js';
import { financeReaderToken, type FinanceReader } from './finance.js';
import { inspectionReaderToken, type InspectionReader } from './iqc.js';
import { orderLedgerToken, type OrderLedgerReader } from './order-ledger.js';
import { orderReaderToken, type OrderReader } from './orders.js';
import { quotationReaderToken, type QuotationReader } from './quotations.js';
import { reconciliationReaderToken, type DatabaseReconciliationReader } from './reconciliation.js';
import { returnsReaderToken, type ReturnsReader } from './returns.js';
import {
  salesGoalServiceToken,
  type SalesGoalService,
} from './sales-goals.js';
import { stockReaderToken, type StockReader } from './inventory.js';
import {
  stockReportsToken,
  type SlowMovingRow,
  type StockReports,
} from './stock-reports.js';
import { AGING_TIERS } from '../helpers/aging.js';
import { dateOnly, todayOnly } from '../helpers/date-only.js';

/** 白名单被破坏、越权或分页越界时抛；路由把 code 翻成规则码与 HTTP 状态。 */
export type ReportRuleCode =
  | 'report-not-found'
  | 'report-forbidden'
  | 'field-invalid'
  | 'page-invalid'
  | 'export-failed';

export class ReportRuleError extends Error {
  public constructor(
    readonly code: ReportRuleCode,
    detail?: string,
  ) {
    super(detail ?? `Report rule violated: ${code}`);
    this.name = 'ReportRuleError';
  }
}

/** `resource.action` → 是否放行；路由注入，判定复用授权上下文。 */
export type ActionChecker = (specification: string) => Promise<boolean>;

/** 日期区间：`from` / `to` 都是 `YYYY-MM-DD`，含端点。 */
export interface DateRange {
  readonly from: string;
  readonly to: string;
}
export type FilterValue =
  | string | number | boolean | null
  | readonly string[]
  | DateRange;
export interface RunReportInput {
  readonly filters: Readonly<Record<string, FilterValue>>;
  readonly dimensions?: readonly string[];
  readonly measures?: readonly string[];
  readonly page: number;
  readonly pageSize: number;
}
export interface ReportResult {
  readonly columns: readonly ReportColumn[];
  readonly items: readonly Record<string, string | number | null>[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}
export interface ReportBrief {
  readonly key: string;
  readonly titleKey: string;
  readonly category: string;
}
export interface ExportTraceInput {
  readonly userId: string;
  readonly reportKey: string;
  readonly at: string;
  readonly filtersHash: string;
  readonly rowCount: number;
}
export interface ExportTrace extends ExportTraceInput {
  readonly user: { readonly userId: string; readonly name: string };
}

export function parseSpec(specification: string): { resource: string; action: string } {
  const dot = specification.indexOf('.');
  return dot < 0
    ? { resource: specification, action: specification }
    : { resource: specification.slice(0, dot), action: specification.slice(dot + 1) };
}

export function sha256Of(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

type SourceRow = Record<string, string | number | boolean | null>;
interface SourceInput {
  readonly definition: LoadedDefinition;
  readonly filters: Readonly<Record<string, FilterValue>>;
  readonly allows: ActionChecker;
  /**
   * 发起人的账号标识。只有需要按本人范围取数的报表用（员工目标）；
   * 其它源不用它，直接调引擎的测试也不传。
   */
  readonly actorId?: string;
}
type ReportSource = (input: SourceInput) => Promise<readonly SourceRow[]>;

export interface LoadedDefinition extends ReportDefinition {
  readonly status: 'active' | 'inactive';
}

interface DefinitionRow {
  id: string; key: string; title_key: string; category: string;
  dimensions: string; measures: string; columns: string;
  base_actions: string; source: string; status: string;
}
interface FavoriteRow { id: string; user_id: string; report_key: string; created_at: string | Date }
interface TraceRow {
  id: string; user_id: string; report_key: string; at: string | Date;
  format: string; filters_hash: string; row_count: string | number; user_name: string | null;
}
interface TraceViewRow {
  id: string; userId: string; reportKey: string; at: string | Date;
  format: string; filtersHash: string; rowCount: string | number; userName: string | null;
}

const num = (value: unknown): number => Number(value ?? 0);
const text = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
};
const round2 = (value: number): number => Math.round(value * 100) / 100;
const dateOf = (value: string | Date | null | undefined): string =>
  value === null || value === undefined ? '' : dateOnly(value);
const dayDiff = (later: string, earlier: string): number =>
  Math.round((Date.parse(later) - Date.parse(earlier)) / 86_400_000);
/** 订单行交付日期取最晚的一行：订单全部入齐的截止日。 */
const latestDay = (values: readonly (string | null)[]): string | null => {
  let latest: string | null = null;
  for (const value of values) {
    if (value !== null && value !== '' && (latest === null || value > latest)) latest = value;
  }
  return latest;
};
/**
 * RS-FIN-019：超期天数。已入齐按实际入库日期减交付日期（早交按 0）；
 * 未入齐且交付日期已过按今天减交付日期；未到期或没有交付日期为 0。
 */
const overdueDaysOf = (
  deliveryDate: string | null, receivedOn: string | null,
  totalQty: number, doneQty: number, today: string,
): number => {
  if (deliveryDate === null) return 0;
  if (totalQty > 0 && doneQty >= totalQty) {
    return receivedOn === null ? 0 : Math.max(0, dayDiff(receivedOn, deliveryDate));
  }
  return today > deliveryDate ? Math.max(0, dayDiff(today, deliveryDate)) : 0;
};

type RateStrategy =
  | { readonly kind: 'weighted'; readonly numerator: string; readonly denominator: readonly string[] }
  | {
      /** 分子/分母累加后相除，再乘 100 变成百分数（如目标完成率）。 */
      readonly kind: 'weightedPercent';
      readonly numerator: string;
      readonly denominator: readonly string[];
    }
  | { readonly kind: 'first' }
  | { readonly kind: 'attribute' };

/**
 * 比率类度量分组时一律不能相加，口径集中在这里定义，不散落到各处。
 * - weighted：分子/分母的原始计数分别累加后再相除；多行分组的源行没给计数就给 null（不冒充整组的率），单行保留原值。
 * - weightedPercent：与 weighted 同口径，结果乘 100；员工目标完成率是 25 而不是 0.25。
 * - first：顺序相关的占比属性（如累计占比），取组内第一行。
 * - attribute：不带权重的行属性（如税率），取第一行；组内出现不同值标 null（混合）。
 * 逐项的判断理由见 report-rate-aggregation.test.ts 与本片合并请求正文。
 */
const RATE_MEASURES: Readonly<Record<string, RateStrategy>> = {
  qualifiedRate: {
    kind: 'weighted', numerator: 'qualifiedQty', denominator: ['qualifiedQty', 'unqualifiedQty'],
  },
  defectRate: { kind: 'weighted', numerator: 'defectQty', denominator: ['inspectionQty'] },
  completionRate: {
    kind: 'weightedPercent', numerator: 'actualAmount', denominator: ['targetAmount'],
  },
  cumulativeRate: { kind: 'first' },
  taxRate: { kind: 'attribute' },
};

function definitionOf(row: DefinitionRow): LoadedDefinition {
  // 定义随种子入库，已执行的种子不改；类型、ref 与金额标记是代码常量这一份的追加元数据，
  // 读定义时按 key 合进来。老库的行没有这些字段，合入后行为与代码常量一致。
  const authored = REPORT_DEFINITION_BY_KEY.get(row.key);
  const stored = JSON.parse(row.columns) as ReportColumn[];
  const columns = stored.map((column) => {
    const source = authored?.columns.find((candidate) => candidate.key === column.key);
    return {
      ...column,
      ...(source?.filter === undefined ? {} : { filter: source.filter }),
      ...(source?.ref === undefined ? {} : { ref: source.ref }),
      ...(source?.money === undefined ? {} : { money: source.money }),
    };
  });
  return {
    id: row.id,
    key: row.key,
    titleKey: row.title_key,
    category: row.category as LoadedDefinition['category'],
    dimensions: JSON.parse(row.dimensions) as string[],
    measures: JSON.parse(row.measures) as string[],
    columns,
    baseActions: JSON.parse(row.base_actions) as string[],
    source: row.source,
    status: row.status as 'active' | 'inactive',
  };
}

async function allPages<T>(
  fetch: (page: number) => Promise<{ items: readonly T[]; total: number }>,
): Promise<readonly T[]> {
  const first = await fetch(1);
  const rows: T[] = [...first.items];
  const pages = Math.min(100, Math.ceil(first.total / 1000));
  for (let page = 2; page <= pages; page += 1) {
    rows.push(...(await fetch(page)).items);
  }
  return rows;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const isDateRange = (value: unknown): value is DateRange =>
  typeof value === 'object' && value !== null && !Array.isArray(value) &&
  typeof (value as DateRange).from === 'string' && DAY.test((value as DateRange).from) &&
  typeof (value as DateRange).to === 'string' && DAY.test((value as DateRange).to);

/** 定义里没写 filter 的维度按 text 精确匹配；空串/空数组是「全部」，不过滤。 */
export function matchFilter(
  spec: ReportFilterSpec | undefined,
  expected: FilterValue | undefined,
  actual: string | number | boolean | null,
): boolean {
  if (expected === undefined || expected === '' ||
      (Array.isArray(expected) && expected.length === 0)) return true;
  if (expected === null) return actual === '' || actual === null;
  if (isDateRange(expected)) {
    const day = String(actual).slice(0, 10);
    return day >= expected.from && day <= expected.to;
  }
  if (spec?.type === 'date') {
    return String(actual).slice(0, 10) === String(expected);
  }
  // RS-RPT-019 的「至少 N 天」阈值：空值（还没成交过）不算流失，不参与比较。
  if (spec?.type === 'minimum') {
    if (actual === '' || actual === null) return false;
    const threshold = Number(expected);
    if (!Number.isFinite(threshold)) return false;
    const value = Number(actual);
    return Number.isFinite(value) && value >= threshold;
  }
  if (Array.isArray(expected)) {
    return expected.some((one) => String(one) === String(actual));
  }
  return String(actual) === String(expected);
}

function matches(
  definition: LoadedDefinition,
  filters: Readonly<Record<string, FilterValue>>,
  row: SourceRow,
): boolean {
  return Object.entries(filters).every(([key, expected]) => {
    const spec = definition.columns.find((column) => column.key === key)?.filter;
    return matchFilter(spec, expected, row[key] ?? '');
  });
}

/** 过滤器→底层读查询的映射只取白名单内的键，字段名是代码常量，不来自请求。 */
const dayValue = (value: FilterValue | undefined): string | undefined =>
  typeof value === 'string' && DAY.test(value) ? value : undefined;

/** 日期下推：单日是 from=to，区间用 from/to；数组与其它类型留在内存里匹配。 */
const dayRange = (value: FilterValue | undefined): { from: string; to: string } | undefined => {
  if (isDateRange(value)) return { from: value.from, to: value.to };
  const day = dayValue(value);
  return day === undefined ? undefined : { from: day, to: day };
};

const single = (value: FilterValue | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

/**
 * 第一批报表取数时 `itemCategory` 列取的是 `line.itemId`（物品标识）。
 * 筛选项与列名称都按类目工作，所以取数时把物品标识解析成它所属类目标识：
 * items.categoryCode → item_categories.code → item_categories.id。
 * 物品没有类目或类目已不存在时返回空串，按类目筛不到它、列显示「—」，不回退成物品标识。
 */
async function categoryIdsByItem(knex: Knex): Promise<ReadonlyMap<string, string>> {
  const [items, categories] = await Promise.all([
    knex('items').select('id', 'category_code as categoryCode') as Promise<{
      id: string; categoryCode: string | null;
    }[]>,
    knex('item_categories').select('id', 'code') as Promise<{ id: string; code: string }[]>,
  ]);
  const categoryIdByCode = new Map(categories.map((category) => [category.code, category.id]));
  return new Map(items.map((item) => [
    item.id,
    item.categoryCode === null ? '' : (categoryIdByCode.get(item.categoryCode) ?? ''),
  ]));
}

function purchaseOrderQuery(filters: Readonly<Record<string, FilterValue>>) {
  const range = dayRange(filters.date);
  return {
    page: 1, pageSize: 1000,
    ...(single(filters.supplier) === undefined ? {} : { partnerId: single(filters.supplier) }),
    ...(single(filters.project) === undefined ? {} : { projectCode: single(filters.project) }),
    ...(single(filters.salesperson) === undefined ? {} : { handlerUserId: single(filters.salesperson) }),
    // 报表的「时间」是业务日期 orderDate，不是录入时间；下推与内存匹配用同一口径。
    ...(range === undefined ? {} : { ...range, dateField: 'orderDate' as const }),
  };
}

function stockDocQuery(filters: Readonly<Record<string, FilterValue>>) {
  const range = dayRange(filters.date);
  return {
    page: 1, pageSize: 1000,
    ...(single(filters.partner) === undefined ? {} : { partnerId: single(filters.partner) }),
    ...(single(filters.project) === undefined ? {} : { projectCode: single(filters.project) }),
    ...(range === undefined ? {} : { ...range, dateField: 'docDate' as const }),
  };
}

function financeQuery(filters: Readonly<Record<string, FilterValue>>) {
  const range = dayRange(filters.date);
  return {
    page: 1, pageSize: 1000,
    ...(single(filters.project) === undefined ? {} : { projectCode: single(filters.project) }),
    ...(range === undefined ? {} : range),
  };
}

  /** 档案类筛选沿用调用方自己的读权限；先判权限再取数，403 的响应不带内容。 */
  const FILTER_READ_ACTION: Readonly<Record<string, string>> = {
    item: 'items.view',
    itemCategory: 'items.view',
    warehouse: 'inventory.warehouseView',
    user: 'bizOptions.view',
    project: 'bizDict.view',
  };

  /** 往来单位按 R-014 分成 suppliers / customers 两个资源，不是 partners.view。 */
  const partnerActions = (kind: 'customer' | 'supplier' | undefined): readonly string[] =>
    kind === 'customer' ? ['customers.view']
      : kind === 'supplier' ? ['suppliers.view']
        : ['customers.view', 'suppliers.view'];

  export async function assertFilterRead(
    definition: LoadedDefinition,
    filters: Readonly<Record<string, FilterValue>>,
    allows: ActionChecker,
  ): Promise<void> {
    const groups: string[][] = [];
    for (const key of Object.keys(filters)) {
      const spec = definition.columns.find((column) => column.key === key)?.filter;
      if (spec === undefined) continue;
      if (spec.type === 'partner') groups.push([...partnerActions(spec.kind)]);
      else {
        const action = FILTER_READ_ACTION[spec.type];
        if (action !== undefined) groups.push([action]);
      }
    }
    const decisions = await Promise.all(groups.map(async (group) => {
      const results = await Promise.all(group.map(async (action) => await allows(action)));
      return results.some(Boolean);
    }));
    if (decisions.some((allowed) => !allowed)) throw new ReportRuleError('report-forbidden');
  }

  /**
   * R-096：名称在 businessEntities、id 在两张档案表上。报表的 partner 引用没有类型，
   * 两张表都查，客户档案在前（双档案单位名称相同）；解析不到仍显示「—」。
   */
  async function partnerNames(
    knex: Knex,
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const rows = await knex('customers as p')
      .join('business_entities as e', 'e.id', 'p.entity_id')
      .select('p.id as id', 'e.name as name')
      .whereIn('p.id', ids) as { id: string; name: string | null }[];
    for (const row of rows) names.set(String(row.id), String(row.name ?? ''));
    const missing = ids.filter((id) => !names.has(id));
    if (missing.length > 0) {
      const suppliers = await knex('suppliers as p')
        .join('business_entities as e', 'e.id', 'p.entity_id')
        .select('p.id as id', 'e.name as name')
        .whereIn('p.id', missing) as { id: string; name: string | null }[];
      for (const row of suppliers) names.set(String(row.id), String(row.name ?? ''));
    }
    return names;
  }

  const REF_LOOKUP: Readonly<Record<string, { table: string; key: string; name: string }>> = {
    item: { table: 'items', key: 'id', name: 'name' },
    itemCategory: { table: 'item_categories', key: 'id', name: 'name' },
    warehouse: { table: 'warehouses', key: 'id', name: 'name' },
    user: { table: 'user', key: 'id', name: 'name' },
  };

  /**
   * 出结果前把 ref 列的标识换成名称；解析不到显示「—」，绝不回退成标识。
   * 原始标识另给 `${key}Raw`，供下钻这类需要标识的场合取用（不出现在列定义里，页面不画它）。
   * 定义没写 ref 的列一个字节都不动。
   */
  export async function resolveRefCells(
    knex: Knex,
    columns: readonly ReportColumn[],
    rows: readonly Record<string, string | number | null>[],
  ): Promise<readonly Record<string, string | number | null>[]> {
    const refs = columns.filter((column) => column.ref !== undefined);
    if (refs.length === 0 || rows.length === 0) return rows.map((row) => ({ ...row }));
    const result = rows.map((row) => ({ ...row }));
    for (const column of refs) {
      const ref = column.ref as ReportColumnRef;
      const ids = [...new Set(result.map((row) => String(row[column.key] ?? '')).filter(Boolean))];
      let names = new Map<string, string>();
      if (ids.length > 0 && (ref.type === 'dict' || ref.type === 'project')) {
        const dictType = ref.dictType ?? (ref.type === 'project' ? 'project' : '');
        const found = await knex('biz_dict_entries')
          .select('code', 'name').where({ dict_type: dictType }).whereIn('code', ids) as
          | { code: string; name: string }[];
        names = new Map(found.map((row) => [String(row.code), String(row.name)]));
      } else if (ids.length > 0 && ref.type === 'partner') {
        names = await partnerNames(knex, ids);
      } else if (ids.length > 0) {
        const lookup = REF_LOOKUP[ref.type];
        if (lookup !== undefined) {
          const found = await knex(lookup.table)
            .select(lookup.key, lookup.name).whereIn(lookup.key, ids) as
            | Record<string, string | null>[];
          names = new Map(found.map((row) =>
            [String(row[lookup.key]), String(row[lookup.name] ?? '')]));
        }
      }
      for (const row of result) {
        const id = String(row[column.key] ?? '');
        row[`${column.key}Raw`] = id;
        row[column.key] = id === '' ? '—' : (names.get(id) ?? '—');
      }
    }
    return result;
  }


export interface ReportEngineServices {
  readonly database: DatabaseManager;
  readonly orderReader: OrderReader;
  readonly stockReader: StockReader;
  readonly stockReports: StockReports;
  readonly financeReader: FinanceReader;
  readonly reconciliationReader: DatabaseReconciliationReader;
  readonly orderLedger: OrderLedgerReader;
  readonly returnsReader: ReturnsReader;
  readonly inspectionReader: InspectionReader;
  readonly quotationReader: QuotationReader;
  /** RS-SAL-039：目标完成情况表复用员工目标的 progress 服务，不另写一套汇总口径。 */
  readonly salesGoals: SalesGoalService;
}

export interface ReportLogCall {
  readonly actor: OperationActor;
  readonly requestId: string;
}
const REPORT_WHITELIST = ['reportKey', 'favorite', 'rowCount'] as const;

export class DatabaseReportEngine {
  private readonly sources: Readonly<Record<string, ReportSource>>;

  public constructor(private readonly services: ReportEngineServices) {
    const { orderReader, stockReader, stockReports, financeReader, reconciliationReader, orderLedger, inspectionReader, quotationReader } = services;
    const loadCategoryIds = async (): Promise<ReadonlyMap<string, string>> =>
      await categoryIdsByItem(await this.services.database.connection().client<Knex>());
    /** 物品主档的显示字段：编码、规格、单位名称、品牌、制造商型号；按 id 批量查一次。 */
    const loadItemInfo = async (): Promise<ReadonlyMap<string, {
      code: string; spec: string; unit: string; brand: string; manufacturerModel: string;
    }>> => {
      const knex = await this.services.database.connection().client<Knex>();
      const rows: { id: string; code: string | null; spec: string | null; unit: string | null;
        brand: string | null; manufacturerModel: string | null }[] = await knex('items as i')
        .leftJoin('units as u', 'u.code', 'i.unit_code')
        .select(
          'i.id as id', 'i.code as code', 'i.spec as spec', 'u.name as unit',
          'i.brand as brand', 'i.manufacturer_model as manufacturerModel',
        );
      return new Map(rows.map((row) => [String(row.id), {
        code: row.code ?? '', spec: row.spec ?? '', unit: row.unit ?? '',
        brand: row.brand ?? '', manufacturerModel: row.manufacturerModel ?? '',
      }]));
    };
    /**
     * 退货数量：过账退货生成的库存单据带 return_doc_id，并继承了来源订单。
     * 采5 / 销9 与采2 的退货金额都按这份「订单 + 物品」的已过账退货数量算，
     * 不另读一遍退货单（退货单列表不带头行明细）。已过账退货不可作废，不另判状态。
     */
    const loadReturnedQty = async (
      kind: 'purchase' | 'sales',
    ): Promise<ReadonlyMap<string, number>> => {
      const knex = await this.services.database.connection().client<Knex>();
      const rows: { orderId: string | null; itemId: string; qty: string | number }[] =
        await knex('stock_docs as d')
          .join('stock_doc_lines as l', 'l.doc_id', 'd.id')
          .whereNotNull('d.return_doc_id')
          .where('d.status', 'posted')
          .where('d.source_type', kind === 'purchase' ? 'purchase_order' : 'sales_order')
          .select('d.source_id as orderId', 'l.item_id as itemId', 'l.qty as qty');
      const totals = new Map<string, number>();
      for (const row of rows) {
        if (row.orderId === null) continue;
        const key = `${row.orderId}|${row.itemId}`;
        totals.set(key, (totals.get(key) ?? 0) + num(row.qty));
      }
      return totals;
    };

    /**
     * 采5 合格率的判定数：按采购订单 + 物品一次批量聚合 IQC 检验明细，避免逐行查库。
     * 只取 IQC 检验单，作废单不计；未完成的检验单按当前明细取数，与采8 的口径一致。
     */
    const loadInspectionTotals = async (): Promise<ReadonlyMap<string, {
      qualified: number; unqualified: number;
    }>> => {
      const knex = await this.services.database.connection().client<Knex>();
      const rows: {
        purchaseOrderId: string; itemId: string;
        qualified: string | number; unqualified: string | number;
      }[] = await knex('inspection_lines as il')
        .join('inspection_orders as io', 'io.id', 'il.order_id')
        .where('io.scene', 'iqc')
        .whereNot('io.status', 'void')
        .whereNotNull('io.purchase_order_id')
        .groupBy('io.purchase_order_id', 'il.item_id')
        .select(
          'io.purchase_order_id as purchaseOrderId', 'il.item_id as itemId',
          knex.raw('SUM(il.qualified_qty) as qualified'),
          knex.raw('SUM(il.unqualified_qty) as unqualified'),
        );
      return new Map(rows.map((row) => [`${row.purchaseOrderId}|${row.itemId}`, {
        qualified: num(row.qualified), unqualified: num(row.unqualified),
      }]));
    };
    /** 销售员当前主部门名称；同一人多行时优先 is_primary。 */
    const loadDepartmentNames = async (): Promise<ReadonlyMap<string, string>> => {
      const knex = await this.services.database.connection().client<Knex>();
      const rows: { userId: string; title: string | null; isPrimary: boolean | number | null }[] =
        await knex('department_members as m')
          .join('departments as d', 'd.id', 'm.department_id')
          .select('m.user_id as userId', 'd.title as title', 'm.is_primary as isPrimary');
      const names = new Map<string, string>();
      for (const row of rows) {
        if (row.isPrimary === true || row.isPrimary === 1) names.set(String(row.userId), row.title ?? '');
      }
      for (const row of rows) {
        if (!names.has(String(row.userId))) names.set(String(row.userId), row.title ?? '');
      }
      return names;
    };
    const purchaseLines: ReportSource = async ({ filters, allows }) => {
      const withPrice = await allows('purchaseOrders.viewPrice');
      const categoryById = await loadCategoryIds();
      const itemInfo = await loadItemInfo();
      const inspectionTotals = await loadInspectionTotals();
      const returnedByLine = await loadReturnedQty('purchase');
      const orders = (await allPages((page) => orderReader.list('purchase', {
        ...purchaseOrderQuery(filters), page,
      }, withPrice))).filter((order) => order.status !== 'draft' && order.status !== 'cancelled');
      const rows: SourceRow[] = [];
      for (const order of orders) {
        const detail = await orderReader.detail('purchase', order.id, withPrice);
        for (const line of detail?.lines ?? []) {
          const totalQty = num(line.qty);
          const received = num(line.receivedQty);
          const info = itemInfo.get(String(line.itemId));
          const judged = inspectionTotals.get(`${order.id}|${String(line.itemId)}`);
          const judgedQty = judged === undefined ? 0 : judged.qualified + judged.unqualified;
          // 没检验过给 null（界面画「—」）；全不合格才是真的 0，两者不能混。
          const qualifiedRate = judgedQty > 0 && judged !== undefined
            ? Math.round((judged.qualified / judgedQty) * 10_000) / 10_000
            : null;
          rows.push({
            orderId: order.id,
            date: order.orderDate, warehouse: order.warehouseId ?? '',
            itemCategory: categoryById.get(String(line.itemId)) ?? '', item: line.itemId,
            itemCode: info?.code ?? '', itemSpec: info?.spec ?? '', itemUnit: info?.unit ?? '',
            itemBrand: info?.brand ?? '', itemManufacturerModel: info?.manufacturerModel ?? '',
            orderNo: order.orderNo ?? '',
            supplier: order.supplierId ?? '', project: order.projectCode ?? '',
            qty: totalQty, purchaseQty: totalQty, salesQty: totalQty,
            taxExcludedPrice: line.taxExcludedPrice ?? null,
            taxIncludedPrice: line.price ?? null,
            taxRate: line.taxRate ?? null,
            taxIncludedAmount: line.taxIncludedAmount ?? null,
            amount: line.taxIncludedAmount ?? null,
            purchaseAmount: line.taxIncludedAmount ?? null,
            orderCount: 1,
            receivedQty: received, actualQty: received,
            returnQty: returnedByLine.get(`${order.id}|${String(line.itemId)}`) ?? 0,
            pendingQty: Math.max(0, totalQty - received),
            qualifiedRate,
            qualifiedQty: judged?.qualified ?? 0,
            unqualifiedQty: judged?.unqualified ?? 0,
            paidAmount: order.paidAmount,
            unpaidAmount: Math.max(0, num(order.payableTotal) - order.paidAmount),
          });
        }
      }
      return rows;
    };
    const salesLines: ReportSource = async ({ filters, allows }) => {
      const withPrice = await allows('salesOrders.viewPrice');
      const categoryById = await loadCategoryIds();
      const itemInfo = await loadItemInfo();
      const returnedByLine = await loadReturnedQty('sales');
      const orders = (await allPages((page) => orderReader.list('sales', {
        ...purchaseOrderQuery(filters), page,
      }, withPrice))).filter((order) => order.status !== 'draft' && order.status !== 'cancelled');
      const rows: SourceRow[] = [];
      for (const order of orders) {
        const detail = await orderReader.detail('sales', order.id, withPrice);
        // 销4 的已收 / 待收是订单头金额：同一订单多行时只在第一行带出，避免按行重复求和。
        let firstLine = true;
        for (const line of detail?.lines ?? []) {
          const totalQty = num(line.qty);
          const shipped = num(line.shippedQty);
          const returned = returnedByLine.get(`${order.id}|${String(line.itemId)}`) ?? 0;
          // R-022 / R-065：已发与退货分开记，实际 = 已发 − 退货，未发 = 数量 − 实际。
          const actual = Math.max(0, shipped - returned);
          const info = itemInfo.get(String(line.itemId));
          rows.push({
            orderId: order.id,
            date: order.orderDate, warehouse: order.warehouseId ?? '',
            itemCategory: categoryById.get(String(line.itemId)) ?? '', item: line.itemId,
            itemCode: info?.code ?? '', itemSpec: info?.spec ?? '', itemUnit: info?.unit ?? '',
            itemBrand: info?.brand ?? '', itemManufacturerModel: info?.manufacturerModel ?? '',
            customer: order.customerId ?? '', salesperson: order.handlerUserId ?? '',
            project: order.projectCode ?? '',
            qty: totalQty, salesQty: totalQty,
            taxIncludedPrice: line.price ?? null,
            taxRate: line.taxRate ?? null,
            taxIncludedAmount: line.taxIncludedAmount ?? null,
            amount: line.taxIncludedAmount ?? null,
            orderCount: 1,
            shippedQty: shipped, actualQty: actual,
            returnQty: returned,
            pendingQty: Math.max(0, totalQty - actual),
            receivedAmount: firstLine ? num(order.receivedAmount) : 0,
            unreceivedAmount: firstLine
              ? Math.max(0, num(order.payableTotal) - num(order.receivedAmount)) : 0,
          });
          firstLine = false;
        }
      }
      return rows;
    };
    const tracking: ReportSource = async ({ definition, filters, allows }) => {
      const purchase = definition.key.startsWith('purchase_');
      const kind = purchase ? 'purchase' : 'sales';
      const withPrice = await allows(`${kind === 'purchase' ? 'purchaseOrders' : 'salesOrders'}.viewPrice`);
      // 已出库 / 已入库、已收 / 已付、已开票全部取业务单据的回写列，不在报表里另算一套。
      const orders = (await allPages((page) => orderReader.list(kind, {
        ...purchaseOrderQuery(filters), page,
      }, withPrice))).filter((order) => order.status !== 'draft' && order.status !== 'cancelled');
      const returnedByLine = await loadReturnedQty(kind);
      // RS-FIN-019：采购侧的入库日期取该订单最近一张已过账采购入库单的单据日期。
      // 库存单据行没有 sourceLineId（见 order-progress），只能按订单头取最近一次入库。
      const receivedOnByOrder = new Map<string, string>();
      if (purchase) {
        const knex = await this.services.database.connection().client<Knex>();
        const receipts: { source_id: string | null; doc_date: string | Date }[] =
          await knex('stock_docs')
            .where({ source_type: 'purchase_order', doc_type: 'in', status: 'posted' })
            .whereNotNull('doc_date')
            .select('source_id', 'doc_date');
        for (const receipt of receipts) {
          if (receipt.source_id === null) continue;
          const receivedOn = dateOnly(receipt.doc_date);
          const current = receivedOnByOrder.get(receipt.source_id);
          if (current === undefined || receivedOn > current) {
            receivedOnByOrder.set(receipt.source_id, receivedOn);
          }
        }
      }
      const rows: SourceRow[] = [];
      const today = todayOnly();
      const departmentNames = purchase ? new Map<string, string>() : await loadDepartmentNames();
      for (const order of orders) {
        const detail = await orderReader.detail(kind, order.id, withPrice);
        const lines = detail?.lines ?? [];
        const totalQty = lines.reduce((sum, line) => sum + num(line.qty), 0);
        const doneQty = lines.reduce(
          (sum, line) => sum + num(purchase ? line.receivedQty : line.shippedQty), 0,
        );
        const paid = purchase ? order.paidAmount : num(order.receivedAmount);
        const invoiced = order.invoicedAmount;
        const total = num(order.payableTotal);
        const doneByLine = (line: { receivedQty?: number; shippedQty?: number }) =>
          num(purchase ? line.receivedQty : line.shippedQty);
        const returnedByOrderLine = (line: { itemId: string }) =>
          returnedByLine.get(`${order.id}|${String(line.itemId)}`) ?? 0;
        const returned = lines.reduce((sum, line) => sum + returnedByOrderLine(line), 0);
        // 采2 的金额列：已入库 / 退货 / 未入库都按含税单价 × 数量。
        // 拿不到价格时给 null（对应列还会被 viewPrice 裁掉），不拿别的金额冒充。
        const receivedStockAmount = withPrice
          ? round2(lines.reduce((sum, line) => sum + doneByLine(line) * num(line.price), 0))
          : null;
        const returnAmount = withPrice
          ? round2(lines.reduce((sum, line) => sum + returnedByOrderLine(line) * num(line.price), 0))
          : null;
        const unreceivedStockAmount = withPrice
          ? round2(lines.reduce(
            (sum, line) => sum + Math.max(0, num(line.qty) - doneByLine(line)) * num(line.price),
            0,
          ))
          : null;
        const base: SourceRow = {
          orderId: order.id,
          date: order.orderDate,
          warehouse: order.warehouseId ?? '',
          supplier: purchase ? order.supplierId ?? '' : '',
          customer: purchase ? '' : order.customerId ?? '',
          project: order.projectCode ?? '',
          salesperson: order.handlerUserId ?? '',
          department: purchase ? '' : (departmentNames.get(String(order.handlerUserId ?? '')) ?? ''),
          orderCount: 1,
          qty: totalQty,
          amount: withPrice ? total : 0,
          receivedQty: doneQty, shippedQty: doneQty, returnQty: returned,
          receivedStockAmount, returnAmount, unreceivedStockAmount,
          unreceivedQty: Math.max(0, totalQty - doneQty),
          unshippedQty: Math.max(0, totalQty - doneQty),
          paidAmount: paid, receivedAmount: paid,
          invoicedAmount: invoiced,
          invoicedQty: invoiced > 0 ? doneQty : 0,
          receiveStatus: totalQty > 0 && doneQty >= totalQty ? 'received' : doneQty > 0 ? 'partial' : 'none',
          shipStatus: totalQty > 0 && doneQty >= totalQty ? 'shipped' : doneQty > 0 ? 'partial' : 'none',
          payStatus: total > 0 && paid >= total ? 'paid' : paid > 0 ? 'partial' : 'none',
          invoiceStatus: total > 0 && invoiced >= total ? 'invoiced' : invoiced > 0 ? 'partial' : 'none',
          preDiscountAmount: withPrice ? num(order.taxIncludedTotal) : 0,
          postDiscountAmount: withPrice ? total : 0,
        };
        if (purchase) {
          // 多行订单取最晚一行的交付日期；销售侧不加键，保持原有行形状。
          const deliveryDate = latestDay(lines.map((line) => line.deliveryDate))
            ?? order.latestDeliveryDate ?? null;
          base.deliveryDate = deliveryDate;
          base.overdueDays = overdueDaysOf(
            deliveryDate, receivedOnByOrder.get(order.id) ?? null, totalQty, doneQty, today,
          );
        }
        rows.push({
          ...base,
          receivedAmount: paid,
          unpaidAmount: Math.max(0, total - paid),
          unreceivedAmount: Math.max(0, total - paid),
          uninvoicedAmount: Math.max(0, total - invoiced),
        });
      }
      return rows;
    };
    const inspection: ReportSource = async ({ filters }) => {
      const dateRange = dayRange(filters.date);
      const summaries = await allPages((page) => inspectionReader.list({
        page, pageSize: 1000,
        ...(dateRange === undefined ? {} : dateRange),
      }));
      const rows: SourceRow[] = [];
      for (const summary of summaries) {
        const detail = await inspectionReader.detail(summary.id);
        for (const line of detail?.lines ?? []) {
          rows.push({
            date: summary.inspectionDate,
            purchaseOrderNo: summary.purchaseOrder.orderNo ?? '',
            item: line.itemId, supplier: summary.supplier?.id ?? '',
            receivedQty: line.receivedQty, inspectionQty: line.inspectionQty,
            qualifiedQty: line.qualifiedQty, releasableQty: line.releasableQty,
            returnQty: line.returnQty, samplingQty: line.samplingQty,
          });
        }
      }
      return rows;
    };
    const stockDocs: ReportSource = async ({ filters, allows, definition }) => {
      const withPrice = await allows('inventory.stockPriceView');
      const categoryById = await loadCategoryIds();
      const docs = await allPages((page) => stockReader.listDocs({
        ...stockDocQuery(filters), page,
      }, withPrice));
      const rows: SourceRow[] = [];
      for (const doc of docs) {
        if (doc.status === 'void') continue; // 作废单不计
        const detail = await stockReader.detailDoc(doc.id, withPrice);
        for (const line of detail?.lines ?? []) {
          const qty = num(line.qty);
          const inQty = doc.docType === 'in' ? qty : 0;
          const outQty = doc.docType === 'out' ? qty : 0;
          rows.push({
            date: dateOf(doc.docDate), item: line.itemId,
            itemCategory: categoryById.get(String(line.itemId)) ?? '',
            partner: doc.partnerId ?? '', docType: doc.docType,
            warehouse: line.warehouseId, project: doc.projectCode ?? '',
            customer: doc.partnerId ?? '', supplier: doc.partnerId ?? '',
            salesOrderNo: doc.customerOrderNo ?? '', purchaseOrderNo: doc.customerOrderNo ?? '',
            inQty, outQty,
            inCount: inQty > 0 ? 1 : 0, outCount: outQty > 0 ? 1 : 0,
            openingQty: 0, closingQty: 0,
            avgPrice: withPrice ? num(line.taxIncludedPrice) : 0,
            taxIncludedPrice: line.taxIncludedPrice ?? null,
            taxExcludedAmount: line.taxExcludedAmount ?? null,
            preDiscountAmount: withPrice ? num(doc.discountAmount) : 0,
            amount: withPrice ? num(line.taxIncludedAmount) : 0,
            status: doc.status,
          });
        }
      }
      if (definition.key !== 'stock_summary') return rows;
      /**
       * 入4 的期初 / 期末按单据业务日期（stock_docs.docDate）算，与 入1–入3 的
       * 时间筛选同一口径：期初 = 区间开始前所有已过账流水之和；期末 = 期初 +
       * 区间内入库 − 区间内出库。流水表只有过账时刻，业务日期在单据头上，按单号关联。
       */
      const dateRange = dayRange(filters.date);
      const knex = await this.services.database.connection().client<Knex>();
      const transactions: {
        docId: string; itemId: string; warehouseId: string;
        docType: string; qtyDelta: string | number; docDate: string | Date | null;
      }[] = await knex('stock_transactions as t')
        .join('stock_docs as d', 'd.id', 't.doc_id')
        .select(
          't.doc_id as docId', 't.item_id as itemId', 't.warehouse_id as warehouseId',
          'd.doc_type as docType', 't.qty_delta as qtyDelta', 'd.doc_date as docDate',
        );
      const balances = new Map<string, {
        opening: number; inQty: number; outQty: number;
        inDocs: Set<string>; outDocs: Set<string>;
      }>();
      for (const transaction of transactions) {
        const day = dateOf(transaction.docDate);
        const before = dateRange !== undefined && day < dateRange.from;
        const within = dateRange === undefined || (day >= dateRange.from && day <= dateRange.to);
        if (!before && !within) continue;
        const key = `${transaction.itemId}|${transaction.warehouseId}`;
        const entry = balances.get(key) ?? {
          opening: 0, inQty: 0, outQty: 0, inDocs: new Set<string>(), outDocs: new Set<string>(),
        };
        if (before) entry.opening += num(transaction.qtyDelta);
        else if (transaction.docType === 'in') {
          entry.inQty += Math.abs(num(transaction.qtyDelta));
          entry.inDocs.add(String(transaction.docId));
        } else {
          entry.outQty += Math.abs(num(transaction.qtyDelta));
          entry.outDocs.add(String(transaction.docId));
        }
        balances.set(key, entry);
      }
      // 入库均价与金额仍按区间内单据行的含税金额汇总；没有价格权限时两项都给 0。
      const prices = new Map<string, { amount: number; inAmount: number; inQty: number }>();
      for (const row of rows) {
        const key = `${text(row.item)}|${text(row.warehouse)}`;
        const entry = prices.get(key) ?? { amount: 0, inAmount: 0, inQty: 0 };
        entry.amount += num(row.amount);
        if (num(row.inQty) > 0) {
          entry.inAmount += num(row.amount);
          entry.inQty += num(row.inQty);
        }
        prices.set(key, entry);
      }
      return [...balances.entries()].map(([key, entry]) => {
        const separator = key.indexOf('|');
        const itemId = key.slice(0, separator);
        const warehouseId = key.slice(separator + 1);
        const price = prices.get(key);
        return {
          date: dateRange?.from ?? '',
          itemCategory: categoryById.get(itemId) ?? '',
          item: itemId, warehouse: warehouseId, project: '', status: 'posted',
          openingQty: round2(entry.opening),
          inQty: round2(entry.inQty),
          outQty: round2(entry.outQty),
          closingQty: round2(entry.opening + entry.inQty - entry.outQty),
          inCount: entry.inDocs.size,
          outCount: entry.outDocs.size,
          avgPrice: withPrice && (price?.inQty ?? 0) > 0
            ? round2((price?.inAmount ?? 0) / (price?.inQty ?? 1)) : 0,
          amount: withPrice ? round2(price?.amount ?? 0) : 0,
        };
      });
    };
    /**
     * RS-RPT-026：报表中心的批次 / 呆滞料查询表直接调 INV 独立页用的 provider，
     * 不在报表侧另写 SQL。筛选项下推给 provider，行内也保留同名标识，供 matches 复核。
     */
    const stockBatchQuery: ReportSource = async ({ filters }) => {
      const itemId = single(filters.item);
      const warehouseId = single(filters.warehouse);
      const batchNo = single(filters.batchNo);
      const qty = typeof filters.qty === 'number' ? filters.qty : undefined;
      const itemInfo = await loadItemInfo();
      const rows = await allPages((page) => stockReports.listBatches({
        page, pageSize: 1000,
        ...(itemId === undefined ? {} : { itemId }),
        ...(warehouseId === undefined ? {} : { warehouseId }),
        ...(batchNo === undefined ? {} : { batchNo }),
        ...(qty === undefined ? {} : { qty }),
      }));
      return rows.map((row) => {
        const info = itemInfo.get(String(row.itemId));
        return {
          item: row.itemId, warehouse: row.warehouseId, batchNo: row.batchNo, qty: row.qty,
          itemCode: info?.code ?? '', itemSpec: info?.spec ?? '', itemUnit: info?.unit ?? '',
        };
      });
    };
    const stockSlowMovingQuery: ReportSource = async ({ filters }) => {
      const itemId = single(filters.item);
      const warehouseId = single(filters.warehouse);
      const qty = typeof filters.qty === 'number' ? filters.qty : undefined;
      const tier = single(filters.agingTier);
      const agingTier = AGING_TIERS.find((candidate) => candidate === tier);
      const itemInfo = await loadItemInfo();
      const rows = await allPages((page) => stockReports.listSlowMoving({
        page, pageSize: 1000,
        ...(itemId === undefined ? {} : { itemId }),
        ...(warehouseId === undefined ? {} : { warehouseId }),
        ...(qty === undefined ? {} : { qty }),
        ...(agingTier === undefined ? {} : { agingTier }),
      }));
      return rows.map((row: SlowMovingRow) => {
        const info = itemInfo.get(String(row.itemId));
        return {
          item: row.itemId, warehouse: row.warehouseId, batchNo: row.batchNo,
          qty: row.qty, agingTier: row.agingTier ?? '', idleDays: row.idleDays,
          itemCode: info?.code ?? '', itemSpec: info?.spec ?? '',
          lastOutboundAt: row.lastOutboundAt ?? '',
        };
      });
    };
    const financeRecords: ReportSource = async ({ definition, filters }) => {
      const query = financeQuery(filters);
      const knex = await this.services.database.connection().client<Knex>();
      /**
       * 本币折算：R-065 的四张单据只存 currencyCode（null = 本币），没有汇率 / 牌价列，
       * 本应用也没有汇率表（R-065「不做多币种，只在单据留币种列」）。取不到汇率时按 1，
       * 即本币金额 = 原币金额；以后单据上有了汇率，只改这一处。
       */
      const rateOf = (_currencyCode: string | null | undefined): number => 1;
      const local = (amount: number, currencyCode: string | null | undefined): number =>
        round2(amount * rateOf(currencyCode));
      /** 财2 / 财3 的订单含税总金额：单据行只存优惠后金额，含税总金额要按订单号回查订单头。 */
      const purchaseInfo = async (ids: readonly string[]): Promise<ReadonlyMap<string, {
        orderNo: string; taxIncludedTotal: number | null;
      }>> => {
        const info = new Map<string, { orderNo: string; taxIncludedTotal: number | null }>();
        if (ids.length === 0) return info;
        const found = await knex('purchase_orders')
          .select('id', 'order_no', 'tax_included_total')
          .whereIn('id', [...new Set(ids)]) as
          { id: string; order_no: string; tax_included_total: string | number | null }[];
        for (const row of found) info.set(String(row.id), {
          orderNo: String(row.order_no),
          taxIncludedTotal: row.tax_included_total === null ? null : num(row.tax_included_total),
        });
        return info;
      };
      const salesInfo = async (ids: readonly string[]): Promise<ReadonlyMap<string, {
        orderNo: string; taxIncludedTotal: number | null;
      }>> => {
        const info = new Map<string, { orderNo: string; taxIncludedTotal: number | null }>();
        if (ids.length === 0) return info;
        const found = await knex('sales_orders')
          .select('id', 'order_no', 'tax_included_total')
          .whereIn('id', [...new Set(ids)]) as
          { id: string; order_no: string; tax_included_total: string | number | null }[];
        for (const row of found) info.set(String(row.id), {
          orderNo: String(row.order_no),
          taxIncludedTotal: row.tax_included_total === null ? null : num(row.tax_included_total),
        });
        return info;
      };
      const totalOf = (values: readonly number[]): number =>
        round2(values.reduce((sum, value) => sum + num(value), 0));
      const rows: SourceRow[] = [];
      const incomeDoc = (doc: {
        id: string; docNo: string; date: string; totalAmount: number; customerId: string | null;
        handler: { name: string } | null; projectCode: string | null;
        fundAccountCode: string | null; incomeTypeCode: string | null; payerName: string | null;
        currencyCode?: string | null; isRefund?: boolean;
      }): SourceRow => {
        // 退款记录存正数，收入类报表的每个金额列都按 is_refund 取负。
        const amount = doc.isRefund === true ? -doc.totalAmount : doc.totalAmount;
        return {
          date: doc.date, incomeExpenseType: doc.incomeTypeCode ?? '',
          incomeType: doc.incomeTypeCode ?? '', fundAccount: doc.fundAccountCode ?? '',
          project: doc.projectCode ?? '', handler: doc.handler?.name ?? '',
          customer: doc.customerId ?? '', supplier: '', payer: doc.payerName ?? '',
          payee: '', salesOrder: '',
          docNo: doc.docNo,
          receivedAmount: amount, incomeAmount: amount,
          incomeAmountLocal: local(amount, doc.currencyCode),
          postDiscountAmount: amount, totalIncomeAmount: amount,
          orderTaxIncludedAmount: amount,
        };
      };
      if (['income_expense_detail', 'sales_income_expense'].includes(definition.key)) {
        const docs = await allPages((page) => reconciliationReader.listDocs('income', { ...query, page }));
        for (const doc of docs) {
          if (doc.status === 'void') continue;
          rows.push(incomeDoc(doc));
        }
        const records = await allPages((page) => financeReader.list('expense', { ...query, page }));
        for (const record of records) {
          if (record.status === 'void') continue;
          rows.push({
            date: record.date, incomeExpenseType: record.expenseTypeCode ?? '',
            expenseType: record.expenseTypeCode ?? '', fundAccount: record.fundAccountCode ?? '',
            project: record.projectCode ?? '', handler: record.handler?.name ?? '',
            payee: record.payeeName ?? '', customer: '', supplier: record.supplier?.id ?? '',
            docNo: record.docNo,
            expenseAmount: record.totalAmount,
            expenseAmountLocal: local(record.totalAmount, record.currencyCode),
            totalExpenseAmount: record.totalAmount, postDiscountAmount: record.totalAmount,
          });
        }
      }
      if (definition.key === 'income_record_detail') {
        const docs = await allPages((page) => reconciliationReader.listDocs('income', { ...query, page }));
        for (const doc of docs) {
          if (doc.status === 'void') continue;
          const detail = await reconciliationReader.detailDoc('income', doc.id);
          const lines = detail?.lines ?? [];
          const orderNumbers = [...new Set(lines
            .map((line) => line.salesOrderId)
            .filter((id): id is string => id !== null && id !== undefined))];
          const orders = await salesInfo(orderNumbers);
          const upstream = [...new Set(orderNumbers
            .map((id) => orders.get(id)?.orderNo)
            .filter((no): no is string => no !== undefined && no !== ''))];
          const sign = doc.isRefund === true ? -1 : 1;
          const incomeAmount = sign * (lines.length === 0
            ? doc.totalAmount : totalOf(lines.map((line) => line.amount)));
          const postDiscountAmount = lines.length === 0
            ? null : sign * totalOf(lines.map((line) => line.orderPayableAmount));
          rows.push({
            date: doc.date, incomeType: doc.incomeTypeCode ?? '',
            fundAccount: doc.fundAccountCode ?? '', project: doc.projectCode ?? '',
            handler: doc.handler?.name ?? '', payer: doc.payerName ?? '',
            customer: doc.customerId ?? '', supplier: '',
            // 一条单据只绑一张上游订单时显示单号；多张时无法在单值列里归到哪一张，给空。
            salesOrder: upstream.length === 1 ? upstream[0] : '',
            incomeRecordNo: doc.docNo,
            postDiscountAmount,
            incomeAmount,
            incomeAmountLocal: local(incomeAmount, doc.currencyCode),
            totalIncomeAmount: sign * doc.totalAmount,
          });
        }
      }
      if (definition.key === 'expense_record_detail') {
        const records = await allPages((page) => financeReader.list('expense', { ...query, page }));
        for (const record of records) {
          if (record.status === 'void') continue;
          const detail = await financeReader.detail('expense', record.id);
          const lines = detail?.lines ?? [];
          const purchaseIds = [...new Set(lines
            .map((line) => line.purchaseOrderId)
            .filter((id): id is string => id !== null && id !== undefined))];
          const salesIds = [...new Set(lines
            .map((line) => line.salesOrderId)
            .filter((id): id is string => id !== null && id !== undefined))];
          const purchases = await purchaseInfo(purchaseIds);
          const sales = await salesInfo(salesIds);
          const upstream = [...new Set([
            ...purchaseIds.map((id) => purchases.get(id)?.orderNo),
            ...salesIds.map((id) => sales.get(id)?.orderNo),
          ].filter((no): no is string => no !== undefined && no !== ''))];
          rows.push({
            date: record.date, expenseType: record.expenseTypeCode ?? '',
            fundAccount: record.fundAccountCode ?? '', project: record.projectCode ?? '',
            handler: record.handler?.name ?? '', payee: record.payeeName ?? '',
            customer: '', supplier: record.supplier?.id ?? '',
            salesOrder: upstream.length === 1 ? upstream[0] : '',
            expenseRecordNo: record.docNo,
            postDiscountAmount: lines.length === 0
              ? null : totalOf(lines.map((line) => line.orderPayableAmount)),
            expenseAmount: lines.length === 0
              ? record.totalAmount : totalOf(lines.map((line) => line.amount)),
            expenseAmountLocal: local(
              lines.length === 0 ? record.totalAmount : totalOf(lines.map((line) => line.amount)),
              record.currencyCode,
            ),
            totalExpenseAmount: record.totalAmount,
          });
        }
      }
      if (definition.key === 'invoice_receipt_detail') {
        const records = await allPages((page) => financeReader.list('invoiceReceipt', { ...query, page }));
        for (const record of records) {
          if (record.status === 'void') continue;
          const detail = await financeReader.detail('invoiceReceipt', record.id);
          const lines = detail?.lines ?? [];
          if (lines.length === 0) {
            // 没绑订单的记录只有单据头金额：明细列取不到，给 null，不拿总金额冒充。
            rows.push({
              date: record.date, supplier: record.supplier?.id ?? '',
              handler: record.handler?.name ?? '', project: record.projectCode ?? '',
              invoiceType: record.invoiceTypeCode ?? '', invoiceNo: record.invoiceNo ?? '',
              purchaseOrderNo: '', invoiceReceiptNo: record.docNo,
              orderTaxIncludedAmount: null, postDiscountAmount: null,
              receivedInvoiceAmount: record.totalAmount,
              totalReceivedInvoiceAmount: record.totalAmount,
            });
            continue;
          }
          const orders = await purchaseInfo(lines.map((line) => line.purchaseOrderId));
          for (const line of lines) {
            const order = orders.get(String(line.purchaseOrderId));
            rows.push({
              date: record.date, supplier: record.supplier?.id ?? '',
              handler: record.handler?.name ?? '', project: record.projectCode ?? '',
              invoiceType: record.invoiceTypeCode ?? '', invoiceNo: record.invoiceNo ?? '',
              purchaseOrderNo: order?.orderNo ?? line.orderNo,
              invoiceReceiptNo: record.docNo,
              orderTaxIncludedAmount: order?.taxIncludedTotal ?? null,
              postDiscountAmount: line.orderPayableAmount,
              receivedInvoiceAmount: line.amount,
              // 到票总金额 = 这张订单在本单之前的已到票 + 本单到票金额。
              totalReceivedInvoiceAmount: round2(num(line.invoicedBefore) + num(line.amount)),
            });
          }
        }
      }
      if (definition.key === 'sale_invoice_detail') {
        const docs = await allPages((page) => reconciliationReader.listDocs('saleInvoice', { ...query, page }));
        for (const doc of docs) {
          if (doc.status === 'void') continue;
          const detail = await reconciliationReader.detailDoc('saleInvoice', doc.id);
          const lines = detail?.lines ?? [];
          if (lines.length === 0) {
            rows.push({
              date: doc.date, customer: doc.customerId ?? '',
              handler: doc.handler?.name ?? '', project: doc.projectCode ?? '',
              invoiceType: doc.invoiceTypeCode ?? '', invoiceNo: doc.invoiceNo ?? '',
              salesOrderNo: '', saleInvoiceNo: doc.docNo,
              salesOrderTaxIncludedAmount: null, postDiscountAmount: null,
              invoiceAmount: doc.totalAmount, totalInvoiceAmount: doc.totalAmount,
            });
            continue;
          }
          const orderIds = [...new Set(lines
            .map((line) => line.salesOrderId)
            .filter((id): id is string => id !== null && id !== undefined))];
          const orders = await salesInfo(orderIds);
          for (const line of lines) {
            const order = line.salesOrderId === null || line.salesOrderId === undefined
              ? undefined : orders.get(line.salesOrderId);
            rows.push({
              date: doc.date, customer: doc.customerId ?? '',
              handler: doc.handler?.name ?? '', project: doc.projectCode ?? '',
              invoiceType: doc.invoiceTypeCode ?? '', invoiceNo: doc.invoiceNo ?? '',
              salesOrderNo: order?.orderNo ?? '',
              saleInvoiceNo: doc.docNo,
              salesOrderTaxIncludedAmount: order?.taxIncludedTotal ?? null,
              postDiscountAmount: line.orderPayableAmount,
              invoiceAmount: line.amount,
              totalInvoiceAmount: round2(num(line.invoicedBefore) + num(line.amount)),
            });
          }
        }
      }
      return rows;
    };
    const quotations: ReportSource = async ({ filters, allows }) => {
      const withPrice = await allows('salesOrders.viewPrice');
      const summaries = await allPages((page) => quotationReader.list({
        page, pageSize: 1000,
        ...(typeof filters.customer === 'string' ? { customerId: filters.customer } : {}),
        ...(typeof filters.project === 'string' ? { projectCode: filters.project } : {}),
      }));
      const rows: SourceRow[] = [];
      for (const summary of summaries) {
        const detail = await quotationReader.detail(summary.id);
        for (const line of detail?.lines ?? []) {
          rows.push({
            date: summary.quoteDate, customer: summary.customer?.id ?? '',
            item: line.itemId, salesperson: summary.handler?.userId ?? '',
            project: summary.projectCode ?? '',
            qty: line.qty,
            price: withPrice ? line.taxIncludedAmount : 0,
            amount: withPrice ? line.taxIncludedAmount : 0,
          });
        }
      }
      return rows;
    };
    const ledger: ReportSource = async ({ filters, allows }) => {
      const withPrice = await allows('salesOrders.viewPrice');
      const rows = await allPages((page) => orderLedger.list({
        page, pageSize: 1000, days: 30,
        ...(typeof filters.customer === 'string' ? { customerId: filters.customer } : {}),
        ...(typeof filters.project === 'string' ? { projectCode: filters.project } : {}),
      }, withPrice));
      return rows.map((row) => ({
        date: row.orderDate, salesOrder: row.orderNo, project: row.projectCode ?? '',
        item: row.orderNo, deliveryStatus: row.shipping.status ?? 'none',
        overdue: String(row.overdue),
        baseQty: num(row.shipping.total), shippedQty: num(row.shipping.qty),
        deliveryDays: row.overdueDays ?? 0, overdueDays: row.overdueDays ?? 0,
      }));
    };
    /**
     * RS-RPT-019：客户级别与跟进状态取 R-096 已建的客户档案列；
     * 上次交易按任务书的最简口径取最近一笔未作废销售订单的 order_date，
     * 不算出库与收款；「间隔天数」相对服务端当天。
     */
    const customerChurn: ReportSource = async () => {
      const knex = await this.knex();
      const [customers, orders] = await Promise.all([
        knex('customers as c')
          .join('business_entities as e', 'e.id', 'c.entity_id')
          .select(
            'c.id as id', 'c.level_code as levelCode',
            'c.follow_up_status_code as followUpStatusCode',
          ) as Promise<{ id: string; levelCode: string | null; followUpStatusCode: string | null }[]>,
        knex('sales_orders')
          .whereNotIn('status', ['draft', 'cancelled'])
          .select(
            'customer_id as customerId', 'order_date as orderDate',
            'handler_user_id as handlerUserId',
          )
          .orderBy('order_date', 'desc') as Promise<{
            customerId: string; orderDate: string; handlerUserId: string | null;
          }[]>,
      ]);
      const lastByCustomer = new Map<string, { date: string; handler: string }>();
      for (const order of orders) {
        const key = String(order.customerId ?? '');
        if (key === '' || lastByCustomer.has(key)) continue;
        lastByCustomer.set(key, {
          date: dateOf(order.orderDate), handler: String(order.handlerUserId ?? ''),
        });
      }
      const today = Date.parse(dateOnly(new Date()));
      return customers.map((customer) => {
        const last = lastByCustomer.get(String(customer.id));
        const days = last === undefined ? null : Math.max(
          0, Math.floor((today - Date.parse(dateOf(last.date))) / 86_400_000),
        );
        return {
          customer: String(customer.id),
          customerLevel: String(customer.levelCode ?? ''),
          followUpStatus: String(customer.followUpStatusCode ?? ''),
          salesperson: last?.handler ?? '',
          churnDays: days ?? '',
          lastTransactionDays: days,
        };
      });
    };

    /** RS-RPT-025 生15：不良数量取检验退货行，占比与累计占比按不良品项聚合。 */
    const defectAnalysis: ReportSource = async ({ filters }) => {
      const summaries = await allPages((page) => inspectionReader.list({
        page, pageSize: 1000, ...(dayRange(filters.date) ?? {}),
      }));
      const byItem = new Map<string, {
        date: string; defect: number; inspected: number;
      }>();
      for (const summary of summaries) {
        const detail = await inspectionReader.detail(summary.id);
        for (const line of detail?.lines ?? []) {
          const key = String(line.itemId);
          const current = byItem.get(key) ?? {
            date: summary.inspectionDate, defect: 0, inspected: 0,
          };
          current.defect += num(line.returnQty);
          current.inspected += num(line.inspectionQty);
          current.date = summary.inspectionDate;
          byItem.set(key, current);
        }
      }
      const totalDefect = [...byItem.values()].reduce((sum, row) => sum + row.defect, 0);
      let running = 0;
      return [...byItem.entries()].map(([item, row]) => {
        running += row.defect;
        const rate = row.inspected > 0 ? (row.defect / row.inspected) * 100 : 0;
        return {
          date: row.date,
          defectItem: item,
          defectQty: row.defect,
          defectRate: Math.round(rate * 100) / 100,
          cumulativeRate: totalDefect > 0 ? Math.round((running / totalDefect) * 10000) / 100 : 0,
        };
      });
    };

    /**
     * RS-SAL-039 目标完成情况表：与服务端 `GET /sales-targets/progress` 走同一份服务。
     * 目标行左连进度、缺进度记 0、目标为 0 时完成率 null；销售 / 部门经理只看自己，
     * root 用 viewAll 看全部。金额列是否出现由定义的 requiredActions 在裁列时决定，
     * 这里保留原始金额供 completionRate 加权计算，不提前抹零。
     */
    const targetProgress: ReportSource = async ({ allows, actorId }) => {
      const viewer = {
        userId: actorId ?? '',
        all: actorId === undefined || (await allows('salesTargets.viewAll')),
      };
      const items = await this.services.salesGoals.progress({}, viewer, true);
      return items.map((row) => ({
        year: row.periodKey.slice(0, 4),
        periodKey: row.periodKey,
        salesperson: row.userId,
        period: row.period,
        targetAmount: row.targetAmount ?? 0,
        actualAmount: row.actualAmount ?? 0,
        actualQty: row.actualQty,
        completionRate: row.completionRate,
      }));
    };

    /** 列骨架报表：旧系统列头读到，但本应用还没有对应数据；先给列、不出数。 */
    const emptySkeleton: ReportSource = async () => [];

    this.sources = {
      purchaseOrderLines: purchaseLines,
      purchaseTracking: tracking,
      inspectionRecords: inspection,
      salesOrderLines: salesLines,
      salesTracking: tracking,
      quotations,
      salesLedger: ledger,
      salesTargetProgress: targetProgress,
      stockDocs,
      stockBatchQuery,
      stockSlowMovingQuery,
      financeRecords,
      customerChurn,
      defectAnalysis,
      emptySkeleton,
    };
  }

  private async knex(): Promise<Knex> {
    return await this.services.database.connection().client<Knex>();
  }

  async definition(key: string): Promise<LoadedDefinition | undefined> {
    const knex = await this.knex();
    const row = await knex<DefinitionRow>('report_definitions').where({ key }).first();
    if (row === undefined || row.status !== 'active') return undefined;
    return definitionOf(row);
  }

  async definitions(query: { category?: string; q?: string; page: number; pageSize: number }): Promise<{
    items: LoadedDefinition[]; total: number;
  }> {
    const knex = await this.knex();
    const base = knex<DefinitionRow>('report_definitions').modify((builder) => {
      if (query.category !== undefined) void builder.where('category', query.category);
      if (query.q !== undefined && query.q !== '') void builder.whereILike('key', `%${query.q}%`);
    }).where({ status: 'active' });
    const countRow = await base.clone().clear('select').count('* as count').first() as
      | { count?: string | number } | undefined;
    const rows = await base.clone().orderBy('key').offset((query.page - 1) * query.pageSize)
      .limit(query.pageSize) as DefinitionRow[];
    return { items: rows.map(definitionOf), total: num(countRow?.count) };
  }

  /** 入口动作之外再按 baseActions 二次判定：任一个放行即可。 */
  async assertBase(definition: LoadedDefinition, allows: ActionChecker): Promise<void> {
    const decisions = await Promise.all(definition.baseActions.map((action) => allows(action)));
    if (!decisions.some((allowed) => allowed)) throw new ReportRuleError('report-forbidden');
  }

  /** 请求字段名一律来自定义白名单；列是否在服务端裁掉由动作决定。 */
  validate(definition: LoadedDefinition, input: RunReportInput): void {
    const dimensions = input.dimensions ?? definition.dimensions;
    const measures = input.measures ?? definition.measures;
    const invalid = [
      ...Object.keys(input.filters).filter((key) => !definition.dimensions.includes(key)),
      ...dimensions.filter((key) => !definition.dimensions.includes(key)),
      ...measures.filter((key) => !definition.measures.includes(key)),
    ];
    if (invalid.length > 0) throw new ReportRuleError('field-invalid', invalid.join(','));
    for (const value of Object.values(input.filters)) {
      const primitive = value === null || ['string', 'number', 'boolean'].includes(typeof value);
      const array = Array.isArray(value) && value.every((one) => typeof one === 'string');
      if (!primitive && !array && !isDateRange(value)) throw new ReportRuleError('field-invalid');
    }
    if (!Number.isInteger(input.page) || input.page < 1 ||
        !Number.isInteger(input.pageSize) || input.pageSize < 1 || input.pageSize > 100) {
      throw new ReportRuleError('page-invalid');
    }
  }

  async columnsFor(
    definition: LoadedDefinition,
    dimensions: readonly string[],
    measures: readonly string[],
    allows: ActionChecker,
  ): Promise<readonly ReportColumn[]> {
    const requested = new Set([...dimensions, ...measures]);
    const kept: ReportColumn[] = [];
    for (const column of definition.columns) {
      if (column.extra !== true && !requested.has(column.key)) continue;
      if (column.requiredActions !== undefined) {
        const checks = await Promise.all(column.requiredActions.map((action) => allows(action)));
        if (!checks.every(Boolean)) continue;
      }
      kept.push(column);
    }
    return kept;
  }

  /** run 与 export 共用的取数与裁列代码；ref 列另给 `${key}Raw`，不出现在 columns 里。 */
  async table(
    definition: LoadedDefinition,
    input: RunReportInput,
    allows: ActionChecker,
    /** 按本人范围取数的源需要它；不传时源按无范围限制处理（引擎的单元测试）。 */
    actorId?: string,
  ): Promise<{ columns: readonly ReportColumn[]; rows: readonly Record<string, string | number | null>[] }> {
    this.validate(definition, input);
    await assertFilterRead(definition, input.filters, allows);
    const dimensions = input.dimensions ?? definition.dimensions;
    const measures = input.measures ?? definition.measures;
    const columns = await this.columnsFor(definition, dimensions, measures, allows);
    const source = this.sources[definition.source];
    if (source === undefined) throw new ReportRuleError('export-failed', `unknown source ${definition.source}`);
    const sourceRows = (await source({
      definition,
      filters: input.filters,
      allows,
      ...(actorId === undefined ? {} : { actorId }),
    }))
      .filter((row) => matches(definition, input.filters, row));
    const grouped = new Map<string, SourceRow>();
    const needsAvg = measures.includes('avgPrice');
    const needsOrderCount = measures.includes('orderCount');
    const weightedRates: {
      measure: string;
      strategy: Extract<RateStrategy, { kind: 'weighted' | 'weightedPercent' }>;
    }[] = [];
    const attributeRates: string[] = [];
    for (const measure of measures) {
      const strategy = RATE_MEASURES[measure];
      if (strategy?.kind === 'weighted' || strategy?.kind === 'weightedPercent')
        weightedRates.push({ measure, strategy });
      else if (strategy?.kind === 'attribute') attributeRates.push(measure);
    }
    const countFields = [...new Set(weightedRates.flatMap(({ strategy }) =>
      [strategy.numerator, ...strategy.denominator]))];
    const mixedRatesByGroup = new Map<string, Set<string>>();
    const missingCountRatesByGroup = new Map<string, Set<string>>();
    const groupSizes = new Map<string, number>();
    const orderIdsByGroup = new Map<string, Set<string>>();
    for (const row of sourceRows) {
      const key = dimensions.map((dimension) => String(row[dimension] ?? '')).join('\u0000');
      groupSizes.set(key, (groupSizes.get(key) ?? 0) + 1);
      for (const { measure, strategy } of weightedRates) {
        // 任意一行缺分子或分母，这一组就算不出可信的加权率。
        if (![strategy.numerator, ...strategy.denominator].every((field) => field in row)) {
          const missing = missingCountRatesByGroup.get(key) ?? new Set<string>();
          missing.add(measure);
          missingCountRatesByGroup.set(key, missing);
        }
      }
      if (needsOrderCount && row.orderId !== undefined && row.orderId !== null) {
        const seen = orderIdsByGroup.get(key) ?? new Set<string>();
        seen.add(String(row.orderId));
        orderIdsByGroup.set(key, seen);
      }
      const current = grouped.get(key);
      if (current === undefined) {
        grouped.set(key, { ...row });
        continue;
      }
      for (const measure of measures) {
        // 比率不走相加：加权另算，first / attribute 保留第一行的值。
        if (RATE_MEASURES[measure] !== undefined) continue;
        current[measure] = num(current[measure]) + num(row[measure]);
      }
      // 比率的原始计数与均价基数一样：即使没被请求也要累加。
      for (const field of countFields) {
        if (field in current || field in row) {
          current[field] = num(current[field]) + num(row[field]);
        }
      }
      for (const measure of attributeRates) {
        if (String(current[measure]) !== String(row[measure])) {
          const mixed = mixedRatesByGroup.get(key) ?? new Set<string>();
          mixed.add(measure);
          mixedRatesByGroup.set(key, mixed);
        }
      }
      // 均价的两项基数即使没被请求也要累加，否则会拿第一行的数量与金额算。
      if (needsAvg) {
        if (!measures.includes('amount')) current.amount = num(current.amount) + num(row.amount);
        if (!measures.includes('qty')) current.qty = num(current.qty) + num(row.qty);
      }
    }
    // 比率按集中定义收口：缺原始计数的多行分组宁可给 null（界面「—」），也不拿第一行的率冒充整组。
    for (const [key, row] of grouped) {
      const missing = missingCountRatesByGroup.get(key) ?? new Set<string>();
      for (const { measure, strategy } of weightedRates) {
        // 只有一行时第一行的率就是它自己，不算冒充；多行且源没给计数才算不出来。
        if (missing.has(measure)) {
          if ((groupSizes.get(key) ?? 0) > 1) row[measure] = null;
          continue;
        }
        const denominator = strategy.denominator.reduce((sum, field) => sum + num(row[field]), 0);
        if (denominator === 0) {
          row[measure] = null;
          continue;
        }
        const ratio = num(row[strategy.numerator]) / denominator;
        row[measure] = strategy.kind === 'weightedPercent'
          ? Math.round(ratio * 10_000) / 100
          : Math.round(ratio * 10_000) / 10_000;
      }
      for (const measure of mixedRatesByGroup.get(key) ?? []) row[measure] = null;
    }
    // 次数按订单去重：同一订单同一物品多行只算一次。
    if (needsOrderCount) {
      for (const [key, row] of grouped) {
        row.orderCount = orderIdsByGroup.get(key)?.size ?? 0;
      }
    }
    // 加权均价：分组后按 sum(amount) / sum(qty) 算，不是逐行单价的算术平均。
    if (measures.includes('avgPrice')) {
      for (const row of grouped.values()) {
        const quantity = num(row.qty);
        row.avgPrice = quantity === 0 ? null : Math.round((num(row.amount) / quantity) * 100) / 100;
      }
    }
    const keptKeys = columns.map((column) => column.key);
    const projected = [...grouped.values()].map((row) =>
      Object.fromEntries(keptKeys.map((key): [string, string | number | null] => {
        const value = row[key] ?? null;
        return [key, typeof value === 'boolean' ? String(value) : value];
      })));
    const rows = await resolveRefCells(await this.knex(), columns, projected);
    return { columns, rows };
  }

  async run(
    definition: LoadedDefinition,
    input: RunReportInput,
    allows: ActionChecker,
    log?: ReportLogCall,
  ): Promise<ReportResult> {
    // 留痕里已经有发起人；按本人范围取数的源（员工目标）用它，不用再传一遍。
    const { columns, rows } = await this.table(
      definition,
      input,
      allows,
      log?.actor.actorId,
    );
    if (log !== undefined) {
      await this.recordActivity(log, 'run', definition.key, {
        changed: [{ field: 'reportKey', after: definition.key }],
      });
    }
    const start = (input.page - 1) * input.pageSize;
    return {
      columns,
      items: rows.slice(start, start + input.pageSize),
      total: rows.length,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  private async writeLog(
    knex: Knex, call: ReportLogCall, action: string, docId: string,
    changeSummary: ChangeSummary | null,
  ): Promise<void> {
    await recordOperation(knex, call.actor, {
      docType: 'reports', docId, docNo: null,
      action, changeSummary,
      requestId: call.requestId,
      whitelist: REPORT_WHITELIST,
      sensitiveFields: [],
    });
  }

  /** 运行本身不写业务表，单独用一个事务把留痕落下去。 */
  async recordActivity(
    call: ReportLogCall, action: string, docId: string, changeSummary: ChangeSummary,
  ): Promise<void> {
    await this.services.database.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      await this.writeLog(knex, call, action, docId, changeSummary);
    });
  }

  async favorites(userId: string): Promise<readonly ReportBrief[]> {
    const knex = await this.knex();
    const rows = await knex<FavoriteRow>('report_favorites')
      .select('report_key').where({ user_id: userId }).orderBy('created_at', 'desc');
    const keys = rows.map((row) => row.report_key);
    if (keys.length === 0) return [];
    const definitions = await knex<DefinitionRow>('report_definitions').whereIn('key', keys);
    return definitions.map((row) => ({
      key: row.key, titleKey: row.title_key, category: row.category,
    }));
  }

  async favorite(userId: string, key: string, log?: ReportLogCall): Promise<void> {
    const definition = await this.definition(key);
    if (definition === undefined) throw new ReportRuleError('report-not-found');
    await this.services.database.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      await knex('report_favorites').insert({
        id: randomUUID(), user_id: userId, report_key: key, created_at: new Date(),
      }).onConflict(['user_id', 'report_key']).ignore();
      if (log !== undefined) {
        await this.writeLog(knex, log, 'favorite', key, {
          changed: [{ field: 'favorite', after: true }],
        });
      }
    });
  }

  async unfavorite(userId: string, key: string, log?: ReportLogCall): Promise<void> {
    await this.services.database.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      await knex('report_favorites').where({ user_id: userId, report_key: key }).delete();
      if (log !== undefined) {
        await this.writeLog(knex, log, 'unfavorite', key, {
          changed: [{ field: 'favorite', after: false }],
        });
      }
    });
  }

  /** 只追加：筛选值不入库，只留摘要与行数；事务由调用方包住 CSV 生成。 */
  async insertTrace(
    transaction: DatabaseConnection, trace: ExportTraceInput, log?: ReportLogCall,
  ): Promise<void> {
    const knex = await transaction.client<Knex>();
    await knex('report_export_traces').insert({
      id: randomUUID(), user_id: trace.userId, report_key: trace.reportKey,
      at: trace.at, format: 'csv', filters_hash: trace.filtersHash, row_count: trace.rowCount,
    });
    if (log !== undefined) {
      // 与 R-078 留痕同一事务：两张表都记，不合并。
      await this.writeLog(knex, log, 'export', trace.reportKey, {
        changed: [{ field: 'rowCount', after: trace.rowCount }],
      });
    }
  }

  async traces(query: {
    from?: string; to?: string; reportKey?: string; userId?: string;
    page: number; pageSize: number;
  }, actor: string, unrestricted: boolean): Promise<{ items: readonly ExportTrace[]; total: number }> {
    const knex = await this.knex();
    const base = knex<TraceRow>('report_export_traces as trace')
      .leftJoin('user', 'user.id', 'trace.user_id')
      .select(
        'trace.id', 'trace.user_id as userId', 'trace.report_key as reportKey',
        'trace.at', 'trace.format', 'trace.filters_hash as filtersHash',
        'trace.row_count as rowCount', 'user.name as userName',
      )
      .modify((builder) => {
        // 普通角色即使传了别人的 userId 也只回自己的；root 不带 userId 时看全部。
        if (!unrestricted) void builder.where('trace.user_id', actor);
        else if (query.userId !== undefined) void builder.where('trace.user_id', query.userId);
        if (query.reportKey !== undefined) void builder.where('trace.report_key', query.reportKey);
        if (query.from !== undefined) void builder.where('trace.at', '>=', `${query.from}T00:00:00+08:00`);
        if (query.to !== undefined) void builder.where('trace.at', '<=', `${query.to}T23:59:59.999+08:00`);
      });
    const countRow = await base.clone().clear('select').count('* as count').first() as
      | { count?: string | number } | undefined;
    const rows = await base.clone().orderBy('trace.at', 'desc')
      .offset((query.page - 1) * query.pageSize).limit(query.pageSize) as TraceViewRow[];
    return {
      items: rows.map((row) => ({
        id: row.id, userId: row.userId, reportKey: row.reportKey,
        at: row.at instanceof Date ? row.at.toISOString() : String(row.at), format: 'csv' as const, filtersHash: row.filtersHash,
        rowCount: num(row.rowCount),
        user: { userId: row.userId, name: row.userName ?? '' },
      })),
      total: num(countRow?.count),
    };
  }
}

export const reportEngineToken: ServiceToken<DatabaseReportEngine> =
  createServiceToken<DatabaseReportEngine>('app/report-engine');

export default class ReportEngineProvider extends ServiceProvider<Application> {
  public readonly name = 'app.report-engine';

  public override register(): void {
    this.app.container.singleton(reportEngineToken, () => {
      const engine = new DatabaseReportEngine({
        database: this.app.container.resolve(databaseManagerToken),
        orderReader: this.app.container.resolve(orderReaderToken),
        stockReader: this.app.container.resolve(stockReaderToken),
        stockReports: this.app.container.resolve(stockReportsToken),
        financeReader: this.app.container.resolve(financeReaderToken),
        reconciliationReader: this.app.container.resolve(reconciliationReaderToken),
        orderLedger: this.app.container.resolve(orderLedgerToken),
        returnsReader: this.app.container.resolve(returnsReaderToken),
        inspectionReader: this.app.container.resolve(inspectionReaderToken),
        quotationReader: this.app.container.resolve(quotationReaderToken),
        salesGoals: this.app.container.resolve(salesGoalServiceToken),
      });
      // 定义随种子入库；已有环境由升级命令补齐，运行时以代码常量为兜底。
      return engine;
    });
  }
}

export { REPORT_DEFINITIONS };
