import type { AuthorizationCheck } from '@nocobase/app-plugin-authorization/client';

import { ACTION_ICONS } from '#lib/action-icons';

import {
  ArrowLeftRight,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  Coins,
  FileCheck2,
  FileText,
  HandCoins,
  MessageSquareWarning,
  PackagePlus,
  ReceiptText,
  RotateCcw,
  ShieldCheck,
  ShoppingCart,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
  Truck,
  Wallet,
  type LucideIcon,
} from 'lucide-react';

/**
 * R-086 首页工作台：部件登记、角色默认与按账户覆盖。
 * 偏好只管显示；每一项的入口与部件内的数据仍走各自的授权判定。
 */
export type WidgetId =
  | 'quickActions'
  | 'financeStats'
  | 'myTasks'
  | 'deliveryReminders'
  | 'favoriteReports'
  | 'inventoryShortcuts'
  | 'reminderTabs'
  | 'calendar';

export type WidgetCondition = 'all' | 'unrestricted' | AuthorizationCheck;

export interface WidgetDefinition {
  readonly id: WidgetId;
  readonly titleKey: string;
  /** 显示条件。'all' 表示所有登录用户，仍需部件内的数据端点各自授权。 */
  readonly condition: WidgetCondition;
}

/** 库存快捷入口部件的显示条件；并入「常用操作」块显示时也用它核对一遍。 */
export const INVENTORY_SHORTCUTS_CONDITION: AuthorizationCheck = {
  resource: { type: 'page', id: 'stock' },
  action: 'access',
};

export const WIDGETS: readonly WidgetDefinition[] = [
  { id: 'quickActions', titleKey: 'dashboard.widgets.quickActions', condition: 'all' },
  // R-086 复刻补齐（RS-HOM-001）：统计卡显示条件是 all；部件里两张卡各自按
  // incomeRecords.view / expenses.view 显隐，两份都没有时整块不渲染、也不发请求。
  { id: 'financeStats', titleKey: 'dashboard.widgets.financeStats', condition: 'all' },
  { id: 'myTasks', titleKey: 'dashboard.widgets.myTasks', condition: 'all' },
  {
    id: 'deliveryReminders',
    titleKey: 'dashboard.widgets.deliveryReminders',
    // RS-HOM-008：外壳不能只看 salesOrders.ledgerView，否则只有采购授权的人
    // 连采购交付提醒都看不到。两块来源各自在部件内判 ledgerView，都没授权才不渲染。
    condition: 'all',
  },
  // R-078：报表入口动作是显示这道部件的前提；没设过常用的由部件自己留一句引导。
  {
    id: 'favoriteReports',
    titleKey: 'dashboard.widgets.favoriteReports',
    condition: { resource: { type: 'composite', id: 'reports' }, action: 'view' },
  },
  {
    id: 'inventoryShortcuts',
    titleKey: 'dashboard.widgets.inventoryShortcuts',
    condition: INVENTORY_SHORTCUTS_CONDITION,
  },
  // R-086 复刻补齐（RS-HOM-007）：八个提醒页签。显示条件只是外壳；每个页签的
  // 数据仍由服务端按各自资源的授权裁剪，没授权的来源回空数组、不泄露行数。
  {
    id: 'reminderTabs',
    titleKey: 'dashboard.widgets.reminderTabs',
    condition: 'all',
  },
  // RS-HOM-006 日程提醒月历：外壳对所有登录用户显示；交期与待办两份数据
  // 仍由 home/reminders 按各自资源的授权裁剪，没授权的来源回空数组。
  {
    id: 'calendar',
    titleKey: 'dashboard.widgets.calendar',
    condition: 'all',
  },
];

export const DEFAULT_ROLE = 'staff';

