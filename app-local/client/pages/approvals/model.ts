/** 只用到 t(key, options) 这一形，避免把框架的类型绑进这个小模块。 */
type Translator = (key: string, options?: Record<string, unknown>) => string;

import { dateText } from '../../lib/format.js';
import { formatAmount } from '../orders/model.js';

/** 业务动作的复合资源 id，和服务端 `server/approvals-resources.ts` 一致。 */
export const APPROVAL_RESOURCE = { type: 'composite', id: 'approval' } as const;

export const MINE_SCOPES = ['active', 'completed', 'all'] as const;
export const TASK_SCOPES = ['pending', 'done'] as const;

export function statusTone(
  status: string,
): 'neutral' | 'info' | 'warning' | 'success' {
  if (status === 'approved') return 'success';
  if (status === 'rejected' || status === 'aborted') return 'warning';
  if (
    status === 'submitted' ||
    status === 'processing' ||
    status === 'pending' ||
    status === 'assigned'
  )
    return 'info';
  return 'neutral';
}

export function formatTime(value: string | null, locale: string): string {
  if (!value) return '-';
  return dateText(value, locale);
}

/** 快照里的值只按类型渲染，不解析业务含义。 */
export function snapshotText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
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
 * 「我的申请」的事项列显示这个工作流译名（如「请款审批」），不显示 workflowKey。
 * 与 locale 的 `approvals.workflow.*`、服务端 `server/approvals-workflows.ts` 的 key 同一组；
 * 取不到词条才回落原 key，绝不显示空白。
 */
const WORKFLOW_LABEL_KEYS: Readonly<Record<string, string>> = {
  finance_request: 'approvals.workflow.finance_request',
  purchase_request: 'approvals.workflow.purchase_request',
  leave: 'approvals.workflow.leave',
  document_correction: 'approvals.workflow.document_correction',
  stock_doc_other_out: 'approvals.workflow.stock_doc_other_out',
};

export function workflowLabel(t: Translator, workflowKey: string): string {
  const key = WORKFLOW_LABEL_KEYS[workflowKey];
  return key === undefined ? workflowKey : t(key, { defaultValue: workflowKey });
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
  stockDocs: 'navigation.outboundOrders',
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

/**
 * 「事项」列：类型名 + 金额（如「请款 / 报销 · 420.00」）。金额只有 finance_request
 * 工作流的快照带，也可能被服务端按财务读裁掉 —— 两者都显示成只有类型名，绝不编 0。
 * 类型名走导航词条，金额沿用请款单自己的金额词条（financeRequestDocs.money 不带币符，
 * 与请款 / 报销详情页同一种写法）。
 */
export function applicationItem(
  t: Translator,
  locale: string,
  item: {
    readonly collectionName: string;
    readonly amount: number | null;
  },
): string {
  const key = APPLICATION_TYPE_KEYS[item.collectionName];
  const type = key === undefined ? '' : t(key, { defaultValue: '' });
  const amount =
    item.amount === null
      ? ''
      : t('financeRequestDocs.money', {
          amount: formatAmount(item.amount, locale),
        });
  if (type === '') return amount === '' ? '-' : amount;
  return amount === '' ? type : `${type} · ${amount}`;
}
