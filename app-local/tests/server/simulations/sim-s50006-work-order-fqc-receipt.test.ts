// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { expect, it, vi } from 'vitest';

import { createAppTest } from '../../helpers/test-app.js';
import { createItem } from '../../helpers/inventory.js';
import {
  createEmployee,
  createWarehouse,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../../helpers/orders.js';
import { createStandaloneServer } from '../../../server/standalone.js';

/**
 * S-50-006 | 车间班组长 / 操作工 | 末道工序报工后按良品数办完工入库，使成品库存与工单进度一致。
 * 发现见合并请求正文『模拟发现』
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'S50006-sim-123!';
type App = Parameters<typeof signIn>[0];
type Conn = DatabaseConnection;

async function roleUser(
  admin: TestSession, app: App, prefix: string, role: string,
): Promise<{ session: TestSession; id: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的车间姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(created)).data as Row | undefined)?.id ?? '');
  expect(id, '建用户响应应当带 id').not.toBe('');
  return { session: await signIn(app, { username, password: PASSWORD }), id };
}

async function expectStatus(response: Response, status: number): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

interface Fixture {
  readonly shop: TestSession;
  readonly inspector: TestSession;
  readonly keeper: TestSession;
  readonly outsider: TestSession;
  readonly shopUserId: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly workOrderId: string;
  readonly operationId: string;
  readonly shiftId: string;
}

async function fixture(admin: TestSession, app: App, connection: Conn): Promise<Fixture> {
  const shop = await roleUser(admin, app, 's50006shop', 'production');
  await createEmployee(connection, shop.id);
  const inspector = await roleUser(admin, app, 's50006ins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const keeper = await roleUser(admin, app, 's50006keep', 'warehouse');
  const outsider = (await makeRoleUser(admin, app, 's50006out', [])).session;
  const itemId = await createItem(connection);
  const warehouseId = String((await createWarehouse(admin)).id);

  // 直接落一张已下达工单与末道工序，让本片聚焦报工→FQC→入库这条链。
  const knex = await connection.client<Knex>();
  const workOrderId = randomUUID();
  const operationId = randomUUID();
  const now = new Date().toISOString();
  await knex('work_orders').insert({
    id: workOrderId,
    doc_no: `GD-${unique('S50006')}`,
    product_id: itemId,
    plan_qty: 100,
    locked_bom_id: `bom-${workOrderId}`,
    locked_bom_version: '1.0',
    status: 'issued',
    remark: '',
    created_by_id: 's50006-sim',
    created_at: now,
    updated_at: now,
  });
  await knex('work_order_operations').insert({
    id: operationId,
    work_order_id: workOrderId,
    operation_id: `op-${workOrderId}`,
    step_no: 1,
    plan_qty: 100,
    good_qty: 0,
    bad_qty: 0,
    reopen_count: 0,
    status: 'issued',
  });
  const shiftId = `shift-${randomUUID().slice(0, 8)}`;
  await connection.query.insertInto('shifts').values({
    id: shiftId, title: '编造的班次', startMinute: 480, endMinute: 1080,
    active: true, sortOrder: 0, createdAt: now, updatedAt: now,
  }).execute();

  return {
    shop: shop.session,
    inspector: inspector.session,
    keeper: keeper.session,
    outsider,
    shopUserId: shop.id,
    itemId,
    warehouseId,
    workOrderId,
    operationId,
    shiftId,
  };
}

async function reportGood(f: Fixture, goodQty: number): Promise<void> {
  // 夹具里工单是已下达状态，报工前先上线；本片聚焦后续链，不单独断言上线动作。
  await f.shop.fetch(`/work-orders/${f.workOrderId}/online`, write());
  const created = await expectStatus(await f.shop.fetch('/work-reports', write({
    workOrderOperationId: f.operationId,
    shiftId: f.shiftId,
    employeeUserId: f.shopUserId,
    goodQty,
    badQty: 0,
  })), 201);
  expect((await f.shop.fetch(`/work-reports/${String(created.id)}/post`, write())).status).toBe(200);
}

/** FQC 的挂点是已过账的完工入库单：先有一张小量来源单，再对其做检验。 */
async function postedSourceReceipt(f: Fixture): Promise<{ docId: string; lineId: string }> {
  const created = await expectStatus(await f.keeper.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId: f.workOrderId,
    lines: [{ itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '', qty: 1 }],
  })), 201);
  expect((await f.keeper.fetch(`/stock-docs/${String(created.id)}/post`, write())).status).toBe(200);
  const lines = await connectionRows(f, String(created.id));
  return { docId: String(created.id), lineId: lines };
}

async function connectionRows(f: Fixture, docId: string): Promise<string> {
  // 用仓库内的唯一短查询取行 id；不新建共享夹具文件。
  const response = await f.keeper.fetch(`/stock-docs/${docId}`, get());
  const body = await jsonOf(response);
  return String((body.lines as Row[])[0]?.id);
}

async function createFqc(
  f: Fixture, sourceDocId: string, sourceLineId: string,
): Promise<{ id: string; lineId: string }> {
  const created = await expectStatus(await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: sourceDocId,
    verdict: 'pass',
    lines: [{
      itemId: f.itemId,
      sourceLineId,
      inspectionTypeCode: 'full',
      receivedQty: 8,
      inspectionQty: 8,
      qualifiedQty: 7,
      samplingQty: 2,
      samplingQualifiedQty: 2,
    }],
  })), 201);
  const response = await f.inspector.fetch(`/inspections/${String(created.id)}`, get());
  const body = await jsonOf(response);
  return { id: String(created.id), lineId: String((body.lines as Row[])[0]?.id) };
}

