// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { writeBackSalesOrders } from '../../server/providers/finance-writeback.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  createPartner,
  createWarehouse,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * RS-FIN-016 对账单核销闭环：真 Postgres 逐条钉住三条口径。
 * 金额与状态都不是另存一份，而是由已确认财务单行「重算」出来
 * （server/providers/finance-writeback.ts 的 writeBackReconColumns）。
 * 测试数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const ACTIONS = ['view', 'create', 'update', 'confirm', 'void'];
const FINANCE_GRANTS = [
  ...['incomeRecords', 'saleInvoiceRecords', 'receivableRecons', 'payableRecons', 'expenses', 'invoiceReceipts']
    .map((id) => ({ resource: { type: 'composite', id }, actions: ACTIONS.map((action) => ({ action })) })),
  { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'financeView' }] },
  { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'financeView' }] },
];
const num = (value: unknown): number => Number(value);

async function financeUser(admin: TestSession, testApp: Parameters<typeof signIn>[0]): Promise<TestSession> {
  const { session } = await makeRoleUser(admin, testApp, 'r016settlement', FINANCE_GRANTS);
  return session;
}

async function expectStatus(response: Response, status: number): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

/** 对账单要选一张出库单建快照；快照不指明逐单核销金额，核销金额由登记的财务单行决定。 */
async function postedDoc(connection: DatabaseConnection, admin: TestSession): Promise<string> {
  const itemId = await createItem(connection);
  await createWarehouse(admin);
  const id = `doc-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id, docNo: `CK-${unique('SETTLE')}`, docType: 'out', reason: 'sale_out',
    status: 'posted', remark: '', createdById: 'settlement-loop-test',
    createdAt: now, updatedAt: now, postedAt: now,
  }).execute();
  const warehouseRow = await connection.query
    .selectFrom('warehouses').select('id').limit(1).executeTakeFirstOrThrow();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `dl-${randomUUID()}`, docId: id, itemId,
    warehouseId: warehouseRow.id, batchNo: '', qty: 5,
    taxIncludedPrice: 20, taxRate: 13, taxIncludedAmount: 100, note: null,
  }).execute();
  return id;
}

async function confirmedRecon(
  finance: TestSession, connection: DatabaseConnection, admin: TestSession, periodAmount: number,
): Promise<string> {
  const customer = await createPartner(admin, { isCustomer: true });
  const doc = await postedDoc(connection, admin);
  const created = await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-11-28', customerId: customer.id, periodAmount, outStockDocIds: [doc],
  })), 201);
  expect(created.reconStatus).toBe('unsettled');
  expect((await finance.fetch(`/receivable-recons/${String(created.id)}/confirm`, write())).status).toBe(200);
  return String(created.id);
}

async function reconDetail(finance: TestSession, reconId: string): Promise<Row> {
  return await expectStatus(await finance.fetch(`/receivable-recons/${reconId}`, get()), 200);
}

async function createIncome(finance: TestSession, reconId: string, amount: number): Promise<string> {
  const created = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'receivable_recon',
    lines: [{ receivableReconId: reconId, amount }],
  })), 201);
  return String(created.id);
}

async function confirmIncome(finance: TestSession, incomeId: string): Promise<void> {
  const confirmed = await expectStatus(
    await finance.fetch(`/income-records/${incomeId}/confirm`, write()), 200,
  );
  expect(confirmed.status).toBe('confirmed');
}

/** 一张销售订单 + 一张指向它的已过账销售出库单（真库行，用于单/多订单回写判定）。 */
async function orderWithOutDoc(
  admin: TestSession, connection: DatabaseConnection, customerId: string,
): Promise<{ orderId: string; docId: string }> {
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    customerId,
    orderDate: '2026-11-27',
    lines: [{ itemId, qty: 10, price: 100, taxRate: 13 }],
  });
  expect(
    (await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status,
    '测试前置：销售订单必须提交成功',
  ).toBe(200);
  const warehouseRow = await connection.query
    .selectFrom('warehouses').select('id').limit(1).executeTakeFirstOrThrow();
  const docId = `doc-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id: docId, docNo: `CK-${unique('FALL')}`, docType: 'out', reason: 'sales_issue',
    sourceType: 'sales_order', sourceId: String(order.id),
    status: 'posted', remark: '', createdById: 'settlement-loop-test',
    createdAt: now, updatedAt: now, postedAt: now,
  }).execute();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `dl-${randomUUID()}`, docId, itemId,
    warehouseId: warehouseRow.id, batchNo: '', qty: 10,
    taxIncludedPrice: 100, taxRate: 13, taxIncludedAmount: 1000, note: null,
  }).execute();
  return { orderId: String(order.id), docId };
}

