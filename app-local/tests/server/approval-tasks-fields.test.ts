// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect, test } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { get, write, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 「事项」列的窄字段：`GET approvals/tasks` 回包补 `amount` 与 `applicantName`。
 * 金额取任务所在轮次提交快照的 `amount`，按权限裁 —— 只有 financeRequestDocs 的
 * 全量行级读（finance 角色看全部）才回金额；staff 的 creatorOwn 范围与没授权的
 * 会话不回。快照没有这个键（purchase_request 等工作流）回 null，不编 0。
 * 申请人/经办人只回姓名。真 Postgres，数据编造。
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
const PASSWORD = 'Tasks-fields-test-123!';

interface Body extends Row {
  data?: Row[];
  meta?: { total?: number };
}

async function jsonOf(response: Response, status: number): Promise<Body> {
  const text = await response.text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return JSON.parse(text) as Body;
}

async function makeUser(
  admin: TestSession,
  app: Parameters<typeof signIn>[0],
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `tsk${marker()}`;
  const created = await jsonOf(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  const id = String(created.data?.id ?? created.id ?? '');
  expect(id, '建用户响应应当带 id').not.toBe('');
  return { id, session: await signIn(app, { username, password: PASSWORD }) };
}

async function makeApproval(
  admin: TestSession,
  approverId: string,
  data: Row,
): Promise<string> {
  const body = await jsonOf(
    await admin.fetch('/approvals', write({
      collectionName: 'financeRequestDocs',
      dataKey: `fr-${marker()}`,
      workflowKey: 'finance_request',
      data,
      submit: true,
    })),
    201,
  );
  const id = String(body.data?.id ?? '');
  expect(id, '建审批响应应当带 id').not.toBe('');
  return id;
}

async function taskOf(
  session: TestSession,
  approvalId: string,
): Promise<Row> {
  const page = await jsonOf(await session.fetch('/approvals/tasks?pageSize=100', get()), 200);
  const row = page.data?.find((item) => String(item.approvalId) === approvalId);
  expect(row, '待办里应当有这张单的任务').toBeDefined();
  return row as Row;
}

test('持有全量财务读（finance 角色）的审批人在待办里看到金额与申请人姓名', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, ['finance']);
  const approvalId = await makeApproval(admin, approver.id, {
    amount: 420,
    docNo: `QK-${marker()}`,
    handler: { userId: 'u-sample', name: '样例经办人' },
    approvers: [approver.id],
    candidates: [approver.id],
  });

  const row = await taskOf(approver.session, approvalId);
  expect(row.amount, '金额从快照取回').toBe(420);
  expect(row.applicantName, '申请人/经办人只回姓名').toBe('样例经办人');
  expect(row.collectionName).toBe('financeRequestDocs');
}, TIMEOUT);

test('只有 creatorOwn 范围（staff 角色）的审批人拿不到金额，姓名照回', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, ['staff']);
  const approvalId = await makeApproval(admin, approver.id, {
    amount: 420,
    docNo: `QK-${marker()}`,
    handler: { userId: 'u-sample', name: '样例经办人' },
    approvers: [approver.id],
    candidates: [approver.id],
  });

  const row = await taskOf(approver.session, approvalId);
  expect(row.amount, '金额按权限裁掉').toBeNull();
  expect(row.applicantName, '姓名不按权限裁').toBe('样例经办人');
}, TIMEOUT);

test('快照没有 amount 键（purchase_request 工作流）回 null，不编 0', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, ['finance']);
  const created = await jsonOf(
    await admin.fetch('/approvals', write({
      collectionName: 'purchaseRequests',
      dataKey: `pr-${marker()}`,
      workflowKey: 'purchase_request',
      data: {
        estimatedTotal: 88,
        requester: { userId: 'u-requester', name: '样例申请人' },
        approvers: [approver.id],
        candidates: [approver.id],
      },
      submit: true,
    })),
    201,
  );
  const approvalId = String(created.data?.id ?? '');
  expect(approvalId).not.toBe('');

  const row = await taskOf(approver.session, approvalId);
  expect(row.amount, '没有 amount 键回 null，不编 0').toBeNull();
  expect(row.applicantName).toBe('样例申请人');
}, TIMEOUT);

test('待办行是窄字段：恰好十个键，不带业务明细', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, ['finance']);
  const approvalId = await makeApproval(admin, approver.id, {
    amount: 420,
    docNo: `QK-${marker()}`,
    handler: { userId: 'u-sample', name: '样例经办人' },
    approvers: [approver.id],
    candidates: [approver.id],
  });

  const row = await taskOf(approver.session, approvalId);
  expect(Object.keys(row).sort()).toEqual([
    'amount',
    'applicantName',
    'approvalId',
    'collectionName',
    'docNo',
    'dueAt',
    'id',
    'nodeKey',
    'seq',
    'status',
  ]);
}, TIMEOUT);
