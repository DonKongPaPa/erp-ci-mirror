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
import { createEmployee, get, jsonOf, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  productionMaterialsToken,
  type ProductionMaterialsReader,
} from '../../server/providers/production-materials.js';

/**
 * R-020 复刻波 3 加片三：领料资格、超领标耗、退料对应行、作废占用/冲回、
 * 改草稿重查、完工入库只认末道工序良品与窄读。全部断言在真 Postgres 上跑。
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

async function seedBom(
  connection: { query: { insertInto(table: string): { values(value: Row): { execute(): Promise<unknown> } } } },
  productId: string,
  materialId: string,
  qty = 10,
): Promise<string> {
  const id = randomUUID();
  await connection.query.insertInto('boms').values({
    id,
    docNo: `BOM-${unique('R')}`,
    version: '1.0',
    productId,
    isDefault: true,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    status: 'active',
    remark: '',
    createdById: 'r020-materials-test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
  await connection.query.insertInto('bomLines').values({
    id: randomUUID(), bomId: id, lineNo: 1, itemId: materialId,
    qty, lossRate: 0, childBomId: null, note: null,
  }).execute();
  return id;
}

async function seedDepartment(
  connection: { query: { insertInto(table: string): { values(value: Row): { execute(): Promise<unknown> } } } },
): Promise<string> {
  const id = randomUUID();
  await connection.query.insertInto('departments').values({
    id, title: '编造的生产部门', active: true, sortOrder: 0,
    createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  return id;
}

async function makeWarehouse(admin: TestSession): Promise<string> {
  const response = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '编造的领料仓',
  }));
  expect(response.status, `建仓失败：${await response.clone().text()}`).toBe(201);
  return String((await jsonOf(response)).id);
}

/** 用 R-020 既有入库端点造真实存量与流水，不用手写 SQL 绕开服务。 */
async function seedStock(
  admin: TestSession,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<void> {
  const created = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId, warehouseId, qty }],
  }));
  expect(created.status, `建入库单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await admin.fetch(`/stock-docs/${id}/post`, write())).status).toBe(200);
}

/** 通过内部生产单下达工单再上线：工单带着生产部门与在职领用人，可过 internal_use。 */
async function makeOnlineWorkOrder(
  admin: TestSession,
  connection: Parameters<typeof createEmployee>[0],
  productId: string,
): Promise<{ workOrderId: string; departmentId: string; productionUserId: string }> {
  const departmentId = await seedDepartment(connection);
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const created = await admin.fetch('/internal-production-orders', write({
    productionDepartmentId: departmentId,
    productionUserId,
    lines: [{ section: 'product', itemId: productId, plannedQty: 100, note: null }],
  }));
  expect(created.status, `建生产单失败：${await created.clone().text()}`).toBe(201);
  const orderId = String((await jsonOf(created)).id);
  const issued = await admin.fetch(`/internal-production-orders/${orderId}/issue`, write());
  expect(issued.status, `下达失败：${await issued.clone().text()}`).toBe(200);
  const workOrderId = ((await jsonOf(issued)).workOrderIds as string[])[0]!;
  // R-155 S2 起 0 工序工单不能上线，夹具先补一道工序再上线。
  await connection.query.insertInto('work_order_operations').values({
    id: randomUUID(), workOrderId, operationId: randomUUID(), stepNo: 0, planQty: 100,
    status: 'issued',
  }).execute();
  expect((await admin.fetch(`/work-orders/${workOrderId}/online`, write())).status).toBe(200);
  return { workOrderId, departmentId, productionUserId };
}

async function createIssue(
  admin: TestSession,
  workOrderId: string,
  warehouseId: string,
  itemId: string,
  qty: number,
  plannedQty?: number,
): Promise<Row> {
  const response = await admin.fetch('/production-issues', write({
    workOrderId,
    warehouseId,
    lines: [{ itemId, qty, ...(plannedQty === undefined ? {} : { plannedQty }) }],
  }));
  expect(response.status, `建领料单失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

test('R-020 加片三：建单按锁版 BOM 带计划量；issued 被拒；超领不拦只标超耗且不冲减缺料', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = await createItem(connection);
  const materialId = await createItem(connection);
  await seedBom(connection, productId, materialId, 10);
  const warehouseId = await makeWarehouse(admin);
  const { workOrderId } = await makeOnlineWorkOrder(admin, connection, productId);

  // R-155 S3（R12Q-08 默认「乘」）：计划消耗量 = BOM 单耗 10 × 工单计划数 100。
  const first = await createIssue(admin, workOrderId, warehouseId, materialId, 6);
  expect((first.lines as Row[])[0]?.plannedQty).toBe(1000);
  expect((first.lines as Row[])[0]?.overIssued).toBe(false);
  expect(Object.keys(((first.lines as Row[])[0] as Row).item as Row).sort()).toEqual(
    ['code', 'id', 'name', 'spec', 'unitCode'],
  );
  // 累计 6 + 995 = 1001 > 1000：服务端不拦，只标记超耗。
  const second = await createIssue(admin, workOrderId, warehouseId, materialId, 995);
  expect((second.lines as Row[])[0]?.overIssued).toBe(true);

  const explode = await admin.fetch(`/boms/explode?productId=${productId}&asOf=2026-03-01&levels=1`);
  expect(explode.status).toBe(200);
  const totals = ((await jsonOf(explode)).totals as Row[]).find((row) => row.itemId === materialId);
  expect(totals?.qty, '缺料查询仍按单耗 10 展开，不按实领 1001').toBe(10);

  const bad = await admin.fetch('/production-issues', write({
    workOrderId, warehouseId,
    lines: [{ itemId: materialId, qty: 0 }],
  }));
  expect(bad.status).toBe(422);
  expect((await jsonOf(bad)).error?.reason).toBe('ISSUE_QTY_INVALID');
});

