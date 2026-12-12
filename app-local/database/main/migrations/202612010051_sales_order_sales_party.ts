import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-022 复刻补齐（第三批）RS-SAL-004：销售订单补「销售方」列。
 *
 * 设计里写的是 `202612010040`，并入时主线最大号已到 `202612010050`，按顺延取 +1。
 * `sales_orders` 加 `salesPartyCode` string(32) 可空、不设库级默认值：老单据保持 null，
 * 空着表示未填；存业务字典 `sales_party` 的 code（R-072 已建该类型、无取值，本批不预录）。
 * 不回填、不做多币种、不做汇率。迁移来源键是 `salesPartyCode`。`down` 只删这一列
 * （索引随列一起删）。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010051_sales_order_sales_party',
  async up({ builder }) {
    await builder.alterCollection('salesOrders', (collection) => {
      collection.string('salesPartyCode', { length: 32 }).nullable();
      collection.index('salesPartyCode', { name: 'ix_sales_orders_sales_party' });
    });
  },
  async down({ builder }) {
    await builder.alterCollection('salesOrders', (collection) => {
      collection.dropField('salesPartyCode');
    });
  },
});

export default migration;
