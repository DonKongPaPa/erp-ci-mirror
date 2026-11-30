// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createEmployee, unique, write, type Row } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * SIMU-F17：没有 purchaseRequests.view 的审批人只能在审批详情里看请购单明细。
 * 明细由审批端点按自己的授权范围读回原单行，只回审批需要的窄列。真 Postgres，数据编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);

interface Body extends Row {
  data?: Row;
  id?: string;
  error?: { reason?: string };
}

async function jsonOf(response: Response): Promise<Body & { _text: string }> {
  const text = await response.text();
  let parsed: Body;
  try {
    parsed = JSON.parse(text) as Body;
  } catch {
    parsed = { raw: text };
  }
  return { ...parsed, _text: text };
}

async function expectStatus(response: Response, status: number): Promise<Body & { _text: string }> {
  const body = await jsonOf(response);
  expect(response.status, `期望 ${status}，实际 ${response.status}：${body._text}`).toBe(status);
  return body;
}

async function makeUser(
  admin: TestSession,
  app: Parameters<typeof signIn>[0],
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `f17${marker()}`;
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: 'F17-lines-test-123!',
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  const id = String(created.data?.id ?? created.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(app, { username, password: 'F17-lines-test-123!' }) };
}

async function makeDepartment(
  admin: TestSession,
  connection: Parameters<typeof createEmployee>[0],
  managerId: string,
): Promise<{ id: string }> {
  const code = unique('DEPT');
  const created = await expectStatus(
    await admin.fetch('/departments', write({ title: `请购部${code}`, code, kind: 'department' })),
    201,
  );
  const id = String(created.data?.id ?? '');
  await connection.query.updateTable('departments')
    .set({ managerId, active: true }).where('id', '=', id).execute();
  return { id };
}

async function makeItem(
  connection: Parameters<typeof createEmployee>[0],
): Promise<{ id: string; code: string }> {
  const id = `item-${randomUUID()}`;
  const code = `MTL${marker().toUpperCase()}`;
  const now = new Date();
  await connection.query.insertInto('items').values({
    id,
    code,
    name: 'Sample Steel Sheet',
    itemType: 'product',
    unitCode: 'KG',
    spec: '1.5mm',
    note: 'Sample line note',
    status: 'active',
    createdById: 'f17-test',
    createdAt: now,
    updatedAt: now,
  }).execute();
  return { id, code };
}

test('审批人没有请购单 view，也能在审批详情读到提交时的六列明细', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, ['planning']);
  const approver = await makeUser(admin, testApp, ['staff']);
  const outsider = await makeUser(admin, testApp, ['staff']);
  await createEmployee(connection, planner.id);
  await createEmployee(connection, approver.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await makeItem(connection);

  const draft = await expectStatus(
    await planner.session.fetch('/purchase-requests', write({ departmentId: department.id })),
    201,
  );
  const requestId = String(draft.data?.id ?? draft.id ?? '');
  expect(requestId).not.toBe('');
  await expectStatus(
    await planner.session.fetch(`/purchase-requests/${requestId}/lines`, write({
      lines: [{ itemId: item.id, qty: 10, expectedPrice: 6 }],
    })),
    200,
  );
  const submitted = await expectStatus(
    await planner.session.fetch(`/purchase-requests/${requestId}/submit`, write()),
    200,
  );
  const approvalId = String(submitted.data?.approvalId ?? submitted.approvalId ?? '');
  expect(approvalId).not.toBe('');

  // 审批人没有原单读权限：原单端点 404，明细只能从审批详情来。
  await expectStatus(await approver.session.fetch(`/purchase-requests/${requestId}`), 404);

  const detail = await expectStatus(await approver.session.fetch(`/approvals/${approvalId}`), 200);
  const lines = detail.data?.documentLines as Row[] | undefined;
  expect(lines, '审批详情回包必须带 documentLines').toBeDefined();
  expect(lines).toHaveLength(1);
  expect(lines![0]).toEqual({
    itemCode: item.code,
    itemName: 'Sample Steel Sheet',
    unitCode: 'KG',
    qty: 10,
    expectedPrice: 6,
    expectedAmount: 60,
  });
  // 键集合严格是六列：没有备注，也没有 id / itemId / spec / 人员 / 附件字段。
  expect(Object.keys(lines![0]).sort()).toEqual([
    'expectedAmount', 'expectedPrice', 'itemCode', 'itemName', 'qty', 'unitCode',
  ]);
  expect(detail.data?.documentLinesSource).toBe('snapshot');
  expect(JSON.stringify(lines![0])).not.toContain(item.id);
  expect(detail._text).not.toContain('Sample line note');

  // 提交后原单被改成 99：审批详情仍以提交快照为准。
  await connection.query.updateTable('purchase_request_lines')
    .set({ qty: 99 }).where('request_id', '=', requestId).execute();
  const afterEdit = await expectStatus(await approver.session.fetch(`/approvals/${approvalId}`), 200);
  expect(afterEdit.data?.documentLinesSource).toBe('snapshot');
  expect((afterEdit.data?.documentLines as Row[] | undefined)?.[0]?.qty).toBe(10);

  // 不属于申请人/审批人范围的人连审批单都读不到，更拿不到行。
  await expectStatus(await outsider.session.fetch(`/approvals/${approvalId}`), 404);
}, TIMEOUT);

