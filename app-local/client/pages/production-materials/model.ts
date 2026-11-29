import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { errorText, type Translate } from '#components/erp/messages';

import type { CreateIssueBody, CreateReturnBody } from './client.js';

/** 明细一行的表单值。服务端给的 plannedQty / issuedQty 是只读事实，页面不自行推算。 */
export interface IssueLineDraft {
  readonly key: string;
  readonly itemId: string;
  readonly itemLabel: string;
  readonly plannedQty: number;
  readonly bomNodeId: string;
  readonly issuedQty: number;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly qty: string;
  readonly note: string;
}
export interface IssueFormValues {
  readonly workOrderId: string;
  readonly workOrderLabel: string;
  readonly issueDate: string;
  readonly warehouseId: string;
  readonly remark: string;
  readonly lines: readonly IssueLineDraft[];
}
export interface ReturnLineDraft {
  readonly key: string;
  readonly issueLineId: string;
  readonly itemId: string;
  readonly itemLabel: string;
  readonly issuedQty: number;
  readonly returnedQty: number;
  readonly qty: string;
  readonly note: string;
}
export interface ReturnFormValues {
  readonly workOrderId: string;
  readonly workOrderLabel: string;
  readonly returnDate: string;
  readonly warehouseId: string;
  readonly remark: string;
  readonly lines: readonly ReturnLineDraft[];
}

export function emptyIssueForm(today: string): IssueFormValues {
  return { workOrderId: '', workOrderLabel: '', issueDate: today, warehouseId: '', remark: '', lines: [] };
}
export function emptyReturnForm(today: string): ReturnFormValues {
  return { workOrderId: '', workOrderLabel: '', returnDate: today, warehouseId: '', remark: '', lines: [] };
}

/** 正数、最多四位小数；与服务端 decimal(18,4) 对应。 */
export function parseQty(text: string): number | undefined {
  const value = (text ?? '').trim();
  if (!/^\d+(\.\d{1,4})?$/u.test(value)) return undefined;
  const number = Number(value);
  return number > 0 ? number : undefined;
}

const MAX = { remark: 1000, note: 500 } as const;

export function validateIssueForm(values: IssueFormValues, t: Translate): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.workOrderId) errors.workOrderId = t('erp.form.required');
  if (!values.warehouseId) errors.warehouseId = t('erp.form.required');
  if ([...values.remark.trim()].length > MAX.remark)
    errors.remark = t('productionMaterials.errors.remarkTooLong');
  if (values.lines.length === 0) errors.lines = t('productionMaterials.errors.linesRequired');
  for (const line of values.lines) {
    if (!line.itemId) errors[`item-${line.key}`] = t('erp.form.required');
    if (!line.qty.trim()) errors[`qty-${line.key}`] = t('erp.form.required');
    else if (parseQty(line.qty) === undefined)
      errors[`qty-${line.key}`] = t('productionMaterials.errors.qtyInvalid');
    if (line.issuedQty + (parseQty(line.qty) ?? 0) > line.plannedQty)
      errors[`qty-${line.key}`] = t('productionMaterials.errors.qtyExceed');
    if ([...(line.note ?? '').trim()].length > MAX.note)
      errors[`note-${line.key}`] = t('productionMaterials.errors.noteTooLong');
  }
  return errors;
}

export function validateReturnForm(values: ReturnFormValues, t: Translate): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.workOrderId) errors.workOrderId = t('erp.form.required');
  if (!values.warehouseId) errors.warehouseId = t('erp.form.required');
  if ([...values.remark.trim()].length > MAX.remark)
    errors.remark = t('productionMaterials.errors.remarkTooLong');
  if (values.lines.length === 0) errors.lines = t('productionMaterials.errors.linesRequired');
  for (const line of values.lines) {
    if (!line.issueLineId) errors[`return-${line.key}`] = t('erp.form.required');
    if (!line.qty.trim()) errors[`return-${line.key}`] = t('erp.form.required');
    else {
      const qty = parseQty(line.qty);
      if (qty === undefined) errors[`return-${line.key}`] = t('productionMaterials.errors.qtyInvalid');
      else if (qty > line.issuedQty - line.returnedQty)
        errors[`return-${line.key}`] = t('productionMaterials.errors.returnExceed');
    }
    if ([...(line.note ?? '').trim()].length > MAX.note)
      errors[`note-${line.key}`] = t('productionMaterials.errors.noteTooLong');
  }
  return errors;
}

