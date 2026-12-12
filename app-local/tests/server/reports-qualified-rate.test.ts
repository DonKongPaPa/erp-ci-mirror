// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  jsonOf,
  makeRoleUser,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * 采5 采购及退货统计表的「合格率」：按采购订单行关联 IQC 检验结果取真值。
 * 口径：分母 = 合格数 + 不合格数（实际判定的数量），无检验记录给 null（界面画「—」）。
 * 全不合格给真的 0，与「没检验」区分。数据一律编造，连真 Postgres。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

type Inspector = { readonly session: TestSession; readonly id: string };

async function reportInspector(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  connection: DatabaseConnection,
  prefix: string,
): Promise<Inspector> {
  const user = await makeRoleUser(admin, testApp, prefix, [
    { resource: { type: 'composite', id: 'reports' }, actions: [{ action: 'view' }, { action: 'run' }] },
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }] },
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] },
    { resource: { type: 'composite', id: 'inspectionOrders' }, actions: [
      { action: 'view' }, { action: 'create' }, { action: 'complete' },
    ] },
  ]);
  await createEmployee(connection, user.id);
  return user;
}

async function submittedPurchase(
  admin: TestSession,
  itemId: string,
  qty: number,
): Promise<Row> {
  const order = await createOrder(admin, 'purchase', { lines: [{ itemId, qty }] });
  const submit = await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write());
  expect(submit.status, `提交订单失败：${await submit.clone().text()}`).toBe(200);
  return order;
}

/** 到货 received、检验 inspected、合格 qualified；完成后才进报表的判定口径。 */
async function inspected(
  inspector: Inspector,
  orderId: string,
  itemId: string,
  quantities: { received: number; inspected: number; qualified: number },
): Promise<void> {
  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: orderId,
    lines: [{
      itemId, inspectionTypeCode: 'full',
      receivedQty: quantities.received, inspectionQty: quantities.inspected,
      qualifiedQty: quantities.qualified, samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }));
  expect(created.status, `建检验单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);
  const completed = await inspector.session.fetch(`/inspections/${id}/complete`, write());
  expect(completed.status, `完成检验失败：${await completed.clone().text()}`).toBe(200);
}

async function qualifiedRateOf(
  inspector: Inspector,
  itemId: string,
): Promise<string | number | null> {
  const response = await inspector.session.fetch('/reports/purchase_return_stats/run', write({
    filters: { item: itemId }, dimensions: ['item'], measures: ['qualifiedRate'],
  }));
  const body = await jsonOf(response);
  expect(response.status, `跑采5失败：${JSON.stringify(body)}`).toBe(200);
  const items = body.items as Row[];
  expect(items, '按物品筛选只应回这一行').toHaveLength(1);
  const value = items[0]!.qualifiedRate;
  return value === undefined ? null : value as string | number | null;
}

test('采5 合格率：检验 100、合格 90 → 0.9', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await reportInspector(admin, testApp, connection, 'qrfull');
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId, 100);
  await inspected(inspector, String(order.id), itemId, {
    received: 100, inspected: 100, qualified: 90,
  });

  expect(await qualifiedRateOf(inspector, itemId)).toBe(0.9);
}, TIMEOUT);

test('采5 合格率：没有检验记录的行是 null，不是 0', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await reportInspector(admin, testApp, connection, 'qrnone');
  const itemId = await createItem(connection);
  await submittedPurchase(admin, itemId, 100);

  expect(await qualifiedRateOf(inspector, itemId)).toBeNull();
}, TIMEOUT);

test('采5 合格率：到货 100、只检验 50（合格 40）→ 按判定数算 0.8，不是 0.4', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await reportInspector(admin, testApp, connection, 'qrpart');
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId, 100);
  await inspected(inspector, String(order.id), itemId, {
    received: 100, inspected: 50, qualified: 40,
  });

  expect(await qualifiedRateOf(inspector, itemId)).toBe(0.8);
}, TIMEOUT);

test('采5 合格率：检验 100、合格 0 → 真的 0（与没检验的 null 区分）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await reportInspector(admin, testApp, connection, 'qrfail');
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId, 100);
  await inspected(inspector, String(order.id), itemId, {
    received: 100, inspected: 100, qualified: 0,
  });

  expect(await qualifiedRateOf(inspector, itemId)).toBe(0);
}, TIMEOUT);
