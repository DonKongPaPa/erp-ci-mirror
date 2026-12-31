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

test('R-155 S2: 内部生产单下达带工艺流程工序，校验沿用工单既有规则', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r155s2plan', 'planning');
  const departmentId = await seedDepartment(connection);
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const productId = randomUUID();
  const operationA = randomUUID();
  const operationB = randomUUID();
  const outside = randomUUID();
  const routeId = await seedRoute(connection, productId, [operationA, operationB]);
  await seedBom(connection, productId, '1.0', '2026-01-01');

  const createOrder = async (): Promise<string> => {
    const created = await planner.fetch('/internal-production-orders', write({
      demandDate: '2026-03-01',
      productionDepartmentId: departmentId,
      productionUserId,
      lines: [{ section: 'product', itemId: productId, plannedQty: 20, note: null }],
    }));
    expect(created.status, `建单失败：${await created.clone().text()}`).toBe(201);
    return String((await jsonOf(created)).id);
  };

  // 带流程与工序下达：工单带出工序行，步序取流程步骤。
  const orderId = await createOrder();
  const issued = await planner.fetch(`/internal-production-orders/${orderId}/issue`, write({
    processRouteId: routeId,
    operations: [
      { operationId: operationB, planQty: 12 },
      { operationId: operationA, planQty: 20 },
    ],
  }));
  expect(issued.status, `下达失败：${await issued.clone().text()}`).toBe(200);
  const workOrderId = String(((await jsonOf(issued)).workOrderIds as string[])[0]);
  const workOrder = await jsonOf(await planner.fetch(`/work-orders/${workOrderId}`, get()));
  const operations = (workOrder.operations as Row[])
    .sort((left, right) => Number(left.stepNo) - Number(right.stepNo));
  expect(operations.map((operation) => ({
    operationId: operation.operationId,
    stepNo: operation.stepNo,
    planQty: operation.planQty,
    status: operation.status,
  }))).toEqual([
    { operationId: operationA, stepNo: 1, planQty: 20, status: 'issued' },
    { operationId: operationB, stepNo: 2, planQty: 12, status: 'issued' },
  ]);

  // 校验复用 POST /work-orders 的既有规则；失败整单回滚，内部生产单保持 draft、不建工单。
  const cases: readonly { body: Row; status: number; reason: string }[] = [
    {
      body: { operations: [{ operationId: operationA, planQty: 20 }] },
      status: 422,
      reason: 'WO_OPERATION_NOT_IN_ROUTE',
    },
    {
      body: { processRouteId: routeId, operations: [{ operationId: outside, planQty: 20 }] },
      status: 422,
      reason: 'WO_OPERATION_NOT_IN_ROUTE',
    },
    {
      body: {
        processRouteId: routeId,
        operations: [
          { operationId: operationA, planQty: 20 },
          { operationId: operationA, planQty: 10 },
        ],
      },
      status: 400,
      reason: 'WO_INVALID_INPUT',
    },
    {
      body: { processRouteId: routeId, operations: [{ operationId: operationA, planQty: 0 }] },
      status: 400,
      reason: 'WO_INVALID_INPUT',
    },
  ];
  for (const one of cases) {
    const draftId = await createOrder();
    const response = await planner.fetch(`/internal-production-orders/${draftId}/issue`, write(one.body));
    expect(response.status, `下达应回 ${one.status}：${JSON.stringify(one.body)}`).toBe(one.status);
    expect((await jsonOf(response)).error?.reason).toBe(one.reason);
    const detail = await jsonOf(await planner.fetch(`/internal-production-orders/${draftId}`, get()));
    expect(detail.status, '校验失败不应下达').toBe('draft');
    const children = await jsonOf(
      await planner.fetch(`/work-orders?internalProductionOrderId=${draftId}`, get()),
    );
    expect((children.items as Row[]).length, '校验失败不应建工单').toBe(0);
  }
}, 60_000);

