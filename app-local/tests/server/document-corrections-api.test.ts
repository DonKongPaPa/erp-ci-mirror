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
  createDictEntry,
  createEmployee,
  createOrder,
  createWarehouse,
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
 * correct 行、驳回不留行、撤回三种、明细裁剪。
 * R-137 第一片更新：状态改白名单（草稿也回 DOC_CORRECTION_STATUS_NOT_ALLOWED）、
 * 字段只收 A 类（B 类回 DOC_CORRECTION_FIELD_NOT_CORRECTABLE）、通过后回写原单。
 * 数据一律编造。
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
    remark: '更正测试订单',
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
    details: [{ field: 'remark', before: '更正测试订单', after: '新备注' }],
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

test('可改的单据不许更正：草稿 → 422 DOC_CORRECTION_STATUS_NOT_ALLOWED', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { applicant } = await setup(admin, testApp, connection);
  const item = await createItem(connection);
  const order = await createOrder(applicant.session, 'purchase', {
    remark: '草稿', lines: [{ itemId: item, qty: 1 }],
  });
  const refused = await requestCorrection(applicant.session, { id: String(order.id) });
  expect(refused.status).toBe(422);
  expect((await jsonOf(refused)).error?.reason).toBe('DOC_CORRECTION_STATUS_NOT_ALLOWED');
}, TIMEOUT);

