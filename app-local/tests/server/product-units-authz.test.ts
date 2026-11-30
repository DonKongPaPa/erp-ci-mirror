// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { PermissionGrant } from '@nocobase/authorization/core';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, makeRoleUser, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-092 授权：四个动作逐角色收窄；先授权后读内容；追溯按单据读权限分段裁列，
 * 没有整项追溯读动作。人员只回标识与姓名，403 响应不带 items。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R092-pu-authz-123!';

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<TestSession> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的姓名', username,
    email: `${username.toLowerCase()}@example.test`, password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

const actionsOf = (
  grants: readonly PermissionGrant[],
  resourceId: string,
): readonly string[] =>
  grants
    .filter((grant) => grant.resource.type === 'composite' && grant.resource.id === resourceId)
    .flatMap((grant) => grant.actions.map((action) => action.action))
    .sort();

interface ClientConnection {
  client<T>(): Promise<T>;
}

async function insertUnit(connection: ClientConnection): Promise<string> {
  const code = `SN-${unique('R')}`;
  const knex = await connection.client<Knex>();
  const now = new Date().toISOString();
  await knex('product_units').insert({
    id: randomUUID(), unit_code: code, item_id: randomUUID(),
    work_order_id: randomUUID(), status: 'generated',
    created_by_id: 'r092-authz-test', created_at: now, updated_at: now,
  });
  return code;
}

test('R-092: productUnits 动作清单与逐角色授权，禁止角色一份都不拿', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const resource = authz.compositeResources.list().find((entry) => entry.name === 'productUnits');
  expect(resource?.actions.map((action) => action.name).sort())
    .toEqual(['generate', 'lookup', 'view', 'void']);

  const sets = await authz.permissionSets.list();
  const byRole = new Map(sets.map((set) => [set.key, set]));
  const actions = (role: string) =>
    actionsOf((byRole.get(role)?.grants ?? []) as PermissionGrant[], 'productUnits');
  expect(actions('planning')).toEqual(['generate', 'view', 'void']);
  expect(actions('warehouse')).toEqual(['generate', 'lookup', 'view', 'void']);
  expect(actions('production')).toEqual(['lookup']);
  for (const role of ['purchase', 'sales', 'finance', 'quality_inspector', 'quality_manager', 'staff']) {
    expect(actions(role), `${role} 不该拿到 productUnits`).toEqual([]);
  }
  for (const set of sets) {
    expect(actionsOf(set.grants as PermissionGrant[], 'productUnits')).not.toContain('delete');
  }
});

test('R-092: 禁止角色 403 且无 items；车间只读定位，仓管能生成', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const purchase = await makeUser(admin, testApp, 'r092azpurchase', 'purchase');
  const sales = await makeUser(admin, testApp, 'r092azsales', 'sales');
  const finance = await makeUser(admin, testApp, 'r092azfinance', 'finance');
  const shop = await makeUser(admin, testApp, 'r092azshop', 'production');
  const warehouse = await makeUser(admin, testApp, 'r092azwh', 'warehouse');
  const code = await insertUnit(connection);

  const forbidden: [TestSession, string, RequestInit][] = [
    [purchase, '/product-units', get()],
    [purchase, '/product-units/lookup?code=x', get()],
    [purchase, `/work-orders/${randomUUID()}/product-units`, write({ qty: 1 })],
    [sales, '/product-units', get()],
    [sales, `/product-units/${randomUUID()}/void`, write()],
    [finance, '/product-units', get()],
    [finance, '/product-units/lookup?code=x', get()],
    [shop, '/product-units', get()],
    [shop, `/work-orders/${randomUUID()}/product-units`, write({ qty: 1 })],
    [shop, `/product-units/${randomUUID()}/void`, write()],
  ];
  for (const [session, path, init] of forbidden) {
    const response = await session.fetch(path, init);
    expect(response.status, `${path} 应当 403`).toBe(403);
    expect(Object.prototype.hasOwnProperty.call(await jsonOf(response), 'items'),
      `${path} 的 403 不该带 items`).toBe(false);
  }

  expect((await shop.fetch(`/product-units/lookup?code=${encodeURIComponent(code)}`, get())).status)
    .toBe(200);
  const whForbidden = await warehouse.fetch(`/product-units/lookup?code=${encodeURIComponent(code)}`, get());
  expect(whForbidden.status).toBe(200);
  // 仓管有 generate；工单不存在时是 404 而不是 403，证明确实通过了授权。
  const whGenerate = await warehouse.fetch(`/work-orders/${randomUUID()}/product-units`, write({ qty: 1 }));
  expect(whGenerate.status).toBe(404);
});

