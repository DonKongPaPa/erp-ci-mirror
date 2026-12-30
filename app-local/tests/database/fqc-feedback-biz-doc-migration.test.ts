// @vitest-environment node
import path from 'node:path';

import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * R-026 第二片（R026-02）：反馈单加 bizDocType（string 32，可空）与 bizDocNo
 * （string 64，可空），不加索引。结构快照由 schema-snapshot 钉住；这里只断言本片
 * 新增的两列：类型、长度、可空性、存量行为空、down 删掉它们。
 */
const sources = [
  {
    packageName: 'fqc-feedback-biz-doc-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const LEGACY_ID = 'r026-biz-legacy';

describe('R-026 第二片：fqc_messages 加业务单据类型与业务单号', () => {
  describeMigration('202612230003_feedback_biz_doc', {
    sources,
    before: async ({ connection, expectCollection }) => {
      await expectCollection('fqcMessages').not.toHaveField('bizDocType');
      await expectCollection('fqcMessages').not.toHaveField('bizDocNo');
      await connection.query
        .insertInto('fqcMessages')
        .values({
          id: LEGACY_ID,
          channel: 'web',
          externalId: null,
          senderName: null,
          senderContact: null,
          content: '迁移前的存量反馈',
          rawContentType: 'text',
          receivedAt: '2026-12-20T00:00:00.000',
          status: 'open',
          createdAt: '2026-12-20T00:00:00.000',
          updatedAt: '2026-12-20T00:00:00.000',
        })
        .execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('fqcMessages').toHaveField('bizDocType', {
        type: 'string',
        length: 32,
        nullable: true,
      });
      await expectCollection('fqcMessages').toHaveField('bizDocNo', {
        type: 'string',
        length: 64,
        nullable: true,
      });

      const legacy = await connection.query
        .selectFrom('fqcMessages')
        .selectAll()
        .where('id', '=', LEGACY_ID)
        .executeTakeFirstOrThrow();
      expect(legacy.bizDocType, '存量行的 bizDocType 应当留空').toBeNull();
      expect(legacy.bizDocNo, '存量行的 bizDocNo 应当留空').toBeNull();

      const newId = 'r026-biz-new';
      await connection.query
        .insertInto('fqcMessages')
        .values({
          id: newId,
          channel: 'web',
          externalId: null,
          senderName: null,
          senderContact: null,
          content: '迁移后的新反馈',
          rawContentType: 'text',
          receivedAt: '2026-12-21T00:00:00.000',
          status: 'open',
          bizDocType: 'sales_order',
          bizDocNo: 'SO-2026-1',
          createdAt: '2026-12-21T00:00:00.000',
          updatedAt: '2026-12-21T00:00:00.000',
        })
        .execute();
      const stored = await connection.query
        .selectFrom('fqcMessages')
        .selectAll()
        .where('id', '=', newId)
        .executeTakeFirstOrThrow();
      expect(stored.bizDocType).toBe('sales_order');
      expect(stored.bizDocNo).toBe('SO-2026-1');
      await connection.query
        .deleteFrom('fqcMessages')
        .where('id', '=', newId)
        .execute();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('fqcMessages').not.toHaveField('bizDocType');
      await expectCollection('fqcMessages').not.toHaveField('bizDocNo');
    },
  });
});
