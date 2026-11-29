// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * R-092：单台产品码表的列、主键、唯一与索引逐项钉在真 Postgres 的物理结构上。
 * 一台一码靠 unitCode 全表唯一；不建班次、客户与发货列，也不建外键与 CHECK。
 */
const sources = [
  {
    packageName: 'product-units-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const FIELDS = [
  'id', 'unitCode', 'itemId', 'workOrderId', 'workOrderOperationId',
  'batchNo', 'reportId', 'reportedAt', 'employeeUserId', 'status',
  'receiptStockDocId', 'receiptLineId', 'receivedAt', 'createdById',
  'createdAt', 'updatedAt',
].sort();

describe('R-092 单台产品码的迁移', () => {
  describeMigration('202611260041_product_units', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const units = await expectCollection('productUnits').toExist();
      expect(Object.keys(units.fields).sort(), 'productUnits 的列').toEqual(FIELDS);
      expect(units.primaryKey).toEqual(['id']);
      expect(units.foreignKeys).toHaveLength(0);
      await expectCollection('productUnits').toHaveIndex(['unitCode'], { unique: true });
      await expectCollection('productUnits').toHaveIndex(['workOrderId', 'status']);
      await expectCollection('productUnits').toHaveIndex(['receiptStockDocId']);

      const physical = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'product_units',
      });
      expect([...(physical?.indexes.map((index) => index.name) ?? [])].sort()).toEqual([
        'ix_product_units_receipt', 'ix_product_units_wo', 'pk_product_units',
        'uq_product_units_code',
      ]);

      // 班次只来自报工、发货不记序列号：这三列不能出现在单台码上。
      const names = Object.keys(units.fields).join(',');
      expect(names).not.toMatch(/shiftId|customerId|shippingDocId|customer|shipping/u);

      const now = '2026-11-28T01:00:00.000Z';
      const id = randomUUID();
      await connection.query.insertInto('product_units').values({
        id, unitCode: 'SN-R092-0001', itemId: randomUUID(), workOrderId: randomUUID(),
        status: 'generated', createdById: 'r092-migration-test', createdAt: now, updatedAt: now,
      }).execute();
      await expect(connection.query.insertInto('product_units').values({
        id: randomUUID(), unitCode: 'SN-R092-0001', itemId: randomUUID(), workOrderId: randomUUID(),
        status: 'generated', createdById: 'r092-migration-test', createdAt: now, updatedAt: now,
      }).execute(), '单台码全表唯一').rejects.toThrow();

      const row = await connection.query.selectFrom('product_units').selectAll()
        .where('id', '=', id).executeTakeFirstOrThrow();
      expect(row.batchNo).toBeNull();
      expect(row.reportId).toBeNull();
      expect(row.receiptStockDocId).toBeNull();
      expect(row.status).toBe('generated');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('productUnits').not.toExist();
    },
  });
});
