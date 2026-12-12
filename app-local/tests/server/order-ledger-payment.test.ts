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

import { createAppTest, openTestDatabaseAdmin, testDatabaseSchemaNames } from '../helpers/test-app.js';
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
import { createStandaloneServer } from '../../server/standalone.js';
import { reconciliationMutationsToken } from '../../server/providers/reconciliation.js';

/**
 * R-064 收款段接 R-065 波 2 回写到销售订单的已收金额（receivedAmount）：真 Postgres。
 * 对照三条口径：数字逐项对齐、无数据的段回 null、没有 viewPrice 的会话看不到金额。
 * 测试数据一律编造；客户信息只做诱饵，不进仓库。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

const FINANCE_GRANTS = [
  ...['incomeRecords', 'receivableRecons'].map((id) => ({
    resource: { type: 'composite', id },
    actions: ['view', 'create', 'confirm', 'void'].map((action) => ({ action })),
  })),
  { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'financeView' }] },
];
const LEDGER_ONLY_GRANTS = [
  { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'ledgerView' }] },
];

type TestApp = Parameters<typeof signIn>[0];

async function financeUser(admin: TestSession, app: TestApp): Promise<TestSession> {
  const { session } = await makeRoleUser(admin, app, 'r064payfin', FINANCE_GRANTS);
  return session;
}

async function ledgerOnlyUser(admin: TestSession, app: TestApp): Promise<TestSession> {
  const { session } = await makeRoleUser(admin, app, 'r064payviewer', LEDGER_ONLY_GRANTS);
  return session;
}

async function expectStatus(response: Response, status: number): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

async function saleOrder(
  admin: TestSession,
  connection: DatabaseConnection,
  customerId?: string,
): Promise<Row> {
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    ...(customerId === undefined ? {} : { customerId }),
    orderDate: '2026-11-01',
    lines: [{ itemId, qty: 10, price: 100, taxRate: 13 }],
  });
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  return order;
}

async function income(
  finance: TestSession,
  orderId: string,
  amount: number,
  confirmRecord: boolean,
): Promise<void> {
  const created = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28',
    bindMode: 'sales_order',
    lines: [{ salesOrderId: orderId, amount }],
  })), 201);
  if (confirmRecord) {
    await expectStatus(
      await finance.fetch(`/income-records/${String(created.id)}/confirm`, write()), 200,
    );
  }
}

/** 应收对账单绑一张已过账的出库单，出库单的来源是销售订单：对账单因此指向这张订单。 */
async function receivableRecon(
  finance: TestSession,
  connection: DatabaseConnection,
  customerId: string,
  orderId: string,
  itemId: string,
  warehouseId: string,
  settled: number | null = 100,
): Promise<Row> {
  const docId = `doc-${randomUUID()}`;
  const now = new Date().toISOString();
  await connection.query.insertInto('stock_docs').values({
    id: docId,
    docNo: `CK-${unique('R064')}`,
    docType: 'out',
    reason: 'sales_issue',
    sourceType: 'sales_order',
    sourceId: orderId,
    status: 'posted',
    remark: '',
    createdById: 'r064-test',
    createdAt: now,
    updatedAt: now,
    postedAt: now,
  }).execute();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `dl-${randomUUID()}`,
    docId,
    itemId,
    warehouseId,
    batchNo: '',
    qty: 10,
    taxIncludedPrice: 100,
    taxRate: 13,
    taxIncludedAmount: 1000,
    note: null,
  }).execute();
  return await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-11-28',
    customerId,
    periodAmount: 100,
    outStockDocIds: [docId],
    settledAmounts: { [docId]: settled },
  })), 201);
}

async function incomeViaRecon(
  finance: TestSession,
  reconId: string,
  amount: number,
): Promise<Row> {
  const created = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28',
    bindMode: 'receivable_recon',
    lines: [{ receivableReconId: reconId, amount }],
  })), 201);
  await expectStatus(
    await finance.fetch(`/income-records/${String(created.id)}/confirm`, write()), 200,
  );
  return created;
}

