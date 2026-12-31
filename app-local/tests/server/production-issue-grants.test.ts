// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken, type AppAuthorization } from '@nocobase/app-plugin-authorization';
import type { QueryAdapter } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createEmployee, get, jsonOf, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import productionIssueGrantsSeed, {
  persistProductionIssueGrants,
  productionIssueGrantPermissionSets,
  warehouseIssueViewGrant,
  inventoryWarehouseViewGrant,
  bomExplodeGrant,
} from '../../database/main/seeds/202612310001_seed_production_issue_grants.js';

/**
 * R-155 S3：领料走通补的三处最窄授权。
 * - warehouse 补 productionIssues.view（列表 / 详情 / 页面进入）；
 * - production 与 planning 补 inventory.warehouseView（选仓库）与 boms.explode（算计划消耗量）。
 * 只补这三个动作，别的角色与别的动作逐条不变；先授权后读内容。
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const PASSWORD = 'R155-s3-grants-123!';

interface JsonGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}
const parseGrants = (value: unknown): JsonGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as JsonGrant[];
const actionsOf = (grants: readonly JsonGrant[], resourceId: string): string[] =>
  grants
    .filter((grant) => grant.resource.type === 'composite' && grant.resource.id === resourceId)
    .flatMap((grant) => grant.actions.map((action) => action.action))
    .sort();

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<{ session: TestSession; userId: string }> {
  const username = `r155${role}${randomUUID().replaceAll('-', '').slice(0, 6)}`.toLowerCase();
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建 ${role} 账号失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  const userId = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  const authz = testApp.application.container.resolve(authorizationToken);
  // 用户创建可能附带基线 staff 指派；测试只看目标角色，去掉无关指派。
  for (const assignment of await authz.permissionSets.listAssignments('staff')) {
    if (assignment.subject.type === 'user' && assignment.subject.id === userId) {
      await authz.permissionSets.revoke(assignment.id);
    }
  }
  return { userId, session: await signIn(testApp, { username, password: PASSWORD }) };
}

const can = (
  authz: AppAuthorization,
  userId: string,
  resource: string,
  action: string,
): boolean =>
  authz.for({ principal: { type: 'user', id: userId } }).can({
    resource: { type: 'composite', id: resource },
    action,
  });

async function fixture(
  testApp: Parameters<typeof signIn>[0],
  connection: Parameters<typeof createEmployee>[0],
): Promise<{
  admin: TestSession;
  productId: string;
  materialId: string;
  workOrderId: string;
  warehouseId: string;
  issueId: string;
}> {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = await createItem(connection);
  const materialId = await createItem(connection);
  const bomId = randomUUID();
  await connection.query.insertInto('boms').values({
    id: bomId, docNo: `BOM-${unique('R')}`, version: '1.0', productId,
    isDefault: true, effectiveFrom: '2026-01-01', effectiveTo: null,
    status: 'active', remark: '', createdById: 'r155-s3-grants-test',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }).execute();
  await connection.query.insertInto('bomLines').values({
    id: randomUUID(), bomId, lineNo: 1, itemId: materialId, qty: 10,
    lossRate: 0, childBomId: null, note: null,
  }).execute();
  const departmentId = randomUUID();
  await connection.query.insertInto('departments').values({
    id: departmentId, title: '编造的生产部门', active: true, sortOrder: 0,
    createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const internal = await admin.fetch('/internal-production-orders', write({
    productionDepartmentId: departmentId, productionUserId,
    lines: [{ section: 'product', itemId: productId, plannedQty: 100 }],
  }));
  expect(internal.status).toBe(201);
  const issued = await admin.fetch(
    `/internal-production-orders/${String((await jsonOf(internal)).id)}/issue`, write(),
  );
  const workOrderId = ((await jsonOf(issued)).workOrderIds as string[])[0]!;
  // R-155 S2 起 0 工序工单不能上线，夹具先补一道工序再上线。
  await connection.query.insertInto('work_order_operations').values({
    id: randomUUID(), workOrderId, operationId: randomUUID(), stepNo: 0, planQty: 100,
    status: 'issued',
  }).execute();
  expect((await admin.fetch(`/work-orders/${workOrderId}/online`, write())).status).toBe(200);
  const warehouse = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '编造的领料仓',
  }));
  expect(warehouse.status).toBe(201);
  const warehouseId = String((await jsonOf(warehouse)).id);
  const issue = await admin.fetch('/production-issues', write({
    workOrderId, warehouseId, lines: [{ itemId: materialId, qty: 5 }],
  }));
  expect(issue.status, `建领料单失败：${await issue.clone().text()}`).toBe(201);
  return {
    admin, productId, materialId, workOrderId, warehouseId,
    issueId: String((await jsonOf(issue)).id),
  };
}

test('R-155 S3：新种子只声明三条最窄授权，角色与动作与任务书一致', () => {
  expect(productionIssueGrantsSeed.name).toBe('202612310001_seed_production_issue_grants');
  expect(typeof productionIssueGrantsSeed.run).toBe('function');
  expect(productionIssueGrantPermissionSets.map((set) => set.key)).toEqual([
    'warehouse', 'production', 'planning',
  ]);
  const of = (key: string) => {
    const set = productionIssueGrantPermissionSets.find((entry) => entry.key === key);
    return (parseGrants(set?.grants ?? [])).map((grant) => ({
      id: grant.resource.id,
      actions: grant.actions.map((action) => action.action).sort(),
    }));
  };
  expect(of('warehouse')).toEqual([{ id: 'productionIssues', actions: ['view'] }]);
  expect(of('production')).toEqual([
    { id: 'inventory', actions: ['warehouseView'] },
    { id: 'boms', actions: ['explode'] },
  ]);
  expect(of('planning')).toEqual([
    { id: 'inventory', actions: ['warehouseView'] },
    { id: 'boms', actions: ['explode'] },
  ]);
  expect(warehouseIssueViewGrant).toEqual({
    resource: { type: 'composite', id: 'productionIssues' },
    actions: [{ action: 'view' }],
  });
  expect(inventoryWarehouseViewGrant).toEqual({
    resource: { type: 'composite', id: 'inventory' },
    actions: [{ action: 'warehouseView' }],
  });
  expect(bomExplodeGrant).toEqual({
    resource: { type: 'composite', id: 'boms' },
    actions: [{ action: 'explode' }],
  });
});

test('R-155 S3：全新库上仓管能看领料单，production 与 planning 能选仓库和展开 BOM；别的动作不变', async ({
  app, testApp, connection,
}) => {
  const { admin, productId, issueId } = await fixture(testApp, connection);
  const authz = app.container.resolve(authorizationToken);

  const sets = await authz.permissionSets.list();
  const grantsOf = (key: string): JsonGrant[] => parseGrants(
    sets.find((set) => set.key === key)?.grants ?? [],
  );
  // 仓管只多 productionIssues.view：原有 post / void 保留，create / update 仍没有。
  expect(actionsOf(grantsOf('warehouse'), 'productionIssues')).toEqual([
    'post', 'view', 'void',
  ]);
  // production 只多 warehouseView 与 explode；planning 原有 balanceView 与 022 的 explode 照旧，
  // 不重复写 explode（只新增 warehouseView）。
  expect(actionsOf(grantsOf('production'), 'inventory')).toEqual(['warehouseView']);
  expect(actionsOf(grantsOf('production'), 'boms')).toEqual(['explode']);
  expect(actionsOf(grantsOf('planning'), 'inventory')).toEqual(['balanceView', 'warehouseView']);
  expect(actionsOf(grantsOf('planning'), 'boms')).toEqual(['explode', 'view']);

  const store = await makeUser(admin, testApp, 'warehouse');
  const shop = await makeUser(admin, testApp, 'production');
  const planner = await makeUser(admin, testApp, 'planning');

  // 仓管能进列表与详情（页面与端点按 productionIssues.view 把关）。
  expect((await store.session.fetch('/production-issues', get())).status).toBe(200);
  expect((await store.session.fetch(`/production-issues/${issueId}`, get())).status).toBe(200);
  // 仓管仍不能新建领料单（create 不在本片授权里）。
  expect((await store.session.fetch('/production-issues', write({
    workOrderId: 'unused', warehouseId: 'unused', lines: [{ itemId: 'unused', qty: 1 }],
  }))).status).toBe(403);

  // production 与 planning 能展开 BOM、能选仓库（领料表单的两个依赖）。
  const explodePath = `/boms/explode?productId=${productId}&asOf=2026-03-01&levels=1`;
  for (const [label, session] of [['production', shop.session], ['planning', planner.session]] as const) {
    const exploded = await session.fetch(explodePath, get());
    expect(exploded.status, `${label} 应能展开 BOM：${await exploded.clone().text()}`).toBe(200);
    expect((await session.fetch('/warehouses', get())).status, `${label} 应能读仓库下拉`).toBe(200);
    // 两个角色仍不能过账领料单。
    expect(
      (await session.fetch(`/production-issues/${issueId}/post`, write())).status,
      `${label} 不该拿到领料过账`,
    ).toBe(403);
  }
  // production 没拿到 warehouseManage：建仓仍被拒。
  expect((await shop.session.fetch('/warehouses', write({
    code: unique('WH'), name: '车间不该建仓',
  }))).status).toBe(403);

  // 别的角色没有拿到这两条新授权（craft 在 022 起本就持有 boms.explode，不在本片范围）。
  expect(await can(authz, planner.userId, 'inventory', 'stockView')).toBe(false);
  expect(await can(authz, shop.userId, 'inventory', 'stockView')).toBe(false);
  for (const role of ['finance', 'quality_inspector', 'quality_manager', 'craft', 'dept_manager', 'after_sales']) {
    if (!sets.some((set) => set.key === role)) continue;
    const user = await makeUser(admin, testApp, role);
    expect(
      await can(authz, user.userId, 'inventory', 'warehouseView'),
      `${role} 不该拿到 inventory.warehouseView`,
    ).toBe(false);
  }
  for (const role of ['finance', 'quality_inspector', 'quality_manager', 'dept_manager', 'after_sales', 'sales', 'purchase']) {
    if (!sets.some((set) => set.key === role)) continue;
    const user = await makeUser(admin, testApp, role);
    expect(
      await can(authz, user.userId, 'boms', 'explode'),
      `${role} 不该拿到 boms.explode`,
    ).toBe(false);
  }
});

test('R-155 S3：种子幂等只看本条授权；重跑不写，缺角色不建角色', async ({
  connection,
}) => {
  expect(await persistProductionIssueGrants(connection.query)).toEqual({
    granted: [], skipped: ['warehouse', 'production', 'planning'],
  });
});

test('R-155 S3：已有其他授权的角色照常补，已有本条就跳过（假查询）', async () => {
  const stored = new Map<string, string>();
  const writes: { key: string; grants: string }[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: (value: { grants: string }) => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            writes.push({ key, grants: value.grants });
            stored.set(key, value.grants);
          },
        }),
      }),
    }),
  };
  const other = {
    resource: { type: 'composite', id: 'salesOrders' },
    actions: [{ action: 'ledgerView' }],
  };
  // planning 已有其他授权与 boms.explode：只补 inventory.warehouseView，不重复写 boms。
  stored.set('planning', JSON.stringify([
    other,
    { resource: { type: 'composite', id: 'boms' }, actions: [{ action: 'view' }, { action: 'explode' }] },
  ]));
  const first = await persistProductionIssueGrants(query as unknown as QueryAdapter);
  expect(first.granted).toEqual(['planning']);
  expect(first.skipped).toEqual(['warehouse', 'production']);
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0]!.grants)).toEqual([
    other,
    { resource: { type: 'composite', id: 'boms' }, actions: [{ action: 'view' }, { action: 'explode' }] },
    inventoryWarehouseViewGrant,
  ]);

  // 再跑一次不写；warehouse / production 仍缺角色时保持跳过。
  expect(await persistProductionIssueGrants(query as unknown as QueryAdapter)).toEqual({
    granted: [], skipped: ['warehouse', 'production', 'planning'],
  });
  expect(writes).toHaveLength(1);
});
