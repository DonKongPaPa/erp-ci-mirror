// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken, type AppAuthorization } from '@nocobase/app-plugin-authorization';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import {
  neededGrants,
  TARGETS,
  upgradeR077ItemView,
  type R077ItemViewUpgradeServices,
} from '../../cli/authz/upgrade-r077-item-view.js';
import {
  ITEM_VIEW_ROLES,
  persistItemViewGrants,
} from '../../database/main/seeds/202611280043_seed_item_view_for_warehouse_production_grants.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 本片：仓管与车间拿 items.view，才能从 GET /api/items 取到物料，
 * 仓管据此建出入库草稿。只读那一个动作：价格、写动作一份不给。
 * 每条测试各自的真库，互不污染。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'r077-item-view-123!';
const ORIGIN = 'http://localhost';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const write = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });

interface Row {
  [key: string]: unknown;
}
type Body = Row & { items?: Row[]; error?: { reason?: string } };
const jsonOf = async (response: Response): Promise<Body> =>
  (await response.json()) as Body;

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<{ readonly session: TestSession; readonly userId: string }> {
  const username = unique('r077user');
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const session = await signIn(testApp, { username, password: PASSWORD });
  return { session, userId: String(session.user.id) };
}

/** 前置：root 建真物料（带两个价格）与真仓库，非 root 才有内容可以读。 */
async function fixture(testApp: Parameters<typeof signIn>[0]) {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  expect((await admin.fetch('/units', write({ code: unitCode, name: '编造的单位' }))).status).toBe(201);
  const createdItem = await admin.fetch('/items', write({
    name: '编造的带价物料',
    itemType: 'material',
    unitCode,
    basePurchasePrice: 11.5,
    baseSalesPrice: 22.75,
  }));
  expect(createdItem.status, `root 建物料失败：${await createdItem.clone().text()}`).toBe(201);
  const item = await jsonOf(createdItem);
  expect(item.basePurchasePrice).toBe(11.5);
  expect(item.baseSalesPrice).toBe(22.75);

  const createdWarehouse = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '编造的仓',
  }));
  expect(createdWarehouse.status).toBe(201);
  const warehouseId = String((await jsonOf(createdWarehouse)).id);
  return { admin, item, warehouseId, unitCode };
}

const authzOf = (app: {
  container: { resolve(token: typeof authorizationToken): unknown };
}): AppAuthorization => app.container.resolve(authorizationToken) as AppAuthorization;

const can = (authz: AppAuthorization, userId: string, action: string) =>
  authz.for({ principal: { type: 'user', id: userId } }).can({
    resource: { type: 'composite', id: 'items' }, action,
  });

test('仓管读到物料清单并建出入库草稿；车间也读到同一份清单', async ({ testApp }) => {
  const { admin, item, warehouseId } = await fixture(testApp);
  const store = (await makeUser(admin, testApp, 'warehouse')).session;
  const shop = (await makeUser(admin, testApp, 'production')).session;

  const storeList = await store.fetch('/items?page=1&pageSize=100', get());
  expect(storeList.status, `仓管读清单失败：${await storeList.clone().text()}`).toBe(200);
  const rows = (await jsonOf(storeList)).items ?? [];
  // 真的等到目标行出现：拿清单返回的物料 id 建单，而不是用夹具里自己造的 id。
  const picked = rows.find((row) => String(row.id) === String(item.id));
  expect(picked, '仓管的物料清单里必须有 root 刚建的物料').toBeDefined();
  expect(Object.keys(picked!)).not.toContain('basePurchasePrice');
  expect(Object.keys(picked!)).not.toContain('baseSalesPrice');

  const created = await store.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId: String(picked!.id), warehouseId, qty: 3 }],
  }));
  expect(created.status, `仓管建草稿失败：${await created.clone().text()}`).toBe(201);
  const doc = await jsonOf(created);
  expect(doc.status).toBe('draft');
  expect((doc.lines as Row[])[0]?.itemId).toBe(String(picked!.id));

  const shopList = await shop.fetch('/items?page=1&pageSize=100', get());
  expect(shopList.status, `车间读清单失败：${await shopList.clone().text()}`).toBe(200);
  expect((await jsonOf(shopList)).items?.some((row) => String(row.id) === String(item.id))).toBe(true);
});

test('只补 items.view：价格与写动作 deny/403，响应不含价格；本来没动作的角色仍 403', async ({
  app, testApp,
}) => {
  const { admin, item, unitCode } = await fixture(testApp);
  const authz = authzOf(app);
  const itemResource = { type: 'composite' as const, id: 'items' };

  for (const role of ['warehouse', 'production'] as const) {
    const { session, userId } = await makeUser(admin, testApp, role);
    expect(await can(authz, userId, 'view')).toBe(true);
    // 价格动作没有单独的 HTTP 端点：动作 deny 即路由 authorizeItems 抛 403 的那个判定。
    for (const action of ['viewPurchasePrice', 'viewSalesPrice', 'manage'] as const) {
      expect(await can(authz, userId, action), `${role} 的 items.${action} 不该有`).toBe(false);
      const decision = await authz.for({ principal: { type: 'user', id: userId } }).authorize({
        resource: itemResource, action,
      });
      expect(decision.effect, `${role} 的 items.${action} 应为 deny`).toBe('deny');
    }

    // 写动作经 HTTP：先被授权挡住，不能走到业务校验。
    const posted = await session.fetch('/items', write({
      name: '冒名', itemType: 'material', unitCode, basePurchasePrice: 99,
    }));
    expect(posted.status).toBe(403);
    expect((await jsonOf(posted)).items).toBeUndefined();
    const patched = await session.fetch(`/items/${String(item.id)}`, write({ name: '冒名' }, 'PATCH'));
    expect(patched.status).toBe(403);

    // 读清单 200，但两个价格键都不出现。
    const list = await session.fetch('/items?page=1&pageSize=100', get());
    expect(list.status).toBe(200);
    const picked = (await jsonOf(list)).items?.find((row) => String(row.id) === String(item.id));
    expect(picked, `${role} 的清单里必须有刚建的物料`).toBeDefined();
    expect(Object.keys(picked!)).not.toContain('basePurchasePrice');
    expect(Object.keys(picked!)).not.toContain('baseSalesPrice');
  }

  // 本来没有 items.view 的角色仍是 403。质量员与 staff 分别由本片和 006 后续种子
  // 拿到物料下拉只读，这里换一个仍未拿到的角色守门。
  const outsiderUser = await makeUser(admin, testApp, 'finance');
  const authzForRevoke = app.container.resolve(authorizationToken);
  await authzForRevoke.permissionSets.revoke(`user:${outsiderUser.userId}:staff`);
  const denied = await outsiderUser.session.fetch('/items', get());
  expect(denied.status).toBe(403);
  expect((await jsonOf(denied)).items).toBeUndefined();
});

