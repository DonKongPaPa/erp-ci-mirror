// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { expect } from 'vitest';

import { upgradeR133QuotationViewCost } from '../../cli/authz/upgrade-r133-quotation-view-cost.js';
import quotationViewCostSeed, {
  persistQuotationViewCostGrants,
  quotationViewCostGrant,
  quotationViewCostPermissionSets,
  quotationViewCostRoles,
} from '../../database/main/seeds/202612220002_seed_quotation_view_cost_grants.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import {
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * R-133：新窄动作 `quotations.viewCost` 的授权、种子与升级命令。
 *
 * 种子只给销售（四个演示角色里唯一持有 quotations.view 与报价单页面授权的角色）；
 * 幂等只看本条授权在不在。
 * 升级命令补已有环境，重跑不写；没有 viewCost 的账号响应里没有成本键，
 * 现查端点 403 且先授权后校验参数。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;

interface JsonGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}

const parseGrants = (value: unknown): JsonGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as JsonGrant[];

const actionsOf = (grants: readonly JsonGrant[], id: string): string[] =>
  grants
    .filter((grant) => grant.resource.type === 'composite' && grant.resource.id === id)
    .flatMap((grant) => grant.actions.map((action) => action.action))
    .sort();

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<TestSession> {
  const username = unique(`r133v${role}`);
  const password = 'R133-viewcost-123!';
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `前置：建 ${role} 账号失败 ${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password });
}

async function fixture(admin: TestSession): Promise<{
  productId: string;
  materialId: string;
  bomId: string;
}> {
  const unit = unique('U');
  const unitResponse = await admin.fetch('/units', write({ code: unit, name: '件' }));
  expect(unitResponse.status, `建单位失败：${await unitResponse.clone().text()}`).toBe(201);
  const productResponse = await admin.fetch('/items', write({
    name: unique('成品'), itemType: 'product', unitCode: unit,
  }));
  expect(productResponse.status, `建成品失败：${await productResponse.clone().text()}`).toBe(201);
  const materialResponse = await admin.fetch('/items', write({
    name: unique('原料'), itemType: 'material', unitCode: unit, basePurchasePrice: 17,
  }));
  expect(materialResponse.status, `建原料失败：${await materialResponse.clone().text()}`).toBe(201);
  const product = await jsonOf(productResponse);
  const material = await jsonOf(materialResponse);
  const bomResponse = await admin.fetch('/boms', write({
    version: '1',
    productId: product.id,
    effectiveFrom: '2026-01-01',
    lines: [{ itemId: material.id, qty: 2 }],
  }));
  expect(bomResponse.status, `建 BOM 失败：${await bomResponse.clone().text()}`).toBe(201);
  const bom = await jsonOf(bomResponse);
  return {
    productId: String(product.id),
    materialId: String(material.id),
    bomId: String(bom.id),
  };
}

test('种子只给销售（唯一持有 quotations.view 的演示角色）viewCost，别的角色没有；重跑不写', async ({
  app,
  connection,
}) => {
  expect(quotationViewCostSeed.name).toBe('202612220002_seed_quotation_view_cost_grants');
  expect(quotationViewCostRoles).toEqual(['sales']);
  expect(quotationViewCostPermissionSets.map((set) => set.key)).toEqual([
    ...quotationViewCostRoles,
  ]);
  for (const set of quotationViewCostPermissionSets) {
    expect(set.grants).toEqual([quotationViewCostGrant]);
  }
  expect(quotationViewCostGrant).toEqual({
    resource: { type: 'composite', id: 'quotations' },
    actions: [{ action: 'viewCost' }],
  });

  const sets = app.container.resolve(authorizationToken).permissionSets;
  for (const role of quotationViewCostRoles) {
    const grants = parseGrants((await sets.get(role))?.grants ?? []);
    expect(actionsOf(grants, 'quotations'), `${role} 应有 quotations.viewCost`).toContain(
      'viewCost',
    );
  }
  // 工艺、计划、财务没有 quotations.view（报价单都打不开），不给 viewCost。
  for (const role of [
    'purchase', 'warehouse', 'staff', 'quality_manager', 'quality_inspector',
    'dept_manager', 'production', 'craft', 'planning', 'finance',
  ]) {
    const grants = parseGrants((await sets.get(role))?.grants ?? []);
    expect(actionsOf(grants, 'quotations'), `${role} 不该有 quotations.viewCost`).not.toContain(
      'viewCost',
    );
  }
  expect(await persistQuotationViewCostGrants(connection.query)).toEqual({
    granted: [],
    skipped: [...quotationViewCostRoles],
  });
}, TIMEOUT);

test('种子幂等只看本条授权：角色带着别的授权也照常补，已有本条就跳过', async () => {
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
    actions: [{ action: 'viewPrice' }],
  };
  stored.set('sales', JSON.stringify([other]));
  expect(await persistQuotationViewCostGrants(query as never)).toEqual({
    granted: ['sales'],
    skipped: [],
  });
  expect(writes.map((write) => write.key)).toEqual(['sales']);
  expect(JSON.parse(writes[0]!.grants)).toEqual([other, quotationViewCostGrant]);
  expect(await persistQuotationViewCostGrants(query as never)).toEqual({
    granted: [],
    skipped: [...quotationViewCostRoles],
  });
  expect(writes).toHaveLength(1);
});

test('endpoints: viewCost 是成本的唯一门槛，没有它详情无成本键、现查 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { productId } = await fixture(admin);
  const quoteResponse = await admin.fetch('/quotations', write({
    quoteDate: '2026-03-15',
    lines: [{ itemId: productId, qty: 1, price: 30 }],
  }));
  expect(quoteResponse.status, `建报价单失败：${await quoteResponse.clone().text()}`).toBe(201);
  const quote = await jsonOf(quoteResponse);

  const noCost = await makeRoleUser(admin, testApp, 'r133viewonly', [
    { resource: { type: 'composite', id: 'quotations' }, actions: [{ action: 'view' }] },
  ]);
  const detail = await noCost.session.fetch(`/quotations/${String(quote.id)}`, get());
  expect(detail.status).toBe(200);
  for (const line of ((await jsonOf(detail)).lines ?? []) as Row[]) {
    expect(Object.keys(line)).not.toContain('unitCost');
  }
  expect(
    (await noCost.session.fetch(
      `/quotations/unit-cost?itemId=${encodeURIComponent(productId)}&date=2026-03-15`,
      get(),
    )).status,
  ).toBe(403);
  expect((await noCost.session.fetch('/quotations/unit-cost', get())).status).toBe(403);

  // 只有 viewCost、没有 view：现查可用，但读不了报价单。
  const costOnly = await makeRoleUser(admin, testApp, 'r133costonly', [
    { resource: { type: 'composite', id: 'quotations' }, actions: [{ action: 'viewCost' }] },
  ]);
  expect((await costOnly.session.fetch(`/quotations/${String(quote.id)}`, get())).status).toBe(403);
  const costOnlyQuery = await costOnly.session.fetch(
    `/quotations/unit-cost?itemId=${encodeURIComponent(productId)}&date=2026-03-15`,
    get(),
  );
  expect(costOnlyQuery.status).toBe(200);
  expect(await jsonOf(costOnlyQuery)).toMatchObject({
    unitCost: { materialCost: 34, operationCost: 0, totalCost: 34 },
  });

  // 种子里只有销售拿到 viewCost；工艺、计划、财务没有 quotations.view，也不该有 viewCost；仓管无权限 403。
  const seller = await makeUser(admin, testApp, 'sales');
  const denied = await Promise.all(
    ['craft', 'planning', 'finance', 'warehouse'].map((role) =>
      makeUser(admin, testApp, role)),
  );
  const sellerQuery = await seller.fetch(
    `/quotations/unit-cost?itemId=${encodeURIComponent(productId)}`,
    get(),
  );
  expect(sellerQuery.status).toBe(200);
  expect((await jsonOf(sellerQuery)).unitCost).toMatchObject({ totalCost: 34 });
  for (const session of denied) {
    expect(
      (await session.fetch(
        `/quotations/unit-cost?itemId=${encodeURIComponent(productId)}&date=2026-03-15`,
        get(),
      )).status,
    ).toBe(403);
  }
  const sellerQuote = await seller.fetch(`/quotations/${String(quote.id)}`, get());
  expect(sellerQuote.status).toBe(200);
  expect((((await jsonOf(sellerQuote)).lines ?? []) as Row[])[0]).toMatchObject({
    unitCost: { materialCost: 34, operationCost: 0, totalCost: 34 },
  });
}, TIMEOUT);

test('升级命令：剥离后给销售补回 viewCost，重跑不写，别的角色与别的授权不动', async ({
  app,
  testApp,
}) => {
  await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const authz = app.container.resolve(authorizationToken);
  const sets = authz.permissionSets;
  const roles = [...quotationViewCostRoles];
  const others = ['craft', 'planning', 'finance', 'purchase', 'warehouse', 'staff'];
  const snapshot = new Map(
    (await sets.list()).map((set) => [set.key, JSON.stringify(set.grants)]),
  );
  const stripped = new Map<string, string | undefined>();
  for (const role of roles) {
    const set = await sets.get(role);
    expect(set, `前置：${role} 角色存在`).toBeDefined();
    const grants = parseGrants(set!.grants);
    const without = grants.flatMap((grant) => {
      const actions = grant.actions.filter((action) => {
        if (
          grant.resource.type === 'composite' &&
          grant.resource.id === 'quotations' &&
          action.action === 'viewCost'
        ) {
          return false;
        }
        return true;
      });
      return actions.length === 0 ? [] : [{ ...grant, actions }];
    });
    expect(actionsOf(without, 'quotations'), `前置：${role} 已剥离`).not.toContain('viewCost');
    await sets.update(role, {
      key: role,
      ...(set!.title === undefined ? {} : { title: set!.title }),
      grants: without as never,
    });
    stripped.set(role, (await sets.get(role))?.revision);
  }

  const report = await upgradeR133QuotationViewCost({ authorization: authz }, { info: () => {} });
  expect(report).toEqual({
    targets: roles,
    changed: roles,
    unchanged: [],
    missing: [],
    invalid: [],
  });
  for (const role of roles) {
    const after = await sets.get(role);
    expect(parseGrants(after?.grants ?? []).length, `${role} 补回后不是空`).toBeGreaterThan(0);
    expect(actionsOf(parseGrants(after?.grants ?? []), 'quotations')).toContain('viewCost');
    expect(after?.revision, `${role} 写入带新 revision`).not.toBe(stripped.get(role));
  }
  for (const role of others) {
    expect(JSON.stringify((await sets.get(role))?.grants), `${role} 不该被动过`).toBe(
      snapshot.get(role),
    );
  }
  const revisions = new Map<string, string | undefined>();
  for (const role of roles) revisions.set(role, (await sets.get(role))?.revision);

  const again = await upgradeR133QuotationViewCost({ authorization: authz }, { info: () => {} });
  expect(again).toEqual({
    targets: roles,
    changed: [],
    unchanged: roles,
    missing: [],
    invalid: [],
  });
  for (const role of roles) {
    expect((await sets.get(role))?.revision, `${role} 重跑不写，revision 不变`).toBe(
      revisions.get(role),
    );
  }
}, TIMEOUT);
