/**
 * 站内信正文的「模板键 + 参数」信封。
 *
 * in-app 通道只允许 title/body 两个字符串（框架 validateInAppMessage 会拒掉额外字段），
 * 所以结构化的模板键与参数随正文一起落库：发送端编码，收件箱渲染端按当前界面语言解码翻译。
 * 没有信封前缀的历史正文原样显示 —— 不改库、不猜它属于哪个模板。
 */

export const NOTIFICATION_I18N_PREFIX = 'i18n1:';

/** 与 i18next 的 t(key, options) 同形；服务端与浏览器端都能满足。 */
export interface NotificationTranslator {
  (key: string, options?: Readonly<Record<string, unknown>>): string;
}

export interface NotificationEnvelope {
  readonly key: string;
  /** 只放渲染需要的标量参数：流程键、单据小类、单号、提交人显示名、短编号。 */
  readonly params: Readonly<Record<string, string>>;
  /** 发送时按应用默认语言渲染的兜底文案；词条缺失或解码失败时用。 */
  readonly text: string;
}

export function encodeNotificationText(envelope: NotificationEnvelope): string {
  return NOTIFICATION_I18N_PREFIX + JSON.stringify(envelope);
}

export function decodeNotificationText(
  value: string,
): NotificationEnvelope | null {
  if (typeof value !== 'string' || !value.startsWith(NOTIFICATION_I18N_PREFIX))
    return null;
  try {
    const parsed: unknown = JSON.parse(
      value.slice(NOTIFICATION_I18N_PREFIX.length),
    );
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      return null;
    const candidate = parsed as Partial<NotificationEnvelope>;
    if (
      typeof candidate.key !== 'string' ||
      typeof candidate.text !== 'string' ||
      candidate.params === null ||
      typeof candidate.params !== 'object' ||
      Array.isArray(candidate.params)
    )
      return null;
    const params: Record<string, string> = {};
    for (const [key, item] of Object.entries(candidate.params)) {
      if (typeof item === 'string') params[key] = item;
    }
    return { key: candidate.key, params, text: candidate.text };
  } catch {
    return null;
  }
}

function typeKey(workflowKey: string, docType?: string): string {
  if (workflowKey === 'finance_request') {
    if (docType === 'payment_request')
      return 'approvalNotifications.types.financeRequest.payment';
    if (docType === 'expense_claim')
      return 'approvalNotifications.types.financeRequest.expense';
    return 'approvalNotifications.types.financeRequest';
  }
  return `approvalNotifications.types.${workflowKey}`;
}

function docLabelKey(workflowKey: string, docType?: string): string {
  if (workflowKey === 'finance_request') {
    if (docType === 'payment_request')
      return 'approvalNotifications.docLabels.financeRequest.payment';
    if (docType === 'expense_claim')
      return 'approvalNotifications.docLabels.financeRequest.expense';
    return 'approvalNotifications.docLabels.financeRequest';
  }
  return `approvalNotifications.docLabels.${workflowKey}`;
}

function translated(t: NotificationTranslator, key: string, fallback: string) {
  const value = t(key);
  return typeof value === 'string' && value !== '' && value !== key
    ? value
    : fallback;
}

/** 把裸流程键与单据小类翻成本地类型名，并在没有单号时给出「类型名 + 短编号」。 */
export function localizedApprovalParams(
  t: NotificationTranslator,
  params: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const workflowKey = params.workflowKey ?? '';
  const docType = params.docType;
  const typeName = translated(t, typeKey(workflowKey, docType), workflowKey);
  const docLabel = translated(t, docLabelKey(workflowKey, docType), typeName);
  const short = params.shortId ? ` ${params.shortId}` : '';
  return {
    ...params,
    typeName,
    docLabel,
    docNo: params.docNo || `${docLabel}${short}`,
  };
}

/** 渲染时翻译：有信封按当前语言翻，没有信封的历史正文原样返回。 */
export function renderNotificationText(
  t: NotificationTranslator,
  value: string,
): string {
  const envelope = decodeNotificationText(value);
  if (!envelope) return value;
  try {
    const rendered = t(envelope.key, localizedApprovalParams(t, envelope.params));
    return typeof rendered === 'string' && rendered !== envelope.key
      ? rendered
      : envelope.text;
  } catch {
    return envelope.text;
  }
}