async function postedSalesDoc(
  connection: DatabaseConnection,
  options: { readonly itemId: string; readonly amount: number; readonly orderId: string },
): Promise<string> {
  const docId = `doc-${randomUUID()}`;
  const now = new Date().toISOString();
  await connection.query.insertInto('stock_docs').values({
    id: docId,
    docNo: `CK-${unique('R064')}`,
    docType: 'out',
    reason: 'sales_issue',
    sourceType: 'sales_order',
    sourceId: options.orderId,
    status: 'posted',
    remark: '',
    createdById: 'r064-test',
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

async function receivableReconDocs(
  finance: TestSession,
  customerId: string,
  docIds: readonly string[],
  periodAmount: number,
  settled: readonly (number | null)[] = docIds.map(() => 100),
): Promise<Row> {
  return await expectStatus(await finance.fetch('/receivable-recons', write({
    reconDate: '2026-11-28',
    customerId,
    periodAmount,
    outStockDocIds: [...docIds],
    settledAmounts: Object.fromEntries(docIds.map((id, index) => [id, settled[index] ?? null])),
  })), 201);
}

async function ledgerRow(session: TestSession, orderNo: string): Promise<Row> {
  const body = await jsonOf(await session.fetch(
    `/sales-orders/ledger?q=${encodeURIComponent(orderNo)}`, get(),
  ));
  expect(body.total).toBe(1);
  return body.items![0] as Row;
}

test('收款段逐项对齐 R-065 回写列：两笔已收相加，草稿与作废不算', async ({
  testApp, connection,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(root, testApp);
  const paid = await saleOrder(root, connection);
  const unpaid = await saleOrder(root, connection);

  await income(finance, String(paid.id), 60, true);
  await income(finance, String(paid.id), 40, true);
  await income(finance, String(paid.id), 999, false); // 草稿：不该算钱
  const voided = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28',
    bindMode: 'sales_order',
    lines: [{ salesOrderId: String(paid.id), amount: 888 }],
    confirm: true,
  })), 201);
  // R-080：作废是终态动作，不带原因回 400 —— 这条用例验的是收款段，照契约带上原因。
  await expectStatus(
    await finance.fetch(`/income-records/${String(voided.id)}/void`, write({ reason: '对账前作废重复登记的收入' })), 200,
  );

  const detail = await jsonOf(await root.fetch(`/sales-orders/${String(paid.id)}`, get()));
  expect(detail.receivedAmount).toBe(100);

  const row = await ledgerRow(root, String(paid.orderNo));
  expect(row.payment.status).toBeNull();
  expect(row.payment.qty).toBeNull();
  expect(row.payment.total).toBe(100);

  const emptyRow = await ledgerRow(root, String(unpaid.orderNo));
  expect(emptyRow.payment).toEqual({ status: null, qty: null, total: null });
}, TIMEOUT);

test('保守口径：不归到订单上的收入（含对账单核销）不抬高收款段', async ({
  testApp, connection,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(root, testApp);
  const customer = await createPartner(root, { isCustomer: true });
  const order = await saleOrder(root, connection, String(customer.id));
  await income(finance, String(order.id), 60, true);

  // 不绑定任何销售订单的收入：确认了也不属于这张订单。
  await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'none', amount: 200, confirm: true,
  })), 201);

  // 经应收对账单核销的收入：只回写对账单，不回写订单；台账只读订单回写列。
  const knex = await connection.client<Knex>();
  const now = new Date();
  const reconId = `r064-recon-${randomUUID()}`;
  await knex('receivable_recons').insert({
    id: reconId,
    doc_no: `YS-${unique('R064')}`.slice(0, 32),
    recon_date: '2026-11-28',
    customer_id: String(customer.id),
    period_amount: 500,
    status: 'confirmed',
    recon_status: 'partial',
    reconciled_income_amount: 200,
    reconciled_invoice_amount: 0,
    remark: '',
    created_by_id: 'r064-test',
    confirmed_at: now,
    created_at: now,
    updated_at: now,
  });
  const reconIncomeId = `r064-recon-income-${randomUUID()}`;
  await knex('income_records').insert({
    id: reconIncomeId,
    doc_no: `INCM-${unique('R064')}`.slice(0, 32),
    income_date: '2026-11-28',
    status: 'confirmed',
    bind_mode: 'receivable_recon',
    total_amount: 200,
    remark: '',
    created_by_id: 'r064-test',
    confirmed_at: now,
    created_at: now,
    updated_at: now,
  });
  await knex('income_record_lines').insert({
    id: `r064-recon-line-${randomUUID()}`,
    record_id: reconIncomeId,
    receivable_recon_id: reconId,
    order_payable_amount: 500,
    received_before: 0,
    amount: 200,
    note: null,
  });

  const detail = await jsonOf(await root.fetch(`/sales-orders/${String(order.id)}`, get()));
  expect(detail.receivedAmount).toBe(60);
  const row = await ledgerRow(root, String(order.orderNo));
  expect(row.payment.total).toBe(60);
}, TIMEOUT);

