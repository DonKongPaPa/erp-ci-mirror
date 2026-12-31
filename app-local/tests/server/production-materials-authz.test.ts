// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createEmployee, get, jsonOf, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-020 加片三授权：车间建申请、仓管过账作废、质量只读、其余角色 deny；
 * 先授权后读内容；窄读只回三个键；人员与价格不外泄。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const PASSWORD = 'R020-materials-authz-123!';

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<TestSession> {
  const username = `${prefix}${randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase()}`;
  const created = await admin.fetch('/users', write({
    name: '编造的姓名', username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

async function fixture(testApp: Parameters<typeof signIn>[0], connection: Parameters<typeof createEmployee>[0]) {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = await createItem(connection);
  const materialId = await createItem(connection);
  const bomId = randomUUID();
  await connection.query.insertInto('boms').values({
    id: bomId, docNo: `BOM-${unique('R')}`, version: '1.0', productId,
    isDefault: true, effectiveFrom: '2026-01-01', effectiveTo: null,
    status: 'active', remark: '', createdById: 'r020-authz-test',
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
    code: unique('WH'), name: '编造的授权仓',
  }));
  const warehouseId = String((await jsonOf(warehouse)).id);
  const inbound = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId: materialId, warehouseId, qty: 100 }],
  }));
  expect((await admin.fetch(
    `/stock-docs/${String((await jsonOf(inbound)).id)}/post`, write(),
  )).status).toBe(200);
  return { admin, productId, materialId, workOrderId, warehouseId };
}

test('R-020 加片三：车间能建申请不能过账，仓管能过账不能建申请；先授权后读内容', async ({
  testApp, connection,
}) => {
  const { admin, materialId, workOrderId, warehouseId } = await fixture(testApp, connection);
  const shop = await makeUser(admin, testApp, unique('r020shop'), 'production');
  const store = await makeUser(admin, testApp, unique('r020store'), 'warehouse');
  const quality = await makeUser(admin, testApp, unique('r020quality'), 'quality_inspector');

  // 车间有 create：非法数量走业务规则 422，zod 不先回 400。
  const shopBad = await shop.fetch('/production-issues', write({
    workOrderId, warehouseId, lines: [{ itemId: materialId, qty: -1 }],
  }));
  expect(shopBad.status).toBe(422);
  expect((await jsonOf(shopBad)).error?.reason).toBe('ISSUE_QTY_INVALID');
  // 没有 create 的采购发同样的非法内容，必须先被授权挡成 403。
  const buyer = await makeUser(admin, testApp, unique('r020buyer'), 'purchase');
  const buyerBad = await buyer.fetch('/production-issues', write({
    workOrderId, warehouseId, lines: [{ itemId: materialId, qty: -1 }],
  }));
  expect(buyerBad.status).toBe(403);
  expect((await jsonOf(buyerBad)).items).toBeUndefined();

  const storeCreate = await store.fetch('/production-issues', write({
    workOrderId, warehouseId, lines: [{ itemId: materialId, qty: 5 }],
  }));
  expect(storeCreate.status).toBe(403);

  const created = await admin.fetch('/production-issues', write({
    workOrderId, warehouseId, lines: [{ itemId: materialId, qty: 5 }],
  }));
  expect(created.status).toBe(201);
  const issueId = String((await jsonOf(created)).id);
  expect((await shop.fetch(`/production-issues/${issueId}/post`, write())).status).toBe(403);
  const posted = await store.fetch(`/production-issues/${issueId}/post`, write());
  expect(posted.status, `仓管过账失败：${await posted.clone().text()}`).toBe(200);
  expect((await store.fetch(`/production-issues/${issueId}/void`, write({ reason: 'R080 录错了重复单' }))).status).toBe(200);
  expect((await quality.fetch(`/production-issues/${issueId}`, get())).status).toBe(200);
});

test('R-020 加片三：采购、销售、财务调全部本片端点 403 且无 items；窄读只给仓管', async ({
  testApp, connection,
}) => {
  const { admin, materialId, workOrderId, warehouseId } = await fixture(testApp, connection);
  const created = await admin.fetch('/production-issues', write({
    workOrderId, warehouseId, lines: [{ itemId: materialId, qty: 5 }],
  }));
  const issueId = String((await jsonOf(created)).id);
  const paths = [
    ['/production-issues', 'GET'],
    ['/production-issues', 'POST'],
    [` /production-issues/${issueId}`.trim(), 'PATCH'],
    [`/production-issues/${issueId}/post`, 'POST'],
    [`/production-issues/${issueId}/void`, 'POST'],
    ['/material-returns', 'GET'],
    ['/material-returns', 'POST'],
    ['/work-orders/receivable-options', 'GET'],
  ] as const;
  for (const role of ['purchase', 'sales', 'finance']) {
    const user = await makeUser(admin, testApp, unique(`r020${role}`), role);
    for (const [path, method] of paths) {
      const response = method === 'GET'
        ? await user.fetch(path, get())
        : await user.fetch(path, write({
          workOrderId, warehouseId, lines: [{ itemId: materialId, qty: 5 }],
        }, method));
      expect(response.status, `${role} ${method} ${path} 应为 403`).toBe(403);
      expect((await jsonOf(response)).items, '403 响应不能带 items').toBeUndefined();
    }
  }
  const shop = await makeUser(admin, testApp, unique('r020shop2'), 'production');
  expect((await shop.fetch('/work-orders/receivable-options', get())).status).toBe(403);
  const store = await makeUser(admin, testApp, unique('r020store2'), 'warehouse');
  const options = await store.fetch('/work-orders/receivable-options', get());
  expect(options.status).toBe(200);
  for (const row of (await jsonOf(options)).items as Row[]) {
    expect(Object.keys(row).sort()).toEqual(['docNo', 'product', 'receivableQty']);
    expect(JSON.stringify(row)).not.toMatch(/price|amount|email|mobile|employeeNo/u);
  }
});

test('R-020 加片三：明细 item 恰好五列，无基准价；响应没有邮箱、手机与工号', async ({
  testApp, connection,
}) => {
  const { admin, workOrderId, warehouseId, materialId } = await fixture(testApp, connection);
  const created = await admin.fetch('/production-issues', write({
    workOrderId, warehouseId, lines: [{ itemId: materialId, qty: 5 }],
  }));
  expect(created.status).toBe(201);
  const body = await jsonOf(created);
  const line = ((body.lines as Row[])[0] as Row);
  expect(Object.keys(line.item as Row).sort()).toEqual(['code', 'id', 'name', 'spec', 'unitCode']);
  expect(JSON.stringify(body)).not.toMatch(/basePurchasePrice|baseSalesPrice|email|mobile|employeeNo|createdBy/u);
});
