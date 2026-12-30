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

import { createAppTest } from '../helpers/test-app.js';
import { createEmployee, get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-023 W3-3/W3-4 授权：三份资源只声明写死动作；授权逐角色收窄；
 * 端点先授权后读内容，禁止角色 403 且响应没有 items；人员只回标识与姓名。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const PASSWORD = 'R023-wo-authz-123!';

async function makeUser(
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

const actionsOf = (
  grants: readonly PermissionGrant[],
  resourceId: string,
): readonly string[] =>
  grants
    .filter((grant) => grant.resource.type === 'composite' && grant.resource.id === resourceId)
    .flatMap((grant) => grant.actions.map((action) => action.action))
    .sort();

test('R-023 W3-3/4: 三个资源的动作与六角色授权逐条在，禁止的逐条不在', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const byResource = (name: string) =>
    authz.compositeResources.list().find((entry) => entry.name === name)
      ?.actions.map((action) => action.name).sort();
  expect(byResource('internalProductionOrders')).toEqual(['complete', 'create', 'issue', 'update', 'view']);
  // R-020 复刻波 3：工单上追加了仓管用的窄读动作；R-099 设计更正追加一步完工检验并入库窄动作。
  expect(byResource('workOrders')).toEqual([
    'create', 'fqcAndReceive', 'operate', 'receiptView', 'view',
  ]);
  expect(byResource('workReports')).toEqual(['create', 'post', 'view']);

  const sets = await authz.permissionSets.list();
  const byRole = new Map(sets.map((set) => [set.key, set]));
  const actions = (role: string, resourceId: string) =>
    actionsOf((byRole.get(role)?.grants ?? []) as PermissionGrant[], resourceId);

  expect(actions('planning', 'internalProductionOrders')).toEqual(['complete', 'create', 'issue', 'update', 'view']);
  expect(actions('planning', 'workOrders')).toEqual(['create', 'view']);
  expect(actions('production', 'workOrders')).toEqual(['operate', 'view']);
  expect(actions('production', 'workReports')).toEqual(['create', 'post', 'view']);
  // R-020 复刻波 3：仓管另拿 workOrders.receiptView 窄读；R-099 设计更正：仓管再拿一步完工检验并入库的窄动作。
  expect(actions('warehouse', 'workOrders')).toEqual([
    'fqcAndReceive', 'receiptView', 'view',
  ]);
  expect(actions('craft', 'workOrders')).toEqual(['view']);
  expect(actions('quality_inspector', 'workOrders')).toEqual(['view']);
  for (const role of [
    'planning', 'production', 'craft', 'quality_inspector', 'quality_manager',
    'purchase', 'sales', 'staff', 'dept_manager',
  ]) {
    expect(actions(role, 'workOrders'), `${role} 不该拿到 workOrders.fqcAndReceive`)
      .not.toContain('fqcAndReceive');
  }
  expect(actions('quality_inspector', 'workReports')).toEqual(['view']);
  expect(actions('quality_manager', 'workReports')).toEqual(['view']);
  for (const role of ['purchase', 'sales', 'staff', 'dept_manager']) {
    for (const resource of ['internalProductionOrders', 'workOrders', 'workReports']) {
      expect(actions(role, resource), `${role} 不该拿到 ${resource}`).toEqual([]);
    }
  }
  for (const set of sets) {
    expect(actionsOf(set.grants as PermissionGrant[], 'workReports'),
      `${set.key} 不该拿到撤销/改数`).not.toContain('delete');
  }
});

test('R-023 W3-3/4: 禁止角色 403 且无 items；车间不能建工单、质量不能写报工', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const purchase = await makeUser(admin, testApp, 'r023purchase', 'purchase');
  const sales = await makeUser(admin, testApp, 'r023sales', 'sales');
  const warehouse = await makeUser(admin, testApp, 'r023warehouse', 'warehouse');
  const quality = await makeUser(admin, testApp, 'r023quality', 'quality_inspector');
  const shop = await makeUser(admin, testApp, 'r023shop', 'production');
  const productId = randomUUID();

  const forbidden: [TestSession, string, RequestInit][] = [
    [purchase, '/internal-production-orders', get()],
    [purchase, '/work-orders', get()],
    [purchase, '/work-reports', get()],
    [sales, '/internal-production-orders', get()],
    [sales, '/work-orders', get()],
    [sales, '/work-reports', get()],
    [warehouse, '/work-orders', write({ productId, planQty: 1 })],
    [warehouse, '/work-reports', write({
      workOrderOperationId: randomUUID(), shiftId: 'x', employeeUserId: randomUUID(),
      goodQty: 1, badQty: 0,
    })],
    [quality, '/work-reports', write({
      workOrderOperationId: randomUUID(), shiftId: 'x', employeeUserId: randomUUID(),
      goodQty: 1, badQty: 0,
    })],
    [quality, '/internal-production-orders/:id/issue', write()],
    [shop, '/work-orders', write({ productId, planQty: 1 })],
    [shop, '/work-centers', write({ code: unique('WC'), name: '车间不该建' })],
    [shop, '/operation-prices', write({ itemId: randomUUID(), operationId: randomUUID() })],
  ];
  for (const [session, path, init] of forbidden) {
    const response = await session.fetch(path, init);
    expect(response.status, `${String(init.method ?? 'GET')} ${path} 应当 403`).toBe(403);
    expect(Object.prototype.hasOwnProperty.call(await jsonOf(response), 'items'),
      `${path} 的 403 不该带 items`).toBe(false);
  }

  // 只读角色拿到 200；车间看不到工价键。
  expect((await warehouse.fetch('/work-orders', get())).status).toBe(200);
  expect((await quality.fetch('/work-reports', get())).status).toBe(200);
  expect((await shop.fetch('/work-reports', get())).status).toBe(200);
  const prices = await jsonOf(await shop.fetch('/operation-prices', get()));
  expect(Object.prototype.hasOwnProperty.call((prices.items as Row[])[0] ?? {}, 'unitPrice'))
    .toBe(false);
});

