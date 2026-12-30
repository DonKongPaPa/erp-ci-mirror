import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-120 第一片：订单草稿允许没有往来单位。
 *
 * purchase_orders.supplier_id / sales_orders.customer_id 从 NOT NULL 改可空
 * （设计「数据模型」）；顺手把存量空串 '' 规范化为 NULL（请购转采购订单的草稿
 * 曾写 supplier_id: ''），幂等：没有空串时不改任何行。
 * down 先查两列有没有 NULL：有就报错中止、不删任何单据；空串规范化不回滚。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612230002_order_partner_nullable',
  async up({ builder, query }) {
    await builder.alterCollection('purchaseOrders', (collection) => {
      collection.alterField('supplierId', { type: 'string', length: 64, nullable: true });
    });
    await builder.alterCollection('salesOrders', (collection) => {
      collection.alterField('customerId', { type: 'string', length: 64, nullable: true });
    });
    await query
      .updateTable('purchaseOrders')
      .set({ supplierId: null })
      .where('supplierId', '=', '')
      .execute();
    await query
      .updateTable('salesOrders')
      .set({ customerId: null })
      .where('customerId', '=', '')
      .execute();
  },
  async down({ builder, query }) {
    const purchaseNulls = await query
      .selectFrom('purchaseOrders')
      .select('id')
      .where('supplierId', 'is', null)
      .execute();
    const salesNulls = await query
      .selectFrom('salesOrders')
      .select('id')
      .where('customerId', 'is', null)
      .execute();
    if (purchaseNulls.length > 0 || salesNulls.length > 0) {
      throw new Error(
        '无法回滚 202612230002_order_partner_nullable：仍有'
        + ` ${purchaseNulls.length} 张采购订单 / ${salesNulls.length} 张销售订单的往来单位为空`
        + '（supplier_id / customer_id 为 NULL）；不删除任何单据，请先补全往来单位。',
      );
    }
    await builder.alterCollection('salesOrders', (collection) => {
      collection.alterField('customerId', { type: 'string', length: 64, nullable: false });
    });
    await builder.alterCollection('purchaseOrders', (collection) => {
      collection.alterField('supplierId', { type: 'string', length: 64, nullable: false });
    });
  },
});

export default migration;
