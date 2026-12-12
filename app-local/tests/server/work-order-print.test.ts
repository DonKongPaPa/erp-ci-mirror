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
import { get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-MFG-012：工单打印走 doc-print 的单据打印模式（GET 只读版式），
 * 授权沿用 workOrders.view；没有三联、金额与打印痕迹，不用 print-mark。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const PASSWORD = 'R023-wo-print-123!';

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
): Promise<{ id: string; docNo: string }> {
  const id = randomUUID();
  const docNo = `BOM-${unique('R')}`;
  await connection.query.insertInto('boms').values({
    id, docNo, version: '1.0', productId, isDefault: false,
    effectiveFrom: '2026-01-01', effectiveTo: null, status: 'active', remark: '',
    createdById: 'r023-print-test',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }).execute();
  return { id, docNo };
}

async function seedRoute(
  connection: { query: { insertInto(table: string): { values(value: Row): { execute(): Promise<unknown> } } } },
  productId: string,
  operationIds: readonly string[],
): Promise<string> {
  const routeId = randomUUID();
  await connection.query.insertInto('process_routes').values({
    id: routeId, docNo: `GY-${unique('R')}`, name: '编造的工艺路线', productId,
    active: true, createdById: 'r023-print-test',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }).execute();
  for (const [index, operationId] of operationIds.entries()) {
    await connection.query.insertInto('process_route_steps').values({
      id: randomUUID(), routeId, operationId, stepNo: index + 1, note: null,
    }).execute();
  }
  return routeId;
}

test('RS-MFG-012：工单打印回单头、成品、锁版 BOM 与工序累计，没有价格与痕迹', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const production = await makeRoleUser(admin, testApp, 'r023woprint', 'production');
  const staff = await makeRoleUser(admin, testApp, 'r023woprintstaff', 'staff');

  const productId = await createItem(connection);
  const center = await admin.fetch('/work-centers', write({
    code: unique('WC-PRINT'),
    name: '编造打印工作中心',
  }));
  expect(center.status, `建工作中心失败：${await center.clone().text()}`).toBe(201);
  const centerId = String((await jsonOf(center)).id);
  const operation = await admin.fetch('/operations', write({
    code: unique('OP-PRINT'),
    name: '编造打印工序',
    defaultWorkCenterId: centerId,
  }));
  expect(operation.status, `建工序失败：${await operation.clone().text()}`).toBe(201);
  const operationId = String((await jsonOf(operation)).id);
  const routeId = await seedRoute(connection, productId, [operationId]);
  const bom = await seedBom(connection, productId);

  const created = await admin.fetch('/work-orders', write({
    productId,
    planQty: 60,
    demandDate: '2026-03-01',
    priority: 'urgent',
    processRouteId: routeId,
    operations: [{ operationId, planQty: 60 }],
  }));
  expect(created.status, `建单失败：${await created.clone().text()}`).toBe(201);
  const workOrder = await jsonOf(created);
  const docNo = String(workOrder.docNo);

  const printed = await production.fetch(
    `/doc-print/work-order/${encodeURIComponent(docNo)}`,
    get(),
  );
  expect(printed.status, `打印失败：${await printed.clone().text()}`).toBe(200);
  const body = await jsonOf(printed);
  expect(body).toMatchObject({
    docType: 'work_order',
    docNo,
    planQty: 60,
    demandDate: '2026-03-01',
    priority: 'urgent',
    lockedBom: { docNo: bom.docNo, version: '1.0' },
  });
  expect((body.product as Row).id).toBeUndefined();
  expect((body.operations as Row[])[0]).toMatchObject({
    seq: 1,
    name: '编造打印工序',
    workCenterName: '编造打印工作中心',
    planQty: 60,
    goodQty: 0,
    badQty: 0,
  });
  // 只读版式：没有工价、金额、客户联系方式与打印次数。
  const text = JSON.stringify(body);
  for (const key of ['unitPrice', 'amount', 'taxIncludedPrice', 'printCount', 'contactName', 'phone']) {
    expect(text, `工单打印不该带 ${key}`).not.toContain(`"${key}"`);
  }

  // 没有 workOrders.view 的会话 403；不存在的单号 404。
  expect((await staff.fetch(
    `/doc-print/work-order/${encodeURIComponent(docNo)}`,
    get(),
  )).status).toBe(403);
  expect((await production.fetch(`/doc-print/work-order/NOT-FOUND`, get())).status).toBe(404);

  // 工单没有打印痕迹列：print-mark 不认 work-order。
  const mark = await production.fetch(
    `/doc-print/work-order/${encodeURIComponent(docNo)}/print-mark`,
    write(),
  );
  expect(mark.status).toBe(404);
  expect((await jsonOf(mark)).error?.reason).toBe('PRINT_DOC_TYPE_INVALID');
});
