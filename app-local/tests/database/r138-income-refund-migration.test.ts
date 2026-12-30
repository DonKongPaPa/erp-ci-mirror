// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * 退款与退货腿第一片：income_records 加 is_refund / sales_return_id。
 * 只加两列，不改已有表结构；down 逆序删列。
 */
const sources = [{
  packageName: 'r138-income-refund-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

const columnOf = async (
  connection: { client<T>(): Promise<T> }, name: string,
): Promise<Record<string, unknown> | undefined> => {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: Record<string, unknown>[] }>(
    `select column_name, data_type, is_nullable, column_default, character_maximum_length,
            numeric_precision, numeric_scale
       from information_schema.columns
      where table_schema = current_schema() and table_name = 'income_records'
        and column_name = ?`,
    [name],
  );
  return result.rows?.[0];
};

describe('退款与退货腿：收入记录退款列', () => {
  describeMigration('202612220006_income_records_refund', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const isRefund = await columnOf(connection, 'is_refund');
      expect(isRefund, 'income_records.is_refund 必须存在').toBeDefined();
      expect(isRefund!.data_type).toBe('boolean');
      expect(isRefund!.is_nullable).toBe('NO');
      expect(String(isRefund!.column_default)).toBe('false');

      const salesReturnId = await columnOf(connection, 'sales_return_id');
      expect(salesReturnId, 'income_records.sales_return_id 必须存在').toBeDefined();
      expect(salesReturnId!.data_type).toBe('character varying');
      expect(salesReturnId!.is_nullable).toBe('YES');
      expect(salesReturnId!.character_maximum_length).toBe(64);

      await expectCollection('incomeRecords').toHaveField('isRefund');
      await expectCollection('incomeRecords').toHaveField('salesReturnId');
    },
    down: async ({ connection }) => {
      expect(await columnOf(connection, 'is_refund'), 'is_refund 必须已删除').toBeUndefined();
      expect(await columnOf(connection, 'sales_return_id'), 'sales_return_id 必须已删除').toBeUndefined();
    },
  });
});
