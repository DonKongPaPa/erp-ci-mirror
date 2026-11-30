import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-065 复刻补齐（第二批）：应收 / 应付对账单的快照行补旧系统明细的列。
 * 只加可空列，不回填；迁移前建的快照行新列是 null，页面显示「—」。
 * 新列在建快照时从来源出入库单与物品主档复制，之后上游再改不回填（与波 2 同一口径）。
 */
const COLUMNS = [
  'warehouseId', 'docDate', 'projectCode', 'baseUnitCode', 'baseQty', 'unitRelation',
  'batchNo', 'productionDate', 'expiryDate', 'taxAmount', 'taxExcludedPrice',
  'taxExcludedAmount', 'categoryCode', 'barcode', 'englishName', 'brand',
  'manufacturerModel', 'serialNo',
] as const;

const migration: MigrationDefinition = defineMigration({
  name: '202611300030_recon_snapshot_detail_columns',
  async up({ builder }) {
    await builder.alterCollection('reconSnapshotLines', (collection) => {
      collection.string('warehouseId', { length: 64 }).nullable();
      collection.date('docDate').nullable();
      collection.string('projectCode', { length: 32 }).nullable();
      collection.string('baseUnitCode', { length: 32 }).nullable();
      collection.decimal('baseQty', { precision: 18, scale: 4 }).nullable();
      collection.string('unitRelation', { length: 32 }).nullable();
      collection.string('batchNo', { length: 64 }).nullable();
      collection.date('productionDate').nullable();
      collection.date('expiryDate').nullable();
      collection.decimal('taxAmount', { precision: 18, scale: 2 }).nullable();
      collection.decimal('taxExcludedPrice', { precision: 18, scale: 4 }).nullable();
      collection.decimal('taxExcludedAmount', { precision: 18, scale: 2 }).nullable();
      collection.string('categoryCode', { length: 32 }).nullable();
      collection.string('barcode', { length: 64 }).nullable();
      collection.string('englishName', { length: 255 }).nullable();
      collection.string('brand', { length: 128 }).nullable();
      collection.string('manufacturerModel', { length: 128 }).nullable();
      collection.string('serialNo', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('reconSnapshotLines', (collection) => {
      for (const column of [...COLUMNS].reverse()) collection.dropField(column);
    });
  },
});

export default migration;
