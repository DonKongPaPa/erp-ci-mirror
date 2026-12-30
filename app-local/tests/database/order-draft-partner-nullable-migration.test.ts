// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { createDatabaseTest, describeMigration } from '@nocobase/app-testing/server';
import type { DatabaseConnection } from '@nocobase/db';
import { describe, expect } from 'vitest';

import migration from '../../database/main/migrations/202612230002_order_partner_nullable.js';

/**
 * R-120 第一片：purchase_orders.supplier_id / sales_orders.customer_id 改为可空，
 * 并把存量空串 '' 规范化为 NULL（幂等）。down 遇到任一列为 NULL 的订单时报错中止、
 * 不删任何单据；空串规范化不回滚。
 */
const sources = [
  {
    packageName: 'order-draft-partner-nullable-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const PURCHASE_EMPTY_ID = `po-r120-${randomUUID()}`;
const PURCHASE_KEPT_ID = `po-r120-${randomUUID()}`;
const SALES_EMPTY_ID = `so-r120-${randomUUID()}`;
const SALES_KEPT_ID = `so-r120-${randomUUID()}`;

async function insertEmptyPartnerDrafts(
  connection: DatabaseConnection,
): Promise<void> {
  const now = new Date();
  await connection.query.insertInto('purchaseOrders').values({
    id: PURCHASE_EMPTY_ID,
    orderNo: `CG-R120-${randomUUID().slice(0, 8)}`,
    supplierId: '',
    orderDate: '2026-12-23',
    createdById: 'tester',
    createdAt: now,
    updatedAt: now,
  }).execute();
  await connection.query.insertInto('purchaseOrders').values({
    id: PURCHASE_KEPT_ID,
    orderNo: `CG-R120-${randomUUID().slice(0, 8)}`,
    supplierId: 'supplier-r120',
    orderDate: '2026-12-23',
    createdById: 'tester',
    createdAt: now,
    updatedAt: now,
  }).execute();
  await connection.query.insertInto('salesOrders').values({
    id: SALES_EMPTY_ID,
    orderNo: `XS-R120-${randomUUID().slice(0, 8)}`,
    customerId: '',
    orderDate: '2026-12-23',
    createdById: 'tester',
    createdAt: now,
    updatedAt: now,
  }).execute();
  await connection.query.insertInto('salesOrders').values({
    id: SALES_KEPT_ID,
    orderNo: `XS-R120-${randomUUID().slice(0, 8)}`,
    customerId: 'customer-r120',
    orderDate: '2026-12-23',
    createdById: 'tester',
    createdAt: now,
    updatedAt: now,
  }).execute();
}

async function deleteFixtureRows(
  connection: DatabaseConnection,
): Promise<void> {
  for (const id of [PURCHASE_EMPTY_ID, PURCHASE_KEPT_ID]) {
    await connection.query.deleteFrom('purchaseOrders').where('id', '=', id).execute();
  }
  for (const id of [SALES_EMPTY_ID, SALES_KEPT_ID]) {
    await connection.query.deleteFrom('salesOrders').where('id', '=', id).execute();
  }
}

describe('R-120：订单往来单位改可空的迁移', () => {
  describeMigration('202612230002_order_partner_nullable', {
    sources,
    before: async ({ connection, expectCollection }) => {
      await expectCollection('purchaseOrders').toHaveField('supplierId', {
        type: 'string', length: 64, nullable: false,
      });
      await expectCollection('salesOrders').toHaveField('customerId', {
        type: 'string', length: 64, nullable: false,
      });
      await insertEmptyPartnerDrafts(connection);
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('purchaseOrders').toHaveField('supplierId', {
        type: 'string', length: 64, nullable: true,
      });
      await expectCollection('salesOrders').toHaveField('customerId', {
        type: 'string', length: 64, nullable: true,
      });
      const purchaseEmpty = await connection.query
        .selectFrom('purchaseOrders').selectAll()
        .where('id', '=', PURCHASE_EMPTY_ID).executeTakeFirstOrThrow();
      const purchaseKept = await connection.query
        .selectFrom('purchaseOrders').selectAll()
        .where('id', '=', PURCHASE_KEPT_ID).executeTakeFirstOrThrow();
      expect(purchaseEmpty.supplierId, '空串规范化为 NULL').toBeNull();
      expect(purchaseKept.supplierId, '非空往来单位原样保留').toBe('supplier-r120');
      const salesEmpty = await connection.query
        .selectFrom('salesOrders').selectAll()
        .where('id', '=', SALES_EMPTY_ID).executeTakeFirstOrThrow();
      const salesKept = await connection.query
        .selectFrom('salesOrders').selectAll()
        .where('id', '=', SALES_KEPT_ID).executeTakeFirstOrThrow();
      expect(salesEmpty.customerId, '空串规范化为 NULL').toBeNull();
      expect(salesKept.customerId, '非空往来单位原样保留').toBe('customer-r120');

      // 清掉夹具行：down 不允许在存在 NULL 往来单位时回滚。
      await deleteFixtureRows(connection);
    },
    down: async ({ connection, expectCollection }) => {
      await expectCollection('purchaseOrders').toHaveField('supplierId', {
        type: 'string', length: 64, nullable: false,
      });
      await expectCollection('salesOrders').toHaveField('customerId', {
        type: 'string', length: 64, nullable: false,
      });
      // describeMigration 会再跑一次 up；把空串夹具再放一遍以验证第二次规范化。
      await insertEmptyPartnerDrafts(connection);
    },
  });
});

const test = createDatabaseTest();
const noopBuilder = new Proxy({}, { get: () => async () => undefined }) as never;

async function createMinimalPartnerTables(
  connection: DatabaseConnection,
): Promise<void> {
  await connection.builder.createCollection('purchaseOrders', (collection) => {
    collection.string('id', { length: 64 }).notNull();
    collection.string('supplierId', { length: 64 }).nullable();
    collection.primary('id');
  });
  await connection.builder.createCollection('salesOrders', (collection) => {
    collection.string('id', { length: 64 }).notNull();
    collection.string('customerId', { length: 64 }).nullable();
    collection.primary('id');
  });
}

test('空串规范化为 NULL 且重复执行不改任何行', async ({ connection }) => {
  await createMinimalPartnerTables(connection);
  await connection.query.insertInto('purchaseOrders').values([
    { id: 'po-empty', supplierId: '' },
    { id: 'po-kept', supplierId: 'supplier-1' },
  ]).execute();
  await connection.query.insertInto('salesOrders').values([
    { id: 'so-empty', customerId: '' },
    { id: 'so-kept', customerId: 'customer-1' },
  ]).execute();

  await migration.up({ builder: noopBuilder, query: connection.query } as never);
  const purchaseRows = await connection.query
    .selectFrom('purchaseOrders').selectAll().orderBy('id', 'asc').execute();
  const salesRows = await connection.query
    .selectFrom('salesOrders').selectAll().orderBy('id', 'asc').execute();
  expect(purchaseRows).toEqual([
    { id: 'po-empty', supplierId: null },
    { id: 'po-kept', supplierId: 'supplier-1' },
  ]);
  expect(salesRows).toEqual([
    { id: 'so-empty', customerId: null },
    { id: 'so-kept', customerId: 'customer-1' },
  ]);

  // 第二次执行：没有空串时不改任何行。
  await migration.up({ builder: noopBuilder, query: connection.query } as never);
  expect(await connection.query
    .selectFrom('purchaseOrders').selectAll().orderBy('id', 'asc').execute())
    .toEqual(purchaseRows);
  expect(await connection.query
    .selectFrom('salesOrders').selectAll().orderBy('id', 'asc').execute())
    .toEqual(salesRows);
});

test('有 NULL 往来单位的订单时 down 报错中止且不删单据', async ({ connection }) => {
  await createMinimalPartnerTables(connection);
  await connection.query.insertInto('purchaseOrders').values([
    { id: 'po-null', supplierId: null },
    { id: 'so-kept', supplierId: 'supplier-1' },
  ]).execute();

  await expect(
    migration.down!({ builder: noopBuilder, query: connection.query } as never),
  ).rejects.toThrow(/supplier_id|往来单位|partner/iu);

  const rows = await connection.query
    .selectFrom('purchaseOrders').selectAll().where('id', '=', 'po-null').execute();
  expect(rows, '报错中止后草稿仍在').toEqual([{ id: 'po-null', supplierId: null }]);
  const kept = await connection.query
    .selectFrom('purchaseOrders').selectAll().where('id', '=', 'so-kept').execute();
  expect(kept, '不删任何单据').toEqual([{ id: 'so-kept', supplierId: 'supplier-1' }]);

  // 清掉 NULL 草稿后可以回滚（结构变更由桩接住）。
  await connection.query.deleteFrom('purchaseOrders').where('id', '=', 'po-null').execute();
  await expect(
    migration.down!({ builder: noopBuilder, query: connection.query } as never),
  ).resolves.toBeUndefined();
});
