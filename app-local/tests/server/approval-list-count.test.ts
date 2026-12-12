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
 * 首页卡片的真实条数（真 Postgres）：`GET approvals/tasks` 与 `approvals/mine` 带
 * `countOnly=true` 时只回计数，`meta.total` 是可见性过滤之后的真实总数，不再卡在一页（默认 20 行）。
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
  const username = `cnt${prefix}${marker()}`;
  const body = await jsonOf(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: 'Count-only-test-123!',
      roleScopes: { app: ['staff'] },
    })),
    201,
  );
  const id = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(app, { username, password: 'Count-only-test-123!' } ) };
}

/** root 建单并提交；simple 工作流单节点，审批人放在提交快照的 approvers 里。 */
async function makeApproval(
  admin: TestSession,
  approverId: string,
  candidates: readonly string[] = [approverId],
): Promise<string> {
  const body = await jsonOf(
    await admin.fetch('/approvals', write({
      collectionName: 'purchaseRequests',
      dataKey: `cnt-${marker()}`,
      workflowKey: 'simple',
      data: { amount: 1, approvers: [approverId], candidates: [...candidates] },
      submit: true,
    })),
    201,
  );
  const id = String((body.data as Row | undefined)?.id ?? '');
  expect(id).not.toBe('');
  return id;
}

test('待办 21 条：countOnly 回真实总数 21，回包不带明细', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'ap');
  const outsider = await makeUser(admin, testApp, 'out');
  const total = 21;
  for (let index = 0; index < total; index += 1) {
    await makeApproval(admin, approver.id);
  }

  const paged = await jsonOf(
    await approver.session.fetch('/approvals/tasks', get()),
    200,
  );
  expect(paged.data ?? [], '不带 countOnly 仍是一页').toHaveLength(20);

  const counted = await jsonOf(
    await approver.session.fetch('/approvals/tasks?countOnly=true', get()),
    200,
  );
  expect(counted.meta?.total).toBe(total);
  expect(counted.data, '只回计数，不回明细').toEqual([]);

  // 计数同样按权限与可见性裁剪：无关的人是 0；已办里还没有这 21 条。
  const other = await jsonOf(
    await outsider.session.fetch('/approvals/tasks?countOnly=true', get()),
    200,
  );
  expect(other.meta?.total).toBe(0);
  const done = await jsonOf(
    await approver.session.fetch('/approvals/tasks?countOnly=true&scope=done', get()),
    200,
  );
  expect(done.meta?.total).toBe(0);
}, TIMEOUT);

test('我的申请 21 条：countOnly 回真实总数 21，回包不带明细', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  // 申请人是本用例新建的 staff：同文件里别的用例建的申请单不会算进「我的申请」。
  const applicant = await makeUser(admin, testApp, 'self');
  const total = 21;
  for (let index = 0; index < total; index += 1) {
    await makeApproval(applicant.session, applicant.id);
  }

  const counted = await jsonOf(
    await applicant.session.fetch('/approvals/mine?countOnly=true', get()),
    200,
  );
  expect(counted.meta?.total).toBe(total);
  expect(counted.data, '只回计数，不回明细').toEqual([]);
}, TIMEOUT);

test('待办 25 条：分页 meta.total 是真实总数，第二页能打开第 21–25 条', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'pg');
  const total = 25;
  for (let index = 0; index < total; index += 1) {
    await makeApproval(admin, approver.id);
  }

  const first = await jsonOf(
    await approver.session.fetch('/approvals/tasks?scope=pending&page=1&pageSize=20', get()),
    200,
  );
  expect(first.meta?.total, '第一页 total 是全量 25，不是本页 20').toBe(total);
  expect(first.data ?? []).toHaveLength(20);
  const second = await jsonOf(
    await approver.session.fetch('/approvals/tasks?scope=pending&page=2&pageSize=20', get()),
    200,
  );
  expect(second.meta?.total, '第二页 total 仍是全量 25，不是本页 5').toBe(total);
  expect(second.data ?? [], '第二页要能打开剩下的 5 条').toHaveLength(5);
  const ids = [...(first.data ?? []), ...(second.data ?? [])].map((row) => String(row.id));
  expect(new Set(ids).size, '两页合起来是 25 条不同的待办').toBe(total);
}, TIMEOUT);

test('我的申请 25 条：分页 meta.total 是真实总数，第二页能打开', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const applicant = await makeUser(admin, testApp, 'selfpg');
  const total = 25;
  for (let index = 0; index < total; index += 1) {
    await makeApproval(applicant.session, applicant.id);
  }

  const first = await jsonOf(
    await applicant.session.fetch('/approvals/mine?scope=active&page=1&pageSize=20', get()),
    200,
  );
  expect(first.meta?.total, '第一页 total 是全量 25').toBe(total);
  expect(first.data ?? []).toHaveLength(20);
  const second = await jsonOf(
    await applicant.session.fetch('/approvals/mine?scope=active&page=2&pageSize=20', get()),
    200,
  );
  expect(second.meta?.total, '第二页 total 仍是全量 25').toBe(total);
  expect(second.data ?? []).toHaveLength(5);
}, TIMEOUT);

test('已处理 3 条：分页 meta.total 是真实总数，不是本页行数', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'done');
  const target = await makeUser(admin, testApp, 'target');
  await createEmployee(connection, target.id, 'active');
  const total = 3;
  for (let index = 0; index < total; index += 1) {
    await makeApproval(admin, approver.id, [target.id]);
  }
  const pending = await jsonOf(
    await approver.session.fetch('/approvals/tasks?scope=pending&pageSize=20', get()),
    200,
  );
  expect(pending.data ?? []).toHaveLength(total);
  // 转交让原记录进入 done，审批单仍在进行中 —— 已处理列表按这类记录计数。
  for (const task of pending.data ?? []) {
    const id = String(task.id);
    const delegated = await approver.session.fetch(
      `/approvals/tasks/${id}/delegate`,
      write({ toUserId: target.id, comment: '转交复核' }),
    );
    expect(delegated.status, `转交待办 ${id} 失败：${await delegated.clone().text()}`).toBe(200);
  }
  const countedDone = await jsonOf(
    await approver.session.fetch('/approvals/tasks?countOnly=true&scope=done', get()),
    200,
  );
  expect(countedDone.meta?.total, '转交后已处理数是 3').toBe(total);

  const first = await jsonOf(
    await approver.session.fetch('/approvals/tasks?scope=done&page=1&pageSize=2', get()),
    200,
  );
  expect(first.meta?.total, '已处理 total 是 3，不是本页 2').toBe(total);
  expect(first.data ?? []).toHaveLength(2);
  const second = await jsonOf(
    await approver.session.fetch('/approvals/tasks?scope=done&page=2&pageSize=2', get()),
    200,
  );
  expect(second.meta?.total).toBe(total);
  expect(second.data ?? []).toHaveLength(1);
}, TIMEOUT);
