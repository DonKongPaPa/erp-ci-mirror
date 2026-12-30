// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 六个原本恒回空数组的提醒页签（RS-HOM-007 补齐）：
 * 生产 / 工单 / 工序 / 退货接真数据，各自用自己的资源授权；工序没有自己的计划日期列，
 * 按父工单的 plannedEndAt 派生。临期 / 到期没有合同证照资质类到期日主数据，
 * 回 noDataSource 标记而不是静默空数组。
 * 夹具全编造；日期相对今天算，不写死日历日。真 Postgres。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R-reminder-tabs-123!';
const TIMEOUT = 60_000;

type Row = Record<string, unknown>;
type Writer = {
  query: {
    insertInto(table: string): {
      values(rows: Row | readonly Row[]): { execute(): Promise<unknown> };
    };
  };
};

const get = (): RequestInit => ({ method: 'GET' });
const path = (tab: string, days = 7): string => `/home/reminders?tab=${tab}&days=${days}`;

function shanghaiDay(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

/** 相对上海「今天」偏移整数天，回 YYYY-MM-DD。 */
function dayShift(offset: number): string {
  const date = new Date(`${shanghaiDay()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

async function seedProduction(
  connection: Writer,
): Promise<{ due: string; future: string; done: string }> {
  const now = new Date().toISOString();
  const prefix = `RPROD${randomUUID().slice(0, 8)}`;
  const due = randomUUID();
  const future = randomUUID();
  const done = randomUUID();
  await connection.query.insertInto('internal_production_orders').values([
    {
      id: due, docNo: `${prefix}-DUE`, demandDate: dayShift(-2), status: 'issued',
      productionDepartmentId: prefix, productionUserId: prefix, salesOrderId: null,
      remark: '', createdById: prefix, createdAt: now, updatedAt: now,
    },
    {
      id: future, docNo: `${prefix}-FUTURE`, demandDate: dayShift(30), status: 'issued',
      productionDepartmentId: prefix, productionUserId: prefix, salesOrderId: null,
      remark: '', createdById: prefix, createdAt: now, updatedAt: now,
    },
    {
      id: done, docNo: `${prefix}-DONE`, demandDate: dayShift(-1), status: 'completed',
      productionDepartmentId: prefix, productionUserId: prefix, salesOrderId: null,
      remark: '', createdById: prefix, createdAt: now, updatedAt: now,
    },
  ]).execute();
  return { due, future, done };
}

async function seedWorkOrders(
  connection: Writer,
  productId: string,
): Promise<{
  due: string;
  dueNo: string;
  upcoming: string;
  upcomingNo: string;
  future: string;
  closed: string;
  completed: string;
}> {
  const now = new Date().toISOString();
  const prefix = `RWO${randomUUID().slice(0, 8)}`;
  const due = randomUUID();
  const upcoming = randomUUID();
  const future = randomUUID();
  const closed = randomUUID();
  const completed = randomUUID();
  const dueNo = `${prefix}-DUE`;
  const upcomingNo = `${prefix}-UPCOMING`;
  const base = {
    productId, planQty: 10, lockedBomId: `${prefix}-BOM`, lockedBomVersion: 'V1',
    priority: 'normal', remark: '', createdById: prefix, createdAt: now, updatedAt: now,
  };
  await connection.query.insertInto('work_orders').values([
    {
      ...base, id: due, docNo: dueNo, status: 'issued',
      plannedEndAt: `${dayShift(-2)}T10:00:00.000Z`,
    },
    {
      ...base, id: upcoming, docNo: upcomingNo, status: 'issued',
      plannedEndAt: `${dayShift(10)}T10:00:00.000Z`,
    },
    {
      ...base, id: future, docNo: `${prefix}-FUTURE`, status: 'issued',
      plannedEndAt: `${dayShift(30)}T10:00:00.000Z`,
    },
    {
      ...base, id: closed, docNo: `${prefix}-CLOSED`, status: 'closed',
      plannedEndAt: `${dayShift(-1)}T10:00:00.000Z`,
    },
    {
      ...base, id: completed, docNo: `${prefix}-COMPLETED`, status: 'completed',
      plannedEndAt: `${dayShift(-1)}T10:00:00.000Z`,
    },
  ]).execute();
  return { due, dueNo, upcoming, upcomingNo, future, closed, completed };
}

async function seedOperations(
  connection: Writer,
  workOrders: Awaited<ReturnType<typeof seedWorkOrders>>,
): Promise<{
  dueOpen: string;
  dueCompleted: string;
  upcomingOpen: string;
  futureOpen: string;
  closedOpen: string;
  completedOpen: string;
}> {
  const now = new Date().toISOString();
  const prefix = `ROP${randomUUID().slice(0, 8)}`;
  const opA = randomUUID();
  const opB = randomUUID();
  await connection.query.insertInto('operations').values([
    {
      id: opA, code: `${prefix}-OP1`, name: '编造的工序甲',
      defaultWorkCenterId: null, sortOrder: 1, unitHourlyCapacity: null,
      equipmentRequired: null, handoverConfirm: null, inspectionFree: null,
      autoComplete: null, currentReportLimit: null, previousReportLimit: null,
      displayStatus: 'active', active: true, createdById: prefix, createdAt: now, updatedAt: now,
    },
    {
      id: opB, code: `${prefix}-OP2`, name: '编造的工序乙',
      defaultWorkCenterId: null, sortOrder: 2, unitHourlyCapacity: null,
      equipmentRequired: null, handoverConfirm: null, inspectionFree: null,
      autoComplete: null, currentReportLimit: null, previousReportLimit: null,
      displayStatus: 'active', active: true, createdById: prefix, createdAt: now, updatedAt: now,
    },
  ]).execute();
  const dueOpen = randomUUID();
  const dueCompleted = randomUUID();
  const upcomingOpen = randomUUID();
  const futureOpen = randomUUID();
  const closedOpen = randomUUID();
  const completedOpen = randomUUID();
  const base = { planQty: 10, goodQty: 0, badQty: 0, reopenCount: 0 };
  await connection.query.insertInto('work_order_operations').values([
    { ...base, id: dueOpen, workOrderId: workOrders.due, operationId: opA, stepNo: 1, status: 'issued' },
    { ...base, id: dueCompleted, workOrderId: workOrders.due, operationId: opB, stepNo: 2, status: 'completed' },
    { ...base, id: upcomingOpen, workOrderId: workOrders.upcoming, operationId: opA, stepNo: 1, status: 'issued' },
    { ...base, id: futureOpen, workOrderId: workOrders.future, operationId: opA, stepNo: 1, status: 'issued' },
    { ...base, id: closedOpen, workOrderId: workOrders.closed, operationId: opA, stepNo: 1, status: 'issued' },
    { ...base, id: completedOpen, workOrderId: workOrders.completed, operationId: opA, stepNo: 1, status: 'issued' },
  ]).execute();
  return { dueOpen, dueCompleted, upcomingOpen, futureOpen, closedOpen, completedOpen };
}

async function seedReturns(
  connection: Writer,
): Promise<{ purchase: string; sales: string; posted: string }> {
  const now = new Date().toISOString();
  const prefix = `RRET${randomUUID().slice(0, 8)}`;
  const purchase = randomUUID();
  const sales = randomUUID();
  const posted = randomUUID();
  await connection.query.insertInto('return_docs').values([
    {
      id: purchase, docNo: `${prefix}-P`, docType: 'purchase', sourceId: randomUUID(),
      sourceType: 'stock_doc', status: 'draft', remark: '', createdById: prefix,
      createdAt: `${dayShift(-3)}T02:00:00.000Z`, updatedAt: now,
    },
    {
      id: sales, docNo: `${prefix}-S`, docType: 'sales', sourceId: randomUUID(),
      sourceType: 'stock_doc', status: 'draft', remark: '', createdById: prefix,
      createdAt: `${dayShift(-1)}T02:00:00.000Z`, updatedAt: now,
    },
    {
      id: posted, docNo: `${prefix}-POSTED`, docType: 'purchase', sourceId: randomUUID(),
      sourceType: 'stock_doc', status: 'posted', remark: '', createdById: prefix,
      createdAt: `${dayShift(-2)}T02:00:00.000Z`, updatedAt: now,
    },
  ]).execute();
  return { purchase, sales, posted };
}

async function noRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
): Promise<TestSession> {
  const username = `rrem${randomUUID().slice(0, 8)}`;
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost',
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify({
      name: username, username, email: `${username}@example.test`, password: PASSWORD,
      roleScopes: { app: [] },
    }),
  });
  expect(created.status, `建无角色用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

test('六个页签：有数据源的接上行、无数据源的显式标记、没权限回空不报错', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const production = await seedProduction(connection);
  const productId = `item-${randomUUID()}`;
  await connection.query.insertInto('items').values({
    id: productId, code: `P-${randomUUID().slice(0, 8)}`, name: '编造的成品',
    spec: null, itemType: 'finished', categoryCode: null, unitCode: 'ea',
    status: 'active', legacyCode: null, note: null,
    createdById: 'r-reminder-tabs', createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
  const workOrders = await seedWorkOrders(connection, productId);
  const operations = await seedOperations(connection, workOrders);
  const returns = await seedReturns(connection);

  // 生产交付：内部生产单 demandDate，窗口内 + 超期算提醒，已完成与窗口外不进。
  const prodResponse = await admin.fetch(path('production', 5), get());
  expect(prodResponse.status, `生产页签失败：${await prodResponse.clone().text()}`).toBe(200);
  const prodBody = await prodResponse.json() as Row;
  expect(prodBody.noDataSource).toBe(false);
  expect((prodBody.items as Row[]).map((row) => row.id)).toEqual([production.due]);
  expect((prodBody.items as Row[])[0]).toMatchObject({
    label: expect.stringContaining('-DUE'), date: dayShift(-2), overdueDays: 2,
    href: '/work-orders',
  });

  // 工单：workOrders.plannedEndAt，同一窗口口径，closed 与窗口外不进。
  const woResponse = await admin.fetch(path('workOrders', 5), get());
  expect(woResponse.status, `工单页签失败：${await woResponse.clone().text()}`).toBe(200);
  const woBody = await woResponse.json() as Row;
  expect(woBody.noDataSource).toBe(false);
  expect((woBody.items as Row[]).map((row) => row.id)).toEqual([workOrders.due]);
  expect((woBody.items as Row[])[0]).toMatchObject({
    date: dayShift(-2), overdueDays: 2, href: `/work-orders/${workOrders.due}`,
  });

  // 工序：按父工单 plannedEndAt 派生，每工序一行；已完工工序、未完结父工单下
  // 窗口外的工单、以及已完工 / 已关闭父工单的工序都不进。
  const opsResponse = await admin.fetch(path('operations', 14), get());
  expect(opsResponse.status, `工序页签失败：${await opsResponse.clone().text()}`).toBe(200);
  const opsBody = await opsResponse.json() as Row;
  expect(opsBody.noDataSource).toBe(false);
  expect(opsBody.total).toBe(2);
  const opsItems = opsBody.items as Row[];
  expect(opsItems.map((row) => row.id)).toEqual([
    operations.dueOpen, operations.upcomingOpen,
  ]);
  expect(opsItems[0]).toMatchObject({
    label: `${workOrders.dueNo} · 编造的工序甲`,
    party: null,
    date: dayShift(-2),
    overdueDays: 2,
    href: `/work-orders/${workOrders.due}`,
  });
  expect(opsItems[1]).toMatchObject({
    label: `${workOrders.upcomingNo} · 编造的工序甲`,
    party: null,
    date: dayShift(10),
    overdueDays: -10,
    href: `/work-orders/${workOrders.upcoming}`,
  });

  // 退货：未完结（draft）的采购与销售退货都进，已过账的不进。
  const retResponse = await admin.fetch(path('returns'), get());
  expect(retResponse.status, `退货页签失败：${await retResponse.clone().text()}`).toBe(200);
  const retBody = await retResponse.json() as Row;
  expect(retBody.noDataSource).toBe(false);
  expect((retBody.items as Row[]).map((row) => row.id).sort()).toEqual(
    [returns.purchase, returns.sales].sort(),
  );
  expect((retBody.items as Row[]).find((row) => row.id === returns.purchase)).toMatchObject({
    href: `/purchase-returns/${returns.purchase}`,
  });
  expect((retBody.items as Row[]).find((row) => row.id === returns.sales)).toMatchObject({
    href: `/sales-returns/${returns.sales}`,
  });

  // 无数据源：静默空数组和「没有这种数据」必须分得开。
  for (const tab of ['expiring', 'expired']) {
    const response = await admin.fetch(path(tab), get());
    expect(response.status, `${tab} 页签失败：${await response.clone().text()}`).toBe(200);
    const body = await response.json() as Row;
    expect(body).toMatchObject({ items: [], total: 0, noDataSource: true });
  }

  // 权限：无资源授权的会话回空数组（不是 403），且不把「无权限」误报成「无数据源」。
  const nobody = await noRoleUser(admin, testApp);
  for (const tab of ['production', 'workOrders', 'operations', 'returns']) {
    const response = await nobody.fetch(path(tab), get());
    expect(response.status, `${tab} 无授权不该报错：${await response.clone().text()}`).toBe(200);
    const body = await response.json() as Row;
    expect(body.items).toEqual([]);
    expect(body.noDataSource).toBe(false);
  }
}, TIMEOUT);
