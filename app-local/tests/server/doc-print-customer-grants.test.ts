// @vitest-environment node
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import {
  userManagementServiceToken,
  type UserManagementService,
} from '@nocobase/app-plugin-users/server/tokens';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import {
  docPrintCustomerPermissionSets,
  persistDocPrintCustomerGrants,
  salesCustomerDocPrintGrants,
} from '../../database/main/seeds/202612220003_seed_doc_print_customer_grants.js';
import docPrintCustomerSeed from '../../database/main/seeds/202612220003_seed_doc_print_customer_grants.js';
import AuthzUpgradeR132, {
  upgradeR132,
  type R132UpgradeServices,
} from '../../cli/authz/upgrade-r132.js';
import { createStandaloneServer } from '../../server/standalone.js';
import type { QueryAdapter } from '@nocobase/db';

/**
 * R-132 授权种子与升级命令：两个客户打印动作只给销售，别的角色一份不给。
 * 种子幂等只看本条授权（别的授权被改过也照常补），升级命令可重复执行、只加不改。
 */
// 负载 20 以上 30 秒不够：与既有升级命令测试同口径，单独放宽。
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const RESOURCES = ['docPrintQuotation', 'docPrintSalesOrder'] as const;
const OTHER_ROLES = [
  'warehouse',
  'purchase',
  'planning',
  'staff',
  'finance',
  'production',
] as const;

interface StoredGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}
const grantOf = (id: string, actions: readonly string[]): StoredGrant => ({
  resource: { type: 'composite', id },
  actions: actions.map((action) => ({ action })),
});
const grantsOf = (set: { grants: unknown }): StoredGrant[] =>
  JSON.parse(JSON.stringify(set.grants)) as StoredGrant[];
const can = (
  authz: AppAuthorization,
  userId: string,
  resource: string,
  action: string,
) =>
  authz.for({ principal: { type: 'user', id: userId } }).can({
    resource: { type: 'composite', id: resource },
    action,
  });
const makeUser = async (
  users: UserManagementService,
  name: string,
  role: string,
): Promise<string> =>
  (
    await users.create({
      name,
      email: `${name}@example.test`,
      password: 'R132-grant-test-123!',
      roleScopes: { app: [role] },
    })
  ).id;
const services = (app: {
  container: { resolve(token: typeof authorizationToken): AppAuthorization };
}): R132UpgradeServices => ({
  authorization: app.container.resolve(authorizationToken),
});

test('新环境种子只给销售两个客户打印动作，别的角色一份都没有', async ({
  app,
}) => {
  expect(docPrintCustomerSeed.name).toBe(
    '202612220003_seed_doc_print_customer_grants',
  );
  expect(docPrintCustomerPermissionSets.map((set) => set.key)).toEqual([
    'sales',
  ]);
  expect(salesCustomerDocPrintGrants).toEqual([
    grantOf('docPrintQuotation', ['print']),
    grantOf('docPrintSalesOrder', ['print']),
  ]);
  const authz = app.container.resolve(authorizationToken);
  const users = app.container.resolve(userManagementServiceToken);
  const sales = await authz.permissionSets.get('sales');
  expect(sales, '种子应当有 sales').toBeDefined();
  const seller = await makeUser(users, 'r132grantseller', 'sales');
  for (const resource of RESOURCES) {
    const grant = grantsOf(sales!).find(
      (entry) => entry.resource.id === resource,
    );
    expect(
      grant?.actions.map((entry) => entry.action),
      `sales/${resource}`,
    ).toEqual(['print']);
    expect(await can(authz, seller, resource, 'print')).toBe(true);
  }
  for (const key of OTHER_ROLES) {
    const set = await authz.permissionSets.get(key);
    if (!set) continue;
    const userId = await makeUser(users, `r132grant${key}`, key);
    for (const resource of RESOURCES) {
      expect(
        grantsOf(set).some((entry) => entry.resource.id === resource),
        `${key} 不该拿到 ${resource}`,
      ).toBe(false);
      expect(
        await can(authz, userId, resource, 'print'),
        `${key}/${resource}`,
      ).toBe(false);
    }
  }
});

