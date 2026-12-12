// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import {
  COST_REPORT_SKELETONS,
  EXCLUDED_REPORT_KEYS,
  REPORT_DEFINITIONS,
} from '../../server/providers/report-definitions.js';
import { persistReportThirdBatch } from '../../database/main/seeds/202612020002_seed_reports_third_batch.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry,
  createEmployee,
  createOrder,
  createPartner,
  get,
  jsonOf,
  makeRoleUser,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * RS-RPT-019 / 024 / 025：第三批报表定义、客户流失预警的最近销售订单口径、
 * 不良记录分析、成本类只留列骨架。数据一律编造，连真 Postgres。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const unique = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
const dayAgo = (days: number): string =>
  new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (day: string): number => Math.max(
  0, Math.floor((Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(day)) / 86_400_000),
);

const run = async (session: TestSession, key: string, body: Row = { filters: {} }): Promise<{
  response: Response; body: Row;
}> => {
  const response = await session.fetch(`/reports/${key}/run`, write(body));
  return { response, body: await jsonOf(response) };
};

const firstItem = (body: Row): Row => {
  const items = body.items as Row[];
  expect(items.length).toBeGreaterThan(0);
  return items[0]!;
};

const reportUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  extra: readonly { resource: { type: string; id: string }; actions: { action: string }[] }[],
): Promise<{ session: TestSession; id: string }> => await makeRoleUser(admin, testApp, prefix, [
  { resource: { type: 'composite', id: 'reports' }, actions: [{ action: 'view' }, { action: 'run' }] },
  ...extra,
]);

const submitSales = async (
  admin: TestSession, customerId: string, itemId: string, orderDate: string,
): Promise<void> => {
  const order = await createOrder(admin, 'sales', {
    customerId, orderDate, lines: [{ itemId, qty: 1, price: 10, taxRate: 13 }],
  });
  expect(await (await admin.fetch(
    `/sales-orders/${String(order.id)}/submit`, write(),
  )).status).toBe(200);
};

test('第三批 4 张定义已写入：root 列表回 34 张（含 RS-SAL-039）且含新 key；种子幂等', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  expect(REPORT_DEFINITIONS).toHaveLength(34);
  const list = await jsonOf(await admin.fetch('/reports?pageSize=100', get()));
  expect(list.total).toBe(34);
  const keys = (list.items as Row[]).map((row) => String(row.key));
  for (const key of [
    'customer_churn_warning', 'defect_analysis',
    'maintenance_task_detail', 'production_cost_analysis',
  ]) expect(keys).toContain(key);

  expect(await persistReportThirdBatch(connection.query)).toEqual({ inserted: [], skipped: [
    'customer_churn_warning', 'defect_analysis',
    'maintenance_task_detail', 'production_cost_analysis',
  ] });
}, TIMEOUT);

test('RS-RPT-019 客户流失预警：上次交易取最近销售订单，天数阈值只留久未成交的客户', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const levelCode = unique('LV');
  const followCode = unique('FU');
  await createDictEntry(connection, 'customer_level', levelCode);
  await createDictEntry(connection, 'follow_up_status', followCode);
  const itemId = await createItem(connection);
  const oldCustomer = await createPartner(admin, { isCustomer: true });
  const newCustomer = await createPartner(admin, { isCustomer: true });
  const oldDay = dayAgo(40);
  const newDay = dayAgo(5);
  await submitSales(admin, String(oldCustomer.id), itemId, oldDay);
  await submitSales(admin, String(newCustomer.id), itemId, newDay);

  const sales = await reportUser(admin, testApp, 'rptchurn', [
    { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'view' }] },
  ]);
  // 先断阈值：拿掉 minimum 判断，两组客户都会回来。
  const filtered = await run(sales.session, 'customer_churn_warning', {
    filters: { churnDays: '10' }, dimensions: ['customer'], measures: ['lastTransactionDays'],
  });
  expect(filtered.response.status).toBe(200);
  const kept = (filtered.body.items as Row[]).map((row) =>
    String(row.customerRaw ?? row.customer));
  expect(kept).toContain(String(oldCustomer.id));
  expect(kept).not.toContain(String(newCustomer.id));

  const all = await run(sales.session, 'customer_churn_warning');
  expect(all.response.status, `跑客户流失预警失败：${JSON.stringify(all.body)}`).toBe(200);
  const rows = all.body.items as Row[];
  const byCustomer = new Map(rows.map((row) => [String(row.customerRaw ?? row.customer), row]));
  // 服务端按业务时区取今天，夹具按 UTC 造日期；跨午夜差一天，故给 ±1 天容差。
  expect(Number(byCustomer.get(String(oldCustomer.id))?.lastTransactionDays))
    .toBeGreaterThanOrEqual(daysBetween(oldDay) - 1);
  expect(Number(byCustomer.get(String(oldCustomer.id))?.lastTransactionDays))
    .toBeLessThanOrEqual(daysBetween(oldDay) + 1);
  expect(Number(byCustomer.get(String(newCustomer.id))?.lastTransactionDays))
    .toBeGreaterThanOrEqual(daysBetween(newDay) - 1);
  expect(Number(byCustomer.get(String(newCustomer.id))?.lastTransactionDays))
    .toBeLessThanOrEqual(daysBetween(newDay) + 1);
}, TIMEOUT);

