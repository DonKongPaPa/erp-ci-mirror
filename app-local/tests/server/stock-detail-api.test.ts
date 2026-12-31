// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';
import type { Knex } from 'knex';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  get,
  jsonOf,
  write,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-020 复刻补齐第二批：库存明细查询表。六类口径全部读时算，断言在真 Postgres 上跑。
 * 夹具沿用加片三的测试数据：BOM、内部生产单下达工单、领料单、完工入库。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
interface DetailRow {
  item: { id: string; code: string; name: string; spec: string | null; unitCode: string; barcode: string | null; categoryCode: string | null };
  qty: number;
  salesOccupiedQty: number;
  productionOccupiedQty: number;
  availableQty: number;
  purchaseInTransitQty: number;
  productionQty: number;
  projectedAvailableQty: number;
  basePurchasePrice?: number | null;
  baseSalesPrice?: number | null;
  referenceAmount?: number;
  byWarehouse: { warehouse: { id: string; name: string }; qty: number }[];
}

const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;

async function makeWarehouse(admin: TestSession, name: string): Promise<Row> {
  const response = await admin.fetch('/warehouses', write({ code: unique('WH'), name }));
  expect(response.status, `建仓失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

async function postInbound(
  admin: TestSession,
  lines: { itemId: string; warehouseId: string; qty: number }[],
  source?: { type: 'purchase_order'; id: string },
): Promise<void> {
  const created = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    ...(source === undefined ? {} : { sourceType: source.type, sourceId: source.id }),
    lines,
  }));
  expect(created.status, `建入库单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await admin.fetch(`/stock-docs/${id}/post`, write())).status).toBe(200);
}

async function seedStock(
  admin: TestSession, itemId: string, warehouseId: string, qty: number,
): Promise<void> {
  await postInbound(admin, [{ itemId, warehouseId, qty }]);
}

async function submitOrder(admin: TestSession, kind: 'purchase' | 'sales', id: string): Promise<void> {
  const path = kind === 'purchase' ? 'purchase-orders' : 'sales-orders';
  const submitted = await admin.fetch(`/${path}/${id}/submit`, write());
  expect(submitted.status, `提交订单失败：${await submitted.clone().text()}`).toBe(200);
}

