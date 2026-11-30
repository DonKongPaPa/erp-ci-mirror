// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { DatabaseConnection } from '@nocobase/db';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createPartner,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * SIMU-F07：界面模拟发现「请购单转采购订单」生成的新订单详情里没有操作记录。
 * 这里把「由 A 生成 B」的两条转单路径钉死：A 的 convert 行与 B 的 create 行
 * 同事务、同操作人、同 requestId，双方 reason 互指对方业务单号；校验不过时
 * 两边都不留行。真 Postgres 上跑，测试数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 45_000;
type App = Parameters<typeof signIn>[0];
type Connection = DatabaseConnection;

interface LogRow {
  id: string;
  docType: string;
  docId: string | null;
  docNo: string | null;
  action: string;
  changeSummary: string | null;
  actorId: string;
  actorName: string;
  requestId: string;
  reason: string | null;
}

function marker(): string {
  return randomUUID().replaceAll('-', '').slice(0, 10);
}

async function logRows(connection: Connection): Promise<LogRow[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as LogRow[];
}

function addedRows(before: LogRow[], after: LogRow[]): LogRow[] {
  const seen = new Set(before.map((row) => String(row.id)));
  return after.filter((row) => !seen.has(String(row.id)));
}

async function bodyOf(response: Response): Promise<Row & { _text: string }> {
  const text = await response.text();
  let parsed: Row;
  try {
    parsed = JSON.parse(text) as Row;
  } catch {
    parsed = { raw: text };
  }
  return { ...parsed, _text: text };
}

async function expectStatus(response: Response, status: number): Promise<Row & { _text: string }> {
  const body = await bodyOf(response);
  expect(response.status, `期望 ${status}，实际 ${response.status}：${body._text}`).toBe(status);
  return body;
}

async function makeUser(
  admin: TestSession,
  app: App,
  prefix: string,
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `f07${prefix.replaceAll('-', '')}${marker()}`;
  const password = 'F07-convert-test-123!';
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password,
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  const data = (created.data ?? {}) as Row;
  const id = String(data.id ?? created.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(app, { username, password }) };
}

async function makeDepartment(
  admin: TestSession,
  connection: Connection,
  managerId: string,
): Promise<string> {
  const code = unique('F07D');
  const created = await expectStatus(
    await admin.fetch('/departments', write({ title: `请购部${code}`, code, kind: 'department' })),
    201,
  );
  const data = (created.data ?? {}) as Row;
  const id = String(data.id ?? created.id ?? '');
  expect(id).not.toBe('');
  await connection.query.updateTable('departments')
    .set({ managerId, active: true }).where('id', '=', id).execute();
  return id;
}

/** 把审批单上所有 pending 的审批记录批完，让请购单进入 approved。 */
async function approveAll(
  approvalId: string,
  admin: TestSession,
  approver: TestSession,
  approverId: string,
  connection: Connection,
): Promise<void> {
  for (;;) {
    const rows = await connection.query
      .selectFrom('approvalRecords')
      .innerJoin('approvalRounds', 'approvalRecords.roundId', 'approvalRounds.id')
      .select(['approvalRecords.id as id', 'approvalRecords.assigneeId as assigneeId'])
      .where('approvalRounds.approvalId', '=', approvalId)
      .where('approvalRecords.status', '=', 'pending')
      .execute();
    if (rows.length === 0) return;
    const row = rows[0]!;
    const session = String(row.assigneeId) === approverId ? approver : admin;
    await expectStatus(
      await session.fetch(`/approvals/tasks/${String(row.id)}/approve`, write({ comment: '同意' })),
      200,
    );
  }
}

async function seedEmployee(connection: Connection, userId: string): Promise<void> {
  const existing = await connection.query.selectFrom('employees')
    .select('id').where('userId', '=', userId).execute();
  if (existing.length > 0) return;
  await createEmployee(connection, userId);
}

async function createQuotation(
  admin: TestSession,
  body: Row = {},
): Promise<Row> {
  const response = await admin.fetch('/quotations', write({
    quoteDate: '2026-11-20',
    lines: [],
    ...body,
  }));
  expect(response.status, `建报价单失败：${await response.clone().text()}`).toBe(201);
  return await bodyOf(response);
}

async function docNoOf(connection: Connection, table: string, id: string): Promise<string> {
  const knex = await connection.client<Knex>();
  const column = table === 'purchase_orders' || table === 'sales_orders' ? 'order_no' : 'doc_no';
  const row = await knex(table).select(`${column} as docNo`).where({ id }).first<{ docNo: string }>();
  expect(row?.docNo, `${table} ${id} 应有业务单号`).toBeTruthy();
  return String(row!.docNo);
}

function expectDual(rows: LogRow[], aDocType: string, bDocType: string): { a: LogRow; b: LogRow } {
  expect(rows, '转单应恰好多两行操作记录').toHaveLength(2);
  const a = rows.find((row) => row.docType === aDocType && row.action === 'convert');
  const b = rows.find((row) => row.docType === bDocType && row.action === 'create');
  expect(a, `应有 ${aDocType}/convert 一行`).toBeDefined();
  expect(b, `应有 ${bDocType}/create 一行`).toBeDefined();
  expect(a!.requestId, '两行共用一个 requestId').toBe(b!.requestId);
  expect(a!.actorId, '两行是同一个操作人').toBe(b!.actorId);
  expect(a!.actorName, '两行姓名快照相同').toBe(b!.actorName);
  return { a: a!, b: b! };
}

