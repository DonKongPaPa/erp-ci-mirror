// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

const sources = [{
  packageName: 'reconciliation-settled-amount-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

const columnOf = async (
  connection: { client<T>(): Promise<T> }, name: string,
): Promise<Record<string, unknown> | undefined> => {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: Record<string, unknown>[] }>(
    `select column_name, data_type, is_nullable, numeric_precision, numeric_scale
       from information_schema.columns
      where table_schema = current_schema() and table_name = 'recon_snapshot_lines'
        and column_name = ?`,
    [name],
  );
  return result.rows?.[0];
};

describe('用户 2026-12-03 裁决：对账单明细加逐单核销金额列', () => {
  describeMigration('202612010063_recon_snapshot_settled_amount', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const column = await columnOf(connection, 'settled_amount');
      expect(column, 'recon_snapshot_lines.settled_amount 必须存在').toBeDefined();
      expect(column!.is_nullable).toBe('YES');
      expect(column!.data_type).toBe('numeric');
      expect(column!.numeric_precision).toBe(18);
      expect(column!.numeric_scale).toBe(2);
      await expectCollection('reconSnapshotLines').toHaveField('settledAmount');
    },
    down: async ({ connection }) => {
      expect(await columnOf(connection, 'settled_amount'), 'settled_amount 必须已删除').toBeUndefined();
    },
  });
});