async function postSalesIssue(
  admin: TestSession, itemId: string, warehouseId: string, qty: number, orderId: string,
): Promise<void> {
  const created = await admin.fetch('/stock-docs', write({
    docType: 'out', reason: 'sales_issue', sourceType: 'sales_order', sourceId: orderId,
    lines: [{ itemId, warehouseId, qty }],
  }));
  expect(created.status, `建出库单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await admin.fetch(`/stock-docs/${id}/post`, write())).status).toBe(200);
}

async function seedBom(connection: Parameters<typeof createEmployee>[0], productId: string, materialId: string, qty: number): Promise<void> {
  const id = randomUUID();
  const now = new Date().toISOString();
  await connection.query.insertInto('boms').values({
    id, docNo: `BOM-${unique('R')}`, version: '1.0', productId, isDefault: true,
    effectiveFrom: '2026-01-01', effectiveTo: null, status: 'active', remark: '',
    createdById: 'r020-detail-test', createdAt: now, updatedAt: now,
  }).execute();
  await connection.query.insertInto('bomLines').values({
    id: randomUUID(), bomId: id, lineNo: 1, itemId: materialId, qty, lossRate: 0,
    childBomId: null, note: null,
  }).execute();
}

async function seedDepartment(connection: Parameters<typeof createEmployee>[0]): Promise<string> {
  const id = randomUUID();
  await connection.query.insertInto('departments').values({
    id, title: '编造的生产部门', active: true, sortOrder: 0, createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  return id;
}

async function detailOf(connection: Parameters<typeof createEmployee>[0], admin: TestSession, itemId: string): Promise<DetailRow> {
  const knex = await connection.client<Knex>();
  const code = String((await knex('items').where({ id: itemId }).first('code'))?.code);
  const response = await admin.fetch(`/stock/detail?q=${encodeURIComponent(code)}`, get());
  expect(response.status, `查询库存明细失败：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  const row = (body.items as DetailRow[]).find((entry) => entry.item.id === itemId);
  expect(row, `库存明细里应当有这件物品 ${itemId}`).toBeDefined();
  return row!;
}

test('库存明细查询：两仓库存之和、销售占用、采购在途、各仓库列、负数可用、参考金额', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const knex = await connection.client<Knex>();
  const item = await createItem(connection);
  await knex('items').where({ id: item }).update({ base_purchase_price: 12.5, base_sales_price: 20 });
  const first = await makeWarehouse(admin, '明细一仓');
  const second = await makeWarehouse(admin, '明细二仓');
  await seedStock(admin, item, String(first.id), 30);
  await seedStock(admin, item, String(second.id), 12);

  const purchase = await createOrder(admin, 'purchase', {
    lines: [{ itemId: item, qty: 25, price: 10, taxRate: 13, deliveryDate: '2026-12-01' }],
  });
  await submitOrder(admin, 'purchase', String(purchase.id));
  const sales = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 10, price: 20, taxRate: 13 }],
  });
  await submitOrder(admin, 'sales', String(sales.id));

  let row = await detailOf(connection, admin, item);
  expect(Object.keys(row.item).sort()).toEqual(
    ['barcode', 'categoryCode', 'code', 'id', 'name', 'spec', 'unitCode'],
  );
  expect(row.qty, '库存数量是两仓之和').toBe(42);
  expect(row.salesOccupiedQty, '销售占用 = 订单未出库数量').toBe(10);
  expect(row.purchaseInTransitQty, '采购在途 = 订单未入库数量').toBe(25);
  expect(row.productionOccupiedQty).toBe(0);
  expect(row.productionQty).toBe(0);
  expect(row.availableQty, '可用 = 库存 − 销售占用 − 生产占用').toBe(32);
  expect(row.projectedAvailableQty, '预计可用 = 可用 + 采购在途').toBe(57);
  expect(row.basePurchasePrice).toBe(12.5);
  expect(row.baseSalesPrice).toBe(20);
  expect(row.referenceAmount, '参考金额 = 库存数量 × 基准采购价').toBe(525);
  const byWarehouse = Object.fromEntries(row.byWarehouse.map((entry) => [entry.warehouse.id, entry.qty]));
  expect(byWarehouse).toEqual({ [String(first.id)]: 30, [String(second.id)]: 12 });
  expect(row.byWarehouse.map((entry) => entry.warehouse.name).sort()).toEqual(['明细一仓', '明细二仓'].sort());

  // 验收 2：销售出库过账后库存减、占用减同一个数，可用不变；采购入库过账后在途归 0。
  await postSalesIssue(admin, item, String(first.id), 4, String(sales.id));
  row = await detailOf(connection, admin, item);
  expect(row.qty).toBe(38);
  expect(row.salesOccupiedQty).toBe(6);
  expect(row.availableQty, '出库后可用数量不变').toBe(32);
  await postInbound(admin, [{ itemId: item, warehouseId: String(second.id), qty: 25 }], { type: 'purchase_order', id: String(purchase.id) });
  row = await detailOf(connection, admin, item);
  expect(row.purchaseInTransitQty, '入库过账后采购在途归 0').toBe(0);
  expect(row.qty).toBe(63);
  expect(row.projectedAvailableQty).toBe(57);

  // 验收 2（待确认 2）：可用数量是负数时照实回，不截成 0。
  const short = await createItem(connection);
  await seedStock(admin, short, String(first.id), 3);
  const oversold = await createOrder(admin, 'sales', { lines: [{ itemId: short, qty: 10, price: 1, taxRate: 13 }] });
  await submitOrder(admin, 'sales', String(oversold.id));
  const shortRow = await detailOf(connection, admin, short);
  expect(shortRow.availableQty, '可用数量为负照实回').toBe(-7);
  expect(shortRow.projectedAvailableQty).toBe(-7);

  // 筛选：按仓库只回在该仓有库存的物品；按关键词搜编码。
  // 筛选：按仓库只回在该仓有库存的物品；按关键词搜编码只回那一件。
  const inFirst = await jsonOf(await admin.fetch(`/stock/detail?warehouseId=${first.id}&pageSize=100`, get()));
  const ids = (inFirst.items as DetailRow[]).map((entry) => entry.item.id);
  expect(ids).toContain(item);
  expect(ids).toContain(short);
  const product = await createItem(connection);
  expect(ids, '没有库存的物品不回').not.toContain(product);
  const byCode = await jsonOf(await admin.fetch(`/stock/detail?q=${encodeURIComponent(row.item.code)}`, get()));
  expect((byCode.items as DetailRow[]).map((entry) => entry.item.id)).toEqual([item]);
  expect(byCode.total).toBe(1);
}, 30_000);

