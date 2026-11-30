// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { AppPluginApplication } from '@nocobase/app-server/plugins';
import type {
  AuthorizationDecision,
  CompositeResourceConditions,
} from '@nocobase/authorization/core';
import type { RepositoryPolicy } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createOrder, get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { upgradePlanningGap } from '../../cli/authz/upgrade-r077-planning-gap.js';
import { persistPlanningGapGrants } from '../../database/main/seeds/202611280041_seed_planning_gap_grants.js';

/**
 * R-077 P-3：给既有 planning 补 purchaseOrders.ledgerView 与 stocktakings.view。
 *
 * 设计 R-077.md:17 声明本条「无新接口」，主线也没有 /purchase-orders/ledger 端点，
 * 所以采购窄读的正向/反向都落在授权层：决策档位 + 按决策列策略从真库读回的行。
 * 盘点列表用现有 /stocktakings 端点验 200 与写动作 403。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PASSWORD = 'R077-planning-gap-123!';
type Row = { [key: string]: unknown };

type GapDecision = AuthorizationDecision<CompositeResourceConditions>;
const databasePolicies = (
  decision: GapDecision,
): Readonly<Record<string, RepositoryPolicy>> =>
  decision.conditions?.database ?? {};
const fieldsOf = (node: RepositoryPolicy['read'] | undefined): readonly string[] => {
  if (node === undefined || typeof node === 'boolean') return [];
  return node.fields === undefined || node.fields === false ? [] : [...node.fields].sort();
};

const PURCHASE_LEDGER_HEADER_FIELDS = [
  'handlerUserId', 'id', 'latestDeliveryDate', 'orderDate', 'orderNo',
  'projectCode', 'status', 'supplierId',
].sort();
const PURCHASE_LEDGER_LINE_FIELDS = ['id', 'qty', 'receivedQty'].sort();
/** 价格、金额与联系人/地址键一个都不该出现在窄读里。 */
const FORBIDDEN_KEYS = [
  'payableTotal', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal', 'discountAmount',
  'price', 'taxRate', 'taxExcludedPrice', 'taxExcludedAmount', 'taxAmount',
  'taxIncludedAmount', 'contactName', 'contactPhone', 'deliveryAddress',
  'customerId', 'handlerName',
] as const;

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  roles: readonly string[],
): Promise<{ session: TestSession; id: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(created)).data as Row | undefined)?.id ?? '');
  expect(id, '建用户响应应当带 id').not.toBe('');
  return { id, session: await signIn(testApp, { username, password: PASSWORD }) };
}

const decide = (app: AppPluginApplication, userId: string): Promise<GapDecision> => {
  const authz = app.container.resolve(authorizationToken) as {
    for: (input: { principal: { type: string; id: string } }) => {
      authorize: (input: { resource: { type: string; id: string }; action: string }) => Promise<GapDecision>;
    };
  };
  return authz.for({ principal: { type: 'user', id: userId } }).authorize({
    resource: { type: 'composite', id: 'purchaseOrders' }, action: 'ledgerView',
  });
};

test('R-077 P-3: purchaseOrders.ledgerView 与销售同口径逐列裁切，既有动作不动', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken) as {
    compositeResources: {
      getAction: (resource: string, action: string) => unknown;
    };
  };
  type RegisteredAction = { grants: {
    resource: { id: string };
    actions: { policy: { fields?: unknown } }[];
  }[] };
  const definition = authz.compositeResources.getAction(
    'purchaseOrders', 'ledgerView',
  ) as RegisteredAction | undefined;
  expect(definition, 'purchaseOrders.ledgerView 没有注册').toBeDefined();

  const fields: Record<string, string[]> = {};
  for (const grant of definition!.grants) {
    for (const registered of grant.actions) {
      const raw = registered.policy.fields;
      fields[grant.resource.id] = Array.isArray(raw)
        ? [...(raw as string[])].sort()
        : [];
    }
  }
  // R-096：名称在实体上、编码在档案上 —— 摘要从 partners 一个键展开到 suppliers（供应商档案）
  // 与 businessEntities 两张表；范围键仍叫 partners，已有环境的数据范围不受影响。
  expect(Object.keys(fields).sort(), '窄读不该展开到价格或明细之外的表').toEqual([
    'bizDictEntries', 'businessEntities', 'purchaseOrderLines', 'purchaseOrders', 'suppliers',
  ]);
  expect(fields['purchaseOrders'], '采购台账头列与销售口径不一致').toEqual(
    PURCHASE_LEDGER_HEADER_FIELDS,
  );
  expect(fields['purchaseOrderLines'], '采购台账明细列与销售口径不一致').toEqual(
    PURCHASE_LEDGER_LINE_FIELDS,
  );
  expect(fields['suppliers'], '供应商档案摘要只回 id 与 code').toEqual(['code', 'id']);
  expect(fields['businessEntities'], '实体摘要只回 id 与 name').toEqual(['id', 'name']);
  const allFields = Object.values(fields).flat();
  for (const key of FORBIDDEN_KEYS) {
    expect(allFields, `窄读声明里出现了 ${key}`).not.toContain(key);
  }
  // 既有动作一字不改。
  for (const action of ['view', 'viewPrice', 'financeView', 'receive', 'createReceipt']) {
    expect(
      authz.compositeResources.getAction('purchaseOrders', action),
      `purchaseOrders.${action} 不该被本片改动`,
    ).toBeDefined();
  }
}, TIMEOUT);

