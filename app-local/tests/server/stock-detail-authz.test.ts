// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';
import type { Knex } from 'knex';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createWarehouse, get, jsonOf, makeRoleUser, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-020 复刻补齐第二批：`GET /stock/detail` 复用现存量端点的授权（inventory.stockView），
 * 没有的人 403 且先于参数校验；两个基准价与参考金额只在会话持物品的价格动作时出现，键不出现、不是 null。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const PRICE_KEYS = ['basePurchasePrice', 'baseSalesPrice', 'referenceAmount'] as const;

async function stockIn(
  session: Parameters<typeof createWarehouse>[0],
  connection: Parameters<typeof createItem>[0],
  basePurchasePrice: number | null = null,
) {
  const item = await createItem(connection);
  if (basePurchasePrice !== null) {
    const knex = await connection.client<Knex>();
    await knex('items').where({ id: item }).update({ base_purchase_price: basePurchasePrice });
  }
  const warehouse = await createWarehouse(session);
  const created = await session.fetch('/stock-docs', write({
    docType: 'in', reason: 'other_in',
    lines: [{ itemId: item, warehouseId: String(warehouse.id), qty: 4 }],
  }));
  expect(created.status).toBe(201);
  expect((await session.fetch(`/stock-docs/${String((await jsonOf(created)).id)}/post`, write())).status).toBe(200);
  return { item, warehouse };
}

const rowOf = async (response: Response, itemId: string): Promise<Row> => {
  expect(response.status, `库存明细应可读：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  const row = (body.items as Row[]).find((entry) => (entry.item as Row).id === itemId);
  expect(row, '响应里应有这件物品').toBeDefined();
  return row!;
};

test('只持 inventory.stockView：能读六类口径与仓库 id、名称，三个价格键不出现', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { item } = await stockIn(admin, connection);
  const { session } = await makeRoleUser(admin, testApp, 'r020detailview', [
    { resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'stockView' }] },
  ]);
  const row = await rowOf(await session.fetch(`/stock/detail?q=T&pageSize=100`, get()), item);
  expect(Object.keys(row.item!).sort()).toEqual(
    ['barcode', 'categoryCode', 'code', 'id', 'name', 'spec', 'unitCode'],
  );
  expect(row.qty).toBe(4);
  for (const key of ['salesOccupiedQty', 'productionOccupiedQty', 'purchaseInTransitQty', 'productionQty']) {
    expect(row[key]).toBe(0);
  }
  expect(row.availableQty, '没有占用时可用 = 库存').toBe(4);
  expect(row.projectedAvailableQty, '没有在途时预计可用 = 可用').toBe(4);
  for (const key of PRICE_KEYS) expect(Object.keys(row)).not.toContain(key);
  for (const entry of row.byWarehouse as Row[]) {
    expect(Object.keys(entry).sort()).toEqual(['qty', 'warehouse']);
    expect(Object.keys(entry.warehouse as Row).sort()).toEqual(['id', 'name']);
  }
  // 响应里没有经办人、订单号、客户这类字段。
  for (const key of ['handler', 'handlerUserId', 'orderNo', 'customerId', 'supplierId', 'createdById', 'byUserId'])
    expect(JSON.stringify(row)).not.toContain(`"${key}"`);
});

test('持物品的价格动作：各自那一个价格键出现，参考金额只跟采购价走', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { item } = await stockIn(admin, connection, 2.5);
  const { item: unpriced } = await stockIn(admin, connection);
  const grant = (action: string) => ({
    resource: { type: 'composite', id: 'items' as const }, actions: [{ action }],
  });
  const stock = { resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'stockView' }] };

  const { session: purchase } = await makeRoleUser(admin, testApp, 'r020detailpur', [stock, grant('viewPurchasePrice')]);
  const purchaseRow = await rowOf(await purchase.fetch(`/stock/detail?q=T&pageSize=100`, get()), item);
  expect(purchaseRow.basePurchasePrice).toBe(2.5);
  expect(purchaseRow.referenceAmount, '参考金额 = 库存数量 × 基准采购价').toBe(10);
  expect(Object.keys(purchaseRow)).not.toContain('baseSalesPrice');
  const unpricedRow = await rowOf(
    await purchase.fetch(`/stock/detail?q=T&pageSize=100`, get()), unpriced,
  );
  expect(unpricedRow.basePurchasePrice, '没有填基准采购价时原样回 null').toBeNull();
  expect(unpricedRow.referenceAmount, '基准采购价为空时参考金额不出现、不回 0').toBeUndefined();

  const { session: sales } = await makeRoleUser(admin, testApp, 'r020detailsal', [stock, grant('viewSalesPrice')]);
  const salesRow = await rowOf(await sales.fetch(`/stock/detail?q=T&pageSize=100`, get()), item);
  expect(Object.keys(salesRow)).toContain('baseSalesPrice');
  expect(Object.keys(salesRow)).not.toContain('basePurchasePrice');
  expect(Object.keys(salesRow)).not.toContain('referenceAmount');

  // 管理员不受限：三个键都有。
  const adminRow = await rowOf(await admin.fetch(`/stock/detail?q=T&pageSize=100`, get()), item);
  expect(adminRow).toMatchObject({ basePurchasePrice: 2.5, referenceAmount: 10 });
  expect(Object.keys(adminRow)).toContain('baseSalesPrice');
});

test('没有 inventory.stockView 的角色：403，且先于参数校验；响应无业务字段', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await stockIn(admin, connection);
  const others = await Promise.all([
    makeRoleUser(admin, testApp, 'r020detailstaff', [{ resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'warehouseView' }] }]),
    makeRoleUser(admin, testApp, 'r020detailpur', [{ resource: { type: 'composite', id: 'items' }, actions: [{ action: 'viewPurchasePrice' }] }]),
    makeRoleUser(admin, testApp, 'r020detailnone', []),
  ]);
  for (const { session } of others) {
    for (const path of ['/stock/detail', '/stock/detail?pageSize=0', '/stock/detail?q=']) {
      const response = await session.fetch(path, get());
      expect(response.status, `${path} 应当 403`).toBe(403);
      expect((await jsonOf(response)).error?.reason).not.toBe('INVALID_ARGUMENT');
    }
    const body = await jsonOf(await session.fetch('/stock/detail', get()));
    expect(JSON.stringify(body)).not.toContain('byWarehouse');
  }
  // 仓管角色（自带 stockView）能读。
  const username = unique('r020detailkeeper');
  const created = await admin.fetch('/users', write({
    name: username, username, email: `${username.toLowerCase()}@example.test`,
    password: 'R020-detail-123!', roleScopes: { app: ['warehouse'] },
  }));
  expect(created.status).toBe(201);
  const keeper = await signIn(testApp, { username, password: 'R020-detail-123!' });
  expect((await keeper.fetch('/stock/detail', get())).status).toBe(200);
}, 30_000);