test('请购单转采购订单：源单 convert 行与新订单 create 行互指对方业务单号，同人同 requestId', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'pr-planner', ['planning']);
  const approver = await makeUser(admin, testApp, 'pr-approver', ['staff']);
  const buyer = await makeUser(admin, testApp, 'pr-buyer', ['purchase']);
  await seedEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await createItem(connection);

  const created = await expectStatus(
    await planner.session.fetch('/purchase-requests', write({
      departmentId: department, description: '旺季备货',
    })),
    201,
  );
  const requestId = String(created.id ?? '');
  expect(requestId).not.toBe('');
  await expectStatus(
    await planner.session.fetch(`/purchase-requests/${requestId}/lines`, write({
      lines: [{ itemId: item, qty: 6 }],
    })),
    200,
  );
  const submitted = await expectStatus(
    await planner.session.fetch(`/purchase-requests/${requestId}/submit`, write()),
    200,
  );
  await approveAll(String(submitted.approvalId ?? ''), admin, approver.session, approver.id, connection);

  const before = await logRows(connection);
  const converted = await expectStatus(
    await buyer.session.fetch(`/purchase-requests/${requestId}/create-order`, write()),
    200,
  );
  const added = addedRows(before, await logRows(connection));
  const orderId = String(converted.purchaseOrderId ?? '');
  expect(orderId).not.toBe('');
  const { a, b } = expectDual(added, 'purchaseRequests', 'purchaseOrders');
  const requestNo = await docNoOf(connection, 'purchase_requests', requestId);
  const orderNo = await docNoOf(connection, 'purchase_orders', orderId);
  expect(String(a.docId)).toBe(requestId);
  expect(String(a.docNo)).toBe(requestNo);
  expect(String(b.docId)).toBe(orderId);
  expect(String(b.docNo), '新订单行带业务单号').toBe(orderNo);
  expect(String(a.reason ?? ''), '源单原因写明转成哪张单').toContain(orderNo);
  expect(String(b.reason ?? ''), '新订单原因写明由哪张单转来').toContain(requestNo);
  expect(a.actorId, '操作人是点转单的人').toBe(buyer.id);
}, TIMEOUT);

test('报价转销售订单：源单 convert 行与新订单 create 行互指对方业务单号，敏感字段只记改过', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await seedEmployee(connection, admin.user.id);
  const item = await createItem(connection);
  const customer = await createPartner(admin, { isCustomer: true });
  const phone = `139${marker()}8888`;
  const created = await createQuotation(admin, {
    customerId: customer.id,
    contactPhone: phone,
    lines: [{ itemId: item, qty: 3 }],
  });
  const quoteId = String(created.id ?? '');
  expect(quoteId).not.toBe('');
  expect((await admin.fetch(`/quotations/${quoteId}/confirm`, write())).status).toBe(200);

  const before = await logRows(connection);
  const response = await admin.fetch(`/quotations/${quoteId}/create-sales-order`, write());
  expect(response.status, `转销售订单失败：${await response.clone().text()}`).toBe(200);
  const converted = await bodyOf(response);
  const added = addedRows(before, await logRows(connection));
  const orderId = String(converted.salesOrderId ?? '');
  const { a, b } = expectDual(added, 'quotations', 'salesOrders');
  const quoteNo = await docNoOf(connection, 'quotations', quoteId);
  const orderNo = await docNoOf(connection, 'sales_orders', orderId);
  expect(String(a.docId)).toBe(quoteId);
  expect(String(a.docNo)).toBe(quoteNo);
  expect(String(b.docId)).toBe(orderId);
  expect(String(b.docNo), '新订单行带业务单号').toBe(orderNo);
  expect(String(a.reason ?? ''), '源单原因写明转成哪张单').toContain(orderNo);
  expect(String(b.reason ?? ''), '新订单原因写明由哪张单转来').toContain(quoteNo);
  expect(JSON.stringify(added), '联系方式的值不落库').not.toContain(phone);
  const summary = JSON.parse(String(b.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
  };
  expect(summary.changed.find((entry) => entry.field === 'contactPhone')).toEqual({
    field: 'contactPhone', changed: true,
  });
}, TIMEOUT);

test('校验不过：草稿请购单与未确认报价单转单失败，两边都不留行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'pr-draft', ['planning']);
  const approver = await makeUser(admin, testApp, 'pr-appr', ['staff']);
  const buyer = await makeUser(admin, testApp, 'pr-buyer2', ['purchase']);
  await seedEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await createItem(connection);
  const created = await expectStatus(
    await planner.session.fetch('/purchase-requests', write({ departmentId: department })),
    201,
  );
  const requestId = String(created.id ?? '');
  await expectStatus(
    await planner.session.fetch(`/purchase-requests/${requestId}/lines`, write({
      lines: [{ itemId: item, qty: 1 }],
    })),
    200,
  );

  await seedEmployee(connection, admin.user.id);
  const customer = await createPartner(admin, { isCustomer: true });
  const quotation = await createQuotation(admin, {
    customerId: customer.id, lines: [{ itemId: item, qty: 1 }],
  });
  const quoteId = String(quotation.id ?? '');

  const before = await logRows(connection);
  const badRequest = await buyer.session.fetch(`/purchase-requests/${requestId}/create-order`, write());
  expect(badRequest.status, '未审批的请购单不可转').toBe(422);
  const badQuote = await admin.fetch(`/quotations/${quoteId}/create-sales-order`, write());
  expect(badQuote.status, '未确认的报价单不可转').toBe(422);
  expect(addedRows(before, await logRows(connection)), '失败不留下任何一行').toHaveLength(0);
}, TIMEOUT);
