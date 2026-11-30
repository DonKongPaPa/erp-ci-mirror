// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createEmployee, get, jsonOf, makeRoleUser, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-092 服务端：一台一码、扫码定位、报工挂接、入库扫码、追溯分段与回滚。
 * 全部断言在真 Postgres 上跑；人员、物料、仓库与单号一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
type Conn = Parameters<typeof createEmployee>[0];
const PASSWORD = 'R092-pu-api-123!';

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<TestSession> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

async function seedBom(connection: Conn, productId: string): Promise<void> {
  await connection.query.insertInto('boms').values({
    id: randomUUID(), docNo: `BOM-${unique('R')}`, version: '1.0', productId,
    isDefault: false, effectiveFrom: '2026-01-01', effectiveTo: null, status: 'active',
    remark: '', createdById: 'r092-api-test', createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
}

async function seedRoute(
  connection: Conn,
  productId: string,
  operationIds: readonly string[],
): Promise<string> {
  const routeId = randomUUID();
  await connection.query.insertInto('process_routes').values({
    id: routeId, docNo: `GY-${unique('R')}`, name: '编造的工艺路线', productId,
    active: true, createdById: 'r092-api-test', createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
  for (const [index, operationId] of operationIds.entries()) {
    await connection.query.insertInto('operations').values({
      id: operationId, code: `OP-${unique('R')}`, name: `编造的工序${index + 1}`,
      sortOrder: index + 1, displayStatus: 'active', active: true,
      createdById: 'r092-api-test', createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }).execute();
    await connection.query.insertInto('process_route_steps').values({
      id: randomUUID(), routeId, operationId, stepNo: index + 1, note: null,
    }).execute();
  }
  return routeId;
}

async function seedShift(connection: Conn): Promise<string> {
  const id = `shift-${randomUUID().slice(0, 8)}`;
  await connection.query.insertInto('shifts').values({
    id, title: '编造的班次', startMinute: 480, endMinute: 1080,
    active: true, sortOrder: 0, createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  return id;
}

interface WorkOrderFixture {
  readonly productId: string;
  readonly workOrderId: string;
  readonly operations: readonly Row[];
}

async function newWorkOrder(
  admin: TestSession,
  connection: Conn,
  planQty: number,
  operationCount = 1,
): Promise<WorkOrderFixture> {
  // 库存单据校验物料必须在 items 表里：产品也建成真物料，入库行才过 assertItemsActive。
  const unit = await admin.fetch('/units', write({
    code: unique('U'), name: '编造的单位', decimals: 0,
  }));
  expect(unit.status, `建单位失败：${await unit.clone().text()}`).toBe(201);
  const unitCode = String((await jsonOf(unit)).code);
  const item = await admin.fetch('/items', write({
    name: `编造的产品${unique('N')}`, itemType: 'product', unitCode,
  }));
  expect(item.status, `建产品失败：${await item.clone().text()}`).toBe(201);
  const productId = String((await jsonOf(item)).id);
  const operationIds = Array.from({ length: operationCount }, () => randomUUID());
  await seedBom(connection, productId);
  const routeId = await seedRoute(connection, productId, operationIds);
  const created = await admin.fetch('/work-orders', write({
    productId, planQty, processRouteId: routeId,
    operations: operationIds.map((operationId) => ({ operationId, planQty })),
  }));
  expect(created.status, `建工单失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  return {
    productId,
    workOrderId: String(body.id),
    operations: body.operations as Row[],
  };
}

async function online(shop: TestSession, workOrderId: string): Promise<void> {
  const response = await shop.fetch(`/work-orders/${workOrderId}/online`, write());
  expect(response.status, `上线失败：${await response.clone().text()}`).toBe(200);
}

async function generate(
  session: TestSession,
  workOrderId: string,
  qty: number,
): Promise<Response> {
  return await session.fetch(`/work-orders/${workOrderId}/product-units`, write({ qty }));
}

async function codesOf(
  session: TestSession,
  workOrderId: string,
): Promise<Row[]> {
  const response = await session.fetch(
    `/product-units?workOrderId=${encodeURIComponent(workOrderId)}&pageSize=100`, get());
  expect(response.status, `查码失败：${await response.clone().text()}`).toBe(200);
  return (await jsonOf(response)).items as Row[];
}

/**
 * #369 之后报工有 employeeUserId 必须等于会话用户的规则；夹具用管理员（unrestricted）
 * 报工才能把编造的报工人 id 写进报工行，车间会话只用于上线工单。
 */
async function report(
  shop: TestSession,
  op: Row,
  shiftId: string,
  employeeUserId: string,
  goodQty: number,
  code?: string,
): Promise<string> {
  const created = await shop.fetch('/work-reports', write({
    workOrderOperationId: String(op.id), shiftId, employeeUserId, goodQty, badQty: 0,
    ...(code === undefined ? {} : { productUnitCode: code }),
  }));
  expect(created.status, `报工失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);
  const posted = await shop.fetch(`/work-reports/${id}/post`, write());
  expect(posted.status, `过账失败：${await posted.clone().text()}`).toBe(200);
  return id;
}

async function createWarehouse(session: TestSession): Promise<string> {
  const created = await session.fetch('/warehouses', write({
    code: unique('WH'), name: '编造的成品仓',
  }));
  expect(created.status, `建仓失败：${await created.clone().text()}`).toBe(201);
  return String((await jsonOf(created)).id);
}

async function receipt(
  warehouse: TestSession,
  body: {
    workOrderId: string;
    productUnitCodes: readonly string[];
    warehouseId: string;
    itemId: string;
    qty: number;
    batchNo: string;
  },
): Promise<Response> {
  const doc = {
    docType: 'in', reason: 'production_receipt', remark: 'R092 编造的完工入库',
    workOrderId: body.workOrderId,
    productUnitCodes: [...body.productUnitCodes],
    lines: [{
      itemId: body.itemId, warehouseId: body.warehouseId, qty: body.qty,
      batchNo: body.batchNo, productionDate: null, expiryDate: null, note: null,
    }],
  };
  return await warehouse.fetch('/stock-docs', write(doc));
}

test('R-092: 生成不超计划、一台一码、并发与重复发号', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r092planner', 'planning');
  const fixture = await newWorkOrder(admin, connection, 100);

  const first = await generate(planner, fixture.workOrderId, 60);
  expect(first.status, `首次生成失败：${await first.clone().text()}`).toBe(201);
  expect(((await jsonOf(first)).codes as string[])).toHaveLength(60);
  const second = await generate(planner, fixture.workOrderId, 40);
  expect(second.status, `二次生成失败：${await second.clone().text()}`).toBe(201);
  const over = await generate(planner, fixture.workOrderId, 1);
  expect(over.status).toBe(422);
  expect((await jsonOf(over)).error?.reason).toBe('UNIT_EXCEED_PLAN');
  const all = await codesOf(admin, fixture.workOrderId);
  expect(all).toHaveLength(100);
  const codes = all.map((row) => String(row.unitCode));
  expect(new Set(codes).size).toBe(100);
  expect(codes.every((code) => code.startsWith('SN'))).toBe(true);

  // 两个人同时各要 60：同一事务里重查计划余额，只有一次拿得到行锁。
  const parallel = await newWorkOrder(admin, connection, 100);
  const raced = await Promise.all([
    generate(planner, parallel.workOrderId, 60),
    generate(planner, parallel.workOrderId, 60),
  ]);
  expect(raced.map((response) => response.status).sort()).toEqual([201, 422]);
  expect(raced.find((response) => response.status === 422)).toBeDefined();
  expect((await jsonOf(raced.find((response) => response.status === 422)!)).error?.reason)
    .toBe('UNIT_EXCEED_PLAN');
  expect(await codesOf(admin, parallel.workOrderId)).toHaveLength(60);

  // 重复发号：手工占用发号器的下一号，撞唯一索引时回 UNIT_CODE_DUPLICATE。
  // 占用行在 finally 里删掉，不污染同文件后续用例的共享库。
  const duplicate = await newWorkOrder(admin, connection, 2);
  const knex = await connection.client<Knex>();
  const seq = await knex('code_sequences')
    .select('last_no').where({ prefix: 'SN', period: '' }).first<{ last_no: number | string }>();
  const occupied = `SN-${String(Number(seq?.last_no ?? 0) + 1).padStart(4, '0')}`;
  const now = new Date().toISOString();
  await knex('product_units').insert({
    id: randomUUID(), unit_code: occupied, item_id: randomUUID(),
    work_order_id: duplicate.workOrderId, status: 'generated',
    created_by_id: 'r092-api-test', created_at: now, updated_at: now,
  });
  try {
    const clashed = await generate(planner, duplicate.workOrderId, 1);
    expect(clashed.status).toBe(422);
    expect((await jsonOf(clashed)).error?.reason).toBe('UNIT_CODE_DUPLICATE');
  } finally {
    await knex('product_units').where({ unit_code: occupied }).delete();
  }
});

test('R-092: 扫码定位只回所需列，未知码 404、作废码 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r092lookupplan', 'planning');
  const shop = await makeUser(admin, testApp, 'r092lookupshop', 'production');
  const fixture = await newWorkOrder(admin, connection, 5, 3);
  await online(shop, fixture.workOrderId);
  const generatedResponse = await generate(planner, fixture.workOrderId, 2);
  expect(generatedResponse.status, `生成失败：${await generatedResponse.clone().text()}`).toBe(201);
  const generated = await jsonOf(generatedResponse);
  const code = String((generated.codes as string[])[0]);

  const found = await shop.fetch(`/product-units/lookup?code=${encodeURIComponent(code)}`, get());
  expect(found.status, `定位失败：${await found.clone().text()}`).toBe(200);
  const body = await jsonOf(found);
  expect(Object.keys(body).sort()).toEqual(['operations', 'status', 'unitCode', 'workOrderId', 'workOrderNo']);
  expect(body.status).toBe('generated');
  const operations = body.operations as Row[];
  expect(operations.map((op) => Number(op.stepNo))).toEqual([1, 2, 3]);
  expect(Object.keys(operations[0]!).sort()).toEqual([
    'operationName', 'status', 'stepNo', 'workOrderOperationId',
  ]);
  expect(String(operations[0]!.operationName)).toContain('编造的工序');
  const text = JSON.stringify(body);
  expect(text).not.toMatch(/email|mobile|phone|customer|amount|price|employee/u);

  const missing = await shop.fetch('/product-units/lookup?code=SN-NOT-EXIST-R092', get());
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('UNIT_NOT_FOUND');

  const voided = await planner.fetch(`/product-units/${(await codesOf(admin, fixture.workOrderId))[1]!.id}/void`, write({ reason: 'R080 录错了重复单' }));
  expect(voided.status, `作废失败：${await voided.clone().text()}`).toBe(200);
  const voidCode = String((await jsonOf(voided)).unitCode);
  const afterVoid = await shop.fetch(`/product-units/lookup?code=${encodeURIComponent(voidCode)}`, get());
  expect(afterVoid.status).toBe(422);
  expect((await jsonOf(afterVoid)).error?.reason).toBe('UNIT_STATE_INVALID');
});

test('R-092: 报工草稿不回写码，过账才回写四列；跨工单的码 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r092reportplan', 'planning');
  const shop = await makeUser(admin, testApp, 'r092reportshop', 'production');
  const fixture = await newWorkOrder(admin, connection, 10);
  const other = await newWorkOrder(admin, connection, 10);
  await online(shop, fixture.workOrderId);
  await online(shop, other.workOrderId);
  const shiftId = await seedShift(connection);
  const employeeUserId = randomUUID();
  await createEmployee(connection, employeeUserId);

  const code = String(((await jsonOf(await generate(planner, fixture.workOrderId, 1))).codes as string[])[0]);
  const draft = await admin.fetch('/work-reports', write({
    workOrderOperationId: String(fixture.operations[0]!.id), shiftId, employeeUserId,
    goodQty: 1, badQty: 0, productUnitCode: code,
  }));
  expect(draft.status, `建草稿失败：${await draft.clone().text()}`).toBe(201);
  const reportId = String((await jsonOf(draft)).id);
  const duringDraft = (await codesOf(admin, fixture.workOrderId))[0]!;
  expect(duringDraft.status).toBe('generated');
  expect(duringDraft.reportId).toBeNull();

  const posted = await shop.fetch(`/work-reports/${reportId}/post`, write());
  expect(posted.status, `过账失败：${await posted.clone().text()}`).toBe(200);
  const afterPost = (await codesOf(admin, fixture.workOrderId))[0]!;
  expect(afterPost.status).toBe('reported');
  expect(afterPost.reportId).toBe(reportId);
  expect(String(afterPost.reportedAt)).toBeTruthy();
  expect(afterPost.employee).toEqual({ userId: employeeUserId, name: '' });
  expect(Object.keys(afterPost.employee as Row).sort()).toEqual(['name', 'userId']);

  const cross = await admin.fetch('/work-reports', write({
    workOrderOperationId: String(other.operations[0]!.id), shiftId, employeeUserId,
    goodQty: 1, badQty: 0, productUnitCode: code,
  }));
  expect(cross.status).toBe(422);
  expect((await jsonOf(cross)).error?.reason).toBe('UNIT_WORK_ORDER_MISMATCH');
});

test('R-092: 入库扫码正反例与失败回滚（码与入库单同事务）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r092recvplan', 'planning');
  const shop = await makeUser(admin, testApp, 'r092recvshop', 'production');
  const warehouse = await makeUser(admin, testApp, 'r092recvwh', 'warehouse');
  const shiftId = await seedShift(connection);
  const employeeUserId = randomUUID();
  await createEmployee(connection, employeeUserId);
  // 建仓要 warehouseManage，仓管角色没有这项；测试夹具用管理员建仓，仓管只做入库扫码。
  const warehouseId = await createWarehouse(admin);

  // 末道工序良品 10、已入 0：扫 3 个 reported 码入 3 台。
  const good = await newWorkOrder(admin, connection, 10);
  await online(shop, good.workOrderId);
  const goodCodes = (await jsonOf(await generate(planner, good.workOrderId, 3))).codes as string[];
  for (const code of goodCodes) {
    await report(admin, good.operations[0]!, shiftId, employeeUserId, 1, code);
  }
  const ok = await receipt(warehouse, {
    workOrderId: good.workOrderId, productUnitCodes: goodCodes.slice(0, 2),
    warehouseId, itemId: good.productId, qty: 2, batchNo: 'RK-R092-0001',
  });
  expect(ok.status, `入库失败：${await ok.clone().text()}`).toBe(201);
  const receiptDocId = String((await jsonOf(ok)).id);
  const received = (await codesOf(admin, good.workOrderId)).filter(
    (row) => goodCodes.includes(String(row.unitCode)));
  expect(received).toHaveLength(3);
  const bound = received.filter((row) => row.status === 'received');
  expect(bound).toHaveLength(2);
  expect(bound.every((row) => row.batchNo === 'RK-R092-0001')).toBe(true);
  expect(bound.every((row) => row.receiptStockDocId === receiptDocId)).toBe(true);

  // 良品上限：另一个工单的两个码都已报工，把末道工序良品压到 1，扫 2 台只剩 1 的额度。
  const capFixture = await newWorkOrder(admin, connection, 10);
  await online(shop, capFixture.workOrderId);
  const capCodes = (await jsonOf(await generate(planner, capFixture.workOrderId, 2))).codes as string[];
  for (const code of capCodes) {
    await report(admin, capFixture.operations[0]!, shiftId, employeeUserId, 1, code);
  }
  const knex = await connection.client<Knex>();
  await knex('work_order_operations').where({ id: capFixture.operations[0]!.id })
    .update({ good_qty: 1 });
  const exceed = await receipt(warehouse, {
    workOrderId: capFixture.workOrderId, productUnitCodes: capCodes,
    warehouseId, itemId: capFixture.productId, qty: 2, batchNo: 'RK-R092-0002',
  });
  expect(exceed.status).toBe(422);
  expect((await jsonOf(exceed)).error?.reason).toBe('RECEIPT_EXCEED_GOOD');

  // 扫 5 个码却填 10 台，以及重复扫已入过的码。
  const mismatchFixture = await newWorkOrder(admin, connection, 10);
  await online(shop, mismatchFixture.workOrderId);
  const mismatchCodes = (await jsonOf(await generate(planner, mismatchFixture.workOrderId, 5))).codes as string[];
  for (const code of mismatchCodes) {
    await report(admin, mismatchFixture.operations[0]!, shiftId, employeeUserId, 2, code);
  }
  const mismatch = await receipt(warehouse, {
    workOrderId: mismatchFixture.workOrderId, productUnitCodes: mismatchCodes,
    warehouseId, itemId: mismatchFixture.productId, qty: 10, batchNo: 'RK-R092-0003',
  });
  expect(mismatch.status).toBe(422);
  expect((await jsonOf(mismatch)).error?.reason).toBe('UNIT_QTY_MISMATCH');

  const first = await receipt(warehouse, {
    workOrderId: mismatchFixture.workOrderId, productUnitCodes: mismatchCodes.slice(0, 3),
    warehouseId, itemId: mismatchFixture.productId, qty: 3, batchNo: 'RK-R092-0004',
  });
  expect(first.status, `入库失败：${await first.clone().text()}`).toBe(201);
  const again = await receipt(warehouse, {
    workOrderId: mismatchFixture.workOrderId, productUnitCodes: [mismatchCodes[0]!],
    warehouseId, itemId: mismatchFixture.productId, qty: 1, batchNo: 'RK-R092-0005',
  });
  expect(again.status).toBe(422);
  expect((await jsonOf(again)).error?.reason).toBe('UNIT_ALREADY_RECEIVED');

  // 别的工单的码。
  const crossFixture = await newWorkOrder(admin, connection, 10);
  await online(shop, crossFixture.workOrderId);
  const crossCode = String(((await jsonOf(await generate(planner, crossFixture.workOrderId, 1))).codes as string[])[0]);
  await report(admin, crossFixture.operations[0]!, shiftId, employeeUserId, 1, crossCode);
  const wrongOrder = await receipt(warehouse, {
    workOrderId: mismatchFixture.workOrderId, productUnitCodes: [crossCode],
    warehouseId, itemId: mismatchFixture.productId, qty: 1, batchNo: 'RK-R092-0006',
  });
  expect(wrongOrder.status).toBe(422);
  expect((await jsonOf(wrongOrder)).error?.reason).toBe('UNIT_WORK_ORDER_MISMATCH');

  // 回滚：第一个码先写 received，第二个码不属于本工单 → 整单回滚，两个码都还是 reported。
  const rollbackFixture = await newWorkOrder(admin, connection, 10);
  await online(shop, rollbackFixture.workOrderId);
  const rollbackCodes = (await jsonOf(await generate(planner, rollbackFixture.workOrderId, 2))).codes as string[];
  for (const code of rollbackCodes) {
    await report(admin, rollbackFixture.operations[0]!, shiftId, employeeUserId, 1, code);
  }
  const beforeDocs = Number((await jsonOf(await warehouse.fetch('/stock-docs?pageSize=100', get()))).total);
  const rollback = await receipt(warehouse, {
    workOrderId: rollbackFixture.workOrderId,
    productUnitCodes: [rollbackCodes[0]!, crossCode],
    warehouseId, itemId: rollbackFixture.productId, qty: 2, batchNo: 'RK-R092-0007',
  });
  expect(rollback.status).toBe(422);
  expect((await jsonOf(rollback)).error?.reason).toBe('UNIT_WORK_ORDER_MISMATCH');
  const afterRollback = (await codesOf(admin, rollbackFixture.workOrderId))
    .filter((row) => rollbackCodes.includes(String(row.unitCode)));
  expect(afterRollback.map((row) => row.status)).toEqual(['reported', 'reported']);
  expect(Number((await jsonOf(await warehouse.fetch('/stock-docs?pageSize=100', get()))).total))
    .toBe(beforeDocs);
});

