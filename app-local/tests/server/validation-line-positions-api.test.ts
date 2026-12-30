// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createPartner,
  createOrder,
  get,
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 明细行错误定位（全站校验审查第 6 批）：规则码不变，422 的 error.fieldViolations
 * 带 { line, field }。行号从 1 数。测试数据一律编造；不连开发库。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

interface Position {
  readonly line: number;
  readonly field: string;
}

function positionsOf(body: Row): readonly Position[] {
  const raw = (body.error as Row | undefined)?.fieldViolations;
  expect(Array.isArray(raw)).toBe(true);
  return (raw as Row[]).map((item) => ({
    line: Number(item.line),
    field: String(item.field),
  }));
}

async function rejected(response: Response, reason: string): Promise<Row> {
  expect(response.status).toBe(422);
  const body = await jsonOf(response);
  expect(body.error?.reason).toBe(reason);
  return body;
}

test('订单：第 2 行数量不为正指到第 2 行 qty；多行不合法给出全部位置', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const items = [await createItem(connection), await createItem(connection), await createItem(connection)];
  const base = {
    customerId: customer.id,
    orderDate: '2026-11-28',
  };
  // 草稿允许数量 0；提交时才报 ORDER_LINE_INVALID，行号按详情里的行序（id 升序）。
  const zero = await admin.fetch('/sales-orders', write({
    ...base,
    lines: [
      { itemId: items[0], qty: 1 },
      { itemId: items[1], qty: 0 },
    ],
  }));
  expect(zero.status, `数量 0 草稿应 201：${await zero.clone().text()}`).toBe(201);
  const zeroDraft = await jsonOf(zero);
  const zeroDetail = await jsonOf(
    await admin.fetch(`/sales-orders/${String(zeroDraft.id)}`, get()),
  );
  const zeroLines = (zeroDetail.lines ?? []).map((line) => String(line.itemId));
  const zeroRow = zeroLines.indexOf(items[1]!) + 1;
  expect(zeroRow, '前置：详情里找得到第 2 件物料').toBeGreaterThanOrEqual(1);
  const one = await rejected(
    await admin.fetch(`/sales-orders/${String(zeroDraft.id)}/submit`, write()),
    'ORDER_LINE_INVALID',
  );
  expect(positionsOf(one)).toEqual([{ line: zeroRow, field: 'qty' }]);

  const zeros = await admin.fetch('/sales-orders', write({
    ...base,
    lines: [
      { itemId: items[0], qty: 1 },
      { itemId: items[1], qty: 0 },
      { itemId: items[2], qty: 0 },
    ],
  }));
  expect(zeros.status, `多行数量 0 草稿应 201：${await zeros.clone().text()}`).toBe(201);
  const zerosDraft = await jsonOf(zeros);
  const zerosDetail = await jsonOf(
    await admin.fetch(`/sales-orders/${String(zerosDraft.id)}`, get()),
  );
  const zerosLines = (zerosDetail.lines ?? []).map((line) => String(line.itemId));
  const zeroPositions = zerosLines
    .map((itemId, index) => ({ itemId, line: index + 1 }))
    .filter(({ itemId }) => itemId === items[1] || itemId === items[2])
    .map(({ line }) => ({ line, field: 'qty' }));
  expect(zeroPositions, '前置：两行数量 0 都能定位').toHaveLength(2);
  const many = await rejected(
    await admin.fetch(`/sales-orders/${String(zerosDraft.id)}/submit`, write()),
    'ORDER_LINE_INVALID',
  );
  expect(positionsOf(many)).toEqual(zeroPositions);

  // 草稿本身仍挡数量为负，多行不合法给出全部位置。
  const negative = await rejected(
    await admin.fetch('/sales-orders', write({
      ...base,
      lines: [
        { itemId: items[0], qty: 1 },
        { itemId: items[1], qty: -2 },
        { itemId: items[2], qty: -3 },
      ],
    })),
    'ORDER_LINE_INVALID',
  );
  expect(positionsOf(negative)).toEqual([
    { line: 2, field: 'qty' },
    { line: 3, field: 'qty' },
  ]);
}, TIMEOUT);

