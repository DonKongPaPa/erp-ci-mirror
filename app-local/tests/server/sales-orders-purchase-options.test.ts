// @vitest-environment node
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
  get,
  makeRoleUser,
  write,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-021 条目 8：采购从销售订单选料的窄读端点。只回单号、日期、物品与数量；
 * 没有客户、价格、金额与联系方式。只有 purchase（与 root）拿这个动作，销售与无授权 403。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

interface Row { [key: string]: unknown }
type JsonBody = Row & { items?: Row[]; total?: number; error?: { reason: string } };
const jsonOfBody = async (response: Response): Promise<JsonBody> =>
  (await response.json()) as JsonBody;

test('R-021 条目 8：采购拿到销售订单窄形状，按单号与日期收敛，无客户与价格键', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const itemId = await createItem(connection);
  const itemCode = String(
    (await connection.repository<Row>('items').findOne({ filter: { id: itemId } }))?.code,
  );
  const order = await createOrder(admin, 'sales', {
    customerId: customer.id,
    orderDate: '2026-11-20',
    lines: [{ itemId, qty: 7 }],
  });
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);

  const { session: buyer } = await makeRoleUser(admin, testApp, 'r021fromsales', [
    {
      resource: { type: 'composite', id: 'salesOrders' },
      actions: [{ action: 'purchaseOptions' }],
    },
  ]);

  const page = await jsonOfBody(await buyer.fetch(
    `/sales-orders/purchase-options?page=1&pageSize=50&orderNo=${encodeURIComponent(String(order.orderNo))}`,
    get(),
  ));
  const row: Row = (page.items ?? [])[0]!;
  expect(row).toMatchObject({
    id: order.id,
    orderNo: order.orderNo,
    orderDate: '2026-11-20',
  });
  const summary = row.itemSummary as Row[];
  expect(summary).toHaveLength(1);
  expect(Object.keys(summary[0]!).sort()).toEqual(['code', 'name', 'spec', 'unitCode']);
  const lines = row.lines as Row[];
  expect(lines).toHaveLength(1);
  expect(Object.keys(lines[0]!).sort()).toEqual([
    'itemCode', 'itemId', 'itemName', 'qty', 'spec', 'unitCode',
  ]);
  expect(lines[0]).toMatchObject({ itemId, itemCode, qty: 7 });

  // 日期区间：包含订单日则回、早于订单日则空。
  const inRange = await jsonOfBody(await buyer.fetch(
    '/sales-orders/purchase-options?from=2026-11-20&to=2026-11-20&page=1&pageSize=50', get(),
  ));
  expect((inRange.items ?? []).some((one) => one.id === order.id)).toBe(true);
  const before = await jsonOfBody(await buyer.fetch(
    '/sales-orders/purchase-options?to=2026-11-19&page=1&pageSize=50', get(),
  ));
  expect(before.items ?? []).toEqual([]);

  // 窄形状里没有客户、价格、金额、联系人。
  const text = JSON.stringify(page);
  for (const forbidden of ['"customer"', '"price"', '"amount"', '"phone"', '"contactName"']) {
    expect(text, `窄读不该带 ${forbidden}`).not.toContain(forbidden);
  }

  // 销售与没有任何相关动作的会话都 403；root 200。
  const { session: seller } = await makeRoleUser(admin, testApp, 'r021fromsalessales', [
    { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'view' }] },
  ]);
  expect((await seller.fetch('/sales-orders/purchase-options?page=1&pageSize=5', get())).status).toBe(403);
  const { session: denied } = await makeRoleUser(admin, testApp, 'r021fromsalesdeny', []);
  expect((await denied.fetch('/sales-orders/purchase-options?page=1&pageSize=5', get())).status).toBe(403);
  expect((await admin.fetch('/sales-orders/purchase-options?page=1&pageSize=5', get())).status).toBe(200);
}, 30_000);
