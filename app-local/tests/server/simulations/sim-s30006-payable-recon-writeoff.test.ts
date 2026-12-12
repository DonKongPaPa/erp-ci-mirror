// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { loggingToken } from '@nocobase/app-server/logging';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createAppTest } from '../../helpers/test-app.js';
import { createItem } from '../../helpers/inventory.js';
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
} from '../../helpers/orders.js';
import { createStandaloneServer } from '../../../server/standalone.js';

/**
 * S-30-006 | 财务 | 按应付对账单逐单登记到票与付款，支持部分付款、跨月，使应付余额准确。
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

const PASSWORD = 'S30006-sim-123!';
type App = Parameters<typeof signIn>[0];
type Conn = DatabaseConnection;

async function financeUser(admin: TestSession, app: App): Promise<TestSession> {
  const username = unique('s30006fin');
  const created = await admin.fetch('/users', write({
    name: '编造的财务姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: ['finance'] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(app, { username, password: PASSWORD });
}

async function expectStatus(response: Response, status: number): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

interface Fixture {
  readonly finance: TestSession;
  readonly outsider: TestSession;
  readonly supplierId: string;
  readonly invoiceTypeCode: string;
  readonly postedDocId: string;
  readonly itemId: string;
  readonly orderId: string;
}

async function fixture(admin: TestSession, app: App, connection: Conn): Promise<Fixture> {
  const finance = await financeUser(admin, app);
  const outsider = (await makeRoleUser(admin, app, 's30006out', [])).session;
  const supplier = await createPartner(admin, { isSupplier: true });
  const invoiceTypeCode = unique('VAT-SIM');
  await createDictEntry(connection, 'invoice_type', invoiceTypeCode);
  const itemId = await createItem(connection);
  await createWarehouse(admin);
  const order = await createOrder(admin, 'purchase', {
    supplierId: supplier.id,
    lines: [{ itemId, qty: 10, price: 10, taxRate: 13 }],
  });
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);

  // 真库里的已过账采购入库单，带来源采购订单，作为对账明细的取数源。
  const docId = `doc-${randomUUID()}`;
  const now = new Date().toISOString();
  await connection.query.insertInto('stock_docs').values({
    id: docId,
    docNo: `RK-${unique('S30006')}`,
    docType: 'in',
    reason: 'purchase_receipt',
    sourceType: 'purchase_order',
    sourceId: String(order.id),
    status: 'posted',
    remark: '',
    createdById: 's30006-sim',
    createdAt: now,
    updatedAt: now,
    postedAt: now,
  }).execute();
  const warehouse = await connection.query
    .selectFrom('warehouses').select('id').limit(1).executeTakeFirstOrThrow();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `dl-${randomUUID()}`,
    docId,
    itemId,
    warehouseId: warehouse.id,
    batchNo: '',
    qty: 10,
    taxIncludedPrice: 10,
    taxRate: 13,
    taxIncludedAmount: 100,
    note: null,
  }).execute();

  return {
    finance,
    outsider,
    supplierId: String(supplier.id),
    invoiceTypeCode,
    postedDocId: docId,
    itemId,
    orderId: String(order.id),
  };
}

/** settled 是用户裁决后逐单明示的核销金额；默认 100，不填时传 null。 */
async function createRecon(f: Fixture, settled: number | null = 100): Promise<Row> {
  return await expectStatus(await f.finance.fetch('/payable-recons', write({
    reconDate: '2026-11-28',
    supplierId: f.supplierId,
    periodAmount: 100,
    purchaseStockDocIds: [f.postedDocId],
    invoiceTypeCode: f.invoiceTypeCode,
    settledAmounts: { [f.postedDocId]: settled },
  })), 201);
}

async function reconDetail(f: Fixture, reconId: string): Promise<Row> {
  return await jsonOf(await f.finance.fetch(`/payable-recons/${reconId}`, get()));
}

