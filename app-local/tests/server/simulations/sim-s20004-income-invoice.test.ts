// @vitest-environment node
/**
 * S-20-004（财务）：作为财务，我要按销售订单逐单登记开票与收款并支持部分收款、跨月补收，以便应收账款余额准确。
 * 按岗位走：销售员建单提交；财务登记收入、开票、跨月补收；回查订单已收 / 已开票金额与记录明细交叉核对。
 * 发现见合并请求正文『模拟发现』。
 */
import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import {
  userManagementServiceToken,
  type UserManagementService,
} from '@nocobase/app-plugin-users/server/tokens';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createStandaloneServer } from '../../../server/standalone.js';
import { createItem } from '../../helpers/inventory.js';
import { createOrder, get, jsonOf, write, type Row } from '../../helpers/orders.js';
import { createAppTest } from '../../helpers/test-app.js';

vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R097-SIM-A-123!';
type TestApp = Parameters<typeof signIn>[0];

const createPerson = async (
  users: UserManagementService,
  name: string,
  roles?: readonly string[],
): Promise<{ id: string; username: string }> => {
  const username = `${name}${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  const created = await users.create({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    ...(roles === undefined ? {} : { roleScopes: { app: [...roles] } }),
  });
  return { id: String(created.id), username };
};

const personSession = async (
  testApp: TestApp,
  users: UserManagementService,
  name: string,
  roles?: readonly string[],
): Promise<{ id: string; session: TestSession }> => {
  const person = await createPerson(users, name, roles);
  return { id: person.id, session: await signIn(testApp, { username: person.username, password: PASSWORD }) };
};

async function expectStatus(response: Response, status: number, label: string): Promise<Row> {
  expect(response.status, `${label}：期望 ${status}，实际 ${response.status}：${await response.clone().text()}`).toBe(status);
  return await jsonOf(response);
}

interface Ctx {
  readonly root: TestSession;
  readonly sales: TestSession;
  readonly finance: TestSession;
  readonly financeId: string;
  readonly order: Row;
  readonly orderAmount: number;
}

async function setup(
  testApp: TestApp,
  application: Application,
  connection: DatabaseConnection,
): Promise<Ctx> {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const users = application.container.resolve(userManagementServiceToken);
  const seller = await personSession(testApp, users, 'simseller', ['sales']);
  const fin = await personSession(testApp, users, 'simfinance', ['finance']);
  const itemId = await createItem(connection);
  const order = await createOrder(seller.session, 'sales', {
    orderDate: '2026-11-01',
    lines: [{ itemId, qty: 10, price: 100, taxRate: 0 }],
  });
  expect((await seller.session.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  const detail = await expectStatus(
    await seller.session.fetch(`/sales-orders/${String(order.id)}`, get()), 200, '读订单金额',
  );
  const orderAmount = Number(detail.taxIncludedTotal);
  expect(Number.isFinite(orderAmount) && orderAmount > 0, '订单金额可读').toBe(true);
  return { root, sales: seller.session, finance: fin.session, financeId: fin.id, order, orderAmount };
}

async function addIncome(ctx: Ctx, amount: number, date: string, confirm: boolean): Promise<Row> {
  const created = await expectStatus(
    await ctx.finance.fetch('/income-records', write({
      incomeDate: date,
      bindMode: 'sales_order',
      lines: [{ salesOrderId: String(ctx.order.id), amount }],
    })),
    201, '登记收入',
  );
  if (confirm) {
    await expectStatus(
      await ctx.finance.fetch(`/income-records/${String(created.id)}/confirm`, write()), 200, '确认收入',
    );
  }
  return created;
}

async function addInvoice(ctx: Ctx, amount: number, date: string, invoiceNo: string): Promise<Row> {
  const created = await expectStatus(
    await ctx.finance.fetch('/sale-invoice-records', write({
      invoiceDate: date,
      bindMode: 'sales_order',
      invoiceNo,
      lines: [{ salesOrderId: String(ctx.order.id), amount }],
    })),
    201, '登记开票',
  );
  await expectStatus(
    await ctx.finance.fetch(`/sale-invoice-records/${String(created.id)}/confirm`, write()), 200, '确认开票',
  );
  return created;
}

async function orderDetail(ctx: Ctx): Promise<Row> {
  return await expectStatus(
    await ctx.sales.fetch(`/sales-orders/${String(ctx.order.id)}`, get()), 200, '回查订单',
  );
}

async function logsOf(session: TestSession, docType: string, docId: string): Promise<Row[]> {
  const body = await expectStatus(
    await session.fetch(`/operation-logs/doc/${docType}/${encodeURIComponent(docId)}`, get()), 200, '读操作记录',
  );
  return (body.items ?? []) as Row[];
}

test('第1步：财务按订单登记部分收入（含草稿不计），已收金额只回写确认部分', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const draft = await addIncome(ctx, 999, '2026-11-28', false);
  const confirmed = await addIncome(ctx, 60, '2026-11-28', true);
  expect(detailReceived(await orderDetail(ctx))).toBe(60);

  const logs = await logsOf(ctx.root, 'incomeRecords', String(confirmed.id));
  expect(logs.map((row) => row.action).sort(), '确认过的收入有创建与确认两条留痕').toEqual(['confirm', 'create']);
  expect(logs.every((row) => (row.actor as Row).actorId === ctx.financeId), '经办人是财务').toBe(true);
  expect(detailReceived(await orderDetail(ctx))).not.toBe(1059);
  expect(String(draft.id)).not.toBe(String(confirmed.id));
});

function detailReceived(detail: Row): number {
  return Number(detail.receivedAmount);
}

test('第1步边界：销售员没有收入资源动作，登记收入被拒', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const response = await ctx.sales.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'sales_order',
    lines: [{ salesOrderId: String(ctx.order.id), amount: 1 }],
  }));
  expect(response.status, `销售员登记收入应 403：${await response.clone().text()}`).toBe(403);
});

test('第2步：对同一订单登记开票，已开票金额回写且开票有留痕', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const invoice = await addInvoice(ctx, 400, '2026-11-29', `FP-${randomUUID().replaceAll('-', '').slice(0, 10)}`);
  const detail = await orderDetail(ctx);
  expect(Number(detail.invoicedAmount), '已开票金额回写').toBe(400);

  const logs = await logsOf(ctx.root, 'saleInvoiceRecords', String(invoice.id));
  expect(logs.map((row) => row.action).sort(), '开票有创建与确认留痕').toEqual(['confirm', 'create']);
  expect(logs.every((row) => (row.actor as Row).actorId === ctx.financeId), '经办人是财务').toBe(true);
});

test('第3步：跨月补收余款，已收金额逐笔累计，未收余额等于订单金额减累计已收', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  await addIncome(ctx, 60, '2026-11-28', true);
  await addIncome(ctx, 40, '2026-12-05', true);
  const detail = await orderDetail(ctx);
  expect(detailReceived(detail), '两笔收入累计').toBe(100);
  expect(ctx.orderAmount - detailReceived(detail), '未收余额按订单金额减累计').toBe(ctx.orderAmount - 100);

  const receivable = await expectStatus(
    await ctx.finance.fetch('/sales-orders/receivable', get()), 200, '财务应收窄读',
  );
  const row = ((receivable.items ?? []) as Row[]).find((item) => String(item.id) === String(ctx.order.id));
  expect(row, '应收窄读里能定位该订单').toBeDefined();
  expect(Number(row!.receivedAmount), '窄读已收金额一致').toBe(100);
});

test('第4步：订单页签与收入 / 开票记录明细交叉核对金额', async ({ testApp, app, connection }) => {
  const ctx = await setup(testApp, app as Application, connection);
  const first = await addIncome(ctx, 60, '2026-11-28', true);
  const second = await addIncome(ctx, 40, '2026-12-05', true);
  const invoice = await addInvoice(ctx, 300, '2026-11-29', `FP-${randomUUID().replaceAll('-', '').slice(0, 10)}`);

  const amounts: number[] = [];
  for (const record of [first, second, invoice]) {
    const path = record === invoice ? 'sale-invoice-records' : 'income-records';
    const detail = await expectStatus(
      await ctx.finance.fetch(`/${path}/${String(record.id)}`, get()), 200, '读记录明细',
    );
    const line = ((detail.lines ?? []) as Row[]).find(
      (row) => String(row.salesOrderId) === String(ctx.order.id),
    );
    expect(line, '记录明细绑定了该订单').toBeDefined();
    amounts.push(Number(line!.amount));
  }
  expect(amounts).toEqual([60, 40, 300]);

  const detail = await orderDetail(ctx);
  expect(detailReceived(detail)).toBe(amounts[0]! + amounts[1]!);
  expect(Number(detail.invoicedAmount)).toBe(amounts[2]!);
});
