// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/** expectCollection 只看字段；精度与时区从真库的信息模式读回来钉住。 */
async function expectDecimal(
  connection: { client<T>(): Promise<T> },
  table: string,
  column: string,
  precision = 18,
  scale = 4,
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
  expect(
    { precision: Number(row?.numeric_precision), scale: Number(row?.numeric_scale) },
    `${table}.${column} 必须是 decimal(${precision},${scale})`,
  ).toEqual({ precision, scale });
}

async function expectType(
  connection: { client<T>(): Promise<T> },
  table: string,
  column: string,
  type: string,
): Promise<void> {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: { data_type: string }[] }>(
    `select data_type from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = ?`,
    [table, column],
  );
  expect(result.rows?.[0]?.data_type, `${table}.${column} 必须是 ${type}`).toBe(type);
}

const sources = [{
  packageName: 'quotation-config-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

const PARAM_FIELDS = [
  'createdAt', 'createdById', 'id', 'inputMode', 'maxValue', 'minValue',
  'name', 'unit', 'updatedAt',
].sort();

describe('R-022 复刻补齐第 7 条：报价参数与报价公式的迁移', () => {
  describeMigration('202612010011_quotation_params', {
    sources,
    before: async ({ expectCollection }) => {
      await expectCollection('quotationParams').not.toExist();
    },
    up: async ({ connection, expectCollection }) => {
      const collection = await expectCollection('quotationParams').toExist();
      for (const field of PARAM_FIELDS) {
        await expectCollection('quotationParams').toHaveField(field);
      }
      expect(collection.primaryKey).toEqual(['id']);
      expect(collection.foreignKeys).toHaveLength(0);
      await expectCollection('quotationParams').toHaveField('name', {
        type: 'string', length: 128, nullable: false,
      });
      await expectCollection('quotationParams').toHaveField('unit', {
        type: 'string', length: 32, nullable: false,
      });
      await expectCollection('quotationParams').toHaveField('inputMode', {
        type: 'string', length: 16, nullable: false,
      });
      for (const column of ['min_value', 'max_value']) {
        await expectDecimal(connection, 'quotation_params', column);
      }
      for (const column of ['created_at', 'updated_at']) {
        await expectType(connection, 'quotation_params', column, 'timestamp with time zone');
      }
      const physical = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'quotation_params',
      });
      expect([...(physical?.indexes.map((index) => index.name) ?? [])].sort()).toEqual([
        'pk_quotation_params', 'uq_quotation_params_name',
      ]);

      // 默认输入方式是 manual；两个边界列没给就是 null。
      const now = '2026-12-01T02:00:00.000Z';
      await connection.query.insertInto('quotation_params').values({
        id: `qp-${Math.random().toString(36).slice(2, 10)}`,
        name: `参数-${Math.random().toString(36).slice(2, 8)}`,
        unit: '件',
        created_by_id: 'tester',
        created_at: now,
        updated_at: now,
      }).execute();
      const stored = await connection.query.selectFrom('quotation_params')
        .selectAll().where('unit', '=', '件').executeTakeFirstOrThrow();
      expect(stored.inputMode).toBe('manual');
      expect(stored.minValue).toBeNull();
      expect(stored.maxValue).toBeNull();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('quotationParams').not.toExist();
    },
  });

  describeMigration('202612010012_quotation_formulas', {
    sources,
    before: async ({ expectCollection }) => {
      await expectCollection('quotationFormulas').not.toExist();
    },
    up: async ({ connection, expectCollection }) => {
      const collection = await expectCollection('quotationFormulas').toExist();
      for (const field of [
        'createdAt', 'createdById', 'decimalPlaces', 'expression', 'id', 'itemId',
        'name', 'remark', 'resultCode', 'updatedAt',
      ]) {
        await expectCollection('quotationFormulas').toHaveField(field);
      }
      expect(collection.primaryKey).toEqual(['id']);
      expect(collection.foreignKeys).toHaveLength(0);
      await expectCollection('quotationFormulas').toHaveField('name', {
        type: 'string', length: 128, nullable: false,
      });
      await expectCollection('quotationFormulas').toHaveField('itemId', {
        type: 'string', length: 64, nullable: true,
      });
      await expectCollection('quotationFormulas').toHaveField('resultCode', {
        type: 'string', length: 32, nullable: false,
      });
      await expectCollection('quotationFormulas').toHaveField('decimalPlaces', {
        type: 'string', length: 8, nullable: false,
      });
      await expectCollection('quotationFormulas').toHaveField('expression', {
        type: 'json', nullable: true,
      });
      await expectCollection('quotationFormulas').toHaveField('remark', {
        type: 'string', length: 1000, nullable: true,
      });
      const physical = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'quotation_formulas',
      });
      expect([...(physical?.indexes.map((index) => index.name) ?? [])].sort()).toEqual([
        'pk_quotation_formulas',
      ]);

      // json 列按文本存；物品可选。
      const id = `qf-${Math.random().toString(36).slice(2, 10)}`;
      await connection.query.insertInto('quotation_formulas').values({
        id,
        name: `公式-${Math.random().toString(36).slice(2, 8)}`,
        result_code: 'unit_price',
        decimal_places: '2',
        expression: JSON.stringify('qty * price'),
        created_by_id: 'tester',
        created_at: '2026-12-01T02:00:00.000Z',
        updated_at: '2026-12-01T02:00:00.000Z',
      }).execute();
      const stored = await connection.query.selectFrom('quotation_formulas')
        .selectAll().where('id', '=', id).executeTakeFirstOrThrow();
      expect(stored.itemId).toBeNull();
      expect(stored.remark).toBeNull();
      expect(typeof stored.expression).toBe('string');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('quotationFormulas').not.toExist();
    },
  });
});
