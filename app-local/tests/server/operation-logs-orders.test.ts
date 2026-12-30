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
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  createPartner,
  createWarehouse,
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { recordOperation } from '../../server/helpers/record-operation.js';
import { REVIEW_FACTORS } from '../../server/providers/order-reviews.js';

/**
 * R-079 接入批次①（订单类）：逐端点验证写请求在同一条 operation_logs 里留下
 * 业务语义的 action 与被写单据的 docId / docNo。真 Postgres 上跑。
 * 动作码、docType、白名单与登记表逐行一致；联系方式只记「改过」。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
type App = Parameters<typeof signIn>[0];
type Connection = Parameters<typeof createItem>[0];

interface LogRow {
  id: string;
  docType: string;
  docId: string | null;
  docNo: string | null;
  action: string;
  changeSummary: string | null;
  actorId: string;
  actorName: string;
  requestId: string;
  reason: string | null;
}

async function logRows(connection: Connection): Promise<LogRow[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as LogRow[];
}

function addedRows(before: LogRow[], after: LogRow[]): LogRow[] {
  const seen = new Set(before.map((row) => String(row.id)));
  return after.filter((row) => !seen.has(String(row.id)));
}

interface ExpectedLog {
  readonly docType: string;
  readonly action: string;
  readonly docId?: string;
  readonly docNo?: string;
}

function expectLog(rows: LogRow[], expected: ExpectedLog): LogRow {
  const row = rows.find((entry) =>
    entry.docType === expected.docType &&
    entry.action === expected.action &&
    (expected.docId === undefined || String(entry.docId) === expected.docId) &&
    (expected.docNo === undefined || String(entry.docNo) === expected.docNo));
  expect(
    row,
    `应有 ${expected.action}/${expected.docType} 的日志；实际：${JSON.stringify(
      rows.map((entry) => ({ docType: entry.docType, action: entry.action, docId: entry.docId })),
    )}`,
  ).toBeDefined();
  return row!;
}

async function adminSession(testApp: App): Promise<TestSession> {
  return await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
}

async function seedEmployee(connection: Connection, userId: string): Promise<void> {
  const existing = await connection.query.selectFrom('employees')
    .select('id').where('userId', '=', userId).execute();
  if (existing.length > 0) return;
  await createEmployee(connection, userId);
}

/** 订单建单要求非空明细；每条测试自己造一个物料。 */
async function makeOrder(
  admin: TestSession,
  connection: Connection,
  kind: 'purchase' | 'sales',
  override: Row = {},
): Promise<Row> {
  const itemId = await createItem(connection);
  return await createOrder(admin, kind, {
    orderDate: '2026-11-20',
    lines: [{ itemId, qty: 2 }],
    ...override,
  });
}

async function seedDepartment(connection: Connection): Promise<string> {
  const id = `dept-${randomUUID()}`;
  await connection.query.insertInto('departments').values({
    id,
    title: '编造的生产部门',
    active: true,
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  }).execute();
  return id;
}

