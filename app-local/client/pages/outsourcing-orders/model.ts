import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { serverMessage, type Translate } from '#components/erp/messages';

import {
  parseDate,
  parseDecimal,
  today,
} from '../orders/model.js';
import type {
  CreateOutsourceInput,
  OutsourcingOrder,
  OutsourceLineInput,
} from './client.js';

/**
 * 委外单表单的纯逻辑：只收原始输入，数量上限、仓库/供应商在用、状态流转一律交给服务端。
 * 规则码逐条映射成中文提示；文件里的键与 `client/locales/*` 的 outsourcing.errors 对应。
 */
export interface OutsourceLineDraft {
  readonly key: string;
  readonly itemId: string;
  readonly itemLabel: string;
  /** 物料单位，给数量框做单位后缀；拿不到就是空串。 */
  readonly unitCode: string;
  readonly batchNo: string;
  readonly productionDate: string;
  readonly expiryDate: string;
  readonly qty: string;
  readonly note: string;
}
export interface OutsourcingFormValues {
  readonly recordDate: string;
  readonly sourceWarehouseId: string;
  readonly targetWarehouseId: string;
  readonly partnerId: string;
  readonly processingFee: string;
  readonly remark: string;
  readonly productLines: readonly OutsourceLineDraft[];
  readonly materialLines: readonly OutsourceLineDraft[];
}

export function emptyOutsourcingForm(): OutsourcingFormValues {
  return {
    recordDate: today(),
    sourceWarehouseId: '',
    targetWarehouseId: '',
    partnerId: '',
    processingFee: '',
    remark: '',
    productLines: [],
    materialLines: [],
  };
}

export function newOutsourceLine(key: string): OutsourceLineDraft {
  return {
    key,
    itemId: '',
    itemLabel: '',
    unitCode: '',
    batchNo: '',
    productionDate: '',
    expiryDate: '',
    qty: '',
    note: '',
  };
}

export function outsourceFormOf(order: OutsourcingOrder): OutsourcingFormValues {
  const lines = (rows: OutsourcingOrder['productLines']): OutsourceLineDraft[] =>
    rows.map((line, index) => ({
      key: `line-${index}-${line.id}`,
      itemId: line.itemId,
      itemLabel: `${line.item.code} ${line.item.name}`,
      unitCode: line.item.unitCode ?? '',
      batchNo: line.batchNo ?? '',
      productionDate: line.productionDate ?? '',
      expiryDate: line.expiryDate ?? '',
      qty: String(line.qty),
      note: line.note ?? '',
    }));
  return {
    recordDate: order.recordDate,
    sourceWarehouseId: order.sourceWarehouseId,
    targetWarehouseId: order.targetWarehouseId,
    partnerId: order.partnerId,
    processingFee:
      order.processingFee === undefined || order.processingFee === null
        ? ''
        : String(order.processingFee),
    remark: order.remark,
    productLines: lines(order.productLines),
    materialLines: lines(order.materialLines),
  };
}

export function validateOutsourcingForm(
  values: OutsourcingFormValues,
  t: Translate,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.recordDate.trim())
    errors.recordDate = t('outsourcing.errors.dateRequired');
  else if (!parseDate(values.recordDate))
    errors.recordDate = t('outsourcing.errors.dateInvalid');
  if (!values.partnerId) errors.partnerId = t('outsourcing.errors.partnerRequired');
  if (!values.sourceWarehouseId)
    errors.sourceWarehouseId = t('outsourcing.errors.warehouseRequired');
  if (!values.targetWarehouseId)
    errors.targetWarehouseId = t('outsourcing.errors.warehouseRequired');
  if (values.processingFee.trim()) {
    const fee = Number(values.processingFee);
    if (!Number.isFinite(fee) || fee < 0)
      errors.processingFee = t('outsourcing.errors.feeInvalid');
  }
  if (values.productLines.length === 0)
    errors.productLines = t('outsourcing.errors.productRequired');
  if (values.materialLines.length === 0)
    errors.materialLines = t('outsourcing.errors.materialRequired');

  const check = (lines: readonly OutsourceLineDraft[]): void => {
    const used = new Set<string>();
    for (const line of lines) {
      const at = (suffix: string) => `${suffix}-${line.key}`;
      if (!line.itemId) errors[at('itemId')] = t('outsourcing.errors.itemRequired');
      if (used.has(line.itemId))
        errors[at('itemId')] = t('outsourcing.errors.itemDuplicated');
      used.add(line.itemId);
      const qty = parseDecimal(line.qty);
      if (qty === undefined || qty <= 0)
        errors[at('qty')] = t('outsourcing.errors.qtyPositive');
      if (line.productionDate && line.expiryDate && line.expiryDate < line.productionDate)
        errors[at('expiryDate')] = t('outsourcing.errors.expiryBeforeProduction');
      if ([...(line.note ?? '')].length > 500)
        errors[at('note')] = t('outsourcing.errors.noteTooLong');
    }
  };
  check(values.productLines);
  check(values.materialLines);
  return errors;
}

