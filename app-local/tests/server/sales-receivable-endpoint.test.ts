// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  get,
  jsonOf,
  makeRoleUser,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 前端两处下拉走 sales-orders/receivable；端点在 reconciliation 路由以
 * salesOrders.financeView 注册（R-065.md:359）。下拉把空关键词原样发成 ?q=，
 * 这个测试钉住端点对空 q 的容忍，以及财务只能走 receivable、不能走 shippable。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

const FINANCE_GRANTS = [
  { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'financeView' }] },
];
const KEEPER_GRANTS = [
  { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'ship' }] },
];

async function statusAndBody(
  response: Response, status: number,
): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

/**
 * 财务支出记录选「绑定销售订单」：即使 q 为空串也必须能列出已确认的销售订单。
 * 变异：把 ReceivableListQuery.q 的 optionQuery 换回 min(1) → 本条 400 而红。
 */
test('财务空关键词下拉：GET sales-orders/receivable?q=&pageSize=100 回 200', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId, qty: 3, price: 226, taxRate: 13 }], remark: '不该被财务看到',
  });
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);

  const { session: finance } = await makeRoleUser(admin, testApp, 'recvfinance', FINANCE_GRANTS);
  const body = await statusAndBody(
    await finance.fetch('/sales-orders/receivable?q=&pageSize=100', get()), 200,
  );
  expect(body.total).toBeGreaterThan(0);
  const row = body.items!.find((item) => item.id === order.id) ?? body.items![0];
  expect(row, '下拉必须列出这张已确认的销售订单').toBeDefined();
  for (const key of ['lines', 'remark', 'price', 'handler', 'handlerUserId']) {
    expect(Object.keys(row!)).not.toContain(key);
  }
  expect(Object.keys(row!)).toContain('payableTotal');
  expect(Object.keys(row!)).toContain('customer');
}, TIMEOUT);

/** 非空关键词与不带 q 的基线：修空 q 不能破坏这两种正常调用。 */
test('财务带关键词与不带关键词的窄读仍是 200', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId, qty: 2, price: 113, taxRate: 13 }],
  });
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  const { session: finance } = await makeRoleUser(admin, testApp, 'recvbase', FINANCE_GRANTS);

  const noQ = await statusAndBody(
    await finance.fetch('/sales-orders/receivable?pageSize=100', get()), 200,
  );
  expect(noQ.total).toBeGreaterThan(0);
  const withQ = await statusAndBody(
    await finance.fetch(`/sales-orders/receivable?q=${encodeURIComponent(String(order.orderNo))}&pageSize=100`, get()), 200,
  );
  expect(withQ.items!.length).toBeGreaterThan(0);
}, TIMEOUT);

/**
 * 授权核实：财务只有 financeView，走 shippable（需 ship/view）应 403；
 * 仓管有 ship 才能走 shippable。钉死「方案 B 改前端去请求 shippable」不成立。
 */
test('财务不能走 sales-orders/shippable（403），仓管可以（200）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId, qty: 1, price: 100, taxRate: 13 }],
  });
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);

  const { session: finance } = await makeRoleUser(admin, testApp, 'recvshipno', FINANCE_GRANTS);
  expect(
    (await finance.fetch('/sales-orders/shippable?pageSize=100', get())).status,
    '财务没有 ship/view，shippable 应 403',
  ).toBe(403);

  const { session: keeper } = await makeRoleUser(admin, testApp, 'recvshipyes', KEEPER_GRANTS);
  const body = await statusAndBody(
    await keeper.fetch('/sales-orders/shippable?pageSize=100', get()), 200,
  );
  expect(body.items!.length).toBeGreaterThan(0);
  expect(Object.keys(body.items![0]!)).not.toContain('payableTotal');
}, TIMEOUT);
