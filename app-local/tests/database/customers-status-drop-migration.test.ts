import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * R-096 第五片之二：客户没有状态。第一片暂留的 customers.status 只为了旧适配层
 * 的停用/启用行为；适配层下线后新迁移把它删掉，供应商的 status 一行不动。
 *
 * 真 Postgres：迁移前列在、默认 active；迁移后物理表与集合定义都没有这列；
 * down 之后列回来；describeMigration 还会再 apply 一次验幂等。
 */
const sources = [
  {
    packageName: 'customers-status-drop-migration-test',
    directory: path.resolve(
      import.meta.dirname,
      '../../database/main/migrations',
    ),
  },
];

describe('R-096 第五片之二：删掉 customers.status', () => {
  describeMigration('202611300005_drop_customers_status', {
    sources,
    before: async ({ expectCollection }) => {
      await expectCollection('customers').toHaveField('status');
      await expectCollection('customers').toHaveField('status', {
        type: 'string',
        nullable: false,
        length: 16,
      });
      // 另一侧的 status 不在这片的改动范围里。
      await expectCollection('suppliers').toHaveField('status');
    },
    up: async ({ expectCollection }) => {
      const customers = await expectCollection('customers').toExist();
      expect(Object.keys(customers.fields), '物理表列快照不应再有 status').not.toContain('status');
      await expectCollection('suppliers').toHaveField('status');
      await expectCollection('customers').toHaveIndex(['entityId'], { unique: true });
      await expectCollection('suppliers').toHaveIndex(['entityId'], { unique: true });
    },
    down: async ({ expectCollection }) => {
      await expectCollection('customers').toHaveField('status', {
        type: 'string',
        nullable: false,
        length: 16,
      });
      await expectCollection('customers').not.toHaveIndex(['entityId'], { unique: true });
      await expectCollection('suppliers').not.toHaveIndex(['entityId'], { unique: true });
    },
  });
});
