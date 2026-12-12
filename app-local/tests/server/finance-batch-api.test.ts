// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import {
  EXPENSE_TYPE_SEED,
  persistExpenseTypes,
} from '../../database/main/seeds/202612010060_seed_expense_types.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry,
  createEmployee,
  createOrder,
  get,
  jsonOf,
  makeRoleUser,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * RS-FIN 复刻补齐批次的服务端行为：支出类型种子、请款明细合计、入库追踪表、支出绑销售订单。
 * 只读真 Postgres，测试数据一律编造；不碰开发库，不打印凭据。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

async function financeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  connection: Parameters<typeof createEmployee>[0],
): Promise<TestSession> {
  const { session, id } = await makeRoleUser(admin, testApp, 'finbatch', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [
      { action: 'view' }, { action: 'create' }, { action: 'update' }, { action: 'confirm' },
    ] },
    { resource: { type: 'composite', id: 'financeRequests' }, actions: [
      { action: 'view' }, { action: 'create' }, { action: 'update' },
    ] },
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'financeView' }] },
    { resource: { type: 'page', id: 'deliveryTracking' }, actions: [{ action: 'access' }] },
  ]);
  await createEmployee(connection, id);
  return session;
}

test('RS-FIN-006：支出类型种子录 11 个固定名，重跑不写、不改已有名', async ({ connection }) => {
  await connection.query.deleteFrom('bizDictEntries')
    .where('dictType', '=', 'expense_type').execute();
  const first = await persistExpenseTypes(connection.query);
  expect(first.inserted).toEqual(EXPENSE_TYPE_SEED.map((entry) => entry.code));
  expect(first.skipped).toEqual([]);

  // 用户改过的名字不能被覆盖；已停用的项不能被补回 active。
  await connection.query.updateTable('bizDictEntries')
    .set({ name: '用户自己改的名字', status: 'inactive' })
    .where('dictType', '=', 'expense_type')
    .where('code', '=', EXPENSE_TYPE_SEED[0]!.code).execute();
  const second = await persistExpenseTypes(connection.query);
  expect(second.inserted).toEqual([]);
  expect(second.skipped).toEqual(EXPENSE_TYPE_SEED.map((entry) => entry.code));
  const kept = await connection.query.selectFrom('bizDictEntries')
    .select(['name', 'status'])
    .where('dictType', '=', 'expense_type')
    .where('code', '=', EXPENSE_TYPE_SEED[0]!.code).executeTakeFirstOrThrow();
  expect(kept).toMatchObject({ name: '用户自己改的名字', status: 'inactive' });
}, TIMEOUT);

test('RS-FIN-017：请款单按明细行合计写回金额，详情回两行', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp, connection);
  await createDictEntry(connection, 'expense_type', 'FINBATCH-TYPE');

  const created = await finance.fetch('/finance-requests', write({
    docType: 'payment_request', requestDate: '2026-11-28',
    amount: 999, expenseTypeCode: 'FINBATCH-TYPE',
    lines: [
      { expenseTypeCode: 'FINBATCH-TYPE', amount: 40, note: 'first' },
      { expenseTypeCode: 'FINBATCH-TYPE', amount: 60, note: 'second' },
    ],
  }));
  expect(created.status).toBe(201);
  const body = await jsonOf(created) as Row;
  expect(body.amount).toBe(100);
  expect(body.lines).toHaveLength(2);
  expect(body.lines).toMatchObject([
    { lineNo: 1, amount: 40, note: 'first' },
    { lineNo: 2, amount: 60, note: 'second' },
  ]);
}, TIMEOUT);

test('RS-FIN-019：财务侧入库追踪表按订单行给出数量与超期，别的角色 403', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp, connection);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'purchase', {
    orderDate: '2026-10-01',
    lines: [{ itemId: item, qty: 100, price: 10, taxRate: 13, deliveryDate: '2026-10-10' }],
  });
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  await connection.query.updateTable('purchaseOrderLines')
    .set({ receivedQty: 30 }).where('orderId', '=', String(order.id)).execute();

  const response = await finance.fetch('/finance/delivery-tracking', get());
  expect(response.status).toBe(200);
  const rows = await jsonOf(response) as Row[];
  const row = rows.find((one) => String(one.order?.no ?? '').includes(String(order.orderNo ?? '')))
    ?? rows.find((one) => one.order?.id === String(order.id));
  expect(row).toBeDefined();
  expect(row).toMatchObject({
    qty: 100, doneQty: 30, returnQty: 0, actualQty: 30, pendingQty: 70,
    deliveryStatus: 'partial', overdue: true,
  });
  expect(row?.overdueDays).toBeGreaterThan(0);

  const outsider = await makeRoleUser(admin, testApp, 'finbatchout', [
    { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'view' }] },
  ]);
  expect((await outsider.session.fetch('/finance/delivery-tracking', get())).status).toBe(403);
}, TIMEOUT);

test('RS-FIN-004：支出可绑销售订单，明细回读销售订单号且不回写金额', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp, connection);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    orderDate: '2026-11-28', lines: [{ itemId: item, qty: 5, price: 100, taxRate: 13 }],
  });
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  await createDictEntry(connection, 'expense_type', 'FINBATCH-SALE');
  const before = await jsonOf(await admin.fetch(`/sales-orders/${String(order.id)}`, get())) as Row;

  const created = await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'sale_order',
    expenseTypeCode: 'FINBATCH-SALE',
    lines: [{ salesOrderId: String(order.id), amount: 25 }],
  }));
  expect(created.status).toBe(201);
  const body = await jsonOf(created) as Row;
  expect(body.bindMode).toBe('sale_order');
  expect(body.lines).toMatchObject([{ salesOrderId: String(order.id), amount: 25 }]);
  expect(String(body.lines[0].orderNo)).toContain(String(order.orderNo ?? ''));

  // 没有回写口径：销售订单上的金额列不因这张支出而改变。
  const after = await jsonOf(await admin.fetch(`/sales-orders/${String(order.id)}`, get())) as Row;
  expect(after.receivedAmount).toBe(before.receivedAmount);
  expect(after.invoicedAmount).toBe(before.invoicedAmount);
}, TIMEOUT);
