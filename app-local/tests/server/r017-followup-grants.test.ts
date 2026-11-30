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
import {
  upgradeR017FollowupGrants,
  declarationProblem,
} from '../../cli/authz/upgrade-r017-followup-grants.js';
import { PURCHASE_REQUEST_CREATOR_OWN } from '../../server/purchase-request-record-access.js';
import { deptManagerPurchaseRequestGrant } from '../../database/main/seeds/202611300005_seed_dept_manager_request_grants.js';
import followupSeed, {
  deptManagerFullGrant,
  followupItemViewGrant,
  FOLLOWUP_TARGETS,
  grantFollowupGrants,
  purchaseWritesGrant,
} from '../../database/main/seeds/202611300006_seed_followup_grants.js';
import { purchaseShortageConvertGrant } from '../../database/main/seeds/202611300001_seed_initiator_scope_revocation.js';
import { purchaseRequestPageGrant } from '../../database/main/seeds/202611280012_seed_purchase_request_page_grants.js';
import { staffPurchaseRequestGrant } from '../../database/main/seeds/202611280007_seed_purchase_request_grants.js';
import { staffShortageGrant } from '../../database/main/seeds/202611280033_seed_material_shortage_grants.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createEmployee, jsonOf, unique, write, type Row } from '../helpers/orders.js';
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
const PASSWORD = 'R01707-followup-123!';
const marker = (): string => randomUUID().replaceAll('-', '').slice(0, 10);
const grantsOf = (value: unknown): PermissionGrant[] =>
  JSON.parse(JSON.stringify(value)) as PermissionGrant[];

interface AppHost {
  readonly container: {
    resolve(token: typeof authorizationToken): AppAuthorization;
    resolve(token: typeof databaseManagerToken): { connection(): DatabaseConnection };
  };
}
const authzOf = (app: AppHost): AppAuthorization => app.container.resolve(authorizationToken);
const connectionOf = (app: AppHost): DatabaseConnection =>
  app.container.resolve(databaseManagerToken).connection();
const servicesOf = (app: AppHost) => ({
  authorization: authzOf(app),
  connection: connectionOf(app),
});
const grantsFor = async (authz: AppAuthorization, key: string): Promise<PermissionGrant[]> => {
  const set = await authz.permissionSets.get(key);
  return set ? grantsOf(set.grants) : [];
};
const targetGrants = (key: string): readonly PermissionGrant[] =>
  FOLLOWUP_TARGETS.find((target) => target.key === key)?.grants ?? [];

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `r01707f${marker()}`;
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const body = (await jsonOf(created)) as { data?: { id?: string }; id?: string };
  const id = String(body.data?.id ?? body.id ?? '');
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
    title: `后续部${tag}`, code: tag, kind: 'department',
  }));
  expect(response.status).toBe(201);
  return String(((await jsonOf(response)).data as Row).id ?? '');
}

