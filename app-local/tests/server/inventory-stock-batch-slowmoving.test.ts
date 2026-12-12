// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { makeRoleUser } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-INV-029 / RS-INV-030 的只读端点：真 Postgres 上建两条不同值的记录，
 * 每个筛选项都验「筛 A 只回 A、筛 B 只回 B、不筛回两条」。示例数据一律编造。
 */
// 每个用例独立库：对照组只跟本用例建的两条记录比，不受同文件前一个用例的数据影响。
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
const write = (body: unknown = {}): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });

interface Row {
  [key: string]: unknown;
}
interface PageBody {
  items: Row[];
  total: number;
}

const jsonOf = async (response: Response): Promise<Row> =>
  (await response.json()) as Row;

const daysAgo = (days: number): string =>
  new Date(Date.now() - days * 86_400_000).toISOString();

async function seedCategory(
  connection: DatabaseConnection, code: string,
): Promise<{ readonly id: string; readonly code: string }> {
  const id = unique(`cat-${code}`);
  const now = new Date();
  await connection.query.insertInto('itemCategories').values({
    id, code, name: `类目 ${code}`, parentId: null,
    status: 'active', createdAt: now, updatedAt: now,
  }).execute();
  return { id, code };
}

async function seedItem(connection: DatabaseConnection, code: string, categoryCode: string): Promise<string> {
  const id = unique(`item-${code}`);
  const now = new Date();
  await connection.query.insertInto('items').values({
    id, code, name: `物料 ${code}`, itemType: 'material',
    unitCode: 'PCS', categoryCode, status: 'active',
    barcode: null, spec: null, note: null, createdById: 'inv-report-test',
    createdAt: now, updatedAt: now,
  }).execute();
  return id;
}

async function createWarehouse(admin: TestSession): Promise<string> {
  const response = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '报表测试仓',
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
  const id = unique('tx');
  await connection.query.insertInto('stockTransactions').values({
    id, docId: unique('doc'), docLineId: unique('line'),
    docNo: unique('DOC'), itemId, warehouseId, batchNo,
    qtyDelta, balanceAfter: 0, at: new Date(at), byUserId: 'inv-report-test',
  }).execute();
}

interface Pair {
  readonly itemA: string;
  readonly itemB: string;
  readonly categoryA: string;
  readonly categoryB: string;
  readonly warehouseA: string;
  readonly warehouseB: string;
  readonly batchA: string;
  readonly batchB: string;
}

/** A、B 两条记录的每个可筛字段都不同；出库日期按测试给定，入库日期落在筛选范围之外。 */
async function seedPair(
  admin: TestSession,
  connection: DatabaseConnection,
  outboundA: string,
  outboundB: string,
): Promise<Pair> {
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
  await seedTransaction(connection, itemA, warehouseA, batchA, outboundA, -2);
  await seedTransaction(connection, itemB, warehouseB, batchB, outboundB, -3);
  // 对照组：A 最近有一笔入库，不能被当成出库，否则呆滞天数会被最近入库带偏。
  await seedTransaction(connection, itemA, warehouseA, batchA, daysAgo(1), 5);
  return {
    itemA, itemB,
    categoryA: categoryA.id, categoryB: categoryB.id,
    warehouseA, warehouseB, batchA, batchB,
  };
}

const queryOf = (params: Readonly<Record<string, string>>): string =>
  `?${new URLSearchParams({ ...params }).toString()}`;

async function list(
  session: TestSession,
  path: string,
  params: Readonly<Record<string, string>> = {},
): Promise<PageBody> {
  const response = await session.fetch(`${path}${queryOf(params)}`, get());
  expect(response.status, `${path} 应可读：${await response.clone().text()}`).toBe(200);
  return (await jsonOf(response)) as unknown as PageBody;
}

const batches = (body: PageBody): string[] =>
  body.items.map((row) => String(row.batchNo)).sort();

