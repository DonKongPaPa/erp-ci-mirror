import { ApiClientError } from '@nocobase/app-client';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * 服务端 `routes/quality.ts` 与相关 lifecycles 抛出的工单组原因码全集。
 * 与 `tests/client/quality-feedback-rule-codes.test.ts` 的权威清单逐条对照：
 * 新增码必须同时补这里的映射与两种语言的词条。
 */
export const QUALITY_TICKET_RULE_REASONS = [
  'INVALID_TRANSITION',
  'ASSIGNED_TO_OTHER',
  'DEPARTMENT_OUT_OF_SCOPE',
  'DEPARTMENT_DISABLED',
  'ASSIGNEE_NOT_DEPARTMENT_MEMBER',
  'TICKET_CLOSED',
  'SCREENING_ALREADY_DISPATCHED',
  'USE_REASSIGN',
  'ROUTING_RULE_MISSING',
  'AUTHORIZATION_DENIED',
  'READ_FORBIDDEN',
  'WRITE_FORBIDDEN',
  'INVALID_DATE_RANGE',
  'TICKET_NOT_FOUND',
  'DUPLICATE_CATEGORY',
  'DEPARTMENT_NOT_FOUND',
  'INVALID_REQUEST_ID',
  'PRINCIPAL_REQUIRED',
  'SCREENING_NOT_FOUND',
  'SCREENING_DRAFT_INCOMPLETE',
  'SCREENING_REVIEW_CONFLICT',
  'TICKET_NOT_WRITTEN',
  'TICKET_NOT_READABLE',
  'TICKET_VERSION_CONFLICT',
  'CONFLICT',
  'REVIEW_NOT_WRITTEN',
] as const;

/** 工单动作的服务端原因码到一句话。流转的守卫码与派单、改判的拒绝码都在这里。 */
const MESSAGES: Readonly<Record<string, string>> = {
  INVALID_TRANSITION: 'quality.ticketErrors.INVALID_TRANSITION',
  ASSIGNED_TO_OTHER: 'quality.ticketErrors.ASSIGNED_TO_OTHER',
  DEPARTMENT_OUT_OF_SCOPE: 'quality.ticketErrors.DEPARTMENT_OUT_OF_SCOPE',
  DEPARTMENT_DISABLED: 'quality.ticketErrors.DEPARTMENT_DISABLED',
  ASSIGNEE_NOT_DEPARTMENT_MEMBER:
    'quality.ticketErrors.ASSIGNEE_NOT_DEPARTMENT_MEMBER',
  TICKET_CLOSED: 'quality.ticketErrors.TICKET_CLOSED',
  SCREENING_ALREADY_DISPATCHED:
    'quality.ticketErrors.SCREENING_ALREADY_DISPATCHED',
  USE_REASSIGN: 'quality.ticketErrors.USE_REASSIGN',
  ROUTING_RULE_MISSING: 'quality.ticketErrors.ROUTING_RULE_MISSING',
  AUTHORIZATION_DENIED: 'quality.ticketErrors.forbidden',
  READ_FORBIDDEN: 'quality.ticketErrors.forbidden',
  WRITE_FORBIDDEN: 'quality.ticketErrors.forbidden',
  INVALID_DATE_RANGE: 'quality.ticketErrors.INVALID_DATE_RANGE',
  TICKET_NOT_FOUND: 'quality.ticketErrors.TICKET_NOT_FOUND',
  DUPLICATE_CATEGORY: 'quality.ticketErrors.DUPLICATE_CATEGORY',
  DEPARTMENT_NOT_FOUND: 'quality.ticketErrors.DEPARTMENT_NOT_FOUND',
  INVALID_REQUEST_ID: 'quality.ticketErrors.INVALID_REQUEST_ID',
  PRINCIPAL_REQUIRED: 'quality.ticketErrors.PRINCIPAL_REQUIRED',
  SCREENING_NOT_FOUND: 'quality.ticketErrors.SCREENING_NOT_FOUND',
  SCREENING_DRAFT_INCOMPLETE:
    'quality.ticketErrors.SCREENING_DRAFT_INCOMPLETE',
  SCREENING_REVIEW_CONFLICT: 'quality.ticketErrors.SCREENING_REVIEW_CONFLICT',
  TICKET_NOT_WRITTEN: 'quality.ticketErrors.TICKET_NOT_WRITTEN',
  TICKET_NOT_READABLE: 'quality.ticketErrors.TICKET_NOT_READABLE',
  TICKET_VERSION_CONFLICT: 'quality.ticketErrors.TICKET_VERSION_CONFLICT',
  CONFLICT: 'quality.ticketErrors.CONFLICT',
  REVIEW_NOT_WRITTEN: 'quality.ticketErrors.REVIEW_NOT_WRITTEN',
};

const KNOWN: ReadonlySet<string> = new Set(QUALITY_TICKET_RULE_REASONS);

/**
 * 认得原因码就给对应的话；认不出（含服务端以后新增的码）只说通用提示，
 * 原始原因码只进控制台日志，不上页面 —— 用户不需要看英文原话或内部码。
 * 与反馈单页的 `feedbackErrorText` 同一套做法，不共用一份是因为两页的码集不同。
 */
export function ticketErrorText(error: unknown, t: Translate): string {
  if (error instanceof ApiClientError) {
    const reason = error.reason;
    if (reason && KNOWN.has(reason)) {
      const key = MESSAGES[reason];
      if (key) return t(key);
    }
    console.error(
      'Unmapped quality ticket reason: ' + String(reason ?? error.status),
    );
    return t('quality.ticketErrors.generic');
  }
  return t('quality.ticketErrors.generic');
}

/** 读不到是权限造成的，还是别的故障：页面上前者说「无权查看」，后者照实报错。 */
export function isTicketPermissionDenied(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    (error.reason === 'AUTHORIZATION_DENIED' || error.reason === 'READ_FORBIDDEN')
  );
}
