/**
 * R-091 看板页面片：形状与服务端 `server/routes/production-dashboard-schemas.ts` 对齐。
 * 服务端给的比例是 0–1 的小数，页面只负责按本地语言显示成百分比。
 */

export const DASHBOARD_DIMENSIONS = [
  'workCenter',
  'operation',
  'shift',
  'item',
] as const;
export type DashboardDimension = (typeof DASHBOARD_DIMENSIONS)[number];

export const WORK_ORDER_STATUSES = [
  'issued',
  'online',
  'completed',
  'closed',
] as const;
export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];

/** 服务端四个规则码；页面按码给引导，不把后端原文抛给用户。 */
export const DASHBOARD_RULE_REASONS = [
  'PROD_DASH_DIMENSION_INVALID',
  'PROD_DASH_RANGE_INVALID',
  'PROD_DASH_PAGE_INVALID',
  'PROD_DASH_FORBIDDEN',
] as const;
export type DashboardRuleReason = (typeof DASHBOARD_RULE_REASONS)[number];

export interface ProductBrief {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}

export interface BoardRow {
  readonly workOrderId: string;
  readonly docNo: string;
  readonly product: ProductBrief;
  readonly salesOrderNo: string | null;
  readonly status: string;
  readonly planQty: number;
  readonly goodQty: number;
  readonly badQty: number;
  readonly progressPct: number;
  readonly workCenterName: string | null;
}

export interface BoardTotals {
  readonly planQty: number;
  readonly goodQty: number;
  readonly badQty: number;
  readonly orders: number;
}

export interface BoardList {
  readonly items: readonly BoardRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  /** 服务端目前还没给这个键；给了就优先用服务端的全量口径。 */
  readonly totals?: BoardTotals;
}

export interface StatRow {
  readonly key: string;
  readonly label: string;
  readonly outputQty: number;
  readonly goodQty: number;
  readonly badQty: number;
  readonly goodRate: number;
  readonly hours: number;
}

export interface StatList {
  readonly items: readonly StatRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/** 空值不进查询串；分页总带默认值，便于刷新与分享 URL。 */
export function searchOf(
  values: Readonly<Record<string, string | number | undefined>>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === '') continue;
    search.set(key, String(value));
  }
  return search.toString();
}

/** 服务端没给 totals 时的回退：只按当前页的行汇总，并在界面上标明范围。 */
export function totalsOf(items: readonly BoardRow[]): BoardTotals {
  return {
    planQty: items.reduce((sum, item) => sum + item.planQty, 0),
    goodQty: items.reduce((sum, item) => sum + item.goodQty, 0),
    badQty: items.reduce((sum, item) => sum + item.badQty, 0),
    orders: items.length,
  };
}

/** 数量沿用项目的整数/小数写法：不补零，最多保留服务端给的小数位。 */
export function qtyText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(
    value,
  );
}

/** 工时两位小数。 */
export function hoursText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** 0–1 的小数按百分比显示，保留一位小数。 */
export function percentText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(value);
}