test('R-092: 同一码被两个入库请求同时扫，只有一次成功', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r092raceplan', 'planning');
  const shop = await makeUser(admin, testApp, 'r092raceshop', 'production');
  const warehouse = await makeUser(admin, testApp, 'r092racewh', 'warehouse');
  const shiftId = await seedShift(connection);
  const employeeUserId = randomUUID();
  await createEmployee(connection, employeeUserId);
  // 建仓要 warehouseManage，仓管角色没有这项；测试夹具用管理员建仓，仓管只做入库扫码。
  const warehouseId = await createWarehouse(admin);

  const fixture = await newWorkOrder(admin, connection, 10);
  await online(shop, fixture.workOrderId);
  const code = String(((await jsonOf(await generate(planner, fixture.workOrderId, 2))).codes as string[])[0]);
  await report(admin, fixture.operations[0]!, shiftId, employeeUserId, 1, code);

  const body = {
    workOrderId: fixture.workOrderId, productUnitCodes: [code],
    warehouseId, itemId: fixture.productId, qty: 1, batchNo: 'RK-R092-RACE',
  };
  const raced = await Promise.all([
    receipt(warehouse, body),
    receipt(warehouse, body),
  ]);
  expect(raced.map((response) => response.status).sort()).toEqual([201, 422]);
  const failed = raced.find((response) => response.status === 422)!;
  expect((await jsonOf(failed)).error?.reason).toBe('UNIT_ALREADY_RECEIVED');
  const bound = (await codesOf(admin, fixture.workOrderId)).filter(
    (row) => row.unitCode === code);
  expect(bound).toHaveLength(1);
  expect(bound[0]!.status).toBe('received');
});

