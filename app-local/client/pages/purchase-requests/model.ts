import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { lineFieldErrors, serverMessage, type Translate } from '#components/erp/messages';
import { parseNumber } from '#lib/number-parse';

import {
  parseDate,
  parseDecimal,
  today,
} from '../orders/model.js';
import type { Order } from '../orders/client.js';
import type {
  CreateRequestInput,
  LineInput,
  PurchaseRequest,
} from './client.js';

/**
 * 请购单表单的纯逻辑。金额、预计金额与表尾合计都由服务端算，这里只收原始输入、
 * 校验必填项，不推断价格也不自己加总。
 */

export interface LineDraft {
  readonly key: string;
  readonly itemId: string;
  readonly qty: string;
  readonly expectedPrice: string;
  /** R-130 第一片：这一行对应的来源销售订单行；空串表示没有来源。 */
  readonly salesOrderLineId: string;
}

export interface RequestFormValues {
  readonly requestDate: string;
  /** R-130 补记：需求日期；空串表示未填。 */
  readonly requiredDate: string;
  readonly departmentId: string;
  readonly requesterUserId: string;
  readonly projectCode: string;
  readonly customText1: string;
  readonly customText2: string;
  readonly description: string;
  readonly fileIds: readonly string[];
  readonly lines: readonly LineDraft[];
  /** R-130 第一片：来源销售订单 id；空串表示没有来源。 */
  readonly salesOrderId: string;
}

export function emptyRequestForm(): RequestFormValues {
  return {
    requestDate: today(),
    requiredDate: '',
    departmentId: '',
    requesterUserId: '',
    projectCode: '',
    customText1: '',
    customText2: '',
    description: '',
    fileIds: [],
    lines: [],
    salesOrderId: '',
  };
}

export function newLine(): LineDraft {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    itemId: '',
    qty: '',
    expectedPrice: '',
    salesOrderLineId: '',
  };
}

export function requestFormOf(request: PurchaseRequest): RequestFormValues {
  return {
    requestDate: request.requestDate,
    requiredDate: request.requiredDate ?? '',
    departmentId: request.department.id,
    requesterUserId: request.requester.userId,
    projectCode: request.projectCode ?? '',
    customText1: request.customText1 ?? '',
    customText2: request.customText2 ?? '',
    description: request.description,
    fileIds: request.files.map((file) => file.id),
    lines: request.lines.map((line, index) => ({
      key: `line-${index}-${line.id}`,
      itemId: line.itemId,
      qty: String(line.qty),
      expectedPrice: line.expectedPrice === null ? '' : String(line.expectedPrice),
      salesOrderLineId: line.salesOrderLineId ?? '',
    })),
    salesOrderId: request.salesOrderId ?? '',
  };
}

const round4 = (value: number): number =>
  Math.round((value + Number.EPSILON) * 10000) / 10000;

/**
 * R-130 第一片：从销售订单详情预填请购单（`?sourceType=order&sourceId=`）。
 * 每个「库存满足情况 = 缺料」的物料一行，数量 = max(0, 缺口 − 该物料的订单行在途请购数量)，
 * 算出来是 0 的不带；表头写请购日期当天、请购人当前账号、说明「销售订单 <单号> 缺料」。
 * 同一物料在本单有多行时合并计算缺口与在途数量，来源行取第一条缺料行（服务端要求明细不重复物品）。
 */
export function prefillRequestFromOrder(
  order: Order,
  self: { readonly userId: string },
  t: Translate,
  /** R-130 补记：页面可读评审时显示「确认交期 ?? 最迟到货日」；读不到时留空，默认值由服务端落。 */
  requiredDate = '',
): { readonly values: RequestFormValues; readonly noShortage: boolean } {
  interface MaterialShortage {
    readonly lineId: string;
    readonly shortageQty: number;
    requested: number;
  }
  const shortages = new Map<string, MaterialShortage>();
  let hasShortage = false;
  for (const line of order.lines) {
    if (line.stockSatisfaction?.status !== 'shortage') continue;
    hasShortage = true;
    const existing = shortages.get(line.itemId);
    if (existing === undefined) {
      shortages.set(line.itemId, {
        lineId: line.id,
        shortageQty: line.stockSatisfaction.shortageQty ?? 0,
        requested: line.purchaseRequestedQty ?? 0,
      });
    } else {
      existing.requested += line.purchaseRequestedQty ?? 0;
    }
  }
  const lines: LineDraft[] = [];
  for (const [itemId, shortage] of shortages) {
    const qty = round4(Math.max(0, shortage.shortageQty - shortage.requested));
    if (qty <= 0) continue;
    lines.push({
      key: `source-${shortage.lineId}`,
      itemId,
      qty: String(qty),
      expectedPrice: '',
      salesOrderLineId: shortage.lineId,
    });
  }
  return {
    values: {
      requestDate: today(),
      requiredDate,
      departmentId: '',
      requesterUserId: self.userId,
      projectCode: '',
      customText1: '',
      customText2: '',
      description: t('purchaseRequests.prefill.description', { docNo: order.orderNo }),
      fileIds: [],
      lines,
      salesOrderId: order.id,
    },
    noShortage: !hasShortage,
  };
}

