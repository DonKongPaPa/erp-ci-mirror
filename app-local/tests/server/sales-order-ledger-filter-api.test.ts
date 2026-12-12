// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  get,
  jsonOf,
  unique,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-022 第 5 条：销售订单详情六个台账页签的按订单过滤。
 * 每张表都造本单与别单两行，断言带 salesOrderId 只回本单、不带时两行都在 ——
 * 这样把服务端筛选整段删掉时测试会红，而不是恒真。数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const DAY = '2026-11-30';

type Connection = Parameters<typeof createItem>[0];

async function insert(connection: Connection, table: string, row: Record<string, unknown>): Promise<void> {
  await connection.query.insertInto(table).values(row).execute();
}

const header = (id: string, docNo: string, orderId: string) => ({
  id,
  docNo,
  createdById: 'r022-ledger-test',
  createdAt: new Date(),
  updatedAt: new Date(),
  sourceId: orderId,
});

test('六个列表端点按 salesOrderId 只回本单单据；不带参数时两单都在', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const first = unique('so-first');
  const second = unique('so-second');
  const now = new Date();

  const stock = [first, second].map((orderId, index) => ({
    ...header(`stock-${index}`, `R022-CK-${index}`, orderId),
    docType: 'out',
    reason: 'sale_order',
    status: 'draft',
    sourceType: 'sales_order',
  }));
  const returns = [first, second].map((orderId, index) => ({
    ...header(`return-${index}`, `R022-XT-${index}`, orderId),
    docType: 'sales',
    sourceType: 'order',
    status: 'draft',
  }));
  const income = [first, second].map((orderId, index) => ({
    id: `income-${index}`, docNo: `R022-SK-${index}`, incomeDate: DAY,
    status: 'confirmed', bindMode: 'sales_order', totalAmount: 88,
    createdById: 'r022-ledger-test', createdAt: now, updatedAt: now,
  }));
  const invoices = [first, second].map((orderId, index) => ({
    id: `invoice-${index}`, docNo: `R022-FP-${index}`, invoiceDate: DAY,
    status: 'confirmed', bindMode: 'sales_order', totalAmount: 88,
    createdById: 'r022-ledger-test', createdAt: now, updatedAt: now,
  }));
  const expenses = [first, second].map((orderId, index) => ({
    id: `expense-${index}`, docNo: `R022-ZC-${index}`, expenseDate: DAY,
    status: 'confirmed', bindMode: 'sales_order', totalAmount: 88,
    createdById: 'r022-ledger-test', createdAt: now, updatedAt: now,
  }));
  const requests = [first, second].map((orderId, index) => ({
    id: `request-${index}`, docNo: `R022-QK-${index}`, docType: 'payment',
    requestDate: DAY, status: 'converted', amount: 88,
    handlerUserId: 'r022-ledger-test', expenseRecordId: `expense-${index}`,
    createdById: 'r022-ledger-test', createdAt: now, updatedAt: now,
  }));
  const lineTables: readonly {
    table: string; headers: readonly Record<string, unknown>[];
    idPrefix: string; amount: string;
  }[] = [
    { table: 'income_record_lines', headers: income, idPrefix: 'in-line', amount: 'receivedBefore' },
    { table: 'sale_invoice_record_lines', headers: invoices, idPrefix: 'iv-line', amount: 'invoicedBefore' },
    { table: 'expense_record_lines', headers: expenses, idPrefix: 'ex-line', amount: 'paidBefore' },
  ];

  for (const row of stock) await insert(connection, 'stock_docs', row);
  for (const row of returns) await insert(connection, 'return_docs', row);
  for (const row of income) await insert(connection, 'income_records', row);
  for (const row of invoices) await insert(connection, 'sale_invoice_records', row);
  for (const row of expenses) await insert(connection, 'expense_records', row);
  for (const row of requests) await insert(connection, 'finance_request_docs', row);
  for (const config of lineTables) {
    for (const [index, doc] of config.headers.entries()) {
      await insert(connection, config.table, {
        id: `${config.idPrefix}-${index}`,
        recordId: doc.id,
        salesOrderId: index === 0 ? first : second,
        ...(config.table === 'expense_record_lines' ? { purchaseOrderId: '' } : {}),
        orderPayableAmount: 0,
        [config.amount]: 0,
        amount: 88,
      });
    }
  }

  const cases: readonly { path: string; own: string; foreign: string }[] = [
    { path: 'stock-docs', own: 'R022-CK-0', foreign: 'R022-CK-1' },
    { path: 'sale-invoice-records', own: 'R022-FP-0', foreign: 'R022-FP-1' },
    { path: 'income-records', own: 'R022-SK-0', foreign: 'R022-SK-1' },
    { path: 'finance-requests', own: 'R022-QK-0', foreign: 'R022-QK-1' },
    { path: 'expenses', own: 'R022-ZC-0', foreign: 'R022-ZC-1' },
    { path: 'sales-returns', own: 'R022-XT-0', foreign: 'R022-XT-1' },
  ];
  for (const item of cases) {
    const filtered = await jsonOf(await admin.fetch(
      `/${item.path}?salesOrderId=${encodeURIComponent(first)}&pageSize=100`, get(),
    )) as Row;
    const numbers = (filtered.items as Row[]).map((row) => String(row.docNo));
    expect(numbers, `${item.path} 应只回本单的 ${item.own}`).toContain(item.own);
    expect(numbers, `${item.path} 不应回别单的 ${item.foreign}`).not.toContain(item.foreign);

    // 对照组：不带筛选时两张单的单据都在，证明上面的排除是筛选做的，不是数据本来就没有。
    const all = await jsonOf(await admin.fetch(`/${item.path}?pageSize=100`, get())) as Row;
    const allNumbers = (all.items as Row[]).map((row) => String(row.docNo));
    expect(allNumbers, `${item.path} 不带筛选应两单都在`).toEqual(
      expect.arrayContaining([item.own, item.foreign]),
    );
  }
}, TIMEOUT);

test('order-reviews 的 mine=true&status=pending 只回当前人、当前订单、未确认的评审', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const me = admin.user.id;
  expect(me, '管理员 id 不能为空，否则 mine=true 无法验').not.toBe('');
  const order = unique('so-review');
  const foreignOrder = unique('so-review-other');
  const now = new Date();
  for (const [id, salesOrderId, reviewerUserId, status] of [
    ['review-own', order, me, 'submitted'],
    ['review-other-order', foreignOrder, me, 'submitted'],
    ['review-other-person', order, 'r022-other-reviewer', 'submitted'],
    ['review-done', order, me, 'confirmed'],
  ] as const) {
    await insert(connection, 'order_reviews', {
      id, salesOrderId, reviewerUserId, status,
      reviewedAt: now, createdById: 'r022-ledger-test', createdAt: now, updatedAt: now,
    });
  }

  const response = await admin.fetch(
    `/order-reviews?salesOrderId=${encodeURIComponent(order)}&mine=true&status=pending&pageSize=100`,
    get(),
  );
  expect(response.status).toBe(200);
  const body = await jsonOf(response) as Row;
  expect((body.items as Row[]).map((row) => String(row.id))).toEqual(['review-own']);
}, TIMEOUT);
