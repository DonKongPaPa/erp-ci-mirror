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