test('R-077 P-3 正向: planning 按采购台账窄读从真库读到订单，响应逐键无价格与联系方式', async ({
  testApp, app, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r077planner', ['planning']);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'purchase', {
    remark: '编造的采购订单',
    contactName: '联系人甲',
    contactPhone: 'contact-example',
    deliveryAddress: '编造地址',
    lines: [{ itemId: item, qty: 2, price: 10 }],
  });
  const orderId = String(order.id);

  const decision = await decide(app, planner.id);
  // 带列策略的授权返回 conditional，不是无条件 allow；只要不是 deny 就是拿到窄读。
  expect(['allow', 'conditional'], 'planning 应拿到采购台账窄读').toContain(
    decision.effect,
  );
  const policy = databasePolicies(decision).purchaseOrders;
  expect(fieldsOf(policy?.read), '采购台账头列不是窄列').toEqual(
    PURCHASE_LEDGER_HEADER_FIELDS,
  );
  const row = await connection.repository<Row>('purchaseOrders')
    .withPolicy(policy as RepositoryPolicy)
    .findOne({ filter: { id: orderId } });
  expect(row, '窄读应当从真库读到这张采购订单').not.toBeNull();
  expect(Object.keys(row ?? {}).sort(), '读回的列不是窄列').toEqual(
    PURCHASE_LEDGER_HEADER_FIELDS,
  );
  const text = JSON.stringify(row);
  for (const key of FORBIDDEN_KEYS) {
    expect(text, `读回的采购订单里出现了 ${key}`).not.toContain(`"${key}"`);
  }
}, TIMEOUT);

test('R-077 P-3 反向: 没有 ledgerView 的角色被拒绝且无内容，planning 也没有采购订单 view', async ({
  testApp, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const roles = ['purchase', 'warehouse', 'finance', 'staff'] as const;
  const users = await Promise.all(
    roles.map((role) => makeUser(admin, testApp, `r077x${role}`, [role])),
  );
  for (const [index, user] of users.entries()) {
    const decision = await decide(app, user.id);
    expect(decision.effect, `${roles[index]} 不该有采购台账窄读`).toBe('deny');
    // 被拒绝时不回业务内容：没有可用的读列策略。
    expect(
      fieldsOf(databasePolicies(decision).purchaseOrders?.read),
      `${roles[index]} 被拒却拿到了读列`,
    ).toEqual([]);
  }
  const planner = await makeUser(admin, testApp, 'r077plannerX', ['planning']);
  const authz = app.container.resolve(authorizationToken) as {
    for: (input: { principal: { type: string; id: string } }) => {
      authorize: (input: { resource: { type: string; id: string }; action: string }) => Promise<GapDecision>;
    };
  };
  const view = await authz.for({ principal: { type: 'user', id: planner.id } }).authorize({
    resource: { type: 'composite', id: 'purchaseOrders' }, action: 'view',
  });
  expect(view.effect, 'planning 不该拿订单全量读').toBe('deny');
}, TIMEOUT);

test('R-077 P-3 盘点: planning 列表 200、写动作 403 且无内容；没有 view 的角色 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r077stockPlanner', ['planning']);
  const staff = await makeUser(admin, testApp, 'r077stockStaff', ['staff']);

  expect((await planner.session.fetch('/stocktakings', get())).status).toBe(200);
  expect((await staff.session.fetch('/stocktakings', get())).status,
    'staff 没有 stocktakings.view').toBe(403);

  // 只给了 view，盘点写动作仍被拒；响应不含业务内容。
  const created = await planner.session.fetch('/stocktakings', write({
    warehouseId: 'WH-NOT-REAL', fileIds: [], lines: [],
  }));
  expect(created.status, 'planning 不该有 stocktakings.create').toBe(403);
  const body = await jsonOf(created);
  expect(body.items).toBeUndefined();
}, TIMEOUT);