test('库存明细查询：未完工工单计入生产占用与在产；完工入库并完工后两列归 0', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const product = await createItem(connection);
  const material = await createItem(connection);
  await seedBom(connection, product, material, 10);
  const warehouse = await makeWarehouse(admin, '明细生产仓');
  const warehouseId = String(warehouse.id);
  await seedStock(admin, material, warehouseId, 500);

  const departmentId = await seedDepartment(connection);
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const created = await admin.fetch('/internal-production-orders', write({
    productionDepartmentId: departmentId,
    productionUserId,
    lines: [{ section: 'product', itemId: product, plannedQty: 100, note: null }],
  }));
  expect(created.status, `建生产单失败：${await created.clone().text()}`).toBe(201);
  const orderId = String((await jsonOf(created)).id);
  const issued = await admin.fetch(`/internal-production-orders/${orderId}/issue`, write());
  expect(issued.status, `下达失败：${await issued.clone().text()}`).toBe(200);
  const workOrderId = ((await jsonOf(issued)).workOrderIds as string[])[0]!;
  // R-155 S2 起 0 工序工单不能上线，先在夹具里补一道工序再上线。
  const knex = await connection.client<Knex>();
  await knex('work_order_operations').insert({
    id: randomUUID(), work_order_id: workOrderId, operation_id: randomUUID(),
    step_no: 1, plan_qty: 100, good_qty: 100, bad_qty: 0, reopen_count: 0, status: 'online',
  });
  expect((await admin.fetch(`/work-orders/${workOrderId}/online`, write())).status).toBe(200);

  // 应领 100 × 10 = 1000，已领 400 → 生产占用 600；在产 = 计划 100 − 已入库 0。
  const firstIssue = await admin.fetch('/production-issues', write({
    workOrderId, warehouseId, lines: [{ itemId: material, qty: 400 }],
  }));
  expect(firstIssue.status, `建领料单失败：${await firstIssue.clone().text()}`).toBe(201);
  expect((await admin.fetch(`/production-issues/${String((await jsonOf(firstIssue)).id)}/post`, write())).status).toBe(200);

  let materialRow = await detailOf(connection, admin, material);
  expect(materialRow.productionOccupiedQty, '生产占用 = 应领 − 已领').toBe(600);
  let productRow = await detailOf(connection, admin, product);
  expect(productRow.productionQty, '在产 = 计划数量 − 已入库数量').toBe(100);
  expect(productRow.qty).toBe(0);

  // 完工入库 100 后在产归 0；工单完工（不再是未完工）后生产占用归 0。
  const receipt = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId,
    lines: [{ itemId: product, warehouseId, qty: 100 }],
  }));
  expect(receipt.status, `建完工入库失败：${await receipt.clone().text()}`).toBe(201);
  expect((await admin.fetch(`/stock-docs/${String((await jsonOf(receipt)).id)}/post`, write())).status).toBe(200);
  productRow = await detailOf(connection, admin, product);
  expect(productRow.qty).toBe(100);
  expect(productRow.productionQty, '完工入库后在产归 0').toBe(0);

  expect((await admin.fetch(`/work-orders/${workOrderId}/complete`, write())).status).toBe(200);
  materialRow = await detailOf(connection, admin, material);
  expect(materialRow.productionOccupiedQty, '工单完工后生产占用归 0').toBe(0);
}, 30_000);

test('库存明细查询：仓库筛选只认已过账的领料行，草稿领料不让物品出现在该仓', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const knex = await connection.client<Knex>();
  const item = await createItem(connection);
  const warehouse = await makeWarehouse(admin, '明细草稿仓');
  const now = new Date();
  const issueId = `pi-${randomUUID()}`;
  await knex('production_issue_docs').insert({
    id: issueId, doc_no: `LL-${unique('D')}`, work_order_id: 'wo-draft-filter',
    issue_date: '2026-11-29', warehouse_id: String(warehouse.id), status: 'draft',
    remark: '', created_by_id: 'r020-detail-test', created_at: now, updated_at: now,
  });
  await knex('production_issue_lines').insert({
    id: `pil-${randomUUID()}`, issue_id: issueId, item_id: item,
    planned_qty: 1, qty: 1, warehouse_id: String(warehouse.id),
    bom_node_id: null, batch_no: null, over_issued: false, note: null,
  });

  // 该物品在该仓没有库存；草稿领料行不该让它出现在按仓筛选里（只认已过账）。
  const filtered = await jsonOf(await admin.fetch(
    `/stock/detail?warehouseId=${String(warehouse.id)}&pageSize=100`, get(),
  ));
  expect((filtered.items as DetailRow[]).map((entry) => entry.item.id)).not.toContain(item);
}, 30_000);

