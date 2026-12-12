import { useListData } from '#hooks/use-list-data';

/**
 * R-021 条目 11（差距表第 1 条）：采购订单详情五个台账页签的取数口径。
 * 与页面分开成纯模块：页签表、路径与两个取数 hook，组件文件只导出组件（fast refresh）。
 * 数据一律来自既有列表端点加可选筛选参数（入库按来源单、其余按行上的订单 id）；
 * 页签显隐由 order-detail 按会话**已有**的读动作决定，这里不判权限。
 */

export type PurchaseLedgerTab =
  | 'receipt'
  | 'invoice'
  | 'payment'
  | 'inspection'
  | 'return';

/** 一个页签对应的既有读动作；order-detail 用它判显隐。 */
export interface PurchaseLedgerTabDef {
  readonly id: PurchaseLedgerTab;
  readonly resource: { readonly type: 'composite'; readonly id: string };
  readonly action: string;
}

export const PURCHASE_LEDGER_TABS: readonly PurchaseLedgerTabDef[] = [
  { id: 'receipt', resource: { type: 'composite', id: 'inventory' }, action: 'stockView' },
  { id: 'invoice', resource: { type: 'composite', id: 'invoiceReceipts' }, action: 'view' },
  { id: 'payment', resource: { type: 'composite', id: 'expenses' }, action: 'view' },
  { id: 'inspection', resource: { type: 'composite', id: 'inspectionOrders' }, action: 'view' },
  { id: 'return', resource: { type: 'composite', id: 'purchaseReturns' }, action: 'view' },
];

/** 各页签的取数路径：既有端点 + 本片加的可选筛选参数，一次取一页。 */
export function ledgerPath(tab: PurchaseLedgerTab, orderId: string): string {
  const id = encodeURIComponent(orderId);
  switch (tab) {
    case 'receipt':
      return `stock-docs?sourceType=purchase_order&sourceId=${id}&pageSize=20`;
    case 'invoice':
      return `invoice-receipts?purchaseOrderId=${id}&pageSize=20`;
    case 'payment':
      return `expenses?purchaseOrderId=${id}&pageSize=20`;
    case 'inspection':
      return `inspections?purchaseOrderId=${id}&pageSize=20`;
    case 'return':
      return `purchase-returns?purchaseOrderId=${id}&pageSize=20`;
  }
}

export interface PrintReceiptRow {
  readonly id: string;
  readonly docNo: string;
  readonly status: string;
}

/**
 * 打印取数：本单最新一张**未作废**的入库单（列表按创建时间倒序）。
 * 只在持打印动作且有入库窄读时启用；没有入库单时返回空数组，按钮不画。
 */
export function usePurchaseReceiptDocs(
  orderId: string,
  enabled: boolean,
): {
  readonly rows: readonly PrintReceiptRow[];
  /** 失败时仍可能显示旧明细；由调用方决定怎么提示。 */
  readonly error: unknown;
  readonly reload: () => void;
} {
  const path =
    orderId === ''
      ? ''
      : `stock-docs?sourceType=purchase_order&sourceId=${encodeURIComponent(orderId)}&pageSize=20`;
  const list = useListData<{ items: readonly PrintReceiptRow[] }>(path, {
    active: enabled && path !== '',
    keepPreviousData: false,
    retry: 1,
  });
  return {
    rows: (list.data?.items ?? []).filter((row) => row.status !== 'void'),
    error: list.error,
    reload: list.reload,
  };
}
