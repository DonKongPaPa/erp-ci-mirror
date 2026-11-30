// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createEmployee, get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-023 W3-3：内部生产单、四态流转、锁 BOM 版本、工序来源、人员只回标识与姓名。
 * 全部断言在真 Postgres 上跑；夹具都用编造的数据。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const PASSWORD = 'R023-wo-api-123!';

async function seedBom(
  connection: { query: { insertInto(table: string): { values(value: Row): { execute(): Promise<unknown> } } } },
  productId: string,
  version: string,
  effectiveFrom: string,
  effectiveTo: string | null = null,
): Promise<string> {
  const id = randomUUID();
  await connection.query.insertInto('boms').values({
    id,
    docNo: `BOM-${unique('R')}`,
    version,
    productId,
    isDefault: false,
    effectiveFrom,
    effectiveTo,
    status: 'active',
    remark: '',
    createdById: 'r023-work-orders-test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
  return id;
}

async function seedRoute(
  connection: {
    query: {
      insertInto(table: string): { values(value: Row): { execute(): Promise<unknown> } };
    };
  },
  productId: string,
  operationIds: readonly string[],
): Promise<string> {
  const routeId = randomUUID();
  await connection.query.insertInto('process_routes').values({
    id: routeId,
    docNo: `GY-${unique('R')}`,
    name: '编造的工艺路线',
    productId,
    active: true,
    createdById: 'r023-work-orders-test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
  for (const [index, operationId] of operationIds.entries()) {
    await connection.query.insertInto('process_route_steps').values({
      id: randomUUID(), routeId, operationId, stepNo: index + 1, note: null,
    }).execute();
  }
  return routeId;
}

async function seedDepartment(connection: Parameters<typeof createEmployee>[0]): Promise<string> {
  const id = randomUUID();
  await connection.query.insertInto('departments').values({
    id,
    title: '编造的生产部门',
    active: true,
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  }).execute();
  return id;
}

async function seedShift(connection: Parameters<typeof createEmployee>[0]): Promise<string> {
  const id = `shift-${randomUUID().slice(0, 8)}`;
  await connection.query.insertInto('shifts').values({
    id,
    title: '编造的白班',
    startMinute: 480,
    endMinute: 1080,
    active: true,
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  }).execute();
  return id;
}

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<TestSession> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

test('R-023 W3-3: 内部生产单建改下达，人员只回 { userId, name }，工单不回金额', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r023planner', 'planning');
  const departmentId = await seedDepartment(connection);
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const productId = randomUUID();
  const operationId = randomUUID();
  const routeId = await seedRoute(connection, productId, [operationId]);
  await seedBom(connection, productId, '1.0', '2026-01-01');

  const created = await planner.fetch('/internal-production-orders', write({
    demandDate: '2026-03-01',
    productionDepartmentId: departmentId,
    productionUserId,
    remark: '编造的内部生产单',
    lines: [
      { section: 'product', itemId: productId, plannedQty: 100, note: null },
      { section: 'material', itemId: randomUUID(), plannedQty: 200, note: null },
    ],
  }));
  expect(created.status, `建单失败：${await created.clone().text()}`).toBe(201);
  const order = await jsonOf(created);
  expect(order.status).toBe('draft');
  expect(order.productionUser).toEqual({ userId: productionUserId, name: '' });
  expect(Object.keys(order.productionUser as Row).sort()).toEqual(['name', 'userId']);

  const detail = await jsonOf(await planner.fetch(`/internal-production-orders/${String(order.id)}`, get()));
  expect((detail.lines as Row[]).map((line) => line.section).sort()).toEqual(['material', 'product']);

  const changed = await planner.fetch(`/internal-production-orders/${String(order.id)}`, write({
    remark: '改过的备注',
    lines: [{ section: 'product', itemId: productId, plannedQty: 80, note: null }],
  }, 'PATCH'));
  expect(changed.status, `改单失败：${await changed.clone().text()}`).toBe(200);
  const afterChange = await jsonOf(await planner.fetch(`/internal-production-orders/${String(order.id)}`, get()));
  expect(afterChange.remark).toBe('改过的备注');
  expect(afterChange.lines).toHaveLength(1);

  const issued = await planner.fetch(`/internal-production-orders/${String(order.id)}/issue`, write());
  expect(issued.status, `下达失败：${await issued.clone().text()}`).toBe(200);
  const workOrderIds = (await jsonOf(issued)).workOrderIds as string[];
  expect(workOrderIds).toHaveLength(1);
  const workOrder = await jsonOf(await planner.fetch(`/work-orders/${workOrderIds[0]}`, get()));
  expect(workOrder.status).toBe('issued');
  expect(workOrder.demandDate).toBe('2026-03-01');
  expect(workOrder.planQty).toBe(80);
  expect(workOrder.lockedBom).toMatchObject({ version: '1.0' });
  expect(workOrder.internalProductionOrderId).toBe(order.id);
  // 工单详情没有工价、单价、金额与客户资料。
  const text = JSON.stringify(workOrder);
  expect(text).not.toMatch(/unitPrice|price|amount|email|mobile|customerName/u);

  const again = await planner.fetch(`/internal-production-orders/${String(order.id)}/issue`, write());
  expect(again.status).toBe(422);
  expect((await jsonOf(again)).error?.reason).toBe('WO_STATE_INVALID');
  // 已下达的内部生产单不能再改。
  expect((await planner.fetch(`/internal-production-orders/${String(order.id)}`, write({
    remark: '不该改',
  }, 'PATCH'))).status).toBe(422);
  void routeId;
});

test('R-023 W3-3: 四态一路成功；closed / online 的反向动作 422，且没有 DELETE', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  // 报工人取会话身份：自己建用户拿到 id，再用同一 id 建在职员工。
  const shopUsername = unique('r023shop');
  const shopUser = await admin.fetch('/users', write({
    name: '编造的姓名',
    username: shopUsername,
    email: `${shopUsername.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: ['production'] },
  }));
  expect(shopUser.status, `建用户失败：${await shopUser.clone().text()}`).toBe(201);
  const shopBody = await jsonOf(shopUser);
  const shopUserId = String((shopBody.data as Row | undefined)?.id ?? shopBody.id ?? '');
  expect(shopUserId, '建用户响应应当带 id').not.toBe('');
  const shop = await signIn(testApp, { username: shopUsername, password: PASSWORD });
  const productId = randomUUID();
  const operationId = randomUUID();
  const routeId = await seedRoute(connection, productId, [operationId]);
  await seedBom(connection, productId, '1.0', '2026-01-01');
  const shiftId = await seedShift(connection);
  const employeeUserId = shopUserId;
  await createEmployee(connection, employeeUserId);
  const defect = await admin.fetch('/defect-items', write({ name: '编造的不良项' }));
  expect(defect.status).toBe(201);
  const defectItemId = String((await jsonOf(defect)).id);

  const created = await admin.fetch('/work-orders', write({
    productId,
    planQty: 100,
    processRouteId: routeId,
    operations: [{ operationId, planQty: 100 }],
  }));
  expect(created.status, `建工单失败：${await created.clone().text()}`).toBe(201);
  const workOrder = await jsonOf(created);
  const id = String(workOrder.id);
  const op = ((workOrder.operations as Row[])[0])!;
  expect(workOrder.status).toBe('issued');
  expect(op.stepNo).toBe(1);
  expect(op.goodQty).toBe(0);

  // issued 再上线一次可以；对 issued 重复 /issue 在内部生产单上另测，这里测 /online 的反向。
  expect((await shop.fetch(`/work-orders/${id}/online`, write())).status).toBe(200);
  const onlineAgain = await shop.fetch(`/work-orders/${id}/online`, write());
  expect(onlineAgain.status).toBe(422);
  expect((await jsonOf(onlineAgain)).error?.reason).toBe('WO_STATE_INVALID');

  const reported = await shop.fetch('/work-reports', write({
    workOrderOperationId: String(op.id),
    shiftId,
    employeeUserId,
    goodQty: 80,
    badQty: 20,
    defectItemId,
    simultaneousComplete: true,
  }));
  expect(reported.status, `报工失败：${await reported.clone().text()}`).toBe(201);
  expect((await shop.fetch(`/work-reports/${String((await jsonOf(reported)).id)}/post`, write())).status).toBe(200);

  expect((await shop.fetch(`/work-orders/${id}/complete`, write())).status).toBe(200);
  expect((await shop.fetch(`/work-orders/${id}/close`, write())).status).toBe(200);
  const closed = await jsonOf(await admin.fetch(`/work-orders/${id}`, get()));
  expect(closed.status).toBe('closed');

  const backwards = await shop.fetch(`/work-orders/${id}/online`, write());
  expect(backwards.status).toBe(422);
  expect((await jsonOf(backwards)).error?.reason).toBe('WO_STATE_INVALID');
  expect((await shop.fetch(`/work-orders/${id}/operations/${String(op.operationId)}/reopen`, write())).status).toBe(422);

  for (const path of [`/work-orders/${id}`, `/internal-production-orders/${randomUUID()}`]) {
    expect([404, 405], `DELETE ${path}`).toContain(
      (await admin.fetch(path, { method: 'DELETE', headers: { origin: 'http://localhost' } })).status,
    );
  }
});

test('R-023 W3-3: 锁 BOM 版本按 asOf=需求日期；无生效版本 422，锁版快照不可改', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = randomUUID();
  const aId = await seedBom(connection, productId, 'A', '2026-01-01', '2026-05-31');
  const bId = await seedBom(connection, productId, 'B', '2026-06-01');

  const march = await admin.fetch('/work-orders', write({
    productId, planQty: 10, demandDate: '2026-03-01',
  }));
  expect(march.status, `建单失败：${await march.clone().text()}`).toBe(201);
  const marchRow = await jsonOf(march);
  expect((marchRow.lockedBom as Row).bomId).toBe(aId);
  expect(marchRow.lockedBomVersion).toBe('A');

  const july = await admin.fetch('/work-orders', write({
    productId, planQty: 10, demandDate: '2026-07-01',
  }));
  expect(july.status, `建单失败：${await july.clone().text()}`).toBe(201);
  const julyRow = await jsonOf(july);
  expect(julyRow.lockedBomVersion).toBe('B');
  expect(julyRow.lockedBom).toMatchObject({ bomId: bId });
  // 六月以后展开仍按 A 版工单的锁版摘要，不受新版本影响。
  expect((await jsonOf(await admin.fetch(`/work-orders/${String(marchRow.id)}`, get()))).lockedBomVersion)
    .toBe('A');

  const noVersion = await admin.fetch('/work-orders', write({
    productId: randomUUID(), planQty: 10, demandDate: '2026-03-01',
  }));
  expect(noVersion.status).toBe(422);
  expect((await jsonOf(noVersion)).error?.reason).toBe('WO_BOM_NOT_EFFECTIVE');

  const notEditable = await admin.fetch('/work-orders', write({
    productId, planQty: 10, demandDate: '2026-03-01', lockedBomId: bId,
  }));
  expect(notEditable.status).toBe(422);
  expect((await jsonOf(notEditable)).error?.reason).toBe('WO_NOT_EDITABLE');
});

test('R-023 W3-3: 工序只能由工艺流程带出，流程外的 operationId 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = randomUUID();
  const inRoute = randomUUID();
  const outside = randomUUID();
  const routeId = await seedRoute(connection, productId, [inRoute]);
  await seedBom(connection, productId, '1.0', '2026-01-01');

  const good = await admin.fetch('/work-orders', write({
    productId, planQty: 30, processRouteId: routeId,
    operations: [
      { operationId: inRoute, planQty: 10 },
      { operationId: inRoute, planQty: 20 },
    ],
  }));
  expect(good.status).toBe(400);
  const duplicate = await jsonOf(good);
  expect(duplicate.error?.reason).toBe('WO_INVALID_INPUT');

  const valid = await admin.fetch('/work-orders', write({
    productId, planQty: 30, processRouteId: routeId,
    operations: [{ operationId: inRoute, planQty: 30 }],
  }));
  expect(valid.status, `建单失败：${await valid.clone().text()}`).toBe(201);
  expect(((await jsonOf(valid)).operations as Row[])[0]?.operationId).toBe(inRoute);

  const invalid = await admin.fetch('/work-orders', write({
    productId, planQty: 30, processRouteId: routeId,
    operations: [{ operationId: outside, planQty: 30 }],
  }));
  expect(invalid.status).toBe(422);
  expect((await jsonOf(invalid)).error?.reason).toBe('WO_OPERATION_NOT_IN_ROUTE');
});

test('非法计划数量 400，响应里的 message 是中文规则说明而非英文原话', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const response = await admin.fetch('/work-orders', write({
    productId: randomUUID(),
    planQty: 0,
  }));
  expect(response.status).toBe(400);
  const body = await jsonOf(response);
  expect(body.error?.reason).toBe('WO_INVALID_INPUT');
  const message = String(body.error?.localizedMessage?.message ?? '');
  expect(message).toContain('计划数量');
  expect(message).not.toContain('Production rule violated');
});

test('R-023 复刻补齐: POST /work-orders 收名称/计划起止/负责人/优先级，停用负责人 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r023fields', 'planning');
  const productId = randomUUID();
  await seedBom(connection, productId, '1.0', '2026-01-01');

  const activeUserId = randomUUID();
  await createEmployee(connection, activeUserId);
  const leftUserId = randomUUID();
  await createEmployee(connection, leftUserId, 'left');

  const created = await planner.fetch('/work-orders', write({
    productId,
    planQty: 100,
    name: '编造的工单名称',
    plannedStartAt: '2026-11-30T00:00:00.000Z',
    plannedEndAt: '2026-12-01T00:00:00.000Z',
    ownerUserId: activeUserId,
    priority: 'urgent',
  }));
  expect(created.status, `建单失败：${await created.clone().text()}`).toBe(201);
  const row = await jsonOf(created);
  expect(row).toMatchObject({
    name: '编造的工单名称',
    plannedStartAt: '2026-11-30T00:00:00.000Z',
    plannedEndAt: '2026-12-01T00:00:00.000Z',
    priority: 'urgent',
  });
  expect(row.owner).toEqual({ userId: activeUserId, name: activeUserId });
  expect(Object.keys(row.owner as Row).sort()).toEqual(['name', 'userId']);

  const rejected = await planner.fetch('/work-orders', write({
    productId,
    planQty: 100,
    ownerUserId: leftUserId,
  }));
  expect(rejected.status, `停用负责人应 422：${await rejected.clone().text()}`).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('WO_INVALID_INPUT');
});
