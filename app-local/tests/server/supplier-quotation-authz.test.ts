// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { expect } from 'vitest';

import { get, unique } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  persistSupplierQuotationGrants,
  SUPPLIER_QUOTATION_TARGETS,
} from '../../database/main/seeds/202612010023_seed_supplier_quotation_grants.js';
import { markGrantRevoked } from '../../server/grant-revocation-ledger.js';

/**
 * R-071 条目 10 / R-015：供应商报价的授权与种子幂等。
 *
 * 五个端点只给持 supplierQuotations 动作的会话（设计只给采购；销售 / 仓库 / 财务
 * / 员工 / 普通成员 403）；先授权后校验，空请求体也只到 403，探不出规则码。
 * 销售拿到的是 403 而不是数据：响应里没有 items。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R071-quote-authz-123!';
const ORIGIN = 'http://localhost';
const TIMEOUT = 30_000;

const makeUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  roles: readonly string[],
): Promise<TestSession> => {
  const username = unique(prefix);
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify({
      name: username,
      username,
      email: `${username.toLowerCase()}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    }),
  });
  expect(created.status).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
};

const ENDPOINTS = [
  { path: '/supplier-quotations?page=1&pageSize=20', init: get() },
  { path: `/supplier-quotations/missing-${randomUUID()}`, init: get() },
  { path: '/supplier-quotations', init: { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({}) } },
  { path: `/supplier-quotations/missing-${randomUUID()}`, init: { method: 'PATCH', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({}) } },
  { path: `/supplier-quotations/missing-${randomUUID()}/void`, init: { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({}) } },
] as const;

test('条目 10 授权：销售 / 仓库 / 财务 / 员工 / 普通成员五个端点全 403；采购按种子能读', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  for (const role of ['sales', 'warehouse', 'finance', 'staff', 'member'] as const) {
    const outsider = await makeUser(admin, testApp, `r071q${role}`, [role]);
    for (const endpoint of ENDPOINTS) {
      const response = await outsider.fetch(endpoint.path, endpoint.init);
      expect(response.status, `${role} ${endpoint.path}`).toBe(403);
      // 403 里没有数据：没有 items，也没有任何报价内容。
      expect(await response.text()).not.toContain('"items"');
    }
  }
  // 采购角色（种子已授权）能读列表；root 由 admin 会话本身代表。
  const buyer = await makeUser(admin, testApp, 'r07qbuyer', ['purchase']);
  const list = await buyer.fetch(ENDPOINTS[0].path, get());
  expect(list.status).toBe(200);
  expect(await list.json()).toMatchObject({ page: 1, pageSize: 20 });
}, TIMEOUT);

test('条目 10 授权：purchase 被撤掉 view 后列表 403（设计验收 5），其余角色授权不动', async ({
  testApp,
  connection,
}) => {
  const grantsNow = (value: unknown): PermissionGrant[] =>
    JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];
  const rowOf = async () =>
    (await connection.query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', 'purchase')
      .executeTakeFirst())!;

  // 把采购角色里的 supplierQuotations 授权整组撤掉（模拟未升级环境）：
  // 采购仍持有 purchaseOrders 等其余授权，只少报价的 view。
  const stored = grantsNow((await rowOf()).grants);
  const stripped = stored.filter(
    (grant) => !(grant.resource.id === 'supplierQuotations'),
  );
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(stripped), updatedAt: new Date() })
    .where('key', '=', 'purchase')
    .execute();

  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = await makeUser(admin, testApp, 'r07qnoview', ['purchase']);
  const list = await buyer.fetch('/supplier-quotations?page=1&pageSize=20', get());
  expect(list.status).toBe(403);
  expect(await list.text()).not.toContain('"items"');

  // 种子补回（幂等不重排），采购恢复可读；别的角色一行没动由上一条用例守着。
  expect(await persistSupplierQuotationGrants(connection.query)).toEqual({
    granted: [...SUPPLIER_QUOTATION_TARGETS], skipped: [],
  });
  const restored = await makeUser(admin, testApp, 'r07qagain', ['purchase']);
  expect((await restored.fetch('/supplier-quotations?page=1&pageSize=20', get())).status).toBe(200);
}, TIMEOUT);

test('条目 10 种子幂等：首跑补授权，重跑不写；撤销账本里撤掉的动作不补回', async ({
  connection,
}) => {
  const rowOf = async () =>
    (await connection.query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', 'purchase')
      .executeTakeFirst())!;
  const grantsNow = (value: unknown): PermissionGrant[] =>
    JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];
  const ourGrants = (list: readonly PermissionGrant[]) =>
    list.filter(
      (grant) => grant.resource.type === 'composite' && grant.resource.id === 'supplierQuotations',
    );
  const ourPageGrants = (list: readonly PermissionGrant[]) =>
    list.filter(
      (grant) => grant.resource.type === 'page' && grant.resource.id === 'supplierQuotations',
    );

  // 先撤掉本片两条（模拟未升级环境），再让种子补。
  const stored = grantsNow((await rowOf()).grants);
  const stripped = stored.filter(
    (grant) =>
      !(grant.resource.id === 'supplierQuotations' &&
        (grant.resource.type === 'composite' || grant.resource.type === 'page')),
  );
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(stripped), updatedAt: new Date() })
    .where('key', '=', 'purchase')
    .execute();

  expect(await persistSupplierQuotationGrants(connection.query)).toEqual({
    granted: [...SUPPLIER_QUOTATION_TARGETS], skipped: [],
  });
  const afterFirst = grantsNow((await rowOf()).grants);
  expect(ourGrants(afterFirst)).toHaveLength(1);
  expect(ourGrants(afterFirst)[0]?.actions.map((action) => action.action).sort()).toEqual([
    'create', 'update', 'view', 'void',
  ]);
  expect(ourPageGrants(afterFirst)).toHaveLength(1);

  expect(await persistSupplierQuotationGrants(connection.query)).toEqual({
    granted: [], skipped: [...SUPPLIER_QUOTATION_TARGETS],
  });

  // 撤销账本记下 void，并把它从授权里删掉：重跑跳过、不补回 void，其余也不重复写。
  await markGrantRevoked(connection.query, 'purchase', 'supplierQuotations', 'void');
  const withoutVoid = grantsNow((await rowOf()).grants)
    .map((grant) =>
      grant.resource.type === 'composite' && grant.resource.id === 'supplierQuotations'
        ? {
          ...grant,
          actions: grant.actions.filter((action) => action.action !== 'void'),
        }
        : grant,
    );
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(withoutVoid), updatedAt: new Date() })
    .where('key', '=', 'purchase')
    .execute();
  expect(await persistSupplierQuotationGrants(connection.query)).toEqual({
    granted: [], skipped: [...SUPPLIER_QUOTATION_TARGETS],
  });
  expect(ourGrants(grantsNow((await rowOf()).grants))[0]?.actions.map((action) => action.action).sort())
    .toEqual(['create', 'update', 'view']);
}, TIMEOUT);
