// @vitest-environment node
import type { QueryAdapter } from '@nocobase/db';
import { expect } from 'vitest';

import reportValueColumnsSeed, {
  persistReportValueColumns,
} from '../../database/main/seeds/202612130001_seed_report_value_columns.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 2026-12-13 报表数值修正：老安装的定义行要补上新列 / 改名后的列。
 * 新种子只补缺的列、替换明确改名的两列，已有列一个字不改；重跑不写。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

interface Row {
  readonly columns: string;
  readonly measures: string;
  readonly dimensions: string;
}

const keysOf = (json: string): string[] =>
  (JSON.parse(json) as { key: string }[]).map((column) => column.key);

const rowOf = async (query: QueryAdapter, key: string): Promise<Row> => {
  const row = await query.selectFrom('reportDefinitions')
    .select(['columns', 'measures', 'dimensions'])
    .where('key', '=', key)
    .executeTakeFirstOrThrow();
  return {
    columns: String(row.columns),
    measures: String(row.measures),
    dimensions: String(row.dimensions),
  };
};

test('新装：采2 带三个金额列，财2 / 财3 用改名后的键，财4 / 财5 有单据编号', async ({
  connection,
}) => {
  expect(reportValueColumnsSeed.name).toBe('202612130001_seed_report_value_columns');
  const purchase = await rowOf(connection.query, 'purchase_tracking');
  expect(keysOf(purchase.columns)).toEqual(expect.arrayContaining([
    'receivedStockAmount', 'returnAmount', 'unreceivedStockAmount',
  ]));
  expect(JSON.parse(purchase.measures)).toEqual(expect.arrayContaining([
    'receivedStockAmount', 'returnAmount', 'unreceivedStockAmount',
  ]));

  const receipt = await rowOf(connection.query, 'invoice_receipt_detail');
  expect(keysOf(receipt.columns)).toContain('totalReceivedInvoiceAmount');
  expect(keysOf(receipt.columns)).not.toContain('totalInvoiceAmount');
  expect(JSON.parse(receipt.measures)).toContain('totalReceivedInvoiceAmount');

  const invoice = await rowOf(connection.query, 'sale_invoice_detail');
  expect(keysOf(invoice.columns)).toContain('salesOrderTaxIncludedAmount');
  expect(keysOf(invoice.columns)).not.toContain('orderTaxIncludedAmount');

  const incomeExpense = await rowOf(connection.query, 'income_expense_detail');
  expect(keysOf(incomeExpense.columns)).toEqual(expect.arrayContaining(['docNo', 'payer', 'payee']));
  expect(JSON.parse(incomeExpense.dimensions)).toEqual(expect.arrayContaining(['payer', 'payee']));
  for (const [key, column] of [
    ['invoice_receipt_detail', 'invoiceReceiptNo'],
    ['sale_invoice_detail', 'saleInvoiceNo'],
    ['income_record_detail', 'incomeRecordNo'],
    ['expense_record_detail', 'expenseRecordNo'],
  ] as const) {
    expect(keysOf((await rowOf(connection.query, key)).columns)).toContain(column);
  }
  const expense = await rowOf(connection.query, 'expense_record_detail');
  expect(JSON.parse(expense.dimensions)).toContain('salesOrder');
  expect(keysOf(expense.columns)).toContain('salesOrder');

  expect(await persistReportValueColumns(connection.query)).toEqual({
    updated: [],
    skipped: [
      'income_expense_detail', 'purchase_tracking', 'invoice_receipt_detail',
      'sale_invoice_detail', 'income_record_detail', 'expense_record_detail',
    ],
  });
});

test('老定义：只补缺的列与键，已有列不动；重跑不写', async ({ connection }) => {
  // 把五张定义退回旧形状：删掉本种子负责的列 / 键，并还原两个旧键名。
  await connection.query.updateTable('reportDefinitions')
    .set({
      columns: JSON.stringify((JSON.parse(
        (await rowOf(connection.query, 'purchase_tracking')).columns,
      ) as { key: string }[]).filter((column) =>
        !['receivedStockAmount', 'returnAmount', 'unreceivedStockAmount'].includes(column.key))),
      measures: JSON.stringify((JSON.parse(
        (await rowOf(connection.query, 'purchase_tracking')).measures,
      ) as string[]).filter((key) =>
        !['receivedStockAmount', 'returnAmount', 'unreceivedStockAmount'].includes(key))),
    })
    .where('key', '=', 'purchase_tracking').execute();
  await connection.query.updateTable('reportDefinitions')
    .set({
      columns: JSON.stringify((JSON.parse(
        (await rowOf(connection.query, 'invoice_receipt_detail')).columns,
      ) as { key: string; labelKey: string }[]).map((column) => column.key === 'totalReceivedInvoiceAmount'
        ? { ...column, key: 'totalInvoiceAmount', labelKey: 'reporting.columns.totalInvoiceAmount' }
        : column).filter((column) => column.key !== 'invoiceReceiptNo')),
      measures: JSON.stringify((JSON.parse(
        (await rowOf(connection.query, 'invoice_receipt_detail')).measures,
      ) as string[]).map((key) => key === 'totalReceivedInvoiceAmount'
        ? 'totalInvoiceAmount' : key)),
    })
    .where('key', '=', 'invoice_receipt_detail').execute();
  await connection.query.updateTable('reportDefinitions')
    .set({
      dimensions: JSON.stringify((JSON.parse(
        (await rowOf(connection.query, 'expense_record_detail')).dimensions,
      ) as string[]).filter((key) => key !== 'salesOrder')),
      columns: JSON.stringify((JSON.parse(
        (await rowOf(connection.query, 'expense_record_detail')).columns,
      ) as { key: string }[]).filter((column) =>
        !['expenseRecordNo', 'salesOrder'].includes(column.key))),
    })
    .where('key', '=', 'expense_record_detail').execute();

  const result = await persistReportValueColumns(connection.query);
  expect(result.updated).toEqual([
    'purchase_tracking', 'invoice_receipt_detail', 'expense_record_detail',
  ]);
  expect(result.skipped).toEqual([
    'income_expense_detail', 'sale_invoice_detail', 'income_record_detail',
  ]);

  const purchase = await rowOf(connection.query, 'purchase_tracking');
  expect(keysOf(purchase.columns)).toEqual(expect.arrayContaining([
    'receivedStockAmount', 'returnAmount', 'unreceivedStockAmount',
  ]));
  const receipt = await rowOf(connection.query, 'invoice_receipt_detail');
  expect(keysOf(receipt.columns)).toContain('totalReceivedInvoiceAmount');
  expect(keysOf(receipt.columns)).not.toContain('totalInvoiceAmount');
  const expense = await rowOf(connection.query, 'expense_record_detail');
  expect(keysOf(expense.columns)).toEqual(expect.arrayContaining(['expenseRecordNo', 'salesOrder']));

  expect(await persistReportValueColumns(connection.query)).toEqual({
    updated: [],
    skipped: [
      'income_expense_detail', 'purchase_tracking', 'invoice_receipt_detail',
      'sale_invoice_detail', 'income_record_detail', 'expense_record_detail',
    ],
  });
});