test('批次查询：六项筛选各有 A / B / 不筛的对照组', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const pair = await seedPair(
    admin, connection,
    '2026-01-20T08:00:00Z', '2026-03-20T08:00:00Z',
  );
  const both = [pair.batchA, pair.batchB].sort();
  expect(batches(await list(admin, '/stock/batches'))).toEqual(both);

  // 每条筛选项都取两个不同的值：A 只回 A、B 只回 B；不筛回两条。
  const cases: readonly (readonly [string, string, string, string[]])[] = [
    ['itemId', pair.itemA, pair.itemB, [pair.batchA, pair.batchB]],
    ['warehouseId', pair.warehouseA, pair.warehouseB, [pair.batchA, pair.batchB]],
    ['batchNo', pair.batchA, pair.batchB, [pair.batchA, pair.batchB]],
    ['from', '2026-02-01T00:00:00Z', '2026-04-01T00:00:00Z', [[pair.batchB], []]],
    ['to', '2026-02-01T00:00:00Z', '2026-04-01T00:00:00Z', [[pair.batchA], both]],
    ['qty', '10', '100', [pair.batchA, pair.batchB]],
  ];
  for (const [key, valueA, valueB, expected] of cases) {
    const a = await list(admin, '/stock/batches', { [key]: valueA });
    const b = await list(admin, '/stock/batches', { [key]: valueB });
    const none = await list(admin, '/stock/batches');
    if (key === 'from' || key === 'to') {
      expect(batches(a), `${key}=A`).toEqual(expected[0] as string[]);
      expect(batches(b), `${key}=B`).toEqual(expected[1] as string[]);
    } else {
      expect(batches(a), `${key}=A`).toEqual([expected[0] as string]);
      expect(batches(b), `${key}=B`).toEqual([expected[1] as string]);
    }
    expect(batches(none), `${key} 不筛`).toEqual(both);
  }
});

test('呆滞料查询：档位与其余筛选项各有 A / B / 不筛的对照组', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const pair = await seedPair(admin, connection, daysAgo(45), daysAgo(200));
  const both = [pair.batchA, pair.batchB].sort();
  const all = await list(admin, '/stock/slow-moving');
  expect(batches(all)).toEqual(both);

  const rowA = all.items.find((row) => row.batchNo === pair.batchA)!;
  const rowB = all.items.find((row) => row.batchNo === pair.batchB)!;
  expect(rowA).toMatchObject({ qty: 10, agingTier: '30' });
  expect(rowB).toMatchObject({ qty: 100, agingTier: '180' });
  expect(Number(rowA.idleDays)).toBeGreaterThanOrEqual(44);
  expect(Number(rowB.idleDays)).toBeGreaterThanOrEqual(199);
  expect(String(rowA.lastOutboundAt)).toContain('T');

  const cases: readonly (readonly [string, string, string, string, string])[] = [
    ['itemId', pair.itemA, pair.itemB, pair.batchA, pair.batchB],
    ['warehouseId', pair.warehouseA, pair.warehouseB, pair.batchA, pair.batchB],
    ['categoryId', pair.categoryA, pair.categoryB, pair.batchA, pair.batchB],
    ['qty', '10', '100', pair.batchA, pair.batchB],
    ['agingTier', '30', '180', pair.batchA, pair.batchB],
  ];
  for (const [key, valueA, valueB, batchAOnly, batchBOnly] of cases) {
    const a = await list(admin, '/stock/slow-moving', { [key]: valueA });
    const b = await list(admin, '/stock/slow-moving', { [key]: valueB });
    expect(batches(a), `${key}=A`).toEqual([batchAOnly]);
    expect(batches(b), `${key}=B`).toEqual([batchBOnly]);
    expect(batches(await list(admin, '/stock/slow-moving')), `${key} 不筛`).toEqual(both);
  }
});

test('从未出库的批次没有最近出库日期与天数，归入 180 天档', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const pair = await seedPair(admin, connection, daysAgo(45), daysAgo(200));
  await seedBalance(connection, pair.itemA, pair.warehouseA, unique('BN'), 7);

  const never = (await list(admin, '/stock/slow-moving', { qty: '7' })).items[0];
  expect(never.lastOutboundAt).toBeNull();
  expect(never.idleDays).toBeNull();
  expect(never.agingTier).toBe('180');
  expect(batches(await list(admin, '/stock/slow-moving', { agingTier: '180' })))
    .toContain(String(never.batchNo));
});

test('两个端点都先授权后读内容：无 stockView 的用户 403', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await seedPair(admin, connection, daysAgo(45), daysAgo(200));
  const { session: viewer } = await makeRoleUser(admin, testApp, 'invreportviewer', []);

  for (const path of ['/stock/batches', '/stock/slow-moving']) {
    const denied = await viewer.fetch(`${path}?itemId=not-a-real-id`, get());
    expect(denied.status, `${path} 无授权应 403`).toBe(403);
    const text = await denied.text();
    expect(text).not.toContain('batchNo');
  }
});
