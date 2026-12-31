// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { AuthorizationSnapshot } from '@nocobase/app-plugin-authorization/client';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { upgradeR077PlanningBizDictShortage } from '../../cli/authz/upgrade-r077-planning-bizdict-shortage.js';
import planningBizDictShortageSeed, {
  planningBizDictShortageGrants,
  planningBizDictShortagePermissionSets,
  planningBizDictViewGrant,
  planningMaterialShortagesPageGrant,
  persistPlanningBizDictShortageGrants,
} from '../../database/main/seeds/202612200001_seed_planning_bizdict_shortage_grants.js';
import { createStandaloneServer } from '../../server/standalone.js';
import type { DatabaseConnection } from '@nocobase/db';

/**
 * 2026-12-20 流程体验官首轮试跑 A2-F04 / A2-F01：
 * planning 缺 `bizDict.view`，首页交付提醒、订单总台账项目筛选与请购表单项目下拉都读不到；
 * 缺料查询页路由要 `page:materialShortages:access`，种子此前只给了业务动作。
 * 这一片只给 planning 补这两条只读授权，不给库存页、库存流水、价格或成本权限。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PASSWORD = 'R077-planning-bizdict-shortage-123!';
const ORIGIN = 'http://localhost';

type Row = { [key: string]: unknown };
const unique = (prefix: string): string =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const write = (body: unknown = {}, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });

const bodyOf = async (response: Response): Promise<Row & { _text: string }> => {
  const text = await response.text();
  let parsed: Row;
  try {
    parsed = JSON.parse(text) as Row;
  } catch {
    parsed = { raw: text };
  }
  return { ...parsed, _text: text };
};

async function expectStatus(response: Response, status: number): Promise<Row> {
  const body = await bodyOf(response);
  expect(
    response.status,
    `期望 ${status}，实际 ${response.status}：${body._text}`,
  ).toBe(status);
  return body;
}

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<{ session: TestSession; userId: string }> {
  const username = unique(prefix).toLowerCase();
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [role] },
    })),
    201,
  );
  const userId = String(((created.data as Row | undefined)?.id ?? created.id ?? ''));
  expect(userId, '建用户响应应当带 id').not.toBe('');
  const authz = testApp.application.container.resolve(authorizationToken);
  // 用户创建时可能带基线 staff 指派；测试只保留目标角色，避免多出无关授权。
  for (const assignment of await authz.permissionSets.listAssignments('staff')) {
    if (assignment.subject.type === 'user' && assignment.subject.id === userId) {
      await authz.permissionSets.revoke(assignment.id);
    }
  }
  return {
    userId,
    session: await signIn(testApp, { username, password: PASSWORD }),
  };
}

async function createShortageFixture(admin: TestSession): Promise<{ queryId: string }> {
  const unitCode = unique('U');
  await expectStatus(
    await admin.fetch('/units', write({ code: unitCode, name: '单位' })),
    201,
  );
  const product = await expectStatus(
    await admin.fetch('/items', write({
      name: unique('成品'),
      itemType: 'product',
      unitCode,
    })),
    201,
  );
  const item = await expectStatus(
    await admin.fetch('/items', write({
      name: unique('配件'),
      itemType: 'material',
      unitCode,
    })),
    201,
  );
  await expectStatus(
    await admin.fetch('/boms', write({
      version: '1',
      productId: product.id,
      effectiveFrom: '2026-01-01',
      lines: [{ itemId: item.id, qty: 2 }],
    })),
    201,
  );
  const created = await expectStatus(
    await admin.fetch('/material-shortages', write({
      queryDate: '2026-12-20',
      products: [{ productId: product.id, sets: 1 }],
    })),
    201,
  );
  return { queryId: String(created.id) };
}

function snapshotCan(
  snapshot: AuthorizationSnapshot,
  type: string,
  id: string,
  action: string,
): boolean {
  return snapshot.permissions.some(
    (permission) =>
      permission.resource.type === type &&
      permission.resource.id === id &&
      permission.actions.includes(action),
  );
}

test('A2-F04: planning 能读业务字典只读端点与交付提醒设置', async ({
  app, testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const projectCode = unique('PRJ');
  await expectStatus(
    await admin.fetch('/biz-dict/entries', write({
      dictType: 'project',
      code: projectCode,
      name: '编造项目',
      description: '授权测试用',
    })),
    201,
  );
  const planner = await makeUser(admin, testApp, 'planning', 'planning');

  for (const path of [
    '/biz-dict/types',
    '/biz-dict/entries?dictType=project',
    '/settings/reminder-days',
  ]) {
    await expectStatus(await planner.session.fetch(path, get()), 200);
  }
  const entries = await expectStatus(
    await planner.session.fetch(
      `/biz-dict/entries?dictType=project&q=${encodeURIComponent(projectCode)}`,
      get(),
    ),
    200,
  );
  expect(
    ((entries.items as Row[] | undefined) ?? []).map((row) => String(row.code)),
    '计划应能从业务字典读到项目',
  ).toContain(projectCode);

  const permissions = await expectStatus(
    await planner.session.fetch('/authorization/permissions', get()),
    200,
  );
  const snapshot = permissions.data as AuthorizationSnapshot;
  expect(
    snapshotCan(snapshot, 'composite', 'bizDict', 'view'),
    '计划快照应含 bizDict.view',
  ).toBe(true);

  const authz = app.container.resolve(authorizationToken);
  const decision = await authz
    .for({ principal: { type: 'user', id: planner.userId } })
    .authorize({ resource: { type: 'composite', id: 'bizDict' }, action: 'view' });
  expect(['permit', 'conditional']).toContain(decision.effect);
}, TIMEOUT);

test('A2-F01: planning 拿到缺料查询页 access，列表端点回 200 且能看到查询记录', async ({
  app, testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fixture = await createShortageFixture(admin);
  const planner = await makeUser(admin, testApp, 'planning', 'planning');

  const permissions = await expectStatus(
    await planner.session.fetch('/authorization/permissions', get()),
    200,
  );
  const snapshot = permissions.data as AuthorizationSnapshot;
  expect(
    snapshotCan(snapshot, 'page', 'materialShortages', 'access'),
    '计划快照应含缺料查询页 access',
  ).toBe(true);

  const authz = app.container.resolve(authorizationToken);
  const decision = await authz
    .for({ principal: { type: 'user', id: planner.userId } })
    .authorize({
      resource: { type: 'page', id: 'materialShortages' },
      action: 'access',
    });
  expect(['permit', 'conditional']).toContain(decision.effect);

  const list = await expectStatus(
    await planner.session.fetch('/material-shortages', get()),
    200,
  );
  expect(
    ((list.items as Row[] | undefined) ?? []).map((row) => String(row.id)),
    '计划应能读到缺料查询列表',
  ).toContain(fixture.queryId);
}, TIMEOUT);

test('反向断言：planning 仍无库存页、库存读写与价格成本授权，stock/balances 仍 403', async ({
  app, testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'planning', 'planning');
  const keeper = await makeUser(admin, testApp, 'warehouse', 'warehouse');

  // 对照组：仓管读现存量是 200，证明反向断言不是端点本身坏了。
  await expectStatus(await keeper.session.fetch('/stock/balances', get()), 200);

  for (const path of ['/stock/balances', '/stock/transactions', '/stock/detail']) {
    await expectStatus(await planner.session.fetch(path, get()), 403);
  }

  const authz = app.container.resolve(authorizationToken);
  const principal = authz.for({ principal: { type: 'user', id: planner.userId } });
  const forbidden = [
    ['page', 'stock', 'access'],
    // R-155 S3：planning 为了领料表单的仓库下拉拿到 inventory.warehouseView（只读仓库列表），
    // 仍没有库存页、库存读写与成本价格授权；下面逐条保持不变。
    ['composite', 'inventory', 'stockView'],
    ['composite', 'inventory', 'stockWrite'],
    ['composite', 'inventory', 'stockPost'],
    ['composite', 'inventory', 'stockVoid'],
    ['composite', 'inventory', 'stockPriceView'],
    ['composite', 'inventory', 'costView'],
    ['composite', 'items', 'viewPurchasePrice'],
    ['composite', 'items', 'viewSalesPrice'],
    ['composite', 'salesOrders', 'viewPrice'],
    ['composite', 'purchaseOrders', 'viewPrice'],
  ] as const;
  for (const [type, id, action] of forbidden) {
    const decision = await principal.authorize({
      resource: { type, id },
      action,
    });
    expect(decision.effect, `planning 不该拿到 ${type}/${id}/${action}`).toBe('deny');
  }
}, TIMEOUT);

const NEW_ACTIONS = [
  { type: 'composite', id: 'bizDict', action: 'view' },
  { type: 'page', id: 'materialShortages', action: 'access' },
] as const;

interface JsonGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}

const parseGrants = (value: unknown): JsonGrant[] =>
  JSON.parse(
    typeof value === 'string' ? value : JSON.stringify(value),
  ) as JsonGrant[];

const tupleOf = (type: string, id: string, action: string): string =>
  JSON.stringify([type, id, action, null]);

const flatGrants = (grants: readonly JsonGrant[]): string[] =>
  grants
    .flatMap((grant) =>
      grant.actions.map((action) =>
        JSON.stringify([
          grant.resource.type,
          grant.resource.id,
          action.action,
          action.policy ?? null,
        ]),
      ),
    )
    .sort();

const countTuple = (
  grants: readonly JsonGrant[],
  type: string,
  id: string,
  action: string,
): number =>
  flatGrants(grants).filter((entry) => entry === tupleOf(type, id, action)).length;

const stripNewActions = (grants: readonly JsonGrant[]): JsonGrant[] =>
  grants.flatMap((grant) => {
    const actions = grant.actions.filter(
      (action) =>
        !NEW_ACTIONS.some(
          (wanted) =>
            wanted.type === grant.resource.type &&
            wanted.id === grant.resource.id &&
            wanted.action === action.action,
        ),
    );
    return actions.length === 0 ? [] : [{ ...grant, actions }];
  });

async function readPlanningGrants(
  connection: DatabaseConnection,
): Promise<JsonGrant[]> {
  const row = await connection.query
    .selectFrom('authorizationPermissionSets')
    .select(['grants'])
    .where('key', '=', 'planning')
    .executeTakeFirst();
  return parseGrants(row?.grants);
}

async function writePlanningGrants(
  connection: DatabaseConnection,
  grants: readonly JsonGrant[],
): Promise<void> {
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(grants) })
    .where('key', '=', 'planning')
    .execute();
}

test('种子声明与幂等：只补 planning 的两条、不重排；全新库别的角色没有这两条', async ({
  app, connection,
}) => {
  expect(planningBizDictShortageSeed.name).toBe(
    '202612200001_seed_planning_bizdict_shortage_grants',
  );
  expect(typeof planningBizDictShortageSeed.run).toBe('function');
  expect(planningBizDictShortagePermissionSets.map((set) => set.key)).toEqual([
    'planning',
  ]);
  expect(planningBizDictShortageGrants).toEqual([
    planningBizDictViewGrant,
    planningMaterialShortagesPageGrant,
  ]);
  expect(planningBizDictViewGrant).toEqual({
    resource: { type: 'composite', id: 'bizDict' },
    actions: [{ action: 'view' }],
  });
  expect(planningMaterialShortagesPageGrant).toEqual({
    resource: { type: 'page', id: 'materialShortages' },
    actions: [{ action: 'access' }],
  });

  const authz = app.container.resolve(authorizationToken);
  const sets = new Map(
    (await authz.permissionSets.list()).map((set) => [
      set.key,
      parseGrants(set.grants),
    ]),
  );
  const planningFresh = sets.get('planning') ?? [];
  expect(countTuple(planningFresh, 'composite', 'bizDict', 'view')).toBe(1);
  expect(countTuple(planningFresh, 'page', 'materialShortages', 'access')).toBe(1);
  expect(
    [...sets.entries()]
      .filter(([, grants]) => countTuple(grants, 'page', 'materialShortages', 'access') > 0)
      .map(([key]) => key)
      .sort(),
    '缺料页 access 只该给 planning',
  ).toEqual(['planning']);
  expect(
    [...sets.entries()]
      .filter(([, grants]) => countTuple(grants, 'composite', 'bizDict', 'view') > 0)
      .map(([key]) => key)
      .sort(),
    'bizDict.view 只在原有四个读者上加 planning',
  ).toEqual(['finance', 'planning', 'purchase', 'sales', 'warehouse']);

  const snapshotOthers = async (): Promise<Map<string, string>> =>
    new Map(
      (await authz.permissionSets.list())
        .filter((set) => set.key !== 'planning')
        .map((set) => [
          set.key,
          JSON.stringify({
            revision: set.revision,
            title: set.title,
            grants: set.grants,
          }),
        ]),
    );
  const othersBefore = await snapshotOthers();
  const original = await readPlanningGrants(connection);
  const stripped = stripNewActions(original);
  await writePlanningGrants(connection, stripped);

  expect(await persistPlanningBizDictShortageGrants(connection.query)).toEqual({
    granted: ['planning'],
    skipped: [],
  });
  const afterFirst = await readPlanningGrants(connection);
  expect(afterFirst.slice(0, stripped.length), '已有授权留在前面，不重排').toEqual(
    stripped,
  );
  expect(flatGrants(afterFirst)).toEqual(
    [
      ...flatGrants(stripped),
      ...NEW_ACTIONS.map((entry) => tupleOf(entry.type, entry.id, entry.action)),
    ].sort(),
  );
  expect(await persistPlanningBizDictShortageGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['planning'],
  });
  expect(await readPlanningGrants(connection)).toEqual(afterFirst);

  // 只缺页面 access 时只补这一条，不重复追加 bizDict.view。
  const withoutPage = afterFirst.filter(
    (grant) =>
      !(grant.resource.type === 'page' && grant.resource.id === 'materialShortages'),
  );
  await writePlanningGrants(connection, withoutPage);
  expect(await persistPlanningBizDictShortageGrants(connection.query)).toEqual({
    granted: ['planning'],
    skipped: [],
  });
  const partial = await readPlanningGrants(connection);
  expect(countTuple(partial, 'composite', 'bizDict', 'view')).toBe(1);
  expect(countTuple(partial, 'page', 'materialShortages', 'access')).toBe(1);

  const othersAfter = await snapshotOthers();
  expect([...othersAfter.keys()].sort()).toEqual([...othersBefore.keys()].sort());
  for (const [key, value] of othersBefore) {
    expect(othersAfter.get(key), `${key} 不该被动`).toBe(value);
  }
}, TIMEOUT);

test('升级命令：给 planning 补两条只读授权、保留原授权，重跑不写；别的角色逐条不变', async ({
  app, connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  const original = await readPlanningGrants(connection);
  const stripped = stripNewActions(original);
  await writePlanningGrants(connection, stripped);
  const othersBefore = new Map(
    (await authz.permissionSets.list())
      .filter((set) => set.key !== 'planning')
      .map((set) => [
        set.key,
        JSON.stringify({
          revision: set.revision,
          title: set.title,
          grants: set.grants,
        }),
      ]),
  );
  const revisionBefore = (await authz.permissionSets.get('planning'))?.revision;
  const logs: string[] = [];

  const first = await upgradeR077PlanningBizDictShortage(
    { authorization: authz },
    { info: (line) => logs.push(line) },
  );
  expect(first).toEqual({
    targets: ['planning'],
    changed: ['planning'],
    unchanged: [],
    missing: [],
    invalid: [],
  });
  const after = await readPlanningGrants(connection);
  expect(after.slice(0, stripped.length), '原有授权保留且不重排').toEqual(stripped);
  expect(flatGrants(after)).toEqual(
    [
      ...flatGrants(stripped),
      ...NEW_ACTIONS.map((entry) => tupleOf(entry.type, entry.id, entry.action)),
    ].sort(),
  );
  expect(countTuple(after, 'composite', 'bizDict', 'view')).toBe(1);
  expect(countTuple(after, 'page', 'materialShortages', 'access')).toBe(1);
  const planningAfter = await authz.permissionSets.get('planning');
  expect(planningAfter?.revision, '写入应更新 revision').not.toBe(revisionBefore);

  for (const set of await authz.permissionSets.list()) {
    if (set.key === 'planning') continue;
    expect(
      JSON.stringify({
        revision: set.revision,
        title: set.title,
        grants: set.grants,
      }),
      `${set.key} 不该被动`,
    ).toBe(othersBefore.get(set.key));
  }

  const revisionAfter = planningAfter?.revision;
  const again = await upgradeR077PlanningBizDictShortage(
    { authorization: authz },
    { info: (line) => logs.push(line) },
  );
  expect(again).toEqual({
    targets: ['planning'],
    changed: [],
    unchanged: ['planning'],
    missing: [],
    invalid: [],
  });
  expect((await authz.permissionSets.get('planning'))?.revision).toBe(revisionAfter);
  expect(await readPlanningGrants(connection)).toEqual(after);
  expect(
    logs.some((line) =>
      line.includes('[r077-planning-bizdict-shortage] planning: added'),
    ),
  ).toBe(true);
}, TIMEOUT);

test('种子缺角色、升级声明对不上或角色缺失：整条跳过、不写库', async () => {
  const noRoleQuery = {
    selectFrom: () => ({
      select: () => ({
        where: () => ({
          executeTakeFirst: async () => undefined,
        }),
      }),
    }),
    updateTable: () => {
      throw new Error('缺角色时不该写');
    },
  };
  expect(
    await persistPlanningBizDictShortageGrants(noRoleQuery as never),
  ).toEqual({ granted: [], skipped: ['planning'] });

  const updates: unknown[] = [];
  const broken = {
    permissionSets: {
      list: async () => [{ key: 'planning', grants: [], revision: 'r1' }],
      update: async (...args: unknown[]) => {
        updates.push(args);
      },
    },
    compositeResources: {
      getAction: (resource: string, action: string) =>
        resource === 'bizDict' && action === 'view' ? undefined : { name: action },
      validateGrant: () => undefined,
    },
  };
  expect(
    await upgradeR077PlanningBizDictShortage(
      { authorization: broken as never },
      { info: () => undefined },
    ),
  ).toEqual({
    targets: ['planning'],
    changed: [],
    unchanged: [],
    missing: [],
    invalid: ['planning'],
  });
  expect(updates).toHaveLength(0);

  const missingServices = {
    permissionSets: {
      list: async () => [],
      update: async (...args: unknown[]) => {
        updates.push(args);
      },
    },
    compositeResources: {
      getAction: () => ({ name: 'ok' }),
      validateGrant: () => undefined,
    },
  };
  expect(
    await upgradeR077PlanningBizDictShortage(
      { authorization: missingServices as never },
      { info: () => undefined },
    ),
  ).toEqual({
    targets: ['planning'],
    changed: [],
    unchanged: [],
    missing: ['planning'],
    invalid: [],
  });
  expect(updates).toHaveLength(0);
});
