// @vitest-environment node
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';
import type { Knex } from 'knex';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  jsonOf,
  unique,
  write,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * IPQC / FQC / OQC 的来源单据窄读：能建检验单的岗位才能选来源。
 * 三种场景各验「该出现的出现、不该出现的不出现、不该回的字段不回」；
 * 建单仍由服务端按场景复核挂点，不存在 id 必须 422。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R117-source-options-123!';
type Row = Record<string, unknown>;
const FORBIDDEN_KEYS = [
  'amount', 'price', 'unitPrice', 'taxIncludedPrice', 'taxExcludedPrice',
  'email', 'phone', 'mobile', 'contactPhone', 'contactName', 'handler', 'taker',
  'createdById', 'postedById', 'remark',
];

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<{ session: TestSession; id: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(created)).data as Row | undefined)?.id ?? '');
  expect(id, '建用户响应应当带 id').not.toBe('');
  return { session: await signIn(testApp, { username, password: PASSWORD }), id };
}

async function seedWorkOrder(
  connection: DatabaseConnection,
  productId: string,
  status: string,
): Promise<{ id: string; docNo: string; operationId: string }> {
  const knex = await connection.client<Knex>();
  const id = randomUUID();
  const operationId = randomUUID();
  const docNo = `GD-${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
  const now = new Date().toISOString();
  await knex('work_orders').insert({
    id, doc_no: docNo, product_id: productId, plan_qty: 100,
    locked_bom_id: `bom-${id}`, locked_bom_version: '1.0', status,
    remark: '', created_by_id: 'source-options-test', created_at: now, updated_at: now,
  });
  await knex('work_order_operations').insert({
    id: operationId, work_order_id: id, operation_id: `op-${id}`,
    step_no: 1, plan_qty: 100, good_qty: 100, bad_qty: 0, reopen_count: 0, status: 'online',
  });
  return { id, docNo, operationId };
}

async function createWarehouse(admin: TestSession): Promise<string> {
  const response = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '编造的成品仓',
  }));
  expect(response.status, `建仓库失败：${await response.clone().text()}`).toBe(201);
  return String((await jsonOf(response)).id);
}

async function stockDoc(
  admin: TestSession,
  body: Row,
  posted: boolean,
): Promise<{ id: string; docNo: string }> {
  const created = await admin.fetch('/stock-docs', write(body));
  expect(created.status, `建单据失败：${await created.clone().text()}`).toBe(201);
  const doc = await jsonOf(created);
  if (posted) {
    const response = await admin.fetch(`/stock-docs/${String(doc.id)}/post`, write());
    expect(response.status, `过账失败：${await response.clone().text()}`).toBe(200);
  }
  return { id: String(doc.id), docNo: String(doc.docNo) };
}

const lineInput = (itemId: string, hook: Row = {}): Row => ({
  itemId, inspectionTypeCode: 'full',
  receivedQty: 8, inspectionQty: 8, qualifiedQty: 7,
  samplingQty: 2, samplingQualifiedQty: 2, ...hook,
});

test('IPQC 来源窄读：只列上线工单，回单号与产品，不含工价与客户', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'srcipqc', 'quality_inspector');
  const itemId = await createItem(connection);
  const online = await seedWorkOrder(connection, itemId, 'online');
  const completed = await seedWorkOrder(connection, itemId, 'completed');
  const issued = await seedWorkOrder(connection, itemId, 'issued');

  const response = await inspector.session.fetch('/inspections/source-work-orders');
  expect(response.status, `窄读失败：${await response.clone().text()}`).toBe(200);
  const page = await jsonOf(response);
  const ids = (page.items as Row[]).map((row) => row.id);
  expect(ids).toContain(online.id);
  expect(ids).toContain(completed.id);
  expect(ids, 'issued 工单不能作为 IPQC 来源').not.toContain(issued.id);
  const option = (page.items as Row[]).find((row) => row.id === online.id)!;
  expect(option.docNo).toBe(online.docNo);
  expect(option.status).toBe('online');
  expect(Object.keys(option as Row).sort()).toEqual(['docNo', 'id', 'product', 'status']);
  for (const key of FORBIDDEN_KEYS) {
    expect(Object.keys(option as Row), `窄读不该回 ${key}`).not.toContain(key);
  }

  const searched = await inspector.session.fetch(
    `/inspections/source-work-orders?q=${encodeURIComponent(completed.docNo)}`,
  );
  expect(searched.status).toBe(200);
  const found = await jsonOf(searched);
  expect((found.items as Row[]).map((row) => row.id)).toEqual([completed.id]);
}, 60_000);

test('FQC 来源窄读：只列已过账的完工入库，回仓库名', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'srcfqc', 'quality_inspector');
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  const order = await seedWorkOrder(connection, itemId, 'online');
  const body = (docNo: string) => ({
    docType: 'in', reason: 'production_receipt', workOrderId: order.id, docNo,
    useSystemNumber: false,
    lines: [{ itemId, warehouseId, batchNo: '', qty: 1 }],
  });
  const posted = await stockDoc(admin, body(unique('RK')), true);
  const draft = await stockDoc(admin, body(unique('RK')), false);

  const response = await inspector.session.fetch('/inspections/source-production-receipts');
  expect(response.status, `窄读失败：${await response.clone().text()}`).toBe(200);
  const page = await jsonOf(response);
  const ids = (page.items as Row[]).map((row) => row.id);
  expect(ids).toContain(posted.id);
  expect(ids, '草稿入库单不能作为 FQC 来源').not.toContain(draft.id);
  const option = (page.items as Row[]).find((row) => row.id === posted.id)!;
  expect(option.docNo).toBe(posted.docNo);
  expect(option.warehouseName).toBe('编造的成品仓');
  expect(Object.keys(option as Row).sort()).toEqual([
    'docDate', 'docNo', 'id', 'warehouseName',
  ]);
  for (const key of FORBIDDEN_KEYS) {
    expect(Object.keys(option as Row), `窄读不该回 ${key}`).not.toContain(key);
  }
}, 60_000);

test('OQC 来源窄读：只列已过账的销售出库，客户只回名字', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'srcoqc', 'quality_inspector');
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  // 先在库里备货，出库过账才有余额。
  const seeded = await stockDoc(admin, {
    docType: 'in', reason: 'other_in',
    lines: [{ itemId, warehouseId, batchNo: '', qty: 10 }],
  }, true);
  expect(seeded.id).not.toBe('');
  const order = await createOrder(admin, 'sales', { lines: [{ itemId, qty: 2 }] });
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  const body = (docNo: string) => ({
    docType: 'out', reason: 'sales_issue',
    sourceType: 'sales_order', sourceId: order.id, docNo, useSystemNumber: false,
    lines: [{ itemId, warehouseId, batchNo: '', qty: 1 }],
  });
  const posted = await stockDoc(admin, body(unique('CK')), true);
  const draft = await stockDoc(admin, body(unique('CK')), false);

  const response = await inspector.session.fetch('/inspections/source-sales-issues');
  expect(response.status, `窄读失败：${await response.clone().text()}`).toBe(200);
  const page = await jsonOf(response);
  const ids = (page.items as Row[]).map((row) => row.id);
  expect(ids).toContain(posted.id);
  expect(ids, '草稿出库单不能作为 OQC 来源').not.toContain(draft.id);
  const option = (page.items as Row[]).find((row) => row.id === posted.id)!;
  expect(option.docNo).toBe(posted.docNo);
  expect(Object.keys(option as Row).sort()).toEqual([
    'customerName', 'docDate', 'docNo', 'id',
  ]);
  for (const key of FORBIDDEN_KEYS) {
    expect(Object.keys(option as Row), `窄读不该回 ${key}`).not.toContain(key);
  }
}, 60_000);

test('授权：选来源 = 建检验单，仓管没有 create 拿不到四个窄读', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUser(admin, testApp, 'srckeeper', 'warehouse');
  for (const path of [
    'source-work-orders', 'source-fqc-work-orders',
    'source-production-receipts', 'source-sales-issues',
  ]) {
    const response = await keeper.session.fetch(`/inspections/${path}`);
    expect(response.status, `${path} 不该给仓管`).toBe(403);
    expect(JSON.stringify(await jsonOf(response)), `${path} 该按 create 授权`).toContain(
      'inspectionOrders.create',
    );
  }
}, 60_000);

test('服务端按场景复核挂点：正确来源建单成功，不存在的 id 回 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'srccreate', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const workOrder = await seedWorkOrder(connection, itemId, 'online');

  const good = await inspector.session.fetch('/inspections', write({
    scene: 'ipqc', sourceId: workOrder.id,
    lines: [lineInput(itemId, { workOrderOperationId: workOrder.operationId })],
  }));
  expect(good.status, `按来源建单失败：${await good.clone().text()}`).toBe(201);
  expect((await jsonOf(good)).sourceId).toBe(workOrder.id);

  const missing = await inspector.session.fetch('/inspections', write({
    scene: 'ipqc', sourceId: randomUUID(),
    lines: [lineInput(itemId, { workOrderOperationId: workOrder.operationId })],
  }));
  expect(missing.status, '不存在的来源必须 422').toBe(422);
  expect((await jsonOf(missing)).error?.reason).toBe('INSPECTION_SOURCE_INVALID');
}, 60_000);
