// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * R-019 复刻补齐（第三批）RS-ITM-011 / 验收 10：`202612010050` 只给 items 加
 * description 与 imageFileIds 两个可空列，逐项钉在真 Postgres 上；down 删净。
 * 不枚举整张表：已有个体的 items 迁移测试守着既有列。
 */
const sources = [
  {
    packageName: 'item-media-migration-test',
    directory: path.resolve(
      import.meta.dirname,
      '../../database/main/migrations',
    ),
  },
];

describe('R-019 第三批：物品图片与描述的迁移', () => {
  describeMigration('202612010050_item_media_description', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const items = await expectCollection('items').toExist();
      expect(items.primaryKey).toEqual(['id']);
      await expectCollection('items').toHaveField('description', {
        type: 'text',
        nullable: true,
      });
      await expectCollection('items').toHaveField('imageFileIds', {
        type: 'json',
        nullable: true,
      });

      // 既有行的两个新列都是空；换行原样保留（待确认 1 取甲的纯文本语义）。
      const now = '2026-12-01T02:00:00.000Z';
      const id = randomUUID();
      await connection.query
        .insertInto('items')
        .values({
          id,
          code: `M${randomUUID().replaceAll('-', '').slice(0, 12)}`,
          name: 'Sample item',
          itemType: 'material',
          unitCode: 'PCS',
          createdById: 'root',
          createdAt: now,
          updatedAt: now,
        })
        .execute();
      const row = await connection.query
        .selectFrom('items')
        .select(['description', 'imageFileIds'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      expect(row.description).toBeNull();
      expect(row.imageFileIds).toBeNull();

      await connection.query
        .updateTable('items')
        .set({ description: 'line one\nline two' })
        .where('id', '=', id)
        .execute();
      const updated = await connection.query
        .selectFrom('items')
        .select('description')
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      expect(updated.description).toBe('line one\nline two');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('items').toExist();
      await expectCollection('items').not.toHaveField('description');
      await expectCollection('items').not.toHaveField('imageFileIds');
    },
  });
});
