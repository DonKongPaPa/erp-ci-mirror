// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry,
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
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-080 一期（财务与请购请款批）：八个作废端点逐条验两个方向。
 * 不带 reason → 400 OPLOG_REASON_REQUIRED、日志不增、状态不变、上游回写不变；
 * 带 reason → 200、状态变 void、那一行 operation_logs.reason 等于提交值。
 * 全部在真 Postgres 上跑，数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 60_000;
type Conn = Parameters<typeof createItem>[0];

const VOID_REASON = 'R080 重复单据作废';

async function allLogs(connection: Conn): Promise<Row[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as Row[];
}

async function statusOf(admin: TestSession, base: string, id: string): Promise<string> {
  const response = await admin.fetch(`${base}/${encodeURIComponent(id)}`, get());
  expect(response.status, `读 ${base}/${id} 失败：${await response.clone().text()}`).toBe(200);
  return String((await jsonOf(response)).status);
}

/** 已过账的出/入库单据，给对账单建单用。 */
async function postedDoc(
  connection: Conn,
  admin: TestSession,
  docType: 'out' | 'in',
): Promise<string> {
  const item = await createItem(connection);
  await createWarehouse(admin);
  const id = `doc-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id, docNo: unique(docType === 'out' ? 'CK' : 'RK'),
    docType, reason: docType === 'out' ? 'sale_out' : 'purchase_in',
    status: 'posted', remark: '', createdById: 'r080-finance-test',
    createdAt: now, updatedAt: now, postedAt: now,
  }).execute();
  const warehouse = await connection.query
    .selectFrom('warehouses').select('id').limit(1).executeTakeFirstOrThrow();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `dl-${randomUUID()}`, docId: id, itemId: item,
    warehouseId: warehouse.id, batchNo: '', qty: 5,
    taxIncludedPrice: 20, taxRate: 13, taxIncludedAmount: 100, note: null,
  }).execute();
  return id;
}

async function payableOrder(admin: TestSession, connection: Conn): Promise<Row> {
  const supplier = await createPartner(admin, { isSupplier: true });
  const item = await createItem(connection);
  const order = await createOrder(admin, 'purchase', {
    supplierId: supplier.id,
    lines: [{ itemId: item, qty: 100, price: 100, taxRate: 13 }],
  });
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  return order;
}

async function createDepartment(admin: TestSession, connection: Conn): Promise<string> {
  const code = unique('DEPT');
  const created = await admin.fetch('/departments', write({
    title: `编造的请购部门${code}`, code, kind: 'department',
  }));
  expect(created.status, `建部门失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  const id = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  expect(id).not.toBe('');
  await connection.query.updateTable('departments')
    .set({ managerId: String(admin.user.id), active: true }).where('id', '=', id).execute();
  return id;
}

