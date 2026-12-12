// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-022 复刻补齐（第三批）RS-SAL-004：销售订单的「销售方」列。
 * 只加一列：string(32)、可空、不设库级默认值，加一枚索引；`down` 只删这一列。
 * 迁移不回填：迁移前入库的老行，迁移后 `salesPartyCode` 仍是 null；空着表示未填。
 */
const sources = [{
  packageName: 'sales-order-sales-party-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

// 老行的标识在 before 里插入、up 里读回；带随机尾避免撞上残留库里的单据号。
const OLD_ROW_ID = `so-party-${Math.random().toString(36).slice(2, 10)}`;
const OLD_ROW_NO = `XS-PARTY-${Math.random().toString(36).slice(2, 8)}`;

describe('R-022 复刻补齐（第三批）RS-SAL-004：销售订单销售方列', () => {
  describeMigration('202612010051_sales_order_sales_party', {
    sources,
    before: async ({ connection }) => {
      // 老行：迁移之前就在的单，没有销售方。
      const now = '2026-12-02T06:00:00.000Z';
      await connection.query.insertInto('sales_orders').values({
        id: OLD_ROW_ID,
        order_no: OLD_ROW_NO,
        customer_id: 'cu-test',
        order_date: '2026-12-02',
        created_by_id: 'tester',
        created_at: now,
        updated_at: now,
      }).execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('salesOrders').toHaveField('salesPartyCode', {
        type: 'string', length: 32, nullable: true,
      });
      await expectCollection('salesOrders').toHaveIndex(['salesPartyCode']);
      const knex = await connection.client<Knex>();
      const indexRows = await knex.raw<{ rows?: { indexname: string }[] }>(
        `select indexname from pg_indexes
          where schemaname = current_schema() and tablename = 'sales_orders'
            and indexname = 'ix_sales_orders_sales_party'`,
      );
      expect(indexRows.rows?.map((row) => row.indexname))
        .toEqual(['ix_sales_orders_sales_party']);
      const result = await knex.raw<{
        rows?: { column_default: string | null; is_nullable: string; character_maximum_length: number }[];
      }>(
        `select column_default, is_nullable, character_maximum_length
           from information_schema.columns
          where table_schema = current_schema()
            and table_name = 'sales_orders' and column_name = 'sales_party_code'`,
      );
      const row = result.rows?.[0];
      expect(row?.is_nullable).toBe('YES');
      expect(Number(row?.character_maximum_length)).toBe(32);
      // 不设库级默认值：空着就是未填，不预录任何销售方。
      expect(row?.column_default, '迁移不该设库级默认值').toBeNull();

      // 老行不回填。
      const stored = await connection.query.selectFrom('sales_orders')
        .selectAll().where('id', '=', OLD_ROW_ID).executeTakeFirstOrThrow();
      expect(stored.salesPartyCode, '老行不该被迁移回填').toBeNull();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('salesOrders').not.toHaveField('salesPartyCode');
    },
  });
});
