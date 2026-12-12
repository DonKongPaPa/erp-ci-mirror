// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';
import type { DatabaseConnection } from '@nocobase/db';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry,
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
import { createStandaloneServer } from '../../server/standalone.js';
import {
  reconciliationMutationsToken,
  stateOfRecon,
} from '../../server/providers/reconciliation.js';

/**
 * R-065 复刻波 2：收入、开票、两张对账单与核销的正向、拒绝、重算、并发与窄读。
 * 真 Postgres，测试数据一律编造；客户/供应商的邮箱只作「不外泄」的诱饵。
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

async function financeUser(admin: TestSession, testApp: Parameters<typeof signIn>[0]): Promise<TestSession> {
  const { session } = await makeRoleUser(admin, testApp, 'r065rfinance', FINANCE_GRANTS);
  return session;
}

async function expectStatus(response: Response, status: number): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

async function postedDoc(
  connection: DatabaseConnection, admin: TestSession, docType: 'in' | 'out', lines: number,
): Promise<{ id: string; itemId: string }> {
  const itemId = await createItem(connection);
  await createWarehouse(admin);
  const id = `doc-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id, docNo: `${docType === 'in' ? 'RK' : 'CK'}-${unique('DOC')}`,
    docType, reason: docType === 'in' ? 'purchase_in' : 'sale_out',
    status: 'posted', remark: '', createdById: 'recon-test',
    createdAt: now, updatedAt: now, postedAt: now,
  }).execute();
  const warehouseRow = await connection.query
    .selectFrom('warehouses').select('id').limit(1).executeTakeFirstOrThrow();
  for (let index = 0; index < lines; index += 1) {
    await connection.query.insertInto('stock_doc_lines').values({
      id: `dl-${randomUUID()}`, docId: id, itemId,
      warehouseId: warehouseRow.id, batchNo: '', qty: 5,
      taxIncludedPrice: 20, taxRate: 13, taxIncludedAmount: 100, note: null,
    }).execute();
  }
  return { id, itemId };
}

async function saleOrder(admin: TestSession, connection: DatabaseConnection, customerId?: string): Promise<Row> {
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    ...(customerId === undefined ? {} : { customerId }),
    lines: [{ itemId: item, qty: 10, price: 100, taxRate: 13 }],
  });
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  return order;
}

test('收入：绑两张销售订单，确认回写已收金额，作废回退；confirm:true 一步登记', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  const first = await saleOrder(admin, connection, String(customer.id));
  const second = await saleOrder(admin, connection, String(customer.id));

  const created = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'sales_order',
    lines: [
      { salesOrderId: first.id, amount: 60 },
      { salesOrderId: second.id, amount: 40 },
    ],
  })), 201);
  expect(created.status).toBe('draft');
  expect(created.totalAmount).toBe(100);
  expect(created.lines).toHaveLength(2);
  expect(String(created.docNo)).toMatch(/^INCM-\d{8}-\d{4,}$/u);

  const confirmed = await expectStatus(
    await finance.fetch(`/income-records/${String(created.id)}/confirm`, write()), 200,
  );
  expect(confirmed.status).toBe('confirmed');
  expect(confirmed.confirmedAt).not.toBeNull();
  for (const [order, amount] of [[first, 60], [second, 40]] as const) {
    const detail = await jsonOf(await admin.fetch(`/sales-orders/${String(order.id)}`, get()));
    expect(detail.receivedAmount).toBe(amount);
  }
  const voided = await expectStatus(
    await finance.fetch(`/income-records/${String(created.id)}/void`, write({ reason: 'R080 测试作废原因' })), 200,
  );
  expect(voided.status).toBe('void');
  for (const order of [first, second]) {
    const detail = await jsonOf(await admin.fetch(`/sales-orders/${String(order.id)}`, get()));
    expect(detail.receivedAmount).toBe(0);
  }

  const direct = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'none', amount: 8, confirm: true,
  })), 201);
  expect(direct.status).toBe('confirmed');
  expect(direct.totalAmount).toBe(8);
}, TIMEOUT);

test('开票：回写销售订单已开票金额，同订单两笔是之和，作废一笔回到另一笔', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  const order = await saleOrder(admin, connection, String(customer.id));

  const first = await expectStatus(await finance.fetch('/sale-invoice-records', write({
    invoiceDate: '2026-11-28', bindMode: 'sales_order', invoiceNo: 'FP-001',
    lines: [{ salesOrderId: order.id, amount: 30 }],
  })), 201);
  const second = await expectStatus(await finance.fetch('/sale-invoice-records', write({
    invoiceDate: '2026-11-28', bindMode: 'sales_order', invoiceNo: 'FP-002',
    lines: [{ salesOrderId: order.id, amount: 20 }],
  })), 201);
  await finance.fetch(`/sale-invoice-records/${String(first.id)}/confirm`, write());
  await finance.fetch(`/sale-invoice-records/${String(second.id)}/confirm`, write());
  const detail = await jsonOf(await admin.fetch(`/sales-orders/${String(order.id)}`, get()));
  expect(detail.invoicedAmount).toBe(50);

  await finance.fetch(`/sale-invoice-records/${String(first.id)}/void`, write({ reason: 'R080 测试作废原因' }));
  const after = await jsonOf(await admin.fetch(`/sales-orders/${String(order.id)}`, get()));
  expect(after.invoicedAmount).toBe(20);
  const again = await finance.fetch(`/sale-invoice-records/${String(second.id)}/confirm`, write());
  expect(again.status, '重复 confirm 422').toBe(422);
  expect((await jsonOf(again)).error?.reason).toBe('FINANCE_NOT_DRAFT');
  // 重复 confirm 被拒之后不能回写：422 之后重读金额，仍停在第一次 confirm + 作废后的 20。
  const afterAgain = await jsonOf(await admin.fetch(`/sales-orders/${String(order.id)}`, get()));
  expect(afterAgain.invoicedAmount, '重复 confirm 不得改动已开票金额').toBe(20);
}, TIMEOUT);

test('应收对账单：出库单快照只读；收入与开票两腿都到才 settled，作废回退', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  const posted = await postedDoc(connection, admin, 'out', 2);

  const recon = await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-11-28', expectedPayDate: '2026-12-28',
    customerId: customer.id, periodAmount: 100,
    outStockDocIds: [posted.id], contactName: '编造联系人', phone: '000-0000',
  })), 201);
  expect(recon.status).toBe('draft');
  expect(recon.reconStatus).toBe('unsettled');
  expect(recon.snapshotLines).toHaveLength(2);
  expect(recon.snapshotLines[0]?.item.id).toBe(posted.itemId);
  expect((await finance.fetch(`/receivable-recons/${String(recon.id)}/confirm`, write())).status).toBe(200);

  const first = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 40 }],
  })), 201);
  expect(first.customer?.id).toBe(customer.id);
  await finance.fetch(`/income-records/${String(first.id)}/confirm`, write());
  let detail = await jsonOf(await finance.fetch(`/receivable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledIncomeAmount).toBe(40);
  expect(detail.reconStatus).toBe('partial');

  const second = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 60 }],
  })), 201);
  await finance.fetch(`/income-records/${String(second.id)}/confirm`, write());
  detail = await jsonOf(await finance.fetch(`/receivable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledIncomeAmount).toBe(100);
  // 收款腿到了、开票腿没到：只算 partial。
  expect(detail.reconStatus).toBe('partial');

  const invoiced = await expectStatus(await finance.fetch('/sale-invoice-records', write({
    invoiceDate: '2026-11-28', bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 100 }],
  })), 201);
  await finance.fetch(`/sale-invoice-records/${String(invoiced.id)}/confirm`, write());
  detail = await jsonOf(await finance.fetch(`/receivable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledInvoiceAmount).toBe(100);
  expect(detail.reconStatus).toBe('settled');

  await finance.fetch(`/sale-invoice-records/${String(invoiced.id)}/void`, write({ reason: 'R080 测试作废原因' }));
  detail = await jsonOf(await finance.fetch(`/receivable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledInvoiceAmount).toBe(0);
  expect(detail.reconStatus).toBe('partial');
  await finance.fetch(`/income-records/${String(second.id)}/void`, write({ reason: 'R080 测试作废原因' }));
  detail = await jsonOf(await finance.fetch(`/receivable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledIncomeAmount).toBe(40);
  expect(detail.reconStatus).toBe('partial');

  const options = await expectStatus(
    await finance.fetch('/receivable-recons/options?q=', get()), 200,
  );
  expect(options.items?.some((item) => item.id === recon.id)).toBe(true);
  // RS-FIN-010：下拉带回客户摘要，绑定后只读客户框直接用它。
  expect((options.items as Row[]).find((item) => item.id === recon.id)).toMatchObject({
    customerId: customer.id,
    customer: { id: customer.id, name: customer.name },
  });
}, TIMEOUT);

test('应付对账单：支出与到票分别回写付款/到票两列', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const supplier = await createPartner(admin, { isSupplier: true });
  await createDictEntry(connection, 'invoice_type', 'VAT-RECON');
  const posted = await postedDoc(connection, admin, 'in', 1);

  const recon = await expectStatus(await finance.fetch('/payable-recons', write({
    reconDate: '2026-11-28', supplierId: supplier.id, periodAmount: 100,
    purchaseStockDocIds: [posted.id], invoiceTypeCode: 'VAT-RECON',
  })), 201);
  await finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write());

  const expense = await expectStatus(await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [{ payableReconId: recon.id, amount: 70 }],
  })), 201);
  expect(expense.lines?.[0]?.payableReconId).toBe(recon.id);
  expect(expense.lines?.[0]?.purchaseOrderId).toBe('');
  await finance.fetch(`/expenses/${String(expense.id)}/confirm`, write());
  let detail = await jsonOf(await finance.fetch(`/payable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledPaidAmount).toBe(70);
  expect(detail.reconciledInvoiceAmount).toBe(0);
  expect(detail.reconStatus).toBe('partial');

  const morePaid = await expectStatus(await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [{ payableReconId: recon.id, amount: 30 }],
  })), 201);
  await finance.fetch(`/expenses/${String(morePaid.id)}/confirm`, write());
  detail = await jsonOf(await finance.fetch(`/payable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledPaidAmount).toBe(100);
  expect(detail.reconciledInvoiceAmount).toBe(0);
  expect(detail.reconStatus).toBe('partial');

  const invoice = await expectStatus(await finance.fetch('/invoice-receipts', write({
    invoiceDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [{ payableReconId: recon.id, amount: 100 }],
  })), 201);
  await finance.fetch(`/invoice-receipts/${String(invoice.id)}/confirm`, write());
  detail = await jsonOf(await finance.fetch(`/payable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledPaidAmount).toBe(100);
  expect(detail.reconciledInvoiceAmount).toBe(100);
  expect(detail.reconStatus).toBe('settled');

  await finance.fetch(`/expenses/${String(morePaid.id)}/void`, write({ reason: 'R080 测试作废原因' }));
  detail = await jsonOf(await finance.fetch(`/payable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledPaidAmount).toBe(70);
  expect(detail.reconStatus).toBe('partial');
  await finance.fetch(`/invoice-receipts/${String(invoice.id)}/void`, write({ reason: 'R080 测试作废原因' }));
  detail = await jsonOf(await finance.fetch(`/payable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledInvoiceAmount).toBe(0);
  expect(detail.reconStatus).toBe('partial');
}, TIMEOUT);

test('应付对账单列表：每行带供应商的窄引用（id/code/name），不带联系人、电话', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const supplier = await createPartner(admin, { isSupplier: true });
  await createDictEntry(connection, 'invoice_type', 'VAT-LIST');
  const posted = await postedDoc(connection, admin, 'in', 1);

  const recon = await expectStatus(await finance.fetch('/payable-recons', write({
    reconDate: '2026-11-28', supplierId: supplier.id, periodAmount: 100,
    purchaseStockDocIds: [posted.id], invoiceTypeCode: 'VAT-LIST',
  })), 201);

  const list = await expectStatus(
    await finance.fetch('/payable-recons?page=1&pageSize=20', get()), 200,
  );
  const row = list.items?.find((item) => item.id === recon.id);
  expect(row).toBeDefined();
  // 名称在列表回包里就有：页面不用点进详情才看得到供应商；引用刻意只有这三个键。
  expect(row?.supplier).toEqual({
    id: String(supplier.id), code: String(supplier.code), name: String(supplier.name),
  });
}, TIMEOUT);

test('拒绝：未确认对账单、混绑、跨客户、草稿来源、作废登记、重复引用', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  const otherCustomer = await createPartner(admin, { isCustomer: true });
  const first = await saleOrder(admin, connection, String(customer.id));
  const other = await saleOrder(admin, connection, String(otherCustomer.id));
  const posted = await postedDoc(connection, admin, 'out', 1);

  const draftRecon = await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-11-28', customerId: customer.id, periodAmount: 100,
    outStockDocIds: [posted.id],
  })), 201);
  const rejected = await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'receivable_recon',
    lines: [{ receivableReconId: draftRecon.id, amount: 10 }],
  }));
  expect(rejected.status).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('FINANCE_RECON_NOT_OPEN');

  const mixed = await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'sales_order',
    lines: [
      { salesOrderId: first.id, amount: 10 },
      { receivableReconId: draftRecon.id, amount: 10 },
    ],
  }));
  expect(mixed.status).toBe(422);
  expect((await jsonOf(mixed)).error?.reason).toBe('FINANCE_BIND_MIXED');

  const cross = await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'sales_order',
    lines: [
      { salesOrderId: first.id, amount: 10 },
      { salesOrderId: other.id, amount: 10 },
    ],
  }));
  expect(cross.status).toBe(422);
  expect((await jsonOf(cross)).error?.reason).toBe('FINANCE_CUSTOMER_MIXED');

  const dup = await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'sales_order',
    lines: [
      { salesOrderId: first.id, amount: 10 },
      { salesOrderId: first.id, amount: 10 },
    ],
  }));
  expect(dup.status).toBe(422);
  expect((await jsonOf(dup)).error?.reason).toBe('FINANCE_LINE_DUPLICATED');

  const blankDocId = `doc-${randomUUID()}`;
  await connection.query.insertInto('stock_docs').values({
    id: blankDocId, docNo: `CK-${unique('DRAFT')}`,
    docType: 'out', reason: 'sale_out', status: 'draft', remark: '',
    createdById: 'recon-test', createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  const badSource = await finance.fetch('/receivable-recons', write({
    reconDate: '2026-11-28', customerId: customer.id, periodAmount: 100,
    outStockDocIds: [blankDocId],
  }));
  expect(badSource.status).toBe(422);
  expect((await jsonOf(badSource)).error?.reason).toBe('RECON_SOURCE_INVALID');

  const voided = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'none', amount: 5,
  })), 201);
  await finance.fetch(`/income-records/${String(voided.id)}/void`, write({ reason: 'R080 测试作废原因' }));
  const registerVoided = await finance.fetch(`/income-records/${String(voided.id)}/confirm`, write());
  expect(registerVoided.status).toBe(422);
  expect((await jsonOf(registerVoided)).error?.reason).toBe('FINANCE_VOIDED');
}, TIMEOUT);

test('并发：同一张对账单上两笔核销，已核销金额等于两笔之和（两个真事务，不用睡眠）', async ({
  app, testApp, connection, database,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  const posted = await postedDoc(connection, admin, 'out', 1);
  const recon = await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-11-28', customerId: customer.id, periodAmount: 200,
    outStockDocIds: [posted.id],
  })), 201);
  await finance.fetch(`/receivable-recons/${String(recon.id)}/confirm`, write());

  const service = app.container.resolve(reconciliationMutationsToken);
  const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const bothEntered = Promise.withResolvers<void>();
  const attempt = (index: number, amount: number) => database.transaction(async (tx) => {
    entered[index]!.resolve();
    await bothEntered.promise;
    return await service.createDoc(
      'income',
      {
        date: '2026-11-28', bindMode: 'receivable_recon', confirm: true,
        lines: [{ receivableReconId: String(recon.id), amount }],
      },
      'recon-concurrency-test', tx,
    );
  });

  const first = attempt(0, 30);
  const second = attempt(1, 70);
  try {
    await Promise.all(entered.map((gate) => gate.promise));
  } finally {
    bothEntered.resolve();
  }
  await Promise.all([first, second]);

  const detail = await jsonOf(await finance.fetch(`/receivable-recons/${String(recon.id)}`, get()));
  expect(detail.reconciledIncomeAmount).toBe(100);
  expect(detail.reconStatus).toBe('partial');
}, TIMEOUT);

test('stateOfRecon 边界：两列各自比本期金额，不用相加；容差 0.005', () => {
  expect(stateOfRecon(100, 0, 0)).toBe('unsettled');
  expect(stateOfRecon(100, 40, 0)).toBe('partial');
  expect(stateOfRecon(100, 60, 40)).toBe('partial');
  expect(stateOfRecon(100, 100, 0)).toBe('partial');
  expect(stateOfRecon(100, 100, 100)).toBe('settled');
  expect(stateOfRecon(100, 100, 100.01)).toBe('settled');
  // 容差：99.995 算到 100；差得更远的 99.99 仍是 partial。
  expect(stateOfRecon(100, 99.995, 100)).toBe('settled');
  expect(stateOfRecon(100, 99.99, 100)).toBe('partial');
  // 浮点凑出来的本期金额也不能误判。
  const fuzz = 33.33 + 66.67;
  expect(stateOfRecon(fuzz, fuzz, fuzz)).toBe('settled');
});

test('窄读：sales-orders/receivable 没有明细、单价、备注、经办人；没有 DELETE 路由', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const order = await saleOrder(admin, connection);
  const response = await expectStatus(await finance.fetch('/sales-orders/receivable', get()), 200);
  expect(response.total).toBeGreaterThan(0);
  const row = response.items?.find((item) => item.id === order.id) ?? response.items?.[0];
  expect(row).toBeDefined();
  for (const key of ['lines', 'remark', 'price', 'handler', 'handlerUserId', 'taxIncludedTotal']) {
    expect(Object.keys(row!)).not.toContain(key);
  }
  expect(Object.keys(row!.customer as Row).sort()).toEqual(['code', 'id', 'name']);
  expect(Object.keys(row!).sort()).toEqual([
    'customer', 'customerId', 'id', 'invoicedAmount', 'orderDate', 'orderNo',
    'payableTotal', 'receivedAmount', 'status',
  ]);
  for (const path of [
    '/income-records', '/sale-invoice-records', '/receivable-recons', '/payable-recons',
  ]) {
    const removed = await finance.fetch(`${path}/no-such`, {
      method: 'DELETE', headers: { origin: 'http://localhost' },
    });
    expect([403, 404, 405]).toContain(removed.status);
  }
}, TIMEOUT);

test('页面窄读：已过账出入库单与客户/供应商下拉只给财务，字段收窄', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const { session: outsider } = await makeRoleUser(admin, testApp, 'r065rout', []);
  const posted = await postedDoc(connection, admin, 'out', 1);
  const customer = await createPartner(admin, { isCustomer: true });

  const source = await expectStatus(
    await finance.fetch('/reconciliation/source-docs?kind=out&page=1&pageSize=20', get()), 200,
  );
  const row = source.items?.find((item) => item.id === posted.id);
  expect(row).toBeDefined();
  expect(Object.keys(row as Row).sort()).toEqual([
    'docDate', 'docNo', 'id', 'partnerId', 'partnerName', 'reason', 'status', 'totalQty',
  ]);
  expect(JSON.stringify(row)).not.toContain('item');
  expect(JSON.stringify(row)).not.toContain('price');
  const partners = await expectStatus(
    await finance.fetch('/reconciliation/partners?kind=customer&page=1&pageSize=20', get()), 200,
  );
  expect(partners.items?.some((item) => item.id === customer.id)).toBe(true);
  expect(Object.keys(partners.items?.[0] as Row).sort()).toEqual(['code', 'id', 'name']);

  // 授权范围不变：两个窄读沿用对账单 view，非财务一样 403。
  for (const path of [
    '/reconciliation/source-docs?kind=out', '/reconciliation/partners?kind=customer',
  ]) {
    expect((await outsider.fetch(path, get())).status).toBe(403);
  }
}, TIMEOUT);

/** R-096 第二批验收 3：三种绑定方式下收入记录都带客户，按客户过滤都查得到。 */
test('收入记录三种绑定方式都带客户：不绑单据时请求体的 customerId 落库，按客户过滤三条都查得到', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  const other = await createPartner(admin, { isCustomer: true });
  const customerId = String(customer.id);
  const order = await saleOrder(admin, connection, customerId);
  const posted = await postedDoc(connection, admin, 'out', 1);
  const recon = await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-11-28', expectedPayDate: '2026-12-28',
    customerId, periodAmount: 100, outStockDocIds: [posted.id],
    contactName: '编造联系人', phone: '000-0000',
  })), 201);

  expect((await finance.fetch(`/receivable-recons/${String(recon.id)}/confirm`, write())).status).toBe(200);
  const unbound = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'none', amount: 8, customerId, remark: '不绑单据',
  })), 201);
  const byOrder = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'sales_order', customerId,
    lines: [{ salesOrderId: order.id, amount: 30 }],
  })), 201);
  const byRecon = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'receivable_recon', customerId,
    lines: [{ receivableReconId: recon.id, amount: 20 }],
  })), 201);
  // 另一客户的一条，证明过滤是真的在筛。
  const stranger = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'none', amount: 5, customerId: String(other.id),
  })), 201);
  expect([unbound, byOrder, byRecon].map((row) => row.bindMode)).toEqual(['none', 'sales_order', 'receivable_recon']);

  // 从库里读回：三条的 customer_id 都是这个客户（回包的 customerId 是同一列的投影）。
  for (const row of [unbound, byOrder, byRecon]) {
    const raw = await connection.query
      .selectFrom('incomeRecords').selectAll().where('id', '=', String(row.id)).executeTakeFirstOrThrow();
    const record = raw as unknown as Record<string, unknown>;
    expect(record.customerId ?? record.customer_id, `${row.bindMode} 落库的客户`).toBe(customerId);
  }
  expect(unbound.remark, '不绑单据时备注照旧落库').toBe('不绑单据');
  const page = await expectStatus(await finance.fetch(
    `/income-records?customerId=${encodeURIComponent(customerId)}&page=1&pageSize=50`, get(),
  ), 200);
  const ids = page.items.map((row: Row) => String(row.id));
  for (const row of [unbound, byOrder, byRecon]) {
    expect(ids, `${row.bindMode} 的那条要能按客户查到`).toContain(String(row.id));
  }
  expect(ids, '别客户的收入记录不出现').not.toContain(String(stranger.id));
}, TIMEOUT);

