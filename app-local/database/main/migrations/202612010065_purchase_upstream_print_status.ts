import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * RS-PUR-023：采购详情的上游销售订单、打印状态，以及订单评审的单据类型。
 *
 * 迁移号 202612010065：原占 202612010064，合并主线时该号已被
 * 202612010064_partner_legacy_account_and_supplier_flags 占用，改号避免静默跳过。
 *
 * 三列，各管一件事：
 * - purchase_orders.upstream_sales_order_id：可空，不建库级外键/默认值（与本项目其余回链列一致）；
 *   只存销售订单 id，服务层在写入时校验它存在且在用。
 * - purchase_orders.print_status：非空、默认 unprinted。这是记录状态，不接打印功能。
 * - order_reviews.kind：非空、默认 sales，既有评审仍是销售；采购待办以 kind=purchase 落库，
 *   与销售评审共用同一张表和五项明细，不另建表。
 *
 * 上游 MRP 编号依赖 MRP 运算，本应用无 MRP（RS-MFG-017），不加列。
 * down 逐列删除，保留原有两张表。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010065_purchase_upstream_print_status',
  async up({ builder }) {
    await builder.alterCollection('purchaseOrders', (collection) => {
      collection.string('upstreamSalesOrderId', { length: 64 }).nullable();
      collection.string('printStatus', { length: 16 }).notNull().defaultTo('unprinted');
    });
    await builder.alterCollection('orderReviews', (collection) => {
      collection.string('kind', { length: 16 }).notNull().defaultTo('sales');
    });
  },
  async down({ builder }) {
    await builder.alterCollection('orderReviews', (collection) => {
      collection.dropField('kind');
    });
    await builder.alterCollection('purchaseOrders', (collection) => {
      collection.dropField('upstreamSalesOrderId');
      collection.dropField('printStatus');
    });
  },
});

export default migration;