async function seedBom(connection: Connection, productId: string): Promise<void> {
  await connection.query.insertInto('boms').values({
    id: `bom-${randomUUID()}`,
    docNo: `BOM-${unique('R079')}`,
    version: '1.0',
    productId,
    isDefault: false,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    status: 'active',
    remark: '',
    createdById: 'r079-orders-test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
}

async function createQuotation(
  admin: TestSession,
  body: Row = {},
): Promise<Row> {
  const response = await admin.fetch('/quotations', write({
    quoteDate: '2026-11-20',
    lines: [],
    ...body,
  }));
  expect(response.status, `建报价单失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

async function createSubmittedSalesOrder(
  admin: TestSession,
  connection: Connection,
): Promise<Row> {
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    orderDate: '2026-11-20',
    lines: [{ itemId, qty: 10, deliveryDate: '2026-12-20' }],
  });
  const submitted = await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write());
  expect(submitted.status, `提交销售订单失败：${await submitted.clone().text()}`).toBe(200);
  return order;
}

const reviewLines = (): Row[] =>
  REVIEW_FACTORS.map((factor) => ({
    factor, conclusion: `编造结论-${factor}`, note: `编造备注-${factor}`,
  }));

async function createReview(admin: TestSession, salesOrderId: string, reviewerId: string): Promise<Row> {
  const response = await admin.fetch('/order-reviews', write({
    salesOrderId,
    reviewerUserId: reviewerId,
    lines: reviewLines(),
  }));
  expect(response.status, `建评审失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

async function createInternal(
  admin: TestSession,
  departmentId: string,
  productionUserId: string,
  itemId: string,
): Promise<Row> {
  const response = await admin.fetch('/internal-production-orders', write({
    demandDate: '2026-12-01',
    productionDepartmentId: departmentId,
    productionUserId,
    remark: '编造的内部生产单',
    lines: [{ section: 'product', itemId, plannedQty: 20, note: null }],
  }));
  expect(response.status, `建内部生产单失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

// ---- 报价单 5 条 ----

test('POST /quotations → create', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const before = await logRows(connection);
  const row = await createQuotation(admin);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, {
    docType: 'quotations', action: 'create',
    docId: String(row.id), docNo: String(row.docNo),
  });
}, TIMEOUT);

test('PATCH /quotations/:id → update', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const created = await createQuotation(admin);
  const before = await logRows(connection);
  const response = await admin.fetch(`/quotations/${String(created.id)}`, write({
    quoteDate: '2026-11-21', lines: [],
  }, 'PATCH'));
  expect(response.status, `改报价单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'quotations', action: 'update', docId: String(created.id) });
}, TIMEOUT);

test('POST /quotations/:id/confirm → confirm', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const item = await createItem(connection);
  const created = await createQuotation(admin, { lines: [{ itemId: item, qty: 2 }] });
  const before = await logRows(connection);
  const response = await admin.fetch(`/quotations/${String(created.id)}/confirm`, write());
  expect(response.status, `确定报价单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'quotations', action: 'confirm', docId: String(created.id) });
}, TIMEOUT);

test('POST /quotations/:id/create-sales-order → convert', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  await seedEmployee(connection, admin.user.id);
  const item = await createItem(connection);
  const customer = await createPartner(admin, { isCustomer: true });
  const created = await createQuotation(admin, {
    customerId: customer.id, lines: [{ itemId: item, qty: 2 }],
  });
  const confirmed = await admin.fetch(`/quotations/${String(created.id)}/confirm`, write());
  expect(confirmed.status, `确定报价单失败：${await confirmed.clone().text()}`).toBe(200);
  const before = await logRows(connection);
  const response = await admin.fetch(`/quotations/${String(created.id)}/create-sales-order`, write());
  expect(response.status, `转销售订单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'quotations', action: 'convert', docId: String(created.id) });
  // 同一请求里新建的销售订单也留痕，两条记录共用一个 requestId。
  const convertLog = added.find((entry) => entry.action === 'convert')!;
  expect(added.filter((entry) => entry.requestId === convertLog.requestId)).toHaveLength(2);
}, TIMEOUT);

test('POST /quotations/:id/void：不带原因 400 且状态不变，带原因 200 且记下原因', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const created = await createQuotation(admin);
  const before = await logRows(connection);
  const denied = await admin.fetch(`/quotations/${String(created.id)}/void`, write());
  expect(denied.status, '不带原因作废应 400').toBe(400);
  expect((await jsonOf(denied)).error?.reason).toBe('OPLOG_REASON_REQUIRED');
  expect(addedRows(before, await logRows(connection)), '400 时不多一行').toHaveLength(0);

  const reason = '报价重复，协商作废';
  const response = await admin.fetch(`/quotations/${String(created.id)}/void`, write({ reason }));
  expect(response.status, `作废报价单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  const log = expectLog(added, { docType: 'quotations', action: 'void', docId: String(created.id) });
  expect(log.reason, '带原因时原因回读一致').toBe(reason);
}, TIMEOUT);

// ---- 采购订单 5 条 ----

test('POST /purchase-orders → create', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const item = await createItem(connection);
  const before = await logRows(connection);
  const response = await admin.fetch('/purchase-orders', write({
    supplierId: (await createPartner(admin, { isSupplier: true })).id,
    orderDate: '2026-11-20',
    remark: '采购订单操作记录测试',
    lines: [{ itemId: item, qty: 3 }],
  }));
  expect(response.status, `建采购单失败：${await response.clone().text()}`).toBe(201);
  const row = await jsonOf(response);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, {
    docType: 'purchaseOrders', action: 'create',
    docId: String(row.id), docNo: String(row.orderNo),
  });
}, TIMEOUT);

test('PATCH /purchase-orders/:id → update', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const order = await makeOrder(admin, connection, 'purchase');
  const before = await logRows(connection);
  const response = await admin.fetch(`/purchase-orders/${String(order.id)}`, write({
    remark: '改过的备注',
  }, 'PATCH'));
  expect(response.status, `改采购单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'purchaseOrders', action: 'update', docId: String(order.id) });
}, TIMEOUT);