export function validateRequestForm(
  values: RequestFormValues,
  t: Translate,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.departmentId)
    errors.departmentId = t('purchaseRequests.errors.departmentRequired');
  if (!values.requesterUserId)
    errors.requesterUserId = t('purchaseRequests.errors.requesterRequired');
  if (!values.requestDate.trim())
    errors.requestDate = t('purchaseRequests.errors.dateRequired');
  else if (!parseDate(values.requestDate))
    errors.requestDate = t('purchaseRequests.errors.dateInvalid');
  if (values.requiredDate.trim() && !parseDate(values.requiredDate))
    errors.requiredDate = t('purchaseRequests.errors.dateInvalid');
  if (values.lines.length === 0)
    errors.lines = t('purchaseRequests.errors.linesRequired');
  const uses = new Map<string, number>();
  for (const line of values.lines)
    uses.set(line.itemId, (uses.get(line.itemId) ?? 0) + 1);
  for (const line of values.lines) {
    if (!line.itemId)
      errors[`item-${line.key}`] = t('purchaseRequests.errors.itemRequired');
    else if ((uses.get(line.itemId) ?? 0) > 1)
      errors[`item-${line.key}`] = t('purchaseRequests.errors.itemDuplicated');
    if (!line.qty.trim())
      errors[`qty-${line.key}`] = t('purchaseRequests.errors.qtyRequired');
    else {
      const qty = parseDecimal(line.qty);
      if (qty === undefined || qty <= 0)
        errors[`qty-${line.key}`] = t('purchaseRequests.errors.qtyInvalid');
    }
    if (line.expectedPrice.trim()) {
      // 服务端 LineInput.expectedPrice 是 nonnegative()，列是 decimal(18,2)。
      const price = parseNumber(line.expectedPrice, { min: 0, decimals: 2 });
      if (price === undefined)
        errors[`expectedPrice-${line.key}`] = t(
          'purchaseRequests.errors.priceInvalid',
        );
    }
  }
  return errors;
}

function text(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * 发给端点的形状：明细行只送原始输入，金额与合计交给服务端。
 * 需求日期只有用户亲手改过才提交；未改动时不带这个键，带来源的新建由服务端算默认值落库。
 */
export function requestInputOf(
  values: RequestFormValues,
  options: { readonly requiredDateTouched?: boolean } = {},
): {
  readonly header: CreateRequestInput;
  readonly lines: readonly LineInput[];
} {
  const requiredDate = options.requiredDateTouched === true
    ? (text(values.requiredDate) ?? null)
    : undefined;
  const header: CreateRequestInput = {
    requestDate: values.requestDate.trim(),
    ...(requiredDate === undefined ? {} : { requiredDate }),
    departmentId: values.departmentId,
    requesterUserId: values.requesterUserId,
    description: values.description.trim(),
    fileIds: [...values.fileIds],
    ...(text(values.salesOrderId) ? { salesOrderId: text(values.salesOrderId) } : {}),
    ...(text(values.projectCode) ? { projectCode: text(values.projectCode) } : {}),
    ...(text(values.customText1)
      ? { customText1: text(values.customText1) }
      : {}),
    ...(text(values.customText2)
      ? { customText2: text(values.customText2) }
      : {}),
  };
  const lines = values.lines.map((line) => ({
    itemId: line.itemId,
    qty: Number(line.qty),
    ...(line.expectedPrice.trim()
      ? { expectedPrice: Number(line.expectedPrice) }
      : {}),
    ...(text(line.salesOrderLineId)
      ? { salesOrderLineId: text(line.salesOrderLineId) }
      : {}),
  }));
  return { header, lines };
}

/** 服务端的规则码落到哪一项下面；提示用服务端翻好的那句话。 */
export function requestFieldErrors(
  error: unknown,
  lines?: readonly { readonly key: string }[],
  t?: Translate,
): FieldErrors {
  if (!(error instanceof ApiClientError)) return {};
  const message = serverMessage(error);
  const positioned = lineFieldErrors(
    error,
    message,
    ({ line, field }) => {
      const key = lines?.[line - 1]?.key;
      return key === undefined ? undefined : `${field}-${key}`;
    },
    t,
  );
  if (positioned !== undefined) return positioned;
  switch (error.reason) {
    case 'DEPARTMENT_NOT_FOUND':
    case 'DEPARTMENT_INACTIVE':
      return { departmentId: message };
    case 'PURCHASE_REQUEST_PERSON_INVALID':
      return { requesterUserId: message };
    case 'PURCHASE_REQUEST_DICT_CODE_INVALID':
      return { projectCode: message };
    case 'ITEM_NOT_FOUND':
    case 'ITEM_INACTIVE':
    case 'PURCHASE_REQUEST_LINE_INVALID':
      return { lines: message };
    case 'FILE_NOT_FOUND':
    case 'FILE_UNAVAILABLE':
    case 'FILE_TOO_MANY':
      return { fileIds: message };
    default:
      return {};
  }
}
