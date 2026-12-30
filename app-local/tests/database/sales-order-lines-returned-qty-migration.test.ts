// @vitest-environment node
import path from 'node:path';

import { describeMigration } from '@nocobase/app-testing/server';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

import { RETURNED_QTY_CORRECTION_SQL } from '../../database/main/migrations/202612220007_sales_order_lines_returned_qty.js';

/**
 * R-022 补记：销售订单明细加 returnedQty，并从已过账、原因为 sales_return
 * 的入库单明细回算 returned_qty、把之前被冲减的 shipped_qty 补回去。
 * 数据修正幂等：重复执行结果不变；down 把补回的数量撤回再删列。
 */
const sources = [{
  packageName: 'sales-order-lines-returned-qty-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

const suffix = Math.random().toString(36).slice(2, 8);
const ORDER_ID = `so-ret-${suffix}`;
const LINE_WITH_RETURN = `sol-ret-${suffix}`;
const LINE_PLAIN = `sol-plain-${suffix}`;
const ITEM_A = `item-a-${suffix}`;
const ITEM_B = `item-b-${suffix}`;
const WAREHOUSE = `wh-ret-${suffix}`;

async function columnInfo(
  connection: DatabaseConnection,
  table: string,
  column: string,
): Promise<{
  data_type: string;
  is_nullable: string;
  column_default: string | null;
  numeric_precision: number | null;
  numeric_scale: number | null;
} | undefined> {
  const knex = await connection.client<Knex>();
  return (await knex.raw<{
    rows?: {
      data_type: string;
      is_nullable: string;
      column_default: string | null;
      numeric_precision: number | null;
      numeric_scale: number | null;
    }[];
  }>(
    `select data_type, is_nullable, column_default, numeric_precision, numeric_scale
       from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = ?`,
    [table, column],
  )).rows?.[0];
}

async function lineRows(
  connection: DatabaseConnection,
  withReturned: boolean,
): Promise<Map<string, { shipped: number; returned: number | null }>> {
  const knex = await connection.client<Knex>();
  const columns = withReturned ? 'id, shipped_qty, returned_qty' : 'id, shipped_qty';
  const result = await knex.raw<{
    rows?: { id: string; shipped_qty: string | number; returned_qty?: string | number | null }[];
  }>(`select ${columns} from sales_order_lines where order_id = ?`, [ORDER_ID]);
  return new Map((result.rows ?? []).map((row) => [row.id, {
    shipped: Number(row.shipped_qty),
    returned: row.returned_qty === undefined || row.returned_qty === null
      ? null
      : Number(row.returned_qty),
  }]));
}

describe('R-022 补记：销售订单明细 returnedQty 与数据修正迁移', () => {
  describeMigration('202612220007_sales_order_lines_returned_qty', {
    sources,
    before: async ({ connection }) => {
      const now = new Date('2026-12-22T02:00:00.000Z');
      const knex = await connection.client<Knex>();
      await knex('sales_orders').insert({
        id: ORDER_ID,
        order_no: `XS-RET-${suffix}`,
        customer_id: 'customer-test',
        order_date: '2026-12-01',
        status: 'shipped',
        remark: '',
        created_by_id: 'tester',
        created_at: now,
        updated_at: now,
      });
      // 迁移前的状态：发 10 退 2 后旧逻辑已把 shipped_qty 冲成 8；另一行没有退货。
      await knex('sales_order_lines').insert([
        {
          id: LINE_WITH_RETURN,
          order_id: ORDER_ID,
          item_id: ITEM_A,
          qty: 10,
          shipped_qty: 8,
        },
        {
          id: LINE_PLAIN,
          order_id: ORDER_ID,
          item_id: ITEM_B,
          qty: 5,
          shipped_qty: 5,
        },
      ]);
      // 已过账的销售退货入库单（2 件）与已过账的销售出库单（10 件）；
      // 未过账的退货单与别的物品不入回算。
      await knex('return_docs').insert({
        id: `ret-${suffix}`,
        doc_no: `TH-RET-${suffix}`,
        doc_type: 'sales',
        source_type: 'order',
        source_id: ORDER_ID,
        status: 'posted',
        remark: '',
        created_by_id: 'tester',
        created_at: now,
        updated_at: now,
        posted_at: now,
        posted_by_id: 'tester',
      });
      await knex('stock_docs').insert([
        {
          id: `sd-issue-${suffix}`,
          doc_no: `CK-RET-${suffix}`,
          doc_type: 'out',
          reason: 'sales_issue',
          status: 'posted',
          source_type: 'sales_order',
          source_id: ORDER_ID,
          remark: '',
          created_by_id: 'tester',
          created_at: now,
          updated_at: now,
          posted_at: now,
          posted_by_id: 'tester',
        },
        {
          id: `sd-return-${suffix}`,
          doc_no: `RK-RET-${suffix}`,
          doc_type: 'in',
          reason: 'sales_return',
          status: 'posted',
          source_type: 'sales_order',
          source_id: ORDER_ID,
          return_doc_id: `ret-${suffix}`,
          remark: '',
          created_by_id: 'tester',
          created_at: now,
          updated_at: now,
          posted_at: now,
          posted_by_id: 'tester',
        },
        {
          id: `sd-draft-return-${suffix}`,
          doc_no: `RK-DRAFT-${suffix}`,
          doc_type: 'in',
          reason: 'sales_return',
          status: 'draft',
          source_type: 'sales_order',
          source_id: ORDER_ID,
          remark: '',
          created_by_id: 'tester',
          created_at: now,
          updated_at: now,
        },
      ]);
      await knex('stock_doc_lines').insert([
        {
          id: `sdl-issue-${suffix}`,
          doc_id: `sd-issue-${suffix}`,
          item_id: ITEM_A,
          warehouse_id: WAREHOUSE,
          batch_no: '',
          qty: 10,
        },
        {
          id: `sdl-return-${suffix}`,
          doc_id: `sd-return-${suffix}`,
          item_id: ITEM_A,
          warehouse_id: WAREHOUSE,
          batch_no: '',
          qty: 2,
        },
        {
          id: `sdl-draft-return-${suffix}`,
          doc_id: `sd-draft-return-${suffix}`,
          item_id: ITEM_A,
          warehouse_id: WAREHOUSE,
          batch_no: '',
          qty: 1,
        },
      ]);
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('salesOrderLines').toHaveField('returnedQty', {
        type: 'decimal',
        nullable: false,
      });
      const info = await columnInfo(connection, 'sales_order_lines', 'returned_qty');
      expect(info?.data_type).toBe('numeric');
      expect(info?.numeric_precision).toBe(18);
      expect(info?.numeric_scale).toBe(4);
      expect(info?.is_nullable).toBe('NO');
      expect(info?.column_default).toBe("'0'::numeric");

      const after = await lineRows(connection, true);
      expect(after.get(LINE_WITH_RETURN)).toEqual({ shipped: 10, returned: 2 });
      expect(after.get(LINE_PLAIN)).toEqual({ shipped: 5, returned: 0 });

      // 数据修正 SQL 重复执行结果不变。
      const knex = await connection.client<Knex>();
      await knex.raw(RETURNED_QTY_CORRECTION_SQL);
      const again = await lineRows(connection, true);
      expect(again.get(LINE_WITH_RETURN)).toEqual({ shipped: 10, returned: 2 });
      expect(again.get(LINE_PLAIN)).toEqual({ shipped: 5, returned: 0 });
    },
    down: async ({ connection, expectCollection }) => {
      // down 撤回数据修正（把补回的数量减回去），再删列。
      const rows = await lineRows(connection, false);
      expect(rows.get(LINE_WITH_RETURN)?.shipped).toBe(8);
      expect(rows.get(LINE_PLAIN)?.shipped).toBe(5);
      await expectCollection('salesOrderLines').not.toHaveField('returnedQty');
    },
  });
});
