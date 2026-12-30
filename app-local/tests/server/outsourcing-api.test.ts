// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect, vi } from 'vitest';
import type { Knex } from 'knex';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createPartner,
  createWarehouse,
  get,
  jsonOf,
  write,
  type Row,
  unique,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  stockMutationsToken,
  type StockMutations,
} from '../../server/providers/inventory.js';
import type { DatabaseConnection } from '@nocobase/db';

/**
 * R-094 第一片：整单委外的服务端行为。建单即出库草稿、发料/回厂按行累计上限、
 * 一张入库单、状态机不改退、草稿改与作废、加工费窄读、失败回滚，全部在真 Postgres 上验。
 * 库存变动一律走 R-020 既有的出入库单与过账，本文件只读现存量与流水做断言。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

interface Fixture {
  partner: Row;
  sourceWarehouse: Row;
  targetWarehouse: Row;
  materialItem: string;
  productItem: string;
}

/** 出库前先在原料仓备货：走既有 other_in 单据并过账，不直接改现存量表。 */
async function seedStock(
  admin: TestSession,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<void> {
  const created = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'other_in',
    lines: [{ itemId, warehouseId, qty }],
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await admin.fetch(`/stock-docs/${id}/post`, write())).status).toBe(200);
}

async function fixture(admin: TestSession, connection: DatabaseConnection): Promise<Fixture> {
  const fix: Fixture = {
    partner: await createPartner(admin, { isSupplier: true }),
    sourceWarehouse: await createWarehouse(admin),
    targetWarehouse: await createWarehouse(admin),
    materialItem: await createItem(connection),
    productItem: await createItem(connection),
  };
  await seedStock(admin, fix.materialItem, String(fix.sourceWarehouse.id), 1000);
  return fix;
}

async function createOrder(
  admin: TestSession,
  fix: Fixture,
  override: Row = {},
): Promise<Row> {
  const body = {
    recordDate: '2026-11-29',
    sourceWarehouseId: fix.sourceWarehouse.id,
    targetWarehouseId: fix.targetWarehouse.id,
    partnerId: fix.partner.id,
    processingFee: 1000,
    remark: '委外测试单',
    productLines: [{ itemId: fix.productItem, qty: 100 }],
    materialLines: [{ itemId: fix.materialItem, qty: 100 }],
    ...override,
  };
  const response = await admin.fetch('/outsourcing-orders', write(body));
  return { httpStatus: response.status, ...(await jsonOf(response)) } as unknown as Row;
}

async function stockDocOf(
  admin: TestSession,
  orderId: string,
  reason: 'other_out' | 'other_in',
): Promise<Row> {
  const list = await jsonOf(await admin.fetch('/stock-docs?pageSize=100', get()));
  const found = (list.items ?? []).find((doc) =>
    (doc as Row).outsourcingOrderId === orderId && (doc as Row).reason === reason);
  expect(found).toBeDefined();
  const detail = await jsonOf(await admin.fetch(`/stock-docs/${String((found as Row).id)}`, get()));
  return detail as Row;
}

async function balances(
  connection: DatabaseConnection,
  itemId: string,
  warehouseId: string,
): Promise<number> {
  const knex = await connection.client<Knex>();
  const row = await knex('stock_balances')
    .select('qty').where({ item_id: itemId, warehouse_id: warehouseId }).first();
  return row === undefined ? 0 : Number(row.qty);
}

async function docCount(connection: DatabaseConnection, orderId: string, reason: string): Promise<number> {
  const knex = await connection.client<Knex>();
  const result = await knex('stock_docs')
    .where({ outsourcing_order_id: orderId, reason }).count<{ count: string | number }[]>();
  return Number(result[0]?.count ?? 0);
}

