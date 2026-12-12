// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-080 一期第二片验收 1/2/4/5/7（真 Postgres）：发起与重复、可改单据、通过落
 * correct 行、驳回不留行、撤回三种、明细裁剪。数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const PATH = '/document-corrections';
const TIMEOUT = 30_000;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);
type Ctx = Parameters<typeof signIn>[0];
type Conn = Parameters<typeof createItem>[0];

async function makeUser(admin: TestSession, testApp: Ctx, roles: readonly string[]): Promise<{
  id: string; session: TestSession;
}> {
  const username = `r080${marker()}`;
  const response = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username}@example.test`,
    password: 'R080-correction-test-123!',
    roleScopes: { app: [...roles] },
  }));
  expect(response.status, `建用户失败：${await response.clone().text()}`).toBe(201);
  const body = await jsonOf(response);
  const id = String((body.data as Row | undefined)?.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(testApp, { username, password: 'R080-correction-test-123!' }) };
}

async function makeDepartmentWithManager(
  admin: TestSession,
  connection: Conn,
  managerId: string,
): Promise<{ id: string; code: string }> {
  const code = unique('D80');
  const response = await admin.fetch('/departments', write({
    title: `更正测试部${code}`, code, kind: 'department',
  }));
  expect(response.status).toBe(201);
  const id = String(((await jsonOf(response)).data as Row).id);
  await connection.query.updateTable('departments')
    .set({ managerId, active: true }).where('id', '=', id).execute();
  return { id, code };
}

/** 申请人主部门指向该部门；审批人解析才有部门主管可派。 */
async function setPrimaryDepartment(connection: Conn, userId: string, departmentId: string): Promise<void> {
  await connection.query.insertInto('departmentMembers').values({
    id: `dm-${randomUUID()}`, departmentId, userId, isPrimary: true, createdAt: new Date(),
  }).execute();
}

interface Setup {
  applicant: { id: string; session: TestSession };
  approver: { id: string; session: TestSession };
}

async function setup(admin: TestSession, testApp: Ctx, connection: Conn): Promise<Setup> {
  const approver = await makeUser(admin, testApp, ['staff']);
  const applicant = await makeUser(admin, testApp, ['purchase']);
  await createEmployee(connection, applicant.id);
  await createEmployee(connection, approver.id);
  const department = await makeDepartmentWithManager(admin, connection, approver.id);
  await setPrimaryDepartment(connection, applicant.id, department.id);
  return { applicant, approver };
}

async function submittedOrder(session: TestSession, connection: Conn): Promise<Row> {
  const item = await createItem(connection);
  const order = await createOrder(session, 'purchase', {
    remark: '更正测试订单',
    lines: [{ itemId: item, qty: 2, price: 3 }],
  });
  const submitted = await session.fetch(`/purchase-orders/${String(order.id)}/submit`, write());
  expect(submitted.status, `提交订单失败：${await submitted.clone().text()}`).toBe(200);
  const body = await jsonOf(submitted);
  expect(body.status).toBe('ordered');
  return {
    id: String(order.id),
    docNo: String(body.orderNo ?? order.orderNo ?? ''),
    orderDate: String(body.orderDate ?? order.orderDate ?? ''),
  };
}

async function requestCorrection(
  session: TestSession,
  doc: Row,
  override: Row = {},
): Promise<Response> {
  return await session.fetch(PATH, write({
    docType: 'purchaseOrders',
    docId: doc.id,
    reason: '数量填错需要更正',
    details: [{ field: 'remark', before: '旧备注', after: '新备注' }],
    ...override,
  }));
}

async function correctionOf(connection: Conn, id: string): Promise<Row> {
  const row = await connection.repository<Row>('documentCorrections').findOne({ filter: { id } });
  expect(row, `更正申请 ${id} 应存在`).toBeDefined();
  return row as Row;
}

async function logsOf(connection: Conn, docType: string, docId: string): Promise<Row[]> {
  return await connection.query.selectFrom('operationLogs').selectAll()
    .where('docType', '=', docType).where('docId', '=', docId).execute() as Row[];
}

async function taskOf(connection: Conn, approvalId: string): Promise<Row> {
  const rows = await connection.query
    .selectFrom('approvalRecords')
    .innerJoin('approvalRounds', 'approvalRecords.roundId', 'approvalRounds.id')
    .select(['approvalRecords.id as id', 'approvalRecords.assigneeId as assigneeId'])
    .where('approvalRounds.approvalId', '=', approvalId).execute();
  expect(rows).toHaveLength(1);
  return rows[0] as Row;
}

test('发起：同事务建审批单与 create 留痕；同单重复发起 422 CORRECTION_IN_PROGRESS', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { applicant, approver } = await setup(admin, testApp, connection);
  const order = await submittedOrder(applicant.session, connection);

  const created = await requestCorrection(applicant.session, order);
  expect(created.status, `发起失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  const data = body.data as Row;
  expect(data).toMatchObject({ docType: 'purchaseOrders', docId: order.id, status: 'requested' });
  expect(String(data.approvalId ?? '')).not.toBe('');
  expect(String(data.docNo ?? '')).toBe(order.docNo);

  const row = await correctionOf(connection, String(data.id));
  expect(row.status).toBe('requested');
  expect(row.reason).toBe('数量填错需要更正');
  const approval = await connection.repository<Row>('approvals')
    .findOne({ filter: { id: String(data.approvalId) } });
  expect(approval?.workflowKey).toBe('document_correction');
  expect(approval?.status).toBe('submitted');
  const createLogs = (await logsOf(connection, 'documentCorrections', String(data.id)))
    .filter((entry) => entry.action === 'create');
  expect(createLogs).toHaveLength(1);

  const task = await taskOf(connection, String(data.approvalId));
  expect(String(task.assigneeId)).toBe(approver.id);

  const again = await requestCorrection(applicant.session, order);
  expect(again.status).toBe(422);
  expect((await jsonOf(again)).error?.reason).toBe('CORRECTION_IN_PROGRESS');
}, TIMEOUT);

