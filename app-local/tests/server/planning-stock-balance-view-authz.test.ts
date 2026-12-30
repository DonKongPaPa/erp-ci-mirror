// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken, type AppAuthorization } from '@nocobase/app-plugin-authorization';
import type { AuthorizationDecision, CompositeResourceConditions } from '@nocobase/authorization/core';
import type { QueryAdapter } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { upgradeR134StockBalanceView, type R134UpgradeServices } from '../../cli/authz/upgrade-r134-stock-balance-view.js';
import planningStockBalanceViewSeed, {
  persistPlanningStockBalanceViewGrants,
  planningStockBalanceViewGrant,
  planningStockBalanceViewGrants,
  planningStockBalanceViewPermissionSets,
} from '../../database/main/seeds/202612230001_seed_planning_stock_balance_view_grants.js';

/**
 * R-022 R022-02：计划角色只拿 `inventory.balanceView` 一个最窄库存只读动作，
 * 含义只有「读按物料汇总的现存量」（stock_balances 的 itemId / qty），
 * 不给仓库明细、批次、成本或库存流水；销售、采购、仓管的授权不变。
 */
// 升级命令/种子测试与既有升级命令同口径，单独放宽超时。
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R022-balance-view-123!';
interface JsonGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}
const parseGrants = (value: unknown): JsonGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as JsonGrant[];
const hasBalanceView = (grants: readonly JsonGrant[]): boolean =>
  grants.some(
    (grant) =>
      grant.resource.type === 'composite' &&
      grant.resource.id === 'inventory' &&
      grant.actions.some((action) => action.action === 'balanceView'),
  );
const countBalanceView = (grants: readonly JsonGrant[]): number =>
  grants
    .filter(
      (grant) =>
        grant.resource.type === 'composite' && grant.resource.id === 'inventory',
    )
    .flatMap((grant) => grant.actions)
    .filter((action) => action.action === 'balanceView').length;

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<{ session: TestSession; userId: string }> {
  const username = `r022bv${role}${randomUUID().replaceAll('-', '').slice(0, 6)}`.toLowerCase();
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
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [role] },
    }),
  });
  expect(created.status, `建 ${role} 账号失败：${await created.clone().text()}`).toBe(201);
  const body = (await created.json()) as { id?: string; data?: { id?: string } };
  const userId = String(body.data?.id ?? body.id ?? '');
  const authz = testApp.application.container.resolve(authorizationToken);
  // 用户创建可能附带基线 staff 指派；测试只看目标角色，去掉无关指派。
  for (const assignment of await authz.permissionSets.listAssignments('staff')) {
    if (assignment.subject.type === 'user' && assignment.subject.id === userId) {
      await authz.permissionSets.revoke(assignment.id);
    }
  }
  return { userId, session: await signIn(testApp, { username, password: PASSWORD }) };
}

const services = (app: {
  container: { resolve(token: typeof authorizationToken): AppAuthorization };
}): R134UpgradeServices => ({
  authorization: app.container.resolve(authorizationToken),
});

const can = (
  authz: AppAuthorization,
  userId: string,
  action: string,
): boolean =>
  authz.for({ principal: { type: 'user', id: userId } }).can({
    resource: { type: 'composite', id: 'inventory' },
    action,
  });

