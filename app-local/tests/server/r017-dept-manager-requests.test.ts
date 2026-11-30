// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken, type AppAuthorization } from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { databaseManagerToken, type DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { upgradeR017InitiatorScope } from '../../cli/authz/upgrade-r017-initiator-scope.js';
import { upgradeR017DeptManagerRequests } from '../../cli/authz/upgrade-r017-dept-manager-requests.js';
import { PURCHASE_REQUEST_CREATOR_OWN } from '../../server/purchase-request-record-access.js';
import deptManagerSeed, {
  DEPT_MANAGER_GRANTS,
  DEPT_MANAGER_TARGET,
  deptManagerPurchaseRequestGrant,
  grantDeptManagerRequests,
  persistDeptManagerRequestGrants,
} from '../../database/main/seeds/202611300005_seed_dept_manager_request_grants.js';
import {
  deptManagerFullGrant,
  followupItemViewGrant,
} from '../../database/main/seeds/202611300006_seed_followup_grants.js';
import { purchaseRequestPageGrant } from '../../database/main/seeds/202611280012_seed_purchase_request_page_grants.js';
import { staffPurchaseRequestGrant } from '../../database/main/seeds/202611280007_seed_purchase_request_grants.js';
import { staffShortageGrant } from '../../database/main/seeds/202611280033_seed_material_shortage_grants.js';
import { purchaseShortageConvertGrant } from '../../database/main/seeds/202611300001_seed_initiator_scope_revocation.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

vi.setConfig({ testTimeout: 120_000 });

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
const has = (grants: readonly PermissionGrant[], candidate: PermissionGrant): boolean =>
  grants.some((grant) => canonical(grant) === canonical(candidate));

const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PATH = '/purchase-requests';
const PASSWORD = 'R01707-dept-manager-123!';
const marker = (): string => randomUUID().replaceAll('-', '').slice(0, 10);

const grantsOf = (grantValue: unknown): PermissionGrant[] =>
  JSON.parse(JSON.stringify(grantValue)) as PermissionGrant[];

interface AppHost {
  readonly container: {
    resolve(token: typeof authorizationToken): AppAuthorization;
    resolve(token: typeof databaseManagerToken): { connection(): DatabaseConnection };
  };
}
const authzOf = (app: AppHost): AppAuthorization => app.container.resolve(authorizationToken);
const servicesOf = (app: AppHost) => ({ authorization: authzOf(app) });
const grantsFor = async (authz: AppAuthorization, key: string): Promise<PermissionGrant[]> => {
  const set = await authz.permissionSets.get(key);
  return set ? grantsOf(set.grants) : [];
};

// #584 的 006 种子把 005 的四动作整条换成五动作，并给部门主管补了 items.view；
// 钉住的是当前种子装配后的真实形状，005 自己的旧形状由上面那条种子测试单独钉。
const CURRENT_DEPT_MANAGER_GRANTS: readonly PermissionGrant[] = [
  deptManagerFullGrant,
  followupItemViewGrant,
];

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `r01707${marker()}`;
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const data = (await jsonOf(created)) as { data?: { id?: string }; id?: string };
  const id = String(data.data?.id ?? data.id ?? '');
  expect(id).not.toBe('');
  const app = (testApp as unknown as { application: Application }).application;
  if (!roles.includes('staff')) {
    await app.container.resolve(authorizationToken).permissionSets.revoke(`user:${id}:staff`);
  }
  return { id, session: await signIn(testApp, { username, password: PASSWORD }) };
}

async function makeDepartment(admin: TestSession): Promise<string> {
  const tag = unique('DEPT');
  const response = await admin.fetch('/departments', write({
    title: `部门主管部${tag}`,
    code: tag,
    kind: 'department',
  }));
  expect(response.status).toBe(201);
  const data = (await jsonOf(response)).data as Row;
  return String(data.id ?? '');
}

