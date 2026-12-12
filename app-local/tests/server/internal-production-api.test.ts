// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import { expect } from 'vitest';

import {
  upgradeR023InternalComplete,
  type R023InternalCompleteUpgradeServices,
} from '../../cli/authz/upgrade-r023-internal-complete.js';
import {
  INTERNAL_COMPLETE_ROLES,
  persistInternalCompleteGrants,
} from '../../database/main/seeds/202612010022_seed_internal_production_complete_grant.js';
import { createAppTest } from '../helpers/test-app.js';
import { createEmployee, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-023 复刻补齐（第三批）RS-MFG-015：内部生产单「生产完成」。
 * 只允许 issued；其下工单必须全部 completed，否则 422 INTERNAL_ORDER_NOT_COMPLETED；
 * 动作码独立于 issue，种子与升级命令只给能下达的两个角色补 complete。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const PASSWORD = 'R023-internal-api-123!';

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

async function seedBom(
  connection: { query: { insertInto(table: string): { values(value: Row): { execute(): Promise<unknown> } } } },
  productId: string,
): Promise<void> {
  await connection.query.insertInto('boms').values({
    id: randomUUID(),
    docNo: `BOM-${unique('R')}`,
    version: '1.0',
    productId,
    isDefault: false,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    status: 'active',
    remark: '',
    createdById: 'r023-internal-test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
}

async function seedRoute(
  connection: { query: { insertInto(table: string): { values(value: Row): { execute(): Promise<unknown> } } } },
  productId: string,
  operationIds: readonly string[],
): Promise<void> {
  const routeId = randomUUID();
  await connection.query.insertInto('process_routes').values({
    id: routeId,
    docNo: `GY-${unique('R')}`,
    name: '编造的工艺路线',
    productId,
    active: true,
    createdById: 'r023-internal-test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
  for (const [index, operationId] of operationIds.entries()) {
    await connection.query.insertInto('process_route_steps').values({
      id: randomUUID(), routeId, operationId, stepNo: index + 1, note: null,
    }).execute();
  }
}

async function seedDepartment(
  connection: { query: { insertInto(table: string): { values(value: Row): { execute(): Promise<unknown> } } } },
): Promise<string> {
  const id = randomUUID();
  await connection.query.insertInto('departments').values({
    id,
    title: '编造的生产部门',
    active: true,
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  }).execute();
  return id;
}

const services = (
  app: { container: { resolve(token: typeof authorizationToken): AppAuthorization } },
): R023InternalCompleteUpgradeServices => ({
  authorization: app.container.resolve(authorizationToken),
});

type JsonGrant = {
  resource: { type: string; id: string };
  actions: { action: string }[];
};
const grantsOf = (set: { grants: unknown }): JsonGrant[] =>
  JSON.parse(JSON.stringify(set.grants)) as JsonGrant[];
/** 同一资源可能有多条 grant，动作要合起来看。 */
const actionsOf = (set: { grants: unknown }, resourceId: string): string[] =>
  grantsOf(set)
    .filter((entry) => entry.resource.id === resourceId)
    .flatMap((entry) => entry.actions.map((action) => action.action));

test('RS-MFG-015: 只允许 issued，且其下工单全部 completed 才能生产完成', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeRoleUser(admin, testApp, 'r023completeplan', 'planning');
  const shop = await makeRoleUser(admin, testApp, 'r023completeshop', 'production');
  const warehouse = await makeRoleUser(admin, testApp, 'r023completewh', 'warehouse');
  const departmentId = await seedDepartment(connection);
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const productId = randomUUID();
  const operationId = randomUUID();
  await seedRoute(connection, productId, [operationId]);
  await seedBom(connection, productId);

  const created = await planner.fetch('/internal-production-orders', write({
    demandDate: '2026-03-01',
    productionDepartmentId: departmentId,
    productionUserId,
    lines: [{ section: 'product', itemId: productId, plannedQty: 100, note: null }],
  }));
  expect(created.status, `建单失败：${await created.clone().text()}`).toBe(201);
  const order = await jsonOf(created);
  const orderId = String(order.id);

  // draft 不能完成。
  const draft = await planner.fetch(`/internal-production-orders/${orderId}/complete`, write());
  expect(draft.status).toBe(422);
  expect((await jsonOf(draft)).error?.reason).toBe('WO_STATE_INVALID');

  const issued = await planner.fetch(`/internal-production-orders/${orderId}/issue`, write());
  expect(issued.status, `下达失败：${await issued.clone().text()}`).toBe(200);
  const workOrderId = String(((await jsonOf(issued)).workOrderIds as string[])[0]);

  // 工单还没完成：422 INTERNAL_ORDER_NOT_COMPLETED，状态不动。
  const early = await planner.fetch(`/internal-production-orders/${orderId}/complete`, write());
  expect(early.status).toBe(422);
  expect((await jsonOf(early)).error?.reason).toBe('INTERNAL_ORDER_NOT_COMPLETED');

  // 把工单置为 completed（下达代建的单没有工序行，直接造已完工状态；
  // 工单自己的四态流转另有 work-orders-api 测试守住）。
  await connection.query
    .updateTable('workOrders')
    .set({ status: 'completed' })
    .where('id', '=', workOrderId)
    .execute();

  // 车间持 complete 动作。
  const done = await shop.fetch(`/internal-production-orders/${orderId}/complete`, write());
  expect(done.status, `生产完成失败：${await done.clone().text()}`).toBe(200);
  expect((await jsonOf(done)).status).toBe('completed');
  const stored = await connection.query
    .selectFrom('internalProductionOrders')
    .select(['status'])
    .where('id', '=', orderId)
    .executeTakeFirst();
  expect(stored?.status).toBe('completed');

  // 重复完成 422；仓管与质量没有 complete。
  const again = await planner.fetch(`/internal-production-orders/${orderId}/complete`, write());
  expect(again.status).toBe(422);
  expect((await jsonOf(again)).error?.reason).toBe('WO_STATE_INVALID');
  expect((await warehouse.fetch(`/internal-production-orders/${orderId}/complete`, write())).status)
    .toBe(403);

  const logs = await connection.query
    .selectFrom('operationLogs')
    .select(['action', 'docId', 'changeSummary'])
    .where('docType', '=', 'internalProductionOrders')
    .where('action', '=', 'complete')
    .execute();
  const completeLog = logs.find((entry) => String(entry.docId) === orderId);
  expect(completeLog, '生产完成应落一条操作记录').toBeDefined();
  expect(JSON.parse(String(completeLog!.changeSummary)).changed).toEqual(
    expect.arrayContaining([{ field: 'status', before: 'issued', after: 'completed' }]),
  );
}, 60_000);

test('RS-MFG-015: 种子只给 planning / production 补 complete；升级只补缺的动作，重跑不写', async ({
  app, connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  const sets = new Map((await authz.permissionSets.list()).map((set) => [set.key, set]));
  for (const role of INTERNAL_COMPLETE_ROLES) {
    expect(actionsOf(sets.get(role)!, 'internalProductionOrders')).toContain('complete');
  }
  const beforeStaff = sets.get('staff');
  // 全新库已跑过种子：重跑什么都不写。
  expect(await persistInternalCompleteGrants(connection.query)).toEqual({
    granted: [],
    skipped: [...INTERNAL_COMPLETE_ROLES],
    missing: [],
  });

  // 只从 planning 上摘掉 complete，别的动作保留。
  const stored = grantsOf(sets.get('planning')!);
  const trimmed = stored.map((grant) => ({
    ...grant,
    actions: grant.resource.id === 'internalProductionOrders'
      ? grant.actions.filter((entry) => entry.action !== 'complete')
      : grant.actions,
  }));
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(trimmed) })
    .where('key', '=', 'planning')
    .execute();
  const productionRevision = (await authz.permissionSets.get('production'))?.revision;

  const report = await upgradeR023InternalComplete(services(app), { info: () => {} });
  expect(report).toEqual({
    targets: [...INTERNAL_COMPLETE_ROLES],
    changed: ['planning'],
    unchanged: ['production'],
    missing: [],
    invalid: [],
  });
  expect(actionsOf((await authz.permissionSets.get('planning'))!, 'internalProductionOrders'))
    .toContain('complete');
  expect((await authz.permissionSets.get('production'))?.revision).toBe(productionRevision);
  expect((await authz.permissionSets.list()).find((set) => set.key === 'staff'))
    .toEqual(beforeStaff);

  const revision = (await authz.permissionSets.get('planning'))?.revision;
  const again = await upgradeR023InternalComplete(services(app), { info: () => {} });
  expect(again).toEqual({
    targets: [...INTERNAL_COMPLETE_ROLES],
    changed: [],
    unchanged: ['planning', 'production'],
    missing: [],
    invalid: [],
  });
  expect((await authz.permissionSets.get('planning'))?.revision).toBe(revision);
}, 60_000);

test('RS-MFG-015: 工单列表按 internalProductionOrderId 收窄其下工单', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const production = await makeRoleUser(admin, testApp, 'r023childwo', 'production');
  const now = new Date();
  const orderId = randomUUID();
  const otherId = randomUUID();
  for (const [id, internalId] of [
    [`wo-${orderId.slice(0, 8)}`, orderId],
    [`wo-${otherId.slice(0, 8)}`, otherId],
  ] as const) {
    await connection.query.insertInto('work_orders').values({
      id,
      docNo: `GD-${unique('R')}`,
      salesOrderId: null,
      internalProductionOrderId: internalId,
      productId: randomUUID(),
      demandDate: null,
      planQty: 10,
      lockedBomId: randomUUID(),
      lockedBomVersion: '1.0',
      priority: null,
      status: 'issued',
      remark: '',
      createdById: 'r023-internal-test',
      createdAt: now,
      updatedAt: now,
    }).execute();
  }
  const response = await production.fetch(
    `/work-orders?internalProductionOrderId=${orderId}&pageSize=100`,
    { method: 'GET' },
  );
  expect(response.status, `列工单失败：${await response.clone().text()}`).toBe(200);
  const rows = (await jsonOf(response)).items as Row[];
  expect(rows).toHaveLength(1);
  expect(rows[0]?.internalProductionOrderId).toBe(orderId);
});