async function confirmedReconFor(
  finance: TestSession,
  customerId: string,
  docIds: readonly string[],
  settled?: Readonly<Record<string, number>>,
): Promise<Row> {
  const created = await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-11-28', customerId, periodAmount: 1000, outStockDocIds: [...docIds],
    ...(settled === undefined ? {} : { settledAmounts: settled }),
  })), 201);
  await expectStatus(await finance.fetch(`/receivable-recons/${String(created.id)}/confirm`, write()), 200);
  return created;
}

async function salesOrderAmounts(
  admin: TestSession, orderId: string,
): Promise<{ received: number; invoiced: number }> {
  const detail = await expectStatus(await admin.fetch(`/sales-orders/${orderId}`, get()), 200);
  return { received: num(detail.receivedAmount ?? 0), invoiced: num(detail.invoicedAmount ?? 0) };
}

test('① 绑定对账单后核销金额更新：本期 1000 的收入记录 300 回写 reconciledIncomeAmount', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const reconId = await confirmedRecon(finance, connection, admin, 1000);
  const before = await reconDetail(finance, reconId);
  expect(before.reconciledIncomeAmount).toBe(0);

  const incomeId = await createIncome(finance, reconId, 300);
  const afterConfirm = await reconDetail(finance, reconId);
  expect(afterConfirm.reconciledIncomeAmount, '草稿未确认，不应改动核销金额').toBe(0);
  await confirmIncome(finance, incomeId);
  const after = await reconDetail(finance, reconId);
  expect(after.reconciledIncomeAmount).toBe(300);

  // 对照组：金额来自这条绑定记录的明细，不是常量。
  const knex = await connection.client<Knex>();
  const line = await knex('income_record_lines').select('amount').where({ record_id: incomeId }).first();
  expect(num(line?.amount)).toBe(300);
}, TIMEOUT);

test('② 核销状态随之变化：unsettled → partial → settled，两列都到齐才 settled', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const reconId = await confirmedRecon(finance, connection, admin, 1000);
  expect((await reconDetail(finance, reconId)).reconStatus).toBe('unsettled');

  await confirmIncome(finance, await createIncome(finance, reconId, 300));
  let detail = await reconDetail(finance, reconId);
  expect(detail.reconciledIncomeAmount).toBe(300);
  expect(detail.reconStatus).toBe('partial');

  await confirmIncome(finance, await createIncome(finance, reconId, 700));
  detail = await reconDetail(finance, reconId);
  expect(detail.reconciledIncomeAmount).toBe(1000);
  // #648 定的口径：只到收款腿不算 settled，开票腿必须也到齐。
  expect(detail.reconStatus).toBe('partial');

  const invoiced = await expectStatus(await finance.fetch('/sale-invoice-records', write({
    invoiceDate: '2026-11-28', bindMode: 'receivable_recon', invoiceNo: `FP-${unique('SETTLE')}`,
    lines: [{ receivableReconId: reconId, amount: 1000 }],
  })), 201);
  expect((await finance.fetch(`/sale-invoice-records/${String(invoiced.id)}/confirm`, write())).status).toBe(200);
  detail = await reconDetail(finance, reconId);
  expect(detail.reconciledIncomeAmount).toBe(1000);
  expect(detail.reconciledInvoiceAmount).toBe(1000);
  expect(detail.reconStatus).toBe('settled');
}, TIMEOUT);

test('③ 重复核销不叠加：同一记录重复绑定同一对账单、重复触发回写，金额仍是 300', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const reconId = await confirmedRecon(finance, connection, admin, 1000);

  // 同一条草稿记录反复改绑同一张对账单：PATCH 是整单替换，明细不会越改越多。
  const incomeId = await createIncome(finance, reconId, 300);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const patched = await expectStatus(await finance.fetch(`/income-records/${incomeId}`, write({
      lines: [{ receivableReconId: reconId, amount: 300 }],
    }, 'PATCH')), 200);
    expect(patched.lines).toHaveLength(1);
    expect(patched.totalAmount).toBe(300);
  }
  await confirmIncome(finance, incomeId);
  expect((await reconDetail(finance, reconId)).reconciledIncomeAmount).toBe(300);

  // 重复触发同一张收入记录的回写（不是新建记录）：重算不应把 300 加成 600。
  const knex = await connection.client<Knex>();
  await writeBackSalesOrders(knex, 'income', [], [reconId]);
  await writeBackSalesOrders(knex, 'income', [], [reconId]);

  const detail = await reconDetail(finance, reconId);
  expect(detail.reconciledIncomeAmount, '重复回写仍应是这一条明细的 300').toBe(300);
  expect(detail.reconStatus).toBe('partial');
  const row = await knex('receivable_recons')
    .select('reconciled_income_amount').where({ id: reconId }).first();
  expect(num(row?.reconciled_income_amount), '库里的列也不能叠加').toBe(300);
  const lines = await knex('income_record_lines').select('id').where({ record_id: incomeId });
  expect(lines, '重复绑定不得插入第二条明细').toHaveLength(1);

  // 重复 confirm 被拒，也不能借失败路径再回写一次。
  const again = await finance.fetch(`/income-records/${incomeId}/confirm`, write());
  expect(again.status).toBe(422);
  expect((await jsonOf(again)).error?.reason).toBe('FINANCE_NOT_DRAFT');
  expect((await reconDetail(finance, reconId)).reconciledIncomeAmount).toBe(300);
}, TIMEOUT);

