// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  get,
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  withdrawalBlockers,
  type WithdrawalBlockerKind,
} from '../../server/providers/orders.js';
import type { Knex } from 'knex';

/**
 * R-134 第二部分：撤回提交回到草稿；有未作废评审或任何下游单据时拒绝并写清挡着的单号；
 * 客户确认的登记与凭据保留。真 Postgres 上跑。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PATH = '/sales-orders';
const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n客户确认凭据');
type Connection = Parameters<typeof createItem>[0];

interface LogRow {
  id: string;
  docType: string;
  docId: string | null;
  action: string;
  changeSummary: string | null;
  reason: string | null;
}

interface Change {
  field: string;
  before?: unknown;
  after?: unknown;
}

async function logRows(connection: Connection): Promise<LogRow[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as LogRow[];
}

function addedLogs(before: readonly LogRow[], after: readonly LogRow[], orderId: string): LogRow[] {
  const seen = new Set(before.map((row) => String(row.id)));
  return after.filter((row) =>
    !seen.has(String(row.id)) && row.docType === 'salesOrders' && String(row.docId) === orderId);
}

function changesOf(log: LogRow): Change[] {
  const parsed = JSON.parse(String(log.changeSummary)) as { changed?: Change[] };
  return parsed.changed ?? [];
}

function changeOf(log: LogRow, field: string): Change | undefined {
  return changesOf(log).find((entry) => entry.field === field);
}

async function submittedSalesOrder(
  admin: TestSession,
  connection: Connection,
): Promise<{ id: string; itemId: string; lineId: string; orderNo: string }> {
  const itemId = await createItem(connection);
  const created = await createOrder(admin, 'sales', {
    lines: [{ itemId, qty: 2 }],
  });
  const id = String(created.id);
  const lineId = String((created.lines as Row[])[0]?.id ?? '');
  const submitted = await admin.fetch(`${PATH}/${id}/submit`, write());
  expect(submitted.status, `提交失败：${await submitted.clone().text()}`).toBe(200);
  return { id, itemId, lineId, orderNo: String(created.orderNo) };
}

function writeAsLocale(body: unknown, locale: string): RequestInit {
  const init = write(body);
  return {
    ...init,
    headers: {
      ...(init.headers as Record<string, string>),
      'accept-language': locale,
    },
  };
}

interface ErrorPayload {
  reason?: string;
  message?: string;
  metadata?: { blockers?: unknown; reason?: string };
  localizedMessage?: { locale?: string; message?: string };
}

function errorOf(body: Row): ErrorPayload {
  return (body.error ?? {}) as unknown as ErrorPayload;
}

async function expectBlocked(
  admin: TestSession,
  id: string,
  docNo: string,
  categoryText: string,
  kind: Exclude<WithdrawalBlockerKind, 'order_review'>,
): Promise<Row> {
  const response = await admin.fetch(
    `${PATH}/${id}/withdraw-submit`,
    writeAsLocale({ reason: '提交后发现数量错了' }, 'zh-CN'),
  );
  expect(response.status, `应被拒：${await response.clone().text()}`).toBe(422);
  const body = await jsonOf(response);
  const error = errorOf(body);
  expect(error.reason).toBe('ORDER_WITHDRAW_BLOCKED');
  expect(error.message ?? '', '服务端原始消息不含中文').not.toMatch(/[\u4e00-\u9fff]/u);
  const localized = error.localizedMessage?.message ?? '';
  expect(localized, '提示里要写清是哪一类').toContain(categoryText);
  expect(localized, '提示里要有挡着的单号').toContain(docNo);
  expect(error.metadata?.blockers).toEqual([{ kind, docNo }]);
  const detail = await jsonOf(await admin.fetch(`${PATH}/${id}`, get()));
  expect(detail.status).toBe('ordered');
  expect(detail.submittedAt).not.toBeNull();
  expect(detail.withdrawable).toBe(false);
  return body;
}

async function seedReview(
  connection: Connection,
  orderId: string,
  status = 'draft',
  reviewerUserId = 'reviewer-r134',
  reviewedAt = new Date('2026-12-22T02:30:00.000Z'),
): Promise<string> {
  const id = `review-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('orderReviews').values({
    id,
    salesOrderId: orderId,
    kind: 'sales',
    status,
    reviewerUserId,
    reviewedAt,
    createdById: reviewerUserId,
    createdAt: now,
    updatedAt: now,
  }).execute();
  return id;
}

async function seedStockDoc(
  connection: Connection, orderId: string, docNo: string, status = 'draft',
): Promise<void> {
  const now = new Date();
  await connection.query.insertInto('stockDocs').values({
    id: `stock-${randomUUID()}`,
    docNo,
    docType: 'out',
    reason: 'sales_issue',
    status,
    sourceType: 'sales_order',
    sourceId: orderId,
    createdById: 'warehouse-r134',
    createdAt: now,
    updatedAt: now,
  }).execute();
}

async function seedIncome(
  connection: Connection, orderId: string, docNo: string, status = 'draft',
): Promise<void> {
  const now = new Date();
  const recordId = `income-${randomUUID()}`;
  await connection.query.insertInto('incomeRecords').values({
    id: recordId,
    docNo,
    incomeDate: '2026-12-22',
    status,
    bindMode: 'sale_order',
    createdById: 'finance-r134',
    createdAt: now,
    updatedAt: now,
  }).execute();
  await connection.query.insertInto('incomeRecordLines').values({
    id: `income-line-${randomUUID()}`,
    recordId,
    salesOrderId: orderId,
    orderPayableAmount: 100,
    amount: 100,
  }).execute();
}

async function seedInvoice(
  connection: Connection, orderId: string, docNo: string, status = 'draft',
): Promise<void> {
  const now = new Date();
  const recordId = `invoice-${randomUUID()}`;
  await connection.query.insertInto('saleInvoiceRecords').values({
    id: recordId,
    docNo,
    invoiceDate: '2026-12-22',
    status,
    bindMode: 'sale_order',
    createdById: 'finance-r134',
    createdAt: now,
    updatedAt: now,
  }).execute();
  await connection.query.insertInto('saleInvoiceRecordLines').values({
    id: `invoice-line-${randomUUID()}`,
    recordId,
    salesOrderId: orderId,
    orderPayableAmount: 100,
    amount: 100,
  }).execute();
}

async function seedExpense(
  connection: Connection, orderId: string, docNo: string, status = 'draft',
): Promise<void> {
  const now = new Date();
  const recordId = `expense-${randomUUID()}`;
  await connection.query.insertInto('expenseRecords').values({
    id: recordId,
    docNo,
    expenseDate: '2026-12-22',
    status,
    bindMode: 'none',
    createdById: 'finance-r134',
    createdAt: now,
    updatedAt: now,
  }).execute();
  await connection.query.insertInto('expenseRecordLines').values({
    id: `expense-line-${randomUUID()}`,
    recordId,
    purchaseOrderId: 'po-dummy-r134',
    orderPayableAmount: 100,
    amount: 100,
    salesOrderId: orderId,
  }).execute();
}

async function seedReturn(
  connection: Connection, orderId: string, docNo: string, status = 'draft',
): Promise<void> {
  const now = new Date();
  await connection.query.insertInto('returnDocs').values({
    id: `return-${randomUUID()}`,
    docNo,
    docType: 'sales',
    sourceType: 'order',
    sourceId: orderId,
    status,
    createdById: 'warehouse-r134',
    createdAt: now,
    updatedAt: now,
  }).execute();
}

async function seedPurchaseRequest(
  connection: Connection,
  options: {
    readonly orderId?: string;
    readonly lineId?: string;
    readonly docNo: string;
    readonly status?: string;
    readonly itemId: string;
  },
): Promise<void> {
  const now = new Date();
  const requestId = `pr-${randomUUID()}`;
  await connection.query.insertInto('purchaseRequests').values({
    id: requestId,
    docNo: options.docNo,
    requestDate: '2026-12-22',
    departmentId: 'dept-r134',
    requesterUserId: 'planner-r134',
    description: '',
    status: options.status ?? 'draft',
    salesOrderId: options.orderId ?? null,
    createdById: 'planner-r134',
    createdAt: now,
    updatedAt: now,
  }).execute();
  await connection.query.insertInto('purchaseRequestLines').values({
    id: `prl-${randomUUID()}`,
    requestId,
    itemId: options.itemId,
    qty: 1,
    salesOrderLineId: options.lineId ?? null,
  }).execute();
}

async function seedWorkOrder(
  connection: Connection, orderId: string, docNo: string, itemId: string,
): Promise<void> {
  const now = new Date();
  await connection.query.insertInto('workOrders').values({
    id: `work-${randomUUID()}`,
    docNo,
    salesOrderId: orderId,
    productId: itemId,
    planQty: 1,
    lockedBomId: 'bom-r134',
    lockedBomVersion: '1.0',
    status: 'issued',
    remark: '',
    createdById: 'planner-r134',
    createdAt: now,
    updatedAt: now,
  }).execute();
}

async function seedInternalOrder(
  connection: Connection, orderId: string, docNo: string,
): Promise<void> {
  const now = new Date();
  await connection.query.insertInto('internalProductionOrders').values({
    id: `internal-${randomUUID()}`,
    docNo,
    demandDate: null,
    productionDepartmentId: 'dept-r134',
    productionUserId: 'planner-r134',
    salesOrderId: orderId,
    status: 'draft',
    remark: '',
    createdById: 'planner-r134',
    createdAt: now,
    updatedAt: now,
  }).execute();
}

test('撤回提交成功：回到草稿、提交时间清空、客户确认登记与凭据保留、有操作记录', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const form = new FormData();
  form.append('file', new File([PDF_BYTES], '客户确认.pdf', { type: 'application/pdf' }));
  form.append('category', 'customer_confirmation');
  const uploaded = await jsonOf(await admin.fetch('/doc-files', {
    method: 'POST', headers: { origin: 'http://localhost' }, body: form,
  }));
  const registered = await admin.fetch(`${PATH}/${order.id}/customer-confirmation`, write({
    method: 'wechat',
    confirmedAt: '2026-12-22T10:30:00+08:00',
    note: '微信确认',
    fileIds: [uploaded.id],
  }));
  expect(registered.status, `登记失败：${await registered.clone().text()}`).toBe(200);
  const before = await jsonOf(await admin.fetch(`${PATH}/${order.id}`, get()));
  expect(before.withdrawable).toBe(true);

  const logsBefore = await logRows(connection);
  const response = await admin.fetch(`${PATH}/${order.id}/withdraw-submit`, write({
    reason: '提交后发现数量错了',
  }));
  expect(response.status, `撤失败：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  expect(body).toMatchObject({
    status: 'draft',
    submittedAt: null,
    customerConfirmMethod: 'wechat',
    customerConfirmNote: '微信确认',
    customerConfirmedById: admin.user.id,
  });
  expect(body.customerConfirmedAt).toBe(before.customerConfirmedAt);
  expect((body.files as Row[]).map((file) => ({
    id: file.id, category: file.category,
  }))).toEqual([{ id: uploaded.id, category: 'customer_confirmation' }]);

  const stored = await connection.query.selectFrom('salesOrders').selectAll()
    .where('id', '=', order.id).executeTakeFirstOrThrow();
  expect(stored.status).toBe('draft');
  expect(stored.submittedAt).toBeNull();
  expect(stored.customerConfirmMethod).toBe('wechat');
  expect(stored.customerConfirmNote).toBe('微信确认');

  const added = addedLogs(logsBefore, await logRows(connection), order.id);
  expect(added).toHaveLength(1);
  expect(added[0]).toMatchObject({
    action: 'withdrawSubmit', reason: '提交后发现数量错了',
  });
  expect(changeOf(added[0]!, 'status')).toMatchObject({
    before: 'ordered', after: 'draft',
  });
  expect(changeOf(added[0]!, 'submittedAt')).toMatchObject({
    before: before.submittedAt, after: null,
  });

  // 回到草稿后可以改明细，再确认重走提交。
  const changed = await admin.fetch(`${PATH}/${order.id}`, write({
    lines: [{ itemId: order.itemId, qty: 5 }],
  }, 'PATCH'));
  expect(changed.status, `草稿改明细失败：${await changed.clone().text()}`).toBe(200);
  const resubmitted = await admin.fetch(`${PATH}/${order.id}/submit`, write());
  expect(resubmitted.status, `再次提交失败：${await resubmitted.clone().text()}`).toBe(200);
  expect(await jsonOf(resubmitted)).toMatchObject({ status: 'ordered' });
}, TIMEOUT);

test('撤回提交只对已提交的订单：草稿被拒', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', { lines: [{ itemId: item, qty: 1 }] });
  const response = await admin.fetch(`${PATH}/${String(order.id)}/withdraw-submit`, write({
    reason: '草稿没有可撤回的提交',
  }));
  expect(response.status).toBe(422);
  expect((await jsonOf(response)).error?.reason).toBe('ORDER_NOT_SUBMITTED');
}, TIMEOUT);

test('撤回提交必须带原因：空原因与空白原因都 400，状态不变', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  for (const body of [{}, { reason: '   ' }]) {
    const response = await admin.fetch(`${PATH}/${order.id}/withdraw-submit`, write(body));
    expect(response.status, `无原因应 400：${await response.clone().text()}`).toBe(400);
    expect((await jsonOf(response)).error?.reason).toBe('INVALID_INPUT');
  }
  const detail = await jsonOf(await admin.fetch(`${PATH}/${order.id}`, get()));
  expect(detail.status).toBe('ordered');
  expect(detail.submittedAt).not.toBeNull();
}, TIMEOUT);

test('有未作废的订单评审时被拒：结构化结果带评审人与时间、不摆评审 id；作废评审不挡', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const reviewer = await connection.query.selectFrom('user').select('name')
    .where('id', '=', admin.user.id).executeTakeFirstOrThrow();
  const reviewerName = String(reviewer.name ?? '');
  const reviewId = await seedReview(connection, order.id, 'draft', admin.user.id);
  const knex = await connection.client<Knex>();
  const blockers = await withdrawalBlockers(knex, order.id);
  expect(blockers).toEqual([{
    kind: 'order_review',
    reviewer: reviewerName,
    at: '2026-12-22T02:30:00.000Z',
  }]);
  expect(JSON.stringify(blockers)).not.toContain(reviewId);
  const response = await admin.fetch(
    `${PATH}/${order.id}/withdraw-submit`,
    writeAsLocale({ reason: '提交后发现数量错了' }, 'zh-CN'),
  );
  expect(response.status, `应被拒：${await response.clone().text()}`).toBe(422);
  const body = await jsonOf(response);
  const error = errorOf(body);
  expect(error.reason).toBe('ORDER_WITHDRAW_BLOCKED');
  expect(error.metadata?.blockers).toEqual(blockers);
  const localized = error.localizedMessage?.message ?? '';
  expect(localized).toBe(`不能撤回提交：订单评审（${reviewerName}，2026-12-22 10:30）。`);
  expect(JSON.stringify(body), '不该把评审内部编号摆到响应里').not.toContain(reviewId);

  await connection.query.updateTable('orderReviews')
    .set({ status: 'void', updatedAt: new Date() })
    .where('id', '=', reviewId).execute();
  const retry = await admin.fetch(`${PATH}/${order.id}/withdraw-submit`, write({
    reason: '评审作废后重试',
  }));
  expect(retry.status, `作废评审不该挡：${await retry.clone().text()}`).toBe(200);
  expect((await jsonOf(retry)).status).toBe('draft');
}, TIMEOUT);

test('订单评审没有评审人姓名时只显示提交时间（不显示 id）', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const reviewId = await seedReview(connection, order.id, 'draft', 'missing-reviewer-r134');
  const knex = await connection.client<Knex>();
  expect(await withdrawalBlockers(knex, order.id)).toEqual([{
    kind: 'order_review',
    reviewer: null,
    at: '2026-12-22T02:30:00.000Z',
  }]);
  const response = await admin.fetch(
    `${PATH}/${order.id}/withdraw-submit`,
    writeAsLocale({ reason: '提交后发现数量错了' }, 'zh-CN'),
  );
  expect(response.status, `应被拒：${await response.clone().text()}`).toBe(422);
  const body = await jsonOf(response);
  const error = errorOf(body);
  expect(error.localizedMessage?.message).toBe('不能撤回提交：订单评审（2026-12-22 10:30）。');
  expect(JSON.stringify(body)).not.toContain(reviewId);
}, TIMEOUT);

test('阻挡提示按请求语言翻译：中文与英文，服务层结构化结果不拼中文', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const docNo = unique('CK-LANG');
  await seedStockDoc(connection, order.id, docNo, 'draft');

  const zhResponse = await admin.fetch(
    `${PATH}/${order.id}/withdraw-submit`,
    writeAsLocale({ reason: '提交后发现数量错了' }, 'zh-CN'),
  );
  expect(zhResponse.status).toBe(422);
  const zhError = errorOf(await jsonOf(zhResponse));
  expect(zhError.localizedMessage).toMatchObject({ locale: 'zh-CN' });
  expect(zhError.localizedMessage?.message).toBe(`不能撤回提交：出库单 ${docNo}。`);
  expect(zhError.metadata?.blockers).toEqual([{ kind: 'stock_doc', docNo }]);

  const enResponse = await admin.fetch(
    `${PATH}/${order.id}/withdraw-submit`,
    writeAsLocale({ reason: 'wrong quantity' }, 'en-US'),
  );
  expect(enResponse.status).toBe(422);
  const enError = errorOf(await jsonOf(enResponse));
  expect(enError.localizedMessage).toMatchObject({ locale: 'en-US' });
  expect(enError.localizedMessage?.message)
    .toBe(`Cannot withdraw the submission: Outbound document ${docNo}.`);
  expect(enError.metadata?.blockers).toEqual([{ kind: 'stock_doc', docNo }]);
}, TIMEOUT);

test('有未作废的出库单时被拒，提示带出库单号；已作废出库单不挡', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const docNo = unique('CK-R134');
  await seedStockDoc(connection, order.id, docNo, 'draft');
  await expectBlocked(admin, order.id, docNo, '出库单', 'stock_doc');

  await connection.query.updateTable('stockDocs')
    .set({ status: 'void', updatedAt: new Date() })
    .where('sourceId', '=', order.id).execute();
  const response = await admin.fetch(`${PATH}/${order.id}/withdraw-submit`, write({
    reason: '出库单作废后重试',
  }));
  expect(response.status, `作废出库单不该挡：${await response.clone().text()}`).toBe(200);
}, TIMEOUT);

test('有收款记录引用时被拒，提示带收款单号', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const docNo = unique('SK-R134');
  await seedIncome(connection, order.id, docNo, 'draft');
  await expectBlocked(admin, order.id, docNo, '收款单', 'income_record');
}, TIMEOUT);

test('有开票记录引用时被拒，提示带开票单号', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const docNo = unique('KP-R134');
  await seedInvoice(connection, order.id, docNo, 'draft');
  await expectBlocked(admin, order.id, docNo, '开票单', 'sale_invoice_record');
}, TIMEOUT);

test('有支出记录引用时被拒，提示带支出单号', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const docNo = unique('ZC-R134');
  await seedExpense(connection, order.id, docNo, 'draft');
  await expectBlocked(admin, order.id, docNo, '支出单', 'expense_record');
}, TIMEOUT);

test('有销售退货单引用时被拒，提示带退货单号', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const docNo = unique('XT-R134');
  await seedReturn(connection, order.id, docNo, 'draft');
  await expectBlocked(admin, order.id, docNo, '销售退货单', 'sales_return');
}, TIMEOUT);

test('请购单头带销售订单来源时被拒，提示带请购单号', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const docNo = unique('QG-R134');
  await seedPurchaseRequest(connection, {
    orderId: order.id, docNo, itemId: order.itemId,
  });
  await expectBlocked(admin, order.id, docNo, '请购单', 'purchase_request');
}, TIMEOUT);

test('请购单明细行带销售订单行来源时也被拒，提示带请购单号', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const docNo = unique('QGL-R134');
  await seedPurchaseRequest(connection, {
    lineId: order.lineId, docNo, itemId: order.itemId,
  });
  await expectBlocked(admin, order.id, docNo, '请购单', 'purchase_request');
}, TIMEOUT);

test('有工单引用时被拒，提示带工单号', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const docNo = unique('GD-R134');
  await seedWorkOrder(connection, order.id, docNo, order.itemId);
  await expectBlocked(admin, order.id, docNo, '工单', 'work_order');
}, TIMEOUT);

test('有内部生产订单引用时被拒，提示带内部生产订单号', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const docNo = unique('SC-R134');
  await seedInternalOrder(connection, order.id, docNo);
  await expectBlocked(admin, order.id, docNo, '内部生产订单', 'internal_production_order');
}, TIMEOUT);

test('有采购订单把它绑为上游时被拒，提示带采购订单号', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  const purchase = await createOrder(admin, 'purchase', {
    upstreamSalesOrderId: order.id,
    lines: [{ itemId: order.itemId, qty: 1 }],
  });
  const response = await admin.fetch(
    `${PATH}/${order.id}/withdraw-submit`,
    writeAsLocale({ reason: '采购已引用' }, 'zh-CN'),
  );
  expect(response.status).toBe(422);
  const body = await jsonOf(response);
  const error = errorOf(body);
  expect(error.reason).toBe('ORDER_WITHDRAW_BLOCKED');
  expect(error.localizedMessage?.message)
    .toBe(`不能撤回提交：采购订单 ${String(purchase.orderNo)}。`);
  expect(error.metadata?.blockers).toEqual([{
    kind: 'purchase_order', docNo: String(purchase.orderNo),
  }]);
}, TIMEOUT);

test('已作废的收款、开票、支出、退货与请购单都不挡撤回', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const order = await submittedSalesOrder(admin, connection);
  await seedIncome(connection, order.id, unique('SK-VOID'), 'void');
  await seedInvoice(connection, order.id, unique('KP-VOID'), 'void');
  await seedExpense(connection, order.id, unique('ZC-VOID'), 'void');
  await seedReturn(connection, order.id, unique('XT-VOID'), 'void');
  await seedPurchaseRequest(connection, {
    orderId: order.id, docNo: unique('QG-VOID'), status: 'void', itemId: order.itemId,
  });
  const response = await admin.fetch(`${PATH}/${order.id}/withdraw-submit`, write({
    reason: '作废的下游单据不该挡',
  }));
  expect(response.status, `作废单据不该挡：${await response.clone().text()}`).toBe(200);
  expect((await jsonOf(response)).status).toBe('draft');
}, TIMEOUT);
