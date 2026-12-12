// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { REPORT_DEFINITIONS } from '../../server/providers/report-definitions.js';
import {
  persistReportSecondBatch,
  SECOND_BATCH_REPORT_KEYS,
} from '../../database/main/seeds/202611300012_seed_reports_second_batch.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  createWarehouse,
  get,
  jsonOf,
  makeRoleUser,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * R-078 复刻补齐第二批 4 张：采3 / 采6 / 销3 / 销5。
 * 只读真 Postgres，数据一律编造；均价按 sum(金额)/sum(数量) 的加权口径。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const unique = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;

const run = async (
  session: TestSession,
  key: string,
  body: Row = { filters: {} },
): Promise<{ response: Response; body: Row }> => {
  const response = await session.fetch(`/reports/${key}/run`, write(body));
  return { response, body: await jsonOf(response) };
};

const firstItem = (body: Row): Row => {
  const items = body.items as Row[];
  expect(items.length).toBeGreaterThan(0);
  return items[0]!;
};

/**
 * 报表口径只算已提交订单：夹具先走真实提交，再让报表取数。
 *
 * 2026-12-04 A 方案起，建单时经办人只能是当前登录人（POST 指定别人 422）。
 * 需要把单据记到某个销售员名下时，先由当前账号建草稿，再用持 proxyEntry 的
 * 账号 PATCH 改经办人 —— 这是保留双身份留痕的合法路径，不是放宽断言。
 */
async function createSubmitted(
  admin: Parameters<typeof createOrder>[0],
  kind: 'purchase' | 'sales',
  body: Row = {},
): Promise<Row> {
  const { handlerUserId, ...orderBody } = body;
  const order = await createOrder(admin, kind, orderBody);
  const base = kind === 'purchase' ? '/purchase-orders' : '/sales-orders';
  if (handlerUserId !== undefined) {
    const patched = await admin.fetch(
      `${base}/${String(order.id)}`,
      write({ handlerUserId }, 'PATCH'),
    );
    expect(patched.status, `改经办人失败：${await patched.clone().text()}`).toBe(200);
  }
  const response = await admin.fetch(`${base}/${String(order.id)}/submit`, write());
  expect(response.status, `提交订单失败：${await response.clone().text()}`).toBe(200);
  return order;
}

const reportsUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  extra: readonly { resource: { type: string; id: string }; actions: { action: string }[] }[],
): Promise<{ session: TestSession; id: string }> =>
  await makeRoleUser(admin, testApp, prefix, [
    { resource: { type: 'composite', id: 'reports' }, actions: [{ action: 'view' }, { action: 'run' }] },
    ...extra,
  ]);

async function prepareItem(connection: DatabaseConnection): Promise<{
  itemId: string; itemCode: string; unitName: string;
}> {
  const itemId = await createItem(connection);
  const itemCode = unique('IT');
  const unitCode = unique('U');
  const unitName = '编造单位';
  const now = new Date();
  await connection.query.insertInto('units').values({
    code: unitCode, name: unitName, decimals: 0, status: 'active',
    createdAt: now, updatedAt: now,
  }).execute();
  await connection.query.updateTable('items').set({
    code: itemCode, spec: 'SPEC-A', brand: 'BRAND-A',
    manufacturerModel: 'MODEL-A', unitCode,
  }).where('id', '=', itemId).execute();
  return { itemId, itemCode, unitName };
}

test('第二批 4 张定义已写入，列表对 root 回 34 张（含第三批 4 张、库存查询 2 张与 RS-SAL-039）', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  expect(REPORT_DEFINITIONS).toHaveLength(34);
  const list = await jsonOf(await admin.fetch('/reports?pageSize=100', get()));
  expect(list.total).toBe(34);
  const keys = (list.items as Row[]).map((row) => String(row.key));
  for (const key of SECOND_BATCH_REPORT_KEYS) expect(keys).toContain(key);
}, TIMEOUT);