const expense = async (f: Fixture, reconId: string, date: string, amount: number): Promise<Row> => {
  const created = await expectStatus(await f.finance.fetch('/expenses', write({
    expenseDate: date,
    bindMode: 'payable_recon',
    lines: [{ payableReconId: reconId, amount }],
  })), 201);
  expect((await f.finance.fetch(`/expenses/${String(created.id)}/confirm`, write())).status).toBe(200);
  return created;
};

const invoice = async (f: Fixture, reconId: string, date: string, amount: number): Promise<Row> => {
  const created = await expectStatus(await f.finance.fetch('/invoice-receipts', write({
    invoiceDate: date,
    bindMode: 'payable_recon',
    lines: [{ payableReconId: reconId, amount }],
  })), 201);
  expect((await f.finance.fetch(`/invoice-receipts/${String(created.id)}/confirm`, write())).status).toBe(200);
  return created;
};

/** 第一片的口径：直接指向采购订单的支出；与经对账单登记的行混合时两者相加。 */
const directExpense = async (f: Fixture, date: string, amount: number): Promise<Row> => {
  const created = await expectStatus(await f.finance.fetch('/expenses', write({
    expenseDate: date,
    bindMode: 'purchase_order',
    lines: [{ purchaseOrderId: f.orderId, amount }],
  })), 201);
  expect((await f.finance.fetch(`/expenses/${String(created.id)}/confirm`, write())).status).toBe(200);
  return created;
};

const directInvoice = async (f: Fixture, date: string, amount: number): Promise<Row> => {
  const created = await expectStatus(await f.finance.fetch('/invoice-receipts', write({
    invoiceDate: date,
    bindMode: 'purchase_order',
    lines: [{ purchaseOrderId: f.orderId, amount }],
  })), 201);
  expect((await f.finance.fetch(`/invoice-receipts/${String(created.id)}/confirm`, write())).status).toBe(200);
  return created;
};

async function orderAmounts(admin: TestSession, f: Fixture): Promise<{ paid: number; invoiced: number }> {
  const detail = await jsonOf(await admin.fetch(`/purchase-orders/${f.orderId}`, get()));
  return { paid: Number(detail.paidAmount ?? 0), invoiced: Number(detail.invoicedAmount ?? 0) };
}

async function amountsOf(admin: TestSession, orderId: string): Promise<{ paid: number; invoiced: number }> {
  const detail = await jsonOf(await admin.fetch(`/purchase-orders/${orderId}`, get()));
  return { paid: Number(detail.paidAmount ?? 0), invoiced: Number(detail.invoicedAmount ?? 0) };
}

/**
 * 多订单应付对账单的夹具：每张订单一张已过账的采购入库单，来源指回订单；
 * 快照明细的金额就是这里给的 amount；核销金额逐单明示，不必等于快照金额。
 */
interface MultiFixture {
  readonly finance: TestSession;
  readonly supplierId: string;
  readonly invoiceTypeCode: string;
  readonly orderIds: readonly string[];
  readonly docIds: readonly string[];
}

async function postedPurchaseDoc(
  connection: Conn,
  options: { readonly itemId: string; readonly amount: number; readonly orderId?: string },
): Promise<string> {
  const docId = `doc-${randomUUID()}`;
  const now = new Date().toISOString();
  await connection.query.insertInto('stock_docs').values({
    id: docId,
    docNo: `RK-${unique('S30006')}`,
    docType: 'in',
    reason: 'purchase_receipt',
    ...(options.orderId === undefined
      ? {}
      : { sourceType: 'purchase_order', sourceId: options.orderId }),
    status: 'posted',
    remark: '',
    createdById: 's30006-sim',
    createdAt: now,
    updatedAt: now,
    postedAt: now,
  }).execute();
  const warehouse = await connection.query
    .selectFrom('warehouses').select('id').limit(1).executeTakeFirstOrThrow();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `dl-${randomUUID()}`,
    docId,
    itemId: options.itemId,
    warehouseId: warehouse.id,
    batchNo: '',
    qty: options.amount / 10,
    taxIncludedPrice: 10,
    taxRate: 13,
    taxIncludedAmount: options.amount,
    note: null,
  }).execute();
  return docId;
}