test('旧审批快照没有 lines 时回落实时原单，并标记 live', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, ['planning']);
  const approver = await makeUser(admin, testApp, ['staff']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await makeItem(connection);
  const draft = await expectStatus(
    await planner.session.fetch('/purchase-requests', write({ departmentId: department.id })),
    201,
  );
  const requestId = String(draft.data?.id ?? draft.id ?? '');
  await expectStatus(
    await planner.session.fetch(`/purchase-requests/${requestId}/lines`, write({
      lines: [{ itemId: item.id, qty: 7, expectedPrice: 2 }],
    })),
    200,
  );
  // 老式审批：快照只有单号与审批人，没有 lines。
  const created = await expectStatus(
    await admin.fetch('/approvals', write({
      collectionName: 'purchaseRequests',
      dataKey: requestId,
      workflowKey: 'simple',
      data: { docNo: 'QG-OLD-0001', approvers: [approver.id] },
      submit: true,
    })),
    201,
  );
  const approvalId = String(created.data?.id ?? '');
  expect(approvalId).not.toBe('');

  const detail = await expectStatus(await approver.session.fetch(`/approvals/${approvalId}`), 200);
  expect(detail.data?.documentLinesSource).toBe('live');
  expect(detail.data?.documentLines).toEqual([{
    itemCode: item.code,
    itemName: 'Sample Steel Sheet',
    unitCode: 'KG',
    qty: 7,
    expectedPrice: 2,
    expectedAmount: 14,
  }]);
}, TIMEOUT);

test('写端点登记表把 POST /api/approvals 的动作登记为 submit', async () => {
  const { WRITE_ENDPOINT_REGISTRY } = await import('../../server/operation-log-registry.js');
  const row = WRITE_ENDPOINT_REGISTRY.find(
    (entry) => entry.method === 'POST' && entry.pathPattern === '/api/approvals',
  );
  expect(row?.action).toBe('submit');
});

test('提交产生的审批操作记录动作为 submit，草稿创建仍为 create', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, ['staff']);
  const submitted = await expectStatus(
    await admin.fetch('/approvals', write({
      collectionName: 'purchaseRequests',
      dataKey: `f17-${marker()}`,
      workflowKey: 'simple',
      data: { amount: 1, approvers: [approver.id] },
      submit: true,
    })),
    201,
  );
  const draft = await expectStatus(
    await admin.fetch('/approvals', write({
      collectionName: 'purchaseRequests',
      dataKey: `f17-${marker()}`,
      workflowKey: 'simple',
      data: { amount: 1, approvers: [approver.id] },
      submit: false,
    })),
    201,
  );

  const logs = await connection.query
    .selectFrom('operationLogs')
    .select(['docType', 'docId', 'action'])
    .where('docType', '=', 'approval')
    .execute();
  const of = (id: string) => logs.find((row) => String(row.docId) === id)?.action;
  expect(of(String(submitted.data?.id ?? ''))).toBe('submit');
  expect(of(String(draft.data?.id ?? ''))).toBe('create');
}, TIMEOUT);
