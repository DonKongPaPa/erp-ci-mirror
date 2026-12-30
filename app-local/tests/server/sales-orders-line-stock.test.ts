// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  createWarehouse,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-022 本单物料库存满足情况（A2-F01）：只读的够不够 / 缺多少，服务端算；
 * 真 Postgres 上按出库校验的现存量口径汇总 stock_balances，不返回绝对库存与价格成本。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PASSWORD = 'R022-stock-test-123!';

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  roles: readonly string[],
): Promise<TestSession> {
  const username = unique(prefix).toLowerCase();
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

/** 测试用的服务类物品：直接写 items 表（R-019 RS-ITM-025 允许进销售订单行）。 */
async function createServiceItem(
  connection: DatabaseConnection,
): Promise<string> {
  const id = `item-${randomUUID()}`;
  const now = new Date();
  await connection.query
    .insertInto('items')
    .values({
      id,
      code: `S${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`,
      name: '测试服务类物品',
      itemType: 'service',
      unitCode: 'PCS',
      status: 'active',
      createdById: 'stock-test',
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  return id;
}

/** 直接用 raw knex 造现存量行，不改库存服务；warehouseId 必须已存在。 */
async function putBalance(
  connection: DatabaseConnection,
  itemId: string,
  warehouseId: string,
  qty: number,
  batchNo = '',
): Promise<void> {
  await connection.query
    .insertInto('stock_balances')
    .values({ item_id: itemId, warehouse_id: warehouseId, batch_no: batchNo, qty })
    .execute();
}

const stockOf = (detail: Row): Row => {
  const lines = (detail.lines ?? []) as Row[];
  expect(lines, '详情应当带明细').toHaveLength(1);
  const satisfaction = lines[0]?.stockSatisfaction;
  expect(satisfaction, '销售明细行应当带 stockSatisfaction').toBeTypeOf('object');
  return satisfaction as Row;
};

test('期初 0：没发货时缺口等于未发货数量（此时即订购数量），未指定仓库按全部仓库', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', { lines: [{ itemId: item, qty: 7.5 }] });
  const response = await admin.fetch(`/sales-orders/${String(order.id)}`, get());
  expect(response.status).toBe(200);
  const detail = await jsonOf(response);
  const satisfaction = stockOf(detail);
  expect(satisfaction).toEqual({
    status: 'shortage',
    shortageQty: 7.5,
    scope: 'all',
  });
  // R-022 口径更正：需求数是未发货数量，与详情「未发货」列同一个数。
  expect(
    satisfaction.shortageQty,
    '缺口与详情未发货列同一个数',
  ).toBe(((detail.lines ?? []) as Row[])[0]!.remainingQty);
}, TIMEOUT);

test('部分出库：缺口按未发货数量算，与详情未发货列同一个数', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const warehouse = await createWarehouse(admin);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 10 }],
  });
  const id = String(order.id);
  expect((await admin.fetch(`/sales-orders/${id}/submit`, write())).status).toBe(200);
  const before = await jsonOf(await admin.fetch(`/sales-orders/${id}`, get()));
  const lineId = String(((before.lines ?? []) as Row[])[0]!.id);
  const issued = await admin.fetch(`/sales-orders/${id}/create-issue`, write({
    warehouseId: String(warehouse.id),
    lines: [{ lineId, qty: 4 }],
  }));
  expect(
    issued.status,
    `生成出库单失败：${await issued.clone().text()}`,
  ).toBe(201);

  const response = await admin.fetch(`/sales-orders/${id}`, get());
  expect(response.status).toBe(200);
  const detail = await jsonOf(response);
  const line = ((detail.lines ?? []) as Row[])[0]!;
  expect(line.remainingQty, '未发货 = 10 − 已开出库单 4').toBe(6);
  const satisfaction = stockOf(detail);
  expect(satisfaction).toEqual({
    status: 'shortage',
    shortageQty: 6,
    scope: 'all',
  });
  expect(satisfaction.shortageQty, '缺口与未发货列同一个数').toBe(line.remainingQty);
}, TIMEOUT);

