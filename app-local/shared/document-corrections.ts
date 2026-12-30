/**
 * R-137 第一片：哪些单据、哪些状态、哪些字段可以申请更正。
 *
 * 这一份前后端共用 —— 服务端用它做发起与批准回写的白名单，客户端用它决定
 * 「申请更正」入口与弹窗字段下拉是否出现/列出哪些字段。新增状态或字段只改这里。
 *
 * 字段键到数据库列名仍沿用现有规则（驼峰转下划线），不在这里另建映射表。
 */
export const CORRECTION_DOC_TYPES = [
  'salesOrders',
  'purchaseOrders',
  'stockDocs',
  'incomeRecords',
  'saleInvoiceRecords',
  'receivableRecons',
  'payableRecons',
] as const;

export type CorrectionDocType = (typeof CORRECTION_DOC_TYPES)[number];

/** 状态用白名单：不在表里的状态一律拒绝（草稿、已取消、已作废、已转换、被退回、被驳回都在外）。 */
export const CORRECTION_ALLOWED_STATUSES: Readonly<
  Record<CorrectionDocType, readonly string[]>
> = {
  salesOrders: ['ordered', 'partially_shipped', 'shipped'],
  purchaseOrders: ['ordered', 'partially_received', 'received'],
  stockDocs: ['posted'],
  incomeRecords: ['confirmed'],
  saleInvoiceRecords: ['confirmed'],
  receivableRecons: ['confirmed'],
  payableRecons: ['confirmed'],
};

/**
 * A 类字段：批准后回写到原单的描述性表头字段。
 * 采购订单表没有 customerOrderNo 列、页面也不提供，故只列在销售订单。
 */
export const CORRECTION_A_FIELDS: Readonly<
  Record<CorrectionDocType, readonly string[]>
> = {
  salesOrders: [
    'contactName', 'contactPhone', 'deliveryAddress', 'projectCode',
    'customerOrderNo', 'remark',
  ],
  purchaseOrders: [
    'contactName', 'contactPhone', 'deliveryAddress', 'projectCode', 'remark',
  ],
  stockDocs: ['contactName', 'contactPhone', 'deliveryAddress', 'remark'],
  incomeRecords: ['payerName', 'projectCode', 'remark'],
  saleInvoiceRecords: ['invoiceToName', 'projectCode', 'remark'],
  receivableRecons: ['contactName', 'phone', 'projectCode', 'remark'],
  payableRecons: ['contactName', 'phone', 'projectCode', 'remark'],
};

export function isCorrectionDocType(value: string): value is CorrectionDocType {
  return (CORRECTION_DOC_TYPES as readonly string[]).includes(value);
}

export function correctionStatusAllowed(
  docType: string,
  status: string | null | undefined,
): boolean {
  if (!isCorrectionDocType(docType) || typeof status !== 'string') return false;
  return CORRECTION_ALLOWED_STATUSES[docType].includes(status);
}

export function correctionAFieldsOf(docType: string): readonly string[] {
  return isCorrectionDocType(docType) ? CORRECTION_A_FIELDS[docType] : [];
}
