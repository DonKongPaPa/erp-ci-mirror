// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createEmployee, createOrder, get, jsonOf, unique, write, type Row } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { REVIEW_FACTORS, type Factor } from '../../server/providers/order-reviews.js';

/**
 * RS-PUR-023 真 Postgres 服务端口径：上游销售订单与打印状态写入并回读；
 * order-reviews 收 kind=purchase，按采购单据查询，不借销售评审。数据一律编造。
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
const fiveFactors = () => REVIEW_FACTORS.map((factor: Factor) => ({
  factor, conclusion: `编造结论-${factor}`,
}));

test('上游销售订单与打印状态落库，详情与表行都回读得到', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const lines = [{ itemId: item, qty: 2 }];
  const purchase = await createOrder(admin, 'purchase', { lines });
  const sales = await createOrder(admin, 'sales', { lines });

  const patched = await admin.fetch(
    `/purchase-orders/${String(purchase.id)}`,
    write({ upstreamSalesOrderId: sales.id }, 'PATCH'),
  );
  expect(patched.status, `绑定失败：${await patched.clone().text()}`).toBe(200);
  const patchedRow = await jsonOf(patched);
  expect(String(patchedRow.upstreamSalesOrderId)).toBe(String(sales.id));
  expect(String(patchedRow.upstreamSalesOrderNo)).toBe(String(sales.orderNo));
  expect(String(patchedRow.printStatus)).toBe('unprinted');

  const printed = await admin.fetch(
    `/purchase-orders/${String(purchase.id)}/mark-printed`, write(),
  );
  expect(printed.status, `设为已打印失败：${await printed.clone().text()}`).toBe(200);
  expect(String((await jsonOf(printed)).printStatus)).toBe('printed');

  const knex = await connection.client<Knex>();
  const stored = await knex('purchase_orders').where({ id: String(purchase.id) }).first();
  expect(String(stored.upstream_sales_order_id)).toBe(String(sales.id));
  expect(stored.print_status).toBe('printed');

  // 重新取详情，状态还在（不是只改了响应）。
  const reread = await admin.fetch(`/purchase-orders/${String(purchase.id)}`, get());
  expect(String((await jsonOf(reread)).printStatus)).toBe('printed');
}, TIMEOUT);

test('order-reviews 接受采购订单：kind=purchase 建单并按采购单据查询', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const purchase = await createOrder(admin, 'purchase', {
    lines: [{ itemId: item, qty: 2 }],
  });
  const username = unique('prv').toLowerCase().replace(/[^a-z0-9]/gu, '');
  const created = await admin.fetch('/users', write({
    name: username, username, email: `${username}@example.test`,
    password: 'PurReview-test-123!', roleScopes: { app: [] },
  }));
  expect(created.status).toBe(201);
  const reviewerId = String(((await jsonOf(created)).data as Row).id);
  await createEmployee(connection as never, reviewerId);

  const posted = await admin.fetch('/order-reviews', write({
    kind: 'purchase',
    salesOrderId: String(purchase.id),
    reviewerUserId: reviewerId,
    lines: fiveFactors(),
  }));
  expect(posted.status, `采购待办建单失败：${await posted.clone().text()}`).toBe(201);
  const review = await jsonOf(posted);
  expect(review).toMatchObject({ kind: 'purchase', salesOrderId: String(purchase.id), status: 'draft' });

  const query = new URLSearchParams({
    kind: 'purchase', salesOrderId: String(purchase.id), pageSize: '100',
  });
  const listed = await admin.fetch(`/order-reviews?${query.toString()}`, get());
  expect(listed.status).toBe(200);
  const page = await jsonOf(listed);
  expect(page.items).toHaveLength(1);
  expect((page.items as Row[])[0]).toMatchObject({ kind: 'purchase', salesOrderId: String(purchase.id) });

  const salesQuery = new URLSearchParams({
    kind: 'sales', salesOrderId: String(purchase.id), pageSize: '100',
  });
  const salesListed = await admin.fetch(`/order-reviews?${salesQuery.toString()}`, get());
  expect((await jsonOf(salesListed)).items).toHaveLength(0);
}, TIMEOUT);
