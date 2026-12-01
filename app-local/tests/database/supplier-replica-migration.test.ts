import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe } from 'vitest';

/**
 * 复刻补齐（第三批，R-015）：供应商档案只加两个可空列，不回填、不改既有列。
 * 真 Postgres：只钉本片新增的两列，up 后逐项在（类型 / 可空 / 长度），down 后逐项不在。
 */
const sources = [
  {
    packageName: 'supplier-replica-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

describe('复刻补齐：供应商法人姓名与自定义字段', () => {
  describeMigration('202612010042_supplier_replica_fields', {
    sources,
    before: async ({ expectCollection }) => {
      await expectCollection('suppliers').not.toHaveField('legalPerson');
      await expectCollection('suppliers').not.toHaveField('customFields');
    },
    up: async ({ expectCollection }) => {
      await expectCollection('suppliers').toHaveField('legalPerson', {
        type: 'string', nullable: true, length: 128,
      });
      await expectCollection('suppliers').toHaveField('customFields', {
        type: 'json', nullable: true,
      });
    },
    down: async ({ expectCollection }) => {
      await expectCollection('suppliers').not.toHaveField('legalPerson');
      await expectCollection('suppliers').not.toHaveField('customFields');
    },
  });
});
