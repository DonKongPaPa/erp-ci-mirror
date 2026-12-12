// @vitest-environment node
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { expect } from 'vitest';
import type { Knex } from 'knex';

import { createAppTest } from '../helpers/test-app.js';
import { jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/** R-070 加片二：动作注册、角色收窄、越权先 403、场景收窄与窄读暴露面。 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R070-ipqc-fqc-authz-123!';
type Row = Record<string, unknown>;

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<TestSession> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

async function seedOrder(connection: {
  client<T>(): Promise<T>;
}, scene: string): Promise<string> {
  const knex = await connection.client<Knex>();
  const id = randomUUID();
  await knex('inspection_orders').insert({
    id,
    doc_no: `JY-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
    inspection_date: '2026-11-28',
    inspector_user_id: 'tester',
    scene,
    source_id: `src-${randomUUID().slice(0, 8)}`,
    verdict: 'pass',
    purchase_order_id: null,
    status: 'passed',
    remark: '编造的备注',
    created_by_id: 'tester',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  return id;
}

const actionsOf = (
  grants: readonly PermissionGrant[],
  resourceId: string,
): readonly string[] =>
  grants
    .filter((grant) => grant.resource.type === 'composite' && grant.resource.id === resourceId)
    .flatMap((grant) => grant.actions.map((action) => action.action))
    .sort();

test('加片二资源与授权：八个动作齐全，只有车间拿 view、仓管拿 fqcReceiveView', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  expect(
    authz.compositeResources.list()
      .find((entry) => entry.name === 'inspectionOrders')
      ?.actions.map((action) => action.name).sort(),
  ).toEqual([
    'complete', 'create', 'fqcReceiveView', 'oqcWaive', 'receiveView', 'update', 'view', 'void',
  ]);
  const sets = await authz.permissionSets.list();
  const actions = (role: string) =>
    actionsOf((sets.find((set) => set.key === role)?.grants ?? []) as PermissionGrant[], 'inspectionOrders');
  expect(actions('production')).toEqual(['view']);
  expect(actions('warehouse')).toEqual(['fqcReceiveView', 'receiveView']);
  for (const role of ['purchase', 'finance', 'sales', 'quality_inspector', 'quality_manager']) {
    expect(actions(role), `${role} 不该拿 fqcReceiveView`).not.toContain('fqcReceiveView');
  }
  // R-117：oqcWaive 是 root 直通的窄动作，不写进任何权限集；逐集钉一遍。
  expect(
    sets
      .filter((set) => actionsOf(set.grants as PermissionGrant[], 'inspectionOrders').includes('oqcWaive'))
      .map((set) => set.key),
    'oqcWaive 只给 root 直通，不该出现在任何权限集里',
  ).toEqual([]);
  expect(
    authz.ui.placementOf({ type: 'composite', id: 'inspectionOrders' }),
  ).toBeUndefined();
});

test('端点反向断言：无授权先 403，仓管只有窄读，车间只读不能建', async ({
  testApp, app, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await seedOrder(connection, 'ipqc');
  const purchase = await makeRoleUser(admin, testApp, 'fqcauthpur', 'purchase');
  const warehouse = await makeRoleUser(admin, testApp, 'fqcauthwh', 'warehouse');
  const production = await makeRoleUser(admin, testApp, 'fqcauthprod', 'production');
  const finance = await makeRoleUser(admin, testApp, 'fqcauthfin', 'finance');
  const inspector = await makeRoleUser(admin, testApp, 'fqcauthins', 'quality_inspector');

  const forbidden: [TestSession, string, RequestInit][] = [
    [purchase, '/inspections', write({})],
    [purchase, `/inspections/${id}/complete`, write()],
    [warehouse, '/inspections', write({})],
    [warehouse, `/inspections/${id}`, { method: 'GET' }],
    [warehouse, `/inspections/${id}/complete`, write()],
    [production, '/inspections', write({})],
    [production, `/inspections/${id}/complete`, write()],
    [finance, '/inspections/receivable-for-production', { method: 'GET' }],
    [purchase, '/inspections/receivable-for-production', { method: 'GET' }],
  ];
  for (const [session, path, init] of forbidden) {
    const response = await session.fetch(path, init);
    expect(response.status, `${path} 应当 403`).toBe(403);
  }

  expect((await warehouse.fetch('/inspections/receivable-for-production')).status).toBe(200);
  expect((await production.fetch(`/inspections/${id}`)).status).toBe(200);
  expect((await inspector.fetch(`/inspections/${id}`)).status).toBe(200);
  expect((await purchase.fetch('/inspections')).status).toBe(200);
  expect((await admin.fetch('/inspections/receivable-for-production')).status).toBe(200);
  void app;
});

test('场景收窄：采购按 scene=ipqc 列表为空，取 IPQC 详情 404', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const ipqcId = await seedOrder(connection, 'ipqc');
  const purchase = await makeRoleUser(admin, testApp, 'fqcscope', 'purchase');

  const filtered = await purchase.fetch('/inspections?scene=ipqc');
  expect(filtered.status).toBe(200);
  expect((await jsonOf(filtered)).total).toBe(0);
  const all = await jsonOf(await purchase.fetch('/inspections'));
  expect((all.items as Row[]).some((row) => row.id === ipqcId)).toBe(false);
  const detail = await purchase.fetch(`/inspections/${ipqcId}`);
  expect(detail.status, 'IPQC 行对采购 404').toBe(404);
}, 30_000);