test('R-155 S2: 0 工序工单不允许上线，给出明确提示；有工序照常上线', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = randomUUID();
  await seedBom(connection, productId, '1.0', '2026-01-01');

  const withoutOps = await admin.fetch('/work-orders', write({ productId, planQty: 10 }));
  expect(withoutOps.status, `建工单失败：${await withoutOps.clone().text()}`).toBe(201);
  const emptyId = String((await jsonOf(withoutOps)).id);
  const rejected = await admin.fetch(`/work-orders/${emptyId}/online`, write());
  expect(rejected.status).toBe(422);
  const rejectedBody = await jsonOf(rejected);
  expect(rejectedBody.error?.reason).toBe('WO_NO_OPERATIONS');
  const message = String(rejectedBody.error?.localizedMessage?.message ?? '');
  expect(message).toContain('工序');
  expect(message).toContain('上线');
  expect(message).not.toContain('Production rule violated');
  const still = await jsonOf(await admin.fetch(`/work-orders/${emptyId}`, get()));
  expect(still.status, '被拒后工单状态不应变化').toBe('issued');

  // 对照组：带工序的工单照常上线。
  const operationId = randomUUID();
  const routeId = await seedRoute(connection, productId, [operationId]);
  const withOps = await admin.fetch('/work-orders', write({
    productId, planQty: 10, processRouteId: routeId,
    operations: [{ operationId, planQty: 10 }],
  }));
  expect(withOps.status, `建工单失败：${await withOps.clone().text()}`).toBe(201);
  const online = await admin.fetch(`/work-orders/${String((await jsonOf(withOps)).id)}/online`, write());
  expect(online.status).toBe(200);
  expect((await jsonOf(online)).status).toBe('online');
});