/** 角色可用的部件（调整面板的上限）；偏好只能从中取交集。 */
export const ROLE_WIDGETS: Readonly<Record<string, readonly WidgetId[]>> = {
  root: ['quickActions', 'financeStats', 'myTasks', 'deliveryReminders', 'favoriteReports', 'inventoryShortcuts', 'reminderTabs', 'calendar'],
  purchase: ['quickActions', 'financeStats', 'myTasks', 'deliveryReminders', 'favoriteReports', 'reminderTabs', 'calendar'],
  sales: ['quickActions', 'financeStats', 'myTasks', 'deliveryReminders', 'favoriteReports', 'reminderTabs', 'calendar'],
  warehouse: ['quickActions', 'financeStats', 'myTasks', 'deliveryReminders', 'favoriteReports', 'inventoryShortcuts', 'reminderTabs', 'calendar'],
  finance: ['quickActions', 'financeStats', 'myTasks', 'deliveryReminders', 'favoriteReports', 'reminderTabs', 'calendar'],
  planning: ['quickActions', 'financeStats', 'myTasks', 'deliveryReminders', 'favoriteReports', 'reminderTabs', 'calendar'],
  quality_inspector: ['quickActions', 'financeStats', 'myTasks', 'deliveryReminders', 'favoriteReports', 'reminderTabs', 'calendar'],
  quality_manager: ['quickActions', 'financeStats', 'myTasks', 'deliveryReminders', 'favoriteReports', 'reminderTabs', 'calendar'],
  staff: ['quickActions', 'financeStats', 'myTasks', 'deliveryReminders', 'favoriteReports', 'reminderTabs', 'calendar'],
};

/** 角色默认部件与顺序；没有登记的角色用普通员工的那一套。 */
export const ROLE_DEFAULTS: Readonly<Record<string, readonly WidgetId[]>> = {
  root: ['quickActions', 'financeStats', 'myTasks', 'deliveryReminders', 'favoriteReports', 'inventoryShortcuts', 'reminderTabs', 'calendar'],
  purchase: ['quickActions', 'deliveryReminders', 'myTasks', 'favoriteReports', 'reminderTabs', 'calendar'],
  sales: ['quickActions', 'deliveryReminders', 'myTasks', 'favoriteReports', 'reminderTabs', 'calendar'],
  warehouse: ['inventoryShortcuts', 'quickActions', 'deliveryReminders', 'myTasks', 'reminderTabs', 'calendar'],
  finance: ['quickActions', 'financeStats', 'deliveryReminders', 'myTasks', 'favoriteReports', 'reminderTabs', 'calendar'],
  planning: ['quickActions', 'myTasks', 'deliveryReminders', 'reminderTabs', 'calendar'],
  quality_inspector: ['quickActions', 'myTasks', 'deliveryReminders', 'reminderTabs', 'calendar'],
  quality_manager: ['quickActions', 'myTasks', 'deliveryReminders', 'reminderTabs', 'calendar'],
  staff: ['quickActions', 'myTasks', 'deliveryReminders', 'reminderTabs', 'calendar'],
};

/**
 * R-086 复刻补齐（RS-HOM-001）：统计卡的四个时间档。设计只定「可切时间范围」，
 * 档位取常用的本月 / 上月 / 本季 / 本年，起止都是本地时区的 YYYY-MM-DD。
 */
export type StatsPeriod = 'month' | 'lastMonth' | 'quarter' | 'year';

export const STATS_PERIODS: readonly StatsPeriod[] = [
  'month',
  'lastMonth',
  'quarter',
  'year',
];

const localDay = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;

export function statsPeriodRange(
  period: StatsPeriod,
  now: Date,
): { readonly from: string; readonly to: string } {
  const year = now.getFullYear();
  const month = now.getMonth();
  switch (period) {
    case 'month':
      return {
        from: localDay(new Date(year, month, 1)),
        to: localDay(new Date(year, month + 1, 0)),
      };
    case 'lastMonth':
      return {
        from: localDay(new Date(year, month - 1, 1)),
        to: localDay(new Date(year, month, 0)),
      };
    case 'quarter': {
      const firstMonth = Math.floor(month / 3) * 3;
      return {
        from: localDay(new Date(year, firstMonth, 1)),
        to: localDay(new Date(year, firstMonth + 3, 0)),
      };
    }
    case 'year':
      return {
        from: localDay(new Date(year, 0, 1)),
        to: localDay(new Date(year, 12, 0)),
      };
  }
}