test('采3 采购汇总按物品：次数、数量、加权均价与采购金额', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const purchase = await reportsUser(admin, testApp, 'r078b3', [{
    resource: { type: 'composite', id: 'purchaseOrders' },
    actions: [{ action: 'view' }, { action: 'viewPrice' }],
  }, { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] }]);
  const item = await prepareItem(connection);
  await createSubmitted(admin, 'purchase', {
    orderDate: '2026-11-26', lines: [{ itemId: item.itemId, qty: 2, price: 50, taxRate: 13 }],
  });
  await createSubmitted(admin, 'purchase', {
    orderDate: '2026-11-27', lines: [{ itemId: item.itemId, qty: 4, price: 100, taxRate: 13 }],
  });

  const { response, body } = await run(purchase.session, 'purchase_summary_by_item', {
    filters: { item: item.itemId }, dimensions: ['item'],
    measures: ['orderCount', 'purchaseQty', 'avgPrice', 'purchaseAmount'],
  });
  expect(response.status, `跑采3失败：${JSON.stringify(body)}`).toBe(200);
  const row = firstItem(body);
  expect(row.orderCount).toBe(2);
  expect(row.purchaseQty).toBe(6);
  expect(row.purchaseAmount).toBe(500);
  expect(row.avgPrice).toBe(83.33);
  expect(row.itemCode).toBe(item.itemCode);
  expect(row.itemUnit).toBe(item.unitName);
}, TIMEOUT);

test('采6 采购价格走势：按日期与物品两行，带规格 / 品牌 / 制造商型号 / 单号', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const purchase = await reportsUser(admin, testApp, 'r078b6', [{
    resource: { type: 'composite', id: 'purchaseOrders' },
    actions: [{ action: 'view' }, { action: 'viewPrice' }],
  }, { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] }]);
  const item = await prepareItem(connection);
  const older = await createSubmitted(admin, 'purchase', {
    orderDate: '2026-11-26', lines: [{ itemId: item.itemId, qty: 2, price: 50, taxRate: 13 }],
  });
  const newer = await createSubmitted(admin, 'purchase', {
    orderDate: '2026-11-27', lines: [{ itemId: item.itemId, qty: 4, price: 100, taxRate: 13 }],
  });

  const { response, body } = await run(purchase.session, 'purchase_price_trend', {
    filters: { item: item.itemId }, dimensions: ['date', 'item'], measures: ['qty', 'avgPrice'],
  });
  expect(response.status, `跑采6失败：${JSON.stringify(body)}`).toBe(200);
  const rows = body.items as Row[];
  expect(rows).toHaveLength(2);
  const oldRow = rows.find((row) => String(row.date).startsWith('2026-11-26'))!;
  const newRow = rows.find((row) => String(row.date).startsWith('2026-11-27'))!;
  expect(oldRow.qty).toBe(2);
  expect(oldRow.avgPrice).toBe(50);
  expect(newRow.qty).toBe(4);
  expect(newRow.avgPrice).toBe(100);
  expect(oldRow.itemCode).toBe(item.itemCode);
  expect(oldRow.itemSpec).toBe('SPEC-A');
  expect(oldRow.itemBrand).toBe('BRAND-A');
  expect(oldRow.itemManufacturerModel).toBe('MODEL-A');
  expect(oldRow.itemUnit).toBe(item.unitName);
  expect(oldRow.orderNo).toBe(String(older.orderNo));
  expect(newRow.orderNo).toBe(String(newer.orderNo));
}, TIMEOUT);

test('销3 销售汇总按物品：次数、数量、加权均价与金额', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sales = await reportsUser(admin, testApp, 'r078s3', [{
    resource: { type: 'composite', id: 'salesOrders' },
    actions: [{ action: 'view' }, { action: 'viewPrice' }],
  }, { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] }]);
  const item = await prepareItem(connection);
  await createSubmitted(admin, 'sales', {
    orderDate: '2026-11-26', lines: [{ itemId: item.itemId, qty: 3, price: 100, taxRate: 13 }],
  });
  await createSubmitted(admin, 'sales', {
    orderDate: '2026-11-27', lines: [{ itemId: item.itemId, qty: 1, price: 200, taxRate: 13 }],
  });

  const { response, body } = await run(sales.session, 'sales_summary_by_item', {
    filters: { item: item.itemId }, dimensions: ['item'],
    measures: ['orderCount', 'salesQty', 'avgPrice', 'amount'],
  });
  expect(response.status, `跑销3失败：${JSON.stringify(body)}`).toBe(200);
  const row = firstItem(body);
  expect(row.orderCount).toBe(2);
  expect(row.salesQty).toBe(4);
  expect(row.amount).toBe(500);
  expect(row.avgPrice).toBe(125);
  expect(row.itemCode).toBe(item.itemCode);
}, TIMEOUT);