test('R-155 S5: 下达请求体 routesByItemId 按成品映射流程与工序（命中/回落/0 工序/形状/多行/回滚）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r155s5plan', 'planning');
  const departmentId = await seedDepartment(connection);
  const productionUserId = randomUUID();
  await createEmployee(connection, productionUserId);
  const productA = randomUUID();
  const productB = randomUUID();
  const productC = randomUUID();
  const opA1 = randomUUID();
  const opA2 = randomUUID();
  const opB1 = randomUUID();
  const opC1 = randomUUID();
  const routeA = await seedRoute(connection, productA, [opA1, opA2]);
  const routeB = await seedRoute(connection, productB, [opB1]);
  await seedRoute(connection, productC, [opC1]);
  for (const productId of [productA, productB, productC]) {
    await seedBom(connection, productId, '1.0', '2026-01-01');
  }

  const createOrder = async (lines: readonly Row[]): Promise<string> => {
    const created = await planner.fetch('/internal-production-orders', write({
      demandDate: '2026-03-01',
      productionDepartmentId: departmentId,
      productionUserId,
      lines,
    }));
    expect(created.status, `建单失败：${await created.clone().text()}`).toBe(201);
    return String((await jsonOf(created)).id);
  };
  const lineOf = (itemId: string, plannedQty: number): Row => ({
    section: 'product', itemId, plannedQty, note: null,
  });
  const issue = async (id: string, body?: Row): Promise<Response> =>
    planner.fetch(
      `/internal-production-orders/${id}/issue`,
      body === undefined
        ? { method: 'POST', headers: { origin: 'http://localhost' } }
        : write(body),
    );
  const workOrderOf = async (workOrderId: string): Promise<{ productId: string; operations: Row[] }> => {
    const detail = await jsonOf(await planner.fetch(`/work-orders/${workOrderId}`, get()));
    const operations = (detail.operations as Row[])
      .map((operation) => ({
        operationId: operation.operationId,
        stepNo: operation.stepNo,
        planQty: operation.planQty,
      }))
      .sort((left, right) => Number(left.stepNo) - Number(right.stepNo));
    return { productId: String(detail.productId), operations };
  };

  // 命中：按成品查表，条目里的流程与工序一起生效，planQty 取显式值不乘行计划数。
  const hitId = await createOrder([lineOf(productA, 20)]);
  const hit = await issue(hitId, {
    routesByItemId: {
      [productA]: {
        processRouteId: routeA,
        operations: [
          { operationId: opA2, planQty: 7 },
          { operationId: opA1, planQty: 20 },
        ],
      },
    },
  });
  expect(hit.status, `命中映射下达失败：${await hit.clone().text()}`).toBe(200);
  const hitWorkOrderId = String(((await jsonOf(hit)).workOrderIds as string[])[0]);
  expect((await workOrderOf(hitWorkOrderId)).operations).toEqual([
    { operationId: opA1, stepNo: 1, planQty: 20 },
    { operationId: opA2, stepNo: 2, planQty: 7 },
  ]);

  // 多成品行各用各的流程：不再因单一 processRouteId 422 回滚。
  const multiId = await createOrder([lineOf(productA, 10), lineOf(productB, 30)]);
  const multi = await issue(multiId, {
    routesByItemId: {
      [productA]: {
        processRouteId: routeA,
        operations: [{ operationId: opA1, planQty: 10 }],
      },
      [productB]: {
        processRouteId: routeB,
        operations: [{ operationId: opB1, planQty: 30 }],
      },
    },
  });
  expect(multi.status, `多成品行下达失败：${await multi.clone().text()}`).toBe(200);
  const multiWorkOrderIds = (await jsonOf(multi)).workOrderIds as string[];
  expect(multiWorkOrderIds).toHaveLength(2);
  const multiOrders = await Promise.all(multiWorkOrderIds.map(workOrderOf));
  expect(multiOrders.map((one) => one.productId).sort()).toEqual([productA, productB].sort());
  const multiByProduct = new Map(multiOrders.map((one) => [one.productId, one.operations]));
  expect(multiByProduct.get(productA)).toEqual([
    { operationId: opA1, stepNo: 1, planQty: 10 },
  ]);
  expect(multiByProduct.get(productB)).toEqual([
    { operationId: opB1, stepNo: 1, planQty: 30 },
  ]);

  // 同一成品多行：两张工单都用同一条目、各写各的工序行（唯一约束是 (workOrderId, operationId)）。
  const sameItemId = await createOrder([lineOf(productA, 5), lineOf(productA, 8)]);
  const sameItem = await issue(sameItemId, {
    routesByItemId: {
      [productA]: {
        processRouteId: routeA,
        operations: [{ operationId: opA1, planQty: 5 }],
      },
    },
  });
  expect(sameItem.status, `同成品多行下达失败：${await sameItem.clone().text()}`).toBe(200);
  const sameWorkOrderIds = (await jsonOf(sameItem)).workOrderIds as string[];
  expect(sameWorkOrderIds).toHaveLength(2);
  expect(sameWorkOrderIds[0]).not.toBe(sameWorkOrderIds[1]);
  for (const workOrderId of sameWorkOrderIds) {
    expect((await workOrderOf(workOrderId)).operations).toEqual([
      { operationId: opA1, stepNo: 1, planQty: 5 },
    ]);
  }
  const sameOperationRows = await connection.query
    .selectFrom('workOrderOperations')
    .select(['workOrderId', 'operationId'])
    .where('workOrderId', 'in', sameWorkOrderIds)
    .execute();
  expect(sameOperationRows).toHaveLength(2);

  // 未命中回落顶层：productA 走映射、productB 走顶层 processRouteId + operations。
  const fallbackId = await createOrder([lineOf(productA, 10), lineOf(productB, 30)]);
  const fallback = await issue(fallbackId, {
    processRouteId: routeB,
    operations: [{ operationId: opB1, planQty: 30 }],
    routesByItemId: {
      [productA]: {
        processRouteId: routeA,
        operations: [{ operationId: opA2, planQty: 10 }],
      },
    },
  });
  expect(fallback.status, `回落顶层下达失败：${await fallback.clone().text()}`).toBe(200);
  const fallbackOrders = await Promise.all(
    ((await jsonOf(fallback)).workOrderIds as string[]).map(workOrderOf),
  );
  const fallbackByProduct = new Map(fallbackOrders.map((one) => [one.productId, one.operations]));
  expect(fallbackByProduct.get(productA)).toEqual([
    { operationId: opA2, stepNo: 2, planQty: 10 },
  ]);
  expect(fallbackByProduct.get(productB)).toEqual([
    { operationId: opB1, stepNo: 1, planQty: 30 },
  ]);

  // 两者都没有 → 0 工序（保持 S2 现状）；裸空 body（无 JSON）合法。
  const zeroId = await createOrder([lineOf(productA, 10)]);
  const zero = await issue(zeroId);
  expect(zero.status, `空 body 下达失败：${await zero.clone().text()}`).toBe(200);
  const zeroWorkOrderId = String(((await jsonOf(zero)).workOrderIds as string[])[0]);
  expect((await workOrderOf(zeroWorkOrderId)).operations).toEqual([]);

  // 只带顶层 processRouteId + operations 的旧行为不变（回归）。
  const legacyId = await createOrder([lineOf(productA, 20)]);
  const legacy = await issue(legacyId, {
    processRouteId: routeA,
    operations: [{ operationId: opA2, planQty: 20 }],
  });
  expect(legacy.status, `旧顶层下达失败：${await legacy.clone().text()}`).toBe(200);
  const legacyWorkOrderId = String(((await jsonOf(legacy)).workOrderIds as string[])[0]);
  expect((await workOrderOf(legacyWorkOrderId)).operations).toEqual([
    { operationId: opA2, stepNo: 2, planQty: 20 },
  ]);

  // 映射条目里只给流程不给工序 → 与顶层同口径，0 工序；
  // 只给工序不给流程 → 422 WO_OPERATION_NOT_IN_ROUTE。
  const routeOnlyId = await createOrder([lineOf(productA, 10)]);
  const routeOnly = await issue(routeOnlyId, {
    routesByItemId: { [productA]: { processRouteId: routeA } },
  });
  expect(routeOnly.status, `只给流程下达失败：${await routeOnly.clone().text()}`).toBe(200);
  const routeOnlyWorkOrderId = String(((await jsonOf(routeOnly)).workOrderIds as string[])[0]);
  expect((await workOrderOf(routeOnlyWorkOrderId)).operations).toEqual([]);
  const opsOnlyId = await createOrder([lineOf(productA, 10)]);
  const opsOnly = await issue(opsOnlyId, {
    routesByItemId: { [productA]: { operations: [{ operationId: opA1, planQty: 10 }] } },
  });
  expect(opsOnly.status).toBe(422);
  expect((await jsonOf(opsOnly)).error?.reason).toBe('WO_OPERATION_NOT_IN_ROUTE');

  // 失败整单回滚：第一行命中有效流程、第二行给流程外操作 → 422，单保持 draft、不建工单。
  const rollbackId = await createOrder([lineOf(productA, 10), lineOf(productB, 10)]);
  const rollback = await issue(rollbackId, {
    routesByItemId: {
      [productA]: {
        processRouteId: routeA,
        operations: [{ operationId: opA1, planQty: 10 }],
      },
      [productB]: {
        processRouteId: routeB,
        operations: [{ operationId: opC1, planQty: 10 }],
      },
    },
  });
  expect(rollback.status).toBe(422);
  expect((await jsonOf(rollback)).error?.reason).toBe('WO_OPERATION_NOT_IN_ROUTE');
  const rollbackDetail = await jsonOf(
    await planner.fetch(`/internal-production-orders/${rollbackId}`, get()),
  );
  expect(rollbackDetail.status, '校验失败不应下达').toBe('draft');
  const rollbackChildren = await jsonOf(
    await planner.fetch(`/work-orders?internalProductionOrderId=${rollbackId}`, get()),
  );
  expect((rollbackChildren.items as Row[]).length, '校验失败不应建工单').toBe(0);

  // 形状不对 → 400 INVALID_INPUT；单保持 draft、不建工单。
  const badShapes: readonly unknown[] = [
    { routesByItemId: [] },
    { routesByItemId: 'x' },
    { routesByItemId: { [productA]: 'x' } },
    { routesByItemId: { '': { processRouteId: routeA } } },
    { routesByItemId: { [productA]: { operations: [{ operationId: opA1, planQty: '10' }] } } },
    { routesByItemId: { [productA]: { processRouteId: 'x'.repeat(65) } } },
  ];
  for (const body of badShapes) {
    const badId = await createOrder([lineOf(productA, 10)]);
    const bad = await issue(badId, body as Row);
    expect(bad.status, `形状不对应回 400：${JSON.stringify(body)}`).toBe(400);
    expect((await jsonOf(bad)).error?.reason).toBe('INVALID_INPUT');
    const detail = await jsonOf(
      await planner.fetch(`/internal-production-orders/${badId}`, get()),
    );
    expect(detail.status, '形状不对不应下达').toBe('draft');
  }
}, 90_000);
