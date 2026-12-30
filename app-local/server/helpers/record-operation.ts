import { randomUUID } from 'node:crypto';

import { ApiError } from '@nocobase/app-server/router';
import type { Knex } from 'knex';

/**
 * R-079 的唯一点：服务层在业务写入的同一个事务里显式追加一条操作记录。
 *
 * 三件事由助手自己守住，调用方绕不过：
 * 1. 操作人单独传参且来自会话（actorOf），input 里没有 actorId / actorName 可覆盖；
 * 2. 让单据进入终态的六类动作（作废 / 撤回 / 更正 / 取消 / 中止 / 丢弃）没有 reason
 *    直接抛错，事务里的业务写入跟着回滚；草稿的放弃走 abandonDraft，不要原因；
 * 3. 白名单之外的字段，以及口令 / 令牌 / 密钥、完整电话与邮箱、证件号、
 *    人员详细（部门 / 工号 / 地址）三类敏感字段，只写 `{ field, changed: true }` ——
 *    不存值、不存 hash、不存片段。价格 / 金额 / 备注是业务明细，按白名单存改前改后值，
 *    读取时再按价格动作裁剪（见 operation-log-redaction.ts）。
 *
 * 这里不扫请求体（自动扫会把敏感值带进来），字段由各写端点按登记表逐项传。
 */
/**
 * 凡让单据进入终态的请求都要原因；草稿放弃单独走 abandonDraft，不在这里。
 * R-117：`oqc-waive` 是绕过 OQC 闸门的特批，同属不可无理由的终态放行。
 */
export const REASON_REQUIRED_ACTIONS = [
  'void', 'withdraw', 'correct', 'cancel', 'abort', 'discard', 'oqc-waive',
  'revokeComplete',
  // R-134：清除客户确认与撤回提交都要求原因。
  'clearCustomerConfirm', 'withdrawSubmit',
] as const;

export type OperationLogErrorCode = 'reason-required';

export class OperationLogRuleError extends Error {
  public constructor(readonly code: OperationLogErrorCode) {
    super(
      code === 'reason-required'
        ? 'A reason is required for void, withdraw, correct, cancel, abort, discard, oqc-waive and revokeComplete actions.'
        : 'Operation log rule violated: reason-required',
    );
    this.name = 'OperationLogRuleError';
  }
}

export interface OperationActor {
  readonly actorId: string;
  readonly actorName: string;
}

export interface ChangeEntry {
  readonly field: string;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly changed?: true;
}

export interface ChangeSummary {
  readonly changed: readonly ChangeEntry[];
}

export interface OperationLogInput {
  readonly docType: string;
  readonly docId?: string | null;
  readonly docNo?: string | null;
  readonly action: string;
  readonly changeSummary?: ChangeSummary | null;
  readonly reason?: string | null;
  readonly requestId: string;
  /** 该端点在登记表里声明的字段白名单；只有这里的字段才写 before / after。 */
  readonly whitelist: readonly string[];
  /** 该端点在登记表里声明的敏感字段；即使进了白名单也只记「改过」。 */
  readonly sensitiveFields: readonly string[];
  /**
   * R-137：明确允许保留改前改后值的敏感字段。只给「批准后按值回写原单」的
   * 更正申请用 —— 申请明细与 correct 记录要能核对改前值、写回改后值；缺省为空，
   * 其余写端点仍按 sensitiveFields 与全局兜底裁剪。
   */
  readonly revealSensitiveFields?: readonly string[];
}

/**
 * 全局兜底：端点忘了声明时也绝不把值写进去。只覆盖三类绝对不存值的字段：
 * 口令 / 令牌 / 密钥、完整电话与邮箱 / 证件号、人员详细（部门 / 工号 / 地址）。
 * 价格 / 金额 / 备注是业务明细，要存改前改后值，读取时按价格动作裁，故不在这里。
 */