test('销5 销售汇总按销售员：一单一行，已收款不按明细行重复，带部门', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sales = await reportsUser(admin, testApp, 'r078s5', [{
    resource: { type: 'composite', id: 'salesOrders' },
    actions: [{ action: 'view' }, { action: 'viewPrice' }],
  }, { resource: { type: 'composite', id: 'bizOptions' }, actions: [{ action: 'view' }] },
  { resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'warehouseView' }] }]);
  await createEmployee(connection, sales.id);
  const deptTitle = `编造销售部${randomUUID().slice(0, 6)}`;
  const deptId = `dept-${randomUUID()}`;
  await connection.query.insertInto('departments').values({
    id: deptId, title: deptTitle, active: true, sortOrder: 0,
    createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  await connection.query.insertInto('departmentMembers').values({
    id: `dm-${randomUUID()}`, departmentId: deptId, userId: sales.id,
    isPrimary: true, createdAt: new Date(),
  }).execute();

  const item = await prepareItem(connection);
  const otherItem = await prepareItem(connection);
  const warehouseOne = await createWarehouse(admin);
  const warehouseTwo = await createWarehouse(admin);
  const firstOrder = await createSubmitted(admin, 'sales', {
    orderDate: '2026-11-26', handlerUserId: sales.id,
    warehouseId: String(warehouseOne.id), discountAmount: 20,
    lines: [
      { itemId: item.itemId, qty: 2, price: 100, taxRate: 13 },
      { itemId: otherItem.itemId, qty: 1, price: 100, taxRate: 13 },
    ],
  });
  const secondOrder = await createSubmitted(admin, 'sales', {
    orderDate: '2026-11-27', handlerUserId: sales.id,
    warehouseId: String(warehouseTwo.id), discountAmount: 10,
    lines: [{ itemId: item.itemId, qty: 3, price: 100, taxRate: 13 }],
  });
  // 已收款是订单头的回写列：直接写库模拟核销过，验证报表按订单不按行求和。
  await connection.query.updateTable('sales_orders')
    .set({ receivedAmount: 100 }).where('id', '=', String(firstOrder.id)).execute();
  await connection.query.updateTable('sales_orders')
    .set({ receivedAmount: 50 }).where('id', '=', String(secondOrder.id)).execute();

  const { response, body } = await run(sales.session, 'sales_summary_by_salesperson', {
    filters: { salesperson: sales.id }, dimensions: ['salesperson'],
    measures: ['orderCount', 'qty', 'preDiscountAmount', 'postDiscountAmount', 'avgPrice', 'receivedAmount'],
  });
  expect(response.status, `跑销5失败：${JSON.stringify(body)}`).toBe(200);
  expect((body.items as Row[])).toHaveLength(1);
  const row = firstItem(body);
  expect(row.orderCount).toBe(2);
  expect(row.qty).toBe(6);
  expect(row.preDiscountAmount).toBe(600);
  expect(row.postDiscountAmount).toBe(570);
  expect(row.receivedAmount).toBe(150);
  expect(row.avgPrice).toBe(95);
  expect(row.department).toBe(deptTitle);

  // 仓库筛选：只留第一仓的那张单；仓库分组：两仓各一行。
  const filtered = await run(sales.session, 'sales_summary_by_salesperson', {
    filters: { salesperson: sales.id, warehouse: String(warehouseOne.id) },
    dimensions: ['salesperson'],
    measures: ['orderCount', 'qty', 'postDiscountAmount', 'receivedAmount'],
  });
  expect(filtered.response.status).toBe(200);
  expect((filtered.body.items as Row[])).toHaveLength(1);
  expect(firstItem(filtered.body)).toMatchObject({
    orderCount: 1, qty: 3, postDiscountAmount: 280, receivedAmount: 100,
  });

  const grouped = await run(sales.session, 'sales_summary_by_salesperson', {
    filters: { salesperson: sales.id }, dimensions: ['salesperson', 'warehouse'],
    measures: ['orderCount', 'qty'],
  });
  expect(grouped.response.status).toBe(200);
  const byWarehouse = grouped.body.items as Row[];
  expect(byWarehouse).toHaveLength(2);
  expect(byWarehouse.every((one) => one.orderCount === 1 && one.qty === 3)).toBe(true);
}, TIMEOUT);

test('销3 次数按订单去重：同一订单同一物品多行只算一次', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sales = await reportsUser(admin, testApp, 'r078s3d', [{
    resource: { type: 'composite', id: 'salesOrders' },
    actions: [{ action: 'view' }, { action: 'viewPrice' }],
  }, { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] }]);
  const item = await prepareItem(connection);
  const otherItem = await prepareItem(connection);
  const order = await createSubmitted(admin, 'sales', {
    orderDate: '2026-11-26',
    lines: [
      { itemId: item.itemId, qty: 2, price: 100, taxRate: 13 },
      { itemId: otherItem.itemId, qty: 3, price: 100, taxRate: 13 },
    ],
  });
  // 订单接口禁止同一物料两行；直接在库里把第二行改成同一物品，模拟导入的重复行。
  await connection.query.updateTable('sales_order_lines')
    .set({ itemId: item.itemId })
    .where('orderId', '=', String(order.id))
    .where('itemId', '=', otherItem.itemId)
    .execute();

  const { response, body } = await run(sales.session, 'sales_summary_by_item', {
    filters: { item: item.itemId }, dimensions: ['item'],
    measures: ['orderCount', 'salesQty', 'amount'],
  });
  expect(response.status, `跑销3失败：${JSON.stringify(body)}`).toBe(200);
  expect((body.items as Row[])).toHaveLength(1);
  expect(firstItem(body)).toMatchObject({ orderCount: 1, salesQty: 5, amount: 500 });
}, TIMEOUT);