test('R-092: 追溯四问、跨班次两条报工、边界无客户字段', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r092traceplan', 'planning');
  const shop = await makeUser(admin, testApp, 'r092traceshop', 'production');
  const warehouse = await makeUser(admin, testApp, 'r092tracewh', 'warehouse');
  const shiftA = await seedShift(connection);
  const employeeA = randomUUID();
  const employeeB = randomUUID();
  await createEmployee(connection, employeeA);
  await createEmployee(connection, employeeB);
  // 建仓要 warehouseManage，仓管角色没有这项；测试夹具用管理员建仓，仓管只做入库扫码。
  const warehouseId = await createWarehouse(admin);

  const fixture = await newWorkOrder(admin, connection, 10);
  await online(shop, fixture.workOrderId);
  const code = String(((await jsonOf(await generate(planner, fixture.workOrderId, 1))).codes as string[])[0]);
  await report(admin, fixture.operations[0]!, shiftA, employeeA, 5, code);
  await report(admin, fixture.operations[0]!, shiftA, employeeB, 5);

  // 按工单领料出库单：当前库存来源枚举只有采购/销售，工单关联按 W3-0 约定的
  // source_type/source_id 直接落在真库，追溯读这一列；服务端不开放新枚举。
  const knex = await connection.client<Knex>();
  const issueId = randomUUID();
  const now = new Date().toISOString();
  await knex('stock_docs').insert({
    id: issueId, doc_no: `CK-${unique('R')}`, doc_type: 'out', reason: 'internal_use',
    source_type: 'work_order', source_id: fixture.workOrderId,
    created_by_id: 'r092-api-test', created_at: now, updated_at: now,
  });
  await knex('stock_doc_lines').insert({
    id: randomUUID(), doc_id: issueId, item_id: randomUUID(), warehouse_id: warehouseId,
    batch_no: 'CL-R092-0001', qty: 2,
  });

  const receiptResponse = await receipt(warehouse, {
    workOrderId: fixture.workOrderId, productUnitCodes: [code],
    warehouseId, itemId: fixture.productId, qty: 1, batchNo: 'RK-R092-TRACE',
  });
  expect(receiptResponse.status).toBe(201);

  const trace = await admin.fetch(`/product-units/${encodeURIComponent(code)}/trace`, get());
  expect(trace.status, `追溯失败：${await trace.clone().text()}`).toBe(200);
  const body = await jsonOf(trace);
  expect(body.unitCode).toBe(code);
  expect(Object.keys(body).sort()).toEqual(['batches', 'receipt', 'reports', 'unitCode', 'workOrder']);
  expect((body.workOrder as Row).docNo).toBeTruthy();
  const reports = body.reports as Row[];
  expect(reports).toHaveLength(2);
  expect(reports.every((row) => Object.keys(row.employee as Row).sort().join(',') === 'name,userId')).toBe(true);
  expect(reports.map((row) => row.shiftId)).toContain(shiftA);
  expect((body.batches as string[])).toEqual(['CL-R092-0001']);
  expect((body.receipt as Row).batchNo).toBe('RK-R092-TRACE');
  const text = JSON.stringify(body);
  expect(text).not.toMatch(/customer|shipping|email|mobile|phone/u);
});

