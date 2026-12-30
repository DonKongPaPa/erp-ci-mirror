import { dateText } from '#lib/format';
import {
  correctionAFieldsOf,
  correctionStatusAllowed,
} from '../../../shared/document-corrections.js';

import type { DetailField } from './detail.js';

export { correctionStatusAllowed };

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

/** 明细在接口里可能是数组，也可能是落库时的 `{ changed: [...] }` 包装（旧记录与当前端点是后者）。 */
export type CorrectionDetails =
  | readonly CorrectionDetail[]
  | { readonly changed?: readonly CorrectionDetail[] };

/** 把两种明细形状归一成数组；拿不到就返回空数组。 */
export function correctionDetailsOf(value: unknown): readonly CorrectionDetail[] {
  if (Array.isArray(value)) return value as readonly CorrectionDetail[];
  if (value !== null && typeof value === 'object') {
    const changed = (value as { changed?: unknown }).changed;
    if (Array.isArray(changed)) return changed as readonly CorrectionDetail[];
  }
  return [];
}

/**
 * 申请更正时可选择的表头字段：从单据详情的 `DetailField` 派生。
 * 标签给人看（中文名），`fieldKey` 才是提交给服务端的键。
 */
export interface CorrectionFieldSpec {
  readonly fieldKey: string;
  readonly label: string;
  readonly fieldType: 'text' | 'number' | 'date' | 'select';
  /** 当前值；空值用空串，交给「改前」只读展示。 */
  readonly rawValue: string | number | null;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
}

/**
 * 只有同时给了 `fieldKey` 和 `rawValue` 的字段才进选择列表 —— 没有当前值就没法
 * 自动带出「改前」，也不该让用户猜。类型与选项缺省按 text / 无选项处理。
 */
export function correctionFieldsOf(
  fields: readonly (DetailField | false | null | undefined)[],
): readonly CorrectionFieldSpec[] {
  return fields
    .filter((field): field is DetailField => Boolean(field))
    .filter(
      (field) =>
        typeof field.fieldKey === 'string' &&
        field.fieldKey.length > 0 &&
        field.rawValue !== undefined,
    )
    .map((field) => ({
      fieldKey: field.fieldKey as string,
      label: field.label,
      fieldType: field.fieldType ?? 'text',
      rawValue: field.rawValue ?? null,
      ...(field.fieldOptions === undefined ? {} : { options: field.fieldOptions }),
    }));
}

/** 只保留该单据类型 A 类清单里的可更正字段（入口与弹窗下拉用）。 */
export function correctableFieldsOf(
  docType: string,
  fields: readonly CorrectionFieldSpec[],
): readonly CorrectionFieldSpec[] {
  const allowed = correctionAFieldsOf(docType);
  if (allowed.length === 0) return [];
  return fields.filter((field) => allowed.includes(field.fieldKey));
}

/** 更正明细里的字段键 → 词条键；界面、审批详情与操作记录共用这一份。 */
export const CORRECTION_FIELD_LABEL_KEYS: Readonly<Record<string, string>> = {
  contactName: 'documentCorrections.fieldLabels.contactName',
  contactPhone: 'documentCorrections.fieldLabels.contactPhone',
  deliveryAddress: 'documentCorrections.fieldLabels.deliveryAddress',
  projectCode: 'documentCorrections.fieldLabels.projectCode',
  customerOrderNo: 'documentCorrections.fieldLabels.customerOrderNo',
  remark: 'documentCorrections.fieldLabels.remark',
  phone: 'documentCorrections.fieldLabels.phone',
  payerName: 'documentCorrections.fieldLabels.payerName',
  invoiceToName: 'documentCorrections.fieldLabels.invoiceToName',
};

/** 更正明细在界面上显示人看的标签；有单据字段清单先用中文标签，否则查共用表，最后回落内部键。 */
export function correctionFieldLabel(
  fieldKey: string,
  fields: readonly CorrectionFieldSpec[] | undefined,
  t?: (key: string, options?: { readonly defaultValue?: string }) => string,
): string {
  const spec = fields?.find((field) => field.fieldKey === fieldKey);
  if (spec !== undefined) return spec.label;
  const key = CORRECTION_FIELD_LABEL_KEYS[fieldKey];
  if (t !== undefined && key !== undefined) {
    return t(key, { defaultValue: fieldKey });
  }
  return fieldKey;
}

export interface Correction {
  readonly id: string;
  readonly docType: string;
  readonly docId: string;
  readonly docNo: string | null;
  readonly reason: string;
  readonly details: CorrectionDetails;
  readonly status: CorrectionStatus;
  readonly approvalId: string | null;
  readonly requestedByUserId: string;
  readonly requestId: string;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  readonly appliedAt?: string | null;
  readonly approvalStatus?: string | null;
  /** 暴露面：只有标识与姓名。 */
  readonly applicant?: { readonly userId: string; readonly name: string };
  /** 服务端当前返回的形状；客户端用 correctionApplicant() 统一取值。 */
  readonly requestedBy?: { readonly id: string; readonly name: string };
}

/** 服务端当前返回 requestedBy，旧夹具与部分接口用 applicant；统一成一份。 */
export function correctionApplicant(
  item: Correction,
): { readonly userId: string; readonly name: string } {
  if (item.applicant !== undefined) return item.applicant;
  if (item.requestedBy !== undefined) {
    return { userId: item.requestedBy.id, name: item.requestedBy.name };
  }
  return { userId: item.requestedByUserId, name: item.requestedByUserId };
}

/** 更正是否已经回写到原单；旧记录 appliedAt 为空，只是记录。 */
export function correctionApplied(item: Correction): boolean {
  return Boolean(item.appliedAt);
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
  return dateText(value, locale);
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
