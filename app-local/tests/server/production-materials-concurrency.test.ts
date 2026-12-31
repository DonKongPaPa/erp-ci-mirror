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
import { createEmployee, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  ProductionMaterialRuleError,
  productionMaterialsToken,
  type DatabaseProductionMaterialsService,
} from '../../server/providers/production-materials.js';
import {
  StockRuleError,
  stockMutationsToken,
  type StockMutations,
} from '../../server/providers/inventory.js';

/**
 * R-020 加片三并发：两人同时过账领料不能超占，两人同时完工入库不能超入。
 * 两个真事务：第一个做完扣住不提交，第二个停在库存 / 工单行锁上；
 * 等到 pg_stat_activity 真有会话在等锁才放行（不用睡眠），释放写在 finally。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;

async function seedBom(connection: Parameters<typeof createEmployee>[0], productId: string, materialId: string): Promise<void> {
  const id = randomUUID();
  await connection.query.insertInto('boms').values({
    id, docNo: `BOM-${unique('R')}`, version: '1.0', productId, isDefault: true,
    effectiveFrom: '2026-01-01', effectiveTo: null, status: 'active', remark: '',
    createdById: 'r020-materials-test', createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
  await connection.query.insertInto('bomLines').values({
    id: randomUUID(), bomId: id, lineNo: 1, itemId: materialId,
    qty: 200, lossRate: 0, childBomId: null, note: null,
  }).execute();
}

async function makeOnlineWorkOrder(
  admin: TestSession,
  connection: Parameters<typeof createEmployee>[0],
  productId: string,
): Promise<string> {
  const departmentId = randomUUID();
  await connection.query.insertInto('departments').values({
    id: departmentId, title: '编造的生产部门', active: true, sortOrder: 0,
    createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  const userId = randomUUID();
  await createEmployee(connection, userId);
  const internal = await admin.fetch('/internal-production-orders', write({
    productionDepartmentId: departmentId, productionUserId: userId,
    lines: [{ section: 'product', itemId: productId, plannedQty: 200 }],
  }));
  expect(internal.status).toBe(201);
  const orderId = String((await internal.json() as Row).id);
  const issued = await admin.fetch(`/internal-production-orders/${orderId}/issue`, write());
  const workOrderId = ((await issued.json() as Row).workOrderIds as string[])[0]!;
  // R-155 S2 起 0 工序工单不能上线，夹具先补一道工序再上线。
  await connection.query.insertInto('work_order_operations').values({
    id: randomUUID(), workOrderId, operationId: randomUUID(), stepNo: 0, planQty: 200,
    status: 'issued',
  }).execute();
  expect((await admin.fetch(`/work-orders/${workOrderId}/online`, write())).status).toBe(200);
  return workOrderId;
}

async function waitForLockWait(
  connection: { client<T>(): Promise<T> },
  fragment: string,
): Promise<number> {
  const knex = await connection.client<Knex>();
  const deadline = Date.now() + 15_000;
  let waiting = 0;
  while (Date.now() < deadline) {
    const result = await knex.raw(
      `select count(*)::int as waiting from pg_stat_activity
        where state = 'active' and wait_event_type = 'Lock'
          and query ilike ?`,
      [`%${fragment}%`],
    );
    waiting = Number((result.rows ?? result)[0]?.waiting ?? 0);
    if (waiting > 0) return waiting;
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  return waiting;
}

test('R-020 加片三：两张领料单同时过账，合计超现存时恰一张成功、现存量不为负', async ({
  testApp, app, database, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = await createItem(connection);
  const materialId = await createItem(connection);
  await seedBom(connection, productId, materialId);
  const warehouseResponse = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '并发领料仓',
  }));
  const warehouseId = String((await warehouseResponse.json() as Row).id);
  const inbound = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId: materialId, warehouseId, qty: 100 }],
  }));
  expect(inbound.status).toBe(201);
  expect((await admin.fetch(`/stock-docs/${String((await inbound.json() as Row).id)}/post`, write())).status).toBe(200);
  const workOrderId = await makeOnlineWorkOrder(admin, connection, productId);

  const ids: string[] = [];
  for (const qty of [60, 60]) {
    const response = await admin.fetch('/production-issues', write({
      workOrderId, warehouseId, lines: [{ itemId: materialId, qty }],
    }));
    expect(response.status, `建领料草稿失败：${await response.clone().text()}`).toBe(201);
    ids.push(String((await response.json() as Row).id));
  }

  const service = app.container.resolve(productionMaterialsToken) as DatabaseProductionMaterialsService;
  const firstWritten = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const secondEntered = Promise.withResolvers<void>();
  let second: Promise<unknown> | undefined;
  const first = database
    .transaction(async (tx) => {
      await service.postIssue(ids[0]!, 'r020-concurrency', tx);
      firstWritten.resolve();
      await releaseFirst.promise;
    })
    .catch((error: unknown) => error);
  try {
    await firstWritten.promise;
    second = database
      .transaction(async (tx) => {
        secondEntered.resolve();
        await service.postIssue(ids[1]!, 'r020-concurrency', tx);
      })
      .then(() => null, (error: unknown) => error);
    await secondEntered.promise;
    expect(
      await waitForLockWait(connection, 'code_sequences') ||
      await waitForLockWait(connection, 'stock_balances'),
      '第二个过账没有排在第一个事务的锁后面，不能证明并发',
    ).toBeGreaterThan(0);
  } finally {
    releaseFirst.resolve();
  }
  await first;
  const failure = second === undefined ? null : await second;

  expect(failure, '第二次过账必须被拒').toBeInstanceOf(ProductionMaterialRuleError);
  expect((failure as ProductionMaterialRuleError).code).toBe('qty-invalid');
  const knex = await connection.client<Knex>();
  const balance = await knex('stock_balances').where({
    item_id: materialId, warehouse_id: warehouseId, batch_no: '',
  }).first();
  expect(Number(balance?.qty)).toBe(40);
  const statuses = await knex('production_issue_docs').whereIn('id', ids)
    .orderBy('id', 'asc').pluck('status');
  expect(statuses.sort()).toEqual(['draft', 'posted']);
}, 60_000);

test('R-020 加片三：两张完工入库单同时过账，末道工序良品只够一次', async ({
  testApp, app, database, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = await createItem(connection);
  const materialId = await createItem(connection);
  await seedBom(connection, productId, materialId);
  const warehouseResponse = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '并发入库仓',
  }));
  const warehouseId = String((await warehouseResponse.json() as Row).id);
  const workOrderId = await makeOnlineWorkOrder(admin, connection, productId);
  const knex = await connection.client<Knex>();
  await knex('work_order_operations').insert({
    id: randomUUID(), work_order_id: workOrderId, operation_id: randomUUID(),
    step_no: 1, plan_qty: 100, good_qty: 100, bad_qty: 0,
    reopen_count: 0, status: 'online',
  });

  const ids: string[] = [];
  for (const qty of [60, 60]) {
    const response = await admin.fetch('/stock-docs', write({
      docType: 'in', reason: 'production_receipt', workOrderId,
      lines: [{ itemId: productId, warehouseId, qty }],
    }));
    expect(response.status, `建入库草稿失败：${await response.clone().text()}`).toBe(201);
    ids.push(String((await response.json() as Row).id));
  }

  const mutations = app.container.resolve(stockMutationsToken) as StockMutations;
  const firstWritten = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const secondEntered = Promise.withResolvers<void>();
  let second: Promise<unknown> | undefined;
  const first = database
    .transaction(async (tx) => {
      await mutations.post(ids[0]!, 'r020-concurrency', tx);
      firstWritten.resolve();
      await releaseFirst.promise;
    })
    .catch((error: unknown) => error);
  try {
    await firstWritten.promise;
    second = database
      .transaction(async (tx) => {
        secondEntered.resolve();
        await mutations.post(ids[1]!, 'r020-concurrency', tx);
      })
      .then(() => null, (error: unknown) => error);
    await secondEntered.promise;
    expect(
      await waitForLockWait(connection, 'work_orders'),
      '第二个完工入库没有停在工单行锁上，不能证明并发',
    ).toBeGreaterThan(0);
  } finally {
    releaseFirst.resolve();
  }
  await first;
  const failure = second === undefined ? null : await second;

  expect(failure, '第二次入库必须被拒').toBeInstanceOf(StockRuleError);
  expect((failure as StockRuleError).code).toBe('receipt-exceed-good');
  const balance = await knex('stock_balances').where({
    item_id: productId, warehouse_id: warehouseId, batch_no: '',
  }).first();
  expect(Number(balance?.qty)).toBe(60);
  const statuses = await knex('stock_docs').whereIn('id', ids).pluck('status');
  expect(statuses.sort()).toEqual(['draft', 'posted']);
}, 60_000);
