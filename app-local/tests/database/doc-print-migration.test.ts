// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/** R-076：只加三列、不回填；down 删干净。字段清单在加片之后逐项钉住。 */
const sources = [
  {
    packageName: 'doc-print-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

describe('R-076：单据打印痕迹的迁移', () => {
  describeMigration('202611260027_doc_print_trace', {
    sources,
    up: async ({ connection, expectCollection }) => {
      // 本片只加这三列：存在、类型、可空逐项钉住；整张表的结构在 schema-snapshot 里。
      await expectCollection('stockDocs').toHaveField('printCount', {
        type: 'integer', nullable: false,
      });
      await expectCollection('stockDocs').toHaveField('lastPrintedAt', {
        type: 'datetimeTz', nullable: true,
      });
      await expectCollection('stockDocs').toHaveField('lastPrintedBy', {
        type: 'string', length: 64, nullable: true,
      });
      // 只加列、不回填：打印次数默认 0，两个痕迹列为空。
      const id = `sd-print-${randomUUID()}`;
      await connection.query
        .insertInto('stock_docs')
        .values({
          id,
          doc_no: `RK-PRINT-${randomUUID().slice(0, 6)}`,
          doc_type: 'in',
          reason: 'purchase_receipt',
          created_by_id: 'tester',
          created_at: '2026-11-27T01:00:00.000Z',
          updated_at: '2026-11-27T01:00:00.000Z',
        })
        .execute();
      const row = await connection.query
        .selectFrom('stock_docs')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      expect(Number(row.printCount)).toBe(0);
      expect(row.lastPrintedAt).toBeNull();
      expect(row.lastPrintedBy).toBeNull();
    },
    down: async ({ expectCollection }) => {
      for (const field of ['printCount', 'lastPrintedAt', 'lastPrintedBy']) {
        await expectCollection('stockDocs').not.toHaveField(field);
      }
    },
  });
});
