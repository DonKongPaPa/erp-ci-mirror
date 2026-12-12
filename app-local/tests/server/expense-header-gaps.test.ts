// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry,
  createEmployee,
  createOrder,
  createPartner,
  get,
  jsonOf,
  makeRoleUser,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * RS-FIN-003③ / RS-FIN-005③：请款单带出信息与支出登记回写上游已支出。
 * 真 Postgres，测试数据一律编造；不连开发库，不碰 hs-erp-pg。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const PASSWORD = 'expense-gaps-test-123!';
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);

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
  testApp: Parameters<typeof signIn>[0],
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `gaps${marker()}`;
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  const id = String((created.data as Row | undefined)?.id ?? created.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(testApp, { username, password: PASSWORD }) };
}

async function isolateFinance(testApp: Parameters<typeof signIn>[0], keeperId: string): Promise<void> {
  const app = (testApp as unknown as { application: Application }).application;
  const sets = app.container.resolve(authorizationToken).permissionSets;
  for (const assignment of await sets.listAssignments('finance')) {
    if (assignment.subject.type === 'user' && assignment.subject.id !== keeperId) {
      await sets.revoke(`user:${assignment.subject.id}:finance`);
    }
  }
}

async function approveAll(
  approver: { readonly id: string; readonly session: TestSession },
  testApp: Parameters<typeof signIn>[0],
  approvalId: string,
  connection: Parameters<typeof createDictEntry>[0],
): Promise<void> {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const rootRow = await connection.query
    .selectFrom('user').select('id').where('username', '=', 'nocobase').executeTakeFirst();
  const rootId = String(rootRow?.id ?? '');
  expect(rootId, '默认管理员账号应存在').not.toBe('');
  for (;;) {
    const rows = await connection.query
      .selectFrom('approvalRecords')
      .innerJoin('approvalRounds', 'approvalRecords.roundId', 'approvalRounds.id')
      .select(['approvalRecords.id as id', 'approvalRecords.assigneeId as assigneeId'])
      .where('approvalRounds.approvalId', '=', approvalId)
      .where('approvalRecords.status', '=', 'pending')
      .execute();
    if (rows.length === 0) break;
    const task = rows[0]!;
    const isRoot = String(task.assigneeId) === rootId;
    expect(isRoot || String(task.assigneeId) === approver.id, `意外的审批人 ${String(task.assigneeId)}`).toBe(true);
    await expectStatus(
      await (isRoot ? root : approver.session)
        .fetch(`/approvals/tasks/${String(task.id)}/approve`, write({ comment: '同意' })),
      200,
    );
  }
}

test('RS-FIN-003③：请款单转支出后，金额 / 支出类型 / 事由与请款单一致', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeUser(admin, testApp, ['staff']);
  const approver = await makeUser(admin, testApp, ['finance']);
  await isolateFinance(testApp, approver.id);
  await createEmployee(connection, staff.id);

  // 三个值互不相同，逐个核对；只填金额的实现会在这三条断言上红。
  const amount = 176.25;
  const expenseType = `ET-GAP-${marker()}`;
  const reason = `事由-${marker()}`;
  const project = `PJ-GAP-${marker()}`;
  await createDictEntry(connection, 'expense_type', expenseType);
  await createDictEntry(connection, 'project', project);

  const draft = await expectStatus(
    await staff.session.fetch('/finance-requests', write({
      docType: 'payment_request', amount, reason, expenseTypeCode: expenseType, projectCode: project,
    })),
    201,
  );
  const submitted = await expectStatus(
    await staff.session.fetch(`/finance-requests/${String(draft.id)}/submit`, write()), 200,
  );
  await approveAll(approver, testApp, String(submitted.approvalId ?? ''), connection);
  const after = await expectStatus(
    await staff.session.fetch(`/finance-requests/${String(draft.id)}`, get()), 200,
  );
  const expenseId = String(after.expenseRecordId ?? '');
  expect(expenseId, '批准后应已转出支出草稿').not.toBe('');

  const expense = await expectStatus(await admin.fetch(`/expenses/${expenseId}`, get()), 200);
  expect(expense.totalAmount).toBe(amount);
  expect(expense.expenseTypeCode).toBe(expenseType);
  expect(expense.remark).toBe(reason);
  expect(expense.status).toBe('draft');
}, TIMEOUT);

test('RS-FIN-005③：登记支出后上游采购订单的已支出金额变了，作废后回退', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r005writeback', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [
      { action: 'view' }, { action: 'create' }, { action: 'confirm' }, { action: 'void' },
    ] },
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'financeView' }] },
  ]);
  const supplier = await createPartner(admin, { isSupplier: true });
  const item = await createItem(connection);
  const order = await createOrder(admin, 'purchase', {
    supplierId: supplier.id,
    lines: [{ itemId: item, qty: 100, price: 100, taxRate: 13 }],
  });
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);

  const before = await jsonOf(await admin.fetch(`/purchase-orders/${String(order.id)}`, get()));
  expect(before.paidAmount).toBe(0);

  const created = await finance.fetch('/expenses', write({
    expenseDate: '2026-12-04', bindMode: 'purchase_order',
    lines: [{ purchaseOrderId: order.id, amount: 63.75 }],
  }));
  expect(created.status, `建支出失败：${await created.clone().text()}`).toBe(201);
  const record = await jsonOf(created);

  const confirmed = await finance.fetch(`/expenses/${String(record.id)}/confirm`, write());
  expect(confirmed.status, `登记失败：${await confirmed.clone().text()}`).toBe(200);
  const after = await jsonOf(await admin.fetch(`/purchase-orders/${String(order.id)}`, get()));
  // 回写去掉时这里仍是 0，测试必须红。
  expect(after.paidAmount).toBe(63.75);
  expect(after.paidAmount).not.toBe(before.paidAmount);

  const voided = await finance.fetch(`/expenses/${String(record.id)}/void`, write({ reason: 'R080 测试作废原因' }));
  expect(voided.status).toBe(200);
  const reverted = await jsonOf(await admin.fetch(`/purchase-orders/${String(order.id)}`, get()));
  expect(reverted.paidAmount).toBe(0);
}, TIMEOUT);
