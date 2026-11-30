import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 复刻补齐第 1 条：支出明细补旧系统的请款金额、请款已付金额与请款单号快照。
 * 三列都可空、无默认值，给 R-068 导入的历史单据填；服务端不自动计算。
 * 只改这一张已有的明细表，down 只删这三列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300017_finance_request_amounts',
  async up({ builder }) {
    await builder.alterCollection('expenseRecordLines', (collection) => {
      collection.decimal('requestAmount', { precision: 18, scale: 2 }).nullable();
      collection.decimal('requestPaidAmount', { precision: 18, scale: 2 }).nullable();
      collection.string('sourceRequestDocNo', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('expenseRecordLines', (collection) => {
      collection.dropField('requestAmount');
      collection.dropField('requestPaidAmount');
      collection.dropField('sourceRequestDocNo');
    });
  },
});

export default migration;
