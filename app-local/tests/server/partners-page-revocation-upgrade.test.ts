// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { expect, vi } from 'vitest';

import {
  PARTNERS_PAGE_ID,
  PARTNERS_PAGE_TARGETS,
  partnersPageGrant,
  revokePartnersPageGrant,
} from '../../database/main/seeds/202611300004_seed_partners_page_revocation.js';
import {
  upgradeR096PartnersPageRevocation,
} from '../../cli/authz/upgrade-r096-partners-page-revocation.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

vi.setConfig({ testTimeout: 120_000 });
const TIMEOUT = 30_000;

/**
 * R-096 第五片之二：旧页面路由已删，旧种子写进销售 / 采购的页面授权还在。
 * 新种子与升级命令只撤这一条；重跑不写，管理员改过的形状不碰。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R096-page-revoke-123!';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10)}`;

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonical(nested)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};
const has = (grants: readonly PermissionGrant[], grant: PermissionGrant): boolean =>
  grants.some((entry) => canonical(entry) === canonical(grant));

function resolveAuthz(app: {
  container: { resolve(token: typeof authorizationToken): unknown };
}) {
  return app.container.resolve(authorizationToken) as {
    permissionSets: {
      get(key: string): Promise<{ grants: unknown; revision?: string } | undefined>;
      list(): Promise<readonly { key: string; grants: unknown; revision?: string }[]>;
      update(key: string, input: { key: string; grants: never }, revision: string): Promise<unknown>;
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
      email: `${username.toLowerCase()}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    }),
  });
  expect(created.status).toBe(201);
  return String((await created.json()).data.id);
};

test('纯函数：只撤完全匹配的页面授权，带条件或被管理员改过的形状原样保留', () => {
  expect(PARTNERS_PAGE_ID).toBe('partners');
  expect([...PARTNERS_PAGE_TARGETS]).toEqual(['sales', 'purchase']);
  const other: PermissionGrant = {
    resource: { type: 'composite', id: 'customers' },
    actions: [{ action: 'view' }],
  };
  const conditional: PermissionGrant = {
    resource: { type: 'page', id: 'partners' },
    actions: [{ action: 'access', policy: { type: 'own' } }],
  };
  const revoke = revokePartnersPageGrant([other, partnersPageGrant, conditional]);
  expect(revoke.changed).toBe(true);
  expect(has(revoke.grants, partnersPageGrant)).toBe(false);
  expect(has(revoke.grants, other)).toBe(true);
  expect(has(revoke.grants, conditional)).toBe(true);
  const again = revokePartnersPageGrant(revoke.grants);
  expect(again.changed).toBe(false);
  expect(again.grants).toEqual(revoke.grants);
});

test('真库：旧环境销售/采购拿得到旧页面，升级后拿不到，重跑不写，其它角色不动', async ({
  app,
  testApp,
}) => {
  const authz = resolveAuthz(app);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const salesId = await makeUser(admin, 'r096revsales', ['sales']);
  const purchaseId = await makeUser(admin, 'r096revbuy', ['purchase']);
  const staffId = await makeUser(admin, 'r096revstaff', ['staff']);
  const canOpen = (userId: string) =>
    authz
      .for({ principal: { type: 'user', id: userId } })
      .can({ resource: { type: 'page', id: PARTNERS_PAGE_ID }, action: 'access' });

  // 模拟已执行种子的旧环境：给销售与采购加回旧页面授权。
  for (const key of PARTNERS_PAGE_TARGETS) {
    const set = await authz.permissionSets.get(key);
    expect(set, `角色 ${key} 不存在`).toBeDefined();
    const grants = JSON.parse(JSON.stringify(set!.grants ?? [])) as PermissionGrant[];
    if (!has(grants, partnersPageGrant)) grants.push(partnersPageGrant);
    await authz.permissionSets.update(
      key,
      { key, grants: grants as never },
      set!.revision!,
    );
  }
  expect(await canOpen(salesId)).toBe(true);
  expect(await canOpen(purchaseId)).toBe(true);

  const report = await upgradeR096PartnersPageRevocation(
    { authorization: authz },
    { info: () => undefined },
  );
  expect(report.changed).toEqual([...PARTNERS_PAGE_TARGETS]);
  expect(await canOpen(salesId)).toBe(false);
  expect(await canOpen(purchaseId)).toBe(false);
  expect(await canOpen(staffId)).toBe(false);

  const revisions = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, set.revision]),
  );
  const again = await upgradeR096PartnersPageRevocation(
    { authorization: authz },
    { info: () => undefined },
  );
  expect(again.changed).toEqual([]);
  expect(again.unchanged).toEqual([...PARTNERS_PAGE_TARGETS]);
  for (const key of PARTNERS_PAGE_TARGETS) {
    expect((await authz.permissionSets.get(key))?.revision).toBe(revisions.get(key));
  }
}, TIMEOUT);
