// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-008 S4 迁移 A 的列部分：反馈附件表加 purgedAt（可空时间戳）。
 * 索引部分归并行的一片，本片不碰。只断言本片新增的一列；
 * 整表精确结构由 schema-snapshot 钉住。
 */
const sources = [
  {
    packageName: 'fqc-feedback-files-purged-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const insertRow = async (knex: Knex): Promise<string> => {
  const id = `ff-${randomUUID()}`;
  await knex('fqc_feedback_files').insert({
    id,
    disk: 'local',
    key: `fqc-feedback/${id}.png`,
    filename: 'old.png',
    ext: 'png',
    mime_type: 'image/png',
    size: 3,
    owner_id: 'tester',
    feedback_id: `msg-${id}`,
    created_at: new Date(),
    updated_at: new Date(),
  });
  return id;
};

describe('R-008 S4：fqcFeedbackFiles.purgedAt', () => {
  describeMigration('202611300009_fqc_feedback_files_purged', {
    sources,
    before: async ({ connection, expectCollection }) => {
      await expectCollection('fqcFeedbackFiles').not.toHaveField('purgedAt');
      await insertRow(await connection.client<Knex>());
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('fqcFeedbackFiles').toHaveField('purgedAt', {
        type: 'datetime',
        nullable: true,
      });
      const knex = await connection.client<Knex>();
      const info = await knex.raw<{ rows?: { data_type: string }[] }>(
        `select data_type from information_schema.columns
          where table_schema = current_schema() and table_name = 'fqc_feedback_files'
            and column_name = 'purged_at'`,
      );
      expect(info.rows?.[0]?.data_type).toContain('timestamp');
      // 存量行不被回填：清没清由清理任务决定。
      const rows = await knex('fqc_feedback_files').select('id', 'purged_at');
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.purged_at === null)).toBe(true);
    },
    down: async ({ expectCollection }) => {
      await expectCollection('fqcFeedbackFiles').not.toHaveField('purgedAt');
    },
  });
});
