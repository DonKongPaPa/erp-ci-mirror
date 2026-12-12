// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS, signIn, type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry, createOrder, createPartner, createWarehouse, get, jsonOf,
  unique, write, type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 用户 2026-12-03 业务裁决：对账单上逐单写明核销金额，推翻 #500 的占比分摊。
 * 金额一律编造；这里只跑真 Postgres。
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'ReconLine-sim-123!';
type App = Parameters<typeof signIn>[0];
type Conn = DatabaseConnection;
const TIMEOUT = 60_000;

async function financeUser(admin: TestSession, app: App): Promise<TestSession> {
  const username = unique('reconlinefin');
  const created = await admin.fetch('/users', write({
    name: '编造的财务姓名', username,
    email: `${username.toLowerCase()}@example.test`, password: PASSWORD,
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
  readonly supplierId: string;
  readonly invoiceTypeCode: string;
  readonly orderIds: readonly string[];
  readonly docIds: readonly string[];
}

/** 每张订单一张已过账采购入库单；快照金额与核销金额故意不同，用来证明不再按占比分摊。 */
async function fixture(
  admin: TestSession, app: App, connection: Conn, snapshotAmounts: readonly number[],
): Promise<Fixture> {
  const finance = await financeUser(admin, app);
  const supplier = await createPartner(admin, { isSupplier: true });
  const invoiceTypeCode = unique('VAT-LINE');
  await createDictEntry(connection, 'invoice_type', invoiceTypeCode);
  await createWarehouse(admin);
  const warehouse = await connection.query
    .selectFrom('warehouses').select('id').limit(1).executeTakeFirstOrThrow();
  const orderIds: string[] = [];
  const docIds: string[] = [];
  for (const [index, amount] of snapshotAmounts.entries()) {
    const itemId = await createItem(connection);
    const order = await createOrder(admin, 'purchase', {
      supplierId: supplier.id,
      lines: [{ itemId, qty: amount / 10, price: 10, taxRate: 13 }],
    });
    expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);
    orderIds.push(String(order.id));
    const docId = `doc-${randomUUID()}`;
    const now = new Date().toISOString();
    await connection.query.insertInto('stock_docs').values({
      id: docId, docNo: `RK-LINE-${index}-${unique('X')}`,
      docType: 'in', reason: 'purchase_receipt',
      sourceType: 'purchase_order', sourceId: String(order.id),
      status: 'posted', remark: '', createdById: 'recon-line-test',
      createdAt: now, updatedAt: now, postedAt: now,
    }).execute();
    await connection.query.insertInto('stock_doc_lines').values({
      id: `dl-${randomUUID()}`, docId, itemId, warehouseId: warehouse.id,
      batchNo: '', qty: amount / 10, taxIncludedPrice: 10, taxRate: 13,
      taxIncludedAmount: amount, note: null,
    }).execute();
    docIds.push(docId);
  }
  return { finance, supplierId: String(supplier.id), invoiceTypeCode, orderIds, docIds };
}

async function createRecon(
  f: Fixture, settled: Readonly<Record<string, number | null>>,
): Promise<Row> {
  return await expectStatus(await f.finance.fetch('/payable-recons', write({
    reconDate: '2026-11-28', supplierId: f.supplierId, periodAmount: 100,
    purchaseStockDocIds: [...f.docIds], invoiceTypeCode: f.invoiceTypeCode,
    ...(Object.keys(settled).length > 0 ? { settledAmounts: settled } : {}),
  })), 201);
}

async function expense(f: Fixture, reconId: string, amount: number): Promise<Response> {
  return await f.finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'payable_recon',
    lines: [{ payableReconId: reconId, amount }],
  }));
}

async function confirmExpense(f: Fixture, id: string): Promise<void> {
  await expectStatus(await f.finance.fetch(`/expenses/${id}/confirm`, write()), 200);
}

