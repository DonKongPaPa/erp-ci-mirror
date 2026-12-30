import { useCan } from '@nocobase/app-plugin-authorization/client';

import type { ReminderTab } from './dashboard-config.js';

/**
 * D-217：首页提醒的入口按权限给出路。
 * - 有销售订单查看权（页面授权 + salesOrders.view）：照旧去销售订单列表；
 * - 没有但有出库单查看权（outboundOrders 页面授权 + inventory.stockView，仓管）：
 *   去出库单列表并带上「待发货」筛选（销售出库且尚未过账的草稿）；
 * - 两个都没有：不出链接，提醒行只显示编号与文字。
 * 退还提醒沿用同一套权限顺序（采购订单查看权 → 销售订单查看权 → 出库单 → 不出）。
 */
export interface HomeReminderAccess {
  readonly salesOrders: boolean;
  readonly purchaseOrders: boolean;
  readonly outboundOrders: boolean;
}

export const OUTBOUND_PENDING_HREF =
  '/outbound-orders?status=draft&reason=sales_issue';

export function useHomeReminderAccess(): HomeReminderAccess {
  const salesPage = useCan({
    resource: { type: 'page', id: 'salesOrders' },
    action: 'access',
  });
  const salesView = useCan({
    resource: { type: 'composite', id: 'salesOrders' },
    action: 'view',
  });
  const purchasePage = useCan({
    resource: { type: 'page', id: 'purchaseOrders' },
    action: 'access',
  });
  const purchaseView = useCan({
    resource: { type: 'composite', id: 'purchaseOrders' },
    action: 'view',
  });
  const outboundPage = useCan({
    resource: { type: 'page', id: 'outboundOrders' },
    action: 'access',
  });
  const stockView = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'stockView',
  });
  return {
    salesOrders: salesPage.can && salesView.can,
    purchaseOrders: purchasePage.can && purchaseView.can,
    outboundOrders: outboundPage.can && stockView.can,
  };
}

/** 提醒页签空态「打开列表」的去向；undefined 表示这个角色不出链接。 */
export function reminderTabListHref(
  tab: ReminderTab,
  access: HomeReminderAccess,
): string | undefined {
  if (tab === 'delivery') {
    if (access.salesOrders) return '/sales-orders';
    if (access.outboundOrders) return OUTBOUND_PENDING_HREF;
    return undefined;
  }
  if (tab === 'returns') {
    if (access.purchaseOrders) return '/purchase-orders';
    if (access.salesOrders) return '/sales-orders';
    if (access.outboundOrders) return OUTBOUND_PENDING_HREF;
    return undefined;
  }
  return undefined;
}

/** 提醒行的目标是不是订单详情，以及当前角色能不能打开它。 */
export function reminderRowLinkable(
  href: string,
  access: HomeReminderAccess,
): boolean {
  if (href.startsWith('/sales-orders/')) return access.salesOrders;
  if (href.startsWith('/purchase-orders/')) return access.purchaseOrders;
  return true;
}
