// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  createPartner,
  createWarehouse,
  get,
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * R-079 后续片：SIMU-F07 盘点表里 #515 未覆盖的「由 A 生成 B」端点。
 * 每条用例钉住同一事务里的两行：A 行 reason 写明生成的 B 类型与 B 业务编号并指回 B，
 * B 行 reason 指回 A；两行同操作人、同 requestId。真 Postgres，夹具全部编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 120_000;
type Conn = Parameters<typeof createItem>[0];

interface LogRow {
  id: string;
  docType: string;
  docId: string | null;
  docNo: string | null;
  action: string;
  reason: string | null;
  requestId: string;
  actorId: string;
  actorName: string;
  changeSummary: string | null;
}

function marker(): string {
  return randomUUID().replaceAll('-', '').slice(0, 10);
}

async function bodyOf(response: Response): Promise<Row> {
  const text = await response.text();
  try {
    return JSON.parse(text) as Row;
  } catch {
    return { raw: text };
  }
}

async function expectStatus(response: Response, status: number): Promise<Row> {
  const body = await bodyOf(response);
  expect(response.status, `期望 ${status}，实际 ${response.status}：${JSON.stringify(body)}`).toBe(status);
  return body;
}

function withKey(key: string, body: unknown = {}): RequestInit {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json', origin: 'http://localhost',
      'Idempotency-Key': key,
    },
    body: JSON.stringify(body),
  };
}

async function logsOf(connection: Conn, requestId: string): Promise<LogRow[]> {
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.filter((row) => row.requestId === requestId) as unknown as LogRow[];
}

async function columnOf(
  connection: Conn,
  table: string,
  id: string,
  column = 'doc_no',
): Promise<string> {
  const knex = await connection.client<Knex>();
  const row = await knex(table).select(`${column} as value`).where({ id }).first<{ value: string }>();
  expect(row?.value, `${table}.${column}（${id}）应有编号`).toBeTruthy();
  return String(row!.value);
}

function expectPair(
  rows: LogRow[],
  aMatch: (row: LogRow) => boolean,
  bMatch: (row: LogRow) => boolean,
  aTokens: readonly string[],
  bTokens: readonly string[],
): { a: LogRow; b: LogRow } {
  const a = rows.find(aMatch);
  const b = rows.find(bMatch);
  expect(a, '本次请求应有 A 行').toBeDefined();
  expect(b, '本次请求应有 B 行').toBeDefined();
  expect(a!.requestId, '两行共用 requestId').toBe(b!.requestId);
  expect(a!.actorId, '两行同一个操作人').toBe(b!.actorId);
  expect(a!.actorName, '两行姓名快照相同').toBe(b!.actorName);
  for (const token of aTokens) {
    expect(String(a!.reason ?? ''), `A 行 reason 应指向 B：${token}`).toContain(token);
  }
  for (const token of bTokens) {
    expect(String(b!.reason ?? ''), `B 行 reason 应指回 A：${token}`).toContain(token);
  }
  return { a: a!, b: b! };
}

/** 库存单据 B 行有 create 与 post 两行，理由都必须指回源单。 */
function expectStockPair(
  rows: LogRow[],
  aMatch: (row: LogRow) => boolean,
  stockDocId: string,
  aTokens: readonly string[],
  aIdentifier: string,
): void {
  expectPair(
    rows,
    aMatch,
    (row) => row.docType === 'stockDocs' && String(row.docId) === stockDocId,
    aTokens,
    [aIdentifier],
  );
  const generated = rows.filter((row) =>
    row.docType === 'stockDocs' && String(row.docId) === stockDocId);
  expect(generated.length, '生成的库存单有 create 与 post 两行').toBe(2);
  for (const row of generated) {
    expect(String(row.reason ?? ''), '每一行库存单都指回源单').toContain(aIdentifier);
  }
}

function dataOf(row: Row): Row {
  return (row.data ?? row) as Row;
}