test('审批通过 → 回写原单、appliedAt 有值、correct 行写明改前改后；驳回不改原单', async ({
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
  const approvedRow = await correctionOf(connection, idA);
  expect(approvedRow.status).toBe('approved');
  expect(approvedRow.appliedAt).not.toBeNull();
  const updatedOrder = await jsonOf(
    await first.applicant.session.fetch(`/purchase-orders/${String(orderA.id)}`, get()),
  );
  expect(updatedOrder.remark).toBe('新备注');
  const correct = (await logsOf(connection, 'purchaseOrders', orderA.id))
    .filter((entry) => entry.action === 'correct');
  expect(correct).toHaveLength(1);
  expect(correct[0]?.reason).toBe('数量填错需要更正');
  expect(correct[0]?.docId).toBe(orderA.id);
  const summary = JSON.parse(String(correct[0]?.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
  };
  expect(summary.changed.find((entry) => entry.field === 'remark')).toEqual({
    field: 'remark', before: '更正测试订单', after: '新备注',
  });
  expect(String(correct[0]?.actorId)).toBe(first.applicant.id);

  const second = await setup(admin, testApp, connection);
  const orderB = await submittedOrder(second.applicant.session, connection);
  const createdB = await requestCorrection(second.applicant.session, orderB);
  const dataB = (await jsonOf(createdB)).data as Row;
  const taskB = await taskOf(connection, String(dataB.approvalId));
  const rejected = await second.approver.session.fetch(
    `/approvals/tasks/${String(taskB.id)}/reject`, write({ comment: '不同意' }),
  );
  expect(rejected.status, `审批驳回失败：${await rejected.clone().text()}`).toBe(200);
  const rejectedRow = await correctionOf(connection, String(dataB.id));
  expect(rejectedRow.status).toBe('rejected');
  expect(rejectedRow.appliedAt).toBeNull();
  const unchangedOrder = await jsonOf(
    await second.applicant.session.fetch(`/purchase-orders/${String(orderB.id)}`, get()),
  );
  expect(unchangedOrder.remark).toBe('更正测试订单');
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

test('明细只收 A 类字段：嵌套路径、未知字段与 B 类字段都 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { applicant } = await setup(admin, testApp, connection);
  const order = await submittedOrder(applicant.session, connection);

  // 明细行的嵌套路径、编造的字段与 B 类字段都不在白名单里；先看字段键。
  for (const field of ['lines.0.qty', 'lines[0].qty', 'notAField', 'orderDate', 'discountAmount']) {
    const refused = await requestCorrection(applicant.session, order, {
      details: [{ field, before: 0, after: 1 }],
    });
    expect(
      refused.status,
      `${field} 应当 422：${await refused.clone().text()}`,
    ).toBe(422);
    expect((await jsonOf(refused)).error?.reason).toBe('DOC_CORRECTION_FIELD_NOT_CORRECTABLE');
  }

  const rows = await connection.query.selectFrom('documentCorrections')
    .select('id').where('docId', '=', order.id).execute();
  expect(rows, '被拒绝的申请不落库').toHaveLength(0);
}, TIMEOUT);

test('明细的值类型要跟字段类型匹配：非标量 422，合法 A 类字段仍可发起', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { applicant } = await setup(admin, testApp, connection);
  const order = await submittedOrder(applicant.session, connection);

  const badValue = await requestCorrection(applicant.session, order, {
    details: [{ field: 'remark', before: '更正测试订单', after: { nested: true } }],
  });
  expect(badValue.status, `非标量应当 422：${await badValue.clone().text()}`).toBe(422);
  expect((await jsonOf(badValue)).error?.reason).toBe('CORRECTION_FIELD_TYPE_MISMATCH');

  const good = await requestCorrection(applicant.session, order, {
    details: [
      { field: 'remark', before: '更正测试订单', after: '新备注' },
    ],
  });
  expect(good.status, `合法明细应当 201：${await good.clone().text()}`).toBe(201);
  const details = (((await jsonOf(good)).data as Row).details as { changed: Row[] }).changed;
  expect(details.find((entry) => entry.field === 'remark')).toMatchObject({
    before: '更正测试订单', after: '新备注',
  });
}, TIMEOUT);

test('A 类敏感字段（联系电话）的改前改后保留在申请明细里，回写需要按值核对与写入', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { applicant } = await setup(admin, testApp, connection);
  const order = await submittedOrder(applicant.session, connection);

  const limited = await makeRoleUser(admin, testApp, 'r080noprice', [
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }] },
    { resource: { type: 'composite', id: 'documentCorrections' }, actions: [{ action: 'request' }, { action: 'view' }] },
  ]);
  const oldPhone = '000-1111';
  const newPhone = '000-2222';
  const created = await limited.session.fetch(PATH, write({
    docType: 'purchaseOrders',
    docId: order.id,
    reason: '联系方式更正',
    details: [{ field: 'contactPhone', before: oldPhone, after: newPhone }],
  }));
  expect(created.status, `发起失败：${await created.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(created)).data as Row).id);

  const detail = await limited.session.fetch(`${PATH}/${id}`, get());
  expect(detail.status).toBe(200);
  const details = (((await jsonOf(detail)).data as Row).details as { changed: Row[] }).changed;
  expect(details.find((entry) => entry.field === 'contactPhone')).toMatchObject({
    before: oldPhone, after: newPhone,
  });

  const raw = await connection.query.selectFrom('documentCorrections')
    .select('details').where('id', '=', id).executeTakeFirst();
  expect(String(raw?.details)).toContain(newPhone);
}, TIMEOUT);

async function requestCorrectionApply(
  session: TestSession,
  docType: string,
  docId: string,
  details: readonly Row[],
  reason = 'R137 更正测试',
): Promise<Response> {
  return await session.fetch(PATH, write({ docType, docId, reason, details }));
}

async function createdOf(response: Response): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `发起更正失败：${text}`).toBe(201);
  return (await jsonOf(response)).data as Row;
}

async function correctionRow(connection: Conn, id: string): Promise<Row> {
  const row = await connection.query.selectFrom('document_corrections')
    .selectAll().where('id', '=', id).executeTakeFirst();
  expect(row, `更正申请 ${id} 应存在`).toBeDefined();
  return row as Row;
}

async function taskRow(
  connection: Conn,
  approvalId: string,
  assigneeId: string,
): Promise<Row> {
  const rows = await connection.query
    .selectFrom('approvalRecords')
    .innerJoin('approvalRounds', 'approvalRecords.roundId', 'approvalRounds.id')
    .select([
      'approvalRecords.id as id',
      'approvalRecords.assigneeId as assigneeId',
      'approvalRecords.status as status',
    ])
    .where('approvalRounds.approvalId', '=', approvalId).execute();
  const mine = rows.find((row) => String(row.assigneeId) === assigneeId);
  expect(mine, `审批单 ${approvalId} 应有分配给申请人的任务`).toBeDefined();
  return mine as Row;
}

async function approveCorrection(
  session: TestSession,
  connection: Conn,
  created: Row,
): Promise<Response> {
  const task = await taskRow(connection, String(created.approvalId), String(session.user.id));
  return await session.fetch(
    `/approvals/tasks/${String(task.id)}/approve`, write({ comment: '同意' }),
  );
}

async function correctLogs(connection: Conn, docId: string): Promise<Row[]> {
  return await connection.query.selectFrom('operationLogs').selectAll()
    .where('docId', '=', docId).where('action', '=', 'correct').execute() as Row[];
}

function changedOf(log: Row): readonly Row[] {
  return (JSON.parse(String(log.changeSummary)) as { changed: readonly Row[] }).changed;
}

test('销售订单：批准后回写联系电话，写 appliedAt，correct 写明旧 → 新', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    contactName: '旧联系人',
    contactPhone: '000-1111',
    remark: '旧备注',
    lines: [{ itemId: item, qty: 2, price: 3 }],
  });
  const orderId = String(order.id);
  expect((await admin.fetch(`/sales-orders/${orderId}/submit`, write())).status).toBe(200);
  const before = await jsonOf(await admin.fetch(`/sales-orders/${orderId}`, get()));
  expect(before.contactPhone).toBe('000-1111');
  const oldUpdatedAt = new Date('2026-12-01T00:00:00.000Z');
  await connection.query.updateTable('sales_orders').set({ updatedAt: oldUpdatedAt })
    .where('id', '=', orderId).execute();

  const created = await createdOf(await requestCorrectionApply(admin, 'salesOrders', orderId, [
    { field: 'contactPhone', before: '000-1111', after: '000-2222' },
    { field: 'contactName', before: '旧联系人', after: '新联系人' },
  ]));
  const approved = await approveCorrection(admin, connection, created);
  expect(approved.status, `审批通过失败：${await approved.clone().text()}`).toBe(200);

  const detail = await jsonOf(await admin.fetch(`/sales-orders/${orderId}`, get()));
  expect(detail.contactPhone).toBe('000-2222');
  expect(detail.contactName).toBe('新联系人');
  expect(detail.remark).toBe('旧备注');

  const afterRow = await connection.query.selectFrom('sales_orders')
    .select('updated_at').where('id', '=', orderId).executeTakeFirstOrThrow();
  expect(new Date(String(afterRow.updated_at)).getTime()).toBeGreaterThan(oldUpdatedAt.getTime());

  const row = await correctionRow(connection, String(created.id));
  expect(row.status).toBe('approved');
  expect(row.appliedAt).not.toBeNull();
  const view = (await jsonOf(await admin.fetch(`${PATH}/${String(created.id)}`, get()))).data as Row;
  expect(view.appliedAt).not.toBeNull();

  const logs = await correctLogs(connection, orderId);
  expect(logs).toHaveLength(1);
  const changed = changedOf(logs[0]!);
  expect(changed.find((entry) => entry.field === 'contactPhone')).toEqual({
    field: 'contactPhone', before: '000-1111', after: '000-2222',
  });
  expect(changed.find((entry) => entry.field === 'contactName')).toEqual({
    field: 'contactName', before: '旧联系人', after: '新联系人',
  });
  expect(String(logs[0]!.actorId)).toBe(String(admin.user.id));
}, TIMEOUT);

test('库存单据：已过账改备注，批准后回写且记 correct', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const warehouseId = String((await createWarehouse(admin)).id);
  const created = await admin.fetch('/stock-docs', write({
    docType: 'in',
    reason: 'purchase_receipt',
    remark: '旧库存备注',
    lines: [{ itemId, warehouseId, qty: 5 }],
  }));
  expect(created.status, `建库存单失败：${await created.clone().text()}`).toBe(201);
  const docId = String(((await jsonOf(created)).id));
  expect((await admin.fetch(`/stock-docs/${docId}/post`, write())).status).toBe(200);

  const request = await createdOf(await requestCorrectionApply(admin, 'stockDocs', docId, [
    { field: 'remark', before: '旧库存备注', after: '新库存备注' },
  ]));
  const approved = await approveCorrection(admin, connection, request);
  expect(approved.status, `审批通过失败：${await approved.clone().text()}`).toBe(200);

  const detail = await jsonOf(await admin.fetch(`/stock-docs/${docId}`, get()));
  expect(detail.remark).toBe('新库存备注');
  expect((await correctionRow(connection, String(request.id))).appliedAt).not.toBeNull();
  const logs = await correctLogs(connection, docId);
  expect(logs).toHaveLength(1);
  expect(changedOf(logs[0]!).find((entry) => entry.field === 'remark')).toEqual({
    field: 'remark', before: '旧库存备注', after: '新库存备注',
  });
}, TIMEOUT);

test('收入记录：已确认改付款方与项目，批准后回写两列', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const oldProject = unique('PRJOLD');
  const newProject = unique('PRJNEW');
  await createDictEntry(connection, 'project', oldProject);
  await createDictEntry(connection, 'project', newProject);
  const created = await admin.fetch('/income-records', write({
    incomeDate: '2026-11-28',
    bindMode: 'none',
    amount: 100,
    payerName: '旧付款方',
    projectCode: oldProject,
    remark: '旧收入备注',
    confirm: true,
  }));
  expect(created.status, `建收入记录失败：${await created.clone().text()}`).toBe(201);
  const docId = String(((await jsonOf(created)).id));

  const request = await createdOf(await requestCorrectionApply(admin, 'incomeRecords', docId, [
    { field: 'payerName', before: '旧付款方', after: '新付款方' },
    { field: 'projectCode', before: oldProject, after: newProject },
  ]));
  const approved = await approveCorrection(admin, connection, request);
  expect(approved.status, `审批通过失败：${await approved.clone().text()}`).toBe(200);

  const detail = await jsonOf(await admin.fetch(`/income-records/${docId}`, get()));
  expect(detail.payerName).toBe('新付款方');
  expect(detail.projectCode).toBe(newProject);
  expect((await correctionRow(connection, String(request.id))).appliedAt).not.toBeNull();
  const logs = await correctLogs(connection, docId);
  expect(logs).toHaveLength(1);
  const changed = changedOf(logs[0]!);
  expect(changed.find((entry) => entry.field === 'payerName')).toEqual({
    field: 'payerName', before: '旧付款方', after: '新付款方',
  });
  expect(changed.find((entry) => entry.field === 'projectCode')).toEqual({
    field: 'projectCode', before: oldProject, after: newProject,
  });
}, TIMEOUT);

test('应收对账单：已确认改联系人，批准后回写', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const docId = `recon-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('receivable_recons').values({
    id: docId,
    doc_no: unique('RX'),
    recon_date: '2026-11-28',
    customer_id: 'customer-r137-test',
    contact_name: '旧对账联系人',
    phone: '000-3333',
    period_amount: 100,
    status: 'confirmed',
    recon_status: 'unsettled',
    reconciled_income_amount: 0,
    reconciled_invoice_amount: 0,
    project_code: null,
    remark: '旧对账备注',
    created_by_id: 'r137-test',
    confirmed_at: now,
    created_at: now,
    updated_at: now,
  }).execute();

  const request = await createdOf(await requestCorrectionApply(admin, 'receivableRecons', docId, [
    { field: 'contactName', before: '旧对账联系人', after: '新对账联系人' },
  ]));
  const approved = await approveCorrection(admin, connection, request);
  expect(approved.status, `审批通过失败：${await approved.clone().text()}`).toBe(200);

  const detail = await jsonOf(await admin.fetch(`/receivable-recons/${docId}`, get()));
  expect(detail.contactName).toBe('新对账联系人');
  expect((await correctionRow(connection, String(request.id))).appliedAt).not.toBeNull();
  const logs = await correctLogs(connection, docId);
  expect(logs).toHaveLength(1);
  expect(changedOf(logs[0]!).find((entry) => entry.field === 'contactName')).toEqual({
    field: 'contactName', before: '旧对账联系人', after: '新对账联系人',
  });
}, TIMEOUT);

