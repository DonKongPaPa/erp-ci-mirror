import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * RS-FIN-017（用户改判要做）：请款单与报销单的明细行表。
 *
 * R-065.md:741/752 的改判预案：一行一个支出类型与金额，`amount` 由服务层写回
 * 单据头合计。金额 decimal(18,2)，时间戳带时区；不建外键、不建 CHECK，
 * 引用与取值由服务层守。旧单没有明细行时按单金额读成一行。down 删净这张表。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010061_finance_request_lines',
  async up({ builder }) {
    await builder.createCollection('financeRequestLines', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('requestId', { length: 64 }).notNull();
      collection.integer('lineNo').notNull();
      collection.string('expenseTypeCode', { length: 32 }).nullable();
      collection.decimal('amount', { precision: 18, scale: 2 }).notNull();
      collection.string('note', { length: 500 }).nullable();
      collection.datetimeTz('createdAt').notNull();
      collection.primary('id', { name: 'pk_finance_request_lines' });
      collection.index('requestId', { name: 'ix_finance_request_lines_request' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('financeRequestLines');
  },
});

export default migration;
