// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  createWarehouse,
  get,
  jsonOf,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  ReturnRuleError,
  returnsMutationsToken,
} from '../../server/providers/returns.js';

/**
 * R-022 补记：退货之后订单的口径（真 Postgres）。
 * 已发、退货、净发分开记；退货不改订单发货状态；未发 = 数量 − 已发；
 * 总台账发货段与首页交付提醒按这套口径；连点两次过账只过一次。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 60_000;
const PAST_DELIVERY = '2026-01-01';

interface Fixture {
  readonly orderId: string;
  readonly orderNo: string;
  readonly orderLineId: string;
  readonly itemId: string;
  readonly warehouseId: string;
}

async function createAndShip(
  admin: TestSession,
  connection: DatabaseConnection,
  options: { readonly orderQty: number; readonly issueQty: number },
): Promise<Fixture> {
  const warehouse = await createWarehouse(admin);
  const item = await createItem(connection);
  const warehouseId = String(warehouse.id);
  const stock = await admin.fetch('/stock-docs', write({
    docType: 'in',
    reason: 'other_in',
    lines: [{ itemId: item, warehouseId, qty: options.orderQty }],
  }));
  expect(stock.status, `备货入库失败：${await stock.clone().text()}`).toBe(201);
  expect((await admin.fetch(`/stock-docs/${String((await jsonOf(stock)).id)}/post`, write())).status)
    .toBe(200);

  const order = await createOrder(admin, 'sales', {
    lines: [{
      itemId: item,
      qty: options.orderQty,
      price: 100,
      taxRate: 13,
      deliveryDate: PAST_DELIVERY,
    }],
  });
  const orderId = String(order.id);
  const orderLineId = String(((order.lines ?? []) as Row[])[0]?.id);
  expect(orderLineId, '订单行 id').not.toBe('');
  expect((await admin.fetch(`/sales-orders/${orderId}/submit`, write())).status).toBe(200);

  const issue = await admin.fetch(`/sales-orders/${orderId}/create-issue`, write({
    warehouseId,
    ...(options.issueQty === options.orderQty
      ? {}
      : { lines: [{ lineId: orderLineId, qty: options.issueQty }] }),
  }));
  expect(issue.status, `生成出库单失败：${await issue.clone().text()}`).toBe(201);
  const issueId = String((await jsonOf(issue)).id);
  expect((await admin.fetch(`/stock-docs/${issueId}/post`, write())).status).toBe(200);
  return {
    orderId,
    orderNo: String(order.orderNo),
    orderLineId,
    itemId: item,
    warehouseId,
  };
}

async function postSalesReturn(
  admin: TestSession,
  fixture: Fixture,
  returnQty: number,
): Promise<{ readonly returnId: string; readonly stockDocId: string }> {
  const created = await admin.fetch('/sales-returns', write({
    sourceType: 'order',
    sourceId: fixture.orderId,
    lines: [{
      sourceLineId: fixture.orderLineId,
      returnQty,
      warehouseId: fixture.warehouseId,
    }],
  }));
  expect(created.status, `销售退货建单失败：${await created.clone().text()}`).toBe(201);
  const returnId = String((await jsonOf(created)).id);
  const posted = await admin.fetch(`/sales-returns/${returnId}/post`, write());
  expect(posted.status, `销售退货过账失败：${await posted.clone().text()}`).toBe(200);
  return { returnId, stockDocId: String((await jsonOf(posted)).stockDocId) };
}

async function reminderIds(admin: TestSession, scope: 'overdue' | 'upcoming'): Promise<string[]> {
  const response = await admin.fetch(
    `/home/delivery-reminders?scope=${scope}&days=30&limit=100`, get(),
  );
  expect(response.status).toBe(200);
  const body = await jsonOf(response);
  return ((body.items ?? []) as Row[]).map((row) => String(row.salesOrderId));
}

async function ledgerRow(admin: TestSession, orderNo: string): Promise<Row> {
  const response = await admin.fetch(
    `/sales-orders/ledger?q=${encodeURIComponent(orderNo)}&pageSize=20`, get(),
  );
  expect(response.status).toBe(200);
  const body = await jsonOf(response);
  const row = (body.items as Row[] | undefined)
    ?.find((item) => String(item.orderNo) === orderNo);
  expect(row, `总台账应能找到 ${orderNo}`).toBeDefined();
  return row!;
}

test('发 10 退 2：状态仍是已发货，已发 10 / 退货 2 / 净发 8 / 未发 0，不进交付提醒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fixture = await createAndShip(admin, connection, { orderQty: 10, issueQty: 10 });
  await postSalesReturn(admin, fixture, 2);

  const detail = await jsonOf(await admin.fetch(`/sales-orders/${fixture.orderId}`, get()));
  expect(detail.status).toBe('shipped');
  expect(detail.shippedQty).toBe(10);
  expect(detail.returnedQty).toBe(2);
  const line = ((detail.lines ?? []) as Row[])[0]!;
  expect(Number(line.shippedQty)).toBe(10);
  expect(Number(line.returnedQty)).toBe(2);
  expect(Number(line.remainingQty)).toBe(0);

  const listed = await jsonOf(await admin.fetch(
    `/sales-orders?q=${encodeURIComponent(fixture.orderNo)}&pageSize=20`, get(),
  ));
  const listRow = ((listed.items ?? []) as Row[]).find((row) => row.id === fixture.orderId);
  expect(listRow).toMatchObject({ status: 'shipped', shippedQty: 10, returnedQty: 2 });

  const ledger = await ledgerRow(admin, fixture.orderNo);
  expect(ledger.status).toBe('shipped');
  expect(ledger.shipping).toMatchObject({
    status: 'shipped',
    qty: 8,
    total: 10,
    shippedQty: 10,
    returnedQty: 2,
    netShippedQty: 8,
  });
  expect(ledger.overdue).toBe(false);
  expect(ledger.upcoming).toBe(false);
  expect(await reminderIds(admin, 'overdue')).not.toContain(fixture.orderId);
  expect(await reminderIds(admin, 'upcoming')).not.toContain(fixture.orderId);

  const stored = await connection.repository<Row>('salesOrderLines').findOne({
    filter: { id: fixture.orderLineId },
  });
  expect(Number(stored?.shippedQty)).toBe(10);
  expect(Number(stored?.returnedQty)).toBe(2);
}, TIMEOUT);

test('发 10 退 10：状态仍是已发货，净发 0，不进交付提醒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fixture = await createAndShip(admin, connection, { orderQty: 10, issueQty: 10 });
  await postSalesReturn(admin, fixture, 10);

  const detail = await jsonOf(await admin.fetch(`/sales-orders/${fixture.orderId}`, get()));
  expect(detail.status).toBe('shipped');
  expect(detail.shippedQty).toBe(10);
  expect(detail.returnedQty).toBe(10);
  const line = ((detail.lines ?? []) as Row[])[0]!;
  expect(Number(line.shippedQty)).toBe(10);
  expect(Number(line.returnedQty)).toBe(10);
  expect(Number(line.remainingQty)).toBe(0);

  const ledger = await ledgerRow(admin, fixture.orderNo);
  expect(ledger.status).toBe('shipped');
  expect(ledger.shipping).toMatchObject({
    status: 'shipped',
    qty: 0,
    total: 10,
    shippedQty: 10,
    returnedQty: 10,
    netShippedQty: 0,
  });
  expect(await reminderIds(admin, 'overdue')).not.toContain(fixture.orderId);
  expect(await reminderIds(admin, 'upcoming')).not.toContain(fixture.orderId);
}, TIMEOUT);

test('只发 6 没退：状态部分发货、未发 4，进交付提醒（与现在一致）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fixture = await createAndShip(admin, connection, { orderQty: 10, issueQty: 6 });

  const detail = await jsonOf(await admin.fetch(`/sales-orders/${fixture.orderId}`, get()));
  expect(detail.status).toBe('partially_shipped');
  expect(detail.shippedQty).toBe(6);
  expect(detail.returnedQty).toBe(0);
  const line = ((detail.lines ?? []) as Row[])[0]!;
  expect(Number(line.shippedQty)).toBe(6);
  expect(Number(line.returnedQty)).toBe(0);
  expect(Number(line.remainingQty)).toBe(4);

  const ledger = await ledgerRow(admin, fixture.orderNo);
  expect(ledger.status).toBe('partially_shipped');
  expect(ledger.shipping).toMatchObject({
    status: 'partial',
    qty: 6,
    total: 10,
    shippedQty: 6,
    returnedQty: 0,
    netShippedQty: 6,
  });
  expect(ledger.overdue).toBe(true);
  expect(await reminderIds(admin, 'overdue')).toContain(fixture.orderId);
}, TIMEOUT);

async function waitForReturnDocLock(connection: DatabaseConnection): Promise<number> {
  const knex = await connection.client<Knex>();
  const deadline = Date.now() + 15_000;
  let waiting = 0;
  while (Date.now() < deadline) {
    const result = await knex.raw(
      `select count(*)::int as waiting from pg_stat_activity
        where state = 'active' and wait_event_type = 'Lock'
          and query ilike '%from return_docs%'`,
    );
    waiting = Number((result.rows ?? result)[0]?.waiting ?? 0);
    if (waiting > 0) return waiting;
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  return waiting;
}

test('并发：同一张退货单连点两次过账，只过一次，returned_qty 与库存只加一次', async ({
  app, database, connection, testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fixture = await createAndShip(admin, connection, { orderQty: 10, issueQty: 10 });
  const created = await admin.fetch('/sales-returns', write({
    sourceType: 'order',
    sourceId: fixture.orderId,
    lines: [{
      sourceLineId: fixture.orderLineId,
      returnQty: 2,
      warehouseId: fixture.warehouseId,
    }],
  }));
  expect(created.status, `销售退货建单失败：${await created.clone().text()}`).toBe(201);
  const returnId = String((await jsonOf(created)).id);

  const mutations = app.container.resolve(returnsMutationsToken);
  const written = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let second: Promise<unknown> | undefined;
  const first = database.transaction(async (tx) => {
    await mutations.post('sales', returnId, 'returns-concurrency', tx);
    written.resolve();
    await release.promise;
  }).catch((error: unknown) => error);
  try {
    await written.promise;
    second = database.transaction(async (tx) => {
      entered.resolve();
      await mutations.post('sales', returnId, 'returns-concurrency', tx);
    }).then(() => null, (error: unknown) => error);
    await entered.promise;
    expect(
      await waitForReturnDocLock(connection),
      '第二个事务没有停在退货单行锁上，不能证明并发',
    ).toBeGreaterThan(0);
  } finally {
    release.resolve();
  }
  expect(await first).toBeUndefined();
  const failure = second === undefined ? null : await second;
  expect(failure, '第二次过账必须被拒绝').toBeInstanceOf(ReturnRuleError);
  expect((failure as ReturnRuleError).code).toBe('return-not-draft');

  const storedReturn = await connection.repository<Row>('returnDocs').findOne({
    filter: { id: returnId },
  });
  expect(storedReturn?.status).toBe('posted');
  const orderLine = await connection.repository<Row>('salesOrderLines').findOne({
    filter: { id: fixture.orderLineId },
  });
  expect(Number(orderLine?.shippedQty)).toBe(10);
  expect(Number(orderLine?.returnedQty)).toBe(2);

  const stockDocs = await connection.repository<Row>('stockDocs').findMany({
    filter: { returnDocId: returnId },
  });
  expect(stockDocs, '同一张退货单只生成一张库存单据').toHaveLength(1);
  const stockDocId = String(stockDocs[0]!.id);
  const transactions = await connection.repository<Row>('stockTransactions').findMany({
    filter: { docId: stockDocId },
  });
  expect(transactions, '库存流水只加一次').toHaveLength(1);
  expect(Number(transactions[0]?.qtyDelta)).toBe(2);
  const balance = await connection.repository<Row>('stockBalances').findOne({
    filter: { itemId: fixture.itemId, warehouseId: fixture.warehouseId, batchNo: '' },
  });
  expect(Number(balance?.qty)).toBe(2);
}, TIMEOUT);