/** 表单值 → 请求体；只送 schemas 接受的键，数量换成 number。 */
export function issueInputOf(values: IssueFormValues): CreateIssueBody {
  return {
    workOrderId: values.workOrderId,
    ...(values.issueDate ? { issueDate: values.issueDate } : {}),
    warehouseId: values.warehouseId,
    remark: values.remark.trim(),
    lines: values.lines.map((line) => ({
      itemId: line.itemId,
      plannedQty: line.plannedQty,
      ...(line.bomNodeId ? { bomNodeId: line.bomNodeId } : {}),
      qty: parseQty(line.qty) ?? 0,
      ...(line.batchNo.trim() ? { batchNo: line.batchNo.trim() } : {}),
      note: line.note.trim(),
    })),
  };
}

export function returnInputOf(values: ReturnFormValues): CreateReturnBody {
  return {
    workOrderId: values.workOrderId,
    ...(values.returnDate ? { returnDate: values.returnDate } : {}),
    warehouseId: values.warehouseId,
    remark: values.remark.trim(),
    lines: values.lines.map((line) => ({
      issueLineId: line.issueLineId,
      qty: parseQty(line.qty) ?? 0,
      itemId: line.itemId,
      note: line.note.trim(),
    })),
  };
}

/** 规则码逐条映射成中文/英文文案；未知码回落到框架错误文案。 */
export const RULE_HINTS: Readonly<Record<string, string>> = {
  ISSUE_NOT_FOUND: 'productionMaterials.errors.rules.ISSUE_NOT_FOUND',
  ISSUE_WORK_ORDER_INVALID: 'productionMaterials.errors.rules.ISSUE_WORK_ORDER_INVALID',
  ISSUE_WAREHOUSE_INVALID: 'productionMaterials.errors.rules.ISSUE_WAREHOUSE_INVALID',
  ISSUE_QTY_INVALID: 'productionMaterials.errors.rules.ISSUE_QTY_INVALID',
  ISSUE_NOT_DRAFT: 'productionMaterials.errors.rules.ISSUE_NOT_DRAFT',
  RETURN_ISSUE_REQUIRED: 'productionMaterials.errors.rules.RETURN_ISSUE_REQUIRED',
  RETURN_ISSUE_MISMATCH: 'productionMaterials.errors.rules.RETURN_ISSUE_MISMATCH',
  RETURN_EXCEED_ISSUED: 'productionMaterials.errors.rules.RETURN_EXCEED_ISSUED',
  RECEIPT_NO_GOOD: 'productionMaterials.errors.rules.RECEIPT_NO_GOOD',
  RECEIPT_EXCEED_GOOD: 'productionMaterials.errors.rules.RECEIPT_EXCEED_GOOD',
  ISSUE_BOM_NOT_EFFECTIVE: 'productionMaterials.errors.rules.ISSUE_BOM_NOT_EFFECTIVE',
  STOCK_INSUFFICIENT: 'productionMaterials.errors.rules.STOCK_INSUFFICIENT',
};

export function errorHint(error: unknown, t: Translate): string {
  if (error instanceof ApiClientError && error.reason !== undefined) {
    const key = RULE_HINTS[error.reason];
    if (key !== undefined) return t(key);
  }
  return errorText(error, t);
}

export const isNotDraft = (error: unknown): boolean =>
  error instanceof ApiClientError && error.reason === 'ISSUE_NOT_DRAFT';