test('全部出库：缺口为 0 且判满足，不按整单订购数量报缺', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const warehouse = await createWarehouse(admin);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 10 }],
  });
  const id = String(order.id);
  expect((await admin.fetch(`/sales-orders/${id}/submit`, write())).status).toBe(200);
  const issued = await admin.fetch(`/sales-orders/${id}/create-issue`, write({
    warehouseId: String(warehouse.id),
  }));
  expect(
    issued.status,
    `生成出库单失败：${await issued.clone().text()}`,
  ).toBe(201);

  const response = await admin.fetch(`/sales-orders/${id}`, get());
  expect(response.status).toBe(200);
  const detail = await jsonOf(response);
  const line = ((detail.lines ?? []) as Row[])[0]!;
  expect(line.remainingQty, '全部出库后未发货为 0').toBe(0);
  expect(stockOf(detail)).toEqual({
    status: 'sufficient',
    shortageQty: 0,
    scope: 'all',
  });
}, TIMEOUT);


/** 旧系统导入的未结单里可能有同一物料多行：走 API 建首行，再直接插一行同物料。 */
async function createDuplicateItemOrder(
  admin: TestSession,
  connection: DatabaseConnection,
  itemId: string,
  firstQty: number,
  secondQty: number,
): Promise<Row> {
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId, qty: firstQty }],
  });
  await connection.query
    .insertInto('salesOrderLines')
    .values({
      id: `line-${randomUUID()}`,
      orderId: String(order.id),
      itemId,
      qty: secondQty,
    })
    .execute();
  return order;
}

const stockSatisfactionsOfLines = (detail: Row): Row[] => {
  const lines = (detail.lines ?? []) as Row[];
  expect(lines).toHaveLength(2);
  return lines.map((line) => {
    const satisfaction = line.stockSatisfaction;
    expect(satisfaction, '每一行都应当带 stockSatisfaction').toBeTypeOf('object');
    return satisfaction as Row;
  });
};

test('库存不少于订购 → 够用；部分库存 → 缺口 = 订购 − 可用', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouse = await createWarehouse(admin);

  const enoughItem = await createItem(connection);
  await putBalance(connection, enoughItem, String(warehouse.id), 4);
  const enoughOrder = await createOrder(admin, 'sales', {
    lines: [{ itemId: enoughItem, qty: 4 }],
  });
  const enough = await jsonOf(await admin.fetch(
    `/sales-orders/${String(enoughOrder.id)}`, get(),
  ));
  expect(stockOf(enough)).toEqual({ status: 'sufficient', shortageQty: 0, scope: 'all' });

  const partialItem = await createItem(connection);
  await putBalance(connection, partialItem, String(warehouse.id), 3.25);
  const partialOrder = await createOrder(admin, 'sales', {
    lines: [{ itemId: partialItem, qty: 8 }],
  });
  const partial = await jsonOf(await admin.fetch(
    `/sales-orders/${String(partialOrder.id)}`, get(),
  ));
  expect(stockOf(partial)).toEqual({ status: 'shortage', shortageQty: 4.75, scope: 'all' });
}, TIMEOUT);

test('仓库口径：指定仓库只算该仓；不指定汇总全部仓库', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouseA = await createWarehouse(admin);
  const warehouseB = await createWarehouse(admin);
  const item = await createItem(connection);
  await putBalance(connection, item, String(warehouseA.id), 4);
  await putBalance(connection, item, String(warehouseB.id), 6);

  const scoped = await createOrder(admin, 'sales', {
    warehouseId: String(warehouseA.id),
    lines: [{ itemId: item, qty: 9 }],
  });
  const scopedDetail = await jsonOf(await admin.fetch(
    `/sales-orders/${String(scoped.id)}`, get(),
  ));
  expect(stockOf(scopedDetail)).toEqual({
    status: 'shortage',
    shortageQty: 5,
    scope: 'warehouse',
  });

  const all = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 9 }],
  });
  const allDetail = await jsonOf(await admin.fetch(
    `/sales-orders/${String(all.id)}`, get(),
  ));
  expect(stockOf(allDetail)).toEqual({ status: 'sufficient', shortageQty: 0, scope: 'all' });
}, TIMEOUT);


