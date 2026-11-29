// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createEmployee, get, jsonOf, unique } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-091 看板读服务：统计口径只吃 posted 报工的良品，产能缺失回 0，
 * 良品率分母为 0 回 0；四个维度在 SQL 里聚合。夹具全部编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Connection = Parameters<typeof createEmployee>[0];
type Row = Record<string, unknown>;

interface Fixture {
  readonly productId: string;
  readonly workCenterId: string;
  readonly operationId: string;
  readonly noCapacityOperationId: string;
  readonly zeroOperationId: string;
  readonly shiftId: string;
  readonly oldShiftId: string;
  readonly workOrderId: string;
  readonly otherWorkOrderId: string;
  readonly salesOrderId: string;
  readonly salesOrderNo: string;
  readonly draftReportId: string;
}

async function setup(connection: Connection, day: string): Promise<Fixture> {
  const now = new Date().toISOString();
  const prefix = unique('R091');
  const productId = randomUUID();
  await connection.query.insertInto('items').values({
    id: productId, code: `P-${prefix}`, name: '编造的成品', spec: null,
    itemType: 'finished', categoryCode: null, unitCode: 'ea', status: 'active',
    legacyCode: null, note: null, createdById: prefix, createdAt: now, updatedAt: now,
  }).execute();

  const workCenterId = randomUUID();
  await connection.query.insertInto('work_centers').values({
    id: workCenterId, code: `WC-${prefix}`, name: '编造的工作中心',
    managerUserId: null, workerCount: 4, active: true,
    createdById: prefix, createdAt: now, updatedAt: now,
  }).execute();

  const operationId = randomUUID();
  const noCapacityOperationId = randomUUID();
  const zeroOperationId = randomUUID();
  for (const [id, code, name, capacity] of [
    [operationId, `OP1-${prefix}`, '编造的工序甲', 10],
    [noCapacityOperationId, `OP2-${prefix}`, '编造的工序乙', null],
    [zeroOperationId, `OP3-${prefix}`, '编造的工序丙', 10],
  ] as const) {
    await connection.query.insertInto('operations').values({
      id, code, name, defaultWorkCenterId: workCenterId, sortOrder: 1,
      unitHourlyCapacity: capacity, equipmentRequired: null, handoverConfirm: null,
      inspectionFree: null, autoComplete: null, currentReportLimit: null,
      previousReportLimit: null, displayStatus: 'active', active: true,
      createdById: prefix, createdAt: now, updatedAt: now,
    }).execute();
  }

  const shiftId = `shift-${randomUUID().slice(0, 8)}`;
  const oldShiftId = `shift-${randomUUID().slice(0, 8)}`;
  for (const [id, title] of [
    [shiftId, '编造的白班'], [oldShiftId, '编造的夜班'],
  ] as const) {
    await connection.query.insertInto('shifts').values({
      id, title, startMinute: 480, endMinute: 1080, breakStartMinute: null,
      breakEndMinute: null, active: true, sortOrder: 0,
      createdAt: now, updatedAt: now,
    }).execute();
  }

  const workOrderId = randomUUID();
  const otherWorkOrderId = randomUUID();
  const createdAt = `${day}T01:00:00.000Z`;
  const salesOrderId = randomUUID();
  const salesOrderNo = `SO-${prefix}`;
  // sales_order_id 是 ID，单号存在 sales_orders.order_no；看板要回单号，不能回 ID。
  await connection.query.insertInto('sales_orders').values({
    id: salesOrderId, order_no: salesOrderNo, customer_id: prefix,
    order_date: day, status: 'confirmed', remark: '',
    created_by_id: prefix, created_at: now, updated_at: now,
  }).execute();
  await connection.query.insertInto('work_orders').values([
    {
      id: workOrderId, docNo: `WO-${prefix}`, salesOrderId,
      internalProductionOrderId: null, productId, demandDate: null, planQty: 200,
      lockedBomId: `BOM-${prefix}`, lockedBomVersion: '1.0', priority: null,
      status: 'online', remark: '', createdById: prefix, createdAt, updatedAt: createdAt,
    },
    {
      id: otherWorkOrderId, docNo: `WO0-${prefix}`, salesOrderId: null,
      internalProductionOrderId: null, productId, demandDate: null, planQty: 0,
      lockedBomId: `BOM0-${prefix}`, lockedBomVersion: '1.0', priority: null,
      status: 'issued', remark: '', createdById: prefix, createdAt, updatedAt: createdAt,
    },
  ]).execute();

  const opRowId = randomUUID();
  const noCapacityRowId = randomUUID();
  const zeroRowId = randomUUID();
  const otherRowId = randomUUID();
  await connection.query.insertInto('work_order_operations').values([
    {
      id: opRowId, workOrderId, operationId, stepNo: 1, planQty: 200,
      goodQty: 100, badQty: 20, reopenCount: 0, status: 'completed',
    },
    {
      id: noCapacityRowId, workOrderId, operationId: noCapacityOperationId, stepNo: 2,
      planQty: 200, goodQty: 7, badQty: 0, reopenCount: 0, status: 'completed',
    },
    {
      id: zeroRowId, workOrderId, operationId: zeroOperationId, stepNo: 3,
      planQty: 200, goodQty: 0, badQty: 0, reopenCount: 0, status: 'completed',
    },
    {
      id: otherRowId, workOrderId: otherWorkOrderId, operationId, stepNo: 1,
      planQty: 0, goodQty: 0, badQty: 0, reopenCount: 0, status: 'issued',
    },
  ]).execute();

  const reportedAt = `${day}T05:00:00.000Z`;
  const report = (
    operationRow: string, shift: string, goodQty: number, badQty: number,
    status: string, id = randomUUID(),
  ) => ({
    id, docNo: `REP-${randomUUID()}`, workOrderId, workOrderOperationId: operationRow,
    shiftId: shift, employeeUserId: prefix, goodQty, badQty, defectItemId: null,
    simultaneousComplete: false, status, reportedAt, createdById: prefix,
    createdAt: now, updatedAt: now,
  });
  const draftReportId = randomUUID();
  await connection.query.insertInto('work_reports').values([
    report(opRowId, shiftId, 60, 10, 'posted'),
    report(opRowId, shiftId, 40, 10, 'posted'),
    report(noCapacityRowId, oldShiftId, 7, 0, 'posted'),
    report(zeroRowId, shiftId, 0, 0, 'posted'),
    report(opRowId, shiftId, 5, 0, 'draft', draftReportId),
  ]).execute();

  // 班次停用后历史报工仍按当时 shiftId 归到原班次。
  await connection.query.updateTable('shifts')
    .set({ active: false }).where('id', '=', oldShiftId).execute();

  return {
    productId, workCenterId, operationId, noCapacityOperationId, zeroOperationId,
    shiftId, oldShiftId, workOrderId, otherWorkOrderId, salesOrderId, salesOrderNo,
    draftReportId,
  };
}

