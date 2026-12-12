// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * RS-ITM-024：`202612010056` 只给 boms 加一个可空的 groupCode 与索引，
 * 不建表、不回填、不动字典；down 删净。
 */
const sources = [
  {
    packageName: 'bom-group-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

describe('RS-ITM-024：BOM 分组列迁移', () => {
  describeMigration('202612010056_bom_group', {
    sources,
    up: async ({ connection, expectCollection }) => {
      await expectCollection('boms').toExist();
      await expectCollection('boms').toHaveField('groupCode', {
        type: 'string',
        nullable: true,
      });
      const index = await connection.query
        .selectFrom('pg_indexes')
        .select('indexname')
        .where('indexname', '=', 'ix_boms_group')
        .executeTakeFirst();
      expect(index?.indexname).toBe('ix_boms_group');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('boms').toExist();
      await expectCollection('boms').not.toHaveField('groupCode');
    },
  });
});
