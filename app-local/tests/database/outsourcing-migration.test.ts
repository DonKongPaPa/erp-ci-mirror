// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-094 第一片验收 1：迁移 202611260040 建三张表、给 stockDocs 加回链列，
 * 主键/唯一/部分索引逐项钉在真库物理结构上；数量 decimal(18,4)、加工费 decimal(18,2)，
 * 时间戳带时区、日期列是 date。不建外键。down 要把三张表、索引与列都收干净。
 */
const sources = [
  {
    packageName: 'outsourcing-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

async function expectDecimal(
  connection: { client<T>(): Promise<T> },
  table: string,
  column: string,
  precision: number,
  scale: number,
): Promise<void> {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{
    rows?: { numeric_precision: number; numeric_scale: number }[];
  }>(
    `select numeric_precision, numeric_scale from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = ?`,
    [table, column],
  );
  const row = result.rows?.[0];
  expect({ precision: Number(row?.numeric_precision), scale: Number(row?.numeric_scale) },
    `${table}.${column} 精度`).toEqual({ precision, scale });
}

describe('R-094：整单委外的迁移', () => {
  describeMigration('202611260040_outsourcing_orders', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const orders = await expectCollection('outsourcingOrders').toExist();
      expect(orders.primaryKey).toEqual(['id']);
      expect(Object.keys(orders.fields).sort()).toEqual([
        'createdAt', 'createdById', 'docNo', 'id', 'partnerId', 'processingFee',
        'recordDate', 'remark', 'sourceWarehouseId', 'status', 'targetWarehouseId', 'updatedAt',
      ].sort());
      await expectCollection('outsourcingOrders').toHaveField('docNo', { type: 'string', length: 64, nullable: false });
      await expectCollection('outsourcingOrders').toHaveField('status', { type: 'string', length: 16, nullable: false });
      await expectCollection('outsourcingOrders').toHaveField('recordDate', { type: 'date', nullable: false });
      await expectCollection('outsourcingOrders').toHaveField('createdAt', { type: 'datetimeTz', nullable: false });
      await expectDecimal(connection, 'outsourcing_orders', 'processing_fee', 18, 2);
      await expectCollection('outsourcingOrders').toHaveIndex(['status', 'recordDate']);
      await expectCollection('outsourcingOrders').toHaveIndex(['partnerId']);

      for (const table of ['outsourcingProductLines', 'outsourcingMaterialLines'] as const) {
        const lines = await expectCollection(table).toExist();
        expect(lines.primaryKey).toEqual(['id']);
        expect(lines.foreignKeys).toHaveLength(0);
        await expectCollection(table).toHaveIndex(['orderId']);
        await expectDecimal(
          connection,
          table === 'outsourcingProductLines' ? 'outsourcing_product_lines' : 'outsourcing_material_lines',
          'qty', 18, 4,
        );
      }
      const physical = await connection.schemaInspector.getPhysicalCollection({ tableName: 'stock_docs' });
      expect([...(physical?.indexes.map((index) => index.name) ?? [])]).toContain(
        'uq_stock_docs_outsource_receipt',
      );
      await expectCollection('stockDocs').toHaveField('outsourcingOrderId', {
        type: 'string', length: 64, nullable: true,
      });

      // 部分唯一索引真库实证：同一委外单两张 other_in 单，第二张必须被数据库拒绝。
      const knex = await connection.client<Knex>();
      const orderId = `oo-${randomUUID()}`;
      const now = new Date();
      await knex('outsourcing_orders').insert({
        id: orderId, doc_no: `WW-${randomUUID()}`, record_date: '2026-11-29',
        source_warehouse_id: 'w1', target_warehouse_id: 'w2', partner_id: 'p1',
        status: 'issued', remark: '', created_by_id: 'migration-test',
        created_at: now, updated_at: now,
      });
      const insertReceipt = (id: string) => knex('stock_docs').insert({
        id, doc_no: `RK-${id}`, doc_type: 'in', reason: 'other_in', status: 'draft',
        remark: '', created_by_id: 'migration-test', created_at: now, updated_at: now,
        outsourcing_order_id: orderId,
      });
      await insertReceipt(`in-${randomUUID()}`);
      await expect(insertReceipt(`in-${randomUUID()}`)).rejects.toMatchObject({
        code: '23505',
      });
      // other_out 不受这条索引约束。
      await knex('stock_docs').insert({
        id: `out-${randomUUID()}`, doc_no: `CK-${randomUUID()}`, doc_type: 'out',
        reason: 'other_out', status: 'draft', remark: '', created_by_id: 'migration-test',
        created_at: now, updated_at: now, outsourcing_order_id: orderId,
      });
    },
    down: async ({ expectCollection }) => {
      await expectCollection('outsourcingOrders').not.toExist();
      await expectCollection('outsourcingProductLines').not.toExist();
      await expectCollection('outsourcingMaterialLines').not.toExist();
      await expectCollection('stockDocs').toExist();
      const stockDocs = await expectCollection('stockDocs').toExist();
      expect(Object.keys(stockDocs.fields)).not.toContain('outsourcingOrderId');
    },
  });
});