test('对账列表：上游单号与分列核销状态（收款 / 付款、开票 / 到票）', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const supplier = await createPartner(admin, { isSupplier: true });
  await createDictEntry(connection, 'invoice_type', 'VAT-LIST2');
  const posted = await postedDoc(connection, admin, 'in', 2);
  const postedTwo = await postedDoc(connection, admin, 'in', 1);
  const docRows = await connection.query.selectFrom('stock_docs')
    .select(['doc_no']).where('id', 'in', [posted.id, postedTwo.id]).execute();
  const expectedDocNos = docRows.map((row) => String(row.doc_no)).sort();

  const recon = await expectStatus(await finance.fetch('/payable-recons', write({
    reconDate: '2026-11-28', supplierId: supplier.id, periodAmount: 100,
    purchaseStockDocIds: [posted.id, postedTwo.id], invoiceTypeCode: 'VAT-LIST2',
  })), 201);
  await finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write());
  const expense = await expectStatus(await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [{ payableReconId: recon.id, amount: 70 }],
  })), 201);
  await finance.fetch(`/expenses/${String(expense.id)}/confirm`, write());

  let list = await jsonOf(await finance.fetch('/payable-recons?pageSize=100', get()));
  let row = (list.items as Row[]).find((item) => item.id === recon.id)!;
  expect(row.sourceDocNos).toEqual(expectedDocNos);
  expect(row.paidStatus).toBe('partial');
  expect(row.invoiceStatus).toBe('unsettled');

  const more = await expectStatus(await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [{ payableReconId: recon.id, amount: 30 }],
  })), 201);
  await finance.fetch(`/expenses/${String(more.id)}/confirm`, write());
  list = await jsonOf(await finance.fetch('/payable-recons?pageSize=100', get()));
  row = (list.items as Row[]).find((item) => item.id === recon.id)!;
  expect(row.paidStatus).toBe('settled');
  expect(row.invoiceStatus).toBe('unsettled');
}, TIMEOUT);

