import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-068 未结迁入单的起始累计：订单行单独存导入时的已发生量。
 *
 * `received_qty` / `shipped_qty` 仍是「当前累计」，由 order-progress 回写；
 * 新单据过账时用 `legacy_*_qty + 指向本单的已过账数量` 重算，迁入的起始量不会被覆盖。
 * 只加可空列、默认 0，不回填非迁移单；迁移单按来源标记回填一次。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010010_order_legacy_progress',
  async up({ builder, connection }) {
    await builder.alterCollection('purchaseOrderLines', (collection) => {
      collection.decimal('legacyReceivedQty', { precision: 18, scale: 4 }).nullable().defaultTo(0);
    });
    await builder.alterCollection('salesOrderLines', (collection) => {
      collection.decimal('legacyShippedQty', { precision: 18, scale: 4 }).nullable().defaultTo(0);
    });
    const knex = await connection.client<{ raw(sql: string, bindings?: unknown[]): Promise<unknown> }>();
    await knex.raw(
      `update purchase_order_lines l
          set legacy_received_qty = l.received_qty
         from purchase_orders o
        where o.id = l.order_id and o.source_system = 'legacy'`,
    );
    await knex.raw(
      `update sales_order_lines l
          set legacy_shipped_qty = l.shipped_qty
         from sales_orders o
        where o.id = l.order_id and o.source_system = 'legacy'`,
    );
  },
  async down({ builder }) {
    await builder.alterCollection('salesOrderLines', (collection) => {
      collection.dropField('legacyShippedQty');
    });
    await builder.alterCollection('purchaseOrderLines', (collection) => {
      collection.dropField('legacyReceivedQty');
    });
  },
});

export default migration;