test('POST /purchase-orders/:id/submit → submit', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const order = await makeOrder(admin, connection, 'purchase');
  const before = await logRows(connection);
  const response = await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write());
  expect(response.status, `提交采购单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'purchaseOrders', action: 'submit', docId: String(order.id) });
}, TIMEOUT);

test('POST /purchase-orders/:id/cancel：草稿放弃记 abandonDraft，已提交取消必填原因', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const api = 'purchase-orders';
  const docType = 'purchaseOrders';

  // 草稿放弃没有业务后果：不要原因，动作码 abandonDraft。
  const draft = await makeOrder(admin, connection, 'purchase');
  let before = await logRows(connection);
  const draftRes = await admin.fetch(`/${api}/${String(draft.id)}/cancel`, write());
  expect(draftRes.status, `放弃草稿失败：${await draftRes.clone().text()}`).toBe(200);
  const draftAdded = addedRows(before, await logRows(connection));
  expectLog(draftAdded, { docType, action: 'abandonDraft', docId: String(draft.id) });

  // 已提交订单取消：不带原因 400、状态不变、操作记录不多行。
  const submitted = await makeOrder(admin, connection, 'purchase');
  const subRes = await admin.fetch(`/${api}/${String(submitted.id)}/submit`, write());
  expect(subRes.status, `提交失败：${await subRes.clone().text()}`).toBe(200);
  before = await logRows(connection);
  const denied = await admin.fetch(`/${api}/${String(submitted.id)}/cancel`, write());
  expect(denied.status, '已提交取消不带原因应 400').toBe(400);
  expect((await jsonOf(denied)).error?.reason).toBe('OPLOG_REASON_REQUIRED');
  expect(addedRows(before, await logRows(connection)), '400 时不多行').toHaveLength(0);
  const still = await jsonOf(await admin.fetch(`/${api}/${String(submitted.id)}`));
  expect(String((still.data as Row | undefined)?.status ?? still.status)).toBe('ordered');

  // 带原因取消成功，那一行 reason 对得上。
  const reason = '录错供应商，协商取消';
  const ok = await admin.fetch(`/${api}/${String(submitted.id)}/cancel`, write({ reason }));
  expect(ok.status, `带原因取消失败：${await ok.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  const log = expectLog(added, { docType, action: 'cancel', docId: String(submitted.id) });
  expect(log.reason).toBe(reason);
}, TIMEOUT);

test('POST /purchase-orders/:id/create-receipt → create', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const item = await createItem(connection);
  const warehouse = await createWarehouse(admin);
  const order = await createOrder(admin, 'purchase', {
    orderDate: '2026-11-20', lines: [{ itemId: item, qty: 5 }],
  });
  const submitted = await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write());
  expect(submitted.status, `提交采购单失败：${await submitted.clone().text()}`).toBe(200);
  const before = await logRows(connection);
  const response = await admin.fetch(`/purchase-orders/${String(order.id)}/create-receipt`, write({
    warehouseId: warehouse.id,
  }));
  expect(response.status, `生成入库单失败：${await response.clone().text()}`).toBe(201);
  const stockDoc = await jsonOf(response);
  const added = addedRows(before, await logRows(connection));
  const log = expectLog(added, { docType: 'purchaseOrders', action: 'create', docId: String(order.id) });
  // 服务端在写日志时就把生成的库存单据号放进 changeSummary：前端不必拿 UUID 再查一次。
  const summary = JSON.parse(String(log.changeSummary)) as {
    changed: { field: string; after?: unknown }[];
  };
  const stockEntry = summary.changed.find((entry) => entry.field === 'stockDocId');
  expect(stockEntry?.after).toBe(String(stockDoc.docNo));
  expect(stockEntry?.after).not.toBe(String(stockDoc.id));
}, TIMEOUT);

