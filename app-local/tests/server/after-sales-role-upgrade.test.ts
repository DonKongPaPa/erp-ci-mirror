// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { jsonOf, write, type Row } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  AFTER_SALES_PERMISSION_SET,
  AFTER_SALES_TITLE,
  AFTER_SALES_GRANTS,
  ensureAfterSalesPermissionSet,
} from '../../database/main/seeds/202612200001_seed_after_sales_role.js';
import { upgradeR028AfterSales } from '../../cli/authz/upgrade-r028-after-sales.js';

// 升级命令类测试按既有惯例放宽到 120 秒（负载高时 30 秒不够）。
vi.setConfig({ testTimeout: 120_000 });

/**
 * R-028 售后加片：after_sales 角色的种子与升级命令。
 *
 * 真 Postgres。种子与升级命令都只建 after_sales，只授 customers 页面与
 * customers.viewContacts；重跑不写、revision 不变、销售与采购逐项不变。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R028-upgrade-123!';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10)}`;

interface StoredGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}

const grantsOf = (value: unknown): StoredGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as StoredGrant[];

function resolveAuthz(app: {
  container: { resolve(token: typeof authorizationToken): unknown };
}) {
  return app.container.resolve(authorizationToken) as {
    permissionSets: {
      get(key: string): Promise<{
        key: string; title?: unknown; grants: unknown; revision?: string;
      } | undefined>;
      list(): Promise<readonly { key: string; grants: unknown; revision?: string }[]>;
      create(input: { key: string; title?: unknown; grants: unknown }): Promise<unknown>;
      update(
        key: string,
        input: { key: string; title?: unknown; grants: unknown },
        revision: string,
      ): Promise<unknown>;
    };
    pages: { grant(id: string): unknown };
    compositeResources: {
      getAction(resource: string, action: string): unknown;
      validateGrant(input: unknown): string | undefined;
    };
    for(input: { principal: { type: string; id: string } }): {
      can(request: { resource: { type: string; id: string }; action: string }): Promise<boolean>;
    };
  };
}

const makeUser = async (
  admin: TestSession,
  prefix: string,
  roles: readonly string[],
): Promise<string> => {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  return String((body.data as Row | undefined)?.id ?? '');
};

test('R-028 售后种子：只建 after_sales 这一份，二次执行不写', async ({
  connection,
}) => {
  const before = await connection.query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'updatedAt'])
    .where('key', '=', AFTER_SALES_PERMISSION_SET)
    .executeTakeFirst();
  expect(before, '应用启动的种子应建 after_sales').toBeDefined();

  // 删掉已建的行，模拟未升级环境，再让种子函数补回来。
  await connection.query
    .deleteFrom('authorizationPermissionSets')
    .where('key', '=', AFTER_SALES_PERMISSION_SET)
    .execute();
  expect(await ensureAfterSalesPermissionSet(connection.query)).toEqual({
    created: [AFTER_SALES_PERMISSION_SET],
    skipped: [],
  });
  const row = await connection.query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'title', 'grants'])
    .where('key', '=', AFTER_SALES_PERMISSION_SET)
    .executeTakeFirstOrThrow();
  expect(JSON.parse(String(row.title))).toEqual(AFTER_SALES_TITLE);
  expect(grantsOf(row.grants)).toEqual(AFTER_SALES_GRANTS);
  expect(grantsOf(row.grants)).toEqual([
    {
      resource: { type: 'page', id: 'customers' },
      actions: [{ action: 'access' }],
    },
    {
      resource: { type: 'composite', id: 'customers' },
      actions: [{ action: 'viewContacts' }],
    },
  ]);

  expect(await ensureAfterSalesPermissionSet(connection.query)).toEqual({
    created: [],
    skipped: [AFTER_SALES_PERMISSION_SET],
  });
}, 60_000);

test('R-028 售后升级：已有环境建 after_sales 并只补窄动作与客户页；重跑不写，销售/采购不变', async ({
  app,
  testApp,
  connection,
}) => {
  const authz = resolveAuthz(app);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const salesBefore = grantsOf((await authz.permissionSets.get('sales'))?.grants);
  const purchaseBefore = grantsOf((await authz.permissionSets.get('purchase'))?.grants);
  const salesRevision = (await authz.permissionSets.get('sales'))?.revision;
  const purchaseRevision = (await authz.permissionSets.get('purchase'))?.revision;

  await connection.query
    .deleteFrom('authorizationPermissionSets')
    .where('key', '=', AFTER_SALES_PERMISSION_SET)
    .execute();

  const report = await upgradeR028AfterSales(
    { authorization: authz },
    { info: () => undefined },
  );
  expect(report.created).toEqual([AFTER_SALES_PERMISSION_SET]);
  expect(report.changed).toEqual([]);
  expect(report.unchanged).toEqual([]);
  expect(report.invalid).toEqual([]);

  const created = await authz.permissionSets.get(AFTER_SALES_PERMISSION_SET);
  expect(created?.title).toEqual(AFTER_SALES_TITLE);
  expect(grantsOf(created?.grants)).toEqual(AFTER_SALES_GRANTS);
  expect(grantsOf((await authz.permissionSets.get('sales'))?.grants)).toEqual(salesBefore);
  expect(grantsOf((await authz.permissionSets.get('purchase'))?.grants)).toEqual(purchaseBefore);
  expect((await authz.permissionSets.get('sales'))?.revision).toBe(salesRevision);
  expect((await authz.permissionSets.get('purchase'))?.revision).toBe(purchaseRevision);

  const userId = await makeUser(admin, 'r028up', [AFTER_SALES_PERMISSION_SET]);
  const can = (resource: string, action: string) =>
    authz.for({ principal: { type: 'user', id: userId } })
      .can({ resource: { type: 'composite', id: resource }, action });
  expect(await can('customers', 'viewContacts')).toBe(true);
  expect(await can('customers', 'view')).toBe(false);
  expect(await can('customers', 'create')).toBe(false);
  expect(await can('customers', 'update')).toBe(false);
  expect(await can('suppliers', 'view')).toBe(false);
  expect(
    await authz.for({ principal: { type: 'user', id: userId } })
      .can({ resource: { type: 'page', id: 'customers' }, action: 'access' }),
  ).toBe(true);

  const revision = created?.revision;
  const again = await upgradeR028AfterSales(
    { authorization: authz },
    { info: () => undefined },
  );
  expect(again.unchanged).toEqual([AFTER_SALES_PERMISSION_SET]);
  expect(again.changed).toEqual([]);
  expect(again.created).toEqual([]);
  expect((await authz.permissionSets.get(AFTER_SALES_PERMISSION_SET))?.revision).toBe(revision);
}, 60_000);

test('R-028 售后升级：已有角色只补缺的授权、不重写管理员加的授权；声明对不上不写', async ({
  app,
  connection,
}) => {
  const authz = resolveAuthz(app);
  // 给 after_sales 删掉窄动作、留一条管理员自己加的无关授权；升级只补缺的那一条。
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({
      grants: JSON.stringify([
        ...AFTER_SALES_GRANTS.filter((grant) => grant.resource.type === 'page'),
        {
          resource: { type: 'composite', id: 'items' },
          actions: [{ action: 'view' }],
        },
      ]),
    })
    .where('key', '=', AFTER_SALES_PERMISSION_SET)
    .execute();

  const report = await upgradeR028AfterSales(
    { authorization: authz },
    { info: () => undefined },
  );
  expect(report.changed).toEqual([AFTER_SALES_PERMISSION_SET]);
  expect(report.created).toEqual([]);
  const after = grantsOf((await authz.permissionSets.get(AFTER_SALES_PERMISSION_SET))?.grants);
  expect(after).toContainEqual({
    resource: { type: 'composite', id: 'customers' },
    actions: [{ action: 'viewContacts' }],
  });
  expect(after).toContainEqual({
    resource: { type: 'composite', id: 'items' },
    actions: [{ action: 'view' }],
  });

  // 声明对不上：整条不写。
  const before = grantsOf((await authz.permissionSets.get(AFTER_SALES_PERMISSION_SET))?.grants);
  const revision = (await authz.permissionSets.get(AFTER_SALES_PERMISSION_SET))?.revision;
  const getAction = vi.spyOn(authz.compositeResources, 'getAction').mockReturnValue(undefined);
  try {
    const bad = await upgradeR028AfterSales(
      { authorization: authz },
      { info: () => undefined },
    );
    expect(bad.invalid).toEqual([AFTER_SALES_PERMISSION_SET]);
    expect(bad.changed).toEqual([]);
    expect(bad.created).toEqual([]);
  } finally {
    getAction.mockRestore();
  }
  expect(grantsOf((await authz.permissionSets.get(AFTER_SALES_PERMISSION_SET))?.grants)).toEqual(before);
  expect((await authz.permissionSets.get(AFTER_SALES_PERMISSION_SET))?.revision).toBe(revision);
}, 60_000);