test('资源定义：inventory.balanceView 存在，只授 stockBalances 的 itemId/qty 读', async ({
  app, testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeRoleUser(admin, testApp, 'planning');
  const authz = app.container.resolve(authorizationToken);
  const action = authz.compositeResources.getAction('inventory', 'balanceView');
  expect(action, 'inventory.balanceView 应登记在资源定义里').toBeDefined();
  expect(action?.title).toEqual({
    key: 'authorization.inventory.actions.balanceView',
    ns: 'app-local',
  });
  expect(
    authz.compositeResources.list()
      .find((resource) => resource.name === 'inventory')
      ?.actions.map((entry) => entry.name),
    '新增动作不改原有动作清单',
  ).toEqual(expect.arrayContaining([
    'warehouseView', 'warehouseManage', 'stockView', 'stockWrite',
    'stockPost', 'stockVoid', 'costView', 'stockPriceView', 'balanceView',
  ]));

  // 动作声明只展开成 stockBalances 的 read，字段只有 itemId / qty（不含仓库、批次、成本）。
  expect(action?.grants).toEqual([
    {
      resource: { type: 'database.collection', id: 'stockBalances' },
      actions: [
        {
          action: 'read',
          policy: { type: 'database', fields: ['itemId', 'qty'] },
          scopeKey: 'stockBalances',
        },
      ],
    },
  ]);
  expect(
    JSON.stringify(action?.grants),
    '不带仓库、批次、成本列，也不带写动作',
  ).not.toMatch(/warehouseId|batchNo|openingCost|cost|"(create|update|delete)"/);

  const decision = (await authz
    .for({ principal: { type: 'user', id: planner.userId } })
    .authorize({
      resource: { type: 'composite', id: 'inventory' },
      action: 'balanceView',
    })) as AuthorizationDecision<CompositeResourceConditions>;
  expect(decision.effect, '计划持 balanceView 时动作放行').not.toBe('deny');
  expect(await can(authz, planner.userId, 'balanceView')).toBe(true);

  // 新动作不让计划打开库存页/流水/单据端点。
  for (const path of ['/stock/balances', '/stock/transactions', '/stock/detail', '/stock-docs']) {
    expect(
      (await planner.session.fetch(path, { method: 'GET' })).status,
      `计划不该因 balanceView 打开 ${path}`,
    ).toBe(403);
  }
});

test('新环境种子只给 planning balanceView，别的角色一份都没有', async ({
  app, testApp,
}) => {
  expect(planningStockBalanceViewSeed.name).toBe(
    '202612230001_seed_planning_stock_balance_view_grants',
  );
  expect(planningStockBalanceViewPermissionSets.map((set) => set.key)).toEqual([
    'planning',
  ]);
  expect(planningStockBalanceViewGrants).toEqual([planningStockBalanceViewGrant]);
  expect(planningStockBalanceViewGrant).toEqual({
    resource: { type: 'composite', id: 'inventory' },
    actions: [{ action: 'balanceView' }],
  });

  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const authz = app.container.resolve(authorizationToken);
  const sets = await authz.permissionSets.list();
  expect(
    sets
      .filter((set) => hasBalanceView(parseGrants(set.grants)))
      .map((set) => set.key)
      .sort(),
    'balanceView 只属于 planning',
  ).toEqual(['planning']);

  const planner = await makeRoleUser(admin, testApp, 'planning');
  expect(await can(authz, planner.userId, 'balanceView')).toBe(true);
  for (const role of [
    'sales', 'purchase', 'warehouse', 'staff', 'finance', 'production',
    'craft', 'quality_manager', 'quality_inspector', 'dept_manager', 'after_sales',
  ]) {
    if (!sets.some((set) => set.key === role)) continue;
    const user = await makeRoleUser(admin, testApp, role);
    expect(
      await can(authz, user.userId, 'balanceView'),
      `${role} 不该拿到 inventory.balanceView`,
    ).toBe(false);
  }

  // 种子已生效且幂等：重跑不写。
  expect(await persistPlanningStockBalanceViewGrants(testApp.connection.query)).toEqual({
    granted: [],
    skipped: ['planning'],
  });
});

test('种子幂等只看本条授权：planning 带着别的授权也照常补，已有本条就跳过', async () => {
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
  stored.set('planning', JSON.stringify([other]));
  expect(
    await persistPlanningStockBalanceViewGrants(query as unknown as QueryAdapter),
  ).toEqual({ granted: ['planning'], skipped: [] });
  expect(writes.map((write) => write.key)).toEqual(['planning']);
  expect(JSON.parse(writes[0]!.grants)).toEqual([other, planningStockBalanceViewGrant]);
  expect(
    await persistPlanningStockBalanceViewGrants(query as unknown as QueryAdapter),
  ).toEqual({ granted: [], skipped: ['planning'] });
  expect(writes).toHaveLength(1);

  // 缺 planning 角色时不建角色、不写库。
  stored.clear();
  expect(
    await persistPlanningStockBalanceViewGrants(query as unknown as QueryAdapter),
  ).toEqual({ granted: [], skipped: ['planning'] });
  expect(writes).toHaveLength(1);
});

test('升级命令：只给 planning 补 balanceView，别的角色逐条不变，重跑不写', async ({
  app, testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeRoleUser(admin, testApp, 'planning');
  const authz = app.container.resolve(authorizationToken);
  const beforeAll = new Map(
    (await authz.permissionSets.list()).map((set) => [
      set.key,
      JSON.stringify({ revision: set.revision, title: set.title, grants: set.grants }),
    ]),
  );
  // 造升级前的环境：从 planning 去掉 balanceView。
  const planning = await authz.permissionSets.get('planning');
  const stripped = parseGrants(planning!.grants).flatMap((grant) => {
    const actions = grant.actions.filter(
      (action) => !(grant.resource.id === 'inventory' && action.action === 'balanceView'),
    );
    return actions.length === 0 ? [] : [{ ...grant, actions }];
  });
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(stripped) })
    .where('key', '=', 'planning')
    .execute();
  expect(await can(authz, planner.userId, 'balanceView')).toBe(false);
  const strippedOthers = new Map(
    (await authz.permissionSets.list())
      .filter((set) => set.key !== 'planning')
      .map((set) => [
        set.key,
        JSON.stringify({ revision: set.revision, title: set.title, grants: set.grants }),
      ]),
  );

  const logs: string[] = [];
  const first = await upgradeR134StockBalanceView(services(app), {
    info: (line) => logs.push(line),
  });
  expect(first).toEqual({
    targets: ['planning'],
    changed: ['planning'],
    unchanged: [],
    missing: [],
    invalid: [],
  });
  expect(await can(authz, planner.userId, 'balanceView')).toBe(true);
  const planningAfter = (await authz.permissionSets.get('planning'))!;
  expect(countBalanceView(parseGrants(planningAfter.grants))).toBe(1);
  expect(planningAfter.revision).not.toBe(planning!.revision);
  // 原有授权保留且不重排（删掉后剩下的原样在前，新授权追加在后）。
  expect(parseGrants(planningAfter.grants).slice(0, stripped.length)).toEqual(stripped);
  for (const set of await authz.permissionSets.list()) {
    if (set.key === 'planning') continue;
    expect(
      JSON.stringify({ revision: set.revision, title: set.title, grants: set.grants }),
      `${set.key} 不该被动`,
    ).toBe(strippedOthers.get(set.key));
  }
  expect(beforeAll.size).toBeGreaterThan(0);

  const revision = planningAfter.revision;
  const second = await upgradeR134StockBalanceView(services(app), {
    info: (line) => logs.push(line),
  });
  expect(second).toEqual({
    targets: ['planning'],
    changed: [],
    unchanged: ['planning'],
    missing: [],
    invalid: [],
  });
  expect((await authz.permissionSets.get('planning'))!.revision).toBe(revision);
  expect(logs.some((line) => line.includes('[r134]'))).toBe(true);
});

test('升级命令声明与种子一致，命令已注册在 authz 主题下', async () => {
  const { default: AuthzUpgradeR134StockBalanceView } = await import(
    '../../cli/authz/upgrade-r134-stock-balance-view.js'
  );
  expect(AuthzUpgradeR134StockBalanceView.summary).toContain('planning');
  expect(AuthzUpgradeR134StockBalanceView.description).toContain('inventory.balanceView');
  expect(AuthzUpgradeR134StockBalanceView.description).toContain('planning');
  expect(AuthzUpgradeR134StockBalanceView.description).toContain('Idempotent');
});
