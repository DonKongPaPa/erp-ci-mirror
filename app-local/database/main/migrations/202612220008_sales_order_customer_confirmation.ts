import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-134 第一部分：客户确认的登记与附件类别。
 *
 * sales_orders 加四列，都可空、无默认值：客户确认时间、方式码、说明与登记人；
 * doc_files 加可空的类别列（客户确认凭据记 customer_confirmation）。
 * 不建外键、不建 CHECK，方式码的取值在服务层校验。down 逆序删除：先删
 * doc_files.category，再按相反顺序删 sales_orders 的四列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612220008_sales_order_customer_confirmation',
  async up({ builder }) {
    await builder.alterCollection('salesOrders', (collection) => {
      collection.datetimeTz('customerConfirmedAt').nullable();
      collection.string('customerConfirmMethod', { length: 32 }).nullable();
      collection.string('customerConfirmNote', { length: 1000 }).nullable();
      collection.string('customerConfirmedById', { length: 64 }).nullable();
    });
    await builder.alterCollection('docFiles', (collection) => {
      collection.string('category', { length: 32 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('docFiles', (collection) => {
      collection.dropField('category');
    });
    await builder.alterCollection('salesOrders', (collection) => {
      collection.dropField('customerConfirmedById');
      collection.dropField('customerConfirmNote');
      collection.dropField('customerConfirmMethod');
      collection.dropField('customerConfirmedAt');
    });
  },
});

export default migration;
