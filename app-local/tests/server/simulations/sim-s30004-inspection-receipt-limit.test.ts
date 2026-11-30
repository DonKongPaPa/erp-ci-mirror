// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createAppTest } from '../../helpers/test-app.js';
import { createItem } from '../../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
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
 * S-30-004 | 质检员 / 质量主管 | 填检验数量与合格数量，让可入库数量真正带进采购入库单。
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

const PASSWORD = 'S30004-sim-123!';
type App = Parameters<typeof signIn>[0];
type Conn = DatabaseConnection;

async function roleUser(
  admin: TestSession, app: App, prefix: string, role: string,
): Promise<{ session: TestSession; id: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的质检姓名',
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
  readonly purchaser: TestSession;
  readonly inspector: TestSession;
  readonly keeper: TestSession;
  readonly outsider: TestSession;
  readonly inspectorId: string;
  readonly keeperId: string;
  readonly orderId: string;
  readonly itemId: string;
  readonly warehouseId: string;
}

async function fixture(admin: TestSession, app: App, connection: Conn): Promise<Fixture> {
  const purchaser = await roleUser(admin, app, 's30004buy', 'purchase');
  const inspector = await roleUser(admin, app, 's30004ins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const keeper = await roleUser(admin, app, 's30004keep', 'warehouse');
  const outsider = (await makeRoleUser(admin, app, 's30004out', [])).session;
  const itemId = await createItem(connection);
  const warehouseId = String((await createWarehouse(admin)).id);
  const order = await createOrder(purchaser.session, 'purchase', {
    lines: [{ itemId, qty: 10 }],
  });
  expect(
    (await purchaser.session.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status,
    '前置：采购订单应可提交',
  ).toBe(200);
  return {
    purchaser: purchaser.session,
    inspector: inspector.session,
    keeper: keeper.session,
    outsider,
    inspectorId: inspector.id,
    keeperId: keeper.id,
    orderId: String(order.id),
    itemId,
    warehouseId,
  };
}

async function createInspection(f: Fixture, connection: Conn): Promise<Row> {
  const created = await expectStatus(await f.inspector.fetch('/inspections', write({
    purchaseOrderId: f.orderId,
    lines: [{
      itemId: f.itemId,
      inspectionTypeCode: 'full',
      receivedQty: 10,
      inspectionQty: 8,
      qualifiedQty: 7,
      samplingQty: 2,
      samplingQualifiedQty: 2,
    }],
  })), 201);
  const line = await connection.repository<Row>('inspectionLines').findOne({
    filter: { orderId: String(created.id) },
  });
  return { ...created, inspectionLineId: String(line?.id) };
}

async function complete(f: Fixture, inspectionId: string): Promise<Row> {
  return await expectStatus(
    await f.inspector.fetch(`/inspections/${inspectionId}/complete`, write()), 200,
  );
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

test('第1步 检验入口带出采购行，检验单记录来源与检验人', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = await logRows(connection);
  const f = await fixture(admin, testApp, connection);

  const options = await expectStatus(
    await f.inspector.fetch('/inspections/order-options', get()), 200,
  );
  expect(options.items?.some((row: Row) => row.id === f.orderId)).toBe(true);

  // 边界：仓管只有收货窄读，拿不到「可检订单行」的选单。
  expect((await f.keeper.fetch('/inspections/order-options', get())).status).toBe(403);

  const created = await createInspection(f, connection);
  expect(String((created.purchaseOrder as Row | undefined)?.id)).toBe(f.orderId);
  expect(Number((created.lines as Row[])[0]?.purchaseQty)).toBe(10);
  expect(String((created.inspector as Row | undefined)?.userId)).toBe(f.inspectorId);

  const added = (await logRows(connection)).filter(
    (entry) => !before.some((row) => String(row.id) === String(entry.id)),
  );
  expectLog(added, String(created.id), 'create');
  expect(String(expectLog(added, String(created.id), 'create').actorId)).toBe(f.inspectorId);
});

test('第2步 收货/检验/合格/可入库数量按口径计算，可入库上限收紧', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const inspection = await createInspection(f, connection);
  const before = await logRows(connection);

  const completed = await complete(f, String(inspection.id));
  expect(completed.status).toBe('partial');
  const line = (completed.lines as Row[])[0]!;
  expect(Number(line.receivedQty)).toBe(10);
  expect(Number(line.inspectionQty)).toBe(8);
  expect(Number(line.qualifiedQty)).toBe(7);
  expect(Number(line.releasableQty)).toBe(7);
  expect(Number(line.releasableQty)).toBeLessThan(Number(line.receivedQty));

  const added = (await logRows(connection)).filter(
    (entry) => !before.some((row) => String(row.id) === String(entry.id)),
  );
  expectLog(added, String(inspection.id), 'complete');
});

test('第3步 仓管按可入库数量生成并过账入库单，库存按可入库数增加', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const inspection = await createInspection(f, connection);
  await complete(f, String(inspection.id));
  const before = await logRows(connection);

  const options = await expectStatus(
    await f.keeper.fetch(`/inspections/receivable-options?purchaseOrderId=${f.orderId}`, get()), 200,
  );
  expect(options.total).toBe(1);
  const option = (options.items as Row[])[0]!;
  expect(String(option.id)).toBe(String(inspection.id));
  const optionLine = (option.lines as Row[])[0]!;
  expect(Number(optionLine.releasableQty)).toBe(7);
  expect(Number(optionLine.remainQty)).toBe(7);

  const created = await expectStatus(await f.keeper.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    sourceType: 'purchase_order', sourceId: f.orderId,
    inspectionId: inspection.id,
    lines: [{
      itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '',
      qty: 7, inspectionLineId: inspection.inspectionLineId,
    }],
  })), 201);
  expect(created.inspectionId).toBe(inspection.id);
  expect((await f.keeper.fetch(`/stock-docs/${String(created.id)}/post`, write())).status).toBe(200);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(7);

  const added = (await logRows(connection)).filter(
    (entry) => !before.some((row) => String(row.id) === String(entry.id)),
  );
  expect(String(expectLog(added, String(created.id), 'post').actorId)).toBe(f.keeperId);
});

test('第4步 再建入库超过可入库数量被拦，库存与占用不变', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const inspection = await createInspection(f, connection);
  await complete(f, String(inspection.id));
  const first = await expectStatus(await f.keeper.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt', inspectionId: inspection.id,
    lines: [{
      itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '',
      qty: 7, inspectionLineId: inspection.inspectionLineId,
    }],
  })), 201);
  expect((await f.keeper.fetch(`/stock-docs/${String(first.id)}/post`, write())).status).toBe(200);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(7);

  const countBefore = (await connection.query.selectFrom('stockDocs').selectAll().execute()).length;
  const excess = await f.keeper.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt', inspectionId: inspection.id,
    lines: [{
      itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '',
      qty: 1, inspectionLineId: inspection.inspectionLineId,
    }],
  }));
  expect(excess.status, '累计 7 + 1 > 可入库 7 应被拒').toBe(422);
  expect((await jsonOf(excess)).error?.reason).toBe('IQC_RELEASABLE_EXCEED');
  expect((await connection.query.selectFrom('stockDocs').selectAll().execute()).length).toBe(countBefore);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(7);
});