// ---- 销售订单 5 条 ----

test('POST /sales-orders → create', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const item = await createItem(connection);
  const before = await logRows(connection);
  const response = await admin.fetch('/sales-orders', write({
    customerId: (await createPartner(admin, { isCustomer: true })).id,
    orderDate: '2026-11-20',
    lines: [{ itemId: item, qty: 4 }],
  }));
  expect(response.status, `建销售单失败：${await response.clone().text()}`).toBe(201);
  const row = await jsonOf(response);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, {
    docType: 'salesOrders', action: 'create',
    docId: String(row.id), docNo: String(row.orderNo),
  });
}, TIMEOUT);

test('PATCH /sales-orders/:id → update', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const order = await makeOrder(admin, connection, 'sales');
  const before = await logRows(connection);
  const response = await admin.fetch(`/sales-orders/${String(order.id)}`, write({
    remark: '改过的销售备注',
  }, 'PATCH'));
  expect(response.status, `改销售单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'salesOrders', action: 'update', docId: String(order.id) });
}, TIMEOUT);

test('G21 PATCH /sales-orders/:id：只记实际改动，并包含明细行数量与合计变化', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const item = await createItem(connection);
  const order = await makeOrder(admin, connection, 'sales', {
    orderDate: '2026-11-20',
    remark: '订单测试',
    lines: [{ itemId: item, qty: 20, price: 60, taxRate: 0 }],
  });
  const before = await logRows(connection);
  const response = await admin.fetch(`/sales-orders/${String(order.id)}`, write({
    // 表头原样回传（未变），只有明细数量 20 → 15 变了。
    orderDate: '2026-11-20',
    remark: '订单测试',
    warehouseId: null,
    lines: [{ itemId: item, qty: 15, price: 60, taxRate: 0 }],
  }, 'PATCH'));
  expect(response.status, `改销售单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  const log = expectLog(added, {
    docType: 'salesOrders', action: 'update', docId: String(order.id),
  });
  const summary = JSON.parse(String(log.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
  };
  const byField = new Map(summary.changed.map((entry) => [entry.field, entry]));
  // 未变的表头字段不再混进 changed。
  for (const field of ['orderDate', 'remark', 'warehouseId', 'customerId']) {
    expect(byField.has(field), `${field} 未变，不该进变更摘要`).toBe(false);
  }
  // 明细行的实际改动：数量 20 → 15（不含价格列）。
  const lines = byField.get('lines');
  expect(lines, '变更摘要要包含明细行改动').toBeDefined();
  expect(lines!.before).toEqual([
    expect.objectContaining({ line: 1, itemId: item, qty: 20 }),
  ]);
  expect(lines!.after).toEqual([
    expect.objectContaining({ line: 1, itemId: item, qty: 15 }),
  ]);
  expect(JSON.stringify(lines)).not.toContain('price');
  // 合计变化：20 → 15 件、1200 → 900。
  expect(byField.get('totalQty')).toMatchObject({ before: 20, after: 15 });
  expect(byField.get('taxIncludedTotal')).toMatchObject({ before: 1200, after: 900 });
  expect(byField.get('payableTotal')).toMatchObject({ before: 1200, after: 900 });
}, TIMEOUT);

test('POST /sales-orders/:id/submit → submit', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const order = await makeOrder(admin, connection, 'sales');
  const before = await logRows(connection);
  const response = await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write());
  expect(response.status, `提交销售单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'salesOrders', action: 'submit', docId: String(order.id) });
}, TIMEOUT);

test('POST /sales-orders/:id/cancel：草稿放弃记 abandonDraft，已提交取消必填原因', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const api = 'sales-orders';
  const docType = 'salesOrders';

  const draft = await makeOrder(admin, connection, 'sales');
  let before = await logRows(connection);
  const draftRes = await admin.fetch(`/${api}/${String(draft.id)}/cancel`, write());
  expect(draftRes.status, `放弃草稿失败：${await draftRes.clone().text()}`).toBe(200);
  const draftAdded = addedRows(before, await logRows(connection));
  expectLog(draftAdded, { docType, action: 'abandonDraft', docId: String(draft.id) });

  const submitted = await makeOrder(admin, connection, 'sales');
  const subRes = await admin.fetch(`/${api}/${String(submitted.id)}/submit`, write());
  expect(subRes.status, `提交失败：${await subRes.clone().text()}`).toBe(200);
  before = await logRows(connection);
  const denied = await admin.fetch(`/${api}/${String(submitted.id)}/cancel`, write());
  expect(denied.status, '已提交取消不带原因应 400').toBe(400);
  expect((await jsonOf(denied)).error?.reason).toBe('OPLOG_REASON_REQUIRED');
  expect(addedRows(before, await logRows(connection)), '400 时不多行').toHaveLength(0);
  const still = await jsonOf(await admin.fetch(`/${api}/${String(submitted.id)}`));
  expect(String((still.data as Row | undefined)?.status ?? still.status)).toBe('ordered');

  const reason = '录错客户，协商取消';
  const ok = await admin.fetch(`/${api}/${String(submitted.id)}/cancel`, write({ reason }));
  expect(ok.status, `带原因取消失败：${await ok.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  const log = expectLog(added, { docType, action: 'cancel', docId: String(submitted.id) });
  expect(log.reason).toBe(reason);
}, TIMEOUT);

test('POST /sales-orders/:id/create-issue → create', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const item = await createItem(connection);
  const warehouse = await createWarehouse(admin);
  const order = await createOrder(admin, 'sales', {
    orderDate: '2026-11-20', lines: [{ itemId: item, qty: 5 }],
  });
  const submitted = await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write());
  expect(submitted.status, `提交销售单失败：${await submitted.clone().text()}`).toBe(200);
  const before = await logRows(connection);
  const response = await admin.fetch(`/sales-orders/${String(order.id)}/create-issue`, write({
    warehouseId: warehouse.id,
  }));
  expect(response.status, `生成出库单失败：${await response.clone().text()}`).toBe(201);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'salesOrders', action: 'create', docId: String(order.id) });
}, TIMEOUT);

