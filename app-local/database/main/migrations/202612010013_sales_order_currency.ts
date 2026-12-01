import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-022 复刻补齐第 4 条：销售订单补币种列。
 *
 * 一条新迁移（编号按并入时主线最大号顺延：013；设计里写的 202611300013 已被占用）：
 * `sales_orders` 加 `currencyCode` string(8) 可空、不设库级默认值 —— 库级默认会把
 * 老行一并回填成 CNY，与「迁移不回填」矛盾。只留一枚币种列，不做汇率换算与多币种
 * 模板；老单据保持 null，新建时由服务端填 CNY。
 * 迁移来源键是 `currencyCode`，供百卓导入按原值填。`down` 只删这一列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010013_sales_order_currency',
  async up({ builder }) {
    await builder.alterCollection('salesOrders', (collection) => {
      collection.string('currencyCode', { length: 8 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('salesOrders', (collection) => {
      collection.dropField('currencyCode');
    });
  },
});

export default migration;
