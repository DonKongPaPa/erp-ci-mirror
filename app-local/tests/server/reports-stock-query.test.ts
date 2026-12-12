// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import {
  REPORT_DEFINITION_BY_KEY,
} from '../../server/providers/report-definitions.js';
import {
  stockReportsToken,
  type StockReports,
} from '../../server/providers/stock-reports.js';
import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, write, type Row } from '../helpers/orders.js';

/**
 * RS-RPT-026：报表中心的批次 / 呆滞料查询表与 INV 域独立页共用同一份取数。
 * 每个用例独立库：对照组只和本用例造的两条记录比，不受前一个用例的数据影响。
 * 数据一律编造，连真 Postgres；页面侧端点用只读方式调用。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const daysAgo = (days: number): string =>
  new Date(Date.now() - days * 86_400_000).toISOString();

interface PageBody {
  items: Row[];
  total: number;
}

const run = async (
  session: TestSession, key: string, body: Row = { filters: {} },
): Promise<{ response: Response; body: Row }> => {
  const response = await session.fetch(`/reports/${key}/run`, write({
    page: 1, pageSize: 100, ...body,
  }));
  return { response, body: await jsonOf(response) };
};

const list = async (
  session: TestSession, path: string, params: Readonly<Record<string, string>> = {},
): Promise<PageBody> => {
  const query = new URLSearchParams({ pageSize: '100', ...params }).toString();
  const response = await session.fetch(`${path}?${query}`, get());
  expect(response.status, `${path} 应可读：${await response.clone().text()}`).toBe(200);
  return (await jsonOf(response)) as unknown as PageBody;
};

const batchesOf = (page: PageBody): string[] =>
  page.items.map((row) => String(row.batchNo)).sort();

const rowsOf = (body: Row): Row[] => {
  const items = body.items as Row[];
  expect(Array.isArray(items)).toBe(true);
  return items;
};

async function seedCategory(
  connection: DatabaseConnection, code: string,
): Promise<{ readonly id: string; readonly code: string }> {
  const id = unique('cat');
  const now = new Date();
  await connection.query.insertInto('itemCategories').values({
    id, code, name: `类目 ${code}`, parentId: null,
    status: 'active', createdAt: now, updatedAt: now,
  }).execute();
  return { id, code };
}

async function seedItem(
  connection: DatabaseConnection, code: string, categoryCode: string,
): Promise<string> {
  const id = unique('item');
  const now = new Date();
  await connection.query.insertInto('items').values({
    id, code, name: `物料 ${code}`, itemType: 'material',
    unitCode: 'PCS', categoryCode, status: 'active',
    barcode: null, spec: 'SPEC-X', note: null, createdById: 'rpt-stock-test',
    createdAt: now, updatedAt: now,
  }).execute();
  return id;
}

async function createWarehouse(admin: TestSession): Promise<string> {
  const response = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '报表库存查询仓',
  }));
  expect(response.status, `建仓失败：${await response.clone().text()}`).toBe(201);
  return String((await jsonOf(response)).id);
}

async function seedBalance(
  connection: DatabaseConnection,
  itemId: string, warehouseId: string, batchNo: string, qty: number,
): Promise<void> {
  await connection.query.insertInto('stockBalances').values({
    itemId, warehouseId, batchNo, qty,
  }).execute();
}

async function seedTransaction(
  connection: DatabaseConnection,
  itemId: string, warehouseId: string, batchNo: string,
  at: string, qtyDelta: number,
): Promise<void> {
  await connection.query.insertInto('stockTransactions').values({
    id: unique('tx'), docId: unique('doc'), docLineId: unique('line'),
    docNo: unique('DOC'), itemId, warehouseId, batchNo,
    qtyDelta, balanceAfter: 0, at: new Date(at), byUserId: 'rpt-stock-test',
  }).execute();
}

/** A、B 两个批次的每个可筛字段都不同；A 45 天前出库、B 200 天前出库。 */
async function seedPair(admin: TestSession, connection: DatabaseConnection): Promise<{
  readonly itemA: string; readonly itemB: string;
  readonly warehouseA: string; readonly warehouseB: string;
  readonly batchA: string; readonly batchB: string;
}> {
  const categoryA = await seedCategory(connection, unique('CA'));
  const categoryB = await seedCategory(connection, unique('CB'));
  const itemA = await seedItem(connection, unique('MA'), categoryA.code);
  const itemB = await seedItem(connection, unique('MB'), categoryB.code);
  const warehouseA = await createWarehouse(admin);
  const warehouseB = await createWarehouse(admin);
  const batchA = unique('BA');
  const batchB = unique('BB');
  await seedBalance(connection, itemA, warehouseA, batchA, 10);
  await seedBalance(connection, itemB, warehouseB, batchB, 100);
  await seedTransaction(connection, itemA, warehouseA, batchA, '2025-01-01T08:00:00Z', 10);
  await seedTransaction(connection, itemB, warehouseB, batchB, '2025-01-01T08:00:00Z', 100);
  await seedTransaction(connection, itemA, warehouseA, batchA, daysAgo(45), -2);
  await seedTransaction(connection, itemB, warehouseB, batchB, daysAgo(200), -3);
  return { itemA, itemB, warehouseA, warehouseB, batchA, batchB };
}

