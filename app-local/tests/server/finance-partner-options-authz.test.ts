// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { get, jsonOf, makeRoleUser, unique, write } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-096 第五片复核修复：财务单据的往来单位下拉继续走对账端点。
 * 真 Postgres + 真授权：财务拿得到对账侧的窄选项，但拿不到两组档案选项端点。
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
  ...['receivableRecons', 'payableRecons', 'incomeRecords', 'saleInvoiceRecords']
    .map((id) => ({
      resource: { type: 'composite', id },
      actions: [{ action: 'view' }],
    })),
];

test('财务客户/供应商下拉：reconciliation/partners 200，customers/suppliers options 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: finance } = await makeRoleUser(
    admin, testApp, 'r096s5finance', FINANCE_GRANTS,
  );
  const customer = await jsonOf(await admin.fetch('/customers', write({
    name: unique('财务客户'),
  })));
  const supplier = await jsonOf(await admin.fetch('/suppliers', write({
    name: unique('财务供应商'),
  })));

  for (const [kind, expected] of [['customer', customer], ['supplier', supplier]] as const) {
    const response = await finance.fetch(
      `/reconciliation/partners?kind=${kind}&page=1&pageSize=20`, get(),
    );
    expect(response.status, `${kind} 对账窄端点应当对财务开放`).toBe(200);
    const body = await jsonOf(response);
    expect(body.items?.some((row) => String(row.id) === String(expected.id))).toBe(true);
    for (const row of body.items ?? []) {
      expect(Object.keys(row).sort(), '回包只回 id/code/name').toEqual(['code', 'id', 'name']);
    }
  }

  // 没有给财务补两侧的档案读权限：这两个端点仍须拒绝，且响应不带内容。
  expect((await finance.fetch('/customers/options', get())).status).toBe(403);
  expect((await finance.fetch('/suppliers/options', get())).status).toBe(403);
  // 对照：端点本身是通的，403 来自授权而不是服务不可用。
  expect((await admin.fetch('/customers/options', get())).status).toBe(200);
  expect((await admin.fetch('/suppliers/options', get())).status).toBe(200);
}, TIMEOUT);