test('应收对账列表：收款与开票分列状态独立推进', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customer = await createPartner(admin, { isCustomer: true });
  const posted = await postedDoc(connection, admin, 'out', 1);
  const docRow = await connection.query.selectFrom('stock_docs')
    .select('doc_no').where('id', '=', posted.id).executeTakeFirstOrThrow();
  const recon = await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-11-28', customerId: customer.id, periodAmount: 100,
    outStockDocIds: [posted.id],
  })), 201);
  await finance.fetch(`/receivable-recons/${String(recon.id)}/confirm`, write());

  const income = async (amount: number): Promise<void> => {
    const doc = await expectStatus(await finance.fetch('/income-records', write({
      incomeDate: '2026-11-28', bindMode: 'receivable_recon',
      lines: [{ receivableReconId: recon.id, amount }],
    })), 201);
    await finance.fetch(`/income-records/${String(doc.id)}/confirm`, write());
  };
  const listRow = async (): Promise<Row> => {
    const list = await jsonOf(await finance.fetch('/receivable-recons?pageSize=100', get()));
    return (list.items as Row[]).find((item) => item.id === recon.id)!;
  };

  await income(70);
  let row = await listRow();
  expect(row.sourceDocNos).toEqual([docRow.doc_no]);
  expect(row.incomeStatus).toBe('partial');
  expect(row.invoiceStatus).toBe('unsettled');

  await income(30);
  row = await listRow();
  expect(row.incomeStatus).toBe('settled');
  expect(row.invoiceStatus).toBe('unsettled');

  const invoice = await expectStatus(await finance.fetch('/sale-invoice-records', write({
    invoiceDate: '2026-11-28', bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 100 }],
  })), 201);
  await finance.fetch(`/sale-invoice-records/${String(invoice.id)}/confirm`, write());
  row = await listRow();
  expect(row.incomeStatus).toBe('settled');
  expect(row.invoiceStatus).toBe('settled');
}, TIMEOUT);

