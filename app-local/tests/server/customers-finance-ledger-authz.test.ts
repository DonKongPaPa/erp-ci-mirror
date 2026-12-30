// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { randomUUID } from 'node:crypto';

import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createPartner, createWarehouse, get, jsonOf, makeRoleUser, write, type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-096 复刻补齐（第二批）授权：客户详情的开票 / 收款窄读 `customers.financeLedgerView`。
 *
 * 真 Postgres。主会话裁决：销售要能在客户详情里看到开票与收款，给一个只回单号、日期、
 * 金额、备注四列的窄读端点，授权只给 sales（种子 202612010001）。测试数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const CREATE_GRANTS = [
  { resource: { type: 'composite' as const, id: 'incomeRecords' }, actions: [{ action: 'create' }] },
  { resource: { type: 'composite' as const, id: 'saleInvoiceRecords' }, actions: [{ action: 'create' }] },
];

async function roleUser(
  admin: TestSession, testApp: Parameters<typeof signIn>[0], prefix: string, roles: readonly string[],
): Promise<TestSession> {
  const username = `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const created = await admin.fetch('/users', write({
    name: username, username, email: `${username}@example.test`,
    password: 'R096b-authz-123!', roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: 'R096b-authz-123!' });
}

/** 用只持 create 的会话给这个客户造一条收款、一条开票。 */
async function seedRows(
  admin: TestSession, testApp: Parameters<typeof signIn>[0], customerId: string, remark: string,
): Promise<void> {
  const { session: finance } = await makeRoleUser(admin, testApp, 'r096bfin', CREATE_GRANTS);
  for (const [path, body] of [
    ['/income-records', { incomeDate: '2026-11-28', bindMode: 'none', amount: 8, customerId, remark }],
    ['/sale-invoice-records', { invoiceDate: '2026-11-27', bindMode: 'none', amount: 9, customerId, remark }],
  ] as const) {
    const response = await finance.fetch(path, write(body));
    expect(response.status, `建单失败：${await response.clone().text()}`).toBe(201);
  }
}

test('销售经窄读端点只回本客户的开票与收款，每行恰好五列（多 isRefund）；别客户的不出现', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const mine = await createPartner(admin, { isCustomer: true });
  const theirs = await createPartner(admin, { isCustomer: true });
  const mineId = String(mine.id);
  const theirsId = String(theirs.id);
  await seedRows(admin, testApp, mineId, '编造本客户备注');
  await seedRows(admin, testApp, theirsId, '编造别客户备注');
  const sales = await roleUser(admin, testApp, 'r096bseller', ['sales']);

  for (const kind of ['income', 'invoice'] as const) {
    const response = await sales.fetch(
      `/customers/${encodeURIComponent(mineId)}/finance-ledger?kind=${kind}&page=1&pageSize=50`, get(),
    );
    expect(response.status, `${kind} 销售应当能读`).toBe(200);
    const page = await jsonOf(response);
    expect(page.total, `${kind} 只回本客户的一条`).toBe(1);
    const row: Row = page.items[0]!;
    expect(Object.keys(row).sort(), `${kind} 每行恰好五列：原四列 + isRefund`).toEqual([
      'amount', 'date', 'docNo', 'isRefund', 'remark',
    ]);
    expect(row.isRefund, `${kind} 非退款行 isRefund=false`).toBe(false);
    expect(row.remark).toBe('编造本客户备注');
    expect(row.amount).toBe(kind === 'income' ? 8 : 9);
    expect(String(row.docNo)).toMatch(kind === 'income' ? /^INCM-/u : /^[A-Z]+-/u);
    const text = JSON.stringify(page);
    for (const leaked of ['handler', 'email', 'phone', 'department', 'payerName', 'invoiceNo', 'customer', 'lines', 'id']) {
      expect(text, `${kind} 回包不该有 ${leaked}`).not.toContain(`"${leaked}"`);
    }
  }
  // 反向：本客户的回包里，别客户那条的备注不出现。
  const invoice = await sales.fetch(
    `/customers/${encodeURIComponent(mineId)}/finance-ledger?kind=invoice`, get(),
  );
  expect(await invoice.text()).not.toContain('编造别客户备注');
  const theirPage = await jsonOf(await sales.fetch(
    `/customers/${encodeURIComponent(theirsId)}/finance-ledger?kind=income`, get(),
  ));
  // 客户没有行级范围（裁决）：同一销售对别客户照常可读，不按客户收窄。
  expect(theirPage.total, '客户没有行级范围：同一销售对别客户照常可读').toBe(1);
}, TIMEOUT);

test('默认授权下别的角色 403、先授权后校验；只有供应商的标识 404', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const supplier = await createPartner(admin, { isSupplier: true });
  const id = String(customer.id);
  for (const role of ['purchase', 'warehouse', 'planning', 'finance']) {
    const session = await roleUser(admin, testApp, `r096b${role}`, [role]);
    const response = await session.fetch(
      `/customers/${encodeURIComponent(id)}/finance-ledger?kind=income&page=1&pageSize=20`, get(),
    );
    expect(response.status, `${role} 不该有 customers.financeLedgerView`).toBe(403);
    // 带非法查询串也先 403，不先报 400 泄露校验信息。
    const invalid = await session.fetch(`/customers/${encodeURIComponent(id)}/finance-ledger?kind=nope`, get());
    expect(invalid.status, `${role} 非法 kind 也应当先 403`).toBe(403);
  }
  const nobody = await roleUser(admin, testApp, 'r096bnobody', []);
  expect((await nobody.fetch(`/customers/${encodeURIComponent(id)}/finance-ledger?kind=income`, get())).status).toBe(403);

  // 持有者：非法 kind 是 400；只有供应商的标识 404。
  const { session: holder } = await makeRoleUser(admin, testApp, 'r096bholder', [
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'financeLedgerView' }, { action: 'view' }] },
  ]);
  expect((await holder.fetch(`/customers/${encodeURIComponent(id)}/finance-ledger?kind=nope`, get())).status).toBe(400);
  expect((await holder.fetch(
    `/customers/${encodeURIComponent(String(supplier.id))}/finance-ledger?kind=income`, get(),
  )).status).toBe(404);

  // 窄读不给财务单据的 view：开票、收款的列表端点照旧 403（验收 5）。
  const sales = await roleUser(admin, testApp, 'r096bseller2', ['sales']);
  expect((await sales.fetch('/sale-invoice-records', get())).status).toBe(403);
  expect((await sales.fetch('/income-records', get())).status).toBe(403);
  // root 不受限。
  expect((await admin.fetch(`/customers/${encodeURIComponent(id)}/finance-ledger?kind=income`, get())).status).toBe(200);
}, TIMEOUT);

test('窄读分页：pageSize 生效、total 不随页切、非法 kind 400', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const id = String(customer.id);
  await seedRows(admin, testApp, id, '编造分页备注');
  const sales = await roleUser(admin, testApp, 'r096bseller3', ['sales']);
  const page = await jsonOf(await sales.fetch(
    `/customers/${encodeURIComponent(id)}/finance-ledger?kind=income&page=1&pageSize=1`, get(),
  ));
  expect(page.items).toHaveLength(1);
  expect(page.total).toBe(1);
  expect(page.page).toBe(1);
  expect(page.pageSize).toBe(1);
  const second = await jsonOf(await sales.fetch(
    `/customers/${encodeURIComponent(id)}/finance-ledger?kind=income&page=2&pageSize=1`, get(),
  ));
  expect(second.items).toEqual([]);
  expect(second.total).toBe(1);
  expect((await admin.fetch(`/customers/${encodeURIComponent(id)}/finance-ledger`, get())).status, '缺 kind').toBe(400);
}, TIMEOUT);

test('出库记录也走进窄读：四键 + 仓库摘要；只有 financeLedgerView 没有 customers.view 仍然 403', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const id = String(customer.id);
  const item = await createItem(connection);
  const first = await createWarehouse(admin);
  const second = await createWarehouse(admin);
  const now = new Date();
  const docId = `doc-${randomUUID()}`;
  const docNo = `CK-${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
  await connection.query.insertInto('stock_docs').values({
    id: docId, docNo, docType: 'out', reason: 'sales_issue', status: 'posted',
    partnerId: id, docDate: '2026-11-29', payableTotal: 12.5,
    remark: '编造出库备注', createdById: 'r096b-test',
    createdAt: now, updatedAt: now, postedAt: now,
  }).execute();
  for (const [warehouseId, qty] of [[String(first.id), 2], [String(second.id), 1]] as const) {
    await connection.query.insertInto('stock_doc_lines').values({
      id: `dl-${randomUUID()}`, docId, itemId: item, warehouseId, batchNo: '', qty,
      taxIncludedPrice: 5, taxRate: 0, taxIncludedAmount: qty * 5, note: null,
    }).execute();
  }
  // 供应商侧的其他出库（other_out）用同一个 partner_id：按客户回不应出现。
  const otherOutNo = `CK-${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
  await connection.query.insertInto('stock_docs').values({
    id: `doc-${randomUUID()}`, docNo: otherOutNo, docType: 'out', reason: 'other_out', status: 'posted',
    partnerId: id, docDate: '2026-11-30', payableTotal: 3,
    remark: '编造供应商侧出库', createdById: 'r096b-test',
    createdAt: now, updatedAt: now, postedAt: now,
  }).execute();

  const sales = await roleUser(admin, testApp, 'r096bsellerout', ['sales']);
  const response = await sales.fetch(
    `/customers/${encodeURIComponent(id)}/finance-ledger?kind=out&page=1&pageSize=20`, get(),
  );
  expect(response.status, `出库窄读应可读：${await response.clone().text()}`).toBe(200);
  const page = await jsonOf(response);
  expect(page.total, '只回本客户的一条').toBe(1);
  const row: Row = page.items[0]!;
  // 四键 + 仓库摘要；不带标识、经办人、客户与明细。
  expect(Object.keys(row).sort()).toEqual(['amount', 'date', 'docNo', 'remark', 'warehouses']);
  expect(row.docNo).toBe(docNo);
  expect(row.date).toBe('2026-11-29');
  expect(row.amount).toBe(12.5);
  expect(row.remark).toBe('编造出库备注');
  const names = (row.warehouses as Row[]).map((one) => String(one.name)).sort();
  expect(names).toEqual([String(first.name), String(second.name)].sort());
  const text = JSON.stringify(page);
  // 供应商侧的 other_out 不能按客户出库回出来（只认 customers 侧的 reason）。
  expect(text, '供应商侧的 other_out 不能按客户出库回出来').not.toContain(otherOutNo);
  // 顶层键已逐条断言；这里只看人员、客户与明细有没有混进来（仓库的 id 是允许的）。
  for (const leaked of ['handler', 'customer', 'lines', 'email', 'phone']) {
    expect(text, `回包不该有 ${leaked}`).not.toContain(`"${leaked}"`);
  }

  // 只有 financeLedgerView、没有 customers.view：403，且先于参数校验（非法 kind 也 403）。
  const { session: narrowOnly } = await makeRoleUser(admin, testApp, 'r096bnarrowonly', [
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'financeLedgerView' }] },
  ]);
  expect((await narrowOnly.fetch(
    `/customers/${encodeURIComponent(id)}/finance-ledger?kind=out`, get(),
  )).status).toBe(403);
  expect((await narrowOnly.fetch(
    `/customers/${encodeURIComponent(id)}/finance-ledger?kind=nope`, get(),
  )).status, '无 customers.view 时先 403，不先报 400').toBe(403);
}, TIMEOUT);
