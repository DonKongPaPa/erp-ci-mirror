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
 * R-023 复刻补齐（第三批）RS-MFG-012：工单复制。
 * 新单号、status=issued；复制计划数、需求日期、优先级、负责人、锁版 BOM 与工序行；
 * 报工与良品数不复制；源工单 404 / 已关闭 422 WORK_ORDER_NOT_COPYABLE；
 * 授权要 workOrders.create + view。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const PASSWORD = 'R023-wo-copy-123!';

async function makeRoleUser(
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

async function seedBom(
  connection: { query: { insertInto(table: string): { values(value: Row): { execute(): Promise<unknown> } } } },
  productId: string,
): Promise<string> {
  const id = randomUUID();
  await connection.query.insertInto('boms').values({
    id,
    docNo: `BOM-${unique('R')}`,
    version: '1.0',
    productId,
    isDefault: false,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    status: 'active',
    remark: '',
    createdById: 'r023-copy-test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
  return id;
}

async function seedRoute(
  connection: { query: { insertInto(table: string): { values(value: Row): { execute(): Promise<unknown> } } } },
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
    createdById: 'r023-copy-test',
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

test('RS-MFG-012: 复制成新工单，单号不同、计划与工序一致，报工与良品数为 0', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = randomUUID();
  const operationId = randomUUID();
  const routeId = await seedRoute(connection, productId, [operationId]);
  const bomId = await seedBom(connection, productId);
  const ownerUserId = randomUUID();
  await createEmployee(connection, ownerUserId);
  const shiftId = `shift-${randomUUID().slice(0, 8)}`;
  await connection.query.insertInto('shifts').values({
    id: shiftId,
    title: '编造的白班',
    startMinute: 480,
    endMinute: 1080,
    active: true,
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  }).execute();
  const defect = await admin.fetch('/defect-items', write({ name: '编造的不良项' }));
  expect(defect.status).toBe(201);
  const defectItemId = String((await jsonOf(defect)).id);

  const created = await admin.fetch('/work-orders', write({
    productId,
    planQty: 100,
    demandDate: '2026-03-01',
    priority: 'urgent',
    ownerUserId,
    processRouteId: routeId,
    operations: [{ operationId, planQty: 100 }],
  }));
  expect(created.status, `建单失败：${await created.clone().text()}`).toBe(201);
  const source = await jsonOf(created);
  const sourceOperation = (source.operations as Row[])[0]!;
  expect((source.lockedBom as Row).bomId).toBe(bomId);

  // 源单先报工，确认复制不带走报工与良品数。
  expect((await admin.fetch(`/work-orders/${String(source.id)}/online`, write())).status).toBe(200);
  const report = await admin.fetch('/work-reports', write({
    workOrderOperationId: String(sourceOperation.id),
    shiftId,
    employeeUserId: ownerUserId,
    goodQty: 40,
    badQty: 5,
    defectItemId,
  }));
  expect(report.status, `报工失败：${await report.clone().text()}`).toBe(201);
  const reportId = String((await jsonOf(report)).id);
  expect((await admin.fetch(`/work-reports/${reportId}/post`, write())).status).toBe(200);

  const copied = await admin.fetch(`/work-orders/${String(source.id)}/copy`, write());
  expect(copied.status, `复制失败：${await copied.clone().text()}`).toBe(201);
  const copy = await jsonOf(copied);
  expect(copy.id).not.toBe(source.id);
  expect(copy.docNo).not.toBe(source.docNo);
  expect(copy).toMatchObject({
    status: 'issued',
    planQty: 100,
    demandDate: '2026-03-01',
    priority: 'urgent',
    lockedBomVersion: '1.0',
    salesOrderId: null,
    internalProductionOrderId: null,
  });
  expect(copy.owner).toEqual({ userId: ownerUserId, name: expect.any(String) });
  const copyOperation = (copy.operations as Row[])[0]!;
  expect(copyOperation).toMatchObject({
    operationId,
    stepNo: 1,
    planQty: 100,
    goodQty: 0,
    badQty: 0,
    reopenCount: 0,
    status: 'issued',
  });

  const reportsOfCopy = await connection.query
    .selectFrom('workReports')
    .select(['id'])
    .where('workOrderId', '=', String(copy.id))
    .execute();
  expect(reportsOfCopy, '新单不复制报工').toEqual([]);
  const reportsOfSource = await connection.query
    .selectFrom('workReports')
    .select(['id'])
    .where('workOrderId', '=', String(source.id))
    .execute();
  expect(reportsOfSource).toHaveLength(1);

  // 复制的摘要只在 reason 里带来源单号。
  const logs = await connection.query
    .selectFrom('operationLogs')
    .select(['action', 'docId', 'reason', 'changeSummary'])
    .where('action', '=', 'copy')
    .execute();
  const copyLog = logs.find((entry) => String(entry.docId) === String(copy.id));
  expect(copyLog, '复制应落一条操作记录').toBeDefined();
  expect(String(copyLog!.reason)).toContain(String(source.docNo));
  expect(JSON.parse(String(copyLog!.changeSummary)).changed).toEqual(
    expect.arrayContaining([{ field: 'status', after: 'issued' }]),
  );

  // demandDate 可覆盖；锁版 BOM 沿用源工单，不按新日期重找。
  const moved = await admin.fetch(`/work-orders/${String(source.id)}/copy`, write({
    demandDate: '2026-04-01',
  }));
  expect(moved.status, `带日期复制失败：${await moved.clone().text()}`).toBe(201);
  const movedRow = await jsonOf(moved);
  expect(movedRow.demandDate).toBe('2026-04-01');
  expect(movedRow.lockedBomVersion).toBe('1.0');
});

test('RS-MFG-012: 源单不存在 404，已关闭源单 422 WORK_ORDER_NOT_COPYABLE', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const missing = await admin.fetch(`/work-orders/${randomUUID()}/copy`, write());
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('WO_NOT_FOUND');

  const productId = randomUUID();
  await seedBom(connection, productId);
  const created = await admin.fetch('/work-orders', write({
    productId,
    planQty: 10,
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  await connection.query
    .updateTable('workOrders')
    .set({ status: 'closed' })
    .where('id', '=', id)
    .execute();

  const closed = await admin.fetch(`/work-orders/${id}/copy`, write());
  expect(closed.status).toBe(422);
  expect((await jsonOf(closed)).error?.reason).toBe('WORK_ORDER_NOT_COPYABLE');
});

test('RS-MFG-012: 复制要 create 与 view；车间与采购 403', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const productId = randomUUID();
  await seedBom(connection, productId);
  const created = await admin.fetch('/work-orders', write({
    productId,
    planQty: 10,
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);

  const shop = await makeRoleUser(admin, testApp, 'r023copyshop', 'production');
  const purchase = await makeRoleUser(admin, testApp, 'r023copypurchase', 'purchase');
  for (const session of [shop, purchase]) {
    const response = await session.fetch(`/work-orders/${id}/copy`, write());
    expect(response.status).toBe(403);
  }
  // 车间读得动源单，403 只来自没有 create。
  expect((await shop.fetch(`/work-orders/${id}`, get())).status).toBe(200);
});
