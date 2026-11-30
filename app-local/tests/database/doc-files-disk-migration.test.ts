// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-008 S2a 迁移 B：单据附件表加 disk 列。
 *
 * 只断言本片新增的一列（类型、可空、默认值、存量回填），整表精确结构在
 * schema-snapshot 里。describeMigration 会 apply → down → 再 apply，
 * 因此「重复执行无害」由它的第二次 apply 断言守住。
 */
const sources = [
  {
    packageName: 'doc-files-disk-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const insertRow = async (knex: Knex): Promise<string> => {
  const id = `df-${randomUUID()}`;
  await knex('doc_files').insert({
    id,
    owner_type: '',
    owner_id: null,
    name: 'old.pdf',
    content_type: 'application/pdf',
    size: 3,
    storage_key: `doc-files/${id}.pdf`,
    created_by_id: 'tester',
    created_at: new Date(),
  });
  return id;
};

describe('R-008 S2a：docFiles.disk', () => {
  describeMigration('202611300007_doc_files_disk', {
    sources,
    before: async ({ connection, expectCollection }) => {
      await expectCollection('docFiles').not.toHaveField('disk');
      // 迁移前的一行：加列后必须靠默认值回填到 local。
      await insertRow(await connection.client<Knex>());
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('docFiles').toHaveField('disk', {
        type: 'string', length: 32, nullable: false,
      });
      const knex = await connection.client<Knex>();
      const info = await knex.raw<{ rows?: { column_default: string | null }[] }>(
        `select column_default from information_schema.columns
          where table_schema = current_schema() and table_name = 'doc_files'
            and column_name = 'disk'`,
      );
      expect(info.rows?.[0]?.column_default, '默认值必须是 local').toBe("'local'::character varying");

      const backfilled = await knex<{ disk: string }>('doc_files').select('disk');
      expect(backfilled.length).toBeGreaterThan(0);
      expect(backfilled.every((row) => row.disk === 'local'), '存量行回填 local').toBe(true);

      // 新行不写 disk 也落在 local。
      const id = await insertRow(knex);
      expect((await knex('doc_files').where({ id }).first()).disk).toBe('local');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('docFiles').not.toHaveField('disk');
    },
  });
});