type JsonGrant = {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
};
const grantsOf = (set: { grants: unknown }): JsonGrant[] =>
  JSON.parse(JSON.stringify(set.grants)) as JsonGrant[];
const authzServices = (app: Parameters<typeof authzOf>[0]): R077ItemViewUpgradeServices => ({
  authorization: authzOf(app) as unknown as R077ItemViewUpgradeServices['authorization'],
});

/** 直接改库把本片授权拿掉，模拟「种子已执行过的存量环境」。 */
async function stripItemViewGrants(connection: DatabaseConnection, key: string): Promise<void> {
  const row = await connection.query
    .selectFrom('authorizationPermissionSets').select('grants')
    .where('key', '=', key).executeTakeFirstOrThrow();
  const stored = JSON.parse(String(row.grants)) as JsonGrant[];
  const next = stored.filter((grant) =>
    !(grant.resource.type === 'composite' && grant.resource.id === 'items' &&
      grant.actions.length === 1 && grant.actions[0]?.action === 'view'));
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(next) }).where('key', '=', key).execute();
}

test('升级命令按本条授权补 items.view，重跑不写且 revision 不变；别的授权不动', async ({
  app, connection,
}) => {
  const authz = authzOf(app);
  expect(neededGrants('warehouse')).toEqual([{
    resource: { type: 'composite', id: 'items' },
    actions: [{ action: 'view' }],
  }]);
  expect(neededGrants('someone-else')).toEqual([]);

  for (const target of ITEM_VIEW_ROLES) await stripItemViewGrants(connection, target);
  const beforeStaff = (await authz.permissionSets.list()).find((set) => set.key === 'staff');
  const beforeRevision = (await authz.permissionSets.get('warehouse'))?.revision;

  const report = await upgradeR077ItemView(authzServices(app), { info: () => {} });
  expect(report.changed.slice().sort()).toEqual([...TARGETS].sort());
  expect(report.unchanged).toEqual([]);
  expect(report.missing).toEqual([]);
  expect(report.invalid).toEqual([]);
  for (const target of TARGETS) {
    const grants = grantsOf((await authz.permissionSets.get(target))!);
    expect(grants.some((entry) =>
      entry.resource.type === 'composite' && entry.resource.id === 'items' &&
      entry.actions.some((action) => action.action === 'view')),
    `${target} 的 items.view 没补上`).toBe(true);
  }
  expect((await authz.permissionSets.list()).find((set) => set.key === 'staff')).toEqual(beforeStaff);
  expect((await authz.permissionSets.get('warehouse'))?.revision).not.toBe(beforeRevision);

  const revision = (await authz.permissionSets.get('warehouse'))?.revision;
  const again = await upgradeR077ItemView(authzServices(app), { info: () => {} });
  expect(again.unchanged.slice().sort()).toEqual([...TARGETS].sort());
  expect(again.changed).toEqual([]);
  expect(again.missing).toEqual([]);
  expect((await authz.permissionSets.get('warehouse'))?.revision).toBe(revision);
});

test('043 种子按本条授权判幂等，重跑不写、不建角色', async ({ connection }) => {
  expect(await persistItemViewGrants(connection.query)).toEqual({
    granted: [], skipped: [...ITEM_VIEW_ROLES], missing: [],
  });
  await stripItemViewGrants(connection, 'production');
  expect(await persistItemViewGrants(connection.query)).toEqual({
    granted: ['production'], skipped: ['warehouse'], missing: [],
  });
  expect(await persistItemViewGrants(connection.query)).toEqual({
    granted: [], skipped: [...ITEM_VIEW_ROLES], missing: [],
  });
});

test('声明对不上时整条跳过，不写任何角色', async ({ app, connection }) => {
  const authz = authzOf(app);
  await stripItemViewGrants(connection, 'warehouse');
  const before = grantsOf((await authz.permissionSets.get('warehouse'))!);
  const revision = (await authz.permissionSets.get('warehouse'))?.revision;
  const getAction = vi.spyOn(authz.compositeResources, 'getAction').mockReturnValue(undefined);
  try {
    const report = await upgradeR077ItemView(authzServices(app), { info: () => {} });
    expect(report.invalid.slice().sort()).toEqual([...TARGETS].sort());
    expect(report.changed).toEqual([]);
    expect(report.missing).toEqual([]);
  } finally {
    getAction.mockRestore();
  }
  expect(grantsOf((await authz.permissionSets.get('warehouse'))!)).toEqual(before);
  expect((await authz.permissionSets.get('warehouse'))?.revision).toBe(revision);
});