// ---- 订单评审 5 条 ----

test('POST /order-reviews → create', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  await seedEmployee(connection, admin.user.id);
  const order = await createSubmittedSalesOrder(admin, connection);
  const before = await logRows(connection);
  const row = await createReview(admin, String(order.id), admin.user.id);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'orderReviews', action: 'create', docId: String(row.id) });
}, TIMEOUT);

test('PATCH /order-reviews/:id → update', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  await seedEmployee(connection, admin.user.id);
  const order = await createSubmittedSalesOrder(admin, connection);
  const review = await createReview(admin, String(order.id), admin.user.id);
  const before = await logRows(connection);
  const response = await admin.fetch(`/order-reviews/${String(review.id)}`, write({
    lines: reviewLines(),
  }, 'PATCH'));
  expect(response.status, `改评审失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'orderReviews', action: 'update', docId: String(review.id) });
}, TIMEOUT);

test('POST /order-reviews/:id/submit → submit', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  await seedEmployee(connection, admin.user.id);
  const order = await createSubmittedSalesOrder(admin, connection);
  const review = await createReview(admin, String(order.id), admin.user.id);
  const before = await logRows(connection);
  const response = await admin.fetch(`/order-reviews/${String(review.id)}/submit`, write());
  expect(response.status, `提交评审失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'orderReviews', action: 'submit', docId: String(review.id) });
}, TIMEOUT);