async function balanceOf(connection: Conn, itemId: string, warehouseId: string): Promise<number> {
  const row = await connection.repository<Row>('stockBalances').findOne({
    filter: { itemId, warehouseId, batchNo: '' },
  });
  return row === undefined ? 0 : Number(row.qty);
}

async function logRows(connection: Conn): Promise<Row[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as Row[];
}

function expectLog(rows: Row[], docId: string, action: string): Row {
  const row = rows.find((entry) => String(entry.docId) === docId && entry.action === action);
  expect(
    row,
    `应有 ${action} 的留痕；实际 ${JSON.stringify(rows.map((entry) => ({ docId: entry.docId, action: entry.action })))}`,
  ).toBeDefined();
  return row!;
}

test('第1步 班组长逐工序报工并完成工单，末道累计良品数落库', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const before = await logRows(connection);

  await reportGood(f, 100);
  const completed = await expectStatus(
    await f.shop.fetch(`/work-orders/${f.workOrderId}/complete`, write()), 200,
  );
  expect(completed.status).toBe('completed');

  const operations = await connection.repository<Row>('workOrderOperations').findMany({
    filter: { workOrderId: f.workOrderId },
  });
  expect(Number(operations[0]?.goodQty)).toBe(100);

  const added = (await logRows(connection)).filter(
    (entry) => !before.some((row) => String(row.id) === String(entry.id)),
  );
  expectLog(added, f.workOrderId, 'complete');
});

test('第2步 FQC 完成后按可入库数量生成并过账入库单，成品库存增加', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportGood(f, 100);
  expect((await f.shop.fetch(`/work-orders/${f.workOrderId}/complete`, write())).status).toBe(200);
  const source = await postedSourceReceipt(f);
  const fqc = await createFqc(f, source.docId, source.lineId);
  const completed = await expectStatus(
    await f.inspector.fetch(`/inspections/${fqc.id}/complete`, write()), 200,
  );
  expect(completed.status).toBe('partial');
  const fqcLine = (completed.lines as Row[])[0]!;
  expect(Number(fqcLine.releasableQty)).toBe(7);

  const options = await expectStatus(
    await f.keeper.fetch(`/inspections/receivable-for-production?workOrderId=${f.workOrderId}`, get()), 200,
  );
  expect(options.total).toBe(1);
  const optionLine = ((options.items as Row[])[0]?.lines as Row[])[0]!;
  expect(Number(optionLine.remainQty)).toBe(7);

  const before = await logRows(connection);
  const receipt = await expectStatus(await f.keeper.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId: f.workOrderId,
    fqcInspectionId: fqc.id,
    lines: [{
      itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '', qty: 7,
      fqcInspectionLineId: fqc.lineId,
    }],
  })), 201);
  expect((await f.keeper.fetch(`/stock-docs/${String(receipt.id)}/post`, write())).status).toBe(200);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(8);

  const added = (await logRows(connection)).filter(
    (entry) => !before.some((row) => String(row.id) === String(entry.id)),
  );
  expectLog(added, String(receipt.id), 'post');
});

// SIM-F1：见合并请求正文『模拟发现』。能力缺口：工单详情没有「已入库数量」，做完入库也无法回查进度。
test.todo('SIM-F1：S-50-006 第3步 完工入库后工单已入库数量随库存同步更新');

// SIM-F2：见合并请求正文『模拟发现』。FQC 只认已过账的完工入库单，不能按故事顺序从已完工工单直接检验。
it.fails('SIM-F2：S-50-006 第2步 FQC 应能从已完工工单直接建成品检验', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportGood(f, 100);
  expect((await f.shop.fetch(`/work-orders/${f.workOrderId}/complete`, write())).status).toBe(200);

  const created = await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: f.workOrderId,
    verdict: 'pass',
    lines: [{
      itemId: f.itemId,
      inspectionTypeCode: 'full',
      receivedQty: 100,
      inspectionQty: 100,
      qualifiedQty: 100,
      samplingQty: 0,
      samplingQualifiedQty: 0,
    }],
  }));
  expect(created.status, '从工单建 FQC 应可用（当前会 422）').toBe(201);
});

test('第4步 入库超过末道工序累计良品数被拦，数据不变', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportGood(f, 100);
  expect((await f.shop.fetch(`/work-orders/${f.workOrderId}/complete`, write())).status).toBe(200);
  const source = await postedSourceReceipt(f);
  const fqc = await createFqc(f, source.docId, source.lineId);
  await f.inspector.fetch(`/inspections/${fqc.id}/complete`, write());
  const receipt = await expectStatus(await f.keeper.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId: f.workOrderId,
    fqcInspectionId: fqc.id,
    lines: [{
      itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '', qty: 7,
      fqcInspectionLineId: fqc.lineId,
    }],
  })), 201);
  expect((await f.keeper.fetch(`/stock-docs/${String(receipt.id)}/post`, write())).status).toBe(200);
  const countBefore = (await connection.query.selectFrom('stockDocs').selectAll().execute()).length;

  const excess = await f.keeper.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId: f.workOrderId,
    fqcInspectionId: fqc.id,
    lines: [{
      itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '', qty: 1,
      fqcInspectionLineId: fqc.lineId,
    }],
  }));
  expect(excess.status, 'FQC 可入库 7 已入完，再入 1 应被拒').toBe(422);
  expect((await jsonOf(excess)).error?.reason).toBe('FQC_RELEASABLE_EXCEED');
  expect((await connection.query.selectFrom('stockDocs').selectAll().execute()).length).toBe(countBefore);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(8);

  // 边界：非仓管岗位不能代为生成完工入库单。
  const denied = await f.outsider.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId: f.workOrderId,
    lines: [{ itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '', qty: 1 }],
  }));
  expect([403, 404]).toContain(denied.status);
});
