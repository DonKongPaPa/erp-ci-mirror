import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 复刻补齐第 2 条：四类财务单据头加币种码列。
 *
 * nullable、无默认值：null 表示本币，不换算；给 R-068 导入的历史单据按码填。
 * 只加一列 × 四张表，不改既有表结构；down 只删这四列。
 */
const COLLECTIONS = [
  'expenseRecords', 'invoiceReceiptRecords', 'incomeRecords', 'saleInvoiceRecords',
] as const;

const migration: MigrationDefinition = defineMigration({
  name: '202611300011_finance_list_currency',
  async up({ builder }) {
    for (const name of COLLECTIONS) {
      await builder.alterCollection(name, (collection) => {
        collection.string('currencyCode', { length: 8 }).nullable();
      });
    }
  },
  async down({ builder }) {
    for (const name of COLLECTIONS) {
      await builder.alterCollection(name, (collection) => {
        collection.dropField('currencyCode');
      });
    }
  },
});

export default migration;
