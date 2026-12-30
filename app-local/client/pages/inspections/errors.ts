import { ApiClientError } from '@nocobase/app-client';

import { errorText, type Translate } from '#components/erp/messages';

/**
 * 检验单（含 IPQC / FQC）的服务端原因码 → 中文词条。
 * 与 quality/ticket-errors.ts 同一套「按码取词条」做法：400/422 的英文原文不端给用户。
 */
const MESSAGES: Readonly<Record<string, string>> = {
  INSPECTION_NOT_FOUND: 'inspections.errors.notFound',
  INSPECTION_NOT_PENDING: 'inspections.errors.notPending',
  INSPECTION_NOT_COMPLETED: 'inspections.errors.notCompleted',
  INSPECTION_REFERENCED: 'inspections.errors.referenced',
  INSPECTION_SOURCE_INVALID: 'inspections.errors.sourceInvalid',
  INSPECTION_RELEASABLE_EXCEED: 'inspections.errors.releasableExceed',
  INSPECTION_VERDICT_INVALID: 'inspections.errors.verdictInvalid',
  FQC_NOT_RELEASABLE: 'inspections.errors.fqcNotReleasable',
  FQC_RELEASABLE_EXCEED: 'inspections.errors.fqcReleasableExceed',
  FQC_RECEIVED_EXCEED: 'inspections.errors.fqcReceivedExceed',
  IQC_ORDER_INVALID: 'inspections.errors.orderInvalid',
};

/** 400/422 是字段校验，统一说中文；fieldViolations 的英文 description 不展示。 */
const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  400: 'inspections.errors.invalidInput',
  401: 'erp.errors.session',
  403: 'erp.errors.denied',
  404: 'erp.errors.notFound',
  409: 'erp.errors.conflict',
  422: 'inspections.errors.invalidInput',
};

/** 认得原因码按码取词条；其余按状态码给中文，都不端英文原话。 */
export function inspectionErrorText(error: unknown, t: Translate): string {
  if (error instanceof ApiClientError) {
    if (error.reason && Object.hasOwn(MESSAGES, error.reason))
      return t(MESSAGES[error.reason]);
    if (Object.hasOwn(STATUS_MESSAGES, error.status))
      return t(STATUS_MESSAGES[error.status]);
  }
  return errorText(error, t);
}

/**
 * 把 fieldViolations 的字段名收成一组，供对话框把提示放到对应控件下面。
 * 只取 field，不取英文 description —— 那是给开发者看的，不是给用户看的。
 */
export function inspectionViolationFields(error: unknown): ReadonlySet<string> {
  const fields = new Set<string>();
  if (!(error instanceof ApiClientError)) return fields;
  const body = (
    error.payload as { error?: { fieldViolations?: unknown } } | undefined
  )?.error;
  const violations = body?.fieldViolations;
  if (!Array.isArray(violations)) return fields;
  for (const violation of violations) {
    const field = (violation as { field?: unknown } | null)?.field;
    if (typeof field === 'string' && field) fields.add(field);
  }
  return fields;
}