test('同一物料多行：按物料合并本单数量后两行回同一缺口', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouse = await createWarehouse(admin);

  const shortItem = await createItem(connection);
  await putBalance(connection, shortItem, String(warehouse.id), 8);
  const shortOrder = await createDuplicateItemOrder(admin, connection, shortItem, 6, 4);
  const shortDetail = await jsonOf(await admin.fetch(
    `/sales-orders/${String(shortOrder.id)}`, get(),
  ));
  const shortLines = stockSatisfactionsOfLines(shortDetail);
  expect(shortLines).toEqual([
    { status: 'shortage', shortageQty: 2, scope: 'all' },
    { status: 'shortage', shortageQty: 2, scope: 'all' },
  ]);
  expect(Object.keys(shortLines[0]!).sort()).toEqual(['scope', 'shortageQty', 'status']);

  const enoughItem = await createItem(connection);
  await putBalance(connection, enoughItem, String(warehouse.id), 10);
  const enoughOrder = await createDuplicateItemOrder(admin, connection, enoughItem, 6, 4);
  const enoughDetail = await jsonOf(await admin.fetch(
    `/sales-orders/${String(enoughOrder.id)}`, get(),
  ));
  expect(stockSatisfactionsOfLines(enoughDetail)).toEqual([
    { status: 'sufficient', shortageQty: 0, scope: 'all' },
    { status: 'sufficient', shortageQty: 0, scope: 'all' },
  ]);
}, TIMEOUT);

test('服务类物品不参与库存管理：untracked，缺口为 null', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createServiceItem(connection);
  const order = await createOrder(admin, 'sales', { lines: [{ itemId: item, qty: 5 }] });
  const detail = await jsonOf(await admin.fetch(`/sales-orders/${String(order.id)}`, get()));
  expect(stockOf(detail)).toEqual({ status: 'untracked', shortageQty: null, scope: 'all' });
}, TIMEOUT);

