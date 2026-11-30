/**
 * R-101 列表搜索、筛选与移动端密度打样页的模型：样例数据、模糊匹配、区间与 URL 契约。
 *
 * 这里的数据全部是编造的（`（样例）` 后缀、演示·姓名），不含真实客户、真实人名、电话与邮箱。
 * 搜索与筛选都在页面内执行，不调任何真实端点；真实端点的契约写在 `wiki/项目决策/需求/需求设计/R-101.md`。
 */

export type SampleView = 'orders' | 'stock';
export type SampleMode = 'sample' | 'current';
export type SortOrder = 'asc' | 'desc';

export type OrderStatus =
  'draft' | 'ordered' | 'partial' | 'received' | 'cancelled';

export const ORDER_STATUSES: readonly OrderStatus[] = [
  'draft',
  'ordered',
  'partial',
  'received',
  'cancelled',
];

export interface Supplier {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface Item {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string;
  readonly unit: string;
}

export interface Warehouse {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface Person {
  readonly id: string;
  readonly name: string;
}

export interface OrderRow {
  readonly id: string;
  readonly orderNo: string;
  readonly orderDate: string;
  /** 空串表示还没定交期：卡片上不占位。 */
  readonly latestDeliveryDate: string;
  readonly supplierId: string;
  readonly supplierCode: string;
  readonly supplierName: string;
  readonly projectCode: string;
  readonly projectLabel: string;
  readonly status: OrderStatus;
  readonly remark: string;
  /** 原始数字字符串，两位小数。 */
  readonly amount: string;
  readonly handlerUserId: string;
  readonly handlerName: string;
  readonly itemNames: string;
  readonly itemCodes: string;
}

export interface StockRow {
  readonly id: string;
  readonly itemId: string;
  readonly itemCode: string;
  readonly itemName: string;
  readonly spec: string;
  readonly unit: string;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly batchNo: string;
  /** 原始数字字符串，四位小数。 */
  readonly quantity: string;
  readonly updatedAt: string;
}

export const SUPPLIERS: readonly Supplier[] = [
  { id: 'sup-1', code: 'GYS-001', name: '华东精工材料（样例）' },
  { id: 'sup-2', code: 'GYS-002', name: '华东精工材料二部（样例）' },
  { id: 'sup-3', code: 'GYS-003', name: '北岭金属制品（样例）' },
  { id: 'sup-4', code: 'GYS-004', name: '北岭金属制品厂（样例）' },
  { id: 'sup-5', code: 'GYS-005', name: '南汇电子元件（样例）' },
  { id: 'sup-6', code: 'GYS-006', name: '西川紧固件（样例）' },
];

export const ITEMS: readonly Item[] = [
  {
    id: 'itm-1',
    code: 'R074-RM-001',
    name: '冷轧钢板',
    spec: '1.0mm',
    unit: '张',
  },
  {
    id: 'itm-2',
    code: 'R074-RM-002',
    name: '冷轧钢板（精整）',
    spec: '1.2mm',
    unit: '张',
  },
  {
    id: 'itm-3',
    code: 'R074-RM-011',
    name: '热轧钢板',
    spec: '3.0mm',
    unit: '张',
  },
  {
    id: 'itm-4',
    code: 'R074-EL-001',
    name: '接近传感器',
    spec: 'M12',
    unit: '只',
  },
  {
    id: 'itm-5',
    code: 'R074-EL-002',
    name: '接近传感器（耐高温）',
    spec: 'M18',
    unit: '只',
  },
  {
    id: 'itm-6',
    code: 'R074-HY-001',
    name: '六角螺栓 M8',
    spec: 'M8×20',
    unit: '个',
  },
  {
    id: 'itm-7',
    code: 'R074-HY-002',
    name: '六角螺栓 M8×30',
    spec: 'M8×30',
    unit: '个',
  },
  {
    id: 'itm-8',
    code: 'abc-123',
    name: '小型 液压机',
    spec: '5T',
    unit: '台',
  },
];

export const WAREHOUSES: readonly Warehouse[] = [
  { id: 'wh-1', code: 'CK-01', name: '原料仓（样例）' },
  { id: 'wh-2', code: 'CK-02', name: '成品仓（样例）' },
  { id: 'wh-3', code: 'CK-03', name: '备件仓（样例）' },
];

export const PEOPLE: readonly Person[] = [
  { id: 'usr-1', name: '演示·采购甲' },
  { id: 'usr-2', name: '演示·采购乙' },
  { id: 'usr-3', name: '演示·计划甲' },
  { id: 'usr-4', name: '演示·仓管甲' },
];

const PROJECTS: readonly { code: string; label: string }[] = [
  { code: 'PRJ-A', label: '示范项目甲' },
  { code: 'PRJ-B', label: '示范项目乙' },
  { code: 'PRJ-C', label: '示范项目丙' },
];

const STATUS_CYCLE: readonly OrderStatus[] = [
  'draft',
  'ordered',
  'partial',
  'received',
  'cancelled',
  'ordered',
  'partial',
  'received',
];

const REMARKS: readonly string[] = [
  '',
  '加急',
  '需分批发货',
  '按合同验收',
  '',
  '到货前先送检',
];

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/** 日期加减按 UTC 计算，避免本机时区把「2026-11-01」算成前一天。 */
function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(
    Date.UTC(year ?? 1970, (month ?? 1) - 1, (day ?? 1) + days),
  );
  return value.toISOString().slice(0, 10);
}

/** 48 张采购订单：单号同前缀、日期跨 12 天、状态循环、名称里有近似对。 */
export const SAMPLE_ORDERS: readonly OrderRow[] = Array.from(
  { length: 48 },
  (_, index) => {
    const day = 1 + Math.floor(index / 4);
    const orderDate = `2026-11-${pad(day, 2)}`;
    const supplier = SUPPLIERS[index % SUPPLIERS.length];
    const primary = ITEMS[index % ITEMS.length];
    const secondary = ITEMS[(index + 3) % ITEMS.length];
    const both = index % 7 === 0;
    const project = PROJECTS[index % PROJECTS.length];
    const person = PEOPLE[index % PEOPLE.length];
    const status = STATUS_CYCLE[index % STATUS_CYCLE.length];
    const remark = REMARKS[index % REMARKS.length];
    return {
      id: `order-${index + 1}`,
      orderNo: `CG-202611${pad(day, 2)}-${pad((index % 4) + 1, 4)}`,
      orderDate,
      // 每五张有一张没定交期：卡片上这个字段整格不出现。
      latestDeliveryDate: index % 5 === 0 ? '' : addDays(orderDate, 5),
      supplierId: supplier.id,
      supplierCode: supplier.code,
      supplierName: supplier.name,
      projectCode: index % 6 === 0 ? '' : project.code,
      projectLabel: index % 6 === 0 ? '' : project.label,
      status,
      remark,
      amount: (1280 + index * 137.25).toFixed(2),
      handlerUserId: person.id,
      handlerName: person.name,
      itemNames: both ? `${primary.name} / ${secondary.name}` : primary.name,
      itemCodes: both ? `${primary.code} / ${secondary.code}` : primary.code,
    };
  },
);

/** 20 行现存量：每行都有批次，批次同前缀；名称里有只差一两个字的近似对。 */
export const SAMPLE_STOCK: readonly StockRow[] = Array.from(
  { length: 20 },
  (_, index) => {
    const item = ITEMS[index % ITEMS.length];
    const warehouse = WAREHOUSES[index % WAREHOUSES.length];
    return {
      id: `stock-${index + 1}`,
      itemId: item.id,
      itemCode: item.code,
      itemName: item.name,
      // 每五行有一行没有规格：卡片上这一格不占位。
      spec: index % 5 === 0 ? '' : item.spec,
      unit: item.unit,
      warehouseId: warehouse.id,
      warehouseCode: warehouse.code,
      warehouseName: warehouse.name,
      batchNo: `PC-2026-${pad(1101 + (index % 10), 4)}`,
      quantity: (12 + index * 3.5).toFixed(4),
      updatedAt: `2026-11-${pad(10 + (index % 15), 2)}`,
    };
  },
);

export const ORDER_SEARCH_COLUMNS = [
  'orderNo',
  'supplierName',
  'remark',
  'itemNames',
  'itemCodes',
] as const;

export const STOCK_SEARCH_COLUMNS = [
  'itemCode',
  'itemName',
  'spec',
  'batchNo',
  'warehouseName',
] as const;

/** 「现状」模式复刻现在的主线行为：订单只搜单号 / 备注 / 供应商，现存量只搜批次。 */
export const CURRENT_ORDER_SEARCH_COLUMNS = [
  'orderNo',
  'remark',
  'supplierName',
] as const;

export const CURRENT_STOCK_SEARCH_COLUMNS = ['batchNo'] as const;

export const ORDER_SORT_COLUMNS = [
  'orderNo',
  'orderDate',
  'latestDeliveryDate',
  'amount',
  'status',
] as const;

export const STOCK_SORT_COLUMNS = [
  'itemCode',
  'itemName',
  'quantity',
  'updatedAt',
] as const;

export const DEFAULT_PAGE_SIZE = 20;
export const PAGE_SIZE_OPTIONS = [10, 20, 50] as const;

export interface SampleQuery {
  readonly view: SampleView;
  readonly mode: SampleMode;
  readonly q: string;
  readonly status: readonly OrderStatus[];
  /** 第二版：档案字段可多选，空数组 = 全部；URL 里是逗号分隔的 id。 */
  readonly supplierIds: readonly string[];
  readonly itemIds: readonly string[];
  readonly warehouseIds: readonly string[];
  readonly handlerUserIds: readonly string[];
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly amountMin: string;
  readonly amountMax: string;
  readonly qtyMin: string;
  readonly qtyMax: string;
  readonly hasBatch: boolean;
  readonly page: number;
  readonly pageSize: number;
  readonly sort: string;
  readonly order: SortOrder;
}

/** 一个「预设场景」：点一下把一组条件一起填上。 */
export interface FilterPreset {
  readonly id: string;
  /** 词条键后缀：`presets.<labelKey>.label`。 */
  readonly labelKey: string;
  readonly patch: Partial<SampleQuery>;
}

/** 采购订单的三个预设场景：状态多选 + 档案多选 + 日期区间 + 金额区间各至少出现一次。 */
export const ORDER_PRESETS: readonly FilterPreset[] = [
  {
    id: 'partial-two-suppliers',
    labelKey: 'partialTwoSuppliers',
    patch: {
      status: ['partial'],
      supplierIds: ['sup-1', 'sup-2'],
      dateFrom: '2026-11-05',
      dateTo: '2026-11-12',
    },
  },
  {
    id: 'cancelled-over-5000',
    labelKey: 'cancelledOver5000',
    patch: {
      status: ['cancelled'],
      amountMin: '5000',
    },
  },
  {
    id: 'buyer-ordered-this-week',
    labelKey: 'buyerOrderedThisWeek',
    patch: {
      status: ['ordered'],
      handlerUserIds: ['usr-2'],
      dateFrom: '2026-11-09',
      dateTo: '2026-11-12',
    },
  },
];

/** 预设的条件并进当前查询：先清空全部条件与搜索词，再套用这一组，页码回到 1。 */
export function applyPreset(
  query: SampleQuery,
  preset: FilterPreset,
): SampleQuery {
  return {
    ...query,
    view: 'orders',
    q: '',
    status: [],
    supplierIds: [],
    itemIds: [],
    warehouseIds: [],
    handlerUserIds: [],
    dateFrom: '',
    dateTo: '',
    amountMin: '',
    amountMax: '',
    qtyMin: '',
    qtyMax: '',
    hasBatch: false,
    page: 1,
    ...preset.patch,
  };
}

/** 当前条件是否正好是某个预设（用来在手机 chip 行里高亮选中项并显示等价说明）。 */
const PRESET_CONDITION_KEYS = [
  'q',
  'status',
  'supplierIds',
  'itemIds',
  'warehouseIds',
  'handlerUserIds',
  'dateFrom',
  'dateTo',
  'amountMin',
  'amountMax',
  'qtyMin',
  'qtyMax',
  'hasBatch',
] as const satisfies readonly (keyof SampleQuery)[];

export function presetMatches(
  query: SampleQuery,
  preset: FilterPreset,
): boolean {
  const expected = applyPreset(query, preset);
  return PRESET_CONDITION_KEYS.every(
    (key) => JSON.stringify(query[key]) === JSON.stringify(expected[key]),
  );
}

export function defaultSort(view: SampleView): string {
  return view === 'orders' ? 'orderDate' : 'itemCode';
}

export function defaultOrder(view: SampleView): SortOrder {
  return view === 'orders' ? 'desc' : 'asc';
}

function sortColumns(view: SampleView): readonly string[] {
  return view === 'orders' ? ORDER_SORT_COLUMNS : STOCK_SORT_COLUMNS;
}

/** 搜索词切成词：trim 后按连续空白（含全角空格）分开，统一小写。 */
export function splitTerms(query: string): string[] {
  return query
    .trim()
    .split(/[\s\u3000]+/u)
    .filter(Boolean)
    .map((term) => term.toLowerCase());
}

/**
 * 打样语义：每个词在任一搜索列里做包含匹配，多个词同时满足。
 * `values` 与 `columns` 一一对应；空值按空串处理。
 */
export function matchQuery(
  columns: readonly string[],
  values: Readonly<Record<string, string | undefined>>,
  query: string,
): boolean {
  const terms = splitTerms(query);
  if (terms.length === 0) return true;
  return terms.every((term) =>
    columns.some((column) =>
      (values[column] ?? '').toLowerCase().includes(term),
    ),
  );
}

/** 「现状」语义：整串（trim 后）作为一个子串，不切词。 */
export function matchCurrentQuery(
  columns: readonly string[],
  values: Readonly<Record<string, string | undefined>>,
  query: string,
): boolean {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  return columns.some((column) =>
    (values[column] ?? '').toLowerCase().includes(term),
  );
}

export function highlightTerms(query: string): readonly string[] {
  return [...splitTerms(query)].sort(
    (left, right) => right.length - left.length,
  );
}

export interface HighlightSegment {
  readonly text: string;
  readonly match: boolean;
  /** 片段在原文里的起点；React 列表用它当稳定的 key。 */
  readonly start: number;
}

/** 把文本按命中词切成片段；大小写不敏感，较长的词优先。 */
export function highlightSegments(
  text: string,
  terms: readonly string[],
): readonly HighlightSegment[] {
  if (terms.length === 0 || text === '') {
    return text === '' ? [] : [{ text, match: false, start: 0 }];
  }
  const lower = text.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let hitIndex = -1;
    let hitLength = 0;
    for (const term of terms) {
      if (term.length === 0) continue;
      const found = lower.indexOf(term, cursor);
      if (found === -1) continue;
      if (hitIndex === -1 || found < hitIndex) {
        hitIndex = found;
        hitLength = term.length;
      } else if (found === hitIndex && term.length > hitLength) {
        hitLength = term.length;
      }
    }
    if (hitIndex === -1) {
      segments.push({
        text: text.slice(cursor),
        match: false,
        start: cursor,
      });
      break;
    }
    if (hitIndex > cursor) {
      segments.push({
        text: text.slice(cursor, hitIndex),
        match: false,
        start: cursor,
      });
    }
    segments.push({
      text: text.slice(hitIndex, hitIndex + hitLength),
      match: true,
      start: hitIndex,
    });
    cursor = hitIndex + hitLength;
  }
  return segments;
}

