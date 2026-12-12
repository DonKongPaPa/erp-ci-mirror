// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  createPartner,
  createWarehouse,
  get,
  jsonOf,
  makeRoleUser,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-SAL-017 的服务端契约：不用新端点——现有的开票/收款建单端点本来就收多行，
 * 一次请求把两张订单作为同一张单据的两行。真 Postgres，数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const ACTIONS = ['view', 'create', 'update', 'confirm', 'void'];
const FINANCE_GRANTS = [
  ...['saleInvoiceRecords', 'incomeRecords']
    .map((id) => ({
      resource: { type: 'composite' as const, id },
      actions: ACTIONS.map((action) => ({ action })),
    })),
  { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'financeView' }] },
];

async function expectStatus(response: Response, status: number): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

test('一张开票记录带两张销售订单行：只建一张单据，确认后两单各自回写', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(
    admin, testApp, 'rsal017finance', FINANCE_GRANTS,
  );
  await createWarehouse(admin);
  const customer = await createPartner(admin, { isCustomer: true });
  const item = await createItem(connection);
  const orders: Row[] = [];
  for (const amount of [60, 40]) {
    const row = await createOrder(admin, 'sales', {
      customerId: String(customer.id),
      lines: [{ itemId: item, qty: 10, price: amount, taxRate: 13 }],
    });
    expect((await admin.fetch(
      `/sales-orders/${String(row.id)}/submit`, write(),
    )).status).toBe(200);
    orders.push(row);
  }

  const created = await expectStatus(await finance.fetch('/sale-invoice-records', write({
    invoiceDate: '2026-12-02',
    bindMode: 'sales_order',
    invoiceNo: `FP-${randomUUID()}`,
    lines: orders.map((order) => ({ salesOrderId: order.id, amount: 25 })),
  })), 201);
  expect(String(created.docNo)).toMatch(/^SI-\d{8}-\d{4,}$/u);
  expect(created.lines).toHaveLength(2);
  expect(created.totalAmount).toBe(50);
  expect(new Set((created.lines as readonly Row[]).map((line) => line.salesOrderId)).size).toBe(2);

  // 只有一张单据：列表里这张单号只回一条。
  const list = await expectStatus(await finance.fetch(
    `/sale-invoice-records?q=${encodeURIComponent(String(created.docNo))}`, get(),
  ), 200);
  expect(list.items).toHaveLength(1);

  await expectStatus(await finance.fetch(
    `/sale-invoice-records/${String(created.id)}/confirm`, write(),
  ), 200);
  for (const order of orders) {
    const detail = await jsonOf(await admin.fetch(
      `/sales-orders/${String(order.id)}`, get(),
    ));
    expect(detail.invoicedAmount).toBe(25);
  }
}, TIMEOUT);