async function seedBom(connection: Conn, productId: string, materialId: string): Promise<void> {
  const bomId = randomUUID();
  const now = new Date().toISOString();
  await connection.query.insertInto('boms').values({
    id: bomId, docNo: unique('BOM'), version: '1.0', productId,
    isDefault: true, effectiveFrom: '2026-01-01', effectiveTo: null,
    status: 'active', remark: '', createdById: 'r079-gaps-test',
    createdAt: now, updatedAt: now,
  }).execute();
  await connection.query.insertInto('bomLines').values({
    id: randomUUID(), bomId, lineNo: 1, itemId: materialId,
    qty: 10, lossRate: 0, childBomId: null, note: null,
  }).execute();
}

async function makeOnlineWorkOrder(
  admin: TestSession,
  connection: Conn,
  productId: string,
): Promise<string> {
  const departmentId = randomUUID();
  await connection.query.insertInto('departments').values({
    id: departmentId, title: `编造的生产部${marker()}`, active: true, sortOrder: 0,
    createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const created = await expectStatus(await admin.fetch('/internal-production-orders', write({
    productionDepartmentId: departmentId,
    productionUserId,
    lines: [{ section: 'product', itemId: productId, plannedQty: 100, note: null }],
  })), 201);
  const orderId = String(created.id);
  const issued = await expectStatus(
    await admin.fetch(`/internal-production-orders/${orderId}/issue`, write()), 200);
  const workOrderId = String((issued.workOrderIds as string[])[0]);
  expect(workOrderId).not.toBe('');
  // R-155 S2 起 0 工序工单不能上线，夹具先补一道工序再上线。
  await connection.query.insertInto('work_order_operations').values({
    id: randomUUID(), workOrderId, operationId: randomUUID(), stepNo: 0, planQty: 100,
    status: 'issued',
  }).execute();
  await expectStatus(await admin.fetch(`/work-orders/${workOrderId}/online`, write()), 200);
  return workOrderId;
}

async function seedStock(
  admin: TestSession,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<void> {
  const created = await expectStatus(await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId, warehouseId, qty }],
  })), 201);
  await expectStatus(await admin.fetch(`/stock-docs/${String(created.id)}/post`, write()), 200);
}

async function postedSource(
  admin: TestSession,
  kind: 'purchase' | 'sales',
  itemId: string,
  warehouseId: string,
): Promise<{ docId: string; sourceLineId: string }> {
  const order = await createOrder(admin, kind, {
    lines: [{ itemId, qty: 10, price: 113, taxRate: 13, deliveryDate: '2026-12-01' }],
  });
  const orderId = String(order.id);
  await expectStatus(await admin.fetch(`/${kind}-orders/${orderId}/submit`, write()), 200);
  const generated = await expectStatus(await admin.fetch(
    `/${kind}-orders/${orderId}/${kind === 'purchase' ? 'create-receipt' : 'create-issue'}`,
    write({ warehouseId }),
  ), 201);
  const docId = String(generated.id);
  await expectStatus(await admin.fetch(`/stock-docs/${docId}/post`, write()), 200);
  const detail = await jsonOf(await admin.fetch(`/stock-docs/${docId}`, get()));
  const sourceLineId = String(((detail.lines ?? []) as Row[])[0]?.id);
  expect(sourceLineId, '来源行 id').not.toBe('');
  return { docId, sourceLineId };
}

test('采购退货过账：A 行写明生成的库存单号，两行理由互指', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh = String((await createWarehouse(admin)).id);
  const item = await createItem(connection);
  await seedStock(admin, item, wh, 50);
  const source = await postedSource(admin, 'purchase', item, wh);
  const created = await expectStatus(await admin.fetch('/purchase-returns', write({
    sourceType: 'stock_doc', sourceId: source.docId,
    lines: [{ sourceLineId: source.sourceLineId, returnQty: 1 }],
  })), 201);
  const returnId = String(created.id);
  const key = `r079-pur-ret-${marker()}`;
  const posted = await expectStatus(
    await admin.fetch(`/purchase-returns/${returnId}/post`, withKey(key)), 200);
  const stockDocId = String(posted.stockDocId);
  const rows = await logsOf(connection, key);
  expectStockPair(rows,
    (row) => row.docType === 'purchaseReturns' && row.action === 'post' && String(row.docId) === returnId,
    stockDocId,
    [await columnOf(connection, 'stock_docs', stockDocId)],
    returnId,
  );
}, TIMEOUT);

