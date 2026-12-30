// @vitest-environment node
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-130 补记：purchase_requests 加 requiredDate（日期，可空）。
 * 只加一列、不修正历史行；down 删这一列。
 */
const sources = [{
  packageName: 'purchase-request-required-date-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

interface ColumnInfo {
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
}

const columnsOf = async (
  connection: { client<T>(): Promise<T> },
  table: string,
  names: readonly string[],
): Promise<Record<string, ColumnInfo>> => {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: ColumnInfo[] }>(
    `select column_name, data_type, is_nullable, column_default
       from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = any(?)`,
    [table, [...names]],
  );
  return Object.fromEntries((result.rows ?? []).map((row) => [row.column_name, row]));
};

const OLD_REQUEST_ID = `pr-r130rd-${randomUUID()}`;

describe('R-130 补记：请购单需求日期的迁移', () => {
  describeMigration('202612230001_purchase_request_required_date', {
    sources,
    before: async ({ connection }) => {
      const now = '2026-12-22T02:00:00.000Z';
      await connection.query.insertInto('purchaseRequests').values({
        id: OLD_REQUEST_ID,
        docNo: `QG-R130RD-${randomUUID().slice(0, 6)}`,
        requestDate: '2026-12-22',
        departmentId: 'dept-r130rd',
        requesterUserId: 'user-r130rd',
        description: '',
        status: 'draft',
        createdById: 'tester',
        createdAt: now,
        updatedAt: now,
      }).execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('purchaseRequests').toHaveField('requiredDate', {
        type: 'date', nullable: true,
      });
      const columns = await columnsOf(connection, 'purchase_requests', ['required_date']);
      expect(columns.required_date?.data_type).toBe('date');
      expect(columns.required_date?.is_nullable).toBe('YES');
      expect(columns.required_date?.column_default).toBeNull();

      // 迁移只加列、不修正数据：旧行的需求日期保持空。
      const oldRow = await connection.query.selectFrom('purchaseRequests')
        .selectAll().where('id', '=', OLD_REQUEST_ID).executeTakeFirstOrThrow();
      expect(oldRow.requiredDate).toBeNull();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('purchaseRequests').not.toHaveField('requiredDate');
    },
  });
});
