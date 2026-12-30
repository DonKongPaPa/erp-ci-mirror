// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { describe, expect } from 'vitest';

/**
 * R-130 第一片迁移：请购单头加来源销售订单 id、明细加来源订单行 id。
 * 两列可空、长度 64、各加索引；不建外键与 CHECK；down 逐列删除。
 */
const sources = [{
  packageName: 'purchase-request-sales-order-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

interface ColumnInfo {
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
  character_maximum_length: number | null;
}

const columnsOf = async (
  connection: { client<T>(): Promise<T> },
  table: string,
  names: readonly string[],
): Promise<Record<string, ColumnInfo>> => {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: ColumnInfo[] }>(
    `select column_name, data_type, is_nullable, column_default, character_maximum_length
       from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = any(?)`,
    [table, [...names]],
  );
  return Object.fromEntries((result.rows ?? []).map((row) => [row.column_name, row]));
};

const OLD_REQUEST_ID = `pr-r130-${randomUUID()}`;
const OLD_LINE_ID = `pl-r130-${randomUUID()}`;

describe('R-130：请购单来源销售订单的迁移', () => {
  describeMigration('202612220001_purchase_request_sales_order', {
    sources,
    before: async ({ connection }) => {
      const now = '2026-12-22T02:00:00.000Z';
      await connection.query.insertInto('purchaseRequests').values({
        id: OLD_REQUEST_ID,
        docNo: `QG-R130-${randomUUID().slice(0, 6)}`,
        requestDate: '2026-12-22',
        departmentId: 'dept-r130',
        requesterUserId: 'user-r130',
        description: '',
        status: 'draft',
        createdById: 'tester',
        createdAt: now,
        updatedAt: now,
      }).execute();
      await connection.query.insertInto('purchaseRequestLines').values({
        id: OLD_LINE_ID,
        requestId: OLD_REQUEST_ID,
        itemId: 'item-r130',
        qty: 1,
      }).execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('purchaseRequests').toHaveField('salesOrderId', {
        type: 'string', length: 64, nullable: true,
      });
      await expectCollection('purchaseRequestLines').toHaveField('salesOrderLineId', {
        type: 'string', length: 64, nullable: true,
      });
      await expectCollection('purchaseRequests').toHaveIndex(['salesOrderId']);
      await expectCollection('purchaseRequestLines').toHaveIndex(['salesOrderLineId']);
      expect((await expectCollection('purchaseRequests').toExist()).foreignKeys).toHaveLength(0);
      expect((await expectCollection('purchaseRequestLines').toExist()).foreignKeys).toHaveLength(0);

      const headers = await columnsOf(connection, 'purchase_requests', ['sales_order_id']);
      expect(Number(headers.sales_order_id?.character_maximum_length)).toBe(64);
      expect(headers.sales_order_id?.is_nullable).toBe('YES');
      expect(headers.sales_order_id?.data_type).toBe('character varying');
      expect(headers.sales_order_id?.column_default).toBeNull();

      const lines = await columnsOf(connection, 'purchase_request_lines', ['sales_order_line_id']);
      expect(Number(lines.sales_order_line_id?.character_maximum_length)).toBe(64);
      expect(lines.sales_order_line_id?.is_nullable).toBe('YES');
      expect(lines.sales_order_line_id?.data_type).toBe('character varying');
      expect(lines.sales_order_line_id?.column_default).toBeNull();

      const headerIndexes = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'purchase_requests',
      });
      expect(headerIndexes?.indexes.map((index) => index.name))
        .toContain('ix_purchase_requests_sales_order');
      const lineIndexes = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'purchase_request_lines',
      });
      expect(lineIndexes?.indexes.map((index) => index.name))
        .toContain('ix_purchase_request_lines_sales_line');

      const oldHeader = await connection.query.selectFrom('purchaseRequests')
        .selectAll().where('id', '=', OLD_REQUEST_ID).executeTakeFirstOrThrow();
      expect(oldHeader.salesOrderId).toBeNull();
      const oldLine = await connection.query.selectFrom('purchaseRequestLines')
        .selectAll().where('id', '=', OLD_LINE_ID).executeTakeFirstOrThrow();
      expect(oldLine.salesOrderLineId).toBeNull();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('purchaseRequests').not.toHaveField('salesOrderId');
      await expectCollection('purchaseRequestLines').not.toHaveField('salesOrderLineId');
    },
  });
});
