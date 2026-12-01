/** 只用到 t(key, options) 这一形，避免把框架的类型绑进这个小模块。 */
type Translator = (key: string, options?: Record<string, unknown>) => string;

/** 业务动作的复合资源 id，和服务端 `server/approvals-resources.ts` 一致。 */
export const APPROVAL_RESOURCE = { type: 'composite', id: 'approval' } as const;

export const MINE_SCOPES = ['active', 'completed', 'all'] as const;
export const TASK_SCOPES = ['pending', 'done'] as const;

export function statusTone(status: string): 'neutral' | 'info' | 'warning' | 'success' {
  if (status === 'approved') return 'success';
  if (status === 'rejected' || status === 'aborted') return 'warning';
  if (status === 'submitted' || status === 'processing' || status === 'pending' || status === 'assigned')
    return 'info';
  return 'neutral';
}

export function formatTime(value: string | null, locale: string): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** 快照里的值只按类型渲染，不解析业务含义。 */
export function snapshotText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(snapshotText).join(', ');
  try {
    return JSON.stringify(value) ?? '-';
  } catch {
    return '-';
  }
}

export function statusLabel(t: Translator, status: string): string {
  return t(`approvals.status.${status}`, { defaultValue: status });
}

export function recordStatusLabel(t: Translator, status: string): string {
  return t(`approvals.recordStatus.${status}`, { defaultValue: status });
}

export function originLabel(t: Translator, origin: string): string {
  return t(`approvals.origin.${origin}`, { defaultValue: origin });
}

/**
 * 审批节点的显示名。`key`（manager / finance）是对外契约，留在 nodeKey 与请求体里；
 * 页面上只显示中文/英文词条。未知 key 兜底成 key 本身，绝不显示空白。
 * 与 server/approvals-workflows.ts 的 `labelKey` 用同一组词条键。
 */
const NODE_LABEL_KEYS: Readonly<Record<string, string>> = {
  manager: 'approvals.node.manager',
  finance: 'approvals.node.finance',
};

export function nodeLabel(t: Translator, nodeKey: string): string {
  const key = NODE_LABEL_KEYS[nodeKey];
  return key === undefined ? nodeKey : t(key, { defaultValue: nodeKey });
}

/**
 * 通用提交快照的键先过词条映射：有 `approvals.snapshot.<key>` 就用译文，
 * 没有才显示原始 key。不许把裸英文键直接渲染给用户。
 */
export function snapshotLabel(t: Translator, key: string): string {
  return t(`approvals.snapshot.${key}`, { defaultValue: key });
}

/**
 * SIMU-F11：「我的审批」的申请单列显示单据编号。单号由服务端按类型解析回包；
 * 解析不了（回 null）时回落「类型名 + 短 id」，类型名取导航词条，列表里不出现裸 UUID。
 */
const APPLICATION_TYPE_KEYS: Readonly<Record<string, string>> = {
  purchaseRequests: 'navigation.purchaseRequests',
  financeRequestDocs: 'navigation.financeRequests',
  documentCorrections: 'navigation.documentCorrections',
};

export function applicationLabel(
  t: Translator,
  item: {
    readonly docNo: string | null;
    readonly collectionName: string;
    readonly approvalId: string;
  },
): string {
  if (item.docNo) return item.docNo;
  const key = APPLICATION_TYPE_KEYS[item.collectionName];
  const type = key ? t(key, { defaultValue: '' }) : '';
  const short = item.approvalId.slice(0, 8);
  return type === '' ? short : `${type} ${short}`;
}