test('可改的单据不许更正：草稿 → 422 CORRECTION_DOC_EDITABLE', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { applicant } = await setup(admin, testApp, connection);
  const item = await createItem(connection);
  const order = await createOrder(applicant.session, 'purchase', {
    remark: '草稿', lines: [{ itemId: item, qty: 1 }],
  });
  const refused = await requestCorrection(applicant.session, { id: String(order.id) });
  expect(refused.status).toBe(422);
  expect((await jsonOf(refused)).error?.reason).toBe('CORRECTION_DOC_EDITABLE');
}, TIMEOUT);

test('审批通过 → approved 且 operation_logs 多一行 correct；驳回只改状态', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const first = await setup(admin, testApp, connection);
  const orderA = await submittedOrder(first.applicant.session, connection);
  const createdA = await requestCorrection(first.applicant.session, orderA);
  const dataA = (await jsonOf(createdA)).data as Row;
  const idA = String(dataA.id);
  const approvalA = String(dataA.approvalId);

  const taskA = await taskOf(connection, approvalA);
  const approved = await first.approver.session.fetch(
    `/approvals/tasks/${String(taskA.id)}/approve`, write({ comment: '同意' }),
  );
  expect(approved.status, `审批通过失败：${await approved.clone().text()}`).toBe(200);
  expect((await correctionOf(connection, idA)).status).toBe('approved');
  const correct = (await logsOf(connection, 'purchaseOrders', orderA.id))
    .filter((entry) => entry.action === 'correct');
  expect(correct).toHaveLength(1);
  expect(correct[0]?.reason).toBe('数量填错需要更正');
  expect(correct[0]?.docId).toBe(orderA.id);

  const second = await setup(admin, testApp, connection);
  const orderB = await submittedOrder(second.applicant.session, connection);
  const createdB = await requestCorrection(second.applicant.session, orderB);
  const dataB = (await jsonOf(createdB)).data as Row;
  const taskB = await taskOf(connection, String(dataB.approvalId));
  const rejected = await second.approver.session.fetch(
    `/approvals/tasks/${String(taskB.id)}/reject`, write({ comment: '不同意' }),
  );
  expect(rejected.status, `审批驳回失败：${await rejected.clone().text()}`).toBe(200);
  expect((await correctionOf(connection, String(dataB.id))).status).toBe('rejected');
  expect((await logsOf(connection, 'purchaseOrders', orderB.id))
    .filter((entry) => entry.action === 'correct')).toHaveLength(0);
}, TIMEOUT);

test('撤回三种：无人处理带原因 → withdrawn；已处理 → 422；不带原因 → 400', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { applicant, approver } = await setup(admin, testApp, connection);
  const order = await submittedOrder(applicant.session, connection);
  const created = await requestCorrection(applicant.session, order);
  const data = (await jsonOf(created)).data as Row;

  const noReason = await applicant.session.fetch(
    `${PATH}/${String(data.id)}/withdraw`, write({}),
  );
  expect(noReason.status).toBe(400);
  expect((await jsonOf(noReason)).error?.reason).toBe('OPLOG_REASON_REQUIRED');
  expect((await correctionOf(connection, String(data.id))).status).toBe('requested');

  const withdrawn = await applicant.session.fetch(
    `${PATH}/${String(data.id)}/withdraw`, write({ reason: '填错了撤回' }),
  );
  expect(withdrawn.status, `撤回失败：${await withdrawn.clone().text()}`).toBe(200);
  expect((await correctionOf(connection, String(data.id))).status).toBe('withdrawn');

  const order2 = await submittedOrder(applicant.session, connection);
  const created2 = await requestCorrection(applicant.session, order2);
  const data2 = (await jsonOf(created2)).data as Row;
  const task = await taskOf(connection, String(data2.approvalId));
  await approver.session.fetch(
    `/approvals/tasks/${String(task.id)}/approve`, write({ comment: '先处理' }),
  );
  const blocked = await applicant.session.fetch(
    `${PATH}/${String(data2.id)}/withdraw`, write({ reason: '已处理' }),
  );
  expect(blocked.status).toBe(422);
  expect((await jsonOf(blocked)).error?.reason).toBe('CORRECTION_NOT_WITHDRAWABLE');
}, TIMEOUT);