test('R-077 P-3: 升级命令重跑不写、revision 不变，别的角色逐项不变', async ({
  app, connection,
}) => {
  const authz = app.container.resolve(authorizationToken) as {
    permissionSets: {
      list: () => Promise<{ key: string; revision?: string; grants: unknown }[]>;
      get: (key: string) => Promise<{ key: string; revision?: string; grants: unknown } | undefined>;
      update: (key: string, value: { key: string; grants: unknown }, revision: string) => Promise<unknown>;
    };
  };
  const beforeAll = await authz.permissionSets.list();
  const snapshot = new Map(beforeAll.map((set) => [
    set.key, { revision: set.revision, grants: JSON.stringify(set.grants) },
  ]));

  // 模拟存量环境：planning 还没有本片两项。
  const planning = await authz.permissionSets.get('planning');
  expect(planning, '前置：planning 权限集').toBeDefined();
  const stripped = (JSON.parse(JSON.stringify(planning!.grants)) as Row[]).filter((grant) => {
    const resource = grant.resource as Row;
    const actions = (grant.actions as Row[]).map((action) => String(action.action));
    if (resource.id === 'purchaseOrders') return !actions.includes('ledgerView');
    if (resource.id === 'stocktakings') return !actions.includes('view');
    return true;
  });
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(stripped) })
    .where('key', '=', 'planning')
    .execute();

  const first = await upgradePlanningGap({ authorization: authz as never }, { info: () => {} });
  expect(first).toEqual({ target: 'planning', changed: true, unchanged: false, missing: false, invalid: false });
  const restored = await authz.permissionSets.get('planning');
  const actionsOf = (id: string): readonly string[] => {
    const grant = (JSON.parse(JSON.stringify(restored!.grants)) as Row[])
      .find((entry) => (entry.resource as Row).id === id);
    return ((grant?.actions as Row[] | undefined) ?? []).map((entry) => String(entry.action)).sort();
  };
  expect(actionsOf('purchaseOrders')).toEqual(['ledgerView']);
  expect(actionsOf('stocktakings')).toEqual(['view']);

  const revisionsAfter = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, set.revision]),
  );
  const again = await upgradePlanningGap({ authorization: authz as never }, { info: () => {} });
  expect(again).toEqual({ target: 'planning', changed: false, unchanged: true, missing: false, invalid: false });
  const afterAll = await authz.permissionSets.list();
  for (const set of afterAll) {
    expect(set.revision, `${set.key} 的 revision 不该变`).toBe(revisionsAfter.get(set.key));
    if (set.key !== 'planning') {
      expect(JSON.stringify(set.grants), `${set.key} 的授权不该变`).toBe(snapshot.get(set.key)?.grants);
    }
  }
}, TIMEOUT);

test('R-077 P-3: 种子按本条授权判幂等，执行两次结果一样', async ({ connection }) => {
  const readGrants = async (): Promise<Row[]> => {
    const row = await connection.query
      .selectFrom('authorizationPermissionSets')
      .select(['grants'])
      .where('key', '=', 'planning')
      .executeTakeFirst();
    return JSON.parse(typeof row!.grants === 'string' ? row!.grants : JSON.stringify(row!.grants)) as Row[];
  };
  const strip = (grants: Row[]): Row[] => grants.filter((grant) => {
    const resource = grant.resource as Row;
    const actions = (grant.actions as Row[]).map((action) => String(action.action));
    if (resource.id === 'purchaseOrders') return !actions.includes('ledgerView');
    if (resource.id === 'stocktakings') return !actions.includes('view');
    return true;
  });
  const initial = strip(await readGrants());
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(initial) })
    .where('key', '=', 'planning')
    .execute();

  const first = await persistPlanningGapGrants(connection.query);
  expect(first).toEqual({ granted: ['planning'], skipped: [] });
  const afterFirst = await readGrants();
  const second = await persistPlanningGapGrants(connection.query);
  expect(second).toEqual({ granted: [], skipped: ['planning'] });
  expect(await readGrants()).toEqual(afterFirst);
}, TIMEOUT);
