// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import {
  createDictEntry,
  get,
  jsonOf,
  makeRoleUser,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * 复刻补齐第 2 条：四类财务单据列表的「资金账户 / 经办人 / 项目 / 币种」列与筛选项。
 * 测试数据一律编造；币种与经办人由测试直接写进库，模拟 R-068 导入的历史单据。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

/** 暴露面断言：回包任何深度都不出现联系方式键；经办人摘要恰好两个键。 */
const assertNoContactKeys = (value: unknown, path = 'root'): void => {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoContactKeys(item, `${path}[${index}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      expect(['email', 'phone', 'mobile', 'tel'], `${path}.${key} 不应出现联系方式键`).not.toContain(key);
      assertNoContactKeys(child, `${path}.${key}`);
    }
  }
};
const assertNarrowHandler = (handler: unknown): void => {
  expect(handler, '回包必须带经办人摘要').toBeDefined();
  expect(Object.keys(handler as object).sort(), '经办人恰好 userId 与 name 两个键').toEqual([
    'name', 'userId',
  ]);
};

test('支出列表按资金账户、经办人、项目、币种筛选并回币种码', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071list', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [{ action: 'view' }, { action: 'create' }] },
  ]);
  await createDictEntry(connection, 'fund_account', 'BANK-A');
  await createDictEntry(connection, 'fund_account', 'BANK-B');
  await createDictEntry(connection, 'project', 'PRJ-1');

  const make = async (remark: string, fundAccountCode: string, projectCode?: string): Promise<string> => {
    const response = await finance.fetch('/expenses', write({
      expenseDate: '2026-11-28', bindMode: 'none', amount: 10, remark,
      fundAccountCode, ...(projectCode ? { projectCode } : {}),
    }));
    expect(response.status, `建单失败：${await response.clone().text()}`).toBe(201);
    const body = await jsonOf(response);
    return String(body.id);
  };
  const first = await make('alpha-record', 'BANK-A', 'PRJ-1');
  const second = await make('beta-record', 'BANK-B');

  const knex = await connection.client<Knex>();
  await knex('expense_records').where({ id: first }).update({
    currency_code: 'USD', handler_user_id: 'handler-alpha',
  });
  await knex('expense_records').where({ id: second }).update({
    currency_code: 'CNY', handler_user_id: 'handler-beta',
  });

  const filtered = await finance.fetch(
    '/expenses?fundAccountCode=BANK-A&handlerUserId=handler-alpha&projectCode=PRJ-1&currencyCode=USD',
    get(),
  );
  expect(filtered.status, `筛选失败：${await filtered.clone().text()}`).toBe(200);
  const body = await jsonOf(filtered);
  expect((body.items as Row[]).map((item) => item.id)).toEqual([first]);
  const row = (body.items as Row[])[0]!;
  expect(row.currencyCode).toBe('USD');
  expect(row.fundAccountCode).toBe('BANK-A');
  expect(row.projectCode).toBe('PRJ-1');
  assertNarrowHandler(row.handler);
  assertNoContactKeys(body);

  const mismatch = await finance.fetch('/expenses?currencyCode=EUR', get());
  expect(((await jsonOf(mismatch)).items as Row[])).toHaveLength(0);
}, TIMEOUT);

test('经办人与币种筛选是精确匹配，且响应始终带币种键', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071list2', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [{ action: 'view' }, { action: 'create' }] },
  ]);
  const created = await finance.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'none', amount: 10, remark: 'gamma-record',
  }));
  const id = String((await jsonOf(created)).id);
  const plain = await jsonOf(await finance.fetch('/expenses?q=gamma-record', get()));
  expect((plain.items as Row[])[0]).toHaveProperty('currencyCode');
  expect((plain.items as Row[])[0].currencyCode).toBeNull();

  const knex = await connection.client<Knex>();
  await knex('expense_records').where({ id }).update({ handler_user_id: 'only-handler' });
  const byHandler = await jsonOf(await finance.fetch('/expenses?handlerUserId=only-handler', get()));
  expect((byHandler.items as Row[]).map((item) => item.id)).toContain(id);
  const byWrongHandler = await jsonOf(await finance.fetch('/expenses?handlerUserId=nobody', get()));
  expect((byWrongHandler.items as Row[])).toHaveLength(0);
}, TIMEOUT);

/** 验证 fundAccountCode 单独生效：只删这一条筛选时，这个测试必须红。 */
test('只按资金账户筛选时只剩该账户的单据', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071fund', [
    { resource: { type: 'composite', id: 'expenses' }, actions: [{ action: 'view' }, { action: 'create' }] },
  ]);
  await createDictEntry(connection, 'fund_account', 'FUND-ONLY');
  await createDictEntry(connection, 'fund_account', 'FUND-OTHER');
  const make = async (fundAccountCode: string): Promise<string> => {
    const response = await finance.fetch('/expenses', write({
      expenseDate: '2026-11-28', bindMode: 'none', amount: 10, fundAccountCode,
    }));
    expect(response.status).toBe(201);
    return String((await jsonOf(response)).id);
  };
  const wanted = await make('FUND-ONLY');
  await make('FUND-OTHER');

  const body = await jsonOf(await finance.fetch('/expenses?fundAccountCode=FUND-ONLY', get()));
  expect((body.items as Row[]).map((item) => item.id)).toEqual([wanted]);
}, TIMEOUT);

/** 对账列表同样守经办人两键与联系方式不外泄（验收员变异 personOf 加 email 时必红）。 */
test('收入记录列表的经办人恰好两键，且回包任何地方没有联系方式', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(admin, testApp, 'r071recon', [
    { resource: { type: 'composite', id: 'incomeRecords' }, actions: [{ action: 'view' }, { action: 'create' }] },
  ]);
  const created = await finance.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'none', amount: 10, remark: 'delta-income',
  }));
  expect(created.status, `建收入记录失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);
  const knex = await connection.client<Knex>();
  await knex('income_records').where({ id }).update({ handler_user_id: 'income-handler' });

  const body = await jsonOf(await finance.fetch('/income-records?q=delta-income', get()));
  const rows = body.items as Row[];
  expect(rows).toHaveLength(1);
  assertNarrowHandler(rows[0]!.handler);
  assertNoContactKeys(body);
}, TIMEOUT);
