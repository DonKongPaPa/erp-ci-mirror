// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { get, jsonOf, unique, write, type Row } from '../helpers/orders.js';
import { persistQuotationConfigGrants } from '../../database/main/seeds/202612010021_seed_quotation_config_grants.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-022 复刻补齐第 7 条：授权与暴露面（真 Postgres）。
 *
 * 七个端点只给 sales 与 root；别的角色一律 403，且非法请求体也先 403（先授权后读内容）。
 * 响应不回 createdById / storageKey；公式的物品摘要只有五列，不带两个基准价。
 * 种子只给销售补三条业务授权与两页页面授权，重跑不写，别的角色一行不动。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 60_000;
const PASSWORD = 'R022Conf-123!';

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  roles: readonly string[],
): Promise<TestSession> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

test('sales：七条端点都可用，响应不带 createdById / storageKey，物品摘要只回五列', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const seller = await makeUser(admin, testApp, 'r022csales', ['sales']);
  const itemId = await createItem(connection);

  const createdParam = await seller.fetch('/quotation-params', write({
    name: unique('销售参数'), unit: '件',
  }));
  expect(createdParam.status, `建参数失败：${await createdParam.clone().text()}`).toBe(201);
  const param = await jsonOf(createdParam);
  expect((await seller.fetch('/quotation-params', get())).status).toBe(200);
  expect((await seller.fetch(`/quotation-params/${String(param.id)}`, write({
    unit: '套',
  }, 'PATCH'))).status).toBe(200);

  const createdFormula = await seller.fetch('/quotation-formulas', write({
    name: unique('销售公式'), itemId, resultCode: 'total', decimalPlaces: '2',
    expression: 'qty * price',
  }));
  expect(createdFormula.status, `建公式失败：${await createdFormula.clone().text()}`).toBe(201);
  const formula = await jsonOf(createdFormula);
  expect((await seller.fetch('/quotation-formulas', get())).status).toBe(200);
  expect((await seller.fetch(`/quotation-formulas/${String(formula.id)}/preview`, get())).status).toBe(200);
  expect((await seller.fetch(`/quotation-formulas/${String(formula.id)}`, write({
    remark: '销售改过',
  }, 'PATCH'))).status).toBe(200);

  expect(Object.keys(param)).not.toContain('createdById');
  expect(Object.keys(formula)).not.toContain('createdById');
  expect(Object.keys(formula)).not.toContain('storageKey');
  expect(Object.keys((formula.item ?? {}) as Row).sort()).toEqual([
    'code', 'id', 'name', 'spec', 'unitCode',
  ]);
  expect((formula.item ?? {}).basePurchasePrice).toBeUndefined();
  expect((formula.item ?? {}).baseSalesPrice).toBeUndefined();
  const list = await jsonOf(await seller.fetch('/quotation-formulas?pageSize=100', get()));
  expect(Object.keys((list.items?.[0] ?? {}) as Row)).not.toContain('createdById');

  // 没有删除与单条详情端点：作废/删除都不是本片的动作。
  const removed = await seller.fetch(`/quotation-formulas/${String(formula.id)}`, {
    method: 'DELETE', headers: { origin: 'http://localhost' },
  });
  expect([404, 405]).toContain(removed.status);
}, TIMEOUT);

test('采购 / 仓管 / 财务 / 员工 / 无角色：七条端点全部 403，非法请求也先 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const param = await jsonOf(await admin.fetch('/quotation-params', write({
    name: unique('对照参数'), unit: '件',
  })));
  const formula = await jsonOf(await admin.fetch('/quotation-formulas', write({
    name: unique('对照公式'), itemId, resultCode: 'total', decimalPlaces: '2',
  })));

  const outsiders = await Promise.all([
    makeUser(admin, testApp, 'r022cpurchase', ['purchase']),
    makeUser(admin, testApp, 'r022cwarehouse', ['warehouse']),
    makeUser(admin, testApp, 'r022cfinance', ['finance']),
    makeUser(admin, testApp, 'r022cstaff', ['staff']),
    makeUser(admin, testApp, 'r022cno', []),
  ]);
  const calls: readonly [string, RequestInit][] = [
    ['/quotation-params', get()],
    // 业务上非法（缺单位）：仍须先被授权拒绝，不泄露 400/422 的规则码。
    ['/quotation-params', write({ name: unique('无权') })],
    [`/quotation-params/${String(param.id)}`, write({ unit: '套' }, 'PATCH')],
    ['/quotation-formulas', get()],
    ['/quotation-formulas', write({ name: unique('无权') })],
    [`/quotation-formulas/${String(formula.id)}`, write({ remark: '无权' }, 'PATCH')],
    [`/quotation-formulas/${String(formula.id)}/preview`, get()],
  ];
  for (const outsider of outsiders) {
    for (const [path, init] of calls) {
      const response = await outsider.fetch(path, init);
      expect(response.status, `${path} 不该给这个角色`).toBe(403);
    }
  }
}, TIMEOUT);

test('未登录：401；种子只给销售补三条业务授权与两页，重跑不写，别的角色不动', async ({
  app, testApp, connection,
}) => {
  const unauthenticated = await testApp.request('/quotation-params', get());
  expect(unauthenticated.status).toBe(401);

  const sets = app.container.resolve(authorizationToken).permissionSets;
  const sales = await sets.get('sales');
  // 期望形状写死在测试里，不从种子导出：种子少给一页时这里必须红。
  expect(sales?.grants ?? []).toContainEqual({
    resource: { type: 'composite', id: 'quotationConfigs' },
    actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }],
  });
  expect(sales?.grants ?? []).toContainEqual({
    resource: { type: 'page', id: 'quotationParams' },
    actions: [{ action: 'access' }],
  });
  expect(sales?.grants ?? []).toContainEqual({
    resource: { type: 'page', id: 'quotationFormulas' },
    actions: [{ action: 'access' }],
  });
  for (const key of ['purchase', 'warehouse', 'finance', 'staff', 'member']) {
    const set = await sets.get(key);
    if (set === undefined) continue;
    for (const grant of set.grants) {
      expect(
        grant.resource.id,
        `${key} 不该拿到报价参数与公式的授权`,
      ).not.toBe('quotationConfigs');
      expect(
        grant.resource.id,
        `${key} 不该拿到报价参数与公式的页面`,
      ).not.toBe('quotationParams');
      expect(
        grant.resource.id,
        `${key} 不该拿到报价参数与公式的页面`,
      ).not.toBe('quotationFormulas');
    }
  }

  expect(await persistQuotationConfigGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['sales'],
  });
  const after = await sets.get('sales');
  expect(after?.revision).toBe(sales?.revision);
});