test('R022-02 权限显隐：计划拿到 onHandQty 且与库存一致；销售、采购没有；仓管不受影响', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouse = await createWarehouse(admin);
  const item = await createItem(connection);
  // 一个别处不会出现的库存数；同单订购 2，缺口必为 0。
  await putBalance(connection, item, String(warehouse.id), 523641.9876, 'BATCH-X');
  const order = await createOrder(admin, 'sales', { lines: [{ itemId: item, qty: 2 }] });

  // 计划持 inventory.balanceView：详情行带 onHandQty，口径与 stockSatisfaction 同一个函数。
  const planner = await makeUser(admin, testApp, 'r022stockplanner', ['planning']);
  const planResponse = await planner.fetch(`/sales-orders/${String(order.id)}`, get());
  expect(planResponse.status).toBe(200);
  const planDetail = await jsonOf(planResponse);
  const satisfaction = stockOf(planDetail);
  expect(satisfaction).toEqual({ status: 'sufficient', shortageQty: 0, scope: 'all' });
  expect(Object.keys(satisfaction).sort()).toEqual(['scope', 'shortageQty', 'status']);
  const planLine = ((planDetail.lines ?? []) as Row[])[0]!;
  expect(planLine.onHandQty, '计划应在销售订单行看到现存量').toBe(523641.9876);
  expect(planLine.onHandQty, '现存量与缺口同一口径：够用即库存 ≥ 未发货').toBeGreaterThanOrEqual(
    planLine.remainingQty as number,
  );

  // 计划仍没有库存页/库存流水的读动作；它看数字靠订单详情，不借 stockView。
  expect((await planner.fetch('/stock-docs', get())).status).toBe(403);
  expect((await planner.fetch('/stock/balances', get())).status).toBe(403);
  expect((await planner.fetch('/stock/transactions', get())).status).toBe(403);

  // 无价格、成本与其它库存键；onHandQty 是这一片唯一新增的库存数。
  const forbiddenKeys = new Set([
    'availableQty', 'stockQty', 'stockBalance', 'balanceQty',
    'openingCost', 'openingCostCurrency', 'cost', 'costPrice', 'unitCost',
    'price', 'taxExcludedPrice', 'taxIncludedPrice', 'taxExcludedAmount',
    'taxAmount', 'taxIncludedAmount', 'payableTotal', 'discountAmount',
  ]);
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      expect(forbiddenKeys.has(key), `响应里不该有 ${key}`).toBe(false);
      walk(nested);
    }
  };
  walk(planDetail);

  // 销售账号能看详情，但响应里没有 onHandQty，也看不到那个库存数。
  const sales = await makeUser(admin, testApp, 'r022stocksales', ['sales']);
  const salesResponse = await sales.fetch(`/sales-orders/${String(order.id)}`, get());
  expect(salesResponse.status).toBe(200);
  const salesDetail = await jsonOf(salesResponse);
  const salesLine = ((salesDetail.lines ?? []) as Row[])[0]!;
  expect(Object.prototype.hasOwnProperty.call(salesLine, 'onHandQty')).toBe(false);
  const salesText = JSON.stringify(salesDetail);
  expect(salesText).not.toContain('"onHandQty"');
  expect(salesText).not.toContain('523641');
  expect(stockOf(salesDetail)).toEqual({ status: 'sufficient', shortageQty: 0, scope: 'all' });

  // 采购账号：采购订单详情没有这个键，销售订单详情仍先得 403。
  const purchase = await makeUser(admin, testApp, 'r022stockpurchase', ['purchase']);
  const purchaseOrder = await createOrder(admin, 'purchase', {
    lines: [{ itemId: item, qty: 2 }],
  });
  const purchaseResponse = await purchase.fetch(
    `/purchase-orders/${String(purchaseOrder.id)}`, get(),
  );
  expect(purchaseResponse.status).toBe(200);
  const purchaseDetail = await jsonOf(purchaseResponse);
  expect(JSON.stringify(purchaseDetail)).not.toContain('"onHandQty"');
  expect((await purchase.fetch(`/sales-orders/${String(order.id)}`, get())).status).toBe(403);

  // 仓管不受影响：仍能读现存量与库存流水。
  const keeper = await makeUser(admin, testApp, 'r022stockkeeper', ['warehouse']);
  expect((await keeper.fetch('/stock/balances', get())).status).toBe(200);
  expect((await keeper.fetch('/stock/transactions', get())).status).toBe(200);

  // 列表不带明细，也不出现这个键。
  const list = await jsonOf(await planner.fetch('/sales-orders?page=1&pageSize=100', get()));
  expect(JSON.stringify(list)).not.toContain('stockSatisfaction');
  expect(JSON.stringify(list)).not.toContain('onHandQty');

  // 没有 salesOrders.view 的角色仍先得 403。
  const outsider = await makeRoleUser(admin, testApp, 'r022stocknone', []);
  expect((await outsider.session.fetch(
    `/sales-orders/${String(order.id)}`, get(),
  )).status).toBe(403);

  // 写端点返回的详情不带这两个字段（只进详情与评审读响应）。
  const created = await admin.fetch('/sales-orders', write({
    customerId: String(order.customerId),
    orderDate: '2026-11-27',
    lines: [{ itemId: item, qty: 2 }],
  }));
  expect(created.status).toBe(201);
  const createdBody = await jsonOf(created);
  expect(JSON.stringify(createdBody)).not.toContain('stockSatisfaction');
  expect(JSON.stringify(createdBody)).not.toContain('onHandQty');
}, TIMEOUT);

