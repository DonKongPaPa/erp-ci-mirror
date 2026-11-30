// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { DEFAULT_ADMIN_CREDENTIALS, signIn } from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, makeRoleUser, write, type Row } from '../helpers/orders.js';

/**
 * RS-FIN-002 剩余项：财务列表按「发起人」（建单人）筛选。
 * 只筛 createdById，不新增人员摘要；数据一律编造。真 Postgres。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const unique = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8)}`;

const grants = [
  { resource: { type: 'composite', id: 'expenses' }, actions: [{ action: 'view' }, { action: 'create' }] },
  { resource: { type: 'composite', id: 'invoiceReceipts' }, actions: [{ action: 'view' }, { action: 'create' }] },
] as const;

test('发起人筛选：支出与到票列表按建单人收窄，不存在的发起人回 0', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const first = await makeRoleUser(admin, testApp, unique('rfinI1'), [...grants]);
  const second = await makeRoleUser(admin, testApp, unique('rfinI2'), [...grants]);

  const firstExpense = await jsonOf(await first.session.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'none', amount: 10,
  })));
  const secondExpense = await jsonOf(await second.session.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'none', amount: 30,
  })));
  const firstInvoice = await jsonOf(await first.session.fetch('/invoice-receipts', write({
    invoiceDate: '2026-11-28', bindMode: 'none', amount: 20,
  })));
  await second.session.fetch('/invoice-receipts', write({
    invoiceDate: '2026-11-28', bindMode: 'none', amount: 40,
  }));

  const firstList = await jsonOf(await admin.fetch(
    `/expenses?initiatorUserId=${first.id}&pageSize=100`, get(),
  ));
  expect(firstList.total).toBe(1);
  expect((firstList.items as Row[]).map((row) => row.docNo)).toEqual([firstExpense.docNo]);

  const secondList = await jsonOf(await admin.fetch(
    `/expenses?initiatorUserId=${second.id}&pageSize=100`, get(),
  ));
  expect(secondList.total).toBe(1);
  expect((secondList.items as Row[]).map((row) => row.docNo)).toEqual([secondExpense.docNo]);

  const invoiceList = await jsonOf(await admin.fetch(
    `/invoice-receipts?initiatorUserId=${first.id}&pageSize=100`, get(),
  ));
  expect(invoiceList.total).toBe(1);
  expect((invoiceList.items as Row[]).map((row) => row.docNo)).toEqual([firstInvoice.docNo]);

  const empty = await jsonOf(await admin.fetch(
    '/expenses?initiatorUserId=no-such-user&pageSize=100', get(),
  ));
  expect(empty.total).toBe(0);
  expect(empty.items).toEqual([]);
}, TIMEOUT);