test('快照行带旧系统明细列：从来源入库单与物品主档复制', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const supplier = await createPartner(admin, { isSupplier: true });
  await createDictEntry(connection, 'invoice_type', 'VAT-SNAP');
  const posted = await postedDoc(connection, admin, 'in', 1);
  await connection.query.updateTable('items').set({
    spec: 'SPEC-SNAP', unitCode: 'PCS', categoryCode: 'CAT-1', barcode: 'BAR-1',
    englishName: 'Snap Item', brand: 'BRAND-1', manufacturerModel: 'MODEL-1',
  }).where('id', '=', posted.itemId).execute();
  await connection.query.updateTable('stock_docs').set({
    docDate: '2026-12-31',
  }).where('id', '=', posted.id).execute();
  await connection.query.updateTable('stock_doc_lines').set({
    batchNo: 'BATCH-1', productionDate: '2026-11-01', expiryDate: '2027-11-01',
    taxAmount: 11.5, taxExcludedPrice: 17.7, taxExcludedAmount: 88.5,
  }).where('docId', '=', posted.id).execute();

  const recon = await expectStatus(await finance.fetch('/payable-recons', write({
    reconDate: '2026-11-28', supplierId: supplier.id, periodAmount: 100,
    purchaseStockDocIds: [posted.id], invoiceTypeCode: 'VAT-SNAP',
  })), 201);
  const detail = await jsonOf(await finance.fetch(`/payable-recons/${String(recon.id)}`, get()));
  const line = (detail.snapshotLines as Row[])[0]!;
  expect(line.sourceDocNo).toMatch(/^RK-/u);
  expect(line.warehouse).toMatchObject({ name: expect.any(String) });
  expect(line.docDate).toBe('2026-12-31'); // 月末 + 年末
  expect(line.projectCode).toBeNull();
  expect(line.baseUnitCode).toBe('PCS');
  expect(line.baseQty).toBeNull();
  expect(line.unitRelation).toBeNull();
  expect(line.batchNo).toBe('BATCH-1');
  expect(line.productionDate).toBe('2026-11-01');
  expect(line.expiryDate).toBe('2027-11-01');
  expect(line.taxAmount).toBe(11.5);
  expect(line.taxExcludedPrice).toBe(17.7);
  expect(line.taxExcludedAmount).toBe(88.5);
  expect(line.englishName).toBe('Snap Item');
  expect(line.brand).toBe('BRAND-1');
  expect(line.manufacturerModel).toBe('MODEL-1');
  expect(line.serialNo).toBeNull();
  expect(line.item).toMatchObject({ code: expect.any(String), barcode: 'BAR-1', categoryCode: 'CAT-1' });

  // 建快照后改源单据与物料主档：快照不变（设计验收 3）。
  await connection.query.updateTable('stock_docs').set({
    docDate: '2027-01-31', remark: '来源单改过',
  }).where('id', '=', posted.id).execute();
  await connection.query.updateTable('stock_doc_lines').set({
    qty: 99, batchNo: 'BATCH-CHANGED',
  }).where('docId', '=', posted.id).execute();
  await connection.query.updateTable('items').set({
    name: 'Changed Item', spec: 'SPEC-CHANGED',
  }).where('id', '=', posted.itemId).execute();
  const again = await jsonOf(await finance.fetch(`/payable-recons/${String(recon.id)}`, get()));
  const sameLine = (again.snapshotLines as Row[])[0]!;
  expect(sameLine.sourceDocNo).toBe(line.sourceDocNo);
  expect(sameLine.docDate).toBe('2026-12-31');
  expect(sameLine.qty).toBe(5);
  expect(sameLine.batchNo).toBe('BATCH-1');
  expect(sameLine.item).toMatchObject({ name: '测试物料', spec: 'SPEC-SNAP' });
}, TIMEOUT);

