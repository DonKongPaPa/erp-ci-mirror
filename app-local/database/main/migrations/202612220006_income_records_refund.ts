import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-138 第一片：收入记录支持客户退款。
 *
 * income_records 加两列：isRefund（布尔，非空，默认 false）与 salesReturnId（可空，
 * 对应哪张销售退货单）。不改已执行的迁移、不改别的财务表；退款金额存正数，
 * 进合计与回写时乘 −1（符号只在 finance-writeback.ts 的重算里）。
 * down 逆序删两列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612220006_income_records_refund',
  async up({ builder }) {
    await builder.alterCollection('incomeRecords', (collection) => {
      collection.boolean('isRefund').notNull().defaultTo(false);
      collection.string('salesReturnId', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('incomeRecords', (collection) => {
      collection.dropField('salesReturnId');
      collection.dropField('isRefund');
    });
  },
});

export default migration;