test('销售退货过账：A 行写明生成的库存单号，两行理由互指', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh = String((await createWarehouse(admin)).id);
  const item = await createItem(connection);
  await seedStock(admin, item, wh, 50);
  const source = await postedSource(admin, 'sales', item, wh);
  const created = await expectStatus(await admin.fetch('/sales-returns', write({
    sourceType: 'stock_doc', sourceId: source.docId,
    lines: [{ sourceLineId: source.sourceLineId, returnQty: 1 }],
  })), 201);
  const returnId = String(created.id);
  const key = `r079-sal-ret-${marker()}`;
  const posted = await expectStatus(
    await admin.fetch(`/sales-returns/${returnId}/post`, withKey(key)), 200);
  const stockDocId = String(posted.stockDocId);
  const rows = await logsOf(connection, key);
  expectStockPair(rows,
    (row) => row.docType === 'salesReturns' && row.action === 'post' && String(row.docId) === returnId,
    stockDocId,
    [await columnOf(connection, 'stock_docs', stockDocId)],
    returnId,
  );
}, TIMEOUT);

test('调拨过账：A 行写明调出与调入两张库存单号，两行理由互指', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const whIn = String((await createWarehouse(admin)).id);
  const whOut = String((await createWarehouse(admin)).id);
  const item = await createItem(connection);
  await seedStock(admin, item, whOut, 10);
  const created = await expectStatus(await admin.fetch('/transfers', write({
    transferInWarehouseId: whIn, transferOutWarehouseId: whOut,
    lines: [{ itemId: item, qty: 2 }],
  })), 201);
  const transferId = String(created.id);
  const key = `r079-tr-${marker()}`;
  const posted = await expectStatus(
    await admin.fetch(`/transfers/${transferId}/post`, withKey(key)), 200);
  const rows = await logsOf(connection, key);
  const docNos = [
    await columnOf(connection, 'stock_docs', String(posted.outDocId)),
    await columnOf(connection, 'stock_docs', String(posted.inDocId)),
  ];
  const a = rows.find((row) =>
    row.docType === 'transfers' && row.action === 'post' && String(row.docId) === transferId);
  expect(a, '调拨过账 A 行').toBeDefined();
  expectStockPair(rows, (row) => row === a, String(posted.outDocId), [docNos[0]!], transferId);
  expectStockPair(rows, (row) => row === a, String(posted.inDocId), [docNos[1]!], transferId);
  for (const docNo of docNos) {
    expect(String(a!.reason ?? ''), `A 行写明库存单 ${docNo}`).toContain(docNo);
  }
}, TIMEOUT);

test('盘点完成：A 行写明生成的库存单号，两行理由互指', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh = String((await createWarehouse(admin)).id);
  const item = await createItem(connection);
  const supervisorId = randomUUID();
  await createEmployee(connection, supervisorId);
  const created = await expectStatus(await admin.fetch('/stocktakings', write({
    warehouseId: wh, lines: [{ itemId: item, actualQty: 5 }],
  })), 201);
  const stocktakingId = String(created.id);
  const key = `r079-fin-${marker()}`;
  const finished = await expectStatus(
    await admin.fetch(`/stocktakings/${stocktakingId}/finish`, withKey(key, {
      supervisorUserId: supervisorId,
    })), 200);
  const rows = await logsOf(connection, key);
  const a = rows.find((row) =>
    row.docType === 'stocktakings' && row.action === 'finish' && String(row.docId) === stocktakingId);
  expect(a, '盘点完成 A 行').toBeDefined();
  const profitDocId = String(finished.profitDocId);
  const profitNo = await columnOf(connection, 'stock_docs', profitDocId);
  expectStockPair(rows, (row) => row === a, profitDocId, [profitNo], stocktakingId);
  expect(String(a!.reason ?? ''), 'A 行写明库存单').toContain(profitNo);
}, TIMEOUT);

