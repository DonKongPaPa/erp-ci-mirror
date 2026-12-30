import { createUuid, type ApiClient } from '@nocobase/app-client';

import type { DocFile } from '#components/erp/doc-files';
import type { EntityPage } from '#components/erp/list-state';

/** R-065 第二片：端点直接回对象或一页，没有 `{ data }` 外层。人员只回标识与姓名。 */
export type DocStatus = 'draft' | 'confirmed' | 'void';
export type ReconStatus = 'unsettled' | 'partial' | 'settled';
export type DocBindMode = 'sales_order' | 'receivable_recon' | 'none';

export interface PersonRef { readonly userId: string; readonly name: string; }
export interface PartnerRef { readonly id: string; readonly code: string; readonly name: string; }

export interface ReconciliationLine {
  readonly id: string;
  readonly recordId: string;
  readonly salesOrderId: string | null;
  readonly salesOrderNo: string | null;
  readonly receivableReconId: string | null;
  readonly receivableReconNo: string | null;
  readonly amount: number;
  readonly orderPayableAmount: number;
  readonly receivedBefore?: number;
  readonly invoicedBefore?: number;
  readonly note: string | null;
}

export interface DocRecord {
  readonly id: string;
  readonly docNo: string;
  readonly date: string;
  readonly status: DocStatus;
  readonly bindMode: DocBindMode;
  readonly customerId: string | null;
  readonly customer: PartnerRef | null;
  readonly payerName: string | null;
  readonly invoiceToName: string | null;
  readonly invoiceNo: string | null;
  readonly incomeTypeCode: string | null;
  readonly incomeTypeLabel: string | null;
  readonly invoiceTypeCode: string | null;
  readonly invoiceTypeLabel: string | null;
  readonly fundAccountCode: string | null;
  readonly fundAccountLabel: string | null;
  readonly currencyCode: string | null;
  readonly handler: PersonRef | null;
  readonly projectCode: string | null;
  readonly projectLabel: string | null;
  readonly remark: string;
  readonly totalAmount: number;
  readonly isRefund?: boolean;
  readonly salesReturnId?: string | null;
  readonly salesReturnNo?: string | null;
  readonly confirmedAt: string | null;
  readonly voidedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly ReconciliationLine[];
  readonly files?: readonly DocFile[];
}

export interface SnapshotLine {
  readonly id: string;
  readonly reconId: string;
  readonly side: 'out' | 'return' | 'in';
  readonly sourceDocId: string;
  readonly sourceDocNo: string;
  readonly itemId: string;
  readonly item: {
    readonly id: string; readonly code: string; readonly name: string;
    readonly spec: string | null; readonly unitCode: string;
  };
  readonly qty: number;
  readonly taxRate: number | null;
  readonly taxIncludedPrice: number | null;
  readonly taxIncludedAmount: number | null;
  readonly settledAmount: number | null;
  readonly note: string | null;
}

export type SettlementSourceKind = 'income' | 'saleInvoice' | 'expense' | 'invoiceReceipt';

export interface SettlementSource {
  readonly id: string;
  readonly docNo: string;
  readonly kind: SettlementSourceKind;
  readonly date: string;
  readonly amount: number;
}

export interface ReconRecord {
  readonly id: string;
  readonly docNo: string;
  readonly reconDate: string;
  readonly expectedPayDate: string | null;
  readonly periodAmount: number;
  readonly status: DocStatus;
  readonly reconStatus: ReconStatus;
  readonly sourceDocNos?: readonly string[];
  readonly incomeStatus?: ReconStatus;
  readonly paidStatus?: ReconStatus;
  readonly invoiceStatus?: ReconStatus;
  readonly reconciledIncomeAmount?: number;
  readonly reconciledInvoiceAmount?: number;
  readonly reconciledPaidAmount?: number;
  readonly refundedAmount?: number;
  readonly customer: PartnerRef | null;
  readonly supplier: PartnerRef | null;
  readonly contactName: string | null;
  readonly phone: string | null;
  readonly invoiceTypeCode: string | null;
  readonly handler: PersonRef | null;
  readonly projectCode: string | null;
  readonly remark: string;
  readonly confirmedAt: string | null;
  readonly voidedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly snapshotLines: readonly SnapshotLine[];
  readonly settlementSources?: readonly SettlementSource[];
  readonly files?: readonly DocFile[];
}

/** 财务读销售订单的窄形状：八列头与客户三列摘要。 */
export interface ReceivableOrder {
  readonly id: string;
  readonly orderNo: string;
  readonly orderDate: string;
  readonly status: string;
  readonly customerId: string | null;
  readonly payableTotal: number | null;
  readonly receivedAmount: number;
  readonly invoicedAmount: number;
  readonly refundedAmount?: number;
  readonly customer: PartnerRef | null;
}

export interface ReconOption {
  readonly id: string;
  readonly docNo: string;
  readonly reconDate: string;
  readonly periodAmount: number;
  /** RS-FIN-010：应收对账单的客户摘要，绑单时由它带出只读的客户框；应付侧没有。 */
  readonly customerId?: string | null;
  readonly customer?: PartnerRef | null;
  readonly reconciledIncomeAmount?: number;
  readonly reconciledInvoiceAmount?: number;
  readonly reconciledPaidAmount?: number;
}

/** 对账建单选已过账出入库单的窄读数：不回明细、单价、经办人。 */
export interface SourceDoc {
  readonly id: string;
  readonly docNo: string;
  readonly docDate: string | null;
  readonly partnerId: string | null;
  readonly partnerName: string | null;
  readonly reason: string;
  readonly status: string;
  readonly totalQty: number | null;
  readonly amount?: number;
}