test('单据类型不支持：报价单、检验单、请购单 422 DOC_CORRECTION_DOC_TYPE_UNSUPPORTED', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  for (const docType of ['quotations', 'inspectionOrders', 'purchaseRequests']) {
    const refused = await requestCorrectionApply(admin, docType, `missing-${docType}`, [
      { field: 'remark', before: 'a', after: 'b' },
    ]);
    expect(refused.status, `${docType} 应当 422`).toBe(422);
    const body = await jsonOf(refused);
    expect(body.error?.reason).toBe('DOC_CORRECTION_DOC_TYPE_UNSUPPORTED');
    const error = body.error as Row | undefined;
    const localized = error?.localizedMessage as Row | undefined;
    expect(String(localized?.message ?? '').length).toBeGreaterThan(0);
  }
  const rows = await connection.query.selectFrom('document_corrections')
    .select('id')
    .where('doc_type', 'in', ['quotations', 'inspectionOrders', 'purchaseRequests'])
    .execute();
  expect(rows).toHaveLength(0);
}, TIMEOUT);

test('字段不在 A 类：orderDate、discountAmount、lines.0.qty 422 DOC_CORRECTION_FIELD_NOT_CORRECTABLE', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    remark: '旧备注',
    lines: [{ itemId: item, qty: 2, price: 3 }],
  });
  const orderId = String(order.id);
  expect((await admin.fetch(`/sales-orders/${orderId}/submit`, write())).status).toBe(200);
  for (const [field, before, after] of [
    ['orderDate', '2026-11-27', '2026-12-31'],
    ['discountAmount', 0, 12.5],
    ['lines.0.qty', 2, 3],
  ] as const) {
    const refused = await requestCorrectionApply(admin, 'salesOrders', orderId, [
      { field, before, after },
    ]);
    expect(refused.status, `${field} 应当 422`).toBe(422);
    expect((await jsonOf(refused)).error?.reason).toBe('DOC_CORRECTION_FIELD_NOT_CORRECTABLE');
  }
  const rows = await connection.query.selectFrom('document_corrections')
    .select('id').where('doc_id', '=', orderId).execute();
  expect(rows).toHaveLength(0);
}, TIMEOUT);

