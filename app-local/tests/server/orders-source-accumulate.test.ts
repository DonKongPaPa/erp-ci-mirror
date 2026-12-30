// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  createPartner,
  createWarehouse,
  jsonOf,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { StockRuleError } from '../../server/providers/inventory.js';
import { orderApiError } from '../../server/routes/orders-routes.js';

/**
 * R-068 冻结日：迁入订单同一物料多行时，来源校验按物料累加。
 *
 * 原生订单不允许同一物料两行，存量只有迁移工具直接写库才会出现。这里用原生单
 * 再直插一行复现；全量生成到货入库必须把两行数量相加，不再抛 source-qty-exceeds。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
  scope: 'test',
});

const TIMEOUT = 120_000;

async function addDuplicateLine(
  connection: DatabaseConnection,
  table: 'purchase_order_lines' | 'sales_order_lines',
  orderId: string,
  itemId: string,
  qty: number,
): Promise<void> {
  const knex = await connection.client<Knex>();
  await knex(table).insert({
    id: randomUUID(),
    order_id: orderId,
    item_id: itemId,
    qty,
  });
}

test('采购：同一物料两行各 10，全量生成到货入库回 201 且数量 20', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const warehouse = await createWarehouse(admin);
  const order = await createOrder(admin, 'purchase', {
    lines: [{ itemId: item, qty: 10 }],
  });
  // R-120 第一片：原生提交校验拒绝同一物料两行；迁移来的重复行只能直插库绕过提交。
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status)
    .toBe(200);
  await addDuplicateLine(connection, 'purchase_order_lines', String(order.id), item, 10);

  const receipt = await admin.fetch(
    `/purchase-orders/${String(order.id)}/create-receipt`,
    write({ warehouseId: warehouse.id }),
  );
  expect(receipt.status, `${await receipt.clone().text()}`).toBe(201);
  const body = await jsonOf(receipt);
  expect(body.lines).toHaveLength(2);
  expect(body.lines!.reduce((sum, line) => sum + Number(line.qty), 0)).toBe(20);
}, TIMEOUT);

test('销售：同一物料两行各 10，全量生成出库单回 201 且数量 20', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const warehouse = await createWarehouse(admin);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 10 }],
  });
  // R-120 第一片：原生提交校验拒绝同一物料两行；迁移来的重复行只能直插库绕过提交。
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status)
    .toBe(200);
  await addDuplicateLine(connection, 'sales_order_lines', String(order.id), item, 10);

  const issue = await admin.fetch(
    `/sales-orders/${String(order.id)}/create-issue`,
    write({ warehouseId: warehouse.id }),
  );
  expect(issue.status, `${await issue.clone().text()}`).toBe(201);
  const body = await jsonOf(issue);
  expect(body.lines).toHaveLength(2);
  expect(body.lines!.reduce((sum, line) => sum + Number(line.qty), 0)).toBe(20);
}, TIMEOUT);

test('超过剩余量：库存路由用同一张重复行订单回 422，不是 500', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const warehouse = await createWarehouse(admin);
  const supplier = await createPartner(admin, { isSupplier: true });
  const order = await createOrder(admin, 'purchase', {
    supplierId: supplier.id,
    lines: [{ itemId: item, qty: 10 }],
  });
  // R-120 第一片：原生提交校验拒绝同一物料两行；迁移来的重复行只能直插库绕过提交。
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status)
    .toBe(200);
  await addDuplicateLine(connection, 'purchase_order_lines', String(order.id), item, 10);

  const refused = await admin.fetch('/stock-docs', write({
    docType: 'in',
    reason: 'purchase_receipt',
    sourceType: 'purchase_order',
    sourceId: String(order.id),
    lines: [{ itemId: item, warehouseId: warehouse.id, qty: 21 }],
  }));
  expect(refused.status, `${await refused.clone().text()}`).toBe(422);
  expect((await jsonOf(refused)).error?.reason).toBe('STOCK_SOURCE_QTY_EXCEEDS');
}, TIMEOUT);

test('订单路由把库存来源错误映射成 422，响应体同库存路由', () => {
  const translate = (_key: string, options?: { defaultValue?: string }) =>
    options?.defaultValue ?? _key;
  const error = orderApiError(
    new StockRuleError('source-qty-exceeds', 'item-row'),
    translate,
    'zh-CN',
  );
  expect(error).toMatchObject({
    status: 'FAILED_PRECONDITION',
    reason: 'STOCK_SOURCE_QTY_EXCEEDS',
    domain: 'inventory',
    code: 422,
  });
  expect((error.metadata as Row).reason).toBe('item-row');
});
