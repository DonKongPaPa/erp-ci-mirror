import { dateTimeText } from '#lib/format';

import { CORRECTION_FIELD_LABEL_KEYS } from './correction-shared.js';

/**
 * R-079 操作记录的共用类型与变更明细渲染。两个查看入口（单据详情的时间线页签、
 * 全局查询页的表格）读同一个 `OperationLog` 形状，字段严格按服务端的
 * `operation-logs-schemas.ts`：只认这里列出的键，不猜没有回的值。
 */
export interface OperationLogActor {
  readonly actorId: string;
  readonly actorName: string;
}

export interface OperationLogChange {
  readonly field: string;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly changed?: true;
}

export interface OperationLogChangeSummary {
  readonly changed: readonly OperationLogChange[];
}

export interface OperationLog {
  readonly id: string;
  readonly at: string;
  readonly actor: OperationLogActor;
  readonly docType: string;
  readonly docId: string | null;
  readonly docNo: string | null;
  readonly action: string;
  readonly changeSummary: unknown;
  readonly reason: string | null;
  readonly requestId: string;
}

export interface OperationLogPage {
  readonly items: readonly OperationLog[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * 变更明细里的原始字段名 → 词条键。服务端存原始键，翻译只在展示层做；
 * 映射表里没有的键原样显示，不猜词条。能复用已有域词条的就复用，缺的总数量单独补。
 */
export const CHANGE_FIELD_KEYS: Readonly<Record<string, string>> = {
  ...CORRECTION_FIELD_LABEL_KEYS,
  status: 'operationLog.changeFields.status',
  totalQty: 'operationLog.changeFields.totalQty',
  requestDate: 'purchaseRequests.fields.requestDate',
  requiredDate: 'purchaseRequests.fields.requiredDate',
  departmentId: 'purchaseRequests.fields.department',
  requesterUserId: 'purchaseRequests.fields.requester',
  description: 'purchaseRequests.fields.description',
  // 订单 / 请购 / 库存 / 财务四类单据的常见字段；服务端只存原始键，展示层统一翻译。
  stockDocId: 'operationLog.changeFields.stockDocId',
  supplyId: 'operationLog.changeFields.supplyId',
  supplierId: 'operationLog.changeFields.supplierId',
  customerId: 'operationLog.changeFields.customerId',
  warehouseId: 'operationLog.changeFields.warehouseId',
  itemId: 'operationLog.changeFields.itemId',
  settlementCode: 'operationLog.changeFields.settlementCode',
  submittedAt: 'operationLog.changeFields.submittedAt',
  payableTotal: 'operationLog.changeFields.payableTotal',
  taxIncludedTotal: 'operationLog.changeFields.taxIncludedTotal',
  taxExcludedTotal: 'operationLog.changeFields.taxExcludedTotal',
  taxTotal: 'operationLog.changeFields.taxTotal',
  discountAmount: 'operationLog.changeFields.discountAmount',
  projectCode: 'operationLog.changeFields.projectCode',
  customerOrderNo: 'operationLog.changeFields.customerOrderNo',
  orderDate: 'operationLog.changeFields.orderDate',
  remark: 'operationLog.changeFields.remark',
  qty: 'operationLog.changeFields.qty',
  batchNo: 'operationLog.changeFields.batchNo',
  bizDocType: 'operationLog.changeFields.bizDocType',
  bizDocNo: 'operationLog.changeFields.bizDocNo',
  printStatus: 'operationLog.changeFields.printStatus',
  customerConfirmMethod: 'operationLog.changeFields.customerConfirmMethod',
  customerConfirmedAt: 'operationLog.changeFields.customerConfirmedAt',
  customerConfirmNote: 'operationLog.changeFields.customerConfirmNote',
  customerConfirmFiles: 'operationLog.changeFields.customerConfirmFiles',
  returnDocNos: 'operationLog.changeFields.returnDocNos',
  returnAmount: 'operationLog.changeFields.returnAmount',
  periodAmount: 'operationLog.changeFields.periodAmount',
  reconDate: 'operationLog.changeFields.reconDate',
  expectedPayDate: 'operationLog.changeFields.expectedPayDate',
  // R-120 第一片：草稿放开后出现的变更字段与请购单的三个字段名。
  upstreamSalesOrderId: 'operationLog.changeFields.upstreamSalesOrderId',
  lineCount: 'operationLog.changeFields.lineCount',
  estimatedTotal: 'operationLog.changeFields.estimatedTotal',
  deptName: 'operationLog.changeFields.deptName',
  purchaseRequestId: 'operationLog.changeFields.purchaseRequestId',
  // R-099：FQC 新建操作记录里的场景与检验日期，复用检验域词条。
  scene: 'inspections.fields.scene',
  inspectionDate: 'inspections.fields.inspectionDate',
};

/** 枚举值 → 词条键；同样未知值兜底原样显示。 */
export const CHANGE_VALUE_KEYS: Readonly<Record<string, string>> = {
  draft: 'purchaseRequests.status.draft',
  approving: 'purchaseRequests.status.approving',
  ordered: 'operationLog.changeValues.ordered',
  cancelled: 'operationLog.changeValues.cancelled',
  approved: 'operationLog.changeValues.approved',
  rejected: 'operationLog.changeValues.rejected',
  void: 'operationLog.changeValues.void',
  posted: 'operationLog.changeValues.posted',
  confirmed: 'operationLog.changeValues.confirmed',
  returned: 'operationLog.changeValues.returned',
  pending: 'operationLog.changeValues.pending',
  processing: 'operationLog.changeValues.processing',
  partial: 'operationLog.changeValues.partial',
  received: 'operationLog.changeValues.received',
  shipped: 'operationLog.changeValues.shipped',
  wechat: 'salesOrders.customerConfirm.methods.wechat',
  phone: 'salesOrders.customerConfirm.methods.phone',
  email: 'salesOrders.customerConfirm.methods.email',
  written: 'salesOrders.customerConfirm.methods.written',
  in_person: 'salesOrders.customerConfirm.methods.in_person',
  other: 'salesOrders.customerConfirm.methods.other',
  sales_order: 'operationLog.changeValues.salesOrder',
  purchase_order: 'operationLog.changeValues.purchaseOrder',
  receivable_recon: 'operationLog.changeValues.receivableRecon',
  sales_return: 'operationLog.changeValues.salesReturn',
  // R-099：检验场景枚举值复用检验域词条；未知值仍原样兜底。
  iqc: 'inspections.scene.iqc',
  ipqc: 'inspections.scene.ipqc',
  fqc: 'inspections.scene.fqc',
  oqc: 'inspections.scene.oqc',
  free: 'inspections.scene.free',
};

type Translate = (
  key: string,
  options?: { defaultValue?: string },
) => string;

/** 命中映射表才翻译；没命中就把原始键或值原样还回去。 */
export function localized(
  raw: string,
  keys: Readonly<Record<string, string>>,
  t: Translate,
): string {
  const key = keys[raw];
  return key === undefined ? raw : t(key, { defaultValue: raw });
}

/** 改前改后都为空（null / undefined / 空串）视为「没变」，不进变更摘要。 */
const isBlankChangeValue = (value: unknown): boolean =>
  value === null || value === undefined || value === '';

function hasVisibleChange(entry: OperationLogChange): boolean {
  const hasBefore = Object.hasOwn(entry, 'before');
  const hasAfter = Object.hasOwn(entry, 'after');
  if (!hasBefore && !hasAfter) return true;
  if (!hasBefore) return !isBlankChangeValue(entry.after);
  if (!hasAfter) return !isBlankChangeValue(entry.before);
  return !(isBlankChangeValue(entry.before) && isBlankChangeValue(entry.after));
}

/** `changeSummary` 只接受 `{ changed: [...] }`；形状不对就当没有明细，不自己造条目。 */
export function changeEntries(value: unknown): readonly OperationLogChange[] {
  if (value === null || typeof value !== 'object' || !('changed' in value))
    return [];
  const changed = (value as { changed?: unknown }).changed;
  if (!Array.isArray(changed)) return [];
  return changed
    .filter(
      (entry): entry is OperationLogChange =>
        entry !== null &&
        typeof entry === 'object' &&
        'field' in entry &&
        typeof (entry as { field?: unknown }).field === 'string',
    )
    .filter(hasVisibleChange);
}

/** 只把带时区的完整时间戳当时刻；`2026-11-30` 这类日期值原样显示。 */
const ISO_INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/u;
/** 裸 UUID 是内部标识，不当作给人看的名字上屏。 */
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

function formatChangeTime(raw: string, locale: string): string {
  return dateTimeText(raw, locale);
}

/**
 * 有值就照值显示；没有回的那一侧写破折号，不把它当成空串或 0。
 * 字符串再分三类：ISO 时刻按 Asia/Shanghai 格式化、UUID 不原样上屏、枚举走词条。
 */
export function shownValue(
  value: unknown,
  asText: (raw: string) => string,
  locale: string,
  internalIdText: string,
): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string') {
    if (ISO_INSTANT.test(value)) return formatChangeTime(value, locale);
    if (UUID.test(value)) return internalIdText;
    return asText(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/** 一条改动的文字：`字段: 改前 → 改后`；只有「改过」标记时写「已修改」。 */
function entryText(
  entry: OperationLogChange,
  t: Translate,
  locale: string,
): string {
  const fieldLabel = localized(entry.field, CHANGE_FIELD_KEYS, t);
  const valueLabel = (raw: string) => localized(raw, CHANGE_VALUE_KEYS, t);
  const internalIdText = t('operationLog.changeValues.internalId');
  const hasBefore = Object.hasOwn(entry, 'before');
  const hasAfter = Object.hasOwn(entry, 'after');
  const before = hasBefore
    ? shownValue(entry.before, valueLabel, locale, internalIdText)
    : '—';
  const after = hasAfter
    ? shownValue(entry.after, valueLabel, locale, internalIdText)
    : '—';
  return hasBefore || hasAfter
    ? `${fieldLabel}: ${before} → ${after}`
    : `${fieldLabel}: ${t('operationLog.changed')}`;
}

/** 表格摘要列的纯文本；没有明细返回空串，由调用方画破折号。 */
export function changeSummaryText(
  value: unknown,
  t: Translate,
  locale: string,
): string {
  const entries = changeEntries(value);
  if (entries.length === 0) return '';
  return entries.map((entry) => entryText(entry, t, locale)).join('; ');
}
