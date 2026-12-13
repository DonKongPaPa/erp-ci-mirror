// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';
import type { Knex } from 'knex';

/**
 * R-023 W3-3/W3-4：五张表的列、主键、唯一与索引逐项钉在真 Postgres 的物理结构上。
 * 不建「上线单号」列、不建外键与 CHECK；工单不写库存占用列；down 只删各自的表。
 */
const sources = [
  {
    packageName: 'work-orders-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const INTERNAL_FIELDS = [
  'id', 'docNo', 'demandDate', 'productionDepartmentId', 'productionUserId',
  'salesOrderId', 'status', 'remark', 'createdById', 'createdAt', 'updatedAt',
].sort();
const INTERNAL_LINE_FIELDS = [
  'id', 'orderId', 'section', 'itemId', 'bomId', 'plannedQty', 'note',
].sort();
const ORDER_FIELDS = [
  'id', 'docNo', 'salesOrderId', 'internalProductionOrderId', 'productId',
  'demandDate', 'planQty', 'lockedBomId', 'lockedBomVersion', 'priority',
  'status', 'remark', 'createdById', 'createdAt', 'updatedAt',
].sort();
const ORDER_OP_FIELDS = [
  'id', 'workOrderId', 'operationId', 'stepNo', 'planQty', 'goodQty', 'badQty',
  'reopenCount', 'status',
].sort();
const REPORT_FIELDS = [
  'id', 'docNo', 'workOrderId', 'workOrderOperationId', 'shiftId', 'employeeUserId',
  'goodQty', 'badQty', 'defectItemId', 'simultaneousComplete', 'status',
  'reportedAt', 'createdById', 'createdAt', 'updatedAt',
].sort();

describe('R-023 W3-3/W3-4 工单与报工的迁移', () => {
  describeMigration('202611260036_work_orders', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const internal = await expectCollection('internalProductionOrders').toExist();
      expect(Object.keys(internal.fields).sort(), '内部生产单的列').toEqual(INTERNAL_FIELDS);
      expect(internal.primaryKey).toEqual(['id']);
      expect(internal.foreignKeys).toHaveLength(0);
      await expectCollection('internalProductionOrders').toHaveIndex(['docNo'], { unique: true });
      await expectCollection('internalProductionOrders').toHaveIndex(['status', 'demandDate']);

      const lines = await expectCollection('internalProductionOrderLines').toExist();
      expect(Object.keys(lines.fields).sort(), '明细的列').toEqual(INTERNAL_LINE_FIELDS);
      expect(lines.primaryKey).toEqual(['id']);
      expect(lines.foreignKeys).toHaveLength(0);
      await expectCollection('internalProductionOrderLines').toHaveIndex(['orderId', 'section']);

      const orders = await expectCollection('workOrders').toExist();
      expect(Object.keys(orders.fields).sort(), '工单的列').toEqual(ORDER_FIELDS);
      expect(orders.primaryKey).toEqual(['id']);
      expect(orders.foreignKeys).toHaveLength(0);
      await expectCollection('workOrders').toHaveIndex(['docNo'], { unique: true });
      await expectCollection('workOrders').toHaveIndex(['status', 'createdAt']);
      await expectCollection('workOrders').toHaveIndex(['salesOrderId']);
      // 没有「上线单号」列，也不占库存。
      expect(Object.keys(orders.fields).join(',')).not.toMatch(/onlineNo|onlineDocNo/u);
      expect(Object.keys(orders.fields).join(',')).not.toMatch(/reserved|occupied/u);

      const ops = await expectCollection('workOrderOperations').toExist();
      expect(Object.keys(ops.fields).sort(), '工单工序的列').toEqual(ORDER_OP_FIELDS);
      expect(ops.primaryKey).toEqual(['id']);
      expect(ops.foreignKeys).toHaveLength(0);
      await expectCollection('workOrderOperations').toHaveIndex(['workOrderId', 'operationId'], {
        unique: true,
      });
      await expectCollection('workOrderOperations').toHaveIndex(['workOrderId', 'stepNo']);

      const knex = await connection.client<Knex>();
      const decimalOf = async (table: string, column: string) => {
        const result = await knex.raw<{ rows?: { numeric_precision: number; numeric_scale: number }[] }>(
          `select numeric_precision, numeric_scale from information_schema.columns
            where table_schema = current_schema() and table_name = ? and column_name = ?`,
          [table, column],
        );
        return {
          precision: Number(result.rows?.[0]?.numeric_precision),
          scale: Number(result.rows?.[0]?.numeric_scale),
        };
      };
      expect(await decimalOf('work_orders', 'plan_qty')).toEqual({ precision: 18, scale: 4 });
      expect(await decimalOf('work_order_operations', 'good_qty')).toEqual({ precision: 18, scale: 4 });

      const physical = async (tableName: string) => {
        const found = await connection.schemaInspector.getPhysicalCollection({ tableName });
        return [...(found?.indexes.map((index) => index.name) ?? [])].sort();
      };
      expect(await physical('internal_production_orders')).toEqual([
        'ix_internal_prod_orders_status', 'pk_internal_prod_orders',
        'uq_internal_prod_orders_doc_no',
      ]);
      expect(await physical('internal_production_order_lines')).toEqual([
        'ix_internal_prod_lines_order', 'pk_internal_prod_lines',
      ]);
      expect(await physical('work_orders')).toEqual([
        'ix_work_orders_sales', 'ix_work_orders_status', 'pk_work_orders', 'uq_work_orders_doc_no',
      ]);
      expect(await physical('work_order_operations')).toEqual([
        'ix_work_order_ops_wo', 'pk_work_order_ops', 'uq_work_order_ops',
      ]);

      // 唯一约束在真库生效；累计列默认 0、工序默认 issued。
      const now = '2026-11-28T01:00:00.000Z';
      const orderId = randomUUID();
      await connection.query.insertInto('work_orders').values({
        id: orderId, docNo: 'GD-R023-0001', productId: randomUUID(), planQty: 100,
        lockedBomId: randomUUID(), lockedBomVersion: '1.0', status: 'issued',
        createdById: 'r023-migration-test', createdAt: now, updatedAt: now,
      }).execute();
      await expect(connection.query.insertInto('work_orders').values({
        id: randomUUID(), docNo: 'GD-R023-0001', productId: randomUUID(), planQty: 100,
        lockedBomId: randomUUID(), lockedBomVersion: '1.0', status: 'issued',
        createdById: 'r023-migration-test', createdAt: now, updatedAt: now,
      }).execute(), '工单号唯一').rejects.toThrow();
      await connection.query.insertInto('work_order_operations').values({
        id: randomUUID(), workOrderId: orderId, operationId: randomUUID(), stepNo: 1, planQty: 100,
      }).execute();
      const op = await connection.query.selectFrom('work_order_operations').selectAll()
        .where('workOrderId', '=', orderId).executeTakeFirstOrThrow();
      expect(Number(op.goodQty)).toBe(0);
      expect(Number(op.badQty)).toBe(0);
      expect(Number(op.reopenCount)).toBe(0);
      expect(op.status).toBe('issued');
    },
    down: async ({ expectCollection }) => {
      for (const name of [
        'workOrderOperations', 'workOrders', 'internalProductionOrderLines', 'internalProductionOrders',
      ]) {
        await expectCollection(name).not.toExist();
      }
    },
  });

  describeMigration('202611260037_work_reports', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const reports = await expectCollection('workReports').toExist();
      expect(Object.keys(reports.fields).sort(), '报工表的列').toEqual(REPORT_FIELDS);
      expect(reports.primaryKey).toEqual(['id']);
      expect(reports.foreignKeys).toHaveLength(0);
      await expectCollection('workReports').toHaveIndex(['docNo'], { unique: true });
      await expectCollection('workReports').toHaveIndex(['workOrderOperationId', 'reportedAt']);
      await expectCollection('workReports').toHaveIndex(['shiftId', 'reportedAt']);
      const knex = await connection.client<Knex>();
      const decimalOf = async (column: string) => {
        const result = await knex.raw<{ rows?: { numeric_precision: number; numeric_scale: number }[] }>(
          `select numeric_precision, numeric_scale from information_schema.columns
            where table_schema = current_schema() and table_name = 'work_reports' and column_name = ?`,
          [column],
        );
        return {
          precision: Number(result.rows?.[0]?.numeric_precision),
          scale: Number(result.rows?.[0]?.numeric_scale),
        };
      };
      expect(await decimalOf('good_qty')).toEqual({ precision: 18, scale: 4 });
      expect(await decimalOf('bad_qty')).toEqual({ precision: 18, scale: 4 });
      const physical = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'work_reports',
      });
      expect([...(physical?.indexes.map((index) => index.name) ?? [])].sort()).toEqual([
        'ix_work_reports_shift', 'ix_work_reports_wo_op', 'pk_work_reports', 'uq_work_reports_doc_no',
      ]);
      // 良品率不落库，也没有撤销标记列。
      expect(Object.keys(reports.fields).join(',')).not.toMatch(/goodRate|voided|deleted/u);
      const now = '2026-11-28T01:00:00.000Z';
      await connection.query.insertInto('work_reports').values({
        id: randomUUID(), docNo: 'BG-R023-0001', workOrderId: randomUUID(),
        workOrderOperationId: randomUUID(), shiftId: 'shift-r023', employeeUserId: randomUUID(),
        goodQty: 80, badQty: 20, status: 'draft', reportedAt: now,
        createdById: 'r023-migration-test', createdAt: now, updatedAt: now,
      }).execute();
      await expect(connection.query.insertInto('work_reports').values({
        id: randomUUID(), docNo: 'BG-R023-0001', workOrderId: randomUUID(),
        workOrderOperationId: randomUUID(), shiftId: 'shift-r023', employeeUserId: randomUUID(),
        goodQty: 1, badQty: 0, status: 'draft', reportedAt: now,
        createdById: 'r023-migration-test', createdAt: now, updatedAt: now,
      }).execute(), '报工单号唯一').rejects.toThrow();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('workReports').not.toExist();
    },
  });
});