export function parseBound(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

/** 区间：起止都含端点；空的一端就是单边；两端都空是全部。 */
export function inRange(
  value: string | number,
  min: string,
  max: string,
): boolean {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return false;
  const lower = parseBound(min);
  const upper = parseBound(max);
  if (lower !== undefined && numeric < lower) return false;
  if (upper !== undefined && numeric > upper) return false;
  return true;
}

/** 本地日历日区间：起止都含端点；某一端为空就是单边；行里没有日期则不命中任何有端的区间。 */
export function inDayRange(day: string, from: string, to: string): boolean {
  if (!from && !to) return true;
  if (!day) return false;
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

export function filterOrders(
  rows: readonly OrderRow[],
  query: SampleQuery,
): readonly OrderRow[] {
  const columns =
    query.mode === 'sample'
      ? ORDER_SEARCH_COLUMNS
      : CURRENT_ORDER_SEARCH_COLUMNS;
  const matches = query.mode === 'sample' ? matchQuery : matchCurrentQuery;
  return rows.filter((row) => {
    if (
      !matches(
        columns,
        {
          orderNo: row.orderNo,
          supplierName: row.supplierName,
          remark: row.remark,
          itemNames: row.itemNames,
          itemCodes: row.itemCodes,
        },
        query.q,
      )
    ) {
      return false;
    }
    if (query.status.length > 0 && !query.status.includes(row.status)) {
      return false;
    }
    if (
      query.supplierIds.length > 0 &&
      !query.supplierIds.includes(row.supplierId)
    ) {
      return false;
    }
    if (
      query.handlerUserIds.length > 0 &&
      !query.handlerUserIds.includes(row.handlerUserId)
    ) {
      return false;
    }
    if (!inDayRange(row.orderDate, query.dateFrom, query.dateTo)) return false;
    if (!inRange(row.amount, query.amountMin, query.amountMax)) return false;
    return true;
  });
}

export function filterStock(
  rows: readonly StockRow[],
  query: SampleQuery,
): readonly StockRow[] {
  const columns =
    query.mode === 'sample'
      ? STOCK_SEARCH_COLUMNS
      : CURRENT_STOCK_SEARCH_COLUMNS;
  const matches = query.mode === 'sample' ? matchQuery : matchCurrentQuery;
  return rows.filter((row) => {
    if (
      !matches(
        columns,
        {
          itemCode: row.itemCode,
          itemName: row.itemName,
          spec: row.spec,
          batchNo: row.batchNo,
          warehouseName: row.warehouseName,
        },
        query.q,
      )
    ) {
      return false;
    }
    if (query.itemIds.length > 0 && !query.itemIds.includes(row.itemId)) {
      return false;
    }
    if (
      query.warehouseIds.length > 0 &&
      !query.warehouseIds.includes(row.warehouseId)
    ) {
      return false;
    }
    if (query.hasBatch && !row.batchNo) return false;
    if (!inDayRange(row.updatedAt, query.dateFrom, query.dateTo)) return false;
    if (!inRange(row.quantity, query.qtyMin, query.qtyMax)) return false;
    return true;
  });
}

function textOf(row: OrderRow | StockRow, key: string): string | number {
  const value = (row as unknown as Record<string, unknown>)[key];
  if (typeof value === 'number') return value;
  return typeof value === 'string' ? value : '';
}

export function sortRows<T extends OrderRow | StockRow>(
  rows: readonly T[],
  key: string,
  order: SortOrder,
): readonly T[] {
  const direction = order === 'desc' ? -1 : 1;
  return [...rows].sort((left, right) => {
    const a = textOf(left, key);
    const b = textOf(right, key);
    if (typeof a === 'number' && typeof b === 'number') {
      return (a - b) * direction;
    }
    const textA = String(a);
    const textB = String(b);
    return textA.localeCompare(textB, 'zh-CN') * direction;
  });
}

export function pageSlice<T>(
  rows: readonly T[],
  page: number,
  pageSize: number,
): readonly T[] {
  const start = Math.max(page - 1, 0) * pageSize;
  return rows.slice(start, start + pageSize);
}

export function formatDecimal(raw: string, precision: number): string {
  const value = Number(raw);
  if (!Number.isFinite(value)) return raw;
  return new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  }).format(value);
}