export interface QuickAction {
  readonly id: string;
  readonly titleKey: string;
  readonly path: string;
  /** 快捷入口磁贴上的图标（lucide，R-093 第 2 节；同一语义全站用同一个）。 */
  readonly icon: LucideIcon;
  readonly requirement: AuthorizationCheck;
}

const page = (id: string) => ({ resource: { type: 'page', id }, action: 'access' }) as const;

/** 常用操作的角色默认入口；每一项显示前各自核对页面授权。图标按 R-093 的图标表定。 */
export const QUICK_ACTIONS: Readonly<Record<string, readonly QuickAction[]>> = {
  root: [
    { id: 'newPurchaseOrder', titleKey: 'dashboard.quick.newPurchaseOrder', path: '/purchase-orders', icon: ShoppingCart, requirement: page('purchaseOrders') },
    { id: 'newPurchaseRequest', titleKey: 'dashboard.quick.newPurchaseRequest', path: '/purchase-requests', icon: FileText, requirement: page('purchaseRequests') },
    { id: 'newSalesOrder', titleKey: 'dashboard.quick.newSalesOrder', path: '/sales-orders', icon: ReceiptText, requirement: page('salesOrders') },
    { id: 'orderReview', titleKey: 'dashboard.quick.orderReview', path: '/order-ledger', icon: ClipboardCheck, requirement: page('orderLedger') },
    { id: 'inventoryInbound', titleKey: 'dashboard.quick.inventoryInbound', path: '/inbound-orders', icon: ACTION_ICONS.create, requirement: page('inboundOrders') },
  ],
  purchase: [
    { id: 'newPurchaseOrder', titleKey: 'dashboard.quick.newPurchaseOrder', path: '/purchase-orders', icon: ShoppingCart, requirement: page('purchaseOrders') },
    { id: 'newPurchaseRequest', titleKey: 'dashboard.quick.newPurchaseRequest', path: '/purchase-requests', icon: FileText, requirement: page('purchaseRequests') },
    { id: 'orderReview', titleKey: 'dashboard.quick.orderReview', path: '/order-ledger', icon: ClipboardCheck, requirement: page('orderLedger') },
  ],
  sales: [
    { id: 'newSalesOrder', titleKey: 'dashboard.quick.newSalesOrder', path: '/sales-orders', icon: ReceiptText, requirement: page('salesOrders') },
    { id: 'orderReview', titleKey: 'dashboard.quick.orderReview', path: '/order-ledger', icon: ClipboardCheck, requirement: page('orderLedger') },
    // R-153：销售退货原本只在侧栏「物料与库存」分组里、需展开；首页磁贴让它不必展开分组就能看到。
    { id: 'salesReturns', titleKey: 'dashboard.quick.salesReturns', path: '/sales-returns', icon: RotateCcw, requirement: page('salesReturns') },
  ],
  warehouse: [
    { id: 'inventoryInbound', titleKey: 'dashboard.quick.inventoryInbound', path: '/inbound-orders', icon: ACTION_ICONS.create, requirement: page('inboundOrders') },
    { id: 'inventoryOutbound', titleKey: 'dashboard.quick.inventoryOutbound', path: '/outbound-orders', icon: Truck, requirement: page('outboundOrders') },
    { id: 'stocktaking', titleKey: 'dashboard.quick.stocktaking', path: '/stocktakings', icon: ClipboardList, requirement: page('stocktakings') },
  ],
  finance: [
    { id: 'receivableRecons', titleKey: 'dashboard.quick.receivableRecons', path: '/receivable-recons', icon: HandCoins, requirement: page('receivableRecons') },
    { id: 'payableRecons', titleKey: 'dashboard.quick.payableRecons', path: '/payable-recons', icon: Coins, requirement: page('payableRecons') },
    { id: 'saleInvoiceRecords', titleKey: 'dashboard.quick.saleInvoiceRecords', path: '/sale-invoice-records', icon: FileCheck2, requirement: page('saleInvoiceRecords') },
    { id: 'expenses', titleKey: 'dashboard.quick.expenses', path: '/expenses', icon: Wallet, requirement: page('expenses') },
  ],
  planning: [
    { id: 'newPurchaseRequest', titleKey: 'dashboard.quick.newPurchaseRequest', path: '/purchase-requests', icon: FileText, requirement: page('purchaseRequests') },
    { id: 'orderReview', titleKey: 'dashboard.quick.orderReview', path: '/order-ledger', icon: ClipboardCheck, requirement: page('orderLedger') },
  ],
  quality_inspector: [
    { id: 'quality', titleKey: 'dashboard.quick.quality', path: '/quality', icon: ShieldCheck, requirement: page('quality') },
    { id: 'feedback', titleKey: 'dashboard.quick.feedback', path: '/feedbacks', icon: MessageSquareWarning, requirement: page('feedbacks') },
  ],
  quality_manager: [
    { id: 'quality', titleKey: 'dashboard.quick.quality', path: '/quality', icon: ShieldCheck, requirement: page('quality') },
    { id: 'feedback', titleKey: 'dashboard.quick.feedback', path: '/feedbacks', icon: MessageSquareWarning, requirement: page('feedbacks') },
  ],
  staff: [
    { id: 'feedback', titleKey: 'dashboard.quick.feedback', path: '/feedbacks', icon: MessageSquareWarning, requirement: page('feedbacks') },
    { id: 'newPurchaseRequest', titleKey: 'dashboard.quick.newPurchaseRequest', path: '/purchase-requests', icon: FileText, requirement: page('purchaseRequests') },
  ],
};

