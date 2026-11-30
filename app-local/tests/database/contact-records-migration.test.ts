import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe } from 'vitest';

/**
 * 复刻补齐（客户经营与销售 第 3 条）：客户下次联系日期列与联系记录表。
 * 真 Postgres：up 后逐列逐索引在，down 后逐项不在。
 */
const sources = [
  {
    packageName: 'contact-records-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

describe('复刻补齐：联系记录的数据模型', () => {
  describeMigration('202611300025_customer_next_contact_date', {
    sources,
    before: async ({ expectCollection }) => {
      await expectCollection('customers').not.toHaveField('nextContactDate');
    },
    up: async ({ expectCollection }) => {
      await expectCollection('customers').toHaveField('nextContactDate', {
        type: 'datetimeTz', nullable: true,
      });
    },
    down: async ({ expectCollection }) => {
      await expectCollection('customers').not.toHaveField('nextContactDate');
    },
  });

  describeMigration('202611300026_customer_contact_records', {
    sources,
    before: async ({ expectCollection }) => {
      await expectCollection('customerContactRecords').not.toExist();
    },
    up: async ({ expectCollection }) => {
      await expectCollection('customerContactRecords').toExist();
      for (const field of ['customerId', 'createdById'] as const) {
        await expectCollection('customerContactRecords').toHaveField(field, {
          type: 'string', nullable: false,
        });
      }
      for (const field of ['contactPerson', 'methodCode'] as const) {
        await expectCollection('customerContactRecords').toHaveField(field, {
          type: 'string', nullable: true,
        });
      }
      await expectCollection('customerContactRecords').toHaveField('content', {
        type: 'string', nullable: false, length: 2000,
      });
      for (const field of ['contactAt', 'createdAt', 'updatedAt'] as const) {
        await expectCollection('customerContactRecords').toHaveField(field, {
          type: 'datetimeTz', nullable: false,
        });
      }
      await expectCollection('customerContactRecords').toHaveField('nextContactAt', {
        type: 'datetimeTz', nullable: true,
      });
      await expectCollection('customerContactRecords').toHaveIndex(
        ['customerId', 'contactAt'],
        { name: 'ix_customer_contact_records_customer_time' },
      );
    },
    down: async ({ expectCollection }) => {
      await expectCollection('customerContactRecords').not.toExist();
    },
  });
});