test('POST /order-reviews/:id/confirm → confirm', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  await seedEmployee(connection, admin.user.id);
  const order = await createSubmittedSalesOrder(admin, connection);
  const review = await createReview(admin, String(order.id), admin.user.id);
  const submitted = await admin.fetch(`/order-reviews/${String(review.id)}/submit`, write());
  expect(submitted.status, `提交评审失败：${await submitted.clone().text()}`).toBe(200);
  const before = await logRows(connection);
  const response = await admin.fetch(`/order-reviews/${String(review.id)}/confirm`, write({
    confirmedDeliveryDate: '2026-12-25',
  }));
  expect(response.status, `确认评审失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, { docType: 'orderReviews', action: 'confirm', docId: String(review.id) });
}, TIMEOUT);

test('POST /order-reviews/:id/void：不带原因 400、带原因 200 且记下原因', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  await seedEmployee(connection, admin.user.id);
  const order = await createSubmittedSalesOrder(admin, connection);
  const review = await createReview(admin, String(order.id), admin.user.id);
  const before = await logRows(connection);
  const denied = await admin.fetch(`/order-reviews/${String(review.id)}/void`, write());
  expect(denied.status, '不带原因作废应 400').toBe(400);
  expect((await jsonOf(denied)).error?.reason).toBe('OPLOG_REASON_REQUIRED');
  expect(addedRows(before, await logRows(connection)), '400 时不多行').toHaveLength(0);

  const reason = '评审录错，作废重填';
  const response = await admin.fetch(`/order-reviews/${String(review.id)}/void`, write({ reason }));
  expect(response.status, `作废评审失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  const log = expectLog(added, { docType: 'orderReviews', action: 'void', docId: String(review.id) });
  expect(log.reason).toBe(reason);
}, TIMEOUT);

// ---- 内部生产单 3 条 ----

test('POST /internal-production-orders → create', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  await seedEmployee(connection, admin.user.id);
  const department = await seedDepartment(connection);
  const item = await createItem(connection);
  const before = await logRows(connection);
  const row = await createInternal(admin, department, admin.user.id, item);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, {
    docType: 'internalProductionOrders', action: 'create',
    docId: String(row.id), docNo: String(row.docNo),
  });
}, TIMEOUT);

