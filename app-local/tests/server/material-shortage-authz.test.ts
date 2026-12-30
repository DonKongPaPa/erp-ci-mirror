// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createEmployee } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-019 加片二（W3-5）验收 9/10 的授权与暴露面：
 * warehouse / quality_inspector / finance 六端点全 403 且响应无 items，
 * staff 只读本人、craft / purchase 只读、planning / staff 可写；
 * item 恰好五列，两个基准价与人员联系方式、部门、仓库地址都不出现。
 * 每个 handler 先授权后读内容：zod 合法但业务非法的建单也要先 403。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const TIMEOUT = 30_000;
const PASSWORD = 'R019Shortage-authz-123!';
const AS_OF = '2026-03-15';
const unique = (prefix: string) =>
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

interface Row {
  [key: string]: unknown;
}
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
  expect(response.status, `期望 ${status}，实际 ${response.status}：${body._text}`).toBe(status);
  return body;
}

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
  connection?: Parameters<typeof createEmployee>[0],
): Promise<{ session: TestSession; id: string }> {
  const username = unique('r019s');
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username.toLowerCase()}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [role] },
    })),
    201,
  );
  const id = String((created.data as Row | undefined)?.id ?? created.id ?? '');
  expect(id).not.toBe('');
  const authz = testApp.application.container.resolve(authorizationToken);
  // staff 本身就是目标角色时不能把基线指派撤掉；其它角色才撤，避免多出写权限。
  if (role !== 'staff') {
    for (const assignment of await authz.permissionSets.listAssignments('staff')) {
      if (assignment.subject.type === 'user' && assignment.subject.id === id) {
        await authz.permissionSets.revoke(assignment.id);
      }
    }
  }
  if (connection !== undefined) await createEmployee(connection, id);
  return { id, session: await signIn(testApp, { username, password: PASSWORD }) };
}

async function fixture(
  admin: TestSession,
): Promise<{ productId: string; itemId: string; queryId: string }> {
  const unit = unique('U');
  await expectStatus(await admin.fetch('/units', write({ code: unit, name: '单位' })), 201);
  const product = await expectStatus(
    await admin.fetch('/items', write({ name: unique('成品'), itemType: 'product', unitCode: unit })),
    201,
  );
  const item = await expectStatus(
    await admin.fetch('/items', write({
      name: unique('配件'), itemType: 'material', unitCode: unit,
      basePurchasePrice: 12.5, baseSalesPrice: 99,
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
      queryDate: AS_OF,
      products: [{ productId: product.id, sets: 2 }],
    })),
    201,
  );
  return {
    productId: String(product.id),
    itemId: String(item.id),
    queryId: String(created.id),
  };
}

test('R-019 加片二 验收9: 仓管/质量/财务六端点全 403 且响应无 items，非法内容也先 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin);
  for (const role of ['warehouse', 'quality_inspector', 'finance'] as const) {
    const { session } = await makeUser(admin, testApp, role);
    const paths: readonly [string, RequestInit][] = [
      ['/material-shortages', get()],
      [`/material-shortages/${f.queryId}`, get()],
      // zod 合法但业务不合法（成品 id 不存在）：先授权后读内容的证据。
      ['/material-shortages', write({
        queryDate: AS_OF, products: [{ productId: 'NOT-A-REAL-ID', sets: 1 }],
      })],
      [`/${'material-shortages'}/${f.queryId}`, write({ products: [] }, 'PATCH')],
      [`/${'material-shortages'}/${f.queryId}/convert`, write({ departmentId: 'NO-DEPT' })],
      [`/${'material-shortages'}/${f.queryId}/void`, write()],
    ];
    for (const [path, options] of paths) {
      const response = await session.fetch(path, options);
      expect(response.status, `${role} ${path} 应先被授权拒绝`).toBe(403);
      const body = await bodyOf(response);
      expect(body.items, `${role} ${path} 不该回 items`).toBeUndefined();
      expect((body.error as Row | undefined)?.reason)
        .not.toBe('SHORTAGE_PRODUCT_INVALID');
    }
  }
}, TIMEOUT);