test('④ 收款回写补白：单订单对账单逐单核销为空，确认收款全额回写订单已收，开票回写已开', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  await createWarehouse(admin);
  const { orderId, docId } = await orderWithOutDoc(admin, connection, String(customer.id));
  const recon = await confirmedReconFor(finance, String(customer.id), [docId]);
  for (const line of recon.snapshotLines as Row[]) {
    expect(line.settledAmount, '前置：逐单核销金额为空').toBeNull();
  }
  const reconId = String(recon.id);

  await confirmIncome(finance, await createIncome(finance, reconId, 400));
  expect((await salesOrderAmounts(admin, orderId)).received, '第一笔 400 写回订单已收').toBe(400);
  await confirmIncome(finance, await createIncome(finance, reconId, 600));
  const afterIncome = await salesOrderAmounts(admin, orderId);
  expect(afterIncome.received, '两笔之和 1000 写回订单已收').toBe(1000);
  expect(afterIncome.invoiced, '只确认收款不动已开').toBe(0);

  const invoiced = await expectStatus(await finance.fetch('/sale-invoice-records', write({
    invoiceDate: '2026-11-28', bindMode: 'receivable_recon', invoiceNo: `FP-${unique('FALL')}`,
    lines: [{ receivableReconId: reconId, amount: 1000 }],
  })), 201);
  await expectStatus(
    await finance.fetch(`/sale-invoice-records/${String(invoiced.id)}/confirm`, write()), 200,
  );
  const afterInvoice = await salesOrderAmounts(admin, orderId);
  expect(afterInvoice.received, '开票不动已收').toBe(1000);
  expect(afterInvoice.invoiced, '已确认开票金额写回订单已开').toBe(1000);
}, TIMEOUT);

test('⑤ 多订单对账单逐单核销为空：收款确认不回写任何订单', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  await createWarehouse(admin);
  const first = await orderWithOutDoc(admin, connection, String(customer.id));
  const second = await orderWithOutDoc(admin, connection, String(customer.id));
  const recon = await confirmedReconFor(finance, String(customer.id), [first.docId, second.docId]);
  const reconId = String(recon.id);

  await confirmIncome(finance, await createIncome(finance, reconId, 500));
  expect((await reconDetail(finance, reconId)).reconciledIncomeAmount).toBe(500);
  expect((await salesOrderAmounts(admin, first.orderId)).received, '多订单不兜底：第一张仍 0').toBe(0);
  expect((await salesOrderAmounts(admin, second.orderId)).received, '多订单不兜底：第二张仍 0').toBe(0);
}, TIMEOUT);

test('⑥ 单订单对账单填 0 与留空等价：核销金额接受 0，确认收款仍全额回写', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  await createWarehouse(admin);
  const { orderId, docId } = await orderWithOutDoc(admin, connection, String(customer.id));
  const recon = await confirmedReconFor(
    finance, String(customer.id), [docId], { [docId]: 0 },
  );
  expect(
    (recon.snapshotLines as Row[])[0]?.settledAmount,
    '填 0 被接受并回读为 0',
  ).toBe(0);

  await confirmIncome(finance, await createIncome(finance, String(recon.id), 400));
  expect((await salesOrderAmounts(admin, orderId)).received, '填 0 与留空等价，全额回写').toBe(400);
}, TIMEOUT);

test('⑦ 单订单对账单填了非零核销金额：按明示金额回写，不覆盖为全额', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  await createWarehouse(admin);
  const { orderId, docId } = await orderWithOutDoc(admin, connection, String(customer.id));
  const recon = await confirmedReconFor(
    finance, String(customer.id), [docId], { [docId]: 250 },
  );

  await confirmIncome(finance, await createIncome(finance, String(recon.id), 400));
  expect((await salesOrderAmounts(admin, orderId)).received, '明示 250 优先于全额 400').toBe(250);
}, TIMEOUT);