test('R022-02 仓库口径：有订单仓库只算该仓的现存量，缺口与现存量对得上', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouseA = await createWarehouse(admin);
  const warehouseB = await createWarehouse(admin);
  const item = await createItem(connection);
  await putBalance(connection, item, String(warehouseA.id), 4);
  await putBalance(connection, item, String(warehouseB.id), 6);
  const planner = await makeUser(admin, testApp, 'r022onscope', ['planning']);

  const scoped = await createOrder(admin, 'sales', {
    warehouseId: String(warehouseA.id),
    lines: [{ itemId: item, qty: 9 }],
  });
  const scopedDetail = await jsonOf(await planner.fetch(
    `/sales-orders/${String(scoped.id)}`, get(),
  ));
  const scopedLine = ((scopedDetail.lines ?? []) as Row[])[0]!;
  expect(scopedLine.onHandQty, '指定仓库只算该仓 4').toBe(4);
  expect(stockOf(scopedDetail)).toEqual({
    status: 'shortage',
    shortageQty: 5,
    scope: 'warehouse',
  });
  expect((scopedLine.onHandQty as number) + (stockOf(scopedDetail).shortageQty as number))
    .toBe(scopedLine.remainingQty);

  const all = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 9 }],
  });
  const allDetail = await jsonOf(await planner.fetch(
    `/sales-orders/${String(all.id)}`, get(),
  ));
  const allLine = ((allDetail.lines ?? []) as Row[])[0]!;
  expect(allLine.onHandQty, '未指定仓库汇总全部仓库 4 + 6').toBe(10);
  expect(stockOf(allDetail)).toEqual({
    status: 'sufficient',
    shortageQty: 0,
    scope: 'all',
  });
}, TIMEOUT);

test('R022-02 服务类物料不出现 onHandQty，停用物料照常给数字', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouse = await createWarehouse(admin);

  const serviceItem = await createServiceItem(connection);
  const serviceOrder = await createOrder(admin, 'sales', {
    lines: [{ itemId: serviceItem, qty: 5 }],
  });
  const planner = await makeUser(admin, testApp, 'r022onservice', ['planning']);
  const serviceDetail = await jsonOf(await planner.fetch(
    `/sales-orders/${String(serviceOrder.id)}`, get(),
  ));
  const serviceLine = ((serviceDetail.lines ?? []) as Row[])[0]!;
  expect(stockOf(serviceDetail)).toEqual({
    status: 'untracked',
    shortageQty: null,
    scope: 'all',
  });
  expect(
    Object.prototype.hasOwnProperty.call(serviceLine, 'onHandQty'),
    '服务类物料不出现 onHandQty（界面显示 —）',
  ).toBe(false);

  const inactiveItem = await createItem(connection);
  await putBalance(connection, inactiveItem, String(warehouse.id), 12.5);
  const inactiveOrder = await createOrder(admin, 'sales', {
    lines: [{ itemId: inactiveItem, qty: 3 }],
  });
  await connection.query
    .updateTable('items')
    .set({ status: 'inactive' })
    .where('id', '=', inactiveItem)
    .execute();
  const inactiveDetail = await jsonOf(await planner.fetch(
    `/sales-orders/${String(inactiveOrder.id)}`, get(),
  ));
  const inactiveLine = ((inactiveDetail.lines ?? []) as Row[])[0]!;
  expect(inactiveLine.onHandQty, '停用物料照常给存量数字').toBe(12.5);
  expect(stockOf(inactiveDetail)).toEqual({
    status: 'sufficient',
    shortageQty: 0,
    scope: 'all',
  });
}, TIMEOUT);