test('明细裁剪：没有价格动作的申请人读详情只回改过，敏感值不入库', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { applicant } = await setup(admin, testApp, connection);
  const order = await submittedOrder(applicant.session, connection);

  // 只给单据读动作与更正申请动作，不给 purchaseOrders.viewPrice。
  const limited = await makeRoleUser(admin, testApp, 'r080noprice', [
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }] },
    { resource: { type: 'composite', id: 'documentCorrections' }, actions: [{ action: 'request' }, { action: 'view' }] },
  ]);
  const secretPhone = 'SENSITIVE-PHONE-DO-NOT-STORE';
  const created = await limited.session.fetch(PATH, write({
    docType: 'purchaseOrders',
    docId: order.id,
    reason: '价格与联系方式裁剪',
    details: [
      { field: 'discountAmount', before: 100, after: 200 },
      { field: 'contactPhone', before: secretPhone, after: secretPhone },
    ],
  }));
  expect(created.status, `发起失败：${await created.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(created)).data as Row).id);

  const detail = await limited.session.fetch(`${PATH}/${id}`, get());
  expect(detail.status).toBe(200);
  const details = (((await jsonOf(detail)).data as Row).details as { changed: Row[] }).changed;
  expect(details.find((entry) => entry.field === 'discountAmount')).toMatchObject({ changed: true });
  expect(details.find((entry) => entry.field === 'discountAmount')).not.toHaveProperty('before');
  expect(details.find((entry) => entry.field === 'contactPhone')).toMatchObject({ changed: true });

  const raw = await connection.query.selectFrom('documentCorrections')
    .select('details').where('id', '=', id).executeTakeFirst();
  expect(String(raw?.details)).not.toContain(secretPhone);
}, TIMEOUT);

test('明细只收该单据类型已登记的表头字段：嵌套路径与未知字段 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { applicant } = await setup(admin, testApp, connection);
  const order = await submittedOrder(applicant.session, connection);

  // 明细行的嵌套路径与编造的字段都不在登记表里；字段值的类型先不校验，先看字段键。
  for (const field of ['lines.0.qty', 'lines[0].qty', 'notAField']) {
    const refused = await requestCorrection(applicant.session, order, {
      details: [{ field, after: 1 }],
    });
    expect(
      refused.status,
      `${field} 应当 422：${await refused.clone().text()}`,
    ).toBe(422);
    expect((await jsonOf(refused)).error?.reason).toBe('CORRECTION_FIELD_UNSUPPORTED');
  }

  const rows = await connection.query.selectFrom('documentCorrections')
    .select('id').where('docId', '=', order.id).execute();
  expect(rows, '被拒绝的申请不落库').toHaveLength(0);
}, TIMEOUT);

test('明细的值类型要跟字段类型匹配：日期 / 金额字段各一条，合法值仍可发起', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { applicant } = await setup(admin, testApp, connection);
  const order = await submittedOrder(applicant.session, connection);

  const badDate = await requestCorrection(applicant.session, order, {
    details: [{ field: 'orderDate', before: order.orderDate, after: '不是日期' }],
  });
  expect(badDate.status, `日期字段收非法值应当 422：${await badDate.clone().text()}`).toBe(422);
  expect((await jsonOf(badDate)).error?.reason).toBe('CORRECTION_FIELD_TYPE_MISMATCH');

  const badAmount = await requestCorrection(applicant.session, order, {
    details: [{ field: 'discountAmount', before: 0, after: 'abc' }],
  });
  expect(badAmount.status, `金额字段收非数字应当 422：${await badAmount.clone().text()}`).toBe(422);
  expect((await jsonOf(badAmount)).error?.reason).toBe('CORRECTION_FIELD_TYPE_MISMATCH');

  const good = await requestCorrection(applicant.session, order, {
    details: [
      { field: 'orderDate', before: order.orderDate, after: '2026-12-31' },
      { field: 'discountAmount', before: 0, after: 12.5 },
    ],
  });
  expect(good.status, `合法明细应当 201：${await good.clone().text()}`).toBe(201);
  const details = (((await jsonOf(good)).data as Row).details as { changed: Row[] }).changed;
  expect(details.find((entry) => entry.field === 'orderDate')).toMatchObject({
    before: order.orderDate, after: '2026-12-31',
  });
  expect(details.find((entry) => entry.field === 'discountAmount')).toMatchObject({
    before: 0, after: 12.5,
  });
}, TIMEOUT);