test('R017-07 后续: 新种子只补四处授权，按本条授权幂等，形状被改过整条跳过', () => {
  expect(followupSeed.name).toBe('202611300006_seed_followup_grants');
  expect(deptManagerFullGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'create', 'update', 'submit', 'void',
  ]);
  for (const action of deptManagerFullGrant.actions) {
    expect(action.policy).toEqual({
      type: 'composite',
      scopes: { purchaseRequests: PURCHASE_REQUEST_CREATOR_OWN },
    });
  }
  // 五动作一条：上一片命令按形状能认出「已经齐了」，不会误判为管理员改过。
  const merged = grantFollowupGrants('dept_manager', [deptManagerPurchaseRequestGrant]);
  expect(merged.grants).toEqual([deptManagerFullGrant, followupItemViewGrant]);
  expect(grantFollowupGrants('dept_manager', merged.grants).changed).toBe(false);
  expect(purchaseWritesGrant.actions.map((entry) => entry.action)).toEqual([
    'create', 'update', 'submit', 'void',
  ]);
  for (const action of purchaseWritesGrant.actions) {
    expect(action.policy).toEqual({
      type: 'composite',
      scopes: { purchaseRequests: PURCHASE_REQUEST_CREATOR_OWN },
    });
  }
  expect(followupItemViewGrant).toEqual({
    resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }],
  });
  expect(FOLLOWUP_TARGETS.map((target) => target.key)).toEqual([
    'dept_manager', 'purchase', 'planning', 'staff',
  ]);

  const first = grantFollowupGrants('dept_manager', []);
  expect(first.changed).toBe(true);
  expect(grantFollowupGrants('dept_manager', first.grants).changed).toBe(false);
  const tampered = {
    resource: { type: 'composite' as const, id: 'items' },
    actions: [{ action: 'view', policy: { type: 'composite', scopes: { items: 'allRecords' } } }],
  };
  // 管理员改过的那条整条跳过；同一角色缺的另一条（主管详情只读）照旧补。
  const skipped = grantFollowupGrants('dept_manager', [tampered]);
  expect(skipped.grants).toEqual([tampered, deptManagerFullGrant]);
  expect(skipped.grants.filter((grant) => grant.resource.id === 'items')).toHaveLength(1);
  // 多动作授权里有一条被管理员改过：整条跳过，连缺的那条也不补。
  const wrongScope = { type: 'composite', scopes: { purchaseRequests: 'allRecords' } };
  const halfChanged = {
    resource: { type: 'composite' as const, id: 'purchaseRequests' },
    actions: [
      { action: 'update', policy: purchaseWritesGrant.actions[1]!.policy },
      { action: 'submit', policy: purchaseWritesGrant.actions[2]!.policy },
      { action: 'void', policy: wrongScope },
    ],
  };
  const partial = grantFollowupGrants('purchase', [halfChanged]);
  expect(partial.changed).toBe(false);
  expect(partial.grants).toEqual([halfChanged]);
  expect(grantFollowupGrants('staff', []).grants).toEqual([followupItemViewGrant]);
});

test('R017-07 后续: 升级命令补齐后重跑不写、revision 不变，别的角色不动', async ({ app }) => {
  const host = app as unknown as AppHost;
  const authz = authzOf(host);
  const before = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, canonical(set.grants)]),
  );
  const expectedGrants = (key: string): readonly PermissionGrant[] =>
    key === 'staff'
      ? targetGrants(key).filter((grant) => !has([grant], followupItemViewGrant))
      : targetGrants(key);
  for (const target of FOLLOWUP_TARGETS) {
    const stored = await grantsFor(authz, target.key);
    expect(expectedGrants(target.key).every((grant) => has(stored, grant)), `${target.key} 的种子授权`)
      .toBe(true);
  }
  const first = await upgradeR017FollowupGrants(servicesOf(host), { info: () => undefined });
  expect(first).toEqual({
    changed: [], unchanged: FOLLOWUP_TARGETS.map((target) => target.key), missing: [],
  });

  for (const target of FOLLOWUP_TARGETS) {
    const set = (await authz.permissionSets.get(target.key))!;
    const stripped = grantsOf(set.grants).filter((grant) =>
      !target.grants.some((need) => has([grant], need)));
    await authz.permissionSets.update(
      target.key, { key: target.key, grants: stripped as never }, set.revision!,
    );
  }
  const report = await upgradeR017FollowupGrants(servicesOf(host), { info: () => undefined });
  // staff 的 items.view 有撤销标记，命令尊重它、不补回。
  expect(report.changed.sort()).toEqual(
    FOLLOWUP_TARGETS.map((target) => target.key).filter((key) => key !== 'staff').sort(),
  );
  expect(report.unchanged).toEqual(['staff']);
  for (const target of FOLLOWUP_TARGETS) {
    for (const grant of expectedGrants(target.key)) {
      expect(has(await grantsFor(authz, target.key), grant), `${target.key} 缺 ${grant.resource.id}`)
        .toBe(true);
    }
  }
  for (const [key, value] of before) {
    if (FOLLOWUP_TARGETS.some((target) => target.key === key)) continue;
    expect(canonical((await authz.permissionSets.get(key))!.grants), `${key} 不该被动`).toBe(value);
  }

  const again = await upgradeR017FollowupGrants(servicesOf(host), { info: () => undefined });
  expect(again).toEqual({
    changed: [], unchanged: FOLLOWUP_TARGETS.map((target) => target.key), missing: [],
  });
});