test('口径①：两张库存查询表已进报表目录，key / titleKey / category / source 正确', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const expected = [
    ['stock_batch_query', 'stockBatchQuery'],
    ['stock_slow_moving_query', 'stockSlowMovingQuery'],
  ] as const;
  for (const [key, source] of expected) {
    const definition = REPORT_DEFINITION_BY_KEY.get(key);
    expect(definition, `${key} 必须在 REPORT_DEFINITIONS`).toBeDefined();
    expect(definition?.titleKey).toBe(`reporting.titles.${key}`);
    expect(definition?.category).toBe('stock');
    expect(definition?.source).toBe(source);
  }
  const listBody = await jsonOf(await admin.fetch('/reports?pageSize=100', get()));
  const keys = (listBody.items as Row[]).map((row) => String(row.key));
  for (const [key] of expected) expect(keys, `${key} 必须在报表目录里`).toContain(key);
}, TIMEOUT);

test('口径②：批次查询表与独立页同一批数据结果相同', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const pair = await seedPair(admin, connection);
  const { response, body } = await run(admin, 'stock_batch_query');
  expect(response.status, `跑批次查询表失败：${JSON.stringify(body)}`).toBe(200);
  const reportRows = rowsOf(body);
  const page = await list(admin, '/stock/batches');

  // 真空守卫：必须真的取到两条不同批次，否则「两个入口一致」可能只是都空。
  expect(reportRows.length).toBe(2);
  expect(page.total).toBe(2);
  expect(batchesOf(page)).toEqual([pair.batchA, pair.batchB].sort());
  expect(body.total).toBe(page.total);

  const reportByBatch = new Map(reportRows.map((row) => [String(row.batchNo), row]));
  for (const pageRow of page.items) {
    const batchNo = String(pageRow.batchNo);
    const reportRow = reportByBatch.get(batchNo);
    expect(reportRow, `报表缺批次 ${batchNo}`).toBeDefined();
    expect(Number(reportRow?.qty)).toBe(Number(pageRow.qty));
    expect(String(reportRow?.itemRaw)).toBe(String(pageRow.itemId));
    expect(String(reportRow?.warehouseRaw)).toBe(String(pageRow.warehouseId));
  }
}, TIMEOUT);

test('口径②：呆滞料查询表与独立页同一批数据结果相同', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const pair = await seedPair(admin, connection);
  const { response, body } = await run(admin, 'stock_slow_moving_query');
  expect(response.status, `跑呆滞料查询表失败：${JSON.stringify(body)}`).toBe(200);
  const reportRows = rowsOf(body);
  const page = await list(admin, '/stock/slow-moving');

  expect(reportRows.length).toBe(2);
  expect(page.total).toBe(2);
  expect(batchesOf(page)).toEqual([pair.batchA, pair.batchB].sort());
  expect(body.total).toBe(page.total);

  const reportByBatch = new Map(reportRows.map((row) => [String(row.batchNo), row]));
  for (const pageRow of page.items) {
    const batchNo = String(pageRow.batchNo);
    const reportRow = reportByBatch.get(batchNo);
    expect(reportRow, `报表缺批次 ${batchNo}`).toBeDefined();
    expect(Number(reportRow?.qty)).toBe(Number(pageRow.qty));
    expect(reportRow?.idleDays).toBe(pageRow.idleDays);
    expect(reportRow?.agingTier).toBe(pageRow.agingTier);
    expect(reportRow?.lastOutboundAt).toBe(pageRow.lastOutboundAt);
    expect(String(reportRow?.itemRaw)).toBe(String(pageRow.itemId));
  }
}, TIMEOUT);

test('口径②③：筛选经同一个 provider 方法下推，两个入口随筛选一起变', async ({
  testApp, connection, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const pair = await seedPair(admin, connection);
  const provider = app.container.resolve(stockReportsToken) as StockReports;
  const spy = vi.spyOn(provider, 'listBatches');
  try {
    spy.mockClear();
    const reportA = await run(admin, 'stock_batch_query', { filters: { item: pair.itemA } });
    expect(reportA.response.status, `按物品筛失败：${JSON.stringify(reportA.body)}`).toBe(200);
    // 报表确实调了独立页用的那个 provider 方法，没有另写一份取数。
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: pair.itemA }),
    );
    const pageA = await list(admin, '/stock/batches', { itemId: pair.itemA });
    expect(batchesOf(pageA)).toEqual([pair.batchA]);
    expect(batchesOf({ items: rowsOf(reportA.body), total: Number(reportA.body.total) }))
      .toEqual([pair.batchA]);

    spy.mockClear();
    const reportB = await run(admin, 'stock_batch_query', { filters: { item: pair.itemB } });
    const pageB = await list(admin, '/stock/batches', { itemId: pair.itemB });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: pair.itemB }),
    );
    expect(batchesOf(pageB)).toEqual([pair.batchB]);
    expect(batchesOf({ items: rowsOf(reportB.body), total: Number(reportB.body.total) }))
      .toEqual([pair.batchB]);

    const both = await list(admin, '/stock/batches');
    expect(batchesOf(both)).toEqual([pair.batchA, pair.batchB].sort());
  } finally {
    spy.mockRestore();
  }
}, TIMEOUT);
