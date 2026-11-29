// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { authorizationToken } from '@nocobase/app-plugin-authorization';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { get, write, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-017 管理员指派片：真 HTTP + 真 Postgres。
 *
 * 验收：管理员指派改当前轮审批人并留痕；缺原因 400 且不变；无 assign 动作 403 且无内容；
 * 被指派人能审、原审批人不能再审；升级命令重跑不写、revision 不变。数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 45_000;
const marker = (): string => randomUUID().replaceAll('-', '').slice(0, 10);
type App = Parameters<typeof signIn>[0];

interface Body extends Row {
  id?: string;
  data?: Row;
  error?: { reason?: string };
}

async function expectStatus(
  response: Response,
  status: number,
): Promise<{ body: Body; text: string }> {
  const text = await response.text();
  let body: Body;
  try {
    body = JSON.parse(text) as Body;
  } catch {
    body = { raw: text };
  }
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return { body, text };
}

async function makeUser(
  admin: TestSession,
  app: App,
  prefix: string,
): Promise<{ id: string; session: TestSession }> {
  const username = `r017as${prefix.replaceAll('-', '')}${marker()}`;
  const { body } = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: 'R017-assign-test-123!',
      roleScopes: { app: ['staff'] },
    })),
    201,
  );
  const id = String(body.data?.id ?? body.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(app, { username, password: 'R017-assign-test-123!' }) };
}

/** root 建单；simple 工作流单节点，审批人放在提交快照的 approvers 里。 */
async function makeApproval(
  admin: TestSession,
  approverId: string,
  targetId: string,
): Promise<string> {
  const { body } = await expectStatus(
    await admin.fetch('/approvals', write({
      collectionName: 'purchaseRequests',
      dataKey: `r017as-${marker()}`,
      workflowKey: 'simple',
      data: { amount: 1, approvers: [approverId], candidates: [targetId] },
      submit: true,
    })),
    201,
  );
  const id = String(body.data?.id ?? '');
  expect(id).not.toBe('');
  return id;
}

async function logs(connection: DatabaseConnection): Promise<readonly Row[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as Row[];
}

async function currentRoundRecords(
  connection: DatabaseConnection,
  approvalId: string,
): Promise<readonly Row[]> {
  return (await connection.query
    .selectFrom('approvalRecords')
    .innerJoin('approvalRounds', 'approvalRecords.roundId', 'approvalRounds.id')
    .select([
      'approvalRecords.id as id',
      'approvalRecords.assigneeId as assigneeId',
      'approvalRecords.status as status',
    ])
    .where('approvalRounds.approvalId', '=', approvalId)
    .execute()) as unknown as Row[];
}

async function approvalRow(
  connection: DatabaseConnection,
  approvalId: string,
): Promise<Row | undefined> {
  return (await connection.query
    .selectFrom('approvals')
    .selectAll()
    .where('id', '=', approvalId)
    .executeTakeFirst()) as unknown as Row | undefined;
}

test('管理员指派：当前轮审批人改变，operation_logs 多一行且动作/单据/被指派人/原因对得上', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'old');
  const target = await makeUser(admin, testApp, 'new');
  const approvalId = await makeApproval(admin, approver.id, target.id);

  const beforeRecords = await currentRoundRecords(connection, approvalId);
  expect(beforeRecords).toHaveLength(1);
  expect(String(beforeRecords[0]!.assigneeId)).toBe(approver.id);
  const beforeApproval = await approvalRow(connection, approvalId);
  const before = (await logs(connection)).length;

  const { body } = await expectStatus(
    await admin.fetch(`/approvals/${approvalId}/assign`, write({
      toUserId: target.id, reason: '管理员调整审批人',
    })),
    200,
  );
  expect(String(body.data?.id ?? '')).toBe(approvalId);

  const afterRecords = await currentRoundRecords(connection, approvalId);
  expect(afterRecords).toHaveLength(1);
  expect(String(afterRecords[0]!.assigneeId), '当前轮审批人换成了目标人').toBe(target.id);
  expect(String(afterRecords[0]!.status), '任务仍是待处理，状态机不变').toBe('pending');
  const afterApproval = await approvalRow(connection, approvalId);
  expect(String(afterApproval?.status)).toBe(String(beforeApproval?.status));
  expect(Number(afterApproval?.lifecycleVersion)).toBe(Number(beforeApproval?.lifecycleVersion));

  const after = await logs(connection);
  expect(after.length, '恰好多一条操作记录').toBe(before + 1);
  const row = after.find((entry) =>
    entry.action === 'assign' && entry.docId === approvalId);
  expect(row, '指派这条操作记录存在').toBeDefined();
  expect(row!.docType).toBe('approval');
  expect(row!.actorId, '操作人是管理员').toBe(admin.user.id);
  expect(row!.reason).toBe('管理员调整审批人');
  const summary = JSON.parse(String(row!.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown }[];
  };
  expect(summary.changed.find((entry) => entry.field === 'assigneeId')).toEqual({
    field: 'assigneeId', before: approver.id, after: target.id,
  });
}, TIMEOUT);

test('不带原因（缺字段或纯空白）→ 400，审批单不变、不写操作记录', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'nr-old');
  const target = await makeUser(admin, testApp, 'nr-new');
  const approvalId = await makeApproval(admin, approver.id, target.id);
  const beforeRecords = await currentRoundRecords(connection, approvalId);
  const beforeApproval = await approvalRow(connection, approvalId);
  const before = (await logs(connection)).length;

  await expectStatus(
    await admin.fetch(`/approvals/${approvalId}/assign`, write({ toUserId: target.id })),
    400,
  );
  await expectStatus(
    await admin.fetch(`/approvals/${approvalId}/assign`, write({ toUserId: target.id, reason: '   ' })),
    400,
  );

  expect(await currentRoundRecords(connection, approvalId)).toEqual(beforeRecords);
  const afterApproval = await approvalRow(connection, approvalId);
  expect(String(afterApproval?.status)).toBe(String(beforeApproval?.status));
  expect(Number(afterApproval?.lifecycleVersion)).toBe(Number(beforeApproval?.lifecycleVersion));
  expect((await logs(connection)).length, '失败不写操作记录').toBe(before);
}, TIMEOUT);

