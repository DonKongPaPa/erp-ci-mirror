import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-071 条目 3（差距表第 7 条）：出入库明细补单位关系 / 基本单位数量 / 辅助单位，
 * 出库单表头补物流公司 / 物流单号 / 销售方 / 销售员。
 *
 * 只加可空列，不回填、不改八种原因、过账算法与金额算法。
 * `baseQty` 只是录单时的人工记录：不写现存量、不写流水、不进金额公式。
 * `down` 按设计「先删头列、再删行列」逆序删除。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010030_stock_docs_aux_logistics',
  async up({ builder }) {
    await builder.alterCollection('stockDocs', (collection) => {
      collection.string('logisticsCompany', { length: 128 }).nullable();
      collection.string('logisticsNo', { length: 64 }).nullable();
      collection.string('sellerName', { length: 128 }).nullable();
      collection.string('salespersonUserId', { length: 64 }).nullable();
    });

    await builder.alterCollection('stockDocLines', (collection) => {
      collection.string('unitRelation', { length: 32 }).nullable();
      collection.decimal('baseQty', { precision: 18, scale: 4 }).nullable();
      collection.string('auxUnit', { length: 32 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('stockDocs', (collection) => {
      for (const field of ['logisticsCompany', 'logisticsNo', 'sellerName', 'salespersonUserId']) {
        collection.dropField(field);
      }
    });

    await builder.alterCollection('stockDocLines', (collection) => {
      for (const field of ['unitRelation', 'baseQty', 'auxUnit']) {
        collection.dropField(field);
      }
    });
  },
});

export default migration;
