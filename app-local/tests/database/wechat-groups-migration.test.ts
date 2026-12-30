import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * R-001 S1：群客户对应表与变更记录表的迁移。
 *
 * 在已有库（前面所有迁移都已执行、fqc 消息表已有存量行）上执行：
 * - 建两张新表，字段类型、长度、可空性与默认值逐项钉住；
 * - `(channel, groupExternalId)` 唯一、`status` 建索引、变更记录 `groupId` 建索引；
 * - 时间列不带时区（datetime）；
 * - 存量 fqc 消息行不受影响；
 * - down 把两张表都删掉，空库同样能走完 up/down。
 */
const sources = [
  {
    packageName: 'wechat-groups-migration-test',
    directory: path.resolve(
      import.meta.dirname,
      '../../database/main/migrations',
    ),
  },
];

const LEGACY_MESSAGE = 'r001-wechat-legacy-message';

describe('R-001 S1：群客户对应表与变更记录迁移', () => {
  describeMigration('202612230005_wechat_groups', {
    sources,
    before: async ({ connection }) => {
      await connection.query
        .insertInto('fqcMessages')
        .values({
          id: LEGACY_MESSAGE,
          channel: 'web',
          externalId: null,
          senderName: null,
          senderContact: null,
          content: '迁移前已存在的存量反馈',
          rawContentType: 'text',
          receivedAt: '2026-12-22T00:00:00.000',
          status: 'open',
          createdAt: '2026-12-22T00:00:00.000',
          updatedAt: '2026-12-22T00:00:00.000',
        })
        .execute();
    },
    up: async ({ connection, expectCollection }) => {
      const groups = await expectCollection('fqcWechatGroups').toExist();
      expect(groups.primaryKey).toEqual(['id']);
      expect(groups.foreignKeys).toHaveLength(0);

      await expectCollection('fqcWechatGroups').toHaveField('id', {
        type: 'string',
        length: 64,
        nullable: false,
      });
      await expectCollection('fqcWechatGroups').toHaveField('channel', {
        type: 'string',
        length: 32,
        nullable: false,
      });
      await expectCollection('fqcWechatGroups').toHaveField('groupExternalId', {
        type: 'string',
        length: 128,
        nullable: false,
      });
      await expectCollection('fqcWechatGroups').toHaveField('customerName', {
        type: 'string',
        length: 128,
        nullable: false,
      });
      await expectCollection('fqcWechatGroups').toHaveField('status', {
        type: 'string',
        length: 16,
        nullable: false,
      });
      await expectCollection('fqcWechatGroups').toHaveField('note', {
        type: 'text',
        nullable: true,
      });
      for (const field of ['createdBy', 'updatedBy'] as const) {
        await expectCollection('fqcWechatGroups').toHaveField(field, {
          type: 'string',
          length: 64,
          nullable: false,
        });
      }
      for (const field of ['createdAt', 'updatedAt'] as const) {
        await expectCollection('fqcWechatGroups').toHaveField(field, {
          type: 'datetime',
          nullable: false,
        });
      }
      await expectCollection('fqcWechatGroups').toHaveIndex(
        ['channel', 'groupExternalId'],
        { unique: true },
      );
      await expectCollection('fqcWechatGroups').toHaveIndex(['status']);

      const changes = await expectCollection('fqcWechatGroupChanges').toExist();
      expect(changes.primaryKey).toEqual(['id']);
      expect(changes.foreignKeys).toHaveLength(0);
      await expectCollection('fqcWechatGroupChanges').toHaveField('id', {
        type: 'string',
        length: 64,
        nullable: false,
      });
      await expectCollection('fqcWechatGroupChanges').toHaveField('groupId', {
        type: 'string',
        length: 64,
        nullable: false,
      });
      await expectCollection('fqcWechatGroupChanges').toHaveField('field', {
        type: 'string',
        length: 64,
        nullable: false,
      });
      for (const field of ['oldValue', 'newValue'] as const) {
        await expectCollection('fqcWechatGroupChanges').toHaveField(field, {
          type: 'text',
          nullable: true,
        });
      }
      await expectCollection('fqcWechatGroupChanges').toHaveField('changedBy', {
        type: 'string',
        length: 64,
        nullable: false,
      });
      await expectCollection('fqcWechatGroupChanges').toHaveField('changedAt', {
        type: 'datetime',
        nullable: false,
      });
      await expectCollection('fqcWechatGroupChanges').toHaveIndex(['groupId']);

      // 存量反馈单照旧存在。
      const legacy = await connection.query
        .selectFrom('fqcMessages')
        .selectAll()
        .where('id', '=', LEGACY_MESSAGE)
        .executeTakeFirstOrThrow();
      expect(legacy.content).toBe('迁移前已存在的存量反馈');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('fqcWechatGroups').not.toExist();
      await expectCollection('fqcWechatGroupChanges').not.toExist();
    },
  });
});
