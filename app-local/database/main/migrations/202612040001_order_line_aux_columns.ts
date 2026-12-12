import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * RS-SAL-005：销售 / 采购订单明细补「单位关系 / 基本单位数量 / 辅助单位」三列。
 *
 * 照出入库明细的 `202612010030_stock_docs_aux_logistics`：三列都可空、不回填。
 * `baseQty` 只是录单时的人工记录：不参与订单数量、金额与库存。
 * 设计 R-022 第三批把报价单明细写进同一条迁移；本片任务书只点名订单行，
 * 报价单留待下一片，避免在本片顺手改人家的表。
 * `down` 逆序删：先删辅助单位，再删基本单位数量与单位关系。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612040001_order_line_aux_columns',
  async up({ builder }) {
    for (const collection of ['salesOrderLines', 'purchaseOrderLines'] as const) {
      await builder.alterCollection(collection, (table) => {
        table.string('unitRelation', { length: 32 }).nullable();
        table.decimal('baseQty', { precision: 18, scale: 4 }).nullable();
        table.string('auxUnit', { length: 32 }).nullable();
      });
    }
  },
  async down({ builder }) {
    for (const collection of ['salesOrderLines', 'purchaseOrderLines'] as const) {
      await builder.alterCollection(collection, (table) => {
        for (const field of ['auxUnit', 'baseQty', 'unitRelation']) {
          table.dropField(field);
        }
      });
    }
  },
});

export default migration;
