import { defineSeed, type QueryAdapter } from '@nocobase/db';

import type { ReportColumn } from '../../../server/providers/report-definitions.ts';

/**
 * 2026-12-13 报表数值修正：给已存在的报表定义补 / 换列。
 *
 * 定义随种子入库、已执行的种子不改；老安装的 `reportDefinitions` 行还是旧列清单。
 * 本种子按 key 判在不在、按列 key 判缺不缺，只追加缺的列并替换明确改名的两列，
 * 已有列与已有值一个字不改；重跑不写。
 *
 * - 采2：补 已入库金额 / 退货金额 / 未入库金额 三个金额列与对应 measures。
 * - 财2：到票总金额列由 totalInvoiceAmount 改名为 totalReceivedInvoiceAmount（旧标签是「开票总金额」）。
 * - 财3：订单含税总金额列由 orderTaxIncludedAmount 改名为 salesOrderTaxIncludedAmount。
 * - 财2 / 财3 / 财4 / 财5：补「单据编号」附加列；财5 补「销售订单」上游维度。
 */

interface ColumnSpec extends ReportColumn {
  readonly key: string;
}

const DOC_NO: ColumnSpec = {
  key: 'docNo', labelKey: 'reporting.columns.docNo', type: 'text', extra: true,
};
const INVOICE_RECEIPT_NO: ColumnSpec = {
  key: 'invoiceReceiptNo', labelKey: 'reporting.columns.invoiceReceiptNo', type: 'text', extra: true,
};
const SALE_INVOICE_NO: ColumnSpec = {
  key: 'saleInvoiceNo', labelKey: 'reporting.columns.saleInvoiceNo', type: 'text', extra: true,
};
const INCOME_RECORD_NO: ColumnSpec = {
  key: 'incomeRecordNo', labelKey: 'reporting.columns.incomeRecordNo', type: 'text', extra: true,
};
const EXPENSE_RECORD_NO: ColumnSpec = {
  key: 'expenseRecordNo', labelKey: 'reporting.columns.expenseRecordNo', type: 'text', extra: true,
};
const PAYER: ColumnSpec = {
  key: 'payer', labelKey: 'reporting.columns.payer', type: 'text',
};
const PAYEE: ColumnSpec = {
  key: 'payee', labelKey: 'reporting.columns.payee', type: 'text',
};

const PURCHASE_TRACKING_APPEND: readonly ColumnSpec[] = [
  {
    key: 'receivedStockAmount', labelKey: 'reporting.columns.receivedStockAmount',
    type: 'number', requiredActions: ['purchaseOrders.viewPrice'],
  },
  {
    key: 'returnAmount', labelKey: 'reporting.columns.returnAmount',
    type: 'number', requiredActions: ['purchaseOrders.viewPrice', 'purchaseReturns.view'],
  },
  {
    key: 'unreceivedStockAmount', labelKey: 'reporting.columns.unreceivedStockAmount',
    type: 'number', requiredActions: ['purchaseOrders.viewPrice'],
  },
];

const SALES_ORDER_DIMENSION: ColumnSpec = {
  key: 'salesOrder', labelKey: 'reporting.columns.salesOrder', type: 'text',
};

interface DefinitionUpdate {
  readonly key: string;
  /** 旧 key → 新列（保持原位置）；measures 同步改名。 */
  readonly rename?: readonly { readonly from: string; readonly to: ColumnSpec }[];
  readonly appendColumns?: readonly ColumnSpec[];
  readonly appendMeasures?: readonly ColumnSpec[];
  readonly appendDimensions?: readonly ColumnSpec[];
}

const UPDATES: readonly DefinitionUpdate[] = [
  {
    key: 'income_expense_detail',
    appendColumns: [DOC_NO, PAYER, PAYEE],
    appendDimensions: [PAYER, PAYEE],
  },
  {
    key: 'purchase_tracking',
    appendColumns: PURCHASE_TRACKING_APPEND,
    appendMeasures: PURCHASE_TRACKING_APPEND,
  },
  {
    key: 'invoice_receipt_detail',
    rename: [{
      from: 'totalInvoiceAmount',
      to: {
        key: 'totalReceivedInvoiceAmount',
        labelKey: 'reporting.columns.totalReceivedInvoiceAmount',
        type: 'number',
      },
    }],
    appendColumns: [INVOICE_RECEIPT_NO],
  },
  {
    key: 'sale_invoice_detail',
    rename: [{
      from: 'orderTaxIncludedAmount',
      to: {
        key: 'salesOrderTaxIncludedAmount',
        labelKey: 'reporting.columns.salesOrderTaxIncludedAmount',
        type: 'number',
      },
    }],
    appendColumns: [SALE_INVOICE_NO],
  },
  { key: 'income_record_detail', appendColumns: [INCOME_RECORD_NO] },
  {
    key: 'expense_record_detail',
    appendColumns: [EXPENSE_RECORD_NO, SALES_ORDER_DIMENSION],
    appendDimensions: [SALES_ORDER_DIMENSION],
  },
];

function renameColumn(
  columns: readonly ColumnSpec[], from: string, to: ColumnSpec,
): ColumnSpec[] {
  return columns.map((column) => (column.key === from ? to : column));
}

function appendMissing(
  columns: readonly ColumnSpec[], additions: readonly ColumnSpec[],
): ColumnSpec[] {
  const present = new Set(columns.map((column) => column.key));
  return [...columns, ...additions.filter((column) => !present.has(column.key))];
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function persistReportValueColumns(
  query: QueryAdapter,
): Promise<{ updated: readonly string[]; skipped: readonly string[] }> {
  const updated: string[] = [];
  const skipped: string[] = [];
  for (const update of UPDATES) {
    const row = await query.selectFrom('reportDefinitions')
      .select(['id', 'columns', 'measures', 'dimensions'])
      .where('key', '=', update.key)
      .executeTakeFirst();
    if (row === undefined) {
      skipped.push(update.key);
      continue;
    }
    let columns = JSON.parse(String(row.columns)) as ColumnSpec[];
    let measures = JSON.parse(String(row.measures)) as string[];
    let dimensions = JSON.parse(String(row.dimensions)) as string[];
    const before = { columns, measures, dimensions };
    for (const rename of update.rename ?? []) {
      columns = renameColumn(columns, rename.from, rename.to);
      measures = measures.map((key) => (key === rename.from ? rename.to.key : key));
    }
    if (update.appendColumns !== undefined) {
      columns = appendMissing(columns, update.appendColumns);
    }
    if (update.appendMeasures !== undefined) {
      const present = new Set(measures);
      measures = [
        ...measures,
        ...update.appendMeasures
          .map((column) => column.key)
          .filter((key) => !present.has(key)),
      ];
    }
    if (update.appendDimensions !== undefined) {
      dimensions = appendMissing(
        dimensions.map((key) => ({ key, labelKey: '', type: 'text' as const })),
        update.appendDimensions,
      ).map((column) => column.key);
    }
    if (sameJson(before, { columns, measures, dimensions })) {
      skipped.push(update.key);
      continue;
    }
    await query.updateTable('reportDefinitions')
      .set({
        columns: JSON.stringify(columns),
        measures: JSON.stringify(measures),
        dimensions: JSON.stringify(dimensions),
        updatedAt: new Date(),
      })
      .where('id', '=', row.id)
      .execute();
    updated.push(update.key);
  }
  return { updated, skipped };
}

export default defineSeed({
  name: '202612130001_seed_report_value_columns',
  async run({ query }) {
    await persistReportValueColumns(query);
  },
});