test('R-092: 无领料记录时 batches 是空数组；作废码不能再报工或入库', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r092voidplan', 'planning');
  const shop = await makeUser(admin, testApp, 'r092voidshop', 'production');
  const warehouse = await makeUser(admin, testApp, 'r092voidwh', 'warehouse');
  const shiftId = await seedShift(connection);
  const employeeUserId = randomUUID();
  await createEmployee(connection, employeeUserId);
  // 建仓要 warehouseManage，仓管角色没有这项；测试夹具用管理员建仓，仓管只做入库扫码。
  const warehouseId = await createWarehouse(admin);

  const fixture = await newWorkOrder(admin, connection, 10);
  await online(shop, fixture.workOrderId);
  const code = String(((await jsonOf(await generate(planner, fixture.workOrderId, 1))).codes as string[])[0]);

  const emptyTrace = await admin.fetch(`/product-units/${encodeURIComponent(code)}/trace`, get());
  expect(emptyTrace.status).toBe(200);
  expect((await jsonOf(emptyTrace)).batches).toEqual([]);

  const voided = await planner.fetch(
    `/product-units/${(await codesOf(admin, fixture.workOrderId))[0]!.id}/void`, write({ reason: 'R080 录错了重复单' }));
  expect(voided.status).toBe(200);
  const reportWithVoid = await admin.fetch('/work-reports', write({
    workOrderOperationId: String(fixture.operations[0]!.id), shiftId, employeeUserId,
    goodQty: 1, badQty: 0, productUnitCode: code,
  }));
  expect(reportWithVoid.status).toBe(422);
  expect((await jsonOf(reportWithVoid)).error?.reason).toBe('UNIT_STATE_INVALID');
  const receiveVoid = await receipt(warehouse, {
    workOrderId: fixture.workOrderId, productUnitCodes: [code],
    warehouseId, itemId: fixture.productId, qty: 1, batchNo: 'RK-R092-VOID',
  });
  expect(receiveVoid.status).toBe(422);
  expect((await jsonOf(receiveVoid)).error?.reason).toBe('UNIT_STATE_INVALID');
  const secondVoid = await planner.fetch(
    `/product-units/${(await codesOf(admin, fixture.workOrderId))[0]!.id}/void`, write());
  expect(secondVoid.status).toBe(422);
  expect((await jsonOf(secondVoid)).error?.reason).toBe('UNIT_STATE_INVALID');
  expect([404, 405]).toContain((await admin.fetch(
    `/product-units/${(await codesOf(admin, fixture.workOrderId))[0]!.id}`,
    { method: 'DELETE', headers: { origin: 'http://localhost' } })).status);
});