test('库存明细查询：草稿与已取消的订单行不算销售占用与采购在途', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);

  // 草稿销售、草稿采购：都不提交。
  await createOrder(admin, 'sales', { lines: [{ itemId: item, qty: 10, price: 1, taxRate: 0 }] });
  await createOrder(admin, 'purchase', { lines: [{ itemId: item, qty: 20, price: 1, taxRate: 0 }] });
  // 已取消采购：提交后取消。
  const cancelled = await createOrder(admin, 'purchase', {
    lines: [{ itemId: item, qty: 30, price: 1, taxRate: 0 }],
  });
  await submitOrder(admin, 'purchase', String(cancelled.id));
  const cancel = await admin.fetch(`/purchase-orders/${String(cancelled.id)}/cancel`, write({ reason: '编造取消原因' }));
  expect(cancel.status, `取消失败：${await cancel.clone().text()}`).toBe(200);

  let row = await detailOf(connection, admin, item);
  expect(row.salesOccupiedQty, '草稿销售订单不算占用').toBe(0);
  expect(row.purchaseInTransitQty, '草稿与已取消的采购订单不算在途').toBe(0);

  // 已确认（已提交）的订单照常计入。
  const sales = await createOrder(admin, 'sales', { lines: [{ itemId: item, qty: 4, price: 1, taxRate: 0 }] });
  await submitOrder(admin, 'sales', String(sales.id));
  const purchase = await createOrder(admin, 'purchase', { lines: [{ itemId: item, qty: 6, price: 1, taxRate: 0 }] });
  await submitOrder(admin, 'purchase', String(purchase.id));
  row = await detailOf(connection, admin, item);
  expect(row.salesOccupiedQty).toBe(4);
  expect(row.purchaseInTransitQty).toBe(6);
}, 30_000);

test('库存明细查询：工单下别的产品的完工入库不算在产', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const knex = await connection.client<Knex>();
  const product = await createItem(connection);
  const other = await createItem(connection);
  const material = await createItem(connection);
  await seedBom(connection, product, material, 1);
  const warehouse = await makeWarehouse(admin, '明细多品仓');
  const warehouseId = String(warehouse.id);
  await seedStock(admin, material, warehouseId, 100);

  const departmentId = await seedDepartment(connection);
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const created = await admin.fetch('/internal-production-orders', write({
    productionDepartmentId: departmentId,
    productionUserId,
    lines: [{ section: 'product', itemId: product, plannedQty: 100, note: null }],
  }));
  expect(created.status, `建生产单失败：${await created.clone().text()}`).toBe(201);
  const orderId = String((await jsonOf(created)).id);
  const issued = await admin.fetch(`/internal-production-orders/${orderId}/issue`, write());
  expect(issued.status, `下达失败：${await issued.clone().text()}`).toBe(200);
  const workOrderId = ((await jsonOf(issued)).workOrderIds as string[])[0]!;
  // R-155 S2 起 0 工序工单不能上线，先在夹具里补一道工序再上线。
  await knex('work_order_operations').insert({
    id: randomUUID(), work_order_id: workOrderId, operation_id: randomUUID(),
    step_no: 1, plan_qty: 100, good_qty: 100, bad_qty: 0, reopen_count: 0, status: 'online',
  });
  expect((await admin.fetch(`/work-orders/${workOrderId}/online`, write())).status).toBe(200);

  // 完工入库 100，但行上是别的产品：接口按工单累计良品判定，允许建；在产只扣本产品的入库。
  const receipt = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId,
    lines: [{ itemId: other, warehouseId, qty: 100 }],
  }));
  expect(receipt.status, `建完工入库失败：${await receipt.clone().text()}`).toBe(201);
  expect((await admin.fetch(`/stock-docs/${String((await jsonOf(receipt)).id)}/post`, write())).status).toBe(200);

  const productRow = await detailOf(connection, admin, product);
  expect(productRow.productionQty, '别的产品的入库不算本产品的在产').toBe(100);
  const otherRow = await detailOf(connection, admin, other);
  expect(otherRow.qty, '别的产品自己的库存照常增加').toBe(100);
}, 30_000);
