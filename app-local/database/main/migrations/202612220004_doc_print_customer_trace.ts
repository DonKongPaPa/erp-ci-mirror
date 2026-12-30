import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-132：报价单与销售订单的打印痕迹。两张表各加三列，照 R-076 给 stockDocs 加的
 * 三列同口径：次数 integer 非空默认 0，最后打印时间 datetimeTz 可空，最后打印人
 * string(64) 可空；不回填历史单据，不改已执行的建表迁移。down 把六列删干净。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612220004_doc_print_customer_trace',
  async up({ builder }) {
    await builder.alterCollection('quotations', (collection) => {
      collection.integer('printCount').notNull().defaultTo(0);
      collection.datetimeTz('lastPrintedAt').nullable();
      collection.string('lastPrintedBy', { length: 64 }).nullable();
    });
    await builder.alterCollection('salesOrders', (collection) => {
      collection.integer('printCount').notNull().defaultTo(0);
      collection.datetimeTz('lastPrintedAt').nullable();
      collection.string('lastPrintedBy', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('quotations', (collection) => {
      collection.dropField('printCount');
      collection.dropField('lastPrintedAt');
      collection.dropField('lastPrintedBy');
    });
    await builder.alterCollection('salesOrders', (collection) => {
      collection.dropField('printCount');
      collection.dropField('lastPrintedAt');
      collection.dropField('lastPrintedBy');
    });
  },
});

export default migration;
