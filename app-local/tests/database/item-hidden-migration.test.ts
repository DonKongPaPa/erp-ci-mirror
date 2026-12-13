// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/** 默认值从真库的信息模式读回来钉住；expectCollection 只看类型与可空。 */
async function expectDefault(
  connection: { client<T>(): Promise<T> },
  table: string,
  column: string,
  expected: string,
): Promise<void> {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{
    rows?: { column_default: string | null }[];
  }>(
    `select column_default from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = ?`,
    [table, column],
  );
  const raw = result.rows?.[0]?.column_default ?? '';
  const value = raw.replace(/::[a-zA-Z ]+/gu, '').replace(/'/gu, '');
  expect(value, `${table}.${column} 默认值`).toBe(expected);
}

const sources = [
  {
    packageName: 'item-hidden-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

/**
 * R019-06：`202612130003` 只给 items 加一个非空、默认 false 的 hidden，
 * 不回填、不改既有列；down 删净。
 */
describe('R019-06：物料隐藏列迁移', () => {
  describeMigration('202612130003_add_item_hidden', {
    sources,
    up: async ({ connection, expectCollection }) => {
      await expectCollection('items').toExist();
      await expectCollection('items').toHaveField('hidden', {
        type: 'boolean',
        nullable: false,
      });
      await expectDefault(connection, 'items', 'hidden', 'false');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('items').toExist();
      await expectCollection('items').not.toHaveField('hidden');
    },
  });
});
