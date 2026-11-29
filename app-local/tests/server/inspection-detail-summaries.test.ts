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
import { createEmployee, createOrder, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-070 加片二回写：GET /inspections/:id 追加工序摘要与引用清单。
 * 全部断言在真 Postgres 上跑；工单、工序、单据与名字都是编造的。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R070-detail-summary-123!';
type Row = Record<string, unknown>;

/** 新键的全文里不许出现数量、金额、经办人、客户这一类字段。 */
const SUMMARY_FORBIDDEN = [
  'qty', 'quantity', 'amount', 'price', 'money', 'total',
  'customer', 'client', 'handler', 'operator', 'taker',
  'email', 'phone', 'mobile', 'contact', 'userName',
];
/** 整张回包本来就有检验数量列（既有契约，不改），但不许有金额/客户/经办人这一类键。 */
const RESPONSE_FORBIDDEN = [
  'amount', 'price', 'money', 'customer', 'client', 'handler',
  'operator', 'taker', 'email', 'phone', 'mobile', 'contact',
];

function collectKeys(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectKeys(entry, into);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      collectKeys(child, into);
    }
  }
}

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

/** 直接写工单、工序与工序主数据，摘要里要的 step_no 与 name 都在这里。 */
async function seedWorkOrder(
  connection: DatabaseConnection,
  productId: string,
  stepNo: number,
  operationName: string,
): Promise<{ workOrderId: string; operationRowId: string; operationId: string }> {
  const knex = await connection.client<Knex>();
  const workOrderId = randomUUID();
  const operationRowId = randomUUID();
  const operationId = `op-${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  const now = new Date().toISOString();
  await connection.query.insertInto('operations').values({
    id: operationId, code: unique('OP'), name: operationName,
    sortOrder: stepNo, displayStatus: 'active', active: true,
    createdById: 'r070-detail-summary-test', createdAt: now, updatedAt: now,
  }).execute();
  await knex('work_orders').insert({
    id: workOrderId,
    doc_no: `GD-${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`,
    product_id: productId, plan_qty: 100,
    locked_bom_id: `bom-${workOrderId}`, locked_bom_version: '1.0',
    status: 'online', remark: '',
    created_by_id: 'r070-detail-summary-test', created_at: now, updated_at: now,
  });
  await knex('work_order_operations').insert({
    id: operationRowId, work_order_id: workOrderId, operation_id: operationId,
    step_no: stepNo, plan_qty: 100, good_qty: 100, bad_qty: 0,
    reopen_count: 0, status: 'online',
  });
  return { workOrderId, operationRowId, operationId };
}

async function createWarehouse(admin: TestSession): Promise<string> {
  const response = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '编造的成品仓',
  }));
  expect(response.status, `建仓库失败：${await response.clone().text()}`).toBe(201);
  return String((await jsonOf(response)).id);
}

/** 已过账的完工入库单，作 FQC 的挂点；它本身不带 fqcInspectionId。 */
async function seedPostedReceipt(
  admin: TestSession,
  workOrderId: string,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<string> {
  const created = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId,
    lines: [{ itemId, warehouseId, batchNo: '', qty }],
  }));
  expect(created.status, `建挂点入库单失败：${await created.clone().text()}`).toBe(201);
  const doc = await jsonOf(created);
  expect((await admin.fetch(`/stock-docs/${String(doc.id)}/post`, write())).status).toBe(200);
  return String(doc.id);
}

const lineInput = (itemId: string, hook: Row): Row => ({
  itemId, inspectionTypeCode: 'full',
  receivedQty: 8, inspectionQty: 8, qualifiedQty: 7,
  samplingQty: 2, samplingQualifiedQty: 2, ...hook,
});

test('IPQC 详情回工序摘要，工序行已不存在时为空，新键全文不带数量金额经办人客户', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'sumipqc', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const work = await seedWorkOrder(connection, itemId, 3, '编造的焊接工序');

  const created = await inspector.session.fetch('/inspections', write({
    scene: 'ipqc', sourceId: work.workOrderId,
    lines: [lineInput(itemId, { workOrderOperationId: work.operationRowId })],
  }));
  expect(created.status, `建 IPQC 失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);

  const response = await inspector.session.fetch(`/inspections/${id}`);
  expect(response.status, `读详情失败：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);

  expect(body.workOrderOperation).toEqual({
    id: work.operationRowId, stepNo: 3, name: '编造的焊接工序',
  });
  expect(Object.keys(body.workOrderOperation as Row).sort()).toEqual(['id', 'name', 'stepNo']);
  expect(body.referencedBy).toEqual([]);
  const summaryText = JSON.stringify({
    workOrderOperation: body.workOrderOperation, referencedBy: body.referencedBy,
  });
  for (const token of SUMMARY_FORBIDDEN) {
    expect(summaryText.toLowerCase(), `摘要全文不该出现 ${token}`).not.toContain(token);
  }
  const keys = new Set<string>();
  collectKeys(body, keys);
  for (const token of RESPONSE_FORBIDDEN) {
    expect([...keys], `回包全文不该出现 ${token}`).not.toContain(token);
  }

  // 工序行被删掉后，同一张单的详情回空摘要，不回悬空标识。
  const knex = await connection.client<Knex>();
  await knex('work_order_operations').where({ id: work.operationRowId }).delete();
  const afterDelete = await jsonOf(await inspector.session.fetch(`/inspections/${id}`));
  expect(afterDelete.workOrderOperation).toBeNull();
  expect(afterDelete.referencedBy).toEqual([]);
}, 60_000);

test('FQC 详情回两张引用它的完工入库单，IQC 与 IPQC 回空数组', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'sumfqc', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const keeper = await makeRoleUser(admin, testApp, 'sumkeep', 'warehouse');
  const buyer = await makeRoleUser(admin, testApp, 'sumbuyer', 'purchase');
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  const { workOrderId } = await seedWorkOrder(connection, itemId, 1, '编造的组装工序');
  const sourceId = await seedPostedReceipt(admin, workOrderId, itemId, warehouseId, 1);
  const sourceLines = await connection.repository<Row>('stockDocLines').findMany({
    filter: { docId: sourceId },
  });
  expect(sourceLines).toHaveLength(1);

  const created = await inspector.session.fetch('/inspections', write({
    scene: 'fqc', sourceId, verdict: 'pass',
    lines: [lineInput(itemId, { sourceLineId: String(sourceLines[0]?.id) })],
  }));
  expect(created.status, `建 FQC 失败：${await created.clone().text()}`).toBe(201);
  const fqc = await jsonOf(created);
  expect((await inspector.session.fetch(`/inspections/${String(fqc.id)}/complete`, write())).status).toBe(200);

  // 入库单行按 fqcInspectionLineId 挂到检验行；两张单的创建时间要跨秒，正序才可判定。
  const inspectionLine = await connection.repository<Row>('inspectionLines').findOne({
    filter: { orderId: fqc.id },
  });
  expect(inspectionLine, 'FQC 应当有检验行').toBeDefined();
  const refs: { id: string; docNo: string; status: string }[] = [];
  for (const [index, qty] of [3, 4].entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, 1100));
    const response = await keeper.session.fetch('/stock-docs', write({
      docType: 'in', reason: 'production_receipt', workOrderId,
      fqcInspectionId: fqc.id,
      lines: [{ itemId, warehouseId, batchNo: '', qty, fqcInspectionLineId: String(inspectionLine?.id) }],
    }));
    expect(response.status, `第 ${index + 1} 张引用入库单失败：${await response.clone().text()}`).toBe(201);
    const doc = await jsonOf(response);
    refs.push({ id: String(doc.id), docNo: String(doc.docNo), status: String(doc.status) });
    if (index === 0) {
      expect((await keeper.session.fetch(`/stock-docs/${refs[0]!.id}/post`, write())).status).toBe(200);
    }
  }
  const response = await inspector.session.fetch(`/inspections/${String(fqc.id)}`);
  expect(response.status, `FQC 详情失败：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  expect(body.workOrderOperation).toBeNull();
  expect(body.referencedBy).toHaveLength(2);
  const first = (body.referencedBy as Row[])[0]!;
  const second = (body.referencedBy as Row[])[1]!;
  expect(Object.keys(first).sort()).toEqual(['docNo', 'status', 'stockDocId']);
  expect(Object.keys(second).sort()).toEqual(['docNo', 'status', 'stockDocId']);
  expect([first.stockDocId, second.stockDocId]).toEqual([refs[0]!.id, refs[1]!.id]);
  expect([first.docNo, second.docNo]).toEqual([refs[0]!.docNo, refs[1]!.docNo]);
  expect([first.status, second.status]).toEqual(['posted', 'draft']);
  const summaryText = JSON.stringify(body.referencedBy);
  for (const token of SUMMARY_FORBIDDEN) {
    expect(summaryText.toLowerCase(), `引用清单不该出现 ${token}`).not.toContain(token);
  }
  const keys = new Set<string>();
  collectKeys(body, keys);
  for (const token of RESPONSE_FORBIDDEN) {
    expect([...keys], `回包全文不该出现 ${token}`).not.toContain(token);
  }

  // 同一套详情端点对 IQC / IPQC 回空数组，引用清单只属于 FQC。
  const order = await createOrder(admin, 'purchase', { lines: [{ itemId, qty: 10 }] });
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  const iqcCreated = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [lineInput(itemId, { receivedQty: 10, inspectionQty: 8, qualifiedQty: 7 })],
  }));
  expect(iqcCreated.status, `建 IQC 失败：${await iqcCreated.clone().text()}`).toBe(201);
  const iqcId = String((await jsonOf(iqcCreated)).id);
  const iqcBody = await jsonOf(await buyer.session.fetch(`/inspections/${iqcId}`));
  expect(iqcBody.workOrderOperation).toBeNull();
  expect(iqcBody.referencedBy).toEqual([]);
}, 90_000);
