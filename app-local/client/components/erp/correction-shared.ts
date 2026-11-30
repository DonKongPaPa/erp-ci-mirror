/**
 * R-080 一期第二片：更正页面的端点形状与共用判定。
 *
 * 形状照设计文件的接口契约与数据模型：列表 `{ items, total, page, pageSize }`，
 * 申请行只有数据模型列出的列；「申请人只回标识加姓名」与「详情含审批单号与状态摘要」
 * 分别是 `applicant` 与 `approvalStatus`。没有邮箱、手机、部门，也没有别的字段。
 */
export const DOCUMENT_CORRECTION_RESOURCE = {
  type: 'composite',
  id: 'documentCorrections',
} as const;

export type CorrectionStatus =
  | 'requested'
  | 'approved'
  | 'rejected'
  | 'returned'
  | 'withdrawn';

/** 申请人手填的明细；经白名单裁掉的只回 `{ field, changed: true }`。 */
export interface CorrectionDetail {
  readonly field: string;
  readonly before?: string;
  readonly after?: string;
  readonly changed?: true;
}

export interface Correction {
  readonly id: string;
  readonly docType: string;
  readonly docId: string;
  readonly docNo: string | null;
  readonly reason: string;
  readonly details: readonly CorrectionDetail[];
  readonly status: CorrectionStatus;
  readonly approvalId: string | null;
  readonly requestedByUserId: string;
  readonly requestId: string;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  /** 暴露面：只有标识与姓名。 */
  readonly applicant: { readonly userId: string; readonly name: string };
}

/** 详情端点多回一个审批状态摘要；审批单号已在申请行上。 */
export interface CorrectionDetailResponse extends Correction {
  readonly approvalStatus?: string | null;
}

export interface CorrectionPage {
  readonly items: readonly Correction[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export const CORRECTION_TABS = ['pending', 'submitted'] as const;
export type CorrectionTab = (typeof CORRECTION_TABS)[number];

export function correctionStatusTone(
  status: string,
): 'neutral' | 'info' | 'warning' | 'success' {
  if (status === 'approved') return 'success';
  if (status === 'rejected' || status === 'withdrawn') return 'warning';
  if (status === 'requested') return 'info';
  return 'neutral';
}

export function formatCorrectionTime(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** 长原因只取一行摘要，徽标的 title 用它 + 审批单号。 */
export function reasonSummary(reason: string): string {
  const oneLine = reason.replace(/\s+/gu, ' ').trim();
  return oneLine.length > 60 ? `${oneLine.slice(0, 60)}…` : oneLine;
}

/**
 * docType → 列表路由：详情里「打开原单据」用。库存单据没有独立的 type 路由，
 * 按设计一期不记子类型，回库存查询；这一处是页面侧的显示取舍，不改单据字段。
 */
const DOC_PATHS: Readonly<Record<string, string>> = {
  purchaseOrders: '/purchase-orders',
  salesOrders: '/sales-orders',
  purchaseRequests: '/purchase-requests',
  quotations: '/quotations',
  financeRequests: '/finance-requests',
  expenses: '/expenses',
  invoiceReceipts: '/invoice-receipts',
  incomeRecords: '/income-records',
  saleInvoiceRecords: '/sale-invoice-records',
  receivableRecons: '/receivable-recons',
  payableRecons: '/payable-recons',
  stockDocs: '/stock',
  stocktakings: '/stocktakings',
  transfers: '/transfers',
  purchaseReturns: '/purchase-returns',
  salesReturns: '/sales-returns',
  productionIssues: '/material-issue-docs',
  materialReturns: '/material-return-docs',
  inspections: '/inspections',
  internalProductionOrders: '/work-orders',
  orderReviews: '/purchase-orders',
};

export function correctionDocPath(docType: string): string {
  return DOC_PATHS[docType] ?? '/stock';
}

export function correctionDocHref(docType: string, docId: string): string {
  return `${correctionDocPath(docType)}/${encodeURIComponent(docId)}`;
}
