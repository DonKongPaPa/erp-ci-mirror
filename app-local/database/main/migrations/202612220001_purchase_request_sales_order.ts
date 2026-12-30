import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-130 第一片：请购单头与明细记来源销售订单的窄引用。
 *
 * 迁移号 202612220001（写迁移前查过当前最大 202612210001）。两列都可空、长度 64、
 * 各加索引；不建外键与 CHECK，引用有效性由服务层守（订单存在且未取消、行属于订单）。
 * 与已有的 shortage_query_id 并存，不互相约束。down 逐列删除（Postgres 删列连带索引）。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612220001_purchase_request_sales_order',
  async up({ builder }) {
    await builder.alterCollection('purchaseRequests', (collection) => {
      collection.string('salesOrderId', { length: 64 }).nullable();
      collection.index('salesOrderId', { name: 'ix_purchase_requests_sales_order' });
    });
    await builder.alterCollection('purchaseRequestLines', (collection) => {
      collection.string('salesOrderLineId', { length: 64 }).nullable();
      collection.index('salesOrderLineId', { name: 'ix_purchase_request_lines_sales_line' });
    });
  },
  async down({ builder }) {
    await builder.alterCollection('purchaseRequestLines', (collection) => {
      collection.dropField('salesOrderLineId');
    });
    await builder.alterCollection('purchaseRequests', (collection) => {
      collection.dropField('salesOrderId');
    });
  },
});

export default migration;