test('八个作废端点：不带理由 400 且不回写、带理由 200 且原因落库', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  /** 每条作废断言都先打无理由的 400，再打带理由的 200，逐项核对日志与状态。 */
  const assertVoid = async (
    label: string,
    base: string,
    docId: string,
    expectedBefore: string,
    upstreamRead?: () => Promise<unknown>,
  ): Promise<void> => {
    const path = `${base}/${encodeURIComponent(docId)}/void`;
    const beforeLogs = (await allLogs(connection)).length;
    const upstreamBefore = upstreamRead === undefined ? undefined : await upstreamRead();

    const denied = await admin.fetch(path, write({}));
    expect(denied.status, `${label} 不带理由应为 400：${await denied.clone().text()}`).toBe(400);
    expect(((await jsonOf(await denied.clone())).error as Row)?.reason).toBe('OPLOG_REASON_REQUIRED');
    expect((await allLogs(connection)).length, `${label} 不带理由不该写日志`).toBe(beforeLogs);
    expect(await statusOf(admin, base, docId), `${label} 不带理由状态不变`).toBe(expectedBefore);
    if (upstreamRead !== undefined) {
      expect(await upstreamRead(), `${label} 不带理由上游回写不变`).toEqual(upstreamBefore);
    }

    const beforeOk = (await allLogs(connection)).length;
    const accepted = await admin.fetch(path, write({ reason: VOID_REASON }));
    expect(accepted.status, `${label} 带理由应为 200：${await accepted.clone().text()}`).toBe(200);
    expect(await statusOf(admin, base, docId), `${label} 带理由后状态变 void`).toBe('void');
    const after = await allLogs(connection);
    expect(after.length, `${label} 带理由恰好多一行日志`).toBe(beforeOk + 1);
    const voidRows = after.filter((row) => row.docId === docId && row.action === 'void');
    expect(voidRows, `${label} 只有一条 void 记录`).toHaveLength(1);
    expect(String(voidRows[0]!.reason), `${label} 原因原样落库`).toBe(VOID_REASON);
    if (upstreamRead !== undefined) {
      expect(await upstreamRead(), `${label} 带理由后上游回写发生变化`).not.toEqual(upstreamBefore);
    }
  };

  // ① 四类财务单据（支出与到票另有一组带上游回写的用例）。
  const financeCases = [
    { base: '/expenses', dateField: 'expenseDate', typeField: 'expenseTypeCode', dict: 'expense_type', fund: true },
    { base: '/invoice-receipts', dateField: 'invoiceDate', typeField: 'invoiceTypeCode', dict: 'invoice_type', fund: false },
    { base: '/income-records', dateField: 'incomeDate', typeField: 'incomeTypeCode', dict: 'income_type', fund: true },
    { base: '/sale-invoice-records', dateField: 'invoiceDate', typeField: 'invoiceTypeCode', dict: 'invoice_type', fund: false },
  ] as const;
  for (const config of financeCases) {
    const code = unique('TYPE');
    await createDictEntry(connection, config.dict, code);
    const fund = config.fund ? unique('FUND') : undefined;
    if (fund !== undefined) await createDictEntry(connection, 'fund_account', fund);
    const created = await admin.fetch(config.base, write({
      [config.dateField]: '2026-11-28', bindMode: 'none',
      [config.typeField]: code,
      ...(fund === undefined ? {} : { fundAccountCode: fund }),
      amount: 123.45, remark: 'R080 编造草稿',
    }));
    expect(created.status, `${config.base} 建单失败：${await created.clone().text()}`).toBe(201);
    const id = String((await jsonOf(created)).id);
    await assertVoid(config.base, config.base, id, 'draft');
  }

  // ② 支出 / 到票各一张绑订单的已登记单据：验证 400 时订单回写不动、200 后回退。
  const boundCases = [
    { base: '/expenses', dateField: 'expenseDate', typeField: 'expenseTypeCode', dict: 'expense_type', amountField: 'paidAmount' },
    { base: '/invoice-receipts', dateField: 'invoiceDate', typeField: 'invoiceTypeCode', dict: 'invoice_type', amountField: 'invoicedAmount' },
  ] as const;
  for (const config of boundCases) {
    const order = await payableOrder(admin, connection);
    const code = unique('TYPE');
    await createDictEntry(connection, config.dict, code);
    const created = await admin.fetch(config.base, write({
      [config.dateField]: '2026-11-28', bindMode: 'purchase_order',
      [config.typeField]: code, confirm: true,
      lines: [{ purchaseOrderId: String(order.id), amount: 100 }],
    }));
    expect(created.status, `${config.base} 绑订单建单失败：${await created.clone().text()}`).toBe(201);
    const id = String((await jsonOf(created)).id);
    const orderRead = async (): Promise<unknown> => {
      const detail = await jsonOf(await admin.fetch(`/purchase-orders/${String(order.id)}`, get()));
      return detail[config.amountField];
    };
    expect(await orderRead(), `${config.base} 登记后订单回写`).toBe(100);
    await assertVoid(config.base, config.base, id, 'confirmed', orderRead);
    expect(await orderRead(), `${config.base} 作废后订单回写归零`).toBe(0);
  }

  // ③ 两张对账单。
  const reconCases = [
    { base: '/receivable-recons', side: 'out' as const },
    { base: '/payable-recons', side: 'in' as const },
  ] as const;
  for (const config of reconCases) {
    const partner = await createPartner(admin, {
      isCustomer: config.side === 'out', isSupplier: config.side === 'in',
    });
    const sourceId = await postedDoc(connection, admin, config.side);
    const created = await admin.fetch(config.base, write({
      reconDate: '2026-11-28', periodAmount: 100, remark: 'R080 编造对账单',
      ...(config.side === 'out'
        ? { customerId: partner.id, outStockDocIds: [sourceId] }
        : { supplierId: partner.id, purchaseStockDocIds: [sourceId] }),
    }));
    expect(created.status, `${config.base} 建单失败：${await created.clone().text()}`).toBe(201);
    const id = String((await jsonOf(created)).id);
    await assertVoid(config.base, config.base, id, 'draft');
  }

  // ④ 请购单与请款单。
  const departmentId = await createDepartment(admin, connection);
  await createEmployee(connection, String(admin.user.id));
  const purchaseCreated = await admin.fetch('/purchase-requests', write({
    departmentId, requesterUserId: String(admin.user.id), description: 'R080 编造请购',
  }));
  expect(purchaseCreated.status, `请购建单失败：${await purchaseCreated.clone().text()}`).toBe(201);
  const purchaseId = String((await jsonOf(purchaseCreated)).id);
  await assertVoid('/purchase-requests', '/purchase-requests', purchaseId, 'draft');

  const financeCreated = await admin.fetch('/finance-requests', write({
    docType: 'payment_request', amount: 100, reason: 'R080 编造事由',
  }));
  expect(financeCreated.status, `请款建单失败：${await financeCreated.clone().text()}`).toBe(201);
  const financeId = String((await jsonOf(financeCreated)).id);
  await assertVoid('/finance-requests', '/finance-requests', financeId, 'draft');
}, TIMEOUT);
