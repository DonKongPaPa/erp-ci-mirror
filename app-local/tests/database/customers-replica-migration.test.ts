import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe } from 'vitest';

/**
 * 复刻补齐（客户经营与销售 第 1 条）：客户档案与联系人只加可空列，不回填。
 * 真 Postgres：只钉本片新增的列与索引，up 后逐项在，down 后逐项不在。
 */
const sources = [
  {
    packageName: 'customers-replica-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

describe('复刻补齐：客户新建补 13 类字段', () => {
  describeMigration('202611300020_customer_replica_fields', {
    sources,
    before: async ({ expectCollection }) => {
      await expectCollection('customers').not.toHaveField('tradeType');
      await expectCollection('contacts').not.toHaveField('socialAccount');
    },
    up: async ({ expectCollection }) => {
      for (const field of [
        'tradeType', 'alias', 'website', 'sourceCode', 'levelCode', 'sizeCode',
        'tagCodes', 'legalPerson', 'followUpStatusCode', 'customFields', 'lastContactAt',
      ] as const) {
        await expectCollection('customers').toHaveField(field);
      }
      await expectCollection('customers').toHaveField('tradeType', {
        type: 'string', nullable: true, length: 32,
      });
      await expectCollection('customers').toHaveField('tagCodes', {
        type: 'json', nullable: true,
      });
      for (const field of [
        'socialMediaType', 'socialAccount', 'department', 'decisionRole',
      ] as const) {
        await expectCollection('contacts').toHaveField(field, {
          type: 'string', nullable: true,
        });
      }
      for (const [field, name] of [
        ['sourceCode', 'ix_customers_source'],
        ['levelCode', 'ix_customers_level'],
        ['followUpStatusCode', 'ix_customers_follow_up_status'],
        ['lastContactAt', 'ix_customers_last_contact'],
      ] as const) {
        await expectCollection('customers').toHaveIndex([field], { name });
      }
    },
    down: async ({ expectCollection }) => {
      for (const field of [
        'tradeType', 'alias', 'website', 'sourceCode', 'levelCode', 'sizeCode',
        'tagCodes', 'legalPerson', 'followUpStatusCode', 'customFields', 'lastContactAt',
      ] as const) {
        await expectCollection('customers').not.toHaveField(field);
      }
      for (const field of [
        'socialMediaType', 'socialAccount', 'department', 'decisionRole',
      ] as const) {
        await expectCollection('contacts').not.toHaveField(field);
      }
    },
  });
});