const windowOf = (day: string) => ({
  from: `${day}T00:00:00.000Z`, to: `${day}T23:59:59.000Z`,
});
const boardQuery = (day: string, extra = '') => {
  const { from, to } = windowOf(day);
  return `?from=${from}&to=${to}${extra}`;
};
const statsQuery = (day: string, dimension: string, extra = '') => {
  const { from, to } = windowOf(day);
  return `?dimension=${dimension}&from=${from}&to=${to}${extra}`;
};
const rowsOf = (body: Row): Row[] => body.items as Row[];
const findRow = (body: Row, key: string): Row | undefined =>
  rowsOf(body).find((entry) => entry.key === key);
const findBoard = (body: Row, id: string): Row | undefined =>
  rowsOf(body).find((entry) => entry.workOrderId === id);
const sum = (rows: readonly Row[], field: string): number =>
  rows.reduce((total, row) => total + Number(row[field]), 0);

test('工单进度板逐行回计划/良品/不良/进度/状态，planQty=0 回 0；不暴露客户与人员字段', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await setup(connection, '2026-02-01');
  const response = await admin.fetch(`/production/board${boardQuery('2026-02-01')}`, get());
  expect(response.status).toBe(200);
  const body = await jsonOf(response);
  expect(body.page).toBe(1);
  expect(body.pageSize).toBe(20);
  const row = findBoard(body, f.workOrderId);
  expect(row).toBeDefined();
  expect(row).toMatchObject({
    planQty: 200, goodQty: 107, badQty: 20, progressPct: 0.635, status: 'online',
  });
  expect(row!.product).toEqual({
    id: f.productId, code: expect.any(String), name: '编造的成品',
    spec: null, unitCode: 'ea',
  });
  expect(Object.keys(row!.product as Row)).toEqual(['id', 'code', 'name', 'spec', 'unitCode']);
  expect(row!.salesOrderNo).toBe(f.salesOrderNo);
  expect(row!.salesOrderNo).not.toBe(f.salesOrderId);
  expect(row!.workCenterName).toBe('编造的工作中心');
  const zero = findBoard(body, f.otherWorkOrderId);
  expect(zero).toMatchObject({
    planQty: 0, goodQty: 0, badQty: 0, progressPct: 0, status: 'issued',
  });
  const text = JSON.stringify(body);
  for (const key of [
    'employee', 'email', 'phone', 'customer', 'customerName', 'amount',
    'unitPrice', 'basePurchasePrice', 'baseSalesPrice', 'salesOrderAmount',
  ]) {
    expect(text, `${key} 不该出现在响应里`).not.toContain(`"${key}"`);
  }
});