test('对账单列表筛选：按客户 / 供应商各筛出对照两方中的一方', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const customerA = await createPartner(admin, { isCustomer: true });
  const customerB = await createPartner(admin, { isCustomer: true });
  const supplierA = await createPartner(admin, { isSupplier: true });
  const supplierB = await createPartner(admin, { isSupplier: true });
  const outA = await postedDoc(connection, admin, 'out', 1);
  const outB = await postedDoc(connection, admin, 'out', 1);
  const inA = await postedDoc(connection, admin, 'in', 1);
  const inB = await postedDoc(connection, admin, 'in', 1);
  const receivableA = await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-12-01', customerId: customerA.id, periodAmount: 100,
    outStockDocIds: [outA.id],
  })), 201);
  const receivableB = await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-12-01', customerId: customerB.id, periodAmount: 100,
    outStockDocIds: [outB.id],
  })), 201);
  const payableA = await expectStatus(await finance.fetch('/payable-recons', write({
    reconDate: '2026-12-01', supplierId: supplierA.id, periodAmount: 100,
    purchaseStockDocIds: [inA.id],
  })), 201);
  const payableB = await expectStatus(await finance.fetch('/payable-recons', write({
    reconDate: '2026-12-01', supplierId: supplierB.id, periodAmount: 100,
    purchaseStockDocIds: [inB.id],
  })), 201);

  const idsOf = async (url: string): Promise<string[]> => {
    const page = await jsonOf(await finance.fetch(url, get()));
    return (page.items as Row[]).map((item) => String(item.id));
  };
  // 对照组：不筛时两张都在；筛 A 只回 A、筛 B 只回 B，删掉过滤条件必然红。
  const allReceivable = await idsOf('/receivable-recons?pageSize=100');
  expect(allReceivable).toContain(String(receivableA.id));
  expect(allReceivable).toContain(String(receivableB.id));
  expect(await idsOf(`/receivable-recons?customerId=${String(customerA.id)}&pageSize=100`))
    .toEqual([String(receivableA.id)]);
  expect(await idsOf(`/receivable-recons?customerId=${String(customerB.id)}&pageSize=100`))
    .toEqual([String(receivableB.id)]);

  const allPayable = await idsOf('/payable-recons?pageSize=100');
  expect(allPayable).toContain(String(payableA.id));
  expect(allPayable).toContain(String(payableB.id));
  expect(await idsOf(`/payable-recons?supplierId=${String(supplierA.id)}&pageSize=100`))
    .toEqual([String(payableA.id)]);
  expect(await idsOf(`/payable-recons?supplierId=${String(supplierB.id)}&pageSize=100`))
    .toEqual([String(payableB.id)]);
}, TIMEOUT);
