import type { AuthorizationCheck } from '@nocobase/app-plugin-authorization/client';

import { ACTION_ICONS } from '#lib/action-icons';

import {
  ArrowLeftRight,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  FileText,
  Handshake,
  MessageSquareWarning,
  PackagePlus,
  ReceiptText,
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
  | 'myTasks'
  | 'deliveryReminders'
  | 'favoriteReports'
  | 'inventoryShortcuts';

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
  { id: 'myTasks', titleKey: 'dashboard.widgets.myTasks', condition: 'all' },
  {
    id: 'deliveryReminders',
    titleKey: 'dashboard.widgets.deliveryReminders',
    condition: {
      resource: { type: 'composite', id: 'salesOrders' },
      action: 'ledgerView',
    },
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
];

export const DEFAULT_ROLE = 'staff';

/** 角色可用的部件（调整面板的上限）；偏好只能从中取交集。 */
export const ROLE_WIDGETS: Readonly<Record<string, readonly WidgetId[]>> = {
  root: ['quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports', 'inventoryShortcuts'],
  purchase: ['quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports'],
  sales: ['quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports'],
  warehouse: ['quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports', 'inventoryShortcuts'],
  finance: ['quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports'],
  planning: ['quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports'],
  quality_inspector: ['quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports'],
  quality_manager: ['quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports'],
  staff: ['quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports'],
};

/** 角色默认部件与顺序；没有登记的角色用普通员工的那一套。 */
export const ROLE_DEFAULTS: Readonly<Record<string, readonly WidgetId[]>> = {
  root: ['quickActions', 'myTasks', 'deliveryReminders', 'favoriteReports', 'inventoryShortcuts'],
  purchase: ['quickActions', 'deliveryReminders', 'myTasks', 'favoriteReports'],
  sales: ['quickActions', 'deliveryReminders', 'myTasks', 'favoriteReports'],
  warehouse: ['inventoryShortcuts', 'quickActions', 'deliveryReminders', 'myTasks'],
  finance: ['quickActions', 'deliveryReminders', 'myTasks', 'favoriteReports'],
  planning: ['quickActions', 'myTasks', 'deliveryReminders'],
  quality_inspector: ['quickActions', 'myTasks', 'deliveryReminders'],
  quality_manager: ['quickActions', 'myTasks', 'deliveryReminders'],
  staff: ['quickActions', 'myTasks', 'deliveryReminders'],
};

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
  ],
  warehouse: [
    { id: 'inventoryInbound', titleKey: 'dashboard.quick.inventoryInbound', path: '/inbound-orders', icon: ACTION_ICONS.create, requirement: page('inboundOrders') },
    { id: 'inventoryOutbound', titleKey: 'dashboard.quick.inventoryOutbound', path: '/outbound-orders', icon: Truck, requirement: page('outboundOrders') },
    { id: 'stocktaking', titleKey: 'dashboard.quick.stocktaking', path: '/stocktakings', icon: ClipboardList, requirement: page('stocktakings') },
  ],
  finance: [
    { id: 'reconciliation', titleKey: 'dashboard.quick.reconciliation', path: '/finance-requests', icon: Handshake, requirement: page('financeRequests') },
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
  // R-086 第三批复刻（RS-HOM-003）：库存状态入口，跳物品列表并把筛选写进 URL。
  { id: 'stockBelowMin', path: '/items?stockStatus=belowMin', titleKey: 'dashboard.inventory.belowMin', icon: TrendingDown, requirement: page('items') },
  { id: 'stockAboveMax', path: '/items?stockStatus=aboveMax', titleKey: 'dashboard.inventory.aboveMax', icon: TrendingUp, requirement: page('items') },
  { id: 'stockNegative', path: '/items?stockStatus=negative', titleKey: 'dashboard.inventory.negative', icon: TriangleAlert, requirement: page('items') },
];

export interface WidgetState {
  readonly id: WidgetId;
  readonly collapsed: boolean;
}

export interface DashboardPreference {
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
  const widgets = (raw as { widgets?: unknown }).widgets;
  // `widgets: null` 是「恢复默认」写入的形状，不是一份覆盖。
  if (widgets === null) return undefined;
  if (!Array.isArray(widgets) || !widgets.every(isWidgetState)) return undefined;
  if (new Set(widgets.map((entry) => entry.id)).size !== widgets.length)
    return undefined;
  if (new TextEncoder().encode(JSON.stringify({ widgets })).length > MAX_PREFERENCE_BYTES)
    return undefined;
  return { widgets };
}

/**
 * 有效清单 = 按账户的覆盖 ∩ 这个角色允许的部件；没有覆盖就用角色默认。
 * 顺序与收起状态来自覆盖，未知编号与重复编号已在解析时丢掉。
 */
export function resolveWidgets(
  roleKey: string,
  preference: DashboardPreference | undefined,
  allowed: readonly WidgetId[],
): readonly WidgetState[] {
  const allowedSet = new Set(allowed);
  const role = ROLE_DEFAULTS[roleKey] ? roleKey : DEFAULT_ROLE;
  const source = preference
    ? preference.widgets
    : (ROLE_DEFAULTS[role] ?? []).map((id) => ({ id, collapsed: false }));
  return source
    .filter((entry) => allowedSet.has(entry.id))
    .filter(
      (entry, index, all) =>
        all.findIndex((other) => other.id === entry.id) === index,
    );
}