test('RS-RPT-019 白名单：客户级别 / 跟进状态沿用已建字典，猜成本 key 仍 404', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const schema = await jsonOf(await admin.fetch('/reports/customer_churn_warning/schema', get()));
  const columns = schema.columns as Row[];
  const customerLevel = columns.find((column) => column.key === 'customerLevel');
  expect(customerLevel?.ref).toMatchObject({ type: 'dict', dictType: 'customer_level' });
  expect(columns.find((column) => column.key === 'churnDays')?.filter).toMatchObject({ type: 'minimum' });

  const invalid = await run(admin, 'customer_churn_warning', { filters: { price: '1' } });
  expect(invalid.response.status).toBe(400);
  expect(invalid.body.error?.reason).toBe('REPORT_FIELD_INVALID');
  const cost = await run(admin, 'gross_margin');
  expect(cost.response.status).toBe(404);
  expect(EXCLUDED_REPORT_KEYS).toHaveLength(0);
  expect(COST_REPORT_SKELETONS.some((skeleton) => skeleton.key === 'gross_margin')).toBe(true);
}, TIMEOUT);

test('RS-RPT-025 生15 不良记录分析：不良数量、占比与累计占比按检验退货行聚合', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const quality = await reportUser(admin, testApp, 'rptquality', [
    {
      resource: { type: 'composite', id: 'inspectionOrders' },
      actions: [{ action: 'view' }, { action: 'create' }, { action: 'complete' }],
    },
  ]);
  await createEmployee(connection, quality.id);
  const itemId = await createItem(connection);
  const purchase = await createOrder(admin, 'purchase', {
    lines: [{ itemId, qty: 10, price: 20, taxRate: 13 }],
  });
  expect(await (await admin.fetch(
    `/purchase-orders/${String(purchase.id)}/submit`, write(),
  )).status).toBe(200);
  const created = await quality.session.fetch('/inspections', write({
    purchaseOrderId: purchase.id,
    lines: [{
      itemId, inspectionTypeCode: 'full', receivedQty: 10,
      // 不良数量 4（10-6）与合格数量 6 故意不同：把不良源改成合格数会红。
      inspectionQty: 8, qualifiedQty: 6, samplingQty: 2,
      samplingQualifiedQty: 2,
    }],
  }));
  expect(created.status, `建检验单失败：${await created.clone().text()}`).toBe(201);

  const { response, body } = await run(quality.session, 'defect_analysis', {
    filters: {}, dimensions: ['defectItem'],
    measures: ['defectQty', 'defectRate', 'cumulativeRate'],
  });
  expect(response.status, `跑不良记录分析失败：${JSON.stringify(body)}`).toBe(200);
  const row = firstItem(body);
  expect(row.defectQty).toBe(4);
  expect(row.defectRate).toBe(50);
  expect(row.cumulativeRate).toBe(100);
}, TIMEOUT);

test('RS-RPT-025 生8 / 生9 只有列骨架：schema 列出旧系统读到的列，run 不出数', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  for (const key of ['maintenance_task_detail', 'production_cost_analysis']) {
    const schema = await jsonOf(await admin.fetch(`/reports/${key}/schema`, get()));
    const columns = (schema.columns as Row[]).map((column) => String(column.key));
    expect(columns.length).toBeGreaterThan(3);
    const { response, body } = await run(admin, key);
    expect(response.status).toBe(200);
    expect(body.items).toEqual([]);
  }
}, TIMEOUT);