function lineInputsOf(
  lines: readonly OutsourceLineDraft[],
): readonly OutsourceLineInput[] {
  return lines.map((line) => ({
    itemId: line.itemId,
    batchNo: line.batchNo,
    productionDate: line.productionDate || null,
    expiryDate: line.expiryDate || null,
    qty: Number(line.qty),
    ...(line.note.trim() ? { note: line.note.trim() } : {}),
  }));
}

/** 没有 feeView 的会话连这个键都不发。 */
export function createInputOf(
  values: OutsourcingFormValues,
  withFee: boolean,
): CreateOutsourceInput {
  return {
    recordDate: values.recordDate.trim(),
    sourceWarehouseId: values.sourceWarehouseId,
    targetWarehouseId: values.targetWarehouseId,
    partnerId: values.partnerId,
    ...(withFee
      ? { processingFee: values.processingFee.trim() === '' ? null : Number(values.processingFee) }
      : {}),
    ...(values.remark.trim() ? { remark: values.remark.trim() } : {}),
    productLines: lineInputsOf(values.productLines),
    materialLines: lineInputsOf(values.materialLines),
  };
}

/** 设计里的十个规则码逐条给中文提示；服务端翻好的那句在拿不到键时兜底。 */
const RULE_KEYS: Readonly<Record<string, string>> = {
  OUTSOURCE_NOT_FOUND: 'outsourcing.errors.notFound',
  OUTSOURCE_STATE_INVALID: 'outsourcing.errors.stateInvalid',
  OUTSOURCE_ISSUE_EXCEED: 'outsourcing.errors.issueExceed',
  OUTSOURCE_RECEIPT_EXCEED: 'outsourcing.errors.receiptExceed',
  OUTSOURCE_QTY_INVALID: 'outsourcing.errors.qtyInvalid',
  OUTSOURCE_WAREHOUSE_INVALID: 'outsourcing.errors.warehouseInvalid',
  OUTSOURCE_PARTNER_INVALID: 'outsourcing.errors.partnerInvalid',
  OUTSOURCE_ALREADY_RECEIVED: 'outsourcing.errors.alreadyReceived',
  OUTSOURCE_NOT_DRAFT: 'outsourcing.errors.notDraft',
  OUTSOURCE_FEE_FORBIDDEN: 'outsourcing.errors.feeForbidden',
};
const RULE_FIELDS: Readonly<Record<string, string>> = {
  OUTSOURCE_WAREHOUSE_INVALID: 'sourceWarehouseId',
  OUTSOURCE_PARTNER_INVALID: 'partnerId',
  OUTSOURCE_ISSUE_EXCEED: 'materialLines',
  OUTSOURCE_RECEIPT_EXCEED: 'productLines',
  OUTSOURCE_QTY_INVALID: 'lines',
};

export function ruleMessage(error: unknown, t: Translate): string {
  const reason = error instanceof ApiClientError ? error.reason : undefined;
  const key = reason ? RULE_KEYS[reason] : undefined;
  return key ? t(key) : (serverMessage(error) ?? t('erp.errors.generic'));
}

/** 字段级规则落到对应项；状态、幂等、越权这类整体错误由页面用 ruleMessage 出提示。 */
export function outsourceFieldErrors(error: unknown, t: Translate): FieldErrors {
  if (!(error instanceof ApiClientError)) return {};
  const field = error.reason ? RULE_FIELDS[error.reason] : undefined;
  if (!field) return {};
  return { [field]: ruleMessage(error, t) };
}