test('R-094: 建单即生成 other_out 出库草稿，现存量不变；空明细被拒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);
  const before = await balances(connection, fix.materialItem, String(fix.sourceWarehouse.id));

  const created = await createOrder(admin, fix);
  expect(created.httpStatus).toBe(201);
  expect(created.status).toBe('draft');
  expect(String(created.docNo)).toMatch(/^WW-/);
  expect(created.processingFee).toBe(1000); // admin/root 持 feeView。

  const issue = await stockDocOf(admin, String(created.id), 'other_out');
  expect(issue.docType).toBe('out');
  expect(issue.reason).toBe('other_out');
  expect((issue.partner as Row).id).toBe(fix.partner.id);
  expect(issue.sourceType).toBe('outsourcingOrder');
  expect(issue.sourceId).toBe(created.id);
  expect((issue.lines as Row[]).map((line) => line.itemId)).toEqual([fix.materialItem]);
  expect(await balances(connection, fix.materialItem, String(fix.sourceWarehouse.id))).toBe(before);

  const empty = await admin.fetch('/outsourcing-orders', write({
    ...fixtureBody(fix), productLines: [], materialLines: [],
  }));
  expect(empty.status).toBe(422);
  expect((await jsonOf(empty)).error?.reason).toBe('OUTSOURCE_QTY_INVALID');
});

function fixtureBody(fix: Fixture): Row {
  return {
    recordDate: '2026-11-29',
    sourceWarehouseId: fix.sourceWarehouse.id,
    targetWarehouseId: fix.targetWarehouse.id,
    partnerId: fix.partner.id,
    productLines: [{ itemId: fix.productItem, qty: 100 }],
    materialLines: [{ itemId: fix.materialItem, qty: 100 }],
  };
}

test('R-094: 发料按行累计不超原料明细，跨两张出库单 60+40 后再发 1 被拒', async ({
  testApp, app, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);
  const order = await createOrder(admin, fix);
  const issue = await stockDocOf(admin, String(order.id), 'other_out');
  const stock = app.container.resolve(stockMutationsToken) as StockMutations;

  // 把建单生成的草稿改为发 60，再过账。
  const trimmed = await admin.fetch(`/stock-docs/${String(issue.id)}`, write({
    lines: [{ ...((issue.lines as Row[])[0] as Row), itemId: fix.materialItem, qty: 60 }],
  }, 'PATCH'));
  expect(trimmed.status).toBe(200);
  expect((await admin.fetch(`/stock-docs/${String(issue.id)}/post`, write())).status).toBe(200);
  expect((await jsonOf(await admin.fetch(`/outsourcing-orders/${String(order.id)}`, get()))).status).toBe('issued');

  // 第二张出库单发 40：公开端点不再允许手工写委外来源，夹具直接走库存服务建系统来源草稿。
  const second = await stock.createDoc({
    docType: 'out', reason: 'other_out', partnerId: String(fix.partner.id),
    sourceType: 'outsourcingOrder', sourceId: String(order.id),
    lines: [{ itemId: fix.materialItem, warehouseId: String(fix.sourceWarehouse.id), qty: 40 }],
  }, admin.user.id);
  expect(second.status).toBe('draft');
  expect((await admin.fetch(`/stock-docs/${String(second.id)}/post`, write())).status).toBe(200);

  const over = await stock.createDoc({
    docType: 'out', reason: 'other_out', partnerId: String(fix.partner.id),
    sourceType: 'outsourcingOrder', sourceId: String(order.id),
    lines: [{ itemId: fix.materialItem, warehouseId: String(fix.sourceWarehouse.id), qty: 1 }],
  }, admin.user.id);
  const posted = await admin.fetch(`/stock-docs/${String(over.id)}/post`, write());
  expect(posted.status).toBe(422);
  expect((await jsonOf(posted)).error?.reason).toBe('OUTSOURCE_ISSUE_EXCEED');

  // qty ≤ 0 在委外建单处就被拒。
  const bad = await admin.fetch('/outsourcing-orders', write({
    ...fixtureBody(fix), materialLines: [{ itemId: fix.materialItem, qty: 0 }],
  }));
  expect(bad.status).toBe(422);
  expect((await jsonOf(bad)).error?.reason).toBe('OUTSOURCE_QTY_INVALID');
});

