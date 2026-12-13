// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/** 值默认值从真库的信息模式读回来钉住；expectCollection 只看类型与可空。 */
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

async function expectDecimal(
  connection: { client<T>(): Promise<T> },
  table: string,
  column: string,
  precision: number,
  scale: number,
): Promise<void> {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{
    rows?: { numeric_precision: number; numeric_scale: number }[];
  }>(
    `select numeric_precision, numeric_scale from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = ?`,
    [table, column],
  );
  expect(
    {
      precision: Number(result.rows?.[0]?.numeric_precision),
      scale: Number(result.rows?.[0]?.numeric_scale),
    },
    `${table}.${column} 必须是 decimal(${precision},${scale})`,
  ).toEqual({ precision, scale });
}

const sources = [
  {
    packageName: 'label-templates-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

/**
 * R019-07 标签模板：新表一张，逐项钉住类型、默认值与两个索引。
 * 默认位用部分唯一索引（只约束 is_default = true 的行），不把非默认行也锁成一条。
 */
describe('2026-12-13 R019-07：标签模板的迁移', () => {
  describeMigration('202612130004_create_label_templates', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const templates = await expectCollection('labelTemplates').toExist();
      expect(templates.primaryKey).toEqual(['id']);
      expect(templates.foreignKeys).toHaveLength(0);

      await expectCollection('labelTemplates').toHaveField('id', {
        type: 'string', length: 64, nullable: false,
      });
      await expectCollection('labelTemplates').toHaveField('name', {
        type: 'string', length: 128, nullable: false,
      });
      for (const field of ['widthMm', 'heightMm'] as const) {
        await expectCollection('labelTemplates').toHaveField(field, {
          type: 'decimal', nullable: false,
        });
        await expectDecimal(connection, 'label_templates', field === 'widthMm' ? 'width_mm' : 'height_mm', 6, 1);
      }
      await expectCollection('labelTemplates').toHaveField('fields', {
        type: 'json', nullable: false,
      });
      await expectCollection('labelTemplates').toHaveField('fontSize', {
        type: 'string', length: 16, nullable: false,
      });
      await expectCollection('labelTemplates').toHaveField('isDefault', {
        type: 'boolean', nullable: false,
      });
      await expectCollection('labelTemplates').toHaveField('createdById', {
        type: 'string', length: 64, nullable: false,
      });
      for (const field of ['createdAt', 'updatedAt'] as const) {
        await expectCollection('labelTemplates').toHaveField(field, {
          type: 'datetimeTz', nullable: false,
        });
      }

      await expectDefault(connection, 'label_templates', 'font_size', 'medium');
      await expectDefault(connection, 'label_templates', 'is_default', 'false');

      await expectCollection('labelTemplates').toHaveIndex(['name'], {
        unique: true,
      });

      // 默认位是部分唯一：必须真的带 WHERE，且只约束 is_default = true。
      const knex = await connection.client<{
        raw(sql: string, bindings?: unknown[]): Promise<unknown>;
      }>();
      const raw = await knex.raw(
        `select indexdef from pg_indexes where schemaname = current_schema() and indexname = 'uq_label_templates_default'`,
      );
      const rows = (raw.rows ?? raw) as { indexdef?: string }[];
      expect(rows).toHaveLength(1);
      expect(rows[0]?.indexdef ?? '').toContain('UNIQUE');
      expect(rows[0]?.indexdef ?? '').toContain('is_default');
      expect(rows[0]?.indexdef ?? '').toContain('WHERE');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('labelTemplates').not.toExist();
    },
  });
});
