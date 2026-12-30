// @vitest-environment node
import path from 'node:path';

import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * R-119 第二片：stock_docs 加可空的 approvalId（指向审批记录），不加状态。
 * 结构快照由 schema-snapshot 钉住；这里只断言本片新增的一列：类型、长度、可空性、
 * 存量行为空、down 删掉它。
 */
const sources = [
  {
    packageName: 'stock-doc-approval-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const LEGACY_ID = 'r119b-approval-legacy';

describe('R-119 第二片：stock_docs 加审批记录标识', () => {
  describeMigration('202612230004_stock_doc_approval', {
    sources,
    before: async ({ connection, expectCollection }) => {
      await expectCollection('stockDocs').not.toHaveField('approvalId');
      await connection.query
        .insertInto('stock_docs')
        .values({
          id: LEGACY_ID,
          doc_no: 'CK-LEGACY-0001',
          doc_type: 'out',
          reason: 'other_out',
          status: 'draft',
          created_by_id: 'migration-test',
          created_at: '2026-12-22T00:00:00.000Z',
          updated_at: '2026-12-22T00:00:00.000Z',
        })
        .execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('stockDocs').toHaveField('approvalId', {
        type: 'string',
        length: 64,
        nullable: true,
      });

      const legacy = await connection.query
        .selectFrom('stock_docs')
        .selectAll()
        .where('id', '=', LEGACY_ID)
        .executeTakeFirstOrThrow();
      expect(legacy.approvalId, '存量行的 approvalId 应当留空').toBeNull();

      const newId = 'r119b-approval-new';
      await connection.query
        .insertInto('stock_docs')
        .values({
          id: newId,
          doc_no: 'CK-APPROVAL-0001',
          doc_type: 'out',
          reason: 'other_out',
          status: 'draft',
          approval_id: 'approval-123',
          created_by_id: 'migration-test',
          created_at: '2026-12-23T00:00:00.000Z',
          updated_at: '2026-12-23T00:00:00.000Z',
        })
        .execute();
      const stored = await connection.query
        .selectFrom('stock_docs')
        .selectAll()
        .where('id', '=', newId)
        .executeTakeFirstOrThrow();
      expect(stored.approvalId).toBe('approval-123');
      await connection.query
        .deleteFrom('stock_docs')
        .where('id', '=', newId)
        .execute();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('stockDocs').not.toHaveField('approvalId');
    },
  });
});
