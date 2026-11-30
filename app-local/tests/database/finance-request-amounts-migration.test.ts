// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * 复刻补齐第 1 条：支出明细补旧系统的请款金额、请款已付金额与请款单号快照。
 * 只断言本片新增的三列；既有表结构交给 schema-snapshot。
 */
const sources = [
  {
    packageName: 'finance-request-amounts-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

interface ColumnInfo {
  readonly data_type: string;
  readonly is_nullable: string;
  readonly column_default: string | null;
  readonly character_maximum_length: number | null;
  readonly numeric_precision: number | null;
  readonly numeric_scale: number | null;
}

const column = async (
  connection: { client<T>(): Promise<T> },
  name: string,
): Promise<ColumnInfo | undefined> => {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: (ColumnInfo & { column_name: string })[] }>(
    `select column_name, data_type, is_nullable, column_default, character_maximum_length,
            numeric_precision, numeric_scale
       from information_schema.columns
      where table_schema = current_schema() and table_name = 'expense_record_lines'
        and column_name = ?`,
    [name],
  );
  return result.rows?.[0];
};

describe('复刻补齐：支出明细的请款金额快照列', () => {
  describeMigration('202611300017_finance_request_amounts', {
    sources,
    up: async ({ connection, expectCollection }) => {
      for (const name of ['requestAmount', 'requestPaidAmount', 'sourceRequestDocNo']) {
        await expectCollection('expenseRecordLines').toHaveField(name);
      }
      for (const name of ['request_amount', 'request_paid_amount']) {
        const info = await column(connection, name);
        expect(info, `expense_record_lines.${name} 必须存在`).toBeDefined();
        expect(info!.data_type).toBe('numeric');
        expect(info!.is_nullable).toBe('YES');
        expect(info!.column_default).toBeNull();
        expect(info!.numeric_precision).toBe(18);
        expect(info!.numeric_scale).toBe(2);
      }
      const docNo = await column(connection, 'source_request_doc_no');
      expect(docNo, 'expense_record_lines.source_request_doc_no 必须存在').toBeDefined();
      expect(docNo!.data_type).toBe('character varying');
      expect(docNo!.is_nullable).toBe('YES');
      expect(docNo!.column_default).toBeNull();
      expect(Number(docNo!.character_maximum_length)).toBe(64);
    },
    down: async ({ connection }) => {
      for (const name of ['request_amount', 'request_paid_amount', 'source_request_doc_no']) {
        expect(await column(connection, name), `expense_record_lines.${name} 必须已删除`).toBeUndefined();
      }
    },
  });
});