test('R-092: 追溯分段裁列；没有 workOrders.view 的会话 403 且无 items', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const code = await insertUnit(connection);

  const orderOnly = await makeRoleUser(admin, testApp, 'r092traceorder', [
    { resource: { type: 'composite', id: 'workOrders' }, actions: [{ action: 'view' }] },
  ]);
  const trace = await orderOnly.session.fetch(`/product-units/${encodeURIComponent(code)}/trace`, get());
  expect(trace.status, `追溯失败：${await trace.clone().text()}`).toBe(200);
  const body = await jsonOf(trace);
  expect(Object.keys(body).sort()).toEqual(['unitCode', 'workOrder']);
  expect(Object.prototype.hasOwnProperty.call(body, 'reports')).toBe(false);
  expect(Object.prototype.hasOwnProperty.call(body, 'batches')).toBe(false);
  expect(Object.prototype.hasOwnProperty.call(body, 'receipt')).toBe(false);

  const reportOnly = await makeRoleUser(admin, testApp, 'r092tracereport', [
    { resource: { type: 'composite', id: 'workReports' }, actions: [{ action: 'view' }] },
  ]);
  const denied = await reportOnly.session.fetch(`/product-units/${encodeURIComponent(code)}/trace`, get());
  expect(denied.status).toBe(403);
  expect(Object.prototype.hasOwnProperty.call(await jsonOf(denied), 'items')).toBe(false);
});

test('R-006: 反查端点要同时有 workOrders.view 与 inventory.stockView，缺一项 403 且无 items', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const both = await makeRoleUser(admin, testApp, 'r006azboth', [
    { resource: { type: 'composite', id: 'workOrders' }, actions: [{ action: 'view' }] },
    { resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'stockView' }] },
  ]);
  const orderOnly = await makeRoleUser(admin, testApp, 'r006azorder', [
    { resource: { type: 'composite', id: 'workOrders' }, actions: [{ action: 'view' }] },
  ]);
  const stockOnly = await makeRoleUser(admin, testApp, 'r006azstock', [
    { resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'stockView' }] },
  ]);
  const neither = await makeRoleUser(admin, testApp, 'r006aznone', [
    { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] },
  ]);
  const query = `itemId=${randomUUID()}&batchNo=CL-R006-AUTHZ&page=1&pageSize=20`;
  const ok = await both.session.fetch(`/product-units/trace-by-batch?${query}`, get());
  expect(ok.status, `同时持两项读动作应当 200：${await ok.clone().text()}`).toBe(200);
  const body = await jsonOf(ok);
  expect(Object.keys(body).sort()).toEqual(['items', 'page', 'pageSize', 'total']);
  expect(body.items).toEqual([]);
  expect(body.total).toBe(0);

  const deniedSessions: readonly [string, TestSession][] = [
    ['缺 inventory.stockView', orderOnly.session],
    ['缺 workOrders.view', stockOnly.session],
    ['两项都没有', neither.session],
  ];
  for (const [label, session] of deniedSessions) {
    const response = await session.fetch(`/product-units/trace-by-batch?${query}`, get());
    expect(response.status, `${label} 应当 403`).toBe(403);
    const denied = await jsonOf(response);
    expect(denied.error?.reason).toBe('TRACE_FORBIDDEN');
    expect(Object.prototype.hasOwnProperty.call(denied, 'items')).toBe(false);
  }
  // 授权先于参数校验：无权限加坏参数仍然 403，不借 400 泄露接口形状。
  const bad = await orderOnly.session.fetch('/product-units/trace-by-batch?page=abc', get());
  expect(bad.status).toBe(403);
});