test('PATCH /internal-production-orders/:id → update', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  await seedEmployee(connection, admin.user.id);
  const department = await seedDepartment(connection);
  const item = await createItem(connection);
  const row = await createInternal(admin, department, admin.user.id, item);
  const before = await logRows(connection);
  const response = await admin.fetch(`/internal-production-orders/${String(row.id)}`, write({
    remark: '改过的内部生产单',
    lines: [{ section: 'product', itemId: item, plannedQty: 30, note: null }],
  }, 'PATCH'));
  expect(response.status, `改内部生产单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, {
    docType: 'internalProductionOrders', action: 'update', docId: String(row.id),
  });
}, TIMEOUT);

test('POST /internal-production-orders/:id/issue → issue', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  await seedEmployee(connection, admin.user.id);
  const department = await seedDepartment(connection);
  const item = await createItem(connection);
  await seedBom(connection, item);
  const row = await createInternal(admin, department, admin.user.id, item);
  const before = await logRows(connection);
  const response = await admin.fetch(`/internal-production-orders/${String(row.id)}/issue`, write());
  expect(response.status, `下达内部生产单失败：${await response.clone().text()}`).toBe(200);
  const added = addedRows(before, await logRows(connection));
  expectLog(added, {
    docType: 'internalProductionOrders', action: 'issue', docId: String(row.id),
  });
}, TIMEOUT);

// ---- 同事务回滚与敏感字段 ----

test('同事务：附件绑定失败时业务写入与操作记录一并回滚', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const item = await createItem(connection);
  // 主线的主数据批次也会给建往来单位留痕，前置条件必须在计数快照之前建好。
  const supplier = await createPartner(admin, { isSupplier: true });
  const before = await logRows(connection);
  const beforeOrders = await connection.query.selectFrom('purchaseOrders').selectAll().execute();
  // recordOperation 在附件绑定之前调用；传入不存在的附件 id 让后续步骤抛错。
  const response = await admin.fetch('/purchase-orders', write({
    supplierId: supplier.id,
    orderDate: '2026-11-20',
    lines: [{ itemId: item, qty: 1 }],
    fileIds: [randomUUID()],
  }));
  expect(response.status, `附件错误应失败：${await response.clone().text()}`).not.toBe(201);
  expect(await logRows(connection), '业务失败不留操作记录').toHaveLength(before.length);
  const afterOrders = await connection.query.selectFrom('purchaseOrders').selectAll().execute();
  expect(afterOrders, '业务写入也回滚').toHaveLength(beforeOrders.length);
}, TIMEOUT);

test('同事务：草稿状态不满足时评审提交失败，不留操作记录', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  await seedEmployee(connection, admin.user.id);
  const order = await createSubmittedSalesOrder(admin, connection);
  const review = await createReview(admin, String(order.id), admin.user.id);
  const before = await logRows(connection);
  // 重复提交：第一次留一行，第二次因 not-draft 抛错且不写日志。
  const first = await admin.fetch(`/order-reviews/${String(review.id)}/submit`, write());
  expect(first.status).toBe(200);
  const afterFirst = await logRows(connection);
  expect(addedRows(before, afterFirst)).toHaveLength(1);
  const second = await admin.fetch(`/order-reviews/${String(review.id)}/submit`, write());
  expect(second.status).toBe(422);
  expect(await logRows(connection), '失败请求不多写一行').toHaveLength(afterFirst.length);
}, TIMEOUT);

test('白名单之外与敏感字段只记「改过」：完整联系方式不落值', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const item = await createItem(connection);
  const phone = `R079-PHONE-${unique('P')}`;
  const address = `R079-ADDRESS-${unique('A')}`;
  const supplier = await createPartner(admin, { isSupplier: true });
  const before = await logRows(connection);
  const response = await admin.fetch('/purchase-orders', write({
    supplierId: supplier.id,
    orderDate: '2026-11-20',
    remark: 'R079-REMARK-记事',
    contactPhone: phone,
    deliveryAddress: address,
    // 登记表白名单之外的字段，值也不应进操作记录。
    orderNo: 'R079-FORGED-NO',
    lines: [{ itemId: item, qty: 1 }],
  }));
  expect(response.status, `建采购单失败：${await response.clone().text()}`).toBe(201);
  const row = await jsonOf(response);
  const added = addedRows(before, await logRows(connection));
  const log = expectLog(added, {
    docType: 'purchaseOrders', action: 'create', docId: String(row.id),
  });
  const summary = JSON.parse(String(log.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
  };
  for (const field of ['contactPhone', 'deliveryAddress']) {
    expect(summary.changed.find((entry) => entry.field === field), `${field} 只记改过`).toEqual({
      field, changed: true,
    });
  }
  expect(summary.changed.find((entry) => entry.field === 'remark'), '备注存改后值').toMatchObject({
    field: 'remark', after: 'R079-REMARK-记事',
  });
  // 全文搜库：联系方式的值和白名单之外字段的值都不出现。
  const dump = JSON.stringify(await logRows(connection));
  expect(dump).not.toContain(phone);
  expect(dump).not.toContain(address);
  expect(dump).not.toContain('R079-FORGED-NO');
  // 操作人来自会话，不是请求体可覆盖。
  expect(log.actorId).toBe(admin.user.id);
  expect(log.actorName).toBe(String(admin.user.name ?? admin.user.id));
  expect(log.reason).toBeNull();
}, TIMEOUT);

test('作废必须带原因：助手直接抛 400 OPLOG_REASON_REQUIRED，且业务写入不留行', async ({ testApp, connection }) => {
  const admin = await adminSession(testApp);
  const knex = await connection.client<Knex>();
  const before = await logRows(connection);
  let error: { status?: string; reason?: string } | undefined;
  try {
    await recordOperation(
      knex,
      { actorId: admin.user.id, actorName: String(admin.user.name ?? admin.user.id) },
      {
        docType: 'quotations',
        docId: `void-without-reason-${randomUUID()}`,
        action: 'void',
        requestId: `r079-void-${randomUUID()}`,
        whitelist: [],
        sensitiveFields: [],
      },
    );
  } catch (caught) {
    error = caught as { status?: string; reason?: string };
  }
  expect(error, '不带原因的作废必须抛错').toBeDefined();
  expect(error?.status, '框架 ApiError 渲染为 400').toBe('INVALID_ARGUMENT');
  expect(error?.reason).toBe('OPLOG_REASON_REQUIRED');
  expect(await logRows(connection), '失败时不写记录').toHaveLength(before.length);
}, TIMEOUT);