test('R-006: 按原料批次反查成品，只回工单级五列；没有领料回空数组', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r006batchplan', 'planning');
  const shop = await makeUser(admin, testApp, 'r006batchshop', 'production');
  // 反查端点的门槛是两张既有单据的读动作，不新授予任何人；夹具显式拿这两项。
  const reader = await makeRoleUser(admin, testApp, 'r006batchreader', [
    { resource: { type: 'composite', id: 'workOrders' }, actions: [{ action: 'view' }] },
    { resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'stockView' }] },
  ]);
  const first = await newWorkOrder(admin, connection, 3);
  const second = await newWorkOrder(admin, connection, 2);
  await online(shop, first.workOrderId);
  await online(shop, second.workOrderId);
  const firstCodes = (await jsonOf(await generate(planner, first.workOrderId, 2))).codes as string[];
  const secondCodes = (await jsonOf(await generate(planner, second.workOrderId, 1))).codes as string[];
  expect(firstCodes).toHaveLength(2);
  expect(secondCodes).toHaveLength(1);

  const itemId = randomUUID();
  const batchNo = `CL-R006-${unique('R')}`;
  const knex = await connection.client<Knex>();
  const now = new Date().toISOString();
  // 一批料 → 两张工单各领一次 → 两张工单下的全部成品。领料按工单记，不按单台记。
  for (const workOrderId of [first.workOrderId, second.workOrderId]) {
    const issueId = randomUUID();
    await knex('stock_docs').insert({
      id: issueId, doc_no: `CK-${unique('R')}`, doc_type: 'out', reason: 'internal_use',
      source_type: 'work_order', source_id: workOrderId,
      created_by_id: 'r006-api-test', created_at: now, updated_at: now,
    });
    await knex('stock_doc_lines').insert({
      id: randomUUID(), doc_id: issueId, item_id: itemId, warehouse_id: randomUUID(),
      batch_no: batchNo, qty: 2,
    });
  }
  // 成品自己的入库批次与领料批次是两回事：反查只回码表自己那一列。
  await knex('product_units').where({ unit_code: firstCodes[0] })
    .update({ batch_no: 'RK-R006-0001' });

  const query = `itemId=${encodeURIComponent(itemId)}&batchNo=${encodeURIComponent(batchNo)}`;
  const response = await reader.session.fetch(
    `/product-units/trace-by-batch?${query}&page=1&pageSize=20`, get());
  expect(response.status, `反查失败：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  expect(Object.keys(body).sort()).toEqual(['items', 'page', 'pageSize', 'total']);
  expect(body.total).toBe(3);
  const items = body.items as Row[];
  expect(items).toHaveLength(3);
  expect(items.map((row) => row.unitCode).sort()).toEqual([...firstCodes, ...secondCodes].sort());
  for (const row of items) {
    expect(Object.keys(row).sort()).toEqual([
      'batchNo', 'status', 'unitCode', 'workOrderId', 'workOrderNo',
    ]);
    expect(row.status).toBe('generated');
    expect(row.workOrderNo).toBeTruthy();
    expect(row.batchNo === null || row.batchNo === 'RK-R006-0001').toBe(true);
    expect(JSON.stringify(row)).not.toMatch(/email|employee|customer|qty|amount/u);
  }
  expect(items.filter((row) => row.batchNo === 'RK-R006-0001')).toHaveLength(1);
  const byWorkOrder = new Map<string, string[]>();
  for (const row of items) {
    const codes = byWorkOrder.get(String(row.workOrderId)) ?? [];
    codes.push(String(row.unitCode));
    byWorkOrder.set(String(row.workOrderId), codes);
  }
  expect(byWorkOrder.get(first.workOrderId)?.sort()).toEqual([...firstCodes].sort());
  expect(byWorkOrder.get(second.workOrderId)).toEqual(secondCodes);

  const wrongBatch = await reader.session.fetch(
    `/product-units/trace-by-batch?itemId=${encodeURIComponent(itemId)}&batchNo=CL-R006-NO-SUCH&page=1&pageSize=20`,
    get());
  expect(wrongBatch.status).toBe(200);
  expect(await jsonOf(wrongBatch)).toMatchObject({ items: [], total: 0 });
  const wrongItem = await reader.session.fetch(
    `/product-units/trace-by-batch?itemId=${randomUUID()}&batchNo=${encodeURIComponent(batchNo)}&page=1&pageSize=20`,
    get());
  expect(wrongItem.status).toBe(200);
  expect((await jsonOf(wrongItem)).items).toEqual([]);
});
