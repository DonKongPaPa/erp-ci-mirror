// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-086 复刻补齐（RS-HOM-001）：`GET /home/finance-stats` 回销售收入与采购支出。
 * 金额只统计状态 confirmed 的收入/支出记录、按日期区间过滤（草稿与作废不进）；
 * 授权只看财务单据的读动作（incomeRecords.view / expenses.view，2026-12-02 裁决①）：
 * 持财务读就能看到非零合计，不叠订单价格动作；两份读都没有的会话 403；
 * 响应里只有合计与币种，没有明细。真 Postgres。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R086-stats-test-123!';

type Row = Record<string, unknown>;

const write = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});

const get = (): RequestInit => ({ method: 'GET' });

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<{ session: TestSession; id: string }> {
  const username = `${prefix}${Math.random().toString(36).slice(2, 10)}`;
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const id = String((((await created.json()) as Row).data as Row | undefined)?.id ?? '');
  expect(id, '建用户响应应当带 id').not.toBe('');
  return { session: await signIn(testApp, { username, password: PASSWORD }), id };
}

test('统计端点：只合计 confirmed 的收入与支出，按区间过滤并按价格动作裁剪', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await makeRoleUser(admin, testApp, 'r086fin', 'finance');
  const keeper = await makeRoleUser(admin, testApp, 'r086keep', 'warehouse');

  // 收入：区间内 confirmed 100、区间外 confirmed 50、区间内草稿 999。
  const incomeIn = await admin.fetch('/income-records', write({
    incomeDate: '2026-01-10', bindMode: 'none', confirm: true,
    amount: 100,
  }));
  expect(incomeIn.status, `建收入失败：${await incomeIn.clone().text()}`).toBe(201);
  const incomeOut = await admin.fetch('/income-records', write({
    incomeDate: '2027-01-10', bindMode: 'none', confirm: true,
    amount: 50,
  }));
  expect(incomeOut.status).toBe(201);
  const incomeDraft = await admin.fetch('/income-records', write({
    incomeDate: '2026-01-11', bindMode: 'none',
    amount: 999,
  }));
  expect(incomeDraft.status).toBe(201);

  // 支出：区间内 confirmed 40、区间外 confirmed 10、区间内建一张再作废 77。
  const expenseIn = await admin.fetch('/expenses', write({
    expenseDate: '2026-01-15', bindMode: 'none', confirm: true,
    amount: 40,
  }));
  expect(expenseIn.status, `建支出失败：${await expenseIn.clone().text()}`).toBe(201);
  const expenseOut = await admin.fetch('/expenses', write({
    expenseDate: '2027-01-20', bindMode: 'none', confirm: true,
    amount: 10,
  }));
  expect(expenseOut.status).toBe(201);
  const expenseVoided = await admin.fetch('/expenses', write({
    expenseDate: '2026-01-16', bindMode: 'none', confirm: true,
    amount: 77,
  }));
  expect(expenseVoided.status).toBe(201);
  const voidedId = String(((await expenseVoided.json()) as Row).id);
  const voided = await admin.fetch(`/expenses/${voidedId}/void`, write({
    reason: '统计口径测试作废',
  }));
  expect(voided.status, `作废支出失败：${await voided.clone().text()}`).toBe(200);

  // root：区间内只合计 confirmed 的两张 —— 收入 100、支出 40。
  const rootStats = await admin.fetch(
    '/home/finance-stats?from=2026-01-01&to=2026-12-31',
    get(),
  );
  expect(rootStats.status, `统计端点失败：${await rootStats.clone().text()}`).toBe(200);
  const rootBody = (await rootStats.json()) as Row;
  expect(Number(rootBody.salesRevenue)).toBe(100);
  expect(Number(rootBody.purchaseExpense)).toBe(40);
  expect(rootBody.currency).toBe('CNY');
  expect(Object.keys(rootBody).sort()).toEqual(['currency', 'purchaseExpense', 'salesRevenue']);

  // 不带区间：全部 confirmed 都进合计（收入 150、支出 50）。
  const allStats = await admin.fetch('/home/finance-stats', get());
  expect(allStats.status).toBe(200);
  const allBody = (await allStats.json()) as Row;
  expect(Number(allBody.salesRevenue)).toBe(150);
  expect(Number(allBody.purchaseExpense)).toBe(50);

  // 裁决①：统计只看财务单据的读动作。finance 持 incomeRecords.view 与 expenses.view、
  // 不持任何订单价格动作 —— 同一区间同样看到非零的 100 / 40。
  const financeStats = await finance.session.fetch(
    '/home/finance-stats?from=2026-01-01&to=2026-12-31',
    get(),
  );
  expect(
    financeStats.status,
    `finance 读统计失败：${await financeStats.clone().text()}`,
  ).toBe(200);
  const financeBody = (await financeStats.json()) as Row;
  expect(
    Number(financeBody.salesRevenue),
    '持财务读但不持 viewPrice 的会话应看到收入合计',
  ).toBe(100);
  expect(
    Number(financeBody.purchaseExpense),
    '持财务读但不持 viewPrice 的会话应看到支出合计',
  ).toBe(40);

  // warehouse：两份 finance 读都没有 —— 403，不泄露任何金额。
  const denied = await keeper.session.fetch('/home/finance-stats', get());
  expect(denied.status, '没有 finance 读的会话应当 403').toBe(403);

  // 未认证：401。
  const anonymous = await fetch(`${testApp.url}/api/home/finance-stats`, get()).catch(() => null);
  if (anonymous !== null) {
    expect([401, 403]).toContain(anonymous.status);
  }

  // 非法日期 400。
  const bad = await admin.fetch('/home/finance-stats?from=20260101', get());
  expect(bad.status).toBe(400);
}, 60_000);