export interface InventoryShortcut {
  readonly id: string;
  readonly path: string;
  /** 名称沿用导航的同名词条，图标也与导航一致（同一语义同一个图标）。 */
  readonly titleKey: string;
  readonly icon: LucideIcon;
  readonly requirement: AuthorizationCheck;
}

/** 库存快捷入口：并入「常用操作」块或单独成块，都从这里取。 */
export const INVENTORY_SHORTCUTS: readonly InventoryShortcut[] = [
  { id: 'inboundOrders', path: '/inbound-orders', titleKey: 'navigation.inboundOrders', icon: PackagePlus, requirement: page('inboundOrders') },
  { id: 'outboundOrders', path: '/outbound-orders', titleKey: 'navigation.outboundOrders', icon: Truck, requirement: page('outboundOrders') },
  { id: 'stock', path: '/stock', titleKey: 'navigation.stock', icon: Boxes, requirement: page('stock') },
  { id: 'stocktakings', path: '/stocktakings', titleKey: 'navigation.stocktakings', icon: ClipboardList, requirement: page('stocktakings') },
  { id: 'transfers', path: '/transfers', titleKey: 'navigation.transfers', icon: ArrowLeftRight, requirement: page('transfers') },
  // R-153：仓管待过账退货单不再需要在侧栏深分组里找，也不再需要手输 /main/sales-returns。
  { id: 'salesReturns', path: '/sales-returns', titleKey: 'navigation.salesReturns', icon: RotateCcw, requirement: page('salesReturns') },
  // R-086 第三批复刻（RS-HOM-003）：库存状态入口，跳物品列表并把筛选写进 URL。
  { id: 'stockBelowMin', path: '/items?stockStatus=belowMin', titleKey: 'dashboard.inventory.belowMin', icon: TrendingDown, requirement: page('items') },
  { id: 'stockAboveMax', path: '/items?stockStatus=aboveMax', titleKey: 'dashboard.inventory.aboveMax', icon: TrendingUp, requirement: page('items') },
  { id: 'stockNegative', path: '/items?stockStatus=negative', titleKey: 'dashboard.inventory.negative', icon: TriangleAlert, requirement: page('items') },
];

export interface WidgetState {
  readonly id: WidgetId;
  readonly collapsed: boolean;
}