async function multiOrderFixture(
  admin: TestSession,
  app: App,
  connection: Conn,
  amounts: readonly number[],
): Promise<MultiFixture> {
  const finance = await financeUser(admin, app);
  const supplier = await createPartner(admin, { isSupplier: true });
  const invoiceTypeCode = unique('VAT-SIM');
  await createDictEntry(connection, 'invoice_type', invoiceTypeCode);
  await createWarehouse(admin);
  const orderIds: string[] = [];
  const docIds: string[] = [];
  for (const amount of amounts) {
    const itemId = await createItem(connection);
    const order = await createOrder(admin, 'purchase', {
      supplierId: supplier.id,
      lines: [{ itemId, qty: amount / 10, price: 10, taxRate: 13 }],
    });
    expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);
    orderIds.push(String(order.id));
    docIds.push(await postedPurchaseDoc(connection, {
      itemId, amount, orderId: String(order.id),
    }));
  }
  return {
    finance,
    supplierId: String(supplier.id),
    invoiceTypeCode,
    orderIds,
    docIds,
  };
}

async function createReconDocs(
  f: MultiFixture,
  docIds: readonly string[],
  periodAmount: number,
  settled: readonly (number | null)[] = docIds.map(() => 100),
): Promise<Row> {
  return await expectStatus(await f.finance.fetch('/payable-recons', write({
    reconDate: '2026-11-28',
    supplierId: f.supplierId,
    periodAmount,
    purchaseStockDocIds: [...docIds],
    invoiceTypeCode: f.invoiceTypeCode,
    settledAmounts: Object.fromEntries(docIds.map((id, index) => [id, settled[index] ?? null])),
  })), 201);
}

const expenseVia = async (
  finance: TestSession,
  reconId: string,
  date: string,
  amount: number,
): Promise<Row> => {
  const created = await expectStatus(await finance.fetch('/expenses', write({
    expenseDate: date,
    bindMode: 'payable_recon',
    lines: [{ payableReconId: reconId, amount }],
  })), 201);
  expect((await finance.fetch(`/expenses/${String(created.id)}/confirm`, write())).status).toBe(200);
  return created;
};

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

test('第1步 财务用本期入库单建应付对账单并确认，未授权岗位被拒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const before = await logRows(connection);

  const recon = await createRecon(f);
  expect(recon.status).toBe('draft');
  expect(recon.reconStatus).toBe('unsettled');
  expect(recon.snapshotLines).toHaveLength(1);
  expect((recon.snapshotLines as Row[])[0]?.item?.id).toBe(f.itemId);
  expect((await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write())).status).toBe(200);

  const added = (await logRows(connection)).filter(
    (entry) => !before.some((row) => String(row.id) === String(entry.id)),
  );
  expectLog(added, String(recon.id), 'create');
  expectLog(added, String(recon.id), 'confirm');

  const denied = await f.outsider.fetch('/payable-recons', write({
    reconDate: '2026-11-28', supplierId: f.supplierId, periodAmount: 100,
    purchaseStockDocIds: [f.postedDocId], invoiceTypeCode: f.invoiceTypeCode,
  }));
  expect([403, 404]).toContain(denied.status);
});

test('第2步 到票绑定应付对账单并确认，到票金额独立回写', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const recon = await createRecon(f, 40);
  await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write());
  const before = await logRows(connection);

  const created = await invoice(f, String(recon.id), '2026-11-28', 40);
  expect((created.lines as Row[])[0]?.payableReconId).toBe(String(recon.id));

  const detail = await reconDetail(f, String(recon.id));
  expect(detail.reconciledInvoiceAmount).toBe(40);
  expect(detail.reconciledPaidAmount).toBe(0);
  expect(detail.reconStatus).toBe('partial');

  const added = (await logRows(connection)).filter(
    (entry) => !before.some((row) => String(row.id) === String(entry.id)),
  );
  expectLog(added, String(created.id), 'create');
  expectLog(added, String(created.id), 'confirm');
});

