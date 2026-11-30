// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-080 一期第二片验收：只断言本片迁移新建的更正申请表的列、类型与三个索引；
 * down 之后这张表不在。整表精确结构由 schema-snapshot.test.ts 钉住。
 */
const sources = [
  {
    packageName: 'document-corrections-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

interface ColumnInfo {
  data_type: string;
  is_nullable: string;
  character_maximum_length: number | null;
}

const columnsOf = async (
  connection: { client<T>(): Promise<T> },
  table: string,
): Promise<Record<string, ColumnInfo>> => {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: (ColumnInfo & { column_name: string })[] }>(
    `select column_name, data_type, is_nullable, character_maximum_length
       from information_schema.columns
      where table_schema = current_schema() and table_name = ?`,
    [table],
  );
  return Object.fromEntries(
    (result.rows ?? []).map((row) => [row.column_name, row]),
  );
};

describe('R-080 一期第二片：更正申请表的迁移', () => {
  describeMigration('202611260043_document_corrections', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const table = await expectCollection('documentCorrections').toExist();
      expect(table.primaryKey).toEqual(['id']);
      expect(table.foreignKeys).toHaveLength(0);

      await expectCollection('documentCorrections').toHaveIndex(['docType', 'docId', 'createdAt']);
      await expectCollection('documentCorrections').toHaveIndex(['status', 'createdAt']);
      await expectCollection('documentCorrections').toHaveIndex(['requestedByUserId', 'createdAt']);
      const physical = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'document_corrections',
      });
      expect(physical?.indexes.map((index) => index.name)).toEqual(
        expect.arrayContaining([
          'ix_document_corrections_doc',
          'ix_document_corrections_status_at',
          'ix_document_corrections_requester_at',
        ]),
      );

      const columns = await columnsOf(connection, 'document_corrections');
      expect(columns.id?.character_maximum_length).toBe(64);
      expect(columns.doc_type?.character_maximum_length).toBe(64);
      expect(columns.doc_type?.is_nullable).toBe('YES');
      expect(columns.doc_id?.is_nullable).toBe('YES');
      expect(columns.doc_no?.character_maximum_length).toBe(64);
      expect(columns.reason?.data_type).toBe('text');
      expect(columns.reason?.is_nullable).toBe('NO');
      expect(columns.details?.data_type).toBe('text');
      expect(columns.details?.is_nullable).toBe('NO');
      expect(columns.status?.character_maximum_length).toBe(16);
      expect(columns.status?.is_nullable).toBe('NO');
      expect(columns.approval_id?.is_nullable).toBe('YES');
      expect(columns.requested_by_user_id?.is_nullable).toBe('NO');
      expect(columns.request_id?.is_nullable).toBe('NO');
      expect(columns.created_at?.data_type).toBe('timestamp with time zone');
      expect(columns.decided_at?.data_type).toBe('timestamp with time zone');
      expect(columns.decided_at?.is_nullable).toBe('YES');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('documentCorrections').not.toExist();
    },
  });
});