/** URL 里的多值 id：逗号分隔、去空白、去重；旧链接的单值键也认。 */
export function readIdList(
  params: URLSearchParams,
  key: string,
  legacyKey?: string,
): readonly string[] {
  const raw = params.get(key) ?? (legacyKey ? params.get(legacyKey) : null);
  if (raw === null) return [];
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const value = part.trim();
    if (value) seen.add(value);
  }
  return [...seen];
}

/** 多值 id 写回 URL；空数组不写（默认值不写进 URL）。 */
export function writeIdList(
  params: URLSearchParams,
  key: string,
  values: readonly string[],
): void {
  if (values.length > 0) params.set(key, values.join(','));
}

export function readSampleQuery(params: URLSearchParams): SampleQuery {
  const view: SampleView = params.get('view') === 'stock' ? 'stock' : 'orders';
  const allowedSorts = sortColumns(view);
  const requestedSort = params.get('sort') ?? '';
  const sort = allowedSorts.includes(requestedSort)
    ? requestedSort
    : defaultSort(view);
  const requestedOrder = params.get('order');
  const order: SortOrder =
    requestedOrder === 'asc' || requestedOrder === 'desc'
      ? requestedOrder
      : defaultOrder(view);
  const status = (params.get('status') ?? '')
    .split(',')
    .filter((value): value is OrderStatus =>
      (ORDER_STATUSES as readonly string[]).includes(value),
    );
  const page = Number(params.get('page'));
  const pageSize = Number(params.get('pageSize'));
  return {
    view,
    mode: params.get('mode') === 'current' ? 'current' : 'sample',
    q: params.get('q') ?? '',
    status,
    supplierIds: readIdList(params, 'supplierIds', 'supplierId'),
    itemIds: readIdList(params, 'itemIds', 'itemId'),
    warehouseIds: readIdList(params, 'warehouseIds', 'warehouseId'),
    handlerUserIds: readIdList(params, 'handlerUserIds', 'handlerUserId'),
    dateFrom: params.get('dateFrom') ?? '',
    dateTo: params.get('dateTo') ?? '',
    amountMin: params.get('amountMin') ?? '',
    amountMax: params.get('amountMax') ?? '',
    qtyMin: params.get('qtyMin') ?? '',
    qtyMax: params.get('qtyMax') ?? '',
    hasBatch: params.get('hasBatch') === 'true',
    page: Number.isInteger(page) && page > 0 ? page : 1,
    pageSize:
      Number.isInteger(pageSize) &&
      (PAGE_SIZE_OPTIONS as readonly number[]).includes(pageSize)
        ? pageSize
        : DEFAULT_PAGE_SIZE,
    sort,
    order,
  };
}