test('第3步 部分付款跨月续登，付款与到票两列各自独立', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const recon = await createRecon(f, 70);
  await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write());

  await expense(f, String(recon.id), '2026-11-28', 70);
  let detail = await reconDetail(f, String(recon.id));
  expect(detail.reconciledPaidAmount).toBe(70);
  expect(detail.reconciledInvoiceAmount).toBe(0);
  expect(detail.reconStatus).toBe('partial');

  await expense(f, String(recon.id), '2026-12-28', 30);
  detail = await reconDetail(f, String(recon.id));
  expect(detail.reconciledPaidAmount).toBe(100);
  expect(detail.reconciledInvoiceAmount).toBe(0);
  // 付款腿满、到票腿没到：不能因为付款已满就判「已核销」。
  expect(detail.reconStatus).toBe('partial');
});

test('第4步 两腿齐备才核销完成，累计金额等于登记金额之和', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const recon = await createRecon(f, 70);
  await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write());

  await expense(f, String(recon.id), '2026-11-28', 70);
  await expense(f, String(recon.id), '2026-12-28', 30);
  await invoice(f, String(recon.id), '2026-11-28', 40);
  await invoice(f, String(recon.id), '2026-12-28', 60);

  const detail = await reconDetail(f, String(recon.id));
  expect(detail.reconciledPaidAmount).toBe(100);
  expect(detail.reconciledInvoiceAmount).toBe(100);
  expect(detail.reconStatus).toBe('settled');
});

// 经对账单登记的支出与到票也要按订单重算：对账单的快照来源单据（采购入库单）指回采购订单。
test('第4步 核销完成后采购订单的已付与已到票随对账单核销同步', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const recon = await createRecon(f, 70);
  await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write());
  await expense(f, String(recon.id), '2026-11-28', 70);
  await expense(f, String(recon.id), '2026-12-28', 30);
  await invoice(f, String(recon.id), '2026-11-28', 40);
  await invoice(f, String(recon.id), '2026-12-28', 60);

  const detail = await reconDetail(f, String(recon.id));
  expect(detail.reconStatus).toBe('settled');
  const amounts = await orderAmounts(admin, f);
  expect(amounts.paid, '逐单明示 70').toBe(70);
  expect(amounts.invoiced, '同一列核销金额也回写到已到票').toBe(70);
});

test('逐单明示金额不随单笔支出作废而变：订单已付仍是对账单写明的数', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const recon = await createRecon(f, 70);
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);

  const first = await expense(f, String(recon.id), '2026-11-28', 70);
  await expense(f, String(recon.id), '2026-12-28', 30);
  expect((await orderAmounts(admin, f)).paid).toBe(70);

  await expectStatus(await f.finance.fetch(`/expenses/${String(first.id)}/void`, write({
    reason: 'S-30-006 作废一笔经对账单登记的付款',
  })), 200);
  expect((await orderAmounts(admin, f)).paid, '逐单核销金额是对账单明示的 70，不按剩余支出重算').toBe(70);
  const detail = await reconDetail(f, String(recon.id));
  expect(detail.reconciledPaidAmount, '对账单核销列同一事务里重算').toBe(30);
});