test('请购：第 2 行重复物料指到第 2 行 item；多行重复给出全部位置', async ({
  testApp, connection,
}) => {
  const admin: TestSession = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const username = unique('R021PLAN').toLowerCase();
  const password = 'R021-request-test-123!';
  const made = await admin.fetch('/users', write({
    name: username, username, email: `${username}@example.test`, password,
    roleScopes: { app: ['planning'] },
  }));
  expect(made.status).toBe(201);
  const madeBody = await jsonOf(made);
  const plannerId = String((madeBody.data as Row | undefined)?.id ?? madeBody.id);
  const planner = await signIn(testApp, { username, password });
  await createEmployee(connection, plannerId);
  const tag = unique('DEPT');
  const created = await admin.fetch('/departments', write({
    title: `校验定位部${tag}`, code: tag, kind: 'department',
  }));
  expect(created.status).toBe(201);
  const createdBody = await jsonOf(created);
  const departmentId = String((createdBody.data as Row | undefined)?.id ?? createdBody.id);
  await connection.query.updateTable('departments')
    .set({ managerId: plannerId, active: true }).where('id', '=', departmentId).execute();

  const draft = await planner.fetch('/purchase-requests', write({ departmentId }));
  expect(draft.status).toBe(201);
  const requestId = String((await jsonOf(draft)).id);
  const item = await createItem(connection);
  // zod 先挡住 qty<=0；重复物料是服务层规则，能走到这里。
  const lines = (count: number) =>
    Array.from({ length: count }, () => ({ itemId: item, qty: 1 }));
  const one = await rejected(
    await planner.fetch(`/purchase-requests/${requestId}/lines`, write({ lines: lines(2) })),
    'PURCHASE_REQUEST_LINE_INVALID',
  );
  expect(positionsOf(one)).toEqual([{ line: 2, field: 'item' }]);

  const many = await rejected(
    await planner.fetch(`/purchase-requests/${requestId}/lines`, write({ lines: lines(3) })),
    'PURCHASE_REQUEST_LINE_INVALID',
  );
  expect(positionsOf(many)).toEqual([
    { line: 2, field: 'item' },
    { line: 3, field: 'item' },
  ]);
}, TIMEOUT);

test('财务：第 2 行金额小数位不合法指到第 2 行 amount；多行给出全部位置', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await createPartner(admin, { isSupplier: true });
  const payable = async (): Promise<string> => {
    const order = await createOrder(admin, 'purchase', {
      supplierId: supplier.id,
      lines: [{ itemId: await createItem(connection), qty: 10, price: 100 }],
    });
    expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);
    return String(order.id);
  };
  const [first, second, third] = [await payable(), await payable(), await payable()];
  const body = (rows: readonly [string, number][]) => ({
    expenseDate: '2026-11-28', bindMode: 'purchase_order',
    lines: rows.map(([purchaseOrderId, amount]) => ({ purchaseOrderId, amount })),
  });
  const one = await rejected(
    await admin.fetch('/expenses', write(body([[first, 1], [second, 1.234]]))),
    'FINANCE_LINE_INVALID',
  );
  expect(positionsOf(one)).toEqual([{ line: 2, field: 'amount' }]);

  const many = await rejected(
    await admin.fetch('/expenses', write(body([[first, 1], [second, 1.234], [third, 2.567]]))),
    'FINANCE_LINE_INVALID',
  );
  expect(positionsOf(many)).toEqual([
    { line: 2, field: 'amount' },
    { line: 3, field: 'amount' },
  ]);
}, TIMEOUT);

test('对账：第 2 行金额小数位不合法指到第 2 行 amount；多行给出全部位置', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const posted = async (): Promise<string> => {
    const order = await createOrder(admin, 'sales', {
      customerId: customer.id,
      lines: [{ itemId: await createItem(connection), qty: 10, price: 100 }],
    });
    expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);
    return String(order.id);
  };
  const [first, second, third] = [await posted(), await posted(), await posted()];
  const body = (rows: readonly [string, number][]) => ({
    incomeDate: '2026-11-28', bindMode: 'sales_order',
    lines: rows.map(([salesOrderId, amount]) => ({ salesOrderId, amount })),
  });
  const one = await rejected(
    await admin.fetch('/income-records', write(body([[first, 1], [second, 1.234]]))),
    'FINANCE_LINE_INVALID',
  );
  expect(positionsOf(one)).toEqual([{ line: 2, field: 'amount' }]);

  const many = await rejected(
    await admin.fetch('/income-records', write(body([[first, 1], [second, 1.234], [third, 2.567]]))),
    'FINANCE_LINE_INVALID',
  );
  expect(positionsOf(many)).toEqual([
    { line: 2, field: 'amount' },
    { line: 3, field: 'amount' },
  ]);
}, TIMEOUT);
