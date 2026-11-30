// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { upgradeR017FollowupGrants } from '../../cli/authz/upgrade-r017-followup-grants.js';
import { upgradeR017RevokeStaffItemView } from '../../cli/authz/upgrade-r017-revoke-staff-item-view.js';
import { followupItemViewGrant } from '../../database/main/seeds/202611300006_seed_followup_grants.js';
import type { Application } from '@nocobase/app-server/application';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { databaseManagerToken } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { get, jsonOf, write, type Row } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R01707-revoke-123!';
const marker = (): string => randomUUID().replaceAll('-', '').slice(0, 10);

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `r01707r${marker()}`;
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
  if (!roles.includes('staff')) {
    const app = (testApp as unknown as { application: Application }).application;
    await app.container.resolve(authorizationToken).permissionSets.revoke(`user:${id}:staff`);
  }
  return { id, session: await signIn(testApp, { username, password: PASSWORD }) };
}

test('普通员工没有物料下拉与请购单新建入口；计划 / 主管 / 采购照旧可读', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const app = (testApp as unknown as { application: Application }).application;
  const authz = app.container.resolve(authorizationToken);
  const connection = app.container
    .resolve(databaseManagerToken)
    .connection();
  const staff = await makeUser(admin, testApp, ['staff']);
  const planner = await makeUser(admin, testApp, ['planning']);
  const manager = await makeUser(admin, testApp, ['dept_manager']);
  const buyer = await makeUser(admin, testApp, ['purchase']);
  const item = await createItem(connection);

  // staff 的请购写动作在 #516 已收掉；连页面 access 也没有（新建页无权）。
  for (const action of ['create', 'update', 'submit', 'void']) {
    expect(await authz.for({ principal: { type: 'user', id: staff.id } }).can({
      resource: { type: 'composite', id: 'purchaseRequests' }, action,
    }), `staff 不该有 purchaseRequests.${action}`).toBe(false);
  }
  expect(await authz.for({ principal: { type: 'user', id: staff.id } }).can({
    resource: { type: 'page', id: 'purchaseRequests' }, action: 'access',
  }), 'staff 打不开请购单页面').toBe(false);
  expect((await staff.session.fetch('/purchase-requests', write({ departmentId: 'NO-DEPT' }))).status)
    .toBe(403);

  // 普通员工既打不开表单，items.view 就没有用途：两个物料入口都该无权。
  const items = await staff.session.fetch('/items?page=1&pageSize=100', get());
  expect([403, 404]).toContain(items.status);
  const options = await staff.session.fetch('/items/options', get());
  expect([403, 404]).toContain(options.status);

  // 真正要提请购的三个角色：列表与窄选项都 200，且都不回价格。
  for (const entry of [planner, manager, buyer]) {
    const list = await entry.session.fetch('/items?page=1&pageSize=100', get());
    expect(list.status, `${entry.id} 物料列表`).toBe(200);
    const picked = (await jsonOf(list)).items?.find((row) => String(row.id) === String(item));
    expect(picked, `${entry.id} 的下拉里应有物料`).toBeDefined();
    // 采购的价格读来自基础种子，本片没动；价格隔离只对新增物料只读的两个角色验。
    if (entry.id !== buyer.id) {
      expect(Object.keys(picked!)).not.toContain('basePurchasePrice');
      expect(Object.keys(picked!)).not.toContain('baseSalesPrice');
    }
    const narrowed = await entry.session.fetch('/items/options', get());
    expect(narrowed.status, `${entry.id} 窄选项`).toBe(200);
    const option = ((await jsonOf(narrowed)) as Row & { items?: Row[] }).items
      ?.find((row) => String(row.id) === String(item));
    expect(option, `${entry.id} 的窄选项里应有物料`).toBeDefined();
    expect(Object.keys(option!)).not.toContain('basePurchasePrice');
    expect(Object.keys(option!)).not.toContain('baseSalesPrice');
  }
}, 120_000);

test('乱序重放：followup 先跑或撤回先跑，终态一致且 staff 的物料只读不回来', async ({
  testApp,
}) => {
  const application = (testApp as unknown as { application: Application }).application;
  const authz = application.container.resolve(authorizationToken);
  const connection = application.container.resolve(databaseManagerToken).connection();
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeUser(admin, testApp, ['staff']);
  const services = { authorization: authz, connection };

  const grantsOf = (value: unknown): PermissionGrant[] =>
    JSON.parse(JSON.stringify(value)) as PermissionGrant[];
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
  const snapshot = async () => {
    const roles = Object.fromEntries(await Promise.all(
      ['staff', 'planning', 'dept_manager', 'purchase'].map(async (key) =>
        [key, canonical(grantsOf((await authz.permissionSets.get(key))!.grants))]),
    ));
    const ledger = await connection.query
      .selectFrom('grantRevocationLedger').select(['key']).execute();
    return { roles, ledger: ledger.map((row) => String(row.key)).sort() };
  };
  /** 造「撤撤回之前」的环境：staff 又有 items.view，账本标记保留。 */
  const restoreItemView = async (): Promise<void> => {
    const set = (await authz.permissionSets.get('staff'))!;
    await connection.query.updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...grantsOf(set.grants), followupItemViewGrant]) })
      .where('key', '=', 'staff').execute();
  };
  const canViewItems = () => authz.for({
    principal: { type: 'user', id: staff.id },
  }).can({ resource: { type: 'composite', id: 'items' }, action: 'view' });

  await restoreItemView();
  expect(await canViewItems(), '前置条件：staff 又有物料只读').toBe(true);
  await upgradeR017FollowupGrants(services as never, { info: () => undefined });
  await upgradeR017RevokeStaffItemView(services as never, { info: () => undefined });
  const followupFirst = await snapshot();
  expect(await canViewItems()).toBe(false);

  await restoreItemView();
  await upgradeR017RevokeStaffItemView(services as never, { info: () => undefined });
  await upgradeR017FollowupGrants(services as never, { info: () => undefined });
  expect(await snapshot()).toEqual(followupFirst);
  expect(await canViewItems(), '撤回先跑后 followup 也不能加回来').toBe(false);
}, 120_000);
