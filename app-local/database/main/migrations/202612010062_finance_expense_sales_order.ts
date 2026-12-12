import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * RS-FIN-004：支出明细行挂销售订单的标识列。
 *
 * 设计 R-065.md:227/483 把「绑定销售订单」留后片、未给回写口径；用户裁决要做。
 * 本片只落「关系」：行上存销售订单 id，不建新表、不改任何金额列、不回写销售订单金额。
 * 可空、无默认值：既有行与新行的值是 null。down 只删这一列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010062_finance_expense_sales_order',
  async up({ builder }) {
    await builder.alterCollection('expenseRecordLines', (collection) => {
      collection.string('salesOrderId', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('expenseRecordLines', (collection) => {
      collection.dropField('salesOrderId');
    });
  },
});

export default migration;
