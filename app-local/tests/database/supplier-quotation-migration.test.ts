import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';
import type { Knex } from 'knex';

/**
 * R-071 条目 10 / R-015：供应商报价表迁移。
 * 真 Postgres：15 列（含时间戳）、报价编号唯一、索引逐项钉住；down 删净。
 * sourceKey 的部分唯一索引带 WHERE 子句，物理结构用原生 SQL 查（构建器不收）。
 */
const sources = [
  {
    packageName: 'supplier-quotation-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

describe('复刻补齐：供应商报价表', () => {
  describeMigration('202612010052_supplier_quotations', {
    sources,
    before: async ({ expectCollection }) => {
      await expectCollection('supplierQuotations').not.toExist();
    },
    up: async ({ connection, expectCollection }) => {
      const knex = await connection.client<Knex>();
      await expectCollection('supplierQuotations').toHaveField('id', {
        type: 'string', nullable: false, length: 64,
      });
      await expectCollection('supplierQuotations').toHaveField('quotationNo', {
        type: 'string', nullable: false, length: 32,
      });
      await expectCollection('supplierQuotations').toHaveField('sourceKey', {
        type: 'string', nullable: true, length: 64,
      });
      await expectCollection('supplierQuotations').toHaveField('supplierId', {
        type: 'string', nullable: false, length: 64,
      });
      await expectCollection('supplierQuotations').toHaveField('itemId', {
        type: 'string', nullable: false, length: 64,
      });
      await expectCollection('supplierQuotations').toHaveField('quoteMethod', {
        type: 'string', nullable: false, length: 16,
      });
      await expectCollection('supplierQuotations').toHaveField('quoteDate', {
        type: 'date', nullable: false,
      });
      await expectCollection('supplierQuotations').toHaveField('validFrom', {
        type: 'date', nullable: true,
      });
      await expectCollection('supplierQuotations').toHaveField('validUntil', {
        type: 'date', nullable: true,
      });
      await expectCollection('supplierQuotations').toHaveField('taxIncludedPrice', {
        type: 'decimal', nullable: false,
      });
      // 列 introspection 不回精度与标度：decimal(18,4) 用 information_schema 钉住。
      const numeric = await knex.raw<{
        rows?: readonly { numeric_precision: number; numeric_scale: number }[];
      }>(
        `select numeric_precision, numeric_scale from information_schema.columns
         where table_schema = current_schema() and table_name = 'supplier_quotations'
           and column_name = 'tax_included_price'`,
      );
      expect(numeric.rows?.[0]).toEqual({
        numeric_precision: 18, numeric_scale: 4,
      });
      await expectCollection('supplierQuotations').toHaveField('remark', {
        type: 'string', nullable: false, length: 500,
      });
      await expectCollection('supplierQuotations').toHaveField('status', {
        type: 'string', nullable: false, length: 16,
      });
      await expectCollection('supplierQuotations').toHaveField('createdById', {
        type: 'string', nullable: false, length: 64,
      });
      await expectCollection('supplierQuotations').toHaveField('createdAt', {
        type: 'datetimeTz', nullable: false,
      });
      await expectCollection('supplierQuotations').toHaveField('updatedAt', {
        type: 'datetimeTz', nullable: false,
      });
      await expectCollection('supplierQuotations').toHaveIndex(['quotationNo'], { unique: true });
      await expectCollection('supplierQuotations').toHaveIndex(['supplierId', 'quoteDate']);
      await expectCollection('supplierQuotations').toHaveIndex(['itemId', 'supplierId']);
      await expectCollection('supplierQuotations').toHaveIndex(['sourceKey']);
      // 部分唯一：只约束 sourceKey IS NOT NULL 的行，原生 SQL 才能看到 WHERE 子句。
      // 必须限定 schemaname：测试文件各用一个 schema、同一个库里并发，别的文件收尾时正在删的 schema 里
      // 有同名索引，不带限定会读到它，pg_indexes 展开时那个关系已经没了就报
      // 「could not open relation」（2026-12-14 镜像全量红过一次）。
      const partial = await knex.raw<{
        rows?: readonly { indexdef: string }[];
      }>(
        'select indexdef from pg_indexes where schemaname = current_schema() and indexname = ?',
        ['uq_supplier_quotations_source_key'],
      );
      expect(partial.rows?.[0]?.indexdef ?? '').toMatch(/unique/iu);
      expect(partial.rows?.[0]?.indexdef ?? '').toMatch(/source_key IS NOT NULL/iu);
    },
    down: async ({ expectCollection }) => {
      await expectCollection('supplierQuotations').not.toExist();
    },
  });
});
