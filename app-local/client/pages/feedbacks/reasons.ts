import { ApiClientError } from '@nocobase/app-client';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * 服务端 `routes/quality.ts` 抛出的反馈组原因码全集。
 * 与 `tests/client/quality-feedback-rule-codes.test.ts` 的权威清单逐条对照。
 */
export const FEEDBACK_RULE_REASONS = [
  'CUSTOMER_REQUIRED',
  'TOO_MANY_ATTACHMENTS',
  'OPERATION_KEY_REQUIRED',
  'OPERATION_CONFLICT',
  'FEEDBACK_CONFLICT',
  'EMPTY_UPDATE',
  'ATTACHMENT_NOT_AVAILABLE',
  'ATTACHMENT_NOT_FOUND',
  'FEEDBACK_NOT_OPEN',
  'FEEDBACK_DISPATCHED',
  'FEEDBACK_ALREADY_RECORDED',
  'FEEDBACK_NOT_FOUND',
  'FILE_TOO_LARGE',
  'FILE_TYPE_NOT_ALLOWED',
  'ATTACHMENT_QUOTA_EXCEEDED',
  'UPLOAD_BUSY',
  'ATTACHMENT_TYPE_MISMATCH',
  'FILE_REQUIRED',
  'INVALID_MULTIPART',
  'UNSUPPORTED_MEDIA_TYPE',
  'PRINCIPAL_REQUIRED',
  'AUTHORIZATION_DENIED',
  'READ_FORBIDDEN',
  'WRITE_FORBIDDEN',
] as const;

/** 服务端的原因码到用户能看懂的一句话。400 / 409 / 413 / 415 都走这里。 */
const MESSAGES: Readonly<Record<string, string>> = {
  CUSTOMER_REQUIRED: 'feedbacks.errors.customerRequired',
  TOO_MANY_ATTACHMENTS: 'feedbacks.errors.tooManyAttachments',
  OPERATION_KEY_REQUIRED: 'feedbacks.errors.operationKey',
  OPERATION_CONFLICT: 'feedbacks.errors.operationConflict',
  FEEDBACK_CONFLICT: 'feedbacks.errors.feedbackConflict',
  EMPTY_UPDATE: 'feedbacks.errors.emptyUpdate',
  ATTACHMENT_NOT_AVAILABLE: 'feedbacks.errors.attachmentUnavailable',
  ATTACHMENT_NOT_FOUND: 'feedbacks.errors.attachmentNotFound',
  FEEDBACK_NOT_OPEN: 'feedbacks.errors.notOpen',
  FEEDBACK_DISPATCHED: 'feedbacks.errors.dispatched',
  FEEDBACK_ALREADY_RECORDED: 'feedbacks.errors.alreadyRecorded',
  FEEDBACK_NOT_FOUND: 'feedbacks.errors.notFound',
  FILE_TOO_LARGE: 'feedbacks.errors.fileTooLarge',
  FILE_TYPE_NOT_ALLOWED: 'feedbacks.errors.fileType',
  ATTACHMENT_QUOTA_EXCEEDED: 'feedbacks.errors.quotaExceeded',
  UPLOAD_BUSY: 'feedbacks.errors.uploadBusy',
  ATTACHMENT_TYPE_MISMATCH: 'feedbacks.errors.typeMismatch',
  FILE_REQUIRED: 'feedbacks.errors.fileRequired',
  INVALID_MULTIPART: 'feedbacks.errors.invalidMultipart',
  UNSUPPORTED_MEDIA_TYPE: 'feedbacks.errors.unsupportedMediaType',
  PRINCIPAL_REQUIRED: 'feedbacks.errors.principalRequired',
  AUTHORIZATION_DENIED: 'feedbacks.errors.forbidden',
  READ_FORBIDDEN: 'feedbacks.errors.forbidden',
  WRITE_FORBIDDEN: 'feedbacks.errors.forbidden',
};

/** 状态码到一句话。原因码没认出时按它给话：会话过期、内容不合规都不该让用户看到原因码。 */
const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  401: 'feedbacks.errors.session',
  400: 'feedbacks.errors.invalidInput',
  409: 'feedbacks.errors.conflict',
  422: 'feedbacks.errors.invalidInput',
};

/** 校验失败的 `INVALID_INPUT` 带每个字段的具体原因（`fieldViolations[].description`）；没有就只说请检查填写的内容。 */
function inputDetail(error: ApiClientError): string | undefined {
  const body = (error.payload as { error?: { fieldViolations?: unknown } } | undefined)
    ?.error;
  const violations = body?.fieldViolations;
  if (!Array.isArray(violations)) return undefined;
  const descriptions = violations.flatMap((violation) => {
    const description = (violation as { description?: unknown } | null)?.description;
    return typeof description === 'string' && description ? [description] : [];
  });
  return descriptions.join('; ') || undefined;
}

/**
 * 认得原因码就给对应的话；其次按状态码给话；都不是（含服务端以后新增的码）只说通用提示，
 * 原始原因码只进控制台日志，不上页面。请求根本没发出去（网络断开）时不是 `ApiClientError`，
 * 只说网络、不带英文原话。
 */
export function feedbackErrorText(error: unknown, t: Translate): string {
  if (error instanceof ApiClientError) {
    if (error.reason && Object.hasOwn(MESSAGES, error.reason)) return t(MESSAGES[error.reason]);
    if (Object.hasOwn(STATUS_MESSAGES, error.status)) {
      if (STATUS_MESSAGES[error.status] === 'feedbacks.errors.invalidInput') {
        const detail = inputDetail(error);
        if (detail) return t('feedbacks.errors.invalidInputWith', { detail });
      }
      return t(STATUS_MESSAGES[error.status]);
    }
    console.error(
      'Unmapped feedback reason: ' +
        String(error.reason ?? error.status),
    );
    return t('feedbacks.errors.generic');
  }
  return t('feedbacks.errors.network');
}