test('R-023 W3-4: 没有 priceView 的会话在报工详情里也拿不到工价键', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  // 报工人取会话身份：这里自己建用户以拿到 id，再用同一 id 建在职员工。
  const shopUsername = unique('r023shopreport');
  const shopUser = await admin.fetch('/users', write({
    name: '编造的姓名',
    username: shopUsername,
    email: `${shopUsername.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: ['production'] },
  }));
  expect(shopUser.status, `建用户失败：${await shopUser.clone().text()}`).toBe(201);
  const shopBody = await jsonOf(shopUser);
  const shopUserId = String((shopBody.data as Row | undefined)?.id ?? shopBody.id ?? '');
  expect(shopUserId, '建用户响应应当带 id').not.toBe('');
  const shop = await signIn(testApp, { username: shopUsername, password: PASSWORD });
  const productId = randomUUID();
  const operationId = randomUUID();
  await connection.query.insertInto('boms').values({
    id: randomUUID(), docNo: `BOM-${unique('R')}`, version: '1.0', productId,
    isDefault: false, effectiveFrom: '2026-01-01', effectiveTo: null, status: 'active',
    remark: '', createdById: 'r023-wo-authz-test',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }).execute();
  const created = await admin.fetch('/work-orders', write({ productId, planQty: 10 }));
  expect(created.status, `建工单失败：${await created.clone().text()}`).toBe(201);
  const workOrderId = String((await jsonOf(created)).id);
  expect((await shop.fetch(`/work-orders/${workOrderId}/online`, write())).status).toBe(200);

  const employeeUserId = shopUserId;
  await createEmployee(connection, employeeUserId);
  const shiftId = `shift-${randomUUID().slice(0, 8)}`;
  await connection.query.insertInto('shifts').values({
    id: shiftId, title: '编造的班次', startMinute: 480, endMinute: 1080,
    active: true, sortOrder: 0, createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  await connection.query.insertInto('work_order_operations').values({
    id: operationId, workOrderId, operationId: randomUUID(), stepNo: 1, planQty: 10,
    status: 'online',
  }).execute();
  const report = await shop.fetch('/work-reports', write({
    workOrderOperationId: operationId, shiftId, employeeUserId,
    goodQty: 10, badQty: 0,
  }));
  expect(report.status, `建报工失败：${await report.clone().text()}`).toBe(201);
  const reportId = String((await jsonOf(report)).id);
  const detail = await jsonOf(await shop.fetch(`/work-reports/${reportId}`, get()));
  expect(Object.prototype.hasOwnProperty.call(detail, 'unitPrice')).toBe(false);
  expect(detail.employee).toEqual({ userId: employeeUserId, name: '编造的姓名' });
  expect(Object.keys(detail.employee as Row).sort()).toEqual(['name', 'userId']);
});