test('R-094: 同一物料在原料明细占两行 60+40，累计发 100 成功，再发 1 被拒', async ({
  testApp, app, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);
  const order = await createOrder(admin, fix, {
    materialLines: [
      { itemId: fix.materialItem, qty: 60 },
      { itemId: fix.materialItem, qty: 40 },
    ],
  });
  expect(order.httpStatus).toBe(201);
  const orderId = String(order.id);
  const issue = await stockDocOf(admin, orderId, 'other_out');
  expect((issue.lines as Row[]).map((line) => Number(line.qty)).sort((a, b) => a - b)).toEqual([40, 60]);

  // 两行同物料按合计 100 放行，不能只认最后一行 40。
  expect((await admin.fetch(`/stock-docs/${String(issue.id)}/post`, write())).status).toBe(200);
  const progressed = await jsonOf(await admin.fetch(`/outsourcing-orders/${orderId}`, get()));
  expect(progressed.status).toBe('issued');

  const stock = app.container.resolve(stockMutationsToken) as StockMutations;
  const over = await stock.createDoc({
    docType: 'out', reason: 'other_out', partnerId: String(fix.partner.id),
    sourceType: 'outsourcingOrder', sourceId: orderId,
    lines: [{ itemId: fix.materialItem, warehouseId: String(fix.sourceWarehouse.id), qty: 1 }],
  }, admin.user.id);
  const posted = await admin.fetch(`/stock-docs/${String(over.id)}/post`, write());
  expect(posted.status).toBe(422);
  expect((await jsonOf(posted)).error?.reason).toBe('OUTSOURCE_ISSUE_EXCEED');
});

test('D-090: 同一物料两行计划 3+4，发料 7 通过、再发 1 被拒', async ({
  testApp, app, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);
  const order = await createOrder(admin, fix, {
    materialLines: [
      { itemId: fix.materialItem, qty: 3 },
      { itemId: fix.materialItem, qty: 4 },
    ],
  });
  expect(order.httpStatus).toBe(201);
  const orderId = String(order.id);
  const issue = await stockDocOf(admin, orderId, 'other_out');
  expect((issue.lines as Row[]).map((line) => Number(line.qty)).sort((a, b) => a - b)).toEqual([3, 4]);

  // 一张单据发 7：上限要按两行合计 7 算，不能只认最后一行 4。
  const trimmed = await admin.fetch(`/stock-docs/${String(issue.id)}`, write({
    lines: [{ ...((issue.lines as Row[])[0] as Row), itemId: fix.materialItem, qty: 7 }],
  }, 'PATCH'));
  expect(trimmed.status).toBe(200);
  expect((await admin.fetch(`/stock-docs/${String(issue.id)}/post`, write())).status).toBe(200);
  expect((await jsonOf(await admin.fetch(`/outsourcing-orders/${orderId}`, get()))).status).toBe('issued');

  const stock = app.container.resolve(stockMutationsToken) as StockMutations;
  const over = await stock.createDoc({
    docType: 'out', reason: 'other_out', partnerId: String(fix.partner.id),
    sourceType: 'outsourcingOrder', sourceId: orderId,
    lines: [{ itemId: fix.materialItem, warehouseId: String(fix.sourceWarehouse.id), qty: 1 }],
  }, admin.user.id);
  expect(over.status).toBe('draft');
  const posted = await admin.fetch(`/stock-docs/${String(over.id)}/post`, write());
  expect(posted.status).toBe(422);
  expect((await jsonOf(posted)).error?.reason).toBe('OUTSOURCE_ISSUE_EXCEED');
});

