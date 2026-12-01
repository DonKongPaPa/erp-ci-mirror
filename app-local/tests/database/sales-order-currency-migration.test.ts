// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-022 复刻补齐第 4 条：销售订单的币种列。
 * 只加一列：string(8)、可空、不设库级默认值；`down` 只删这一列。
 * 迁移不回填：迁移前入库的老行，迁移后 `currencyCode` 仍是 null；
 * 新建时由服务端填 CNY（sales-orders-api 的列形状用例钉住这个行为）。
 */
const sources = [{
  packageName: 'sales-order-currency-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

// 老行的标识在 before 里插入、up 里读回；带随机尾避免撞上残留库里的单据号。
const OLD_ROW_ID = `so-cur-${Math.random().toString(36).slice(2, 10)}`;
const OLD_ROW_NO = `XS-CUR-${Math.random().toString(36).slice(2, 8)}`;

describe('R-022 复刻补齐第 4 条：销售订单币种列', () => {
  describeMigration('202612010013_sales_order_currency', {
    sources,
    before: async ({ connection }) => {
      // 老行：迁移之前就在的单，不给币种。
      const now = '2026-12-01T06:00:00.000Z';
      await connection.query.insertInto('sales_orders').values({
        id: OLD_ROW_ID,
        order_no: OLD_ROW_NO,
        customer_id: 'cu-test',
        order_date: '2026-12-01',
        created_by_id: 'tester',
        created_at: now,
        updated_at: now,
      }).execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('salesOrders').toHaveField('currencyCode', {
        type: 'string', length: 8, nullable: true,
      });
      const knex = await connection.client<Knex>();
      const result = await knex.raw<{
        rows?: { column_default: string | null; is_nullable: string; character_maximum_length: number }[];
      }>(
        `select column_default, is_nullable, character_maximum_length
           from information_schema.columns
          where table_schema = current_schema()
            and table_name = 'sales_orders' and column_name = 'currency_code'`,
      );
      const row = result.rows?.[0];
      expect(row?.is_nullable).toBe('YES');
      expect(Number(row?.character_maximum_length)).toBe(8);
      // 返工：不设库级默认值 —— 库级默认会把老行一并回填成 CNY，与「迁移不回填」矛盾。
      expect(row?.column_default, '迁移不该设库级默认值').toBeNull();

      // 老行不回填：迁移前插入的单，迁移后 currencyCode 仍是 null。
      const stored = await connection.query.selectFrom('sales_orders')
        .selectAll().where('id', '=', OLD_ROW_ID).executeTakeFirstOrThrow();
      expect(stored.currencyCode, '老行不该被迁移回填').toBeNull();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('salesOrders').not.toHaveField('currencyCode');
    },
  });
});