test('R017-07 后续: 声明对不上时整条跳过，不写任何权限集', async () => {
  const authz = {
    permissionSets: { list: vi.fn(async () => []), update: vi.fn() },
    compositeResources: {
      getAction: (_id: string, action: string) => action !== 'create',
      validateGrant: () => undefined,
    },
  } as unknown as Parameters<typeof declarationProblem>[0];
  expect(declarationProblem(authz)).toBe('unknown purchaseRequests action create');
  const report = await upgradeR017FollowupGrants(
    { authorization: authz }, { info: () => undefined },
  );
  expect(report.changed).toEqual([]);
  expect(authz.permissionSets.update).not.toHaveBeenCalled();
});

test('R017-07 后续: 逐角色真请求——主管看本人单、采购建并提交本人单、三角色物料下拉 200 不回价格', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const manager = await makeUser(admin, testApp, ['dept_manager']);
  const buyer = await makeUser(admin, testApp, ['purchase']);
  const planner = await makeUser(admin, testApp, ['planning']);
  const staff = await makeUser(admin, testApp, ['staff']);
  // 质量员由主线新种子拿到 items.view；真正没有的角色用财务。
  const outsider = await makeUser(admin, testApp, ['finance']);
  const app = (testApp as unknown as { application: Application }).application;
  const db = connectionOf(app as unknown as AppHost);
  for (const id of [manager.id, buyer.id, planner.id]) {
    await createEmployee(db, id);
  }
  const departmentId = await makeDepartment(admin);
  const item = await createItem(db);
  const authz = app.container.resolve(authorizationToken);

  // 部门主管：能建、能提交、能看自己单，看不了别人的，不能转缺料。
  const mine = await manager.session.fetch(PATH, write({ departmentId, description: '主管提的' }));
  expect(mine.status, `主管能提请购：${await mine.clone().text()}`).toBe(201);
  const mineId = String(((await jsonOf(mine)) as Row).id ?? '');
  expect((await manager.session.fetch(`${PATH}/${mineId}/lines`, write({
    lines: [{ itemId: item, qty: 1 }],
  }))).status).toBe(200);
  expect((await manager.session.fetch(`${PATH}/${mineId}/submit`, write())).status).toBe(200);
  expect((await manager.session.fetch(`${PATH}/${mineId}`, { method: 'GET' })).status).toBe(200);
  const other = await planner.session.fetch(PATH, write({ departmentId }));
  const otherId = String(((await jsonOf(other)) as Row).id ?? '');
  expect((await manager.session.fetch(`${PATH}/${otherId}`, { method: 'GET' })).status).toBe(404);
  expect((await manager.session.fetch('/material-shortages/NO-SUCH/convert',
    write({ departmentId }))).status).toBe(403);

  // 采购：原有的看全部与转单保留，写动作仅本人。
  expect((await buyer.session.fetch(`${PATH}/${otherId}`, { method: 'GET' })).status).toBe(200);
  const bought = await buyer.session.fetch(PATH, write({ departmentId, description: '采购提的' }));
  expect(bought.status, `采购能提请购：${await bought.clone().text()}`).toBe(201);
  const boughtId = String(((await jsonOf(bought)) as Row).id ?? '');
  expect((await buyer.session.fetch(`${PATH}/${boughtId}/lines`, write({
    lines: [{ itemId: item, qty: 1 }],
  }))).status).toBe(200);
  expect((await buyer.session.fetch(`${PATH}/${boughtId}/submit`, write())).status).toBe(200);
  expect((await buyer.session.fetch(`${PATH}/${otherId}`,
    write({ description: '改别人的' }, 'PATCH'))).status).toBe(404);
  expect((await buyer.session.fetch(`${PATH}/${otherId}/void`, write())).status).toBe(404);
  // 采购的 items.view 来自基础种子，本来就可读；本片没给它加任何物料动作。
  expect((await buyer.session.fetch('/items?page=1&pageSize=100', { method: 'GET' })).status).toBe(200);

  // 真正要提请购的三个角色物料下拉 200 且不回价格；staff 的物料只读已撤回。
  for (const entry of [manager, planner, buyer]) {
    const list = await entry.session.fetch('/items?page=1&pageSize=100', { method: 'GET' });
    expect(list.status, `${entry.id} 物料下拉`).toBe(200);
    const picked = (await jsonOf(list)).items?.find((row) => String(row.id) === String(item));
    expect(picked, `${entry.id} 的下拉里应有刚建的物料`).toBeDefined();
    // 采购的价格读来自基础种子，本片没动；只对新增物料只读的两个角色验价格隔离。
    if (entry.id !== buyer.id) {
      expect(Object.keys(picked!)).not.toContain('basePurchasePrice');
      expect(Object.keys(picked!)).not.toContain('baseSalesPrice');
    }
    if (entry.id !== buyer.id) {
      for (const action of ['viewPurchasePrice', 'viewSalesPrice', 'manage']) {
        const decision = await authz.for({ principal: { type: 'user', id: entry.id } }).authorize({
          resource: { type: 'composite', id: 'items' }, action,
        });
        expect(decision.effect, `${entry.id} 的 items.${action}`).toBe('deny');
      }
    }
  }
  expect((await staff.session.fetch(PATH, write({ departmentId }))).status).toBe(403);
  expect((await staff.session.fetch('/items?page=1&pageSize=100', { method: 'GET' })).status)
    .toBe(403);
  expect((await outsider.session.fetch('/items?page=1&pageSize=100', { method: 'GET' })).status)
    .toBe(403);
}, 120_000);