test('工单进度板 totals 按全部筛选结果合计，跨页不变；salesOrderNo 回单号不是 ID', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const day = '2026-02-08';
  const f = await setup(connection, day);
  const prefix = unique('R091');
  const thirdId = randomUUID();
  // 第三张工单排在后一页；页内合计 200 与全量合计 500 必须区分开。
  await connection.query.insertInto('work_orders').values({
    id: thirdId, docNo: `WO2-${prefix}`, salesOrderId: null,
    internalProductionOrderId: null, productId: f.productId, demandDate: null,
    planQty: 300, lockedBomId: `BOM2-${prefix}`, lockedBomVersion: '1.0',
    priority: null, status: 'issued', remark: '', createdById: prefix,
    createdAt: `${day}T02:00:00.000Z`, updatedAt: `${day}T02:00:00.000Z`,
  }).execute();

  const page1 = await jsonOf(await admin.fetch(
    `/production/board${boardQuery(day, '&page=1&pageSize=2')}`, get(),
  ));
  expect(rowsOf(page1)).toHaveLength(2);
  expect(page1.total).toBe(3);
  expect(page1.totals).toEqual({ planQty: 500, goodQty: 107, badQty: 20, orders: 3 });
  const page2 = await jsonOf(await admin.fetch(
    `/production/board${boardQuery(day, '&page=2&pageSize=2')}`, get(),
  ));
  expect(rowsOf(page2)).toHaveLength(1);
  expect(page2.totals).toEqual(page1.totals);
  expect(findBoard(page1, f.workOrderId)?.salesOrderNo).toBe(f.salesOrderNo);
  expect(findBoard(page1, f.workOrderId)?.salesOrderNo).not.toBe(f.salesOrderId);
  // totals 只带数量，金额、客户、人员字段不进响应。
  const text = JSON.stringify(page1);
  for (const key of ['amount', 'customerName', 'employee', 'email', 'phone']) {
    expect(text, `${key} 不该出现在响应里`).not.toContain(`"${key}"`);
  }
});

test('只统计已过账报工：draft 良品 5 不进，过账后看板与统计都加 5', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await setup(connection, '2026-02-02');
  const boardBefore = await jsonOf(await admin.fetch(`/production/board${boardQuery('2026-02-02')}`, get()));
  const statsBefore = await jsonOf(await admin.fetch(`/production/stats${statsQuery('2026-02-02', 'shift')}`, get()));
  expect(findBoard(boardBefore, f.workOrderId)?.goodQty).toBe(107);
  expect(findRow(statsBefore, f.shiftId)?.outputQty).toBe(120);

  await connection.query.updateTable('work_reports')
    .set({ status: 'posted' }).where('id', '=', f.draftReportId).execute();

  const boardAfter = await jsonOf(await admin.fetch(`/production/board${boardQuery('2026-02-02')}`, get()));
  const statsAfter = await jsonOf(await admin.fetch(`/production/stats${statsQuery('2026-02-02', 'shift')}`, get()));
  expect(findBoard(boardAfter, f.workOrderId)?.goodQty).toBe(112);
  expect(findRow(statsAfter, f.shiftId)?.outputQty).toBe(125);
});

test('工时只吃良品：60+40、不良 20、产能 10 得 10；产能空回 0；分母 0 回 0', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await setup(connection, '2026-02-03');
  const response = await admin.fetch(`/production/stats${statsQuery('2026-02-03', 'operation')}`, get());
  expect(response.status).toBe(200);
  const body = await jsonOf(response);
  expect(findRow(body, f.operationId)).toMatchObject({
    label: '编造的工序甲', outputQty: 120, goodQty: 100, badQty: 20,
    goodRate: 100 / 120, hours: 10,
  });
  expect(findRow(body, f.noCapacityOperationId)).toMatchObject({
    goodQty: 7, badQty: 0, goodRate: 1, hours: 0,
  });
  expect(findRow(body, f.zeroOperationId)).toMatchObject({
    outputQty: 0, goodQty: 0, badQty: 0, goodRate: 0, hours: 0,
  });
});

