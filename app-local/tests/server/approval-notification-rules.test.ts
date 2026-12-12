// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import {
  createApprovalNotifier,
  type ApprovalNotificationEvent,
} from '../../server/approval-notifications.js';

/**
 * RS-SET-025 验收③：规则命中时，除了固定时点的通知，还要产生一条给审批人的通知记录。
 * 通知服务、人员查询与数据库游标全是假实现；这里只验证效果层的发送与幂等键，不连真发信渠道。
 */
const event: ApprovalNotificationEvent = {
  kind: 'approve',
  approvalId: 'a1',
  workflowKey: 'finance_request',
  applicantId: 'applicant-1',
  version: 1,
  collectionName: 'financeRequestDocs',
  dataKey: 'd1',
};

function harness() {
  const sent: Array<Record<string, any>> = [];
  const notifications = {
    send: vi.fn(async (input: Record<string, any>) => {
      sent.push(input);
      return { deduplicated: false };
    }),
  };
  // 每次 selectFrom 都回该表在夹具里的行；链式 where 全部无操作，只验证收件人口径。
  const rows: Record<string, readonly Record<string, unknown>[]> = {
    approvalRounds: [{ id: 'round-1' }],
    approvalRecords: [{ assigneeId: 'approver-1', status: 'pending' }],
    user: [{ id: 'role-user-1' }, { id: 'person-1' }],
  };
  const chainOf = (table: string) => {
    const builder = {
      select: () => builder,
      where: () => builder,
      execute: async () => rows[table] ?? [],
      executeTakeFirst: async () => (rows[table] ?? [])[0],
    };
    return builder;
  };
  const connection = {
    query: { selectFrom: (table: string) => chainOf(table) },
  };
  const authorization = {
    permissionSets: {
      listAssignments: vi.fn(async (key: string) =>
        key === 'finance'
          ? [{ subject: { type: 'user', id: 'role-user-1' } }]
          : [],
      ),
    },
  };
  const i18n = {
    getDefaultLocale: () => 'zh-CN',
    ensureLocaleLoaded: async () => {},
    getFixedT: () => (key: string) => key,
  };
  const database = {
    repository: () => ({ findMany: async () => [{ docNo: 'BX-1', docType: 'expense' }] }),
  };
  const people = { byIds: async () => [{ name: 'Sample Applicant' }] };
  return { sent, notifications, connection, authorization, i18n, database, people };
}

const approverRule = (id: string) => ({
  id,
  recipient: { type: 'approver' as const },
});

describe('业务通知规则命中后的效果', () => {
  it('规则命中时额外发一条给审批人，幂等键带规则 id', async () => {
    const h = harness();
    const reader = { matchingRules: vi.fn(async () => [approverRule('rule-1')]) };
    const notifier = createApprovalNotifier({
      notifications: h.notifications as any,
      i18n: h.i18n as any,
      connection: h.connection as any,
      database: h.database as any,
      people: h.people as any,
      ruleReader: reader,
    });
    expect(await notifier.notify(event)).toBe(true);
    expect(h.sent).toHaveLength(2);
    expect(h.sent.map((one) => one.source.type)).toEqual(['notification-rule', 'approval']);
    expect(h.sent[0]?.idempotencyKey).toBe('notification-rule:rule-1:a1:1:approve');
    expect(h.sent[0]?.messages?.inbox?.to).toEqual(['approver-1']);
  });

  it('没有命中规则时只发固定时点那一条', async () => {
    const h = harness();
    const notifier = createApprovalNotifier({
      notifications: h.notifications as any,
      i18n: h.i18n as any,
      connection: h.connection as any,
      database: h.database as any,
      people: h.people as any,
      ruleReader: { matchingRules: vi.fn(async () => []) },
    });
    expect(await notifier.notify(event)).toBe(true);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.source.type).toBe('approval');
  });

  it('驳回也命中规则并写一条给审批人的通知记录', async () => {
    const h = harness();
    const reader = { matchingRules: vi.fn(async () => [approverRule('rule-reject')]) };
    const notifier = createApprovalNotifier({
      notifications: h.notifications as any,
      i18n: h.i18n as any,
      connection: h.connection as any,
      database: h.database as any,
      people: h.people as any,
      ruleReader: reader,
    });
    expect(await notifier.notify({ ...event, kind: 'reject' })).toBe(true);
    // 触发条件按事件传给规则表，驳回算在 submit/approve/reject 集合内。
    expect(reader.matchingRules).toHaveBeenCalledWith('financeRequestDocs', 'reject');
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0]).toMatchObject({
      idempotencyKey: 'notification-rule:rule-reject:a1:1:reject',
      source: { type: 'notification-rule', referenceId: 'rule-reject' },
    });
    expect(h.sent[0]?.messages?.inbox?.to).toEqual(['approver-1']);
  });

  it('指定角色的规则发给该角色的在用账号', async () => {
    const h = harness();
    const notifier = createApprovalNotifier({
      notifications: h.notifications as any,
      i18n: h.i18n as any,
      connection: h.connection as any,
      database: h.database as any,
      people: h.people as any,
      authorization: h.authorization as any,
      ruleReader: {
        matchingRules: vi.fn(async () => [
          { id: 'rule-role', recipient: { type: 'role', key: 'finance' } },
        ]),
      },
    });
    expect(await notifier.notify(event)).toBe(true);
    expect(h.authorization.permissionSets.listAssignments).toHaveBeenCalledWith('finance');
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0]?.source.type).toBe('notification-rule');
    expect(h.sent[0]?.messages?.inbox?.to).toEqual(['role-user-1']);
  });

  it('指定人的规则只发给那一个在用账号；停用或不存在的账号不发', async () => {
    const h = harness();
    const notifier = createApprovalNotifier({
      notifications: h.notifications as any,
      i18n: h.i18n as any,
      connection: h.connection as any,
      database: h.database as any,
      people: h.people as any,
      authorization: h.authorization as any,
      ruleReader: {
        matchingRules: vi.fn(async () => [
          { id: 'rule-user', recipient: { type: 'user', userId: 'person-1' } },
        ]),
      },
    });
    expect(await notifier.notify(event)).toBe(true);
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0]?.messages?.inbox?.to).toEqual(['person-1']);

    const missing = harness();
    const missingNotifier = createApprovalNotifier({
      notifications: missing.notifications as any,
      i18n: missing.i18n as any,
      connection: missing.connection as any,
      database: missing.database as any,
      people: missing.people as any,
      authorization: missing.authorization as any,
      ruleReader: {
        matchingRules: vi.fn(async () => [
          { id: 'rule-missing', recipient: { type: 'user', userId: 'missing-user' } },
        ]),
      },
    });
    expect(await missingNotifier.notify(event)).toBe(true);
    // 只有固定时点那条；指定人不在用时不发规则通知，也不阻断主流程。
    expect(missing.sent).toHaveLength(1);
    expect(missing.sent[0]?.source.type).toBe('approval');
  });
});
