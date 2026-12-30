// @vitest-environment node
import path from 'node:path';

import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-137 第一片：document_corrections 加 appliedAt（时间，可空）。
 * 迁移前已批准的旧记录保持空（界面据此显示「仅记录，未改单据」），
 * down 删列；其余列与索引由 document-corrections-migration 与快照守着。
 */
const sources = [
  {
    packageName: 'document-corrections-applied-at-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const OLD_ROW_ID = 'corr-legacy-approved-r137';
const OLD_CREATED = '2026-12-20T02:00:00.000Z';

async function columnInfo(
  connection: { client<T>(): Promise<T> },
  table: string,
  column: string,
): Promise<{
  data_type: string;
  is_nullable: string;
  column_default: string | null;
} | undefined> {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{
    rows?: { data_type: string; is_nullable: string; column_default: string | null }[];
  }>(
    `select data_type, is_nullable, column_default from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = ?`,
    [table, column],
  );
  return result.rows?.[0];
}

describe('R-137：document_corrections.applied_at 迁移', () => {
  describeMigration('202612220003_document_corrections_applied_at', {
    sources,
    before: async ({ connection, expectCollection }) => {
      await expectCollection('documentCorrections').not.toHaveField('appliedAt');
      await connection.query.insertInto('document_corrections').values({
        id: OLD_ROW_ID,
        doc_type: 'salesOrders',
        doc_id: 'order-legacy-r137',
        doc_no: 'SO-LEGACY-R137',
        reason: '迁移前已批准的旧记录',
        details: JSON.stringify({ changed: [{ field: 'remark', changed: true }] }),
        status: 'approved',
        approval_id: null,
        requested_by_user_id: 'user-legacy-r137',
        request_id: 'req-legacy-r137',
        created_at: OLD_CREATED,
        decided_at: OLD_CREATED,
      }).execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('documentCorrections').toHaveField('appliedAt', {
        type: 'datetimeTz',
        nullable: true,
      });
      const info = await columnInfo(connection, 'document_corrections', 'applied_at');
      expect(info?.data_type).toBe('timestamp with time zone');
      expect(info?.is_nullable).toBe('YES');
      expect(info?.column_default).toBeNull();

      const old = await connection.query.selectFrom('document_corrections')
        .selectAll().where('id', '=', OLD_ROW_ID).executeTakeFirstOrThrow();
      expect(old.status).toBe('approved');
      expect(old.appliedAt).toBeNull();

      const newId = 'corr-new-applied-r137';
      const now = new Date('2026-12-22T03:00:00.000Z');
      await connection.query.insertInto('document_corrections').values({
        id: newId,
        doc_type: 'salesOrders',
        doc_id: 'order-new-r137',
        doc_no: 'SO-NEW-R137',
        reason: '新记录可写回写时刻',
        details: JSON.stringify({ changed: [] }),
        status: 'approved',
        approval_id: null,
        requested_by_user_id: 'user-new-r137',
        request_id: 'req-new-r137',
        created_at: now,
        decided_at: now,
        applied_at: now,
      }).execute();
      const stored = await connection.query.selectFrom('document_corrections')
        .selectAll().where('id', '=', newId).executeTakeFirstOrThrow();
      expect(stored.appliedAt).not.toBeNull();
      await connection.query.deleteFrom('document_corrections').where('id', '=', newId).execute();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('documentCorrections').not.toHaveField('appliedAt');
    },
  });
});