test('状态不在白名单：已取消的订单、已作废的库存单据 422 DOC_CORRECTION_STATUS_NOT_ALLOWED', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    remark: '待取消', lines: [{ itemId: item, qty: 1 }],
  });
  const orderId = String(order.id);
  expect((await admin.fetch(`/sales-orders/${orderId}/submit`, write())).status).toBe(200);
  const cancelled = await admin.fetch(
    `/sales-orders/${orderId}/cancel`, write({ reason: '取消测试' }),
  );
  expect(cancelled.status, `取消失败：${await cancelled.clone().text()}`).toBe(200);
  const refusedOrder = await requestCorrectionApply(admin, 'salesOrders', orderId, [
    { field: 'remark', before: '待取消', after: '新备注' },
  ]);
  expect(refusedOrder.status).toBe(422);
  expect((await jsonOf(refusedOrder)).error?.reason).toBe('DOC_CORRECTION_STATUS_NOT_ALLOWED');

  const warehouseId = String((await createWarehouse(admin)).id);
  const stock = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt', remark: '待作废',
    lines: [{ itemId: item, warehouseId, qty: 1 }],
  }));
  expect(stock.status).toBe(201);
  const stockId = String(((await jsonOf(stock)).id));
  expect((await admin.fetch(`/stock-docs/${stockId}/void`, write({ reason: '作废测试' }))).status).toBe(200);
  const refusedStock = await requestCorrectionApply(admin, 'stockDocs', stockId, [
    { field: 'remark', before: '待作废', after: '新备注' },
  ]);
  expect(refusedStock.status).toBe(422);
  expect((await jsonOf(refusedStock)).error?.reason).toBe('DOC_CORRECTION_STATUS_NOT_ALLOWED');
}, TIMEOUT);