/**
 * 偏好结构版本。v1 是 R-086 第一批的五个部件；v2 加入统计卡与八个提醒页签。
 *
 * 偏好存的是「显示清单」，调整面板取消勾选就是 R-086 验收第 2 条的「隐藏一件」，
 * 写回时清单里没有那件。没有版本字段的老偏好按 v1 读：v2 的部件是后来才有的，
 * 不是用户藏掉的，于是补进有效清单；写回时带上当前版本，之后用户再主动藏掉的
 * 部件就不会被当成「新增」反复补回来。
 */
export const WIDGET_PREFERENCES_VERSION = 2;
const LEGACY_WIDGET_PREFERENCES_VERSION = 1;

const WIDGET_SINCE: Readonly<Record<WidgetId, number>> = {
  quickActions: 1,
  myTasks: 1,
  deliveryReminders: 1,
  favoriteReports: 1,
  inventoryShortcuts: 1,
  financeStats: 2,
  reminderTabs: 2,
  calendar: 2,
};

export interface DashboardPreference {
  /** 老偏好没有这个字段，读取时按 v1 处理；写回一律带上当前版本。 */
  readonly version?: number;
  readonly widgets: readonly WidgetState[];
}

/** 偏好值很短，写一条容量断言（R-086 待补查第 5 条）。 */
export const PREFERENCE_KEY = 'dashboard.widgets';
export const MAX_PREFERENCE_BYTES = 4096;

/**
 * R-086 第三批复刻（RS-HOM-009）：被忽略的提醒，按来源 + 单据 id 记，存框架偏好。
 * 键必须匹配服务端 `^[a-z][a-z0-9._-]{0,99}$`（只收小写、点、连字符与下划线），
 * 所以用连字符而不是驼峰。
 */
export const IGNORED_REMINDERS_KEY = 'dashboard.ignored-reminders';
/**
 * 偏好值上限 4096 字节（服务端 `MAX_USER_PREFERENCE_BYTES`）。一个键最长是
 * `delivery:sales:` + 64 字符单据 id = 79 字符，写进 JSON 再加引号与逗号约 82 字节；
 * 条数上限按最坏情况与 4096 对齐，写入前还会按实际字节数再核一次。
 */
const MAX_REMINDER_KEY_BYTES = 82;
export const MAX_IGNORED_REMINDERS = Math.floor(
  MAX_PREFERENCE_BYTES / MAX_REMINDER_KEY_BYTES,
);
const REMINDER_KEY_PATTERN = /^delivery:(?:sales|purchase):[A-Za-z0-9_-]{1,64}$/u;

export function reminderKey(kind: 'sales' | 'purchase', orderId: string): string {
  return `delivery:${kind}:${orderId}`;
}

/** 还能不能再忽略一条：条数与 JSON 字节都不超上限；已忽略的键重复点击不占额度。 */
export function canAddIgnoredReminder(
  current: readonly string[],
  nextKey: string,
): boolean {
  if (current.includes(nextKey)) return true;
  const next = [...current, nextKey];
  if (next.length > MAX_IGNORED_REMINDERS) return false;
  return (
    new TextEncoder().encode(JSON.stringify(next)).length <=
    MAX_PREFERENCE_BYTES
  );
}

/** 只收设计声明的形状；不合法的整份按没有覆盖处理，不把未知键带进页面。 */
export function parseIgnoredReminders(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const values = raw.filter(
    (value): value is string =>
      typeof value === 'string' && REMINDER_KEY_PATTERN.test(value),
  );
  if (values.length !== raw.length) return undefined;
  if (new Set(values).size !== values.length) return undefined;
  if (values.length > MAX_IGNORED_REMINDERS) return undefined;
  if (new TextEncoder().encode(JSON.stringify(values)).length > MAX_PREFERENCE_BYTES)
    return undefined;
  return values;
}

/**
 * R-086 复刻补齐（RS-HOM-007）：八个提醒页签的固定编号。顺序与旧系统首页一致；
 * 数据来源表在设计 R-086「复刻补齐」节，无来源的页签由服务端回空数组、前端画空态。
 */
