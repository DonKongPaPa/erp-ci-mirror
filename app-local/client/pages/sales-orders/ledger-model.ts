/**
 * R-022 第 5 条（RS-SAL-022）：销售订单详情六个台账页签的取数口径。
 * 与采购侧 ledger-model 同形：全部读既有列表端点，只加只读 `salesOrderId` 筛选；
 * 页签显隐由 order-detail 按会话已有的读动作决定，这里不判权限。
 */

import { useListData } from '#hooks/use-list-data';

export type SalesLedgerTab =
  | 'outbound'
  | 'invoice'
  | 'income'
  | 'requestFunds'
  | 'expense'
  | 'return';

/** 一个页签对应的既有读动作；order-detail 用它判显隐。 */
export interface SalesLedgerTabDef {
  readonly id: SalesLedgerTab;
  readonly resource: { readonly type: 'composite'; readonly id: string };
  readonly action: string;
}

export const SALES_LEDGER_TABS: readonly SalesLedgerTabDef[] = [
  { id: 'outbound', resource: { type: 'composite', id: 'inventory' }, action: 'stockView' },
  { id: 'invoice', resource: { type: 'composite', id: 'saleInvoiceRecords' }, action: 'view' },
  { id: 'income', resource: { type: 'composite', id: 'incomeRecords' }, action: 'view' },
  { id: 'requestFunds', resource: { type: 'composite', id: 'financeRequests' }, action: 'view' },
  { id: 'expense', resource: { type: 'composite', id: 'expenses' }, action: 'view' },
  { id: 'return', resource: { type: 'composite', id: 'salesReturns' }, action: 'view' },
];

/** 设计 R-022.md:625 的六个端点在本应用里的实际路径。 */
const PATHS: Readonly<Record<SalesLedgerTab, string>> = {
  outbound: 'stock-docs',
  invoice: 'sale-invoice-records',
  income: 'income-records',
  requestFunds: 'finance-requests',
  expense: 'expenses',
  return: 'sales-returns',
};

export function salesLedgerPath(tab: SalesLedgerTab, orderId: string): string {
  const query = new URLSearchParams({ salesOrderId: orderId, pageSize: '20' });
  return `${PATHS[tab]}?${query.toString()}`;
}

export interface SalesOutboundRow {
  readonly id: string;
  readonly docNo: string;
  readonly docDate: string;
  readonly status: string;
  readonly warehouses?: readonly { readonly id: string; readonly name: string }[];
}

export interface SalesFinanceRow {
  readonly id: string;
  readonly docNo: string;
  readonly date: string;
  readonly status: string;
  readonly customer?: { readonly id: string; readonly name: string } | null;
  readonly totalAmount?: number;
  readonly isRefund?: boolean;
}

export interface SalesReturnRow {
  readonly id: string;
  readonly docNo: string;
  readonly createdAt: string;
  readonly status: string;
  readonly partner?: { readonly id: string; readonly name: string } | null;
}

export type SalesLedgerRow = SalesOutboundRow | SalesFinanceRow | SalesReturnRow;


export interface SalesIssueDocResponse {
  readonly docNo: string | null;
}

/**
 * 小修片 A 第 5 条：销售订单详情「打印出库单」入口的出库单号。
 * 销售没有 inventory.stockView，读取走只回 docNo 的窄读端点（认既有的 docPrintSalesIssue.print）；
 * 没有已过账销售出库单时端点回 null，入口不画。
 */
export function useSalesIssueDoc(
  orderId: string,
  enabled: boolean,
): string | undefined {
  const path = orderId === ''
    ? ''
    : `doc-print/sales-issue-doc/${encodeURIComponent(orderId)}`;
  const lookup = useListData<SalesIssueDocResponse>(path, {
    active: enabled && path !== '',
    keepPreviousData: false,
    retry: 1,
  });
  const docNo = lookup.data?.docNo;
  return typeof docNo === 'string' && docNo !== '' ? docNo : undefined;
}