/** R-138：财务退款登记时的销售退货单选单窄形状。 */
export interface SalesReturnOption {
  readonly id: string;
  readonly docNo: string;
  readonly returnDate: string | null;
  readonly status: string;
  readonly customerId: string | null;
  readonly amount?: number;
  readonly lines: readonly { readonly itemId: string; readonly qty: number }[];
}

export interface VoidPreviewTarget {
  readonly docType: string;
  readonly docNo: string;
  readonly field: string;
  readonly label: string;
  readonly before: number | string;
  readonly after: number | string;
}

export interface ListQuery {
  readonly status?: string;
  readonly partnerId?: string;
  readonly typeCode?: string;
  readonly fundAccountCode?: string;
  readonly handlerUserId?: string;
  readonly projectCode?: string;
  readonly currencyCode?: string;
  readonly bindMode?: string;
  readonly from?: string;
  readonly to?: string;
  readonly q?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  return search.toString();
}

const idempotencyOf = (): string => `${Date.now()}.${createUuid()}`;

export class ReconciliationClient {
  constructor(private readonly api: ApiClient) {}

  list(kind: string, query: ListQuery = {}): Promise<EntityPage<DocRecord | ReconRecord>> {
    return this.api.request<EntityPage<DocRecord | ReconRecord>>({
      path: `${kind}?${searchOf(query)}`,
    });
  }

  get(kind: string, id: string): Promise<DocRecord | ReconRecord> {
    return this.api.request<DocRecord | ReconRecord>({
      path: `${kind}/${encodeURIComponent(id)}`,
    });
  }

  create(kind: string, input: unknown): Promise<DocRecord | ReconRecord> {
    return this.api.request<DocRecord | ReconRecord>({
      path: kind, method: 'POST', json: input,
      headers: { 'Idempotency-Key': idempotencyOf() },
    });
  }

  update(kind: string, id: string, input: unknown): Promise<DocRecord | ReconRecord> {
    return this.api.request<DocRecord | ReconRecord>({
      path: `${kind}/${encodeURIComponent(id)}`, method: 'PATCH', json: input,
      headers: { 'Idempotency-Key': idempotencyOf() },
    });
  }

  async confirm(kind: string, id: string): Promise<DocRecord | ReconRecord> {
    return this.api.request<DocRecord | ReconRecord>({
      path: `${kind}/${encodeURIComponent(id)}/confirm`, method: 'POST',
      headers: { 'Idempotency-Key': idempotencyOf() },
    });
  }

  async void(kind: string, id: string, reason: string): Promise<DocRecord | ReconRecord> {
    return this.api.request<DocRecord | ReconRecord>({
      path: `${kind}/${encodeURIComponent(id)}/void`, method: 'POST',
      json: { reason },
      headers: { 'Idempotency-Key': idempotencyOf() },
    });
  }

  /** R-138：向已确认的应收对账单追加退货入库单。 */
  async appendReturns(id: string, returnDocIds: readonly string[]): Promise<ReconRecord> {
    return this.api.request<ReconRecord>({
      path: `receivable-recons/${encodeURIComponent(id)}/append-returns`,
      method: 'POST',
      json: { returnDocIds: [...returnDocIds] },
    });
  }

  /** R-138：作废前金额后果预览（只读干算）。 */
  async voidPreview(docType: string, docId: string): Promise<{ targets: readonly VoidPreviewTarget[] }> {
    return this.api.request<{ targets: readonly VoidPreviewTarget[] }>({
      path: `finance/void-preview?${searchOf({ docType, docId })}`,
    });
  }

  /** 收入/开票绑销售订单：财务专用窄读，没有明细、单价、备注、经办人。 */
  receivableOrders(query: { q?: string; page?: number; pageSize?: number } = {}): Promise<EntityPage<ReceivableOrder>> {
    return this.api.request<EntityPage<ReceivableOrder>>({
      path: `sales-orders/receivable?${searchOf(query)}`,
    });
  }

  /** 已确认的对账单下拉：两列核销金额只给财务。 */
  reconOptions(kind: string, query: { q?: string; page?: number; pageSize?: number } = {}): Promise<EntityPage<ReconOption>> {
    return this.api.request<EntityPage<ReconOption>>({
      path: `${kind}/options?${searchOf(query)}`,
    });
  }

  /** 财务专用窄读：已过账的销售出库单（out）、采购入库单（in）或销售退货入库单（return）。 */
  sourceDocs(kind: 'out' | 'in' | 'return', query: { q?: string; partnerId?: string; page?: number; pageSize?: number } = {}): Promise<EntityPage<SourceDoc>> {
    return this.api.request<EntityPage<SourceDoc>>({
      path: `reconciliation/source-docs?${searchOf({ kind, ...query })}`,
    });
  }

  /** R-138：财务已有的 salesReturns.financeView 窄读，退款登记选关联退货单。 */
  salesReturnOptions(query: { customerId?: string; salesOrderId?: string; q?: string; page?: number; pageSize?: number } = {}): Promise<EntityPage<SalesReturnOption>> {
    return this.api.request<EntityPage<SalesReturnOption>>({
      path: `sales-returns/finance-options?${searchOf(query)}`,
    });
  }

  /** 财务单据的客户/供应商下拉：仍走对账端点，按对账视图授权，不要求两侧的档案读权限。 */
  partners(kind: 'customer' | 'supplier', query: { q?: string; page?: number; pageSize?: number } = {}): Promise<EntityPage<PartnerRef>> {
    return this.api.request<EntityPage<PartnerRef>>({
      path: `reconciliation/partners?${searchOf({ kind, ...query })}`,
    });
  }
}
