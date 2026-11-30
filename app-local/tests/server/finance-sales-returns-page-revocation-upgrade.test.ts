// @vitest-environment node
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { expect } from 'vitest';

import {
  upgradeFinanceSalesReturnsPageRevocation,
  type FinanceSalesReturnsPageRevocationServices,
} from '../../cli/authz/upgrade-r020-finance-sales-returns-page-revocation.js';
import { salesReturnsPageGrant } from '../../database/main/seeds/202611300009_seed_finance_sales_returns_page_revocation.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 审计补片升级命令：新库已撤掉页面入口，重跑不写；把它加回去后命令只撤这一条，
 * R-020 给财务的 financeView 一行不动，重跑不写、revision 不动。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const KEY = 'finance';
const grantsOf = (set: { grants: unknown }): PermissionGrant[] =>
  JSON.parse(JSON.stringify(set.grants)) as PermissionGrant[];

test('新库已撤销，重跑不写不动 revision', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const before = (await authz.permissionSets.get(KEY))!;
  expect(grantsOf(before)).not.toContainEqual(salesReturnsPageGrant);
  const report = await upgradeFinanceSalesReturnsPageRevocation(
    { authorization: authz },
    { info: () => {} },
  );
  expect(report).toEqual({ changed: [], unchanged: [KEY], missing: [] });
  expect((await authz.permissionSets.get(KEY))?.revision).toBe(before.revision);
}, 30_000);

test('加回页面授权后命令只撤这一条，financeView 保留，重跑不写', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const set = (await authz.permissionSets.get(KEY))!;
  const withPage = [...grantsOf(set), salesReturnsPageGrant];
  const financeView = withPage.find((grant) =>
    grant.resource.type === 'composite' && grant.resource.id === 'salesReturns' &&
    grant.actions.some((entry) => entry.action === 'financeView'));
  expect(financeView).toBeDefined();
  await authz.permissionSets.update(
    KEY,
    { key: KEY, grants: withPage as never },
    set.revision!,
  );

  const report = await upgradeFinanceSalesReturnsPageRevocation(
    { authorization: authz },
    { info: () => {} },
  );
  expect(report).toEqual({ changed: [KEY], unchanged: [], missing: [] });
  const after = grantsOf((await authz.permissionSets.get(KEY))!);
  expect(after).not.toContainEqual(salesReturnsPageGrant);
  expect(after).toContainEqual(financeView!);
  const revision = (await authz.permissionSets.get(KEY))!.revision;
  const again = await upgradeFinanceSalesReturnsPageRevocation(
    { authorization: authz },
    { info: () => {} },
  );
  expect(again.changed).toEqual([]);
  expect((await authz.permissionSets.get(KEY))!.revision).toBe(revision);
}, 30_000);

test('角色不存在时不写', async () => {
  const calls: unknown[] = [];
  const fake = {
    permissionSets: {
      list: async () => [],
      update: async (...args: unknown[]) => { calls.push(args); },
    },
  } as never as FinanceSalesReturnsPageRevocationServices['authorization'];
  const report = await upgradeFinanceSalesReturnsPageRevocation(
    { authorization: fake },
    { info: () => {} },
  );
  expect(report).toEqual({ changed: [], unchanged: [], missing: [KEY] });
  expect(calls).toEqual([]);
});
