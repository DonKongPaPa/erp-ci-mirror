// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * 复刻补齐第 2 条：四张财务单据头各加一个可空的币种码列。
 * 只断言本片新增的列；既有表结构交给 schema-snapshot。
 */
const sources = [
  {
    packageName: 'finance-list-currency-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const TABLES = [
  ['expenseRecords', 'expense_records'],
  ['invoiceReceiptRecords', 'invoice_receipt_records'],
  ['incomeRecords', 'income_records'],
  ['saleInvoiceRecords', 'sale_invoice_records'],
] as const;

interface ColumnInfo {
  readonly data_type: string;
  readonly is_nullable: string;
  readonly column_default: string | null;
  readonly character_maximum_length: number | null;
}

const currencyColumn = async (
  connection: { client<T>(): Promise<T> },
  table: string,
): Promise<ColumnInfo | undefined> => {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: (ColumnInfo & { column_name: string })[] }>(
    `select column_name, data_type, is_nullable, column_default, character_maximum_length
       from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = 'currency_code'`,
    [table],
  );
  return result.rows?.[0];
};

describe('复刻补齐：财务单据列表的币种列', () => {
  describeMigration('202611300011_finance_list_currency', {
    sources,
    up: async ({ connection, expectCollection }) => {
      for (const [name] of TABLES) {
        await expectCollection(name).toHaveField('currencyCode');
      }
      for (const [, table] of TABLES) {
        const column = await currencyColumn(connection, table);
        expect(column, `${table}.currency_code 必须存在`).toBeDefined();
        expect(column!.is_nullable).toBe('YES');
        expect(column!.column_default).toBeNull();
        expect(Number(column!.character_maximum_length)).toBe(8);
      }
    },
    down: async ({ connection }) => {
      for (const [, table] of TABLES) {
        expect(await currencyColumn(connection, table), `${table}.currency_code 必须已删除`).toBeUndefined();
      }
    },
  });
});