test('没有 viewPrice 的会话看不到收款金额，别的段照常', async ({
  testApp, connection,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(root, testApp);
  const viewer = await ledgerOnlyUser(root, testApp);
  const order = await saleOrder(root, connection);
  await income(finance, String(order.id), 75, true);

  const withPrice = await ledgerRow(root, String(order.orderNo));
  expect(withPrice.payment.total).toBe(75);

  const withoutPrice = await ledgerRow(viewer, String(order.orderNo));
  expect(withoutPrice.payment.status).toBeNull();
  expect(withoutPrice.payment.qty).toBeNull();
  expect(withoutPrice.payment.total).toBeNull();
  expect(withoutPrice.shipping.qty).toBe(0);
  expect(withoutPrice.shipping.total).toBe(10);
}, TIMEOUT);

test('经应收对账单核销的收入计入销售订单已收；作废收入或对账单都回落', async ({
  testApp, connection,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(root, testApp);
  const viewer = await ledgerOnlyUser(root, testApp);
  const customer = await createPartner(root, { isCustomer: true });
  const order = await saleOrder(root, connection, String(customer.id));
  const warehouse = await createWarehouse(root);
  const orderLine = await connection.query
    .selectFrom('sales_order_lines').select('item_id')
    .where('orderId', '=', String(order.id)).executeTakeFirstOrThrow();
  const recon = await receivableRecon(
    finance, connection, String(customer.id), String(order.id),
    orderLine.item_id, String(warehouse.id), 60,
  );
  await expectStatus(await finance.fetch(`/receivable-recons/${String(recon.id)}/confirm`, write()), 200);

  await incomeViaRecon(finance, String(recon.id), 60);
  await income(finance, order.id as string, 40, true);
  let detail = await jsonOf(await root.fetch(`/sales-orders/${String(order.id)}`, get()));
  expect(detail.receivedAmount, '直接 40 + 经对账单 60').toBe(100);

  // 经对账单登记的一笔作废：订单已收回落。
  const extra = await incomeViaRecon(finance, String(recon.id), 20);
  detail = await jsonOf(await root.fetch(`/sales-orders/${String(order.id)}`, get()));
  expect(detail.receivedAmount, '明示金额不随再次登记变化').toBe(100);
  await expectStatus(await finance.fetch(`/income-records/${String(extra.id)}/void`, write({
    reason: 'R-064 作废一笔经对账单登记的收款',
  })), 200);
  detail = await jsonOf(await root.fetch(`/sales-orders/${String(order.id)}`, get()));
  expect(detail.receivedAmount, '明示金额不随作废变化').toBe(100);

  // 对账单本身作废：经它的 60 不再计入，只剩直接登记的 40。
  await expectStatus(await finance.fetch(`/receivable-recons/${String(recon.id)}/void`, write({
    reason: 'R-064 作废对账单后引用它的收款不再计入',
  })), 200);
  detail = await jsonOf(await root.fetch(`/sales-orders/${String(order.id)}`, get()));
  expect(detail.receivedAmount, '对账单作废后只剩直接登记的 40').toBe(40);
  const row = await ledgerRow(root, String(order.orderNo));
  expect(row.payment.total).toBe(40);

  // 既有行为不放松：台账要 ledgerView，金额另要 viewPrice；没有就裁成全 null。
  const hidden = await ledgerRow(viewer, String(order.orderNo));
  expect(hidden.payment.status).toBeNull();
  expect(hidden.payment.qty).toBeNull();
  expect(hidden.payment.total).toBeNull();
}, 60_000);

test('一张应收对账单两张订单逐单写明 60/40：作废对账单后回落', async ({
  testApp, connection,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(root, testApp);
  const customer = await createPartner(root, { isCustomer: true });
  const first = await saleOrder(root, connection, String(customer.id));
  const second = await saleOrder(root, connection, String(customer.id));
  await createWarehouse(root);
  const lineOf = async (orderId: string): Promise<string> => {
    const line = await connection.query
      .selectFrom('sales_order_lines').select('item_id')
      .where('orderId', '=', orderId).executeTakeFirstOrThrow();
    return line.item_id;
  };
  const firstDoc = await postedSalesDoc(connection, {
    itemId: await lineOf(String(first.id)), amount: 60, orderId: String(first.id),
  });
  const secondDoc = await postedSalesDoc(connection, {
    itemId: await lineOf(String(second.id)), amount: 40, orderId: String(second.id),
  });
  const recon = await receivableReconDocs(
    finance, String(customer.id), [firstDoc, secondDoc], 100, [60, 40],
  );
  await expectStatus(await finance.fetch(`/receivable-recons/${String(recon.id)}/confirm`, write()), 200);

  await incomeViaRecon(finance, String(recon.id), 100);
  let firstDetail = await jsonOf(await root.fetch(`/sales-orders/${String(first.id)}`, get()));
  let secondDetail = await jsonOf(await root.fetch(`/sales-orders/${String(second.id)}`, get()));
  expect(firstDetail.receivedAmount, '逐单明示 60').toBe(60);
  expect(secondDetail.receivedAmount, '逐单明示 40').toBe(40);

  await expectStatus(await finance.fetch(`/receivable-recons/${String(recon.id)}/void`, write({
    reason: 'R-064 作废多订单对账单',
  })), 200);
  firstDetail = await jsonOf(await root.fetch(`/sales-orders/${String(first.id)}`, get()));
  secondDetail = await jsonOf(await root.fetch(`/sales-orders/${String(second.id)}`, get()));
  expect(firstDetail.receivedAmount, '对账单作废后不再计入').toBe(0);
  expect(secondDetail.receivedAmount).toBe(0);
}, 60_000);

test('并发：确认绑定对账单的收入与作废对账单按同一锁顺序完成，无 40P01', async ({
  testApp, app, connection,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(root, testApp);
  const customer = await createPartner(root, { isCustomer: true });
  const order = await saleOrder(root, connection, String(customer.id));
  const warehouse = await createWarehouse(root);
  const orderLine = await connection.query
    .selectFrom('sales_order_lines').select('item_id')
    .where('orderId', '=', String(order.id)).executeTakeFirstOrThrow();
  const recon = await receivableRecon(
    finance, connection, String(customer.id), String(order.id),
    orderLine.item_id, String(warehouse.id), 60,
  );
  await expectStatus(await finance.fetch(`/receivable-recons/${String(recon.id)}/confirm`, write()), 200);
  const draft = await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28',
    bindMode: 'receivable_recon',
    lines: [{ receivableReconId: String(recon.id), amount: 60 }],
  })), 201);

  const mutations = app.container.resolve(reconciliationMutationsToken);
  const admin = await openTestDatabaseAdmin(testApp);
  const schema = testDatabaseSchemaNames(testApp)[0];
  const waitForWaiters = async (expected: number): Promise<number> => {
    const deadline = Date.now() + 15_000;
    let waiting = 0;
    while (Date.now() < deadline) {
      const rows = await admin.client.raw(
        `select count(*)::int as n from pg_stat_activity
          where state = 'active' and wait_event_type = 'Lock'
            and query ilike '%receivable_recons%'`,
      );
      waiting = Number(rows.rows?.[0]?.n ?? 0);
      if (waiting >= expected) return waiting;
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    return waiting;
  };

  // 外部事务扣住对账单头，让「作废」与「确认收入」都先停在对账单这把锁上；放行后谁先拿到
  // 对账单，另一路都必须按「对账单 → 订单」的顺序等锁，不能反过来持订单等对账单。
  let blocker: Knex.Transaction | undefined;
  try {
    blocker = await admin.client.transaction();
    await blocker.raw('select id from ??.?? where id = ? for update', [
      schema, 'receivable_recons', String(recon.id),
    ]);
    const voiding = mutations.voidRecon('receivable', String(recon.id), undefined, '并发作废对账单')
      .then(() => null, (error: unknown) => error);
    expect(await waitForWaiters(1), '作废应排在 receivable_recons 的行锁上').toBeGreaterThanOrEqual(1);
    const confirming = mutations.confirmDoc('income', String(draft.id))
      .then(() => null, (error: unknown) => error);
    expect(await waitForWaiters(2), '确认收入也应排在对账单行锁上，而不是先扣住订单').toBeGreaterThanOrEqual(2);

    await blocker.commit();
    blocker = undefined;
    const [voidFailure, confirmFailure] = await Promise.all([voiding, confirming]);
    expect(voidFailure, `作废不应失败：${String(voidFailure)}`).toBeNull();
    expect(confirmFailure, `确认不应失败：${String(confirmFailure)}`).toBeNull();
    const detail = await jsonOf(await root.fetch(`/sales-orders/${String(order.id)}`, get()));
    expect(detail.receivedAmount, '对账单已作废，经它的收款不再计入').toBe(0);
  } finally {
    if (blocker !== undefined && !blocker.isCompleted()) await blocker.rollback().catch(() => {});
    await admin.close();
  }
}, 60_000);