test('对账单作废后，采购订单已付回到只剩直接登记的支出', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const recon = await createRecon(f, 70);
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);

  await directExpense(f, '2026-11-27', 25);
  await expense(f, String(recon.id), '2026-11-28', 70);
  expect((await orderAmounts(admin, f)).paid, '直接 25 + 经对账单 70').toBe(95);

  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/void`, write({
    reason: 'S-30-006 作废对账单后引用它的付款不再计入',
  })), 200);
  expect((await orderAmounts(admin, f)).paid, '对账单作废，经它的 70 不再计入').toBe(25);
  const detail = await reconDetail(f, String(recon.id));
  expect(detail.reconciledPaidAmount, '作废的对账单不再计入核销列').toBe(0);
});

test('直接登记与经对账单登记的支出、到票混合时按同一口径相加', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const recon = await createRecon(f, 60);
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);

  await directExpense(f, '2026-11-27', 40);
  await expense(f, String(recon.id), '2026-11-28', 60);
  await directInvoice(f, '2026-11-27', 20);
  await invoice(f, String(recon.id), '2026-11-28', 30);

  const amounts = await orderAmounts(admin, f);
  expect(amounts.paid, '直接 40 + 逐单明示 60').toBe(100);
  expect(amounts.invoiced, '一张对账单只有一列核销金额，两腿都按明示的 60 回写').toBe(80);
});

test('没有价格查看权限的会话读不到采购订单的价格与合计列', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const recon = await createRecon(f, 70);
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);
  await expense(f, String(recon.id), '2026-11-28', 70);

  // 只有 view、没有 viewPrice：行还在，价格与合计键一个都不出现（与 R-021 既有口径一致）。
  const viewer = (await makeRoleUser(admin, testApp, 's30006view', [
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }] },
  ])).session;
  const listed = await viewer.fetch(`/purchase-orders/${f.orderId}`, get());
  expect(listed.status, `只持 view 应当能读：${await listed.clone().text()}`).toBe(200);
  const detail = await jsonOf(listed);
  for (const key of ['discountAmount', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal', 'payableTotal']) {
    expect(Object.keys(detail)).not.toContain(key);
  }
  for (const line of (detail.lines ?? []) as Row[]) {
    for (const key of ['price', 'taxExcludedPrice', 'taxExcludedAmount', 'taxAmount', 'taxIncludedAmount']) {
      expect(Object.keys(line)).not.toContain(key);
    }
  }

  // 连订单都读不到的会话，两个读金额的入口都是 403/404。
  expect([403, 404]).toContain((await f.outsider.fetch(`/purchase-orders/${f.orderId}`, get())).status);
  expect([403, 404]).toContain((await f.outsider.fetch('/purchase-orders/payable', get())).status);
});

test('先经对账单逐单核销、再确认一笔直接支出：订单金额 = 明示金额 + 直接', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await multiOrderFixture(admin, testApp, connection, [60, 40]);
  const recon = await createReconDocs(f, f.docIds, 100, [60, 40]);
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);

  await expenseVia(f.finance, String(recon.id), '2026-11-28', 100);
  expect((await amountsOf(admin, f.orderIds[0]!)).paid).toBe(60);

  // 直接登记的行触发重算时，必须把这张订单上已有的逐单核销金额一起算进来。
  const direct = await expectStatus(await f.finance.fetch('/expenses', write({
    expenseDate: '2026-11-29',
    bindMode: 'purchase_order',
    lines: [{ purchaseOrderId: f.orderIds[0]!, amount: 20 }],
  })), 201);
  expect((await f.finance.fetch(`/expenses/${String(direct.id)}/confirm`, write())).status).toBe(200);
  expect((await amountsOf(admin, f.orderIds[0]!)).paid, '明示 60 + 直接 20').toBe(80);
  expect((await amountsOf(admin, f.orderIds[1]!)).paid, '另一张订单不受直接支出影响').toBe(40);
});

test('一张对账单两张订单逐单写明 60/40：再登记、作废都不改变明示金额', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await multiOrderFixture(admin, testApp, connection, [60, 40]);
  const recon = await createReconDocs(f, f.docIds, 100, [60, 40]);
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);

  const first = await expenseVia(f.finance, String(recon.id), '2026-11-28', 100);
  expect((await amountsOf(admin, f.orderIds[0]!)).paid, '逐单明示 60').toBe(60);
  expect((await amountsOf(admin, f.orderIds[1]!)).paid, '逐单明示 40').toBe(40);

  await expenseVia(f.finance, String(recon.id), '2026-12-28', 20);
  expect((await amountsOf(admin, f.orderIds[0]!)).paid, '明示金额不随再次登记变化').toBe(60);
  expect((await amountsOf(admin, f.orderIds[1]!)).paid).toBe(40);

  await expectStatus(await f.finance.fetch(`/expenses/${String(first.id)}/void`, write({
    reason: 'S-30-006 作废经多订单对账单登记的 100',
  })), 200);
  expect((await amountsOf(admin, f.orderIds[0]!)).paid, '明示金额不随作废变化').toBe(60);
  expect((await amountsOf(admin, f.orderIds[1]!)).paid).toBe(40);
});

test('多订单对账单作废后，订单已付回到只剩直接登记的数', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await multiOrderFixture(admin, testApp, connection, [60, 40]);
  const recon = await createReconDocs(f, f.docIds, 100, [60, 40]);
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);

  const direct = await expectStatus(await f.finance.fetch('/expenses', write({
    expenseDate: '2026-11-27',
    bindMode: 'purchase_order',
    lines: [{ purchaseOrderId: f.orderIds[0]!, amount: 25 }],
  })), 201);
  expect((await f.finance.fetch(`/expenses/${String(direct.id)}/confirm`, write())).status).toBe(200);
  await expenseVia(f.finance, String(recon.id), '2026-11-28', 100);
  expect((await amountsOf(admin, f.orderIds[0]!)).paid, '直接 25 + 明示 60').toBe(85);
  expect((await amountsOf(admin, f.orderIds[1]!)).paid).toBe(40);

  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/void`, write({
    reason: 'S-30-006 作废多订单对账单',
  })), 200);
  expect((await amountsOf(admin, f.orderIds[0]!)).paid, '只剩直接登记的 25').toBe(25);
  expect((await amountsOf(admin, f.orderIds[1]!)).paid, '经对账单的 40 不再计入').toBe(0);
});

