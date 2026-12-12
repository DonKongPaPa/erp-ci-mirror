// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * RS-CUS-009：客户行末「设为隐藏 / 推荐」的两个状态列。
 *
 * 只加两个 boolean、可空、不设库级默认值，不回填、不改其它列。语义写死为
 * hiddenFromMall（列表与选择器是否隐藏，不是停用、不删数据）与 isRecommended
 * （业务推荐标记，不参与价格）。`down` 只删这两列。
 */
const sources = [{
  packageName: 'customer-display-flags-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

const OLD_ROW_ID = `cu-flags-${Math.random().toString(36).slice(2, 10)}`;
const OLD_ROW_CODE = `CU-FLAGS-${Math.random().toString(36).slice(2, 8)}`;

describe('RS-CUS-009 客户隐藏与推荐标记迁移', () => {
  describeMigration('202612010055_customer_display_flags', {
    sources,
    before: async ({ connection }) => {
      // 老行：迁移前就存在的客户，迁移后两列必须仍是 null（空着表示未设置）。
      const now = '2026-12-02T06:00:00.000Z';
      await connection.query.insertInto('customers').values({
        id: OLD_ROW_ID,
        entity_id: `entity-${OLD_ROW_ID}`,
        code: OLD_ROW_CODE,
        created_at: now,
        updated_at: now,
      }).execute();
    },
    up: async ({ connection, expectCollection }) => {
      for (const field of ['hiddenFromMall', 'isRecommended']) {
        await expectCollection('customers').toHaveField(field, {
          type: 'boolean', nullable: true,
        });
      }
      const knex = await connection.client<Knex>();
      for (const column of ['hidden_from_mall', 'is_recommended']) {
        const result = await knex.raw<{
          rows?: { column_default: string | null; is_nullable: string }[];
        }>(
          `select column_default, is_nullable from information_schema.columns
             where table_schema = current_schema()
               and table_name = 'customers' and column_name = '${column}'`,
        );
        expect(result.rows?.[0]?.is_nullable, `${column} 可空`).toBe('YES');
        expect(result.rows?.[0]?.column_default, `${column} 不设库级默认值`).toBeNull();
      }
      const stored = await connection.query.selectFrom('customers')
        .selectAll().where('id', '=', OLD_ROW_ID).executeTakeFirstOrThrow();
      expect(stored.hiddenFromMall, '老行不回填').toBeNull();
      expect(stored.isRecommended, '老行不回填').toBeNull();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('customers').not.toHaveField('hiddenFromMall');
      await expectCollection('customers').not.toHaveField('isRecommended');
    },
  });
});
