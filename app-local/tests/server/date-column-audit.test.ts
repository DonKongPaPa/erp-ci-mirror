// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { DEFAULT_ADMIN_CREDENTIALS, signIn } from '@nocobase/app-plugin-authentication/testing';
import { afterAll, beforeAll, expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createOrder, createWarehouse, get, jsonOf, write, type Row } from '../helpers/orders.js';
import { dateOnly } from '../../server/helpers/date-only.js';

/**
 * 全仓日期排查：date 列在 UTC+8 下回读不能少一天。
 * 造月末 + 年末（2026-12-31），逐模块走真库回读。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Asia/Shanghai'; });
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});
const unique = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8)}`;

test('财务单据日期：2026-12-31 回读不早一天', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const created = await jsonOf(await admin.fetch('/expenses', write({
    expenseDate: '2026-12-31', bindMode: 'none', amount: 1,
  })));
  expect(created.date).toBe('2026-12-31');
  const detail = await jsonOf(await admin.fetch(`/expenses/${String(created.id)}`, get()));
  expect(detail.date).toBe('2026-12-31');
}, TIMEOUT);

test('报表订单日期：2026-12-31 回读不早一天', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'purchase', {
    orderDate: '2026-12-31', lines: [{ itemId, qty: 1, price: 10 }],
  });
  await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write());
  const result = await jsonOf(await admin.fetch('/reports/purchase_detail/run', write({
    filters: { item: itemId }, dimensions: ['date', 'item'], measures: ['qty'],
  })));
  const row = (result.items as Row[]).find((one) => one.itemRaw === itemId);
  expect(row?.date).toBe('2026-12-31');
}, TIMEOUT);

test('业务字典项目日期：起止日期回读不早一天', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const code = unique('PRJ');
  const created = await jsonOf(await admin.fetch('/biz-dict/entries', write({
    dictType: 'project', code, name: '编造项目',
    startDate: '2026-12-31', endDate: '2026-12-31',
  })));
  expect(created.startDate).toBe('2026-12-31');
  expect(created.endDate).toBe('2026-12-31');
  const list = await jsonOf(await admin.fetch(
    `/biz-dict/entries?dictType=project&q=${code}`, get(),
  ));
  expect((list.items as Row[])[0]).toMatchObject({
    startDate: '2026-12-31', endDate: '2026-12-31',
  });
}, TIMEOUT);

test('物品往来摘要的订单日期：2026-12-31 回读不早一天', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'purchase', {
    orderDate: '2026-12-31', lines: [{ itemId, qty: 1, price: 10 }],
  });
  await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write());
  const relations = await jsonOf(await admin.fetch(`/items/${itemId}/relations`, get()));
  const purchase = (relations.purchases as Row[])
    .find((one) => one.orderNo === order.orderNo);
  expect(purchase?.orderDate).toBe('2026-12-31');
}, TIMEOUT);

test('运行时区守门：测试进程固定 Asia/Shanghai', () => {
  expect(new Date(2026, 11, 31).toISOString().slice(0, 10)).toBe('2026-12-30');
});

async function postedStockDoc(
  connection: Parameters<typeof createItem>[0], admin: Parameters<typeof createItem>[1],
  kind: 'in' | 'out', docDate: string,
): Promise<{ id: string; docNo: string; itemId: string }> {
  const itemId = await createItem(connection);
  const warehouse = await createWarehouse(admin);
  const id = `doc-${randomUUID()}`;
  const docNo = `${kind === 'in' ? 'RK' : 'CK'}-${unique('D')}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id, docNo, docType: kind, reason: kind === 'in' ? 'purchase_receipt' : 'sales_issue',
    status: 'posted', docDate, remark: '', createdById: 'date-audit',
    createdAt: now, updatedAt: now, postedAt: now,
  }).execute();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `dl-${randomUUID()}`, docId: id, itemId, warehouseId: String(warehouse.id),
    qty: 1, taxIncludedPrice: 10, taxRate: 13, taxIncludedAmount: 10, note: null,
  }).execute();
  return { id, docNo, itemId };
}

test('退货来源单与打印日期：2026-12-31 回读不早一天', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const doc = await postedStockDoc(connection, admin, 'in', '2026-12-31');
  const options = await jsonOf(await admin.fetch('/purchase-returns/source-options', get()));
  const source = (options.items as Row[]).find((row) => row.docNo === doc.docNo);
  expect(source?.docDate).toBe('2026-12-31');
  const printed = await jsonOf(await admin.fetch(`/doc-print/purchase-receipt/${doc.docNo}`, get()));
  expect(printed.docDate).toBe('2026-12-31');
}, TIMEOUT);

test('销售退货财务选项：posted_at 按 Asia/Shanghai 取日', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await (await import('../helpers/orders.js')).createPartner(admin, { isCustomer: true });
  const id = `ret-${randomUUID()}`;
  await connection.query.insertInto('return_docs').values({
    id, docNo: `XSTH-${unique('R')}`, docType: 'sales', sourceId: unique('SRC'),
    sourceType: 'stock_doc', sourceKey: unique('SK'), createdById: 'date-audit',
    partnerId: customer.id, status: 'posted', postedAt: '2026-12-30T16:30:00Z',
    postedById: 'date-audit', remark: '', createdAt: new Date('2026-12-30T16:30:00Z'),
    updatedAt: new Date('2026-12-30T16:30:00Z'),
  }).execute();
  const options = await jsonOf(await admin.fetch('/sales-returns/finance-options', get()));
  const row = (options.items as Row[]).find((one) => one.id === id);
  expect(row?.returnDate).toBe('2026-12-31');
}, TIMEOUT);


test('dateOnly 的 Date 分支：本地 2026-12-31 不按 UTC 退成 12-30', () => {
  expect(dateOnly(new Date(2026, 11, 31))).toBe('2026-12-31');
});
