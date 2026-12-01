// @vitest-environment node
import path from 'node:path';

import { describeMigration } from '@nocobase/app-testing/server';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-071 条目 3：迁移 202612010030 在真 Postgres 上的七列类型、长度与可空；
 * `down` 删净（头列与行列都不剩）。八种原因、过账算法与既有列由原库存测试守着。
 */
const sources = [
  {
    packageName: 'stock-doc-aux-logistics-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const HEADER_FIELDS = [
  { name: 'logisticsCompany', length: 128 },
  { name: 'logisticsNo', length: 64 },
  { name: 'sellerName', length: 128 },
  { name: 'salespersonUserId', length: 64 },
] as const;
const LINE_FIELDS = [
  { name: 'unitRelation', length: 32 },
  { name: 'auxUnit', length: 32 },
] as const;

/** 数值列的精度只在物理列上能读到，逻辑快照不带；用 regclass 按 search_path 找到本测试的表。 */
async function physicalType(
  connection: DatabaseConnection,
  table: string,
  column: string,
): Promise<string | undefined> {
  const knex = await connection.client<Knex>();
  const row = (await knex.raw<{ rows?: readonly { type: string }[] }>(
    `select format_type(atttypid, atttypmod) as type
       from pg_attribute
      where attrelid = ?::regclass and attname = ?`,
    [table, column],
  )).rows?.[0];
  return row?.type;
}

describe('R-071 条目 3：出入库辅助单位与出库物流列迁移', () => {
  describeMigration('202612010030_stock_docs_aux_logistics', {
    sources,
    up: async ({ connection, expectCollection }) => {
      for (const field of HEADER_FIELDS) {
        await expectCollection('stockDocs').toHaveField(field.name, {
          type: 'string', length: field.length, nullable: true,
        });
      }
      for (const field of LINE_FIELDS) {
        await expectCollection('stockDocLines').toHaveField(field.name, {
          type: 'string', length: field.length, nullable: true,
        });
      }
      await expectCollection('stockDocLines').toHaveField('baseQty', {
        type: 'decimal', nullable: true,
      });
      expect(await physicalType(connection, 'stock_doc_lines', 'base_qty'))
        .toBe('numeric(18,4)');
    },
    down: async ({ expectCollection }) => {
      for (const field of HEADER_FIELDS) {
        await expectCollection('stockDocs').not.toHaveField(field.name);
      }
      for (const field of LINE_FIELDS) {
        await expectCollection('stockDocLines').not.toHaveField(field.name);
      }
      await expectCollection('stockDocLines').not.toHaveField('baseQty');
    },
  });
});