test('裁列：没有 viewPrice 时均价与金额键不出现，数量列仍在', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const noPrice = await reportsUser(admin, testApp, 'r078np', [{
    resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'view' }],
  }]);
  const item = await prepareItem(connection);
  await createSubmitted(admin, 'sales', {
    orderDate: '2026-11-26', lines: [{ itemId: item.itemId, qty: 2, price: 100, taxRate: 13 }],
  });

  const { response, body } = await run(noPrice.session, 'sales_summary_by_item', {
    filters: {}, dimensions: ['item'],
    measures: ['orderCount', 'salesQty', 'avgPrice', 'amount'],
  });
  expect(response.status).toBe(200);
  const keys = (body.columns as Row[]).map((column) => String(column.key));
  expect(keys).toContain('salesQty');
  expect(keys).not.toContain('avgPrice');
  expect(keys).not.toContain('amount');
  expect(Object.keys(firstItem(body))).not.toContain('amount');
}, TIMEOUT);

test('采购侧裁列：没有 viewPrice 时采3 / 采6 不出现均价与采购金额', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const noPrice = await reportsUser(admin, testApp, 'r078pnp', [{
    resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }],
  }, { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] }]);
  const item = await prepareItem(connection);
  await createSubmitted(admin, 'purchase', {
    orderDate: '2026-11-26', lines: [{ itemId: item.itemId, qty: 2, price: 100, taxRate: 13 }],
  });

  const summary = await run(noPrice.session, 'purchase_summary_by_item', {
    filters: { item: item.itemId }, dimensions: ['item'],
    measures: ['orderCount', 'purchaseQty', 'avgPrice', 'purchaseAmount'],
  });
  expect(summary.response.status).toBe(200);
  const summaryKeys = (summary.body.columns as Row[]).map((column) => String(column.key));
  expect(summaryKeys).toContain('purchaseQty');
  expect(summaryKeys).not.toContain('avgPrice');
  expect(summaryKeys).not.toContain('purchaseAmount');
  expect(Object.keys(firstItem(summary.body))).not.toContain('purchaseAmount');

  const trend = await run(noPrice.session, 'purchase_price_trend', {
    filters: { item: item.itemId }, dimensions: ['date', 'item'], measures: ['qty', 'avgPrice'],
  });
  expect(trend.response.status).toBe(200);
  const trendKeys = (trend.body.columns as Row[]).map((column) => String(column.key));
  expect(trendKeys).toContain('qty');
  expect(trendKeys).toContain('orderNo');
  expect(trendKeys).not.toContain('avgPrice');
  expect(Object.keys(firstItem(trend.body))).not.toContain('avgPrice');
}, TIMEOUT);

test('授权：只有入口动作的账号跑四张都 403；采购跑不了销售两张', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const outsider = await reportsUser(admin, testApp, 'r078out', []);
  for (const key of SECOND_BATCH_REPORT_KEYS) {
    const { response } = await run(outsider.session, key);
    expect(response.status, `${key} 应 403`).toBe(403);
  }
  const purchase = await reportsUser(admin, testApp, 'r078px', [{
    resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }],
  }]);
  const salesOnly = await run(purchase.session, 'sales_summary_by_item');
  expect(salesOnly.response.status).toBe(403);
}, TIMEOUT);

test('种子幂等：删掉四条后重跑只补四条，再跑不写', async ({ connection }) => {
  await connection.query.deleteFrom('reportDefinitions')
    .where('key', 'in', [...SECOND_BATCH_REPORT_KEYS]).execute();
  expect(await persistReportSecondBatch(connection.query)).toEqual({
    inserted: [...SECOND_BATCH_REPORT_KEYS], skipped: [],
  });
  expect(await persistReportSecondBatch(connection.query)).toEqual({
    inserted: [], skipped: [...SECOND_BATCH_REPORT_KEYS],
  });
}, TIMEOUT);