/** 把权限集改回 #516 与新片之前的形状，revision 故意不动，模拟旧环境。 */
async function makeOld(
  connection: DatabaseConnection,
  authz: AppAuthorization,
): Promise<void> {
  const narrowed = await grantsFor(authz, 'staff');
  const isInitiatorTarget = (grant: PermissionGrant): boolean =>
    (grant.resource.type === 'composite' &&
      ['purchaseRequests', 'materialShortages'].includes(grant.resource.id)) ||
    (grant.resource.type === 'page' && grant.resource.id === 'purchaseRequests');
  const restored = [
    ...narrowed.filter((grant) => !isInitiatorTarget(grant)),
    staffPurchaseRequestGrant,
    staffShortageGrant,
    purchaseRequestPageGrant,
  ];
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(restored) }).where('key', '=', 'staff').execute();

  const withoutConvert = (await grantsFor(authz, 'purchase')).filter(
    (grant) => !has([grant], purchaseShortageConvertGrant),
  );
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(withoutConvert) }).where('key', '=', 'purchase').execute();

  const withoutNew = (await grantsFor(authz, DEPT_MANAGER_TARGET)).filter(
    (grant) =>
      ![...DEPT_MANAGER_GRANTS, deptManagerFullGrant].some((candidate) =>
        has([grant], candidate),
      ),
  );
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(withoutNew) })
    .where('key', '=', DEPT_MANAGER_TARGET).execute();
}

test('R017-07: 种子只给 dept_manager 四个写动作（仅本人）与请购单页面，不含 convert', () => {
  expect(deptManagerSeed.name).toBe('202611300005_seed_dept_manager_request_grants');
  expect(deptManagerPurchaseRequestGrant.actions.map((entry) => entry.action)).toEqual([
    'create', 'update', 'submit', 'void',
  ]);
  for (const action of deptManagerPurchaseRequestGrant.actions) {
    expect(action.policy, '每个写动作都按仅本人收窄').toEqual({
      type: 'composite',
      scopes: { purchaseRequests: PURCHASE_REQUEST_CREATOR_OWN },
    });
  }
  expect(DEPT_MANAGER_GRANTS).toHaveLength(2);
  expect(has(DEPT_MANAGER_GRANTS, purchaseRequestPageGrant)).toBe(true);
  expect(DEPT_MANAGER_GRANTS.some((grant) => grant.resource.id === 'materialShortages')).toBe(false);
  expect(DEPT_MANAGER_GRANTS.some((grant) => grant.resource.id === 'salesOrders')).toBe(false);

  const first = grantDeptManagerRequests([]);
  expect(first.changed).toBe(true);
  expect(grantDeptManagerRequests(first.grants).changed).toBe(false);
  const tampered: PermissionGrant = {
    ...deptManagerPurchaseRequestGrant,
    actions: deptManagerPurchaseRequestGrant.actions.slice(0, 2),
  };
  const skipped = grantDeptManagerRequests([tampered]);
  expect(skipped.changed).toBe(true);
  expect(has(skipped.grants, tampered)).toBe(true);
  expect(has(skipped.grants, purchaseRequestPageGrant)).toBe(true);
  expect(grantDeptManagerRequests(skipped.grants).changed).toBe(false);
});

test('R017-07: 纯函数按本条授权判幂等，角色不存在不写', async () => {
  const updates: unknown[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({ where: () => ({ executeTakeFirst: async () => undefined }) }),
    }),
    updateTable: () => ({
      set: (value: unknown) => ({ where: () => ({ execute: async () => updates.push(value) }) }),
    }),
  } as never;
  const missing = await persistDeptManagerRequestGrants(query);
  expect(missing).toEqual({ changed: [], unchanged: [], missing: ['dept_manager'] });
  expect(updates).toHaveLength(0);
});

test('R017-07: 升级命令补齐两条后重跑不写，别的角色一行不动', async ({ app, connection }) => {
  const host = app as unknown as AppHost;
  const authz = authzOf(host);
  const before = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, canonical(set.grants)]),
  );
  const fromSeed = await grantsFor(authz, DEPT_MANAGER_TARGET);
  expect(CURRENT_DEPT_MANAGER_GRANTS.every((grant) => has(fromSeed, grant))).toBe(true);

  const first = await upgradeR017DeptManagerRequests(servicesOf(host), { info: () => undefined });
  expect(first).toEqual({ changed: [], unchanged: ['dept_manager'], missing: [] });

  await makeOld(connection, authz);
  const pre = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, canonical(set.grants)]),
  );
  const report = await upgradeR017DeptManagerRequests(servicesOf(host), { info: () => undefined });
  expect(report).toEqual({ changed: ['dept_manager'], unchanged: [], missing: [] });
  const after = await grantsFor(authz, DEPT_MANAGER_TARGET);
  expect(DEPT_MANAGER_GRANTS.every((grant) => has(after, grant))).toBe(true);
  for (const [key, value] of pre) {
    if (key === DEPT_MANAGER_TARGET) continue;
    expect(canonical((await authz.permissionSets.get(key))!.grants), `${key} 不该被动`).toBe(value);
  }

  const revision = (await authz.permissionSets.get(DEPT_MANAGER_TARGET))!.revision;
  const again = await upgradeR017DeptManagerRequests(servicesOf(host), { info: () => undefined });
  expect(again).toEqual({ changed: [], unchanged: ['dept_manager'], missing: [] });
  expect((await authz.permissionSets.get(DEPT_MANAGER_TARGET))!.revision).toBe(revision);
  for (const [key, value] of before) {
    if (key === DEPT_MANAGER_TARGET || key === 'staff' || key === 'purchase') continue;
    expect(canonical((await authz.permissionSets.get(key))!.grants), `${key} 最终不该被动`).toBe(value);
  }
});

