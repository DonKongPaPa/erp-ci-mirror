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
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  get,
  jsonOf,
  ORIGIN,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { upgradePlanningReview } from '../../cli/authz/upgrade-r077-planning-review.js';
import { persistPlanningReviewGrants } from '../../database/main/seeds/202611280044_seed_planning_review_grants.js';

/**
 * R-077 P-4：计划角色为了做评审必须能打开销售订单详情、看到评审页签。
 *
 * 详情端点 `GET /sales-orders/:id` 只认 `salesOrders.view`，没有它整页进不去；
 * 评审页签的 `GET /order-reviews` 走 `orderReviews.view`（R-064 已给 planning）。
 * 价格列由 `viewPrice` 单独隔出来，这一片刻意不给：只给 view 时详情响应无单价、
 * 无金额列。改单 / 作废仍 403，别的角色授权一行不动。
 * 全篇数据与人名、单号都是编造的；真 Postgres 上跑。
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
const PASSWORD = 'R077-review-test-123!';
const HEADER_PRICE_KEYS = [
  'discountAmount', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal', 'payableTotal',
] as const;
const LINE_PRICE_KEYS = [
  'price', 'taxExcludedPrice', 'taxExcludedAmount', 'taxAmount', 'taxIncludedAmount',
] as const;

type TestApp = Parameters<typeof signIn>[0];

async function makeUser(
  admin: TestSession,
  testApp: TestApp,
  prefix: string,
  roles: readonly string[],
): Promise<{ session: TestSession; userId: string }> {
  const username = unique(prefix).toLowerCase();
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const userId = String(((await jsonOf(created)).data as Row).id);
  expect(userId, '前置：用户 id').not.toBe('');
  return { userId, session: await signIn(testApp, { username, password: PASSWORD }) };
}

type ReviewDecision = AuthorizationDecision<CompositeResourceConditions>;
const decide = (
  app: AppPluginApplication,
  userId: string,
  action: string,
): Promise<ReviewDecision> => {
  const authz = app.container.resolve(authorizationToken) as {
    for: (input: { principal: { type: string; id: string } }) => {
      authorize: (input: { resource: { type: string; id: string }; action: string }) => Promise<ReviewDecision>;
    };
  };
  return authz.for({ principal: { type: 'user', id: userId } }).authorize({
    resource: { type: 'composite', id: 'salesOrders' }, action,
  });
};

test('R-077 P-4: planning 打开销售订单详情 200 且无价格键，评审端点 200，改单/作废 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r077revplanner', ['planning']);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    remark: '编造的销售订单',
    orderDate: '2026-11-30',
    lines: [{ itemId: item, qty: 5, price: 226, taxRate: 13 }],
  });
  const id = String(order.id);

  // 详情：计划身份必须进得去，回包逐键没有单价与金额列。
  const detail = await planner.session.fetch(`/sales-orders/${id}`, get());
  expect(detail.status, `planning 应当能打开销售订单详情：${await detail.clone().text()}`).toBe(200);
  const body = await jsonOf(detail);
  expect(body.orderNo).toBe(order.orderNo);
  expect(body.lines).toHaveLength(1);
  for (const key of HEADER_PRICE_KEYS) expect(Object.keys(body)).not.toContain(key);
  for (const line of body.lines as Row[]) {
    for (const key of LINE_PRICE_KEYS) expect(Object.keys(line)).not.toContain(key);
  }
  // 人员信息只做选择性暴露：经办人恰好 userId 与 name 两键，响应里没有邮箱。
  // 详情端点在 view 下仍回 contactName / contactPhone / deliveryAddress（R-064 的
  // ledgerView 窄读没有它们，但窄读打不开详情），本片不另造动作收窄这些列。
  if (body.handler !== null && body.handler !== undefined) {
    expect(Object.keys(body.handler as Row).sort()).toEqual(['name', 'userId']);
  }
  for (const key of ['email', 'reviewerEmail']) expect(Object.keys(body)).not.toContain(key);
  expect(JSON.stringify(body)).not.toContain('@');

  // 评审页签：列表端点走 orderReviews.view，R-064 已给 planning，必须 200。
  const reviews = await planner.session.fetch(`/order-reviews?salesOrderId=${id}`, get());
  expect(reviews.status, `planning 应当能读评审列表：${await reviews.clone().text()}`).toBe(200);
  expect(Array.isArray((await jsonOf(reviews)).items)).toBe(true);

  // 改单 / 作废：planning 没有 update 与 cancel，403 且响应不含业务内容。
  const patched = await planner.session.fetch(`/sales-orders/${id}`, write({ remark: '越权改单' }, 'PATCH'));
  expect(patched.status, 'planning 不该有 salesOrders.update').toBe(403);
  expect(Object.keys(await jsonOf(patched))).not.toContain('orderNo');
  const cancelled = await planner.session.fetch(
    `/sales-orders/${id}/cancel`,
    { method: 'POST', headers: { origin: ORIGIN } },
  );
  expect(cancelled.status, 'planning 不该有 salesOrders.cancel').toBe(403);
  expect(Object.keys(await jsonOf(cancelled))).not.toContain('orderNo');
}, TIMEOUT);

test('R-077 P-4: 别的角色详情读一行没变——sales 仍有 view 与价格，仓管/普通员工 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 2, price: 226, taxRate: 13 }],
  });
  const id = String(order.id);

  const seller = await makeUser(admin, testApp, 'r077revsales', ['sales']);
  const kept = await seller.session.fetch(`/sales-orders/${id}`, get());
  expect(kept.status, 'sales 原有 view 不该被本片改动').toBe(200);
  const keptBody = await jsonOf(kept);
  for (const key of HEADER_PRICE_KEYS) expect(Object.keys(keptBody)).toContain(key);

  const roles = ['warehouse', 'staff'] as const;
  const others = await Promise.all(
    roles.map((role) => makeUser(admin, testApp, `r077rev${role}`, [role])),
  );
  for (const [index, user] of others.entries()) {
    const refused = await user.session.fetch(`/sales-orders/${id}`, get());
    expect(refused.status, `${roles[index]} 不该拿到订单详情`).toBe(403);
    expect(Object.keys(await jsonOf(refused))).not.toContain('orderNo');
  }
}, TIMEOUT);

test('R-077 P-4: 授权层 planning 拿到 salesOrders.view，viewPrice 与改单/作废仍 deny', async ({
  app, testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r077revdecision', ['planning']);
  const view = await decide(app, planner.userId, 'view');
  expect(['allow', 'conditional'], 'planning 应拿到 salesOrders.view').toContain(view.effect);
  for (const action of ['viewPrice', 'update', 'cancel', 'create', 'submit']) {
    expect((await decide(app, planner.userId, action)).effect, `planning 不该拿 ${action}`).toBe('deny');
  }
}, TIMEOUT);

test('R-077 P-4: 升级命令重跑不写、revision 不变，别的角色逐项不变', async ({
  app, connection,
}) => {
  const authz = app.container.resolve(authorizationToken) as {
    permissionSets: {
      list: () => Promise<{ key: string; revision?: string; grants: unknown }[]>;
      get: (key: string) => Promise<{ key: string; revision?: string; grants: unknown } | undefined>;
      update: (key: string, value: { key: string; grants: unknown }, revision: string) => Promise<unknown>;
    };
    compositeResources: {
      getAction: (resource: string, action: string) => unknown;
    };
  };
  const beforeAll = await authz.permissionSets.list();
  const snapshot = new Map(beforeAll.map((set) => [
    set.key, { revision: set.revision, grants: JSON.stringify(set.grants) },
  ]));

  // 模拟存量环境：planning 还没有本片的 salesOrders.view。
  const planning = await authz.permissionSets.get('planning');
  expect(planning, '前置：planning 权限集').toBeDefined();
  const stripped = (JSON.parse(JSON.stringify(planning!.grants)) as Row[]).filter((grant) => {
    const resource = grant.resource as Row;
    const actions = (grant.actions as Row[]).map((action) => String(action.action));
    if (resource.id === 'salesOrders') return !actions.includes('view');
    return true;
  });
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(stripped) })
    .where('key', '=', 'planning')
    .execute();

  const first = await upgradePlanningReview({ authorization: authz as never }, { info: () => {} });
  expect(first).toEqual({ target: 'planning', changed: true, unchanged: false, missing: false, invalid: false });
  const restored = await authz.permissionSets.get('planning');
  const actionsOf = (id: string): readonly string[] =>
    (JSON.parse(JSON.stringify(restored!.grants)) as Row[])
      .filter((entry) => {
        const resource = entry.resource as Row;
        return resource.type === 'composite' && resource.id === id;
      })
      .flatMap((entry) => (entry.actions as Row[]).map((action) => String(action.action)))
      .sort();
  // 原有的 ledgerView 不能丢；新增的 view 与它并列在同一资源的授权条目里。
  expect(actionsOf('salesOrders')).toEqual(['ledgerView', 'view']);

  const revisionsAfter = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, set.revision]),
  );
  const again = await upgradePlanningReview({ authorization: authz as never }, { info: () => {} });
  expect(again).toEqual({ target: 'planning', changed: false, unchanged: true, missing: false, invalid: false });
  const afterAll = await authz.permissionSets.list();
  for (const set of afterAll) {
    expect(set.revision, `${set.key} 的 revision 不该变`).toBe(revisionsAfter.get(set.key));
    if (set.key !== 'planning') {
      expect(JSON.stringify(set.grants), `${set.key} 的授权不该变`).toBe(snapshot.get(set.key)?.grants);
    }
  }
}, TIMEOUT);

test('R-077 P-4: 声明对不上时升级命令整条跳过，一个字不写', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken) as {
    permissionSets: { list: () => Promise<unknown[]> };
    compositeResources: { getAction: (resource: string, action: string) => unknown };
  };
  const before = JSON.stringify(await authz.permissionSets.list());
  // 假装 salesOrders.view 没注册，validate 应当整条跳过而不是只跳过那一个动作。
  const broken = {
    permissionSets: authz.permissionSets,
    compositeResources: {
      getAction: (resource: string, action: string) =>
        resource === 'salesOrders' && action === 'view' ? undefined : {},
    },
  };
  const report = await upgradePlanningReview({ authorization: broken as never }, { info: () => {} });
  expect(report).toEqual({ target: 'planning', changed: false, unchanged: false, missing: false, invalid: true });
  expect(JSON.stringify(await authz.permissionSets.list()), '声明对不上不该写任何东西').toBe(before);
}, TIMEOUT);

test('R-077 P-4: 种子按本条授权判幂等，执行两次结果一样', async ({ connection }) => {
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
    if (resource.id === 'salesOrders') return !actions.includes('view');
    return true;
  });
  const initial = strip(await readGrants());
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(initial) })
    .where('key', '=', 'planning')
    .execute();

  const first = await persistPlanningReviewGrants(connection.query);
  expect(first).toEqual({ granted: ['planning'], skipped: [] });
  const afterFirst = await readGrants();
  const second = await persistPlanningReviewGrants(connection.query);
  expect(second).toEqual({ granted: [], skipped: ['planning'] });
  expect(await readGrants()).toEqual(afterFirst);
}, TIMEOUT);
