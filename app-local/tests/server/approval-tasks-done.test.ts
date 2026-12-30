// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createEmployee, get, write, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-017 已处理口径：`GET approvals/tasks?scope=done` 回经办人已办结的记录，
 * 不再要求审批单仍在进行中；「审批单在进行中」只约束 pending。
 * 过滤在分页之前，办结记录分页与 total 一致。真 Postgres，数据编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 60_000;
const marker = (): string => randomUUID().replaceAll('-', '').slice(0, 10);
type App = Parameters<typeof signIn>[0];

interface Body extends Row {
  data?: Row[];
  meta?: { total?: number; page?: number; pageSize?: number };
}

async function jsonOf(response: Response, status: number): Promise<Body> {
  const text = await response.text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return JSON.parse(text) as Body;
}

async function makeUser(
  admin: TestSession,
  app: App,
  prefix: string,
): Promise<{ id: string; session: TestSession }> {
  const username = `dnd${prefix}${marker()}`;
  const password = 'Done-scope-test-123!';
  const body = await jsonOf(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password,
      roleScopes: { app: ['staff'] },
    })),
    201,
  );
  const id = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(app, { username, password }) };
}

/** 提交一张单节点审批；申请人是管理员。 */
async function makeApproval(
  admin: TestSession,
  approverId: string,
  candidates: readonly string[] = [],
): Promise<string> {
  const body = await jsonOf(
    await admin.fetch('/approvals', write({
      collectionName: 'leaveRequests',
      dataKey: `done-${marker()}`,
      workflowKey: 'leave',
      data: { amount: 1, approvers: [approverId], candidates: [...candidates] },
      submit: true,
    })),
    201,
  );
  const id = String((body.data as Row | undefined)?.id ?? '');
  expect(id).not.toBe('');
  return id;
}

async function tasksOf(session: TestSession, query: string): Promise<Body> {
  return await jsonOf(
    await session.fetch(`/approvals/tasks?${query}`, get()),
    200,
  );
}

async function pendingTask(
  session: TestSession,
  approvalId: string,
): Promise<Row> {
  const pending = await tasksOf(session, 'scope=pending&pageSize=100');
  const task = pending.data?.find(
    (row) => String(row.approvalId ?? '') === approvalId,
  );
  expect(task, '待处理里应当有这张单的任务').toBeDefined();
  return task as Row;
}

test('批准、拒绝、退回之后：经办人的已处理含这条任务，待处理不再有，total 正确', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'act');
  const actions = ['approve', 'reject', 'return'] as const;
  const taskIds: string[] = [];

  for (const [index, action] of actions.entries()) {
    const approvalId = await makeApproval(admin, approver.id);
    const task = await pendingTask(approver.session, approvalId);
    const taskId = String(task.id);
    taskIds.push(taskId);

    const acted = await approver.session.fetch(
      `/approvals/tasks/${encodeURIComponent(taskId)}/${action}`,
      write({ comment: `动作 ${action}` }),
    );
    expect(
      acted.status,
      `${action} 失败：${await acted.clone().text()}`,
    ).toBe(200);

    const pendingAfter = await tasksOf(
      approver.session,
      'scope=pending&pageSize=100',
    );
    expect(
      pendingAfter.data?.some((row) => String(row.id ?? '') === taskId),
      `${action} 之后待处理不应再有这条任务`,
    ).toBe(false);
    expect(
      pendingAfter.data?.some((row) => String(row.approvalId ?? '') === approvalId),
      `${action} 之后待处理不应再有这张审批单`,
    ).toBe(false);

    const done = await tasksOf(approver.session, 'scope=done&pageSize=100');
    expect(
      done.data?.some((row) => String(row.id ?? '') === taskId),
      `${action} 之后已处理应含这条任务`,
    ).toBe(true);
    expect(done.meta?.total, `${action} 之后已处理 total`).toBe(index + 1);
  }

  const finalDone = await tasksOf(
    approver.session,
    'scope=done&page=1&pageSize=100',
  );
  expect(
    (finalDone.data ?? []).map((row) => String(row.id ?? '')).sort(),
  ).toEqual([...taskIds].sort());
  expect(finalDone.meta?.total).toBe(actions.length);
}, TIMEOUT);

test('转交之后：经办人的已处理含原任务，待处理为空，total 正确', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'del');
  const target = await makeUser(admin, testApp, 'tgt');
  await createEmployee(connection, target.id, 'active');

  const approvalId = await makeApproval(admin, approver.id, [target.id]);
  const task = await pendingTask(approver.session, approvalId);
  const taskId = String(task.id);

  const delegated = await approver.session.fetch(
    `/approvals/tasks/${encodeURIComponent(taskId)}/delegate`,
    write({ toUserId: target.id, comment: '转交复核' }),
  );
  expect(
    delegated.status,
    `转交失败：${await delegated.clone().text()}`,
  ).toBe(200);

  const pending = await tasksOf(approver.session, 'scope=pending&pageSize=100');
  expect(
    pending.data?.some((row) => String(row.id ?? '') === taskId),
  ).toBe(false);
  expect(pending.meta?.total).toBe(0);

  const done = await tasksOf(approver.session, 'scope=done&pageSize=100');
  expect(done.data?.some((row) => String(row.id ?? '') === taskId)).toBe(true);
  expect(done.meta?.total).toBe(1);
}, TIMEOUT);

test('已处理分页：3 条已结束审批的办结任务，第 1 页 2 条、第 2 页 1 条，total 都是 3', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'pag');
  const taskIds: string[] = [];

  for (let index = 0; index < 3; index += 1) {
    const approvalId = await makeApproval(admin, approver.id);
    const task = await pendingTask(approver.session, approvalId);
    taskIds.push(String(task.id));
    const acted = await approver.session.fetch(
      `/approvals/tasks/${encodeURIComponent(String(task.id))}/approve`,
      write({ comment: '同意' }),
    );
    expect(acted.status, `批准失败：${await acted.clone().text()}`).toBe(200);
  }

  const first = await tasksOf(approver.session, 'scope=done&page=1&pageSize=2');
  expect(first.meta?.total, '第 1 页 total 是 3，不是本页 2').toBe(3);
  expect(first.data ?? []).toHaveLength(2);

  const second = await tasksOf(approver.session, 'scope=done&page=2&pageSize=2');
  expect(second.meta?.total, '第 2 页 total 仍是 3').toBe(3);
  expect(second.data ?? []).toHaveLength(1);

  const pageIds = [...(first.data ?? []), ...(second.data ?? [])]
    .map((row) => String(row.id ?? ''));
  expect(new Set(pageIds).size, '两页合起来是 3 条不同任务').toBe(3);
  expect(pageIds.sort()).toEqual([...taskIds].sort());
}, TIMEOUT);
