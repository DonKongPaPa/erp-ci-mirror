// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  createPartner,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-064 收款段接 R-065 波 2 回写到销售订单的已收金额（receivedAmount）：真 Postgres。
 * 对照三条口径：数字逐项对齐、无数据的段回 null、没有 viewPrice 的会话看不到金额。
 * 测试数据一律编造；客户信息只做诱饵，不进仓库。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

const FINANCE_GRANTS = [
  ...['incomeRecords', 'receivableRecons'].map((id) => ({
    resource: { type: 'composite', id },
    actions: ['view', 'create', 'confirm', 'void'].map((action) => ({ action })),
  })),
  { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'financeView' }] },
];
const LEDGER_ONLY_GRANTS = [
  { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'ledgerView' }] },
];

type TestApp = Parameters<typeof signIn>[0];

async function financeUser(admin: TestSession, app: TestApp): Promise<TestSession> {
  const { session } = await makeRoleUser(admin, app, 'r064payfin', FINANCE_GRANTS);
  return session;
}

async function ledgerOnlyUser(admin: TestSession, app: TestApp): Promise<TestSession> {
  const { session } = await makeRoleUser(admin, app, 'r064payviewer', LEDGER_ONLY_GRANTS);
  return session;
}

async function expectStatus(response: Response, status: number): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

async function saleOrder(
  admin: TestSession,
  connection: DatabaseConnection,
  customerId?: string,
): Promise<Row> {
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    ...(customerId === undefined ? {} : { customerId }),
    orderDate: '2026-11-01',
    lines: [{ itemId, qty: 10, price: 100, taxRate: 13 }],
  });
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  return order;
}

async function income(
  finance: TestSession,
  orderId: string,
  amount: number,
  confirmRecord: boolean,
): Promise<void> {
  const created = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28',
    bindMode: 'sales_order',
    lines: [{ salesOrderId: orderId, amount }],
  })), 201);
  if (confirmRecord) {
    await expectStatus(
      await finance.fetch(`/income-records/${String(created.id)}/confirm`, write()), 200,
    );
  }
}

async function ledgerRow(session: TestSession, orderNo: string): Promise<Row> {
  const body = await jsonOf(await session.fetch(
    `/sales-orders/ledger?q=${encodeURIComponent(orderNo)}`, get(),
  ));
  expect(body.total).toBe(1);
  return body.items![0] as Row;
}

test('收款段逐项对齐 R-065 回写列：两笔已收相加，草稿与作废不算', async ({
  testApp, connection,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(root, testApp);
  const paid = await saleOrder(root, connection);
  const unpaid = await saleOrder(root, connection);

  await income(finance, String(paid.id), 60, true);
  await income(finance, String(paid.id), 40, true);
  await income(finance, String(paid.id), 999, false); // 草稿：不该算钱
  const voided = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28',
    bindMode: 'sales_order',
    lines: [{ salesOrderId: String(paid.id), amount: 888 }],
    confirm: true,
  })), 201);
  // R-080：作废是终态动作，不带原因回 400 —— 这条用例验的是收款段，照契约带上原因。
  await expectStatus(
    await finance.fetch(`/income-records/${String(voided.id)}/void`, write({ reason: '对账前作废重复登记的收入' })), 200,
  );

  const detail = await jsonOf(await root.fetch(`/sales-orders/${String(paid.id)}`, get()));
  expect(detail.receivedAmount).toBe(100);

  const row = await ledgerRow(root, String(paid.orderNo));
  expect(row.payment.status).toBeNull();
  expect(row.payment.qty).toBeNull();
  expect(row.payment.total).toBe(100);

  const emptyRow = await ledgerRow(root, String(unpaid.orderNo));
  expect(emptyRow.payment).toEqual({ status: null, qty: null, total: null });
}, TIMEOUT);

test('保守口径：不归到订单上的收入（含对账单核销）不抬高收款段', async ({
  testApp, connection,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(root, testApp);
  const customer = await createPartner(root, { isCustomer: true });
  const order = await saleOrder(root, connection, String(customer.id));
  await income(finance, String(order.id), 60, true);

  // 不绑定任何销售订单的收入：确认了也不属于这张订单。
  await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'none', amount: 200, confirm: true,
  })), 201);

  // 经应收对账单核销的收入：只回写对账单，不回写订单；台账只读订单回写列。
  const knex = await connection.client<Knex>();
  const now = new Date();
  const reconId = `r064-recon-${randomUUID()}`;
  await knex('receivable_recons').insert({
    id: reconId,
    doc_no: `YS-${unique('R064')}`.slice(0, 32),
    recon_date: '2026-11-28',
    customer_id: String(customer.id),
    period_amount: 500,
    status: 'confirmed',
    recon_status: 'partial',
    reconciled_income_amount: 200,
    reconciled_invoice_amount: 0,
    remark: '',
    created_by_id: 'r064-test',
    confirmed_at: now,
    created_at: now,
    updated_at: now,
  });
  const reconIncomeId = `r064-recon-income-${randomUUID()}`;
  await knex('income_records').insert({
    id: reconIncomeId,
    doc_no: `INCM-${unique('R064')}`.slice(0, 32),
    income_date: '2026-11-28',
    status: 'confirmed',
    bind_mode: 'receivable_recon',
    total_amount: 200,
    remark: '',
    created_by_id: 'r064-test',
    confirmed_at: now,
    created_at: now,
    updated_at: now,
  });
  await knex('income_record_lines').insert({
    id: `r064-recon-line-${randomUUID()}`,
    record_id: reconIncomeId,
    receivable_recon_id: reconId,
    order_payable_amount: 500,
    received_before: 0,
    amount: 200,
    note: null,
  });

  const detail = await jsonOf(await root.fetch(`/sales-orders/${String(order.id)}`, get()));
  expect(detail.receivedAmount).toBe(60);
  const row = await ledgerRow(root, String(order.orderNo));
  expect(row.payment.total).toBe(60);
}, TIMEOUT);

test('没有 viewPrice 的会话看不到收款金额，别的段照常', async ({
  testApp, connection,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(root, testApp);
  const viewer = await ledgerOnlyUser(root, testApp);
  const order = await saleOrder(root, connection);
  await income(finance, String(order.id), 75, true);

  const withPrice = await ledgerRow(root, String(order.orderNo));
  expect(withPrice.payment.total).toBe(75);

  const withoutPrice = await ledgerRow(viewer, String(order.orderNo));
  expect(withoutPrice.payment.status).toBeNull();
  expect(withoutPrice.payment.qty).toBeNull();
  expect(withoutPrice.payment.total).toBeNull();
  expect(withoutPrice.shipping.qty).toBe(0);
  expect(withoutPrice.shipping.total).toBe(10);
}, TIMEOUT);