test('R-019 加片二 验收9: craft / purchase 只读，planning / staff 可写；staff 读别人 404', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin);
  for (const role of ['craft', 'purchase'] as const) {
    const { session } = await makeUser(admin, testApp, role);
    expectStatus(await session.fetch('/material-shortages', get()), 200);
    expectStatus(await session.fetch(`/material-shortages/${f.queryId}`, get()), 200);
    expect((await session.fetch('/material-shortages', write({
      queryDate: AS_OF, products: [{ productId: f.productId, sets: 1 }],
    }))).status).toBe(403);
    expect((await session.fetch(`/material-shortages/${f.queryId}`, write({
      products: [],
    }, 'PATCH'))).status).toBe(403);
  }
  for (const role of ['planning', 'staff'] as const) {
    const { session } = await makeUser(admin, testApp, role, connection);
    expectStatus(await session.fetch('/material-shortages', write({
      queryDate: AS_OF, products: [{ productId: f.productId, sets: 1 }],
    })), 201);
  }
  // staff A 建的单，staff B 按建单人收窄读不到。
  const staffA = await makeUser(admin, testApp, 'staff', connection);
  const mine = await expectStatus(await staffA.session.fetch('/material-shortages', write({
    queryDate: AS_OF, products: [{ productId: f.productId, sets: 1 }],
  })), 201);
  const staffB = await makeUser(admin, testApp, 'staff', connection);
  const other = await staffB.session.fetch(`/material-shortages/${String(mine.id)}`, get());
  expect(other.status).toBe(404);
  expect(((await bodyOf(other)).error as Row | undefined)?.reason).toBe('SHORTAGE_NOT_FOUND');
  // 本人可读。
  expectStatus(await staffA.session.fetch(`/material-shortages/${String(mine.id)}`, get()), 200);
}, TIMEOUT);

test('发起范围收窄：staff 能记缺料、看自己的缺料，但不能把缺料转请购', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin);
  const { session } = await makeUser(admin, testApp, 'staff', connection);
  const created = await expectStatus(await session.fetch('/material-shortages', write({
    queryDate: AS_OF, products: [{ productId: f.productId, sets: 2 }],
  })), 201);
  const queryId = String(created.id);
  expectStatus(await session.fetch(`/material-shortages/${queryId}`, get()), 200);

  const before = await connection.query.selectFrom('purchaseRequests').select('id').execute();
  // departmentId 故意非法：授权先于内容，403 而不是业务校验错。
  const denied = await session.fetch(`/material-shortages/${queryId}/convert`,
    write({ departmentId: 'NO-DEPT' }));
  expect(denied.status, 'staff 不能把缺料转请购').toBe(403);
  expect(((await bodyOf(denied)).error as Row | undefined)?.reason)
    .not.toBe('SHORTAGE_DEPARTMENT_INVALID');
  const after = await connection.query.selectFrom('purchaseRequests').select('id').execute();
  expect(after.length, '没有生成请购单').toBe(before.length);
  const stored = await connection.query
    .selectFrom('materialShortageQueries').select('status')
    .where('id', '=', queryId).executeTakeFirst();
  expect(stored?.status, '缺料单状态不变').toBe('draft');
}, TIMEOUT);

test('发起范围裁决：purchase 与 planning 能把缺料转请购，staff 仍 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin);
  const departmentTag = unique('DEPT');
  const createdDepartment = await expectStatus(
    await admin.fetch('/departments', write({
      title: `转请购部${departmentTag}`, code: departmentTag, kind: 'department',
    })),
    201,
  );
  const departmentId = String(
    ((createdDepartment.data as Row | undefined)?.id ?? createdDepartment.id) as string,
  );
  await connection.query.updateTable('departments').set({ active: true })
    .where('id', '=', departmentId).execute();

  const staff = await makeUser(admin, testApp, 'staff', connection);
  const buyer = await makeUser(admin, testApp, 'purchase', connection);
  const planner = await makeUser(admin, testApp, 'planning', connection);

  const makeQuery = async (): Promise<string> => {
    const row = await expectStatus(await admin.fetch('/material-shortages', write({
      queryDate: AS_OF, products: [{ productId: f.productId, sets: 2 }],
    })), 201);
    return String(row.id);
  };

  const blockedId = await makeQuery();
  const before = await connection.query.selectFrom('purchaseRequests').select('id').execute();
  expect((await staff.session.fetch(`/material-shortages/${blockedId}/convert`,
    write({ departmentId }))).status).toBe(403);
  expect((await connection.query.selectFrom('purchaseRequests').select('id').execute()).length)
    .toBe(before.length);
  expect((await connection.query.selectFrom('materialShortageQueries').select('status')
    .where('id', '=', blockedId).executeTakeFirst())?.status).toBe('draft');

  for (const role of ['purchase', 'planning'] as const) {
    const session = role === 'purchase' ? buyer.session : planner.session;
    const queryId = await makeQuery();
    // convert 端点既有契约是 200 + purchaseRequestIds（不是 201），只验成功与落库。
    const converted = await expectStatus(
      await session.fetch(`/material-shortages/${queryId}/convert`, write({ departmentId })),
      200,
    );
    const ids = (converted.purchaseRequestIds as string[]) ?? [];
    expect(ids.length, `${role} 转请购生成了请购单`).toBeGreaterThan(0);
    for (const id of ids) {
      const row = await connection.query.selectFrom('purchaseRequests').select('id')
        .where('id', '=', id).executeTakeFirst();
      expect(row, `${role} 生成的请购单落库`).toBeDefined();
    }
    expect((await connection.query.selectFrom('materialShortageQueries').select('status')
      .where('id', '=', queryId).executeTakeFirst())?.status).toBe('converted');
  }
}, TIMEOUT);

