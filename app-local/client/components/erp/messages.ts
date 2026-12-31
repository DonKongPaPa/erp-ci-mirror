import { ApiClientError } from '@nocobase/app-client';

export type Translate = (
  key: string,
  options?: Record<string, unknown>,
) => string;

/** 标准错误体 `{ error: { … } }` 里的一层；不是这个形状就返回 `undefined`。 */
function errorBody(error: ApiClientError): Record<string, unknown> | undefined {
  const payload = error.payload;
  const body =
    payload && typeof payload === 'object'
      ? (payload as { error?: unknown }).error
      : undefined;
  return body && typeof body === 'object'
    ? (body as Record<string, unknown>)
    : undefined;
}

/** 服务端翻好的那句话（`error.localizedMessage.message`），没有就没有。 */
export function localizedErrorText(error: ApiClientError): string | undefined {
  const localized = (
    errorBody(error)?.localizedMessage as { message?: unknown } | undefined
  )?.message;
  return typeof localized === 'string' && localized.trim() ? localized : undefined;
}

/**
 * 表单字段用的那句话：服务端翻好的在前，没有就 `error.message`。
 * 设计文档 2.8：被拒时先显示它，不自己拼。
 */
export function serverMessage(error: unknown): string | undefined {
  if (!(error instanceof ApiClientError)) return undefined;
  return localizedErrorText(error) ?? (error.message.trim() || undefined);
}

/** 服务端在 fieldViolations 里附的明细行位置：行号从 1 数。 */
export interface LinePosition {
  readonly line: number;
  readonly field: string;
}

/**
 * 取明细行的位置信息。沿用 inspections/feedbacks 读 fieldViolations 的通道，
 * 但只认同时带整数 line 与非空 field 的项；旧码不带这两个键，返回空，
 * 调用方照旧把提示标在「明细」节上。
 */
export function linePositions(error: unknown): readonly LinePosition[] {
  if (!(error instanceof ApiClientError)) return [];
  const raw = errorBody(error)?.fieldViolations;
  if (!Array.isArray(raw)) return [];
  const result: LinePosition[] = [];
  for (const item of raw) {
    const line = (item as { line?: unknown } | null)?.line;
    const field = (item as { field?: unknown } | null)?.field;
    if (
      typeof line === 'number' && Number.isInteger(line) && line >= 1 &&
      typeof field === 'string' && field
    ) result.push({ line, field });
  }
  return result;
}

/** 顶部的那句汇总：第 2、3 行有问题。 */
export function lineSummaryText(rows: readonly number[], t: Translate): string {
  return t('erp.errors.lineSummary', {
    rows: [...rows].sort((a, b) => a - b).join('、'),
  });
}

/**
 * 把服务端的位置落到具体格子：`keyOf` 把 { line, field } 换成控件键。
 * 有一处位置就返回一份 FieldErrors（含 `lines` 汇总）；没有位置返回 undefined，
 * 交给调用方的旧码映射，不回退成更差的展示。
 */
export function lineFieldErrors(
  error: unknown,
  message: string | undefined,
  keyOf: (position: LinePosition) => string | undefined,
  t?: Translate,
): Readonly<Record<string, string | undefined>> | undefined {
  const positions = linePositions(error);
  if (positions.length === 0) return undefined;
  const errors: Record<string, string | undefined> = {};
  const rows = new Set<number>();
  for (const position of positions) {
    rows.add(position.line);
    const key = keyOf(position);
    if (key !== undefined) errors[key] = message;
  }
  errors.lines = t ? lineSummaryText([...rows], t) : message;
  return errors;
}

const STATUS_KEYS: Readonly<Record<number, string>> = {
  400: 'erp.errors.invalid',
  401: 'erp.errors.session',
  403: 'erp.errors.denied',
  404: 'erp.errors.notFound',
  409: 'erp.errors.conflict',
  422: 'erp.errors.invalid',
};

/**
 * 一次写操作失败的提示：服务端那句话在前；没有时按状态码给一句；
 * 请求根本没发出去（网络断开）单独一句，不把英文原话端给用户。
 */