test('R017-07 后续: 与 #516 命令乱序重放终态一致', async ({ app }) => {
  const host = app as unknown as AppHost;
  const authz = authzOf(host);
  const connection = connectionOf(host);
  for (const target of FOLLOWUP_TARGETS) {
    const set = (await authz.permissionSets.get(target.key))!;
    const stripped = grantsOf(set.grants).filter((grant) =>
      !target.grants.some((need) => has([grant], need)));
    await connection.query.updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify(stripped) }).where('key', '=', target.key).execute();
  }
  const staff = (await authz.permissionSets.get('staff'))!;
  const narrowed = grantsOf(staff.grants);
  const isInitiatorTarget = (grant: PermissionGrant): boolean =>
    (grant.resource.type === 'composite' &&
      ['purchaseRequests', 'materialShortages'].includes(grant.resource.id)) ||
    (grant.resource.type === 'page' && grant.resource.id === 'purchaseRequests');
  const restored = [
    ...narrowed.filter((grant) => !isInitiatorTarget(grant)),
    staffPurchaseRequestGrant, staffShortageGrant, purchaseRequestPageGrant,
  ];
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(restored) }).where('key', '=', 'staff').execute();

  const snapshot = async () => Object.fromEntries(await Promise.all(
    ['staff', 'purchase', 'planning', 'dept_manager'].map(async (key) =>
      [key, canonical((await authz.permissionSets.get(key))!.grants)]),
  ));

  await upgradeR017InitiatorScope({ authorization: authz }, { info: () => undefined });
  await upgradeR017FollowupGrants(servicesOf(host), { info: () => undefined });
  const firstOrder = await snapshot();

  for (const target of FOLLOWUP_TARGETS) {
    const set = (await authz.permissionSets.get(target.key))!;
    const stripped = grantsOf(set.grants).filter((grant) =>
      !target.grants.some((need) => has([grant], need)));
    await connection.query.updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify(stripped) }).where('key', '=', target.key).execute();
  }
  const nowStaff = (await authz.permissionSets.get('staff'))!;
  const restoredAgain = [
    ...grantsOf(nowStaff.grants).filter((grant) => !isInitiatorTarget(grant)),
    staffPurchaseRequestGrant, staffShortageGrant, purchaseRequestPageGrant,
  ];
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(restoredAgain) }).where('key', '=', 'staff').execute();

  await upgradeR017FollowupGrants(servicesOf(host), { info: () => undefined });
  await upgradeR017InitiatorScope({ authorization: authz }, { info: () => undefined });
  expect(await snapshot()).toEqual(firstOrder);
}, 120_000);

