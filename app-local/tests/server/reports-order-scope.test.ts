// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { DEFAULT_ADMIN_CREDENTIALS, signIn } from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createOrder, jsonOf, makeRoleUser, write, type Row } from '../helpers/orders.js';

/**
 * 报表口径：草稿与已取消的订单一律不计（宁可少报）。
 * 采2 / 采3 / 销2 / 销3 都按同一口径：只算已提交（ordered 及之后）且未取消的订单。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const unique = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8)}`;

test('采2 / 采3：草稿与已取消的采购订单不计，已提交的照常', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const purchase = await makeRoleUser(admin, testApp, unique('rscopeP'), [{
    resource: { type: 'composite', id: 'reports' },
    actions: [{ action: 'view' }, { action: 'run' }],
  }, {
    resource: { type: 'composite', id: 'purchaseOrders' },
    actions: [{ action: 'view' }, { action: 'viewPrice' }],
  }, { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] }]);
  const itemId = await createItem(connection);
  const line = [{ itemId, qty: 2, price: 50, taxRate: 13 }];

  const draft = await createOrder(admin, 'purchase', { lines: line });
  expect(draft.status).toBe('draft');
  const active = await createOrder(admin, 'purchase', { lines: line });
  expect((await admin.fetch(`/purchase-orders/${String(active.id)}/submit`, write())).status).toBe(200);
  const cancelled = await createOrder(admin, 'purchase', { lines: line });
  await admin.fetch(`/purchase-orders/${String(cancelled.id)}/submit`, write());
  expect((await admin.fetch(`/purchase-orders/${String(cancelled.id)}/cancel`, write({
    reason: '编造取消原因',
  }))).status).toBe(200);

  const summary = await jsonOf(await purchase.session.fetch('/reports/purchase_summary_by_item/run', write({
    filters: { item: itemId }, dimensions: ['item'],
    measures: ['orderCount', 'purchaseQty'],
  })));
  expect((summary.items as Row[])).toHaveLength(1);
  expect(summary.items[0]).toMatchObject({ orderCount: 1, purchaseQty: 2 });

  const tracking = await jsonOf(await purchase.session.fetch('/reports/purchase_tracking/run', write({
    filters: {}, dimensions: [], measures: ['unreceivedQty'],
  })));
  expect(Number((tracking.items as Row[])[0]?.unreceivedQty)).toBe(2);
}, TIMEOUT);

test('销2 / 销3：草稿与已取消的销售订单不计，已提交的照常', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sales = await makeRoleUser(admin, testApp, unique('rscopeS'), [{
    resource: { type: 'composite', id: 'reports' },
    actions: [{ action: 'view' }, { action: 'run' }],
  }, {
    resource: { type: 'composite', id: 'salesOrders' },
    actions: [{ action: 'view' }, { action: 'viewPrice' }],
  }, { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] }]);
  const itemId = await createItem(connection);
  const line = [{ itemId, qty: 3, price: 50, taxRate: 13 }];

  await createOrder(admin, 'sales', { lines: line });
  const active = await createOrder(admin, 'sales', { lines: line });
  await admin.fetch(`/sales-orders/${String(active.id)}/submit`, write());
  const cancelled = await createOrder(admin, 'sales', { lines: line });
  await admin.fetch(`/sales-orders/${String(cancelled.id)}/submit`, write());
  await admin.fetch(`/sales-orders/${String(cancelled.id)}/cancel`, write({ reason: '编造取消原因' }));

  const summary = await jsonOf(await sales.session.fetch('/reports/sales_summary_by_item/run', write({
    filters: { item: itemId }, dimensions: ['item'],
    measures: ['orderCount', 'salesQty'],
  })));
  expect((summary.items as Row[])).toHaveLength(1);
  expect(summary.items[0]).toMatchObject({ orderCount: 1, salesQty: 3 });

  const tracking = await jsonOf(await sales.session.fetch('/reports/sales_tracking/run', write({
    filters: {}, dimensions: [], measures: ['unshippedQty'],
  })));
  expect(Number((tracking.items as Row[])[0]?.unshippedQty)).toBe(3);
}, TIMEOUT);
