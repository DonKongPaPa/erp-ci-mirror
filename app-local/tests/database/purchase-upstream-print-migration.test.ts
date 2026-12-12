// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { describe, expect } from 'vitest';

/**
 * RS-PUR-023 迁移：只钉住本片加的三列。
 * purchase_orders.upstreamSalesOrderId（可空）、purchase_orders.printStatus（非空默认 unprinted）、
 * order_reviews.kind（非空默认 sales，既有评审仍是销售）。down 逐列删除。
 * 迁移号 202612010065：合并主线后 064 已被别的片占用，改号后重跑本测试。
 * 上游 MRP 编号依赖 MRP 运算，本应用无 MRP，不加列（RS-MFG-017）。
 */
const sources = [{
  packageName: 'purchase-upstream-print-migration-test',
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

const OLD_ORDER_ID = `po-up-${randomUUID()}`;
const OLD_REVIEW_ID = `rv-up-${randomUUID()}`;

describe('RS-PUR-023：采购上游销售订单与打印状态迁移', () => {
  describeMigration('202612010065_purchase_upstream_print_status', {
    sources,
    before: async ({ connection }) => {
      const now = '2026-11-27T02:00:00.000Z';
      await connection.query.insertInto('purchase_orders').values({
        id: OLD_ORDER_ID,
        order_no: `PO-UP-${randomUUID().slice(0, 6)}`,
        supplier_id: 'su-upstream',
        order_date: '2026-11-27',
        created_by_id: 'tester',
        created_at: now,
        updated_at: now,
      }).execute();
      await connection.query.insertInto('order_reviews').values({
        id: OLD_REVIEW_ID,
        sales_order_id: 'so-upstream',
        status: 'draft',
        reviewer_user_id: 'reviewer-upstream',
        reviewed_at: now,
        created_by_id: 'tester',
        created_at: now,
        updated_at: now,
      }).execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('purchaseOrders').toHaveField('upstreamSalesOrderId', {
        type: 'string', length: 64, nullable: true,
      });
      await expectCollection('purchaseOrders').toHaveField('printStatus', {
        type: 'string', length: 16, nullable: false,
      });
      await expectCollection('orderReviews').toHaveField('kind', {
        type: 'string', length: 16, nullable: false,
      });

      const orders = await columnsOf(connection, 'purchase_orders', [
        'upstream_sales_order_id', 'print_status',
      ]);
      expect(Number(orders.upstream_sales_order_id?.character_maximum_length)).toBe(64);
      expect(orders.upstream_sales_order_id?.is_nullable).toBe('YES');
      expect(orders.upstream_sales_order_id?.column_default).toBeNull();
      expect(Number(orders.print_status?.character_maximum_length)).toBe(16);
      expect(orders.print_status?.is_nullable).toBe('NO');
      expect(orders.print_status?.column_default).toContain('unprinted');

      const reviews = await columnsOf(connection, 'order_reviews', ['kind']);
      expect(Number(reviews.kind?.character_maximum_length)).toBe(16);
      expect(reviews.kind?.is_nullable).toBe('NO');
      expect(reviews.kind?.column_default).toContain('sales');

      const oldOrder = await connection.query.selectFrom('purchase_orders')
        .selectAll().where('id', '=', OLD_ORDER_ID).executeTakeFirstOrThrow();
      expect(oldOrder.upstreamSalesOrderId).toBeNull();
      expect(oldOrder.printStatus).toBe('unprinted');
      const oldReview = await connection.query.selectFrom('order_reviews')
        .selectAll().where('id', '=', OLD_REVIEW_ID).executeTakeFirstOrThrow();
      expect(oldReview.kind).toBe('sales');

      const noMrp = await columnsOf(connection, 'purchase_orders', ['upstream_mrp_no']);
      expect(noMrp.upstream_mrp_no, 'MRP 编号依赖 MRP 运算，本应用无 MRP，不加列').toBeUndefined();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('purchaseOrders').not.toHaveField('upstreamSalesOrderId');
      await expectCollection('purchaseOrders').not.toHaveField('printStatus');
      await expectCollection('orderReviews').not.toHaveField('kind');
    },
  });
});
