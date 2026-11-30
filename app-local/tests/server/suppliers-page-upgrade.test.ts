// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { upgradeR096SupplierPage } from '../../cli/authz/upgrade-r096-supplier-page.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

// 升级命令类测试在负载高时 30 秒不够，照 customers-page-upgrade 放宽。
vi.setConfig({ testTimeout: 120_000 });

/**
 * R-096 第四片：供应商页的页面授权只给采购；已有环境跑升级命令补授权，重跑不写。
 * 真 Postgres 上验证角色能不能打开页面，而不是只看权限集里有没有那一行。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R096-page-123!';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10)}`;

interface StoredGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}
const isSuppliersPage = (grant: StoredGrant): boolean =>
  grant.resource.type === 'page' && grant.resource.id === 'suppliers';

async function stripSuppliersPage(connection: DatabaseConnection): Promise<void> {
  for (const key of ['sales', 'purchase', 'staff']) {
    await connection.query
      .updateTable('authorizationPermissionSets')
      .set({ grants: '[]' })
      .where('key', '=', key)
      .execute();
  }
}

function resolveAuthz(app: {
  container: { resolve(token: typeof authorizationToken): unknown };
}) {
  return app.container.resolve(authorizationToken) as {
    permissionSets: {
      get(key: string): Promise<{ grants: unknown; revision?: string } | undefined>;
      list(): Promise<readonly { key: string; grants: unknown; revision?: string }[]>;
    };
    pages: { grant(id: string): unknown };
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
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost',
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    }),
  });
  expect(created.status).toBe(201);
  return String((await created.json()).data.id);
};

test('R-096 供应商页升级：只给采购补授权，重跑不写，其它角色看不到', async ({
  app,
  testApp,
  connection,
}) => {
  await stripSuppliersPage(connection);
  const authz = resolveAuthz(app);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const purchaseId = await makeUser(admin, 'r096sbuy', ['purchase']);
  const salesId = await makeUser(admin, 'r096ssales', ['sales']);
  const staffId = await makeUser(admin, 'r096sstaff', ['staff']);
  const canOpen = (userId: string) =>
    authz
      .for({ principal: { type: 'user', id: userId } })
      .can({ resource: { type: 'page', id: 'suppliers' }, action: 'access' });

  // 前置条件：升级前三个角色都打不开供应商页。
  expect(await canOpen(purchaseId)).toBe(false);
  expect(await canOpen(salesId)).toBe(false);
  expect(await canOpen(staffId)).toBe(false);

  const report = await upgradeR096SupplierPage(
    { authorization: authz },
    { info: () => undefined },
  );
  expect(report.changed).toEqual(['purchase']);
  expect(report.missing).toEqual([]);
  expect(await canOpen(purchaseId)).toBe(true);
  expect(await canOpen(salesId)).toBe(false);
  expect(await canOpen(staffId)).toBe(false);

  const stored = await authz.permissionSets.get('purchase');
  const grants = JSON.parse(JSON.stringify(stored?.grants ?? [])) as StoredGrant[];
  expect(grants.filter(isSuppliersPage)).toHaveLength(1);

  const before = stored?.revision;
  const again = await upgradeR096SupplierPage(
    { authorization: authz },
    { info: () => undefined },
  );
  expect(again.unchanged).toEqual(['purchase']);
  expect(again.changed).toEqual([]);
  expect((await authz.permissionSets.get('purchase'))?.revision).toBe(before);
});

test('R-096 供应商页升级：角色不存在时跳过，不建角色不写', async () => {
  const stored = new Map<string, { grants: unknown; revision: string }>();
  const writes: string[] = [];
  const authz = {
    permissionSets: {
      list: async () => [...stored].map(([key, value]) => ({ key, ...value })),
      get: async (key: string) => stored.get(key),
      update: async (key: string) => {
        writes.push(key);
      },
    },
    pages: { grant: (id: string) => ({ resource: { type: 'page', id }, actions: [{ action: 'access' }] }) },
  };
  const report = await upgradeR096SupplierPage(
    { authorization: authz as never },
    { info: () => undefined },
  );
  expect(report.missing).toEqual(['purchase']);
  expect(report.changed).toEqual([]);
  expect(writes).toEqual([]);
});