test('无 assign 动作的人（普通审批人与申请人）→ 403 且响应不含业务内容', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'deny-old');
  const applicant = await makeUser(admin, testApp, 'deny-app');
  const approvalId = await makeApproval(admin, approver.id, applicant.id);
  const before = (await logs(connection)).length;

  for (const session of [approver.session, applicant.session]) {
    const result = await expectStatus(
      await session.fetch(`/approvals/${approvalId}/assign`, write({
        toUserId: applicant.id, reason: '越权指派',
      })),
      403,
    );
    expect(result.body.data, '403 不带业务数据').toBeUndefined();
    expect(result.text, '403 不回传被指派人标识').not.toContain(applicant.id);
  }
  expect((await logs(connection)).length, '越权不写操作记录').toBe(before);
  expect(String((await currentRoundRecords(connection, approvalId))[0]!.assigneeId)).toBe(approver.id);
}, TIMEOUT);

// #467 的规矩：带请求体的写端点先授权、后校验内容。否则无权限者拿 400 能探到入参形状。
test('授权先于校验：无 assign 动作的人带不合法请求体 → 403 不是 400，不写操作记录', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'ord-old');
  const target = await makeUser(admin, testApp, 'ord-new');
  const approvalId = await makeApproval(admin, approver.id, target.id);
  const before = (await logs(connection)).length;

  // 不合法请求体：缺 toUserId，且 strict schema 不接受多余键 bogus。
  // 若 json 校验排在授权前，这里会得到 400；先授权则 403。
  const invalidBody = write({ reason: '越权指派', bogus: 1 });
  const denied = await expectStatus(
    await approver.session.fetch(`/approvals/${approvalId}/assign`, invalidBody),
    403,
  );
  expect(denied.body.data, '403 不带业务数据').toBeUndefined();
  expect(denied.text, '403 不回传被指派人标识').not.toContain(target.id);
  expect((await logs(connection)).length, '越权不写操作记录').toBe(before);

  // 同样的不合法请求体，有权限的人拿到 400 —— 证明上面的 403 来自授权而非路径参数。
  await expectStatus(
    await admin.fetch(`/approvals/${approvalId}/assign`, invalidBody),
    400,
  );
  // 有权限但缺 reason（toUserId 合法）同样是 400。
  await expectStatus(
    await admin.fetch(`/approvals/${approvalId}/assign`, write({ toUserId: target.id })),
    400,
  );
  expect((await logs(connection)).length, '校验失败不写操作记录').toBe(before);
}, TIMEOUT);

test('被指派人随后能审，原审批人不能再审；原审批人连待办里也看不到这条任务', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'act-old');
  const target = await makeUser(admin, testApp, 'act-new');
  const approvalId = await makeApproval(admin, approver.id, target.id);
  const originalTask = String((await currentRoundRecords(connection, approvalId))[0]!.id ?? '');
  expect(originalTask).not.toBe('');

  await expectStatus(
    await admin.fetch(`/approvals/${approvalId}/assign`, write({
      toUserId: target.id, reason: '换人处理',
    })),
    200,
  );

  const { body: mine } = await expectStatus(
    await target.session.fetch('/approvals/tasks?scope=pending', get()),
    200,
  );
  const taskRows = (mine.data ?? []) as Row[];
  const task = taskRows.find((row) => String(row.approvalId ?? '') === approvalId);
  expect(task, '被指派人的待办里有这张单').toBeDefined();

  const oldTasks = (await expectStatus(
    await approver.session.fetch('/approvals/tasks?scope=pending', get()),
    200,
  )).body.data as Row[];
  expect(oldTasks.some((row) => String(row.approvalId ?? '') === approvalId),
    '原审批人的待办里没有这张单').toBe(false);

  await expectStatus(
    await target.session.fetch(`/approvals/tasks/${String(task!.id)}/approve`, write({ comment: '同意' })),
    200,
  );
  await expectStatus(
    await approver.session.fetch(`/approvals/tasks/${originalTask}/approve`, write({ comment: '再审一次' })),
    404,
  );
  expect(String((await approvalRow(connection, approvalId))?.status)).toBe('approved');
}, TIMEOUT);

test('升级命令重跑不写、revision 不变', async ({ app }) => {
  // authorizationToken 直接解析出 AppAuthorization（不是包着 authorization 的对象）。
  const authz = app.container.resolve(authorizationToken) as {
    permissionSets: { get(key: string): Promise<{ revision?: string } | undefined> };
  };
  const { upgradeR017Assign } = await import('../../cli/authz/upgrade-r017-assign.js');

  const services = { authorization: authz } as unknown as Parameters<typeof upgradeR017Assign>[0];
  const logger = { info: () => undefined };
  await upgradeR017Assign(services, logger);
  const afterFirst = await authz.permissionSets.get('root');
  const revision = afterFirst?.revision;
  expect(revision, '读得到 root 的 revision').toBeDefined();

  const second = await upgradeR017Assign(services, logger);
  expect(second.unchanged).toContain('root');
  expect(second.changed).not.toContain('root');
  const afterSecond = await authz.permissionSets.get('root');
  expect(afterSecond?.revision, '重跑不改变 revision').toBe(revision);
}, TIMEOUT);
