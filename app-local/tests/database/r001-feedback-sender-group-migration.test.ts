import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * R-001 S4：fqcMessages 加可空列 senderGroupId。
 *
 * 迁移只加一列：类型 string(128)、可空、无默认值、不建索引；历史行保持为空，
 * 原文七列与其余列不受影响；down 把这一列删掉。
 */
const sources = [
  {
    packageName: 'r001-feedback-sender-group-migration',
    directory: path.resolve(
      import.meta.dirname,
      '../../database/main/migrations',
    ),
  },
];

const LEGACY_MESSAGE = 'r001-s4-legacy-message';

describe('R-001 S4：fqcMessages 加可空列 senderGroupId', () => {
  describeMigration('202612230006_feedback_sender_group', {
    sources,
    before: async ({ connection }) => {
      await connection.query
        .insertInto('fqcMessages')
        .values({
          id: LEGACY_MESSAGE,
          channel: 'wechat',
          externalId: 'legacy-ext-1',
          senderName: '旧昵称',
          senderContact: 'legacy-contact',
          content: '迁移前已存在的反馈',
          rawContentType: 'text',
          receivedAt: '2026-12-22T00:00:00.000',
          status: 'open',
          createdAt: '2026-12-22T00:00:00.000',
          updatedAt: '2026-12-22T00:00:00.000',
        })
        .execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('fqcMessages').toHaveField('senderGroupId', {
        type: 'string',
        length: 128,
        nullable: true,
      });
      const physical = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'fqc_messages',
      });
      const column = physical?.columns.find(
        (entry) => entry.columnName === 'sender_group_id',
      );
      expect(column, 'fqc_messages 缺 sender_group_id 列').toBeDefined();
      expect(column?.default, 'senderGroupId 不应有默认值').toBeUndefined();

      // 历史行不回填。
      const legacy = await connection.query
        .selectFrom('fqcMessages')
        .selectAll()
        .where('id', '=', LEGACY_MESSAGE)
        .executeTakeFirstOrThrow();
      expect(legacy.senderGroupId).toBeNull();
      expect(legacy.content).toBe('迁移前已存在的反馈');
      expect(legacy.senderName).toBe('旧昵称');
      expect(legacy.senderContact).toBe('legacy-contact');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('fqcMessages').not.toHaveField('senderGroupId');
    },
  });
});