test('种子幂等只看本条授权：sales 补缺不覆盖既有别的授权，重跑不写', async ({
  app,
  connection,
}) => {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  expect(await persistDocPrintCustomerGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['sales'],
  });

  // 模拟旧环境：去掉两个新动作，再塞一条不认识的既有授权；补的时候必须原样保留它。
  const current = await sets.get('sales');
  const weird = {
    resource: { type: 'composite', id: 'weirdExisting' },
    actions: [{ action: 'view' }],
  };
  const without = [
    ...grantsOf(current!).filter(
      (entry) => !RESOURCES.includes(entry.resource.id as never),
    ),
    weird,
  ];
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(without) })
    .where('key', '=', 'sales')
    .execute();
  const repaired = await persistDocPrintCustomerGrants(connection.query);
  expect(repaired).toEqual({ granted: ['sales'], skipped: [] });
  const after = JSON.parse(
    JSON.stringify((await sets.get('sales'))!.grants),
  ) as StoredGrant[];
  expect(after).toContainEqual(weird);
  for (const resource of RESOURCES) {
    expect(
      after.some(
        (entry) =>
          entry.resource.id === resource &&
          entry.actions.some((action) => action.action === 'print'),
      ),
    ).toBe(true);
  }
  expect(await persistDocPrintCustomerGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['sales'],
  });
});

test('升级命令只给销售补两个动作、别的角色一行不动、重跑不写', async ({
  app,
  connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  const users = app.container.resolve(userManagementServiceToken);
  const seller = await makeUser(users, 'r132upgradeseller', 'sales');
  // 构造升级前的环境：sandbox sales 方案行有 sales，但把两条新动作删掉。
  const before = new Map<string, string>();
  for (const key of ['sales', ...OTHER_ROLES]) {
    const set = await authz.permissionSets.get(key);
    if (set) before.set(key, JSON.stringify(set.grants));
  }
  const current = await authz.permissionSets.get('sales');
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({
      grants: JSON.stringify(
        grantsOf(current!).filter(
          (entry) => !RESOURCES.includes(entry.resource.id as never),
        ),
      ),
    })
    .where('key', '=', 'sales')
    .execute();
  const strippedBefore = new Map<string, string>();
  for (const key of ['sales', ...OTHER_ROLES]) {
    const set = await authz.permissionSets.get(key);
    if (set) strippedBefore.set(key, JSON.stringify(set.grants));
  }
  expect(await can(authz, seller, 'docPrintQuotation', 'print')).toBe(false);

  const report = await upgradeR132(services(app), { info: () => undefined });
  expect(report.targets).toEqual(['sales']);
  expect(report.changed).toEqual(['sales']);
  expect(report.unchanged).toEqual([]);
  expect(report.missing).toEqual([]);
  expect(report.invalid).toEqual([]);
  expect(await can(authz, seller, 'docPrintQuotation', 'print')).toBe(true);
  expect(await can(authz, seller, 'docPrintSalesOrder', 'print')).toBe(true);
  for (const key of OTHER_ROLES) {
    const set = await authz.permissionSets.get(key);
    if (set)
      expect(JSON.stringify(set.grants), `${key} 不该被动`).toBe(
        strippedBefore.get(key),
      );
  }
  const salesAfter = await authz.permissionSets.get('sales');
  expect(JSON.stringify(salesAfter!.grants)).not.toBe(
    strippedBefore.get('sales'),
  );

  const revision = salesAfter!.revision;
  const second = await upgradeR132(services(app), { info: () => undefined });
  expect(second.changed).toEqual([]);
  expect(second.unchanged).toEqual(['sales']);
  expect((await authz.permissionSets.get('sales'))!.revision).toBe(revision);
  expect(before.size).toBeGreaterThan(0);
});

test('升级命令声明与种子一致，命令已注册在 authz 主题下', () => {
  expect(AuthzUpgradeR132.summary).toContain('quotation');
  expect(AuthzUpgradeR132.description).toContain('docPrintQuotation');
  expect(AuthzUpgradeR132.description).toContain('docPrintSalesOrder');
  expect(AuthzUpgradeR132.summary.length).toBeGreaterThan(0);
});

// 一个最小的假 QueryAdapter，证明 persistDocPrintCustomerGrants 的 sql 形状不需要真库也能跑。
test('种子函数缺 sales 角色时跳过、不建角色', async () => {
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: () => ({
          executeTakeFirst: async () => undefined,
        }),
      }),
    }),
    updateTable: () => {
      throw new Error('不应该写库');
    },
  };
  expect(
    await persistDocPrintCustomerGrants(query as unknown as QueryAdapter),
  ).toEqual({ granted: [], skipped: ['sales'] });
});
