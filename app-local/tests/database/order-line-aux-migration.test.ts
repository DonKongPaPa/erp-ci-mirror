// @vitest-environment node
import path from 'node:path';

import { describeMigration } from '@nocobase/app-testing/server';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * RS-SAL-005：迁移 202612040001 在真 Postgres 上给销售 / 采购订单明细各加三列：
 * 单位关系 string(32)、基本单位数量 decimal(18,4)、辅助单位 string(32)，全部可空；
 * `down` 两张表都删净。数字列的精度只落在物理列上，用 regclass 读回。
 */
const sources = [
  {
    packageName: 'order-line-aux-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const TEXT_FIELDS = ['unitRelation', 'auxUnit'] as const;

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

describe('RS-SAL-005：订单明细单位关系 / 基本单位数量 / 辅助单位迁移', () => {
  describeMigration('202612040001_order_line_aux_columns', {
    sources,
    up: async ({ connection, expectCollection }) => {
      for (const collection of ['salesOrderLines', 'purchaseOrderLines'] as const) {
        for (const field of TEXT_FIELDS) {
          await expectCollection(collection).toHaveField(field, {
            type: 'string', length: 32, nullable: true,
          });
        }
        await expectCollection(collection).toHaveField('baseQty', {
          type: 'decimal', nullable: true,
        });
      }
      expect(await physicalType(connection, 'sales_order_lines', 'base_qty'))
        .toBe('numeric(18,4)');
      expect(await physicalType(connection, 'purchase_order_lines', 'base_qty'))
        .toBe('numeric(18,4)');
    },
    down: async ({ expectCollection }) => {
      for (const collection of ['salesOrderLines', 'purchaseOrderLines'] as const) {
        for (const field of [...TEXT_FIELDS, 'baseQty'] as const) {
          await expectCollection(collection).not.toHaveField(field);
        }
      }
    },
  });
});