test('R017-07 后续: 三条命令六种顺序终态一致，每种顺序后真请求都通过', async ({
  app, testApp,
}) => {
  const host = app as unknown as AppHost;
  const authz = authzOf(host);
  const connection = connectionOf(host);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const departmentId = await makeDepartment(admin);
  const item = await createItem(connection);

  const isInitiatorTarget = (grant: PermissionGrant): boolean =>
    (grant.resource.type === 'composite' &&
      ['purchaseRequests', 'materialShortages'].includes(grant.resource.id)) ||
    (grant.resource.type === 'page' && grant.resource.id === 'purchaseRequests');

  /** 三条命令之前的旧环境：撤掉它们各自要补的授权，staff 恢复 #516 之前的形状。 */
  const old = new Map<string, PermissionGrant[]>();
  for (const key of ['dept_manager', 'purchase', 'planning', 'staff']) {
    const stripped = (await grantsFor(authz, key)).filter((grant) => {
      // 采购的 items.view 来自基础种子，三条命令都不动它，回放时不要撤掉。
      if (key !== 'purchase' && has([grant], followupItemViewGrant)) return false;
      if (key === 'dept_manager' &&
        grant.resource.type === 'composite' && grant.resource.id === 'purchaseRequests') return false;
      if (key === 'purchase' &&
        (has([grant], purchaseWritesGrant) || has([grant], purchaseShortageConvertGrant))) return false;
      if (key === 'staff' && isInitiatorTarget(grant)) return false;
      return true;
    });
    old.set(key, key === 'staff'
      ? [...stripped, staffPurchaseRequestGrant, staffShortageGrant, purchaseRequestPageGrant]
      : stripped);
  }
  const restore = async (): Promise<void> => {
    for (const [key, grants] of old) {
      await connection.query.updateTable('authorizationPermissionSets')
        .set({ grants: JSON.stringify(grants) }).where('key', '=', key).execute();
    }
  };

  const cmds = {
    dept: () => upgradeR017DeptManagerRequests({ authorization: authz }, { info: () => undefined }),
    followup: () => upgradeR017FollowupGrants(servicesOf(host), { info: () => undefined }),
    scope: () => upgradeR017InitiatorScope({ authorization: authz }, { info: () => undefined }),
  } as const;
  const orders = [
    ['dept', 'followup', 'scope'], ['dept', 'scope', 'followup'],
    ['followup', 'dept', 'scope'], ['followup', 'scope', 'dept'],
    ['scope', 'dept', 'followup'], ['scope', 'followup', 'dept'],
  ] as const;

  const snapshots: string[] = [];
  for (const order of orders) {
    const label = order.join('→');
    await restore();
    for (const step of order) await cmds[step]();
    snapshots.push(canonical(Object.fromEntries(await Promise.all(
      ['dept_manager', 'purchase', 'planning', 'staff'].map(async (key) =>
        [key, canonical(await grantsFor(authz, key))]),
    ))));

    // 每轮换新账号：直接改库不会通知授权缓存，新主体才读得到终态。
    const manager = await makeUser(admin, testApp, ['dept_manager']);
    const buyer = await makeUser(admin, testApp, ['purchase']);
    const planner = await makeUser(admin, testApp, ['planning']);
    const staff = await makeUser(admin, testApp, ['staff']);
    for (const id of [manager.id, buyer.id, planner.id]) {
      await createEmployee(connection, id);
    }
    expect((await manager.session.fetch(PATH, write({ departmentId }))).status,
      `${label}: 部门主管建单`).toBe(201);
    expect((await buyer.session.fetch(PATH, write({ departmentId }))).status,
      `${label}: 采购建单`).toBe(201);
    expect((await staff.session.fetch('/items?page=1&pageSize=100', { method: 'GET' })).status,
      `${label}: 普通员工物料下拉`).toBe(403);
    for (const entry of [manager, planner, buyer]) {
      const list = await entry.session.fetch('/items?page=1&pageSize=100', { method: 'GET' });
      expect(list.status, `${label}: 物料下拉`).toBe(200);
      const picked = (await jsonOf(list)).items?.find((row) => String(row.id) === String(item));
      expect(picked, `${label}: 下拉里有物料`).toBeDefined();
      if (entry.id !== buyer.id) {
        expect(Object.keys(picked!)).not.toContain('basePurchasePrice');
        expect(Object.keys(picked!)).not.toContain('baseSalesPrice');
      }
    }
  }
  expect(new Set(snapshots).size, '六种顺序的终态快照应一致').toBe(1);
}, 600_000);