test('R-020 加片三：issued 工单建领料单 422 ISSUE_WORK_ORDER_INVALID', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = await createItem(connection);
  const materialId = await createItem(connection);
  await seedBom(connection, productId, materialId, 10);
  const warehouseId = await makeWarehouse(admin);
  const departmentId = await seedDepartment(connection);
  const userId = randomUUID();
  await createEmployee(connection, userId);
  const internal = await admin.fetch('/internal-production-orders', write({
    productionDepartmentId: departmentId, productionUserId: userId,
    lines: [{ section: 'product', itemId: productId, plannedQty: 100 }],
  }));
  const orderId = String((await jsonOf(internal)).id);
  const issued = await admin.fetch(`/internal-production-orders/${orderId}/issue`, write());
  const workOrderId = ((await jsonOf(issued)).workOrderIds as string[])[0]!;

  const rejected = await admin.fetch('/production-issues', write({
    workOrderId, warehouseId, lines: [{ itemId: materialId, qty: 5 }],
  }));
  expect(rejected.status).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('ISSUE_WORK_ORDER_INVALID');
});

test('R-020 加片三：作废草稿放回占用、现存量与流水不变；已过账作废冲回且不放回占用', async ({
  testApp, connection, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = await createItem(connection);
  const materialId = await createItem(connection);
  await seedBom(connection, productId, materialId, 10);
  const warehouseId = await makeWarehouse(admin);
  await seedStock(admin, materialId, warehouseId, 100);
  const { workOrderId } = await makeOnlineWorkOrder(admin, connection, productId);
  const service = app.container.resolve(productionMaterialsToken) as ProductionMaterialsReader;

  const balanceOf = async (): Promise<number> => {
    const knex = await connection.client<Knex>();
    const row = await knex('stock_balances').where({
      item_id: materialId, warehouse_id: warehouseId, batch_no: '',
    }).first();
    return Number(row?.qty ?? 0);
  };
  const txCount = async (): Promise<number> => {
    const knex = await connection.client<Knex>();
    const row = await knex('stock_transactions').count('* as n').first();
    return Number(row?.n ?? 0);
  };

  const draft = await createIssue(admin, workOrderId, warehouseId, materialId, 5);
  expect(await service.occupiedOf(materialId, warehouseId)).toBe(5);
  expect(await balanceOf()).toBe(100);
  const beforeTx = await txCount();
  expect((await admin.fetch(`/production-issues/${String(draft.id)}/void`, write({ reason: 'R080 录错了重复单' }))).status).toBe(200);
  expect(await service.occupiedOf(materialId, warehouseId), '作废草稿放回占用').toBe(0);
  expect(await balanceOf(), '草稿作废不动现存量').toBe(100);
  expect(await txCount(), '草稿作废不写流水').toBe(beforeTx);

  const posted = await createIssue(admin, workOrderId, warehouseId, materialId, 5);
  expect((await admin.fetch(`/production-issues/${String(posted.id)}/post`, write())).status).toBe(200);
  expect(await balanceOf()).toBe(95);
  expect(await service.occupiedOf(materialId, warehouseId)).toBe(0);
  const knex = await connection.client<Knex>();
  const outDoc = await knex('stock_docs').where({ production_issue_id: String(posted.id) }).first();
  expect(outDoc?.reason).toBe('internal_use');
  expect(outDoc?.source_type).toBe('productionIssue');
  const afterOutTx = await txCount();

  expect((await admin.fetch(`/production-issues/${String(posted.id)}/void`, write({ reason: 'R080 已过账冲回作废' }))).status).toBe(200);
  expect(await balanceOf(), '已过账作废库存加回').toBe(100);
  expect(await txCount(), '已过账作废写反向流水').toBe(afterOutTx + 1);
  expect(await service.occupiedOf(materialId, warehouseId), '已出库不存在占用').toBe(0);
  const reverse = await knex('stock_transactions').orderBy('at', 'desc').first();
  expect(Number(reverse?.qty_delta)).toBe(5);
  const reverseDoc = await knex('stock_docs').where({ production_issue_id: String(posted.id) })
    .where({ reason: 'other_in' }).first();
  expect(reverseDoc?.work_order_id).toBe(workOrderId);
});

test('R-020 加片三：退料必须对应原领料行、不能超未退余额，跨工单与缺行被拒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = await createItem(connection);
  const materialId = await createItem(connection);
  await seedBom(connection, productId, materialId, 10);
  const warehouseId = await makeWarehouse(admin);
  await seedStock(admin, materialId, warehouseId, 100);
  const { workOrderId } = await makeOnlineWorkOrder(admin, connection, productId);
  const issue = await createIssue(admin, workOrderId, warehouseId, materialId, 10);
  expect((await admin.fetch(`/production-issues/${String(issue.id)}/post`, write())).status).toBe(200);
  const issueLineId = String(((issue.lines as Row[])[0] as Row).id);
  const knex = await connection.client<Knex>();

  const first = await admin.fetch('/material-returns', write({
    workOrderId, warehouseId, lines: [{ issueLineId, qty: 4 }],
  }));
  expect(first.status, `建退料单失败：${await first.clone().text()}`).toBe(201);
  const firstId = String((await jsonOf(first)).id);
  expect((await admin.fetch(`/material-returns/${firstId}/post`, write())).status).toBe(200);
  const second = await admin.fetch('/material-returns', write({
    workOrderId, warehouseId, lines: [{ issueLineId, qty: 6 }],
  }));
  expect(second.status).toBe(201);
  const secondId = String((await jsonOf(second)).id);
  expect((await admin.fetch(`/material-returns/${secondId}/post`, write())).status).toBe(200);
  const inDoc = await knex('stock_docs').where({ material_return_id: secondId }).first();
  expect(inDoc?.reason).toBe('other_in');
  const inLine = await knex('stock_doc_lines').where({ doc_id: inDoc!.id }).first();
  expect(inLine?.issue_line_id).toBe(issueLineId);

  const over = await admin.fetch('/material-returns', write({
    workOrderId, warehouseId, lines: [{ issueLineId, qty: 1 }],
  }));
  expect(over.status).toBe(422);
  expect((await jsonOf(over)).error?.reason).toBe('RETURN_EXCEED_ISSUED');

  const missing = await admin.fetch('/material-returns', write({
    workOrderId, warehouseId, lines: [{ qty: 1 }],
  }));
  expect(missing.status).toBe(422);
  expect((await jsonOf(missing)).error?.reason).toBe('RETURN_ISSUE_REQUIRED');

  const otherProduct = await createItem(connection);
  await seedBom(connection, otherProduct, materialId, 10);
  const other = await makeOnlineWorkOrder(admin, connection, otherProduct);
  const otherIssue = await createIssue(admin, other.workOrderId, warehouseId, materialId, 3);
  const otherLineId = String(((otherIssue.lines as Row[])[0] as Row).id);
  const mismatch = await admin.fetch('/material-returns', write({
    workOrderId, warehouseId, lines: [{ issueLineId: otherLineId, qty: 1 }],
  }));
  expect(mismatch.status).toBe(422);
  expect((await jsonOf(mismatch)).error?.reason).toBe('RETURN_ISSUE_MISMATCH');
});