async function orderForDecision(
  admin: TestSession, connection: Conn, remark: string,
): Promise<string> {
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    remark, lines: [{ itemId: item, qty: 1 }],
  });
  const orderId = String(order.id);
  expect((await admin.fetch(`/sales-orders/${orderId}/submit`, write())).status).toBe(200);
  return orderId;
}

test('驳回与退回：原单一个字段都不变、没有 correct、appliedAt 为空', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const rejectOrder = await orderForDecision(admin, connection, '驳回订单旧备注');
  const rejectReq = await createdOf(await requestCorrectionApply(admin, 'salesOrders', rejectOrder, [
    { field: 'remark', before: '驳回订单旧备注', after: '不该写回' },
  ]));
  const rejectTask = await taskRow(connection, String(rejectReq.approvalId), String(admin.user.id));
  expect((await admin.fetch(
    `/approvals/tasks/${String(rejectTask.id)}/reject`, write({ comment: '不同意' }),
  )).status).toBe(200);
  expect((await jsonOf(await admin.fetch(`/sales-orders/${rejectOrder}`, get()))).remark)
    .toBe('驳回订单旧备注');
  expect((await correctionRow(connection, String(rejectReq.id))).appliedAt).toBeNull();
  expect(await correctLogs(connection, rejectOrder)).toHaveLength(0);

  const returnOrder = await orderForDecision(admin, connection, '退回订单旧备注');
  const returnReq = await createdOf(await requestCorrectionApply(admin, 'salesOrders', returnOrder, [
    { field: 'remark', before: '退回订单旧备注', after: '不该写回' },
  ]));
  const returnTask = await taskRow(connection, String(returnReq.approvalId), String(admin.user.id));
  expect((await admin.fetch(
    `/approvals/tasks/${String(returnTask.id)}/return`, write({ comment: '退回修改' }),
  )).status).toBe(200);
  expect((await jsonOf(await admin.fetch(`/sales-orders/${returnOrder}`, get()))).remark)
    .toBe('退回订单旧备注');
  expect((await correctionRow(connection, String(returnReq.id))).appliedAt).toBeNull();
  expect(await correctLogs(connection, returnOrder)).toHaveLength(0);
}, TIMEOUT);