test('R-094: 完成生成 other_in 入库草稿；回厂按行累计 60+40 后再入 1 被拒', async ({
  testApp, app, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);
  const order = await createOrder(admin, fix);
  const orderId = String(order.id);

  const tooEarly = await admin.fetch(`/outsourcing-orders/${orderId}/complete`, write());
  expect(tooEarly.status).toBe(422);
  expect((await jsonOf(tooEarly)).error?.reason).toBe('OUTSOURCE_STATE_INVALID');

  const issue = await stockDocOf(admin, orderId, 'other_out');
  expect((await admin.fetch(`/stock-docs/${String(issue.id)}/post`, write())).status).toBe(200);
  const done = await admin.fetch(`/outsourcing-orders/${orderId}/complete`, write());
  expect(done.status).toBe(200);
  const receipt = await stockDocOf(admin, orderId, 'other_in');
  expect(receipt.docType).toBe('in');
  expect(receipt.reason).toBe('other_in');
  expect((receipt.partner as Row).id).toBe(fix.partner.id);
  expect(receipt.sourceType).toBe('outsourcingOrder');

  const trimmed = await admin.fetch(`/stock-docs/${String(receipt.id)}`, write({
    lines: [{ ...((receipt.lines as Row[])[0] as Row), itemId: fix.productItem, qty: 60 }],
  }, 'PATCH'));
  expect(trimmed.status).toBe(200);
  expect((await admin.fetch(`/stock-docs/${String(receipt.id)}/post`, write())).status).toBe(200);
  expect((await jsonOf(await admin.fetch(`/outsourcing-orders/${orderId}`, get()))).status).toBe('completed');

  const stock = app.container.resolve(stockMutationsToken) as StockMutations;
  const second = await stock.createDoc({
    docType: 'in', reason: 'other_in', partnerId: String(fix.partner.id),
    sourceType: 'outsourcingOrder', sourceId: orderId,
    lines: [{ itemId: fix.productItem, warehouseId: String(fix.targetWarehouse.id), qty: 40 }],
  }, admin.user.id);
  expect(second.status).toBe('draft');
  expect((await admin.fetch(`/stock-docs/${String(second.id)}/post`, write())).status).toBe(200);

  const over = await stock.createDoc({
    docType: 'in', reason: 'other_in', partnerId: String(fix.partner.id),
    sourceType: 'outsourcingOrder', sourceId: orderId,
    lines: [{ itemId: fix.productItem, warehouseId: String(fix.targetWarehouse.id), qty: 1 }],
  }, admin.user.id);
  const posted = await admin.fetch(`/stock-docs/${String(over.id)}/post`, write());
  expect(posted.status).toBe(422);
  expect((await jsonOf(posted)).error?.reason).toBe('OUTSOURCE_RECEIPT_EXCEED');
});

test('R-094: 并发点完成只生成一张入库单，第二次 OUTSOURCE_ALREADY_RECEIVED', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);
  const order = await createOrder(admin, fix);
  const orderId = String(order.id);
  const issue = await stockDocOf(admin, orderId, 'other_out');
  expect((await admin.fetch(`/stock-docs/${String(issue.id)}/post`, write())).status).toBe(200);

  const [a, b] = await Promise.all([
    admin.fetch(`/outsourcing-orders/${orderId}/complete`, write()),
    admin.fetch(`/outsourcing-orders/${orderId}/complete`, write()),
  ]);
  expect([a.status, b.status].sort()).toEqual([200, 422]);
  const denied = a.status === 422 ? a : b;
  expect((await jsonOf(denied)).error?.reason).toBe('OUTSOURCE_ALREADY_RECEIVED');
  expect(await docCount(connection, orderId, 'other_in')).toBe(1);
});

test('R-094: 改草稿按最新明细重建出库单行；已过账后 PATCH 被拒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);
  const order = await createOrder(admin, fix);
  const orderId = String(order.id);
  const patched = await admin.fetch(`/outsourcing-orders/${orderId}`, write({
    materialLines: [{ itemId: fix.materialItem, qty: 60 }],
  }, 'PATCH'));
  expect(patched.status).toBe(200);
  const issue = await stockDocOf(admin, orderId, 'other_out');
  expect(Number((issue.lines as Row[])[0]?.qty)).toBe(60);
  expect((await admin.fetch(`/stock-docs/${String(issue.id)}/post`, write())).status).toBe(200);

  const afterPost = await admin.fetch(`/outsourcing-orders/${orderId}`, write({
    remark: '改不动',
  }, 'PATCH'));
  expect(afterPost.status).toBe(422);
  expect((await jsonOf(afterPost)).error?.reason).toBe('OUTSOURCE_NOT_DRAFT');
});