async function paidOf(admin: TestSession, orderId: string): Promise<number> {
  const detail = await jsonOf(await admin.fetch(`/purchase-orders/${orderId}`, get()));
  return Number(detail.paidAmount ?? 0);
}

test('逐单核销金额直接回写：快照 30/70、明示 60/40，订单分别 60.00 / 40.00', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, [30, 70]);
  const recon = await createRecon(f, { [f.docIds[0]!]: 60, [f.docIds[1]!]: 40 });
  const byDoc = new Map((recon.snapshotLines as Row[]).map((line) => [line.sourceDocId, line.settledAmount]));
  expect(byDoc.get(f.docIds[0]!), '保存后回读要能看到逐单核销金额').toBe(60);
  expect(byDoc.get(f.docIds[1]!)).toBe(40);
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);

  await confirmExpense(f, String((await expectStatus(await expense(f, String(recon.id), 100), 201)).id));
  expect(await paidOf(admin, f.orderIds[0]!)).toBe(60);
  expect(await paidOf(admin, f.orderIds[1]!)).toBe(40);
}, TIMEOUT);

test('不填核销金额：回写后两张订单已付保持 0，不回落到占比分摊', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, [30, 70]);
  const recon = await createRecon(f, {});
  for (const line of recon.snapshotLines as Row[]) {
    expect(line.settledAmount).toBeNull();
  }
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);
  await confirmExpense(f, String((await expectStatus(await expense(f, String(recon.id), 100), 201)).id));
  expect(await paidOf(admin, f.orderIds[0]!), '不填就不回写').toBe(0);
  expect(await paidOf(admin, f.orderIds[1]!)).toBe(0);
}, TIMEOUT);

test('只填一张：填了的订单回写明示金额，没填的订单不回写', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, [30, 70]);
  const recon = await createRecon(f, { [f.docIds[0]!]: 25 });
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);
  await confirmExpense(f, String((await expectStatus(await expense(f, String(recon.id), 100), 201)).id));
  expect(await paidOf(admin, f.orderIds[0]!)).toBe(25);
  expect(await paidOf(admin, f.orderIds[1]!)).toBe(0);
}, TIMEOUT);

test('加总校验：逐单核销金额之和超过支出记录金额时拒绝登记', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, [30, 70]);
  const recon = await createRecon(f, { [f.docIds[0]!]: 60, [f.docIds[1]!]: 40 });
  await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);

  const tooSmall = await expectStatus(await expense(f, String(recon.id), 70), 201);
  const rejected = await f.finance.fetch(`/expenses/${String(tooSmall.id)}/confirm`, write());
  const body = await jsonOf(rejected);
  expect(rejected.status).toBe(422);
  expect(body.error?.reason).toBe('FINANCE_SETTLED_AMOUNT_EXCEEDED');
  expect(await paidOf(admin, f.orderIds[0]!)).toBe(0);

  await confirmExpense(f, String((await expectStatus(await expense(f, String(recon.id), 100), 201)).id));
  expect(await paidOf(admin, f.orderIds[0]!)).toBe(60);
}, TIMEOUT);

test('草稿可改核销金额，保存后回读是改后的数', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, [30, 70]);
  const recon = await createRecon(f, { [f.docIds[0]!]: 60, [f.docIds[1]!]: 40 });
  const updated = await expectStatus(await f.finance.fetch(`/payable-recons/${String(recon.id)}`, write({
    settledAmounts: { [f.docIds[0]!]: 45, [f.docIds[1]!]: 55 },
  }, 'PATCH')), 200);
  const byDoc = new Map((updated.snapshotLines as Row[]).map((line) => [line.sourceDocId, line.settledAmount]));
  expect(byDoc.get(f.docIds[0]!)).toBe(45);
  expect(byDoc.get(f.docIds[1]!)).toBe(55);
  await admin.fetch(`/purchase-orders/${f.orderIds[0]!}`, get()).then((r) => expect(r.status).toBe(200));
}, TIMEOUT);