test('改前值对不上：审批通过 409 DOC_CORRECTION_SOURCE_CHANGED，原单与申请都不变', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const orderId = await orderForDecision(admin, connection, '申请时旧备注');
  const request = await createdOf(await requestCorrectionApply(admin, 'salesOrders', orderId, [
    { field: 'remark', before: '申请时旧备注', after: '批准后新备注' },
  ]));
  await connection.query.updateTable('sales_orders').set({ remark: '审批前被别处改过' })
    .where('id', '=', orderId).execute();

  const task = await taskRow(connection, String(request.approvalId), String(admin.user.id));
  const failed = await admin.fetch(
    `/approvals/tasks/${String(task.id)}/approve`, write({ comment: '同意' }),
  );
  expect(failed.status, `应当 409：${await failed.clone().text()}`).toBe(409);
  const body = await jsonOf(failed);
  expect(body.error?.reason).toBe('DOC_CORRECTION_SOURCE_CHANGED');

  const orderAfter = await jsonOf(await admin.fetch(`/sales-orders/${orderId}`, get()));
  expect(orderAfter.remark).toBe('审批前被别处改过');
  const correctionAfter = await correctionRow(connection, String(request.id));
  expect(correctionAfter.status).toBe('requested');
  expect(correctionAfter.appliedAt).toBeNull();
  expect(await correctLogs(connection, orderId)).toHaveLength(0);
  const approval = await connection.query.selectFrom('approvals')
    .select('status').where('id', '=', String(request.approvalId)).executeTakeFirstOrThrow();
  expect(String(approval.status)).not.toBe('approved');
  const taskAfter = await taskRow(connection, String(request.approvalId), String(admin.user.id));
  expect(String(taskAfter.status)).not.toBe('approved');
}, TIMEOUT);

test('迁移前已批准的旧记录：appliedAt 为空，原单不动', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    remark: '旧记录原单备注', lines: [{ itemId: item, qty: 1 }],
  });
  const orderId = String(order.id);
  expect((await admin.fetch(`/sales-orders/${orderId}/submit`, write())).status).toBe(200);
  const requestId = `legacy-${randomUUID()}`;
  await connection.query.insertInto('document_corrections').values({
    id: requestId,
    doc_type: 'salesOrders',
    doc_id: orderId,
    doc_no: String(order.orderNo ?? ''),
    reason: '迁移前的已批准更正',
    details: JSON.stringify({ changed: [{ field: 'remark', changed: true }] }),
    status: 'approved',
    approval_id: null,
    requested_by_user_id: String(admin.user.id),
    request_id: `req-${randomUUID()}`,
    created_at: new Date(Date.now() - 86_400_000),
    decided_at: new Date(Date.now() - 86_400_000),
    applied_at: null,
  }).execute();

  const detail = (await jsonOf(await admin.fetch(`${PATH}/${requestId}`, get()))).data as Row;
  expect(detail.status).toBe('approved');
  expect(detail.appliedAt).toBeNull();
  expect((await jsonOf(await admin.fetch(`/sales-orders/${orderId}`, get()))).remark)
    .toBe('旧记录原单备注');
}, TIMEOUT);