export function writeSampleQuery(query: SampleQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.view === 'stock') params.set('view', 'stock');
  if (query.mode === 'current') params.set('mode', 'current');
  if (query.q) params.set('q', query.q);
  if (query.status.length > 0) params.set('status', query.status.join(','));
  writeIdList(params, 'supplierIds', query.supplierIds);
  writeIdList(params, 'itemIds', query.itemIds);
  writeIdList(params, 'warehouseIds', query.warehouseIds);
  writeIdList(params, 'handlerUserIds', query.handlerUserIds);
  if (query.dateFrom) params.set('dateFrom', query.dateFrom);
  if (query.dateTo) params.set('dateTo', query.dateTo);
  if (query.amountMin) params.set('amountMin', query.amountMin);
  if (query.amountMax) params.set('amountMax', query.amountMax);
  if (query.qtyMin) params.set('qtyMin', query.qtyMin);
  if (query.qtyMax) params.set('qtyMax', query.qtyMax);
  if (query.hasBatch) params.set('hasBatch', 'true');
  if (query.page > 1) params.set('page', String(query.page));
  if (query.pageSize !== DEFAULT_PAGE_SIZE) {
    params.set('pageSize', String(query.pageSize));
  }
  if (query.sort !== defaultSort(query.view)) params.set('sort', query.sort);
  if (query.order !== defaultOrder(query.view)) {
    params.set('order', query.order);
  }
  return params;
}

/** 切视图时清掉上一张列表特有的条件与搜索词，只保留对比模式与每页行数。 */
export function switchView(query: SampleQuery, view: SampleView): SampleQuery {
  return {
    view,
    mode: query.mode,
    q: '',
    status: [],
    supplierIds: [],
    itemIds: [],
    warehouseIds: [],
    handlerUserIds: [],
    dateFrom: '',
    dateTo: '',
    amountMin: '',
    amountMax: '',
    qtyMin: '',
    qtyMax: '',
    hasBatch: false,
    page: 1,
    pageSize: query.pageSize,
    sort: defaultSort(view),
    order: defaultOrder(view),
  };
}