export function errorText(error: unknown, t: Translate): string {
  if (error instanceof ApiClientError) {
    const localized = localizedErrorText(error);
    if (localized) return localized;
    // 403/404 的服务端 `message` 是框架的英文授权码与 "The requested record was not found."；
    // 没有文案时不端给用户，改说用户看得懂的一句话。字段级校验仍走 serverMessage。
    if (error.status === 403) return t('erp.errors.denied');
    if (error.status === 404) return t('erp.errors.notFound');
  }
  const server = serverMessage(error);
  if (server) return server;
  if (error instanceof ApiClientError) {
    if (Object.hasOwn(STATUS_KEYS, error.status))
      return t(STATUS_KEYS[error.status]);
    return t('erp.errors.generic', {
      reason: error.reason ?? String(error.status),
    });
  }
  return t('erp.errors.network');
}

/**
 * 规则码 → 词条键的总表入口。目前收工单六码；报工、质量工单、反馈等页各自的映射
 * 后续并到这里，服务和表单就能共用同一套「按码取话」的契约。
 */
const RULE_MESSAGE_KEYS: Readonly<Record<string, string>> = {
  WO_NOT_FOUND: 'workOrders.rules.WO_NOT_FOUND',
  WO_STATE_INVALID: 'workOrders.rules.WO_STATE_INVALID',
  WO_BOM_NOT_EFFECTIVE: 'workOrders.rules.WO_BOM_NOT_EFFECTIVE',
  WO_NOT_EDITABLE: 'workOrders.rules.WO_NOT_EDITABLE',
  WO_OPERATION_NOT_IN_ROUTE: 'workOrders.rules.WO_OPERATION_NOT_IN_ROUTE',
  WO_INVALID_INPUT: 'workOrders.rules.WO_INVALID_INPUT',
  WO_NO_OPERATIONS: 'workOrders.rules.WO_NO_OPERATIONS',
  // RS-SAL-038：同一年份同一员工的月度目标已存在；服务端与新建前置核对共用这一码。
  SALES_TARGET_PERIOD_DUPLICATED: 'salesTargets.errors.duplicated',
  SALES_TARGET_SCOPE_FORBIDDEN: 'salesTargets.errors.scopeForbidden',
  // R019-07：标签模板的六个规则码。服务端的 message 是英文规则串或重名的值，
  // 不能直接上屏，必须按码取应用词条。
  LABEL_TEMPLATE_NAME_TAKEN: 'labelTemplates.errors.nameTaken',
  LABEL_TEMPLATE_SIZE_INVALID: 'labelTemplates.errors.sizeInvalid',
  LABEL_TEMPLATE_FIELDS_INVALID: 'labelTemplates.errors.fieldsInvalid',
  LABEL_TEMPLATE_FONT_INVALID: 'labelTemplates.errors.fontInvalid',
  LABEL_TEMPLATE_NOT_FOUND: 'labelTemplates.errors.notFound',
  LABEL_TEMPLATE_DEFAULT_CANNOT_DELETE: 'labelTemplates.errors.defaultCannotDelete',
  // R-001 S1：群客户对应表的重复群 id 与不存在的行。
  WECHAT_GROUP_DUPLICATE: 'wechatSettings.errors.duplicate',
  WECHAT_GROUP_NOT_FOUND: 'wechatSettings.errors.notFound',
};

/**
 * FormDialog 的唯一错误出口：有规则码先按码取词条；没有规则码的 5xx 与非 HTTP 错误
 * 只回通用提示，不把服务端英文原话端给用户；其余交给 errorText（服务端已翻好的话等）。
 */
export function formErrorText(error: unknown, t: Translate): string {
  if (!(error instanceof ApiClientError)) return t('erp.errors.network');
  const reason = error.reason;
  if (reason !== undefined && reason !== '') {
    const key = RULE_MESSAGE_KEYS[reason];
    if (key !== undefined) return t(key);
  }
  if (error.status >= 500)
    return t('erp.errors.generic', { reason: String(error.status) });
  return errorText(error, t);
}