test('R017-07: dept_manager 能建并提交自己的请购单，不能改别人的、不能转缺料；staff 仍不能建', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const manager = await makeUser(admin, testApp, ['dept_manager']);
  const staff = await makeUser(admin, testApp, ['staff']);
  const planner = await makeUser(admin, testApp, ['planning']);
  await createEmployee(connection, manager.id);
  await createEmployee(connection, staff.id);
  await createEmployee(connection, planner.id);
  const departmentId = await makeDepartment(admin);
  const item = await createItem(connection);

  const denied = await staff.session.fetch(PATH, write({ departmentId }));
  expect(denied.status, 'staff 的请购写动作已经被 #516 收掉').toBe(403);
  const converted = await manager.session.fetch('/material-shortages/NO-SUCH/convert',
    write({ departmentId }));
  expect(converted.status, 'dept_manager 不该得到缺料 convert').toBe(403);

  const created = await manager.session.fetch(PATH, write({ departmentId, description: '本人提的' }));
  expect(created.status, `dept_manager 能提请购：${await created.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(created)) as Row).id ?? '');
  expect(id).not.toBe('');
  const lines = await manager.session.fetch(`${PATH}/${id}/lines`, write({
    lines: [{ itemId: item, qty: 1 }],
  }));
  expect(lines.status).toBe(200);
  const submitted = await manager.session.fetch(`${PATH}/${id}/submit`, write());
  expect(submitted.status, 'dept_manager 能提交自己的请购单').toBe(200);

  const otherDraft = await planner.session.fetch(PATH, write({ departmentId, description: '计划建的' }));
  expect(otherDraft.status).toBe(201);
  const otherId = String(((await jsonOf(otherDraft)) as Row).id ?? '');
  const overwrite = await manager.session.fetch(`${PATH}/${otherId}`,
    write({ description: '改别人的' }, 'PATCH'));
  expect(overwrite.status, '仅本人：别人建的请购单按不存在处理').toBe(404);
  const voidOther = await manager.session.fetch(`${PATH}/${otherId}/void`, write());
  expect(voidOther.status, '仅本人：不能作废别人建的请购单').toBe(404);
  expect((await connection.query.selectFrom('purchaseRequests').select('id')
    .where('id', '=', otherId).executeTakeFirst())?.id).toBe(otherId);
}, 120_000);

test('R017-07: 两条命令乱序重放终态一致', async ({ app, connection }) => {
  const host = app as unknown as AppHost;
  const authz = authzOf(host);
  await makeOld(connection, authz);

  await upgradeR017InitiatorScope({ authorization: authz }, { info: () => undefined });
  await upgradeR017DeptManagerRequests(servicesOf(host), { info: () => undefined });
  const firstOrder = {
    staff: canonical((await authz.permissionSets.get('staff'))!.grants),
    purchase: canonical((await authz.permissionSets.get('purchase'))!.grants),
    manager: canonical((await authz.permissionSets.get(DEPT_MANAGER_TARGET))!.grants),
  };

  await makeOld(connection, authz);
  await upgradeR017DeptManagerRequests(servicesOf(host), { info: () => undefined });
  await upgradeR017InitiatorScope({ authorization: authz }, { info: () => undefined });
  const secondOrder = {
    staff: canonical((await authz.permissionSets.get('staff'))!.grants),
    purchase: canonical((await authz.permissionSets.get('purchase'))!.grants),
    manager: canonical((await authz.permissionSets.get(DEPT_MANAGER_TARGET))!.grants),
  };
  expect(secondOrder).toEqual(firstOrder);
}, 120_000);