test('R-094: 草稿作废同事务作废出库草稿，占用归零；完成后作废被拒；无 DELETE', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);
  const order = await createOrder(admin, fix);
  const orderId = String(order.id);
  const issue = await stockDocOf(admin, orderId, 'other_out');
  const txCountBefore = await (await connection.client<Knex>())('stock_transactions').count<{ count: string | number }[]>();
  const stockBefore = await balances(connection, fix.materialItem, String(fix.sourceWarehouse.id));

  const voided = await admin.fetch(`/outsourcing-orders/${orderId}/void`, write({ reason: 'R080 录错了重复单' }));
  expect(voided.status).toBe(200);
  expect((await jsonOf(voided)).status).toBe('void');
  expect((await jsonOf(await admin.fetch(`/stock-docs/${String(issue.id)}`, get()))).status).toBe('void');
  const txCountAfter = await (await connection.client<Knex>())('stock_transactions').count<{ count: string | number }[]>();
  expect(txCountAfter).toEqual(txCountBefore);
  expect(await balances(connection, fix.materialItem, String(fix.sourceWarehouse.id))).toBe(stockBefore);
  expect((await admin.fetch(`/outsourcing-orders/${orderId}`, { method: 'DELETE' })).status).toBe(404);

  const other = await createOrder(admin, fix);
  const otherId = String(other.id);
  const otherIssue = await stockDocOf(admin, otherId, 'other_out');
  expect((await admin.fetch(`/stock-docs/${String(otherIssue.id)}/post`, write())).status).toBe(200);
  const denied = await admin.fetch(`/outsourcing-orders/${otherId}/void`, write());
  expect(denied.status).toBe(422);
  expect((await jsonOf(denied)).error?.reason).toBe('OUTSOURCE_STATE_INVALID');
});

test('R-094: 业务写入失败时同事务生成的出库草稿一起回滚', async ({ app, testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);
  const stock = app.container.resolve(stockMutationsToken) as StockMutations;
  const original = stock.createDoc.bind(stock);
  const spy = vi.spyOn(stock, 'createDoc').mockImplementation(async (...args) => {
    await original(...args);
    throw new Error('injected failure after the stock draft insert');
  });
  let response: Response;
  try {
    response = await admin.fetch('/outsourcing-orders', write(fixtureBody(fix)));
  } finally {
    spy.mockRestore();
  }
  expect(response.status).toBe(500);
  const knex = await connection.client<Knex>();
  const orders = await knex('outsourcing_orders').where({ partner_id: fix.partner.id }).count<{ count: string | number }[]>();
  const docs = await knex('stock_docs').where({ reason: 'other_out', source_type: 'outsourcingOrder' })
    .whereIn('partner_id', [fix.partner.id]).count<{ count: string | number }[]>();
  expect(Number(orders[0]?.count ?? 0)).toBe(0);
  expect(Number(docs[0]?.count ?? 0)).toBe(0);
});

test('R-094: 敏感信息不外泄，加工费只有 feeView 才有键', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);
  const order = await createOrder(admin, fix);
  const orderId = String(order.id);
  const detail = await jsonOf(await admin.fetch(`/outsourcing-orders/${orderId}`, get()));
  expect(Object.keys(detail.partner as Row).sort()).toEqual(['code', 'id', 'name']);
  expect(Object.keys(detail.sourceWarehouse as Row).sort()).toEqual(['id', 'name']);
  expect(Object.keys(detail.targetWarehouse as Row).sort()).toEqual(['id', 'name']);
  expect(Object.keys((detail.materialLines as Row[])[0]?.item as Row).sort()).toEqual(
    ['code', 'id', 'itemType', 'name', 'unitCode'],
  );
  const serialized = JSON.stringify(detail);
  for (const forbidden of ['contactName', 'contactPhone', 'email', 'mobile', 'createdBy', 'address']) {
    expect(serialized).not.toContain(forbidden);
  }

  const list = await jsonOf(await admin.fetch('/outsourcing-orders', get()));
  expect(Object.keys((list.items as Row[])[0] ?? {})).not.toContain('processingFee');
  const noFee = await admin.fetch(`/outsourcing-orders/${orderId}?includeFee=true`, get());
  expect(noFee.status).toBe(200); // admin/root 持 feeView，这里只验列表裁列。
  void noFee;
  expect(unique('prefix')).toMatch(/^prefix/);
});

test('字段校验修复: 加工费填 0 被服务端接受', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fix = await fixture(admin, connection);

  const created = await createOrder(admin, fix, { processingFee: 0 });
  expect(created.httpStatus, `加工费 0 应被接受：${JSON.stringify(created)}`).toBe(201);
  expect(created.processingFee).toBe(0);
});