test('委外完成：A 行写明回厂入库单号，两行理由互指', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U').slice(0, 20);
  await expectStatus(await admin.fetch('/units', write({ code: unit, name: '编造的单位' })), 201);
  const product = await expectStatus(await admin.fetch('/items', write({
    name: unique('成品'), itemType: 'product', unitCode: unit,
  })), 201);
  const material = await expectStatus(await admin.fetch('/items', write({
    name: unique('配件'), itemType: 'material', unitCode: unit,
  })), 201);
  await expectStatus(await admin.fetch('/boms', write({
    version: '1', productId: String(product.id), effectiveFrom: '2026-01-01',
    lines: [{ itemId: String(material.id), qty: 1 }],
  })), 201);
  const supplier = await createPartner(admin, { isSupplier: true });
  const sourceWarehouse = String((await createWarehouse(admin)).id);
  const targetWarehouse = String((await createWarehouse(admin)).id);
  await seedStock(admin, String(material.id), sourceWarehouse, 100);
  const outsource = await expectStatus(await admin.fetch('/outsourcing-orders', write({
    recordDate: '2026-03-15', sourceWarehouseId: sourceWarehouse,
    targetWarehouseId: targetWarehouse, partnerId: supplier.id, remark: '编造的委外单',
    productLines: [{ itemId: String(product.id), qty: 2 }],
    materialLines: [{ itemId: String(material.id), qty: 1 }],
  })), 201);
  const orderId = String(outsource.id);
  const knex = await connection.client<Knex>();
  const issueDoc = await knex('stock_docs').select('id')
    .where({ outsourcing_order_id: orderId, reason: 'other_out' }).first<{ id: string }>();
  expect(issueDoc, '建委外单生成领料出库草稿').toBeDefined();
  await expectStatus(await admin.fetch(`/stock-docs/${String(issueDoc!.id)}/post`, write()), 200);
  const key = `r079-out-${marker()}`;
  const completed = await expectStatus(
    await admin.fetch(`/outsourcing-orders/${orderId}/complete`, withKey(key)), 200);
  const receiptId = String(completed.receiptDocId);
  const rows = await logsOf(connection, key);
  const receiptNo = await columnOf(connection, 'stock_docs', receiptId);
  const orderNo = await columnOf(connection, 'outsourcing_orders', orderId);
  expectPair(rows,
    (row) => row.docType === 'outsourcingOrders' && row.action === 'complete' && String(row.docId) === orderId,
    (row) => row.docType === 'stockDocs' && String(row.docId) === receiptId,
    [receiptNo],
    [orderNo],
  );
}, TIMEOUT);

test('领料过账：A 行写明生成的出库单号，两行理由互指', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh = String((await createWarehouse(admin)).id);
  const item = await createItem(connection);
  const product = await createItem(connection);
  await seedBom(connection, product, item);
  const workOrderId = await makeOnlineWorkOrder(admin, connection, product);
  await seedStock(admin, item, wh, 10);
  const created = await expectStatus(await admin.fetch('/production-issues', write({
    workOrderId, warehouseId: wh, lines: [{ itemId: item, qty: 2 }],
  })), 201);
  const issueId = String(created.id);
  const key = `r079-issue-${marker()}`;
  await expectStatus(await admin.fetch(`/production-issues/${issueId}/post`, withKey(key)), 200);
  const rows = await logsOf(connection, key);
  const knex = await connection.client<Knex>();
  const doc = await knex('stock_docs').select('id')
    .where({ production_issue_id: issueId }).first<{ id: string }>();
  expect(doc, '领料过账生成出库单').toBeDefined();
  expectStockPair(rows,
    (row) => row.docType === 'productionIssues' && row.action === 'post' && String(row.docId) === issueId,
    String(doc!.id),
    [await columnOf(connection, 'stock_docs', String(doc!.id))],
    issueId,
  );
}, TIMEOUT);