test('R-020 加片三：改草稿重查工单状态并重算占用（5 改 6，关闭后 422）', async ({
  testApp, connection, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = await createItem(connection);
  const materialId = await createItem(connection);
  await seedBom(connection, productId, materialId, 10);
  const warehouseId = await makeWarehouse(admin);
  const { workOrderId } = await makeOnlineWorkOrder(admin, connection, productId);
  const service = app.container.resolve(productionMaterialsToken) as ProductionMaterialsReader;
  const draft = await createIssue(admin, workOrderId, warehouseId, materialId, 5);
  expect(await service.occupiedOf(materialId, warehouseId)).toBe(5);

  const changed = await admin.fetch(`/production-issues/${String(draft.id)}`, write({
    lines: [{ itemId: materialId, qty: 6 }],
  }, 'PATCH'));
  expect(changed.status, `改草稿失败：${await changed.clone().text()}`).toBe(200);
  const changedBody = await jsonOf(changed);
  expect((changedBody.lines as Row[])[0]?.qty).toBe(6);
  // 更新路径同样按工单计划数重算计划消耗量：BOM 单耗 10 × 工单计划数 100。
  expect((changedBody.lines as Row[])[0]?.plannedQty).toBe(1000);
  expect(await service.occupiedOf(materialId, warehouseId), '占用按新行重算').toBe(6);

  const knex = await connection.client<Knex>();
  await knex('work_orders').where({ id: workOrderId }).update({ status: 'closed' });
  const rejected = await admin.fetch(`/production-issues/${String(draft.id)}`, write({
    lines: [{ itemId: materialId, qty: 7 }],
  }, 'PATCH'));
  expect(rejected.status, '关闭的工单不能改草稿').toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('ISSUE_WORK_ORDER_INVALID');
});

test('R-020 加片三：完工入库只入末道工序良品，分批入库与超上限都被拦', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = await createItem(connection);
  const materialId = await createItem(connection);
  await seedBom(connection, productId, materialId, 10);
  const warehouseId = await makeWarehouse(admin);
  const { workOrderId } = await makeOnlineWorkOrder(admin, connection, productId);
  const knex = await connection.client<Knex>();
  for (const step of [1, 2, 3]) {
    await knex('work_order_operations').insert({
      id: randomUUID(), work_order_id: workOrderId, operation_id: randomUUID(),
      // 末道工序另有 50 件不良，绝不能当产成品入库。
      step_no: step, plan_qty: 100, good_qty: 100,
      bad_qty: step === 3 ? 50 : 0,
      reopen_count: 0, status: 'online',
    });
  }

  const options = await admin.fetch('/work-orders/receivable-options', get());
  expect(options.status).toBe(200);
  const option = ((await jsonOf(options)).items as Row[]).find((row) => row.docNo !== undefined);
  expect(option, '窄读至少有一张可入库工单').toBeDefined();
  expect(Object.keys(option!).sort()).toEqual(['docNo', 'product', 'receivableQty']);
  expect(option?.receivableQty, '不良品不能计入可入库良品').toBe(100);
  expect((option?.product as Row).id).toBe(productId);

  const created = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId,
    lines: [{ itemId: productId, warehouseId, qty: 100 }],
  }));
  expect(created.status, `建完工入库失败：${await created.clone().text()}`).toBe(201);
  const doc = await jsonOf(created);
  expect(doc.workOrderId).toBe(workOrderId);
  expect(doc.sourceType).toBe('workOrder');
  // 既有端点对无价格授权者回 null，这里沿用同一视图，不带任何价格数值。
  expect((doc.lines as Row[])[0]?.taxIncludedPrice).toBeNull();
  const docId = String(doc.id);
  expect((await admin.fetch(`/stock-docs/${docId}/post`, write())).status).toBe(200);
  const balance = await knex('stock_balances').where({
    item_id: productId, warehouse_id: warehouseId, batch_no: '',
  }).first();
  expect(Number(balance?.qty)).toBe(100);

  const over = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId,
    lines: [{ itemId: productId, warehouseId, qty: 1 }],
  }));
  expect(over.status, '三道工序各 100 不能当 300 入库').toBe(422);
  expect((await jsonOf(over)).error?.reason).toBe('RECEIPT_EXCEED_GOOD');

  const { workOrderId: emptyWorkOrder } = await makeOnlineWorkOrder(admin, connection, productId);
  await knex('work_order_operations').insert({
    id: randomUUID(), work_order_id: emptyWorkOrder, operation_id: randomUUID(),
    step_no: 1, plan_qty: 100, good_qty: 0, bad_qty: 0,
    reopen_count: 0, status: 'online',
  });
  const noGood = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId: emptyWorkOrder,
    lines: [{ itemId: productId, warehouseId, qty: 1 }],
  }));
  expect(noGood.status).toBe(422);
  expect((await jsonOf(noGood)).error?.reason).toBe('RECEIPT_NO_GOOD');
});