test('三张订单都不填核销金额：登记多少都不回写，不再有向下取整与余数', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await multiOrderFixture(admin, testApp, connection, [30, 30, 30]);
  const recon = await createReconDocs(f, f.docIds, 90, [null, null, null]);
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);

  await expenseVia(f.finance, String(recon.id), '2026-11-28', 0.01);
  for (const orderId of f.orderIds) {
    expect((await amountsOf(admin, orderId)).paid, '没填就不回写').toBe(0);
  }

  await expenseVia(f.finance, String(recon.id), '2026-12-28', 0.02);
  for (const orderId of f.orderIds) {
    expect((await amountsOf(admin, orderId)).paid).toBe(0);
  }
});

test('对账单有来源单据指不到订单：只按填了金额的两张订单回写，不猜也不牵连', async ({
  testApp, connection, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await multiOrderFixture(admin, testApp, connection, [100, 100]);
  // 第三张入库单没有来源订单，也没填核销金额：不参与回写。
  const unmappedItem = await createItem(connection);
  const unmappedDoc = await postedPurchaseDoc(connection, { itemId: unmappedItem, amount: 100 });
  const recon = await createReconDocs(f, [...f.docIds, unmappedDoc], 300, [60, 40, null]);
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);

  const warn = vi.spyOn(
    app.container.resolve(loggingToken).getLogger('finance-writeback'),
    'warn',
  ).mockImplementation(() => undefined);
  try {
    await expenseVia(f.finance, String(recon.id), '2026-11-28', 100);
    expect((await amountsOf(admin, f.orderIds[0]!)).paid, '明示 60').toBe(60);
    expect((await amountsOf(admin, f.orderIds[1]!)).paid, '明示 40').toBe(40);

    // 没填金额的不可映射行不产生原因码日志；不再有「整张不分摊」的日志。
    const skipped = warn.mock.calls.filter(([bindings]) =>
      (bindings as Record<string, unknown>).reconId === String(recon.id));
    expect(skipped, `不应有这张对账单的跳过提示；实际 ${JSON.stringify(warn.mock.calls)}`).toHaveLength(0);
  } finally {
    warn.mockRestore();
  }
});