test('退料过账：A 行写明生成的入库单号，两行理由互指', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const wh = String((await createWarehouse(admin)).id);
  const item = await createItem(connection);
  const product = await createItem(connection);
  await seedBom(connection, product, item);
  const workOrderId = await makeOnlineWorkOrder(admin, connection, product);
  await seedStock(admin, item, wh, 10);
  const issue = await expectStatus(await admin.fetch('/production-issues', write({
    workOrderId, warehouseId: wh, lines: [{ itemId: item, qty: 2 }],
  })), 201);
  const issueId = String(issue.id);
  await expectStatus(await admin.fetch(`/production-issues/${issueId}/post`, write()), 200);
  const knex = await connection.client<Knex>();
  const issueLine = await knex('production_issue_lines').select('id')
    .where({ issue_id: issueId }).first<{ id: string }>();
  expect(issueLine, '领料行').toBeDefined();
  const created = await expectStatus(await admin.fetch('/material-returns', write({
    workOrderId, warehouseId: wh,
    lines: [{ issueLineId: String(issueLine!.id), qty: 1 }],
  })), 201);
  const returnId = String(created.id);
  const key = `r079-ret-${marker()}`;
  await expectStatus(await admin.fetch(`/material-returns/${returnId}/post`, withKey(key)), 200);
  const rows = await logsOf(connection, key);
  const doc = await knex('stock_docs').select('id')
    .where({ material_return_id: returnId }).first<{ id: string }>();
  expect(doc, '退料过账生成入库单').toBeDefined();
  expectStockPair(rows,
    (row) => row.docType === 'materialReturns' && row.action === 'post' && String(row.docId) === returnId,
    String(doc!.id),
    [await columnOf(connection, 'stock_docs', String(doc!.id))],
    returnId,
  );
}, TIMEOUT);

test('质量派单：A 行写明代建工单编号，两行理由互指', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const departmentId = String(dataOf(await expectStatus(await admin.fetch('/departments', write({
    title: `派单部${marker()}`, code: unique('D'), kind: 'department',
  })), 201)).id ?? '');
  await expectStatus(await admin.fetch('/quality/routing-rules', write({
    rules: [{ category: 'process', departmentId }],
  }, 'PUT')), 200);
  const intake = await expectStatus(await admin.fetch('/quality/intake', write({
    channel: 'wechat', contentType: 'text', content: `编造的派单素材 ${marker()}`,
  })), 201);
  const screeningId = String(((dataOf(intake).screening as Row | undefined)?.id) ?? '');
  expect(screeningId).not.toBe('');
  const key = `r079-fqc-${marker()}`;
  const dispatched = await expectStatus(await admin.fetch(
    `/quality/screenings/${screeningId}/dispatch`,
    withKey(key, { category: 'process', severity: 'minor', departmentId }),
  ), 201);
  const ticketId = String(dataOf(dispatched).id);
  const ticketNo = await columnOf(connection, 'fqc_tickets', ticketId, 'code');
  const rows = await logsOf(connection, key);
  expectPair(rows,
    (row) => row.docType === 'fqc' && row.action === 'dispatch' && String(row.docId) === screeningId,
    (row) => row.docType === 'fqc' && row.action === 'create' && String(row.docId) === ticketId,
    [ticketNo, ticketId],
    [screeningId],
  );
}, TIMEOUT);

test('内部生产单下达：补 B 行 workOrders/create，两行理由互指', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const product = await createItem(connection);
  const material = await createItem(connection);
  await seedBom(connection, product, material);
  const departmentId = randomUUID();
  await connection.query.insertInto('departments').values({
    id: departmentId, title: `编造的生产部${marker()}`, active: true, sortOrder: 0,
    createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const created = await expectStatus(await admin.fetch('/internal-production-orders', write({
    productionDepartmentId: departmentId, productionUserId,
    lines: [{ section: 'product', itemId: product, plannedQty: 5, note: null }],
  })), 201);
  const orderId = String(created.id);
  const key = `r079-issue-wo-${marker()}`;
  const issued = await expectStatus(
    await admin.fetch(`/internal-production-orders/${orderId}/issue`, withKey(key)), 200);
  const workOrderIds = issued.workOrderIds as string[];
  expect(workOrderIds?.length, '下达生成工单').toBeGreaterThan(0);
  const rows = await logsOf(connection, key);
  const orderNo = await columnOf(connection, 'internal_production_orders', orderId);
  const a = rows.find((row) =>
    row.docType === 'internalProductionOrders' && row.action === 'issue' && String(row.docId) === orderId);
  expect(a, '内部生产单下达 A 行').toBeDefined();
  for (const workOrderId of workOrderIds) {
    const workOrderNo = await columnOf(connection, 'work_orders', workOrderId);
    expectPair(rows,
      (row) => row === a,
      (row) => row.docType === 'workOrders' && row.action === 'create' && String(row.docId) === workOrderId,
      [workOrderNo],
      [orderNo],
    );
  }
}, TIMEOUT);