test('四维度汇总等于逐行之和；停用班次的历史行仍按原 title 归类', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await setup(connection, '2026-02-04');
  const byOperation = rowsOf(await jsonOf(await admin.fetch(
    `/production/stats${statsQuery('2026-02-04', 'operation')}`, get(),
  )));
  const byWorkCenter = rowsOf(await jsonOf(await admin.fetch(
    `/production/stats${statsQuery('2026-02-04', 'workCenter')}`, get(),
  )));
  const byShift = rowsOf(await jsonOf(await admin.fetch(
    `/production/stats${statsQuery('2026-02-04', 'shift')}`, get(),
  )));
  const byItem = rowsOf(await jsonOf(await admin.fetch(
    `/production/stats${statsQuery('2026-02-04', 'item')}`, get(),
  )));
  expect(byWorkCenter).toHaveLength(1);
  expect(byWorkCenter[0]).toMatchObject({
    key: f.workCenterId, label: '编造的工作中心',
    outputQty: sum(byOperation, 'outputQty'), goodQty: sum(byOperation, 'goodQty'),
    badQty: sum(byOperation, 'badQty'), hours: sum(byOperation, 'hours'),
  });
  expect(byItem).toHaveLength(1);
  expect(byItem[0]).toMatchObject({
    key: f.productId, label: '编造的成品',
    outputQty: sum(byOperation, 'outputQty'), hours: sum(byOperation, 'hours'),
  });
  expect(byShift).toHaveLength(2);
  expect(byShift.find((row) => row.key === f.oldShiftId)).toMatchObject({
    label: '编造的夜班', outputQty: 7, goodQty: 7, badQty: 0, hours: 0,
  });
  const pagedShift = await jsonOf(await admin.fetch(
    `/production/stats${statsQuery('2026-02-04', 'shift', '&page=1&pageSize=1')}`, get(),
  ));
  expect(pagedShift.total).toBe(2);
  expect(pagedShift.page).toBe(1);
  expect(pagedShift.pageSize).toBe(1);
  expect(rowsOf(pagedShift)).toHaveLength(1);
});

test('非法维度、from>to、缺日期与分页越界回 400 并带规则码；分页边界可翻', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await setup(connection, '2026-02-05');
  const { from, to } = windowOf('2026-02-05');
  const badDimension = await admin.fetch(
    `/production/stats?dimension=bogus&from=${from}&to=${to}`, get(),
  );
  expect(badDimension.status).toBe(400);
  expect((await jsonOf(badDimension)).error?.reason).toBe('PROD_DASH_DIMENSION_INVALID');

  const reversed = await admin.fetch(
    `/production/stats?dimension=item&from=${to}&to=${from}`, get(),
  );
  expect(reversed.status).toBe(400);
  expect((await jsonOf(reversed)).error?.reason).toBe('PROD_DASH_RANGE_INVALID');
  const missing = await admin.fetch('/production/stats?dimension=item', get());
  expect(missing.status).toBe(400);
  expect((await jsonOf(missing)).error?.reason).toBe('PROD_DASH_RANGE_INVALID');

  for (const extra of ['&page=0', '&page=101', '&pageSize=0', '&pageSize=101']) {
    const response = await admin.fetch(`/production/board${boardQuery('2026-02-05', extra)}`, get());
    expect(response.status, `${extra} 应当 400`).toBe(400);
    expect((await jsonOf(response)).error?.reason).toBe('PROD_DASH_PAGE_INVALID');
  }
  const paged = await jsonOf(await admin.fetch(
    `/production/board${boardQuery('2026-02-05', '&page=1&pageSize=1')}`, get(),
  ));
  expect(paged.page).toBe(1);
  expect(paged.pageSize).toBe(1);
  expect(rowsOf(paged)).toHaveLength(1);
  expect(paged.total).toBe(2);
});

test('筛选收窄：工作中心、销售订单单号、状态与日期', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await setup(connection, '2026-02-06');
  const all = await jsonOf(await admin.fetch(`/production/board${boardQuery('2026-02-06')}`, get()));
  expect(rowsOf(all)).toHaveLength(2);

  const byCenter = await jsonOf(await admin.fetch(`/production/board${boardQuery(
    '2026-02-06', `&workCenterId=${randomUUID()}`,
  )}`, get()));
  expect(rowsOf(byCenter)).toHaveLength(0);

  const bySales = await jsonOf(await admin.fetch(`/production/board${boardQuery(
    '2026-02-06', '&salesOrderId=not-in-scope',
  )}`, get()));
  expect(rowsOf(bySales)).toHaveLength(0);
  const matched = await jsonOf(await admin.fetch(`/production/board${boardQuery(
    '2026-02-06', `&salesOrderId=${encodeURIComponent(f.salesOrderId)}`,
  )}`, get()));
  expect(rowsOf(matched).map((row) => row.workOrderId)).toEqual([f.workOrderId]);
  expect(rowsOf(matched)[0]?.salesOrderNo).toBe(f.salesOrderNo);

  const byStatus = await jsonOf(await admin.fetch(
    `/production/board${boardQuery('2026-02-06', '&status=issued')}`, get(),
  ));
  expect(rowsOf(byStatus).map((row) => row.workOrderId)).toEqual([f.otherWorkOrderId]);

  const outside = await jsonOf(await admin.fetch(`/production/board${boardQuery('2026-02-07')}`, get()));
  expect(rowsOf(outside)).toHaveLength(0);
});