const SENSITIVE_FIELD_MATCHERS: readonly RegExp[] = [
  /password/u, /passwd/u, /secret/u, /token/u, /credential/u, /apikey/u,
  /phone/u, /mobile/u, /email/u, /contactphone/u,
  /idcard/u, /idnumber/u, /idno/u, /certificate/u,
  /department/u, /deptid/u, /jobno/u, /jobnumber/u, /employeeno/u, /staffno/u, /address/u,
];

function isSensitive(field: string, declared: readonly string[]): boolean {
  const lower = field.toLowerCase();
  return (
    declared.some((name) => name === field || name.toLowerCase() === lower) ||
    SENSITIVE_FIELD_MATCHERS.some((matcher) => matcher.test(lower))
  );
}

/** 服务端时间（Asia/Shanghai），ISO 带时区，精确到秒。 */
export function operationLogNow(): string {
  return new Date(Date.now() + 8 * 60 * 60 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/u, '+08:00');
}

/**
 * R-080 一期第二片：把明细逐项裁剪成「只写白名单、敏感只留改过」。
 * 与 recordOperation 内部同一段逻辑，供更正申请「落库前裁剪」与审批通过写 correct
 * 日志共用；recordOperation 再次调用它也是幂等的。
 */
export function sanitizeChangeEntries(
  changed: readonly ChangeEntry[],
  whitelist: readonly string[],
  sensitiveFields: readonly string[],
  revealSensitiveFields: readonly string[] = [],
): ChangeEntry[] {
  return changed.map((entry): ChangeEntry => {
    const allowed = whitelist.includes(entry.field) && (
      revealSensitiveFields.includes(entry.field) ||
      !isSensitive(entry.field, sensitiveFields)
    );
    if (!allowed) return { field: entry.field, changed: true };
    return {
      field: entry.field,
      ...(entry.before === undefined ? {} : { before: entry.before }),
      ...(entry.after === undefined ? {} : { after: entry.after }),
    };
  });
}

function sanitizeSummary(
  summary: ChangeSummary | null | undefined,
  whitelist: readonly string[],
  sensitiveFields: readonly string[],
  revealSensitiveFields: readonly string[] = [],
): string | null {
  if (summary === null || summary === undefined) return null;
  return JSON.stringify({
    changed: sanitizeChangeEntries(
      summary.changed,
      whitelist,
      sensitiveFields,
      revealSensitiveFields,
    ),
  });
}

/**
 * 在同一条事务连接上追加一条记录。`client` 必须是调用方业务写入用的那个事务
 * （`tx.client<Knex>()`），这样业务提交失败时这一行一起回滚。
 */
export async function recordOperation(
  client: Knex,
  actor: OperationActor,
  input: OperationLogInput,
): Promise<{ id: string; at: string }> {
  if (
    (REASON_REQUIRED_ACTIONS as readonly string[]).includes(input.action) &&
    (input.reason === undefined ||
      input.reason === null ||
      input.reason.trim().length === 0)
  ) {
    // 框架 ApiError 由 api.onError 统一渲染为 400；路由不必逐条映射。
    throw new ApiError({
      status: 'INVALID_ARGUMENT',
      reason: 'OPLOG_REASON_REQUIRED',
      domain: 'operationLogs',
      message: 'A reason is required for void, withdraw, correct, cancel, abort, discard, oqc-waive and revokeComplete actions.',
    });
  }
  const id = randomUUID();
  const at = operationLogNow();
  await client('operation_logs').insert({
    id,
    at,
    actor_id: actor.actorId,
    actor_name: actor.actorName,
    doc_type: input.docType,
    doc_id: input.docId ?? null,
    doc_no: input.docNo ?? null,
    action: input.action,
    change_summary: sanitizeSummary(
      input.changeSummary,
      input.whitelist,
      input.sensitiveFields,
      input.revealSensitiveFields,
    ),
    reason: input.reason ?? null,
    request_id: input.requestId,
  });
  return { id, at };
}