export const REMINDER_TABS = [
  'delivery',
  'tasks',
  'production',
  'workOrders',
  'operations',
  'expiring',
  'expired',
  'returns',
] as const;
export type ReminderTab = (typeof REMINDER_TABS)[number];

/** 全局提醒天数：0–99 整数，只管显示的默认天数，不授予任何权限。 */
export const REMINDER_DAYS_KEY = 'dashboard.reminderDays';
export const DEFAULT_REMINDER_DAYS = 7;
export const MAX_REMINDER_DAYS = 99;

export function parseReminderDays(raw: unknown): number | undefined {
  return typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= 0 &&
    raw <= MAX_REMINDER_DAYS
    ? raw
    : undefined;
}

function isWidgetState(value: unknown): value is WidgetState {
  if (!value || typeof value !== 'object') return false;
  const entry = value as { id?: unknown; collapsed?: unknown };
  return (
    typeof entry.id === 'string' &&
    (ids as readonly string[]).includes(entry.id) &&
    typeof entry.collapsed === 'boolean'
  );
}

const ids = WIDGETS.map((widget) => widget.id);

export function parseDashboardPreference(raw: unknown): DashboardPreference | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as { widgets?: unknown; version?: unknown };
  const widgets = record.widgets;
  // `widgets: null` 是「恢复默认」写入的形状，不是一份覆盖。
  if (widgets === null) return undefined;
  if (!Array.isArray(widgets) || !widgets.every(isWidgetState)) return undefined;
  if (new Set(widgets.map((entry) => entry.id)).size !== widgets.length)
    return undefined;
  // 没有版本的老偏好按 v1；将来的版本或写坏的版本整份按没有覆盖处理，
  // 不让它把新部件误判成「用户藏掉的」。
  const version =
    record.version === undefined ? LEGACY_WIDGET_PREFERENCES_VERSION : record.version;
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < LEGACY_WIDGET_PREFERENCES_VERSION ||
    version > WIDGET_PREFERENCES_VERSION
  )
    return undefined;
  if (
    new TextEncoder().encode(JSON.stringify({ version, widgets })).length >
    MAX_PREFERENCE_BYTES
  )
    return undefined;
  return { version, widgets };
}

/**
 * 有效清单 = (按账户的覆盖 + 偏好写好之后才新增的部件) ∩ 这个角色允许的部件；
 * 没有覆盖就用角色默认。
 *
 * 用户的次序与收起状态原样保留；补进来的部件按角色默认的相对顺序追加在后面，
 * 收起状态为 false。只补版本高于偏好版本的部件：老账号因此能看到后来新增的
 * 部件，而带当前版本的偏好里被用户主动隐藏的部件不会被当新增塞回来。
 * 未知编号与重复编号已在解析时丢掉，这里仍按 allowed 再交一次并去重。
 */
export function resolveWidgets(
  roleKey: string,
  preference: DashboardPreference | undefined,
  allowed: readonly WidgetId[],
): readonly WidgetState[] {
  const allowedSet = new Set(allowed);
  const role = ROLE_DEFAULTS[roleKey] ? roleKey : DEFAULT_ROLE;
  const seen = new Set<WidgetId>();
  const effective: WidgetState[] = [];
  const add = (entry: WidgetState) => {
    if (allowedSet.has(entry.id) && !seen.has(entry.id)) {
      seen.add(entry.id);
      effective.push(entry);
    }
  };

  if (!preference) {
    for (const id of ROLE_DEFAULTS[role] ?? []) add({ id, collapsed: false });
    return effective;
  }

  for (const entry of preference.widgets) add(entry);
  const version = preference.version ?? LEGACY_WIDGET_PREFERENCES_VERSION;
  for (const id of ROLE_DEFAULTS[role] ?? []) {
    if ((WIDGET_SINCE[id] ?? LEGACY_WIDGET_PREFERENCES_VERSION) > version)
      add({ id, collapsed: false });
  }
  return effective;
}
