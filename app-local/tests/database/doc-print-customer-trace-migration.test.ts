// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe } from 'vitest';

/**
 * R-132：报价单与销售订单的打印痕迹三列（次数、最后打印时间、最后打印人）。
 * 只钉本片加的两张表各三列；down 逐列删除。
 */
const sources = [
  {
    packageName: 'doc-print-customer-trace-migration-test',
    directory: path.resolve(
      import.meta.dirname,
      '../../database/main/migrations',
    ),
  },
];

describe('R-132 客户单据打印痕迹迁移', () => {
  describeMigration('202612220004_doc_print_customer_trace', {
    sources,
    up: async ({ expectCollection }) => {
      for (const collection of ['quotations', 'salesOrders'] as const) {
        await expectCollection(collection).toHaveField('printCount', {
          type: 'integer',
          nullable: false,
        });
        await expectCollection(collection).toHaveField('lastPrintedAt', {
          type: 'datetimeTz',
          nullable: true,
        });
        await expectCollection(collection).toHaveField('lastPrintedBy', {
          type: 'string',
          length: 64,
          nullable: true,
        });
      }
    },
    down: async ({ expectCollection }) => {
      for (const collection of ['quotations', 'salesOrders'] as const) {
        await expectCollection(collection).not.toHaveField('printCount');
        await expectCollection(collection).not.toHaveField('lastPrintedAt');
        await expectCollection(collection).not.toHaveField('lastPrintedBy');
      }
    },
  });
});