test('R-019 加片二 验收10: item 恰好五列，无基准价、建单人、联系方式、部门与仓库地址', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin);
  const detail = await bodyOf(await admin.fetch(`/material-shortages/${f.queryId}`, get()));
  const line = ((detail.lines as Row[]) ?? [])[0]!;
  expect(Object.keys(line.item as Row).sort()).toEqual([
    'code', 'id', 'name', 'spec', 'unitCode',
  ]);
  const text = JSON.stringify(detail);
  for (const forbidden of [
    'basePurchasePrice', 'baseSalesPrice', 'createdById', 'email', 'phone',
    'department', 'warehouseAddress',
  ]) {
    expect(text, `响应不该出现 ${forbidden}`).not.toContain(forbidden);
  }
  const expectedLineKeys = [
    'demandQty', 'id', 'item', 'itemId', 'onHandQty', 'productRowId',
    'purchaseRequestId', 'selected', 'sets', 'shortageQty',
  ].sort();
  expect(Object.keys(line).sort()).toEqual(expectedLineKeys);
}, TIMEOUT);

test('R-019 加片二 资源声明: 三张表无删除动作，动作清单与角色授权钉住', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const actionsOf = (id: string): readonly string[] =>
    authz.compositeResources.list()
      .find((resource) => resource.name === id)
      ?.actions.map((action) => action.name)
      .sort() ?? [];
  expect(actionsOf('materialShortages')).toEqual(['convert', 'create', 'update', 'view', 'void']);
  for (const table of ['materialShortageQueries', 'materialShortageProducts', 'materialShortageLines']) {
    const definition = authz.database.collections.list().find((entry) => entry.name === table);
    expect(definition, `${table} 未登记`).toBeDefined();
    expect(definition?.actions, `${table} 不该登记删除`).not.toContain('delete');
  }

  const grantsOf = async (key: string): Promise<readonly Row[]> =>
    JSON.parse(JSON.stringify((await authz.permissionSets.get(key))?.grants ?? [])) as Row[];
  const actionsFor = async (key: string): Promise<readonly string[]> => {
    const grants = (await grantsOf(key)).filter(
      (entry) =>
        (entry.resource as Row).type === 'composite' &&
        (entry.resource as Row).id === 'materialShortages',
    );
    expect(grants.length, `${key} 缺缺料授权`).toBeGreaterThan(0);
    return grants.flatMap((grant) => (grant.actions as Row[]).map((action) => String(action.action)))
      .sort();
  };
  expect(await actionsFor('planning')).toEqual(['convert', 'create', 'update', 'view', 'void']);
  expect(await actionsFor('staff')).toEqual(['create', 'update', 'view', 'void']);
  expect(await actionsFor('craft')).toEqual(['view']);
  expect(await actionsFor('purchase')).toEqual(['convert', 'view']);
  for (const key of ['warehouse', 'quality_inspector', 'finance', 'sales', 'quality_manager']) {
    expect(
      (await grantsOf(key)).some((entry) => (entry.resource as Row).id === 'materialShortages'),
      `${key} 不该有缺料资源`,
    ).toBe(false);
  }
}, TIMEOUT);
