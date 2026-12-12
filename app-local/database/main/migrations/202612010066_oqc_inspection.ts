import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-117：OQC（出货检验）复用 IQC 已落地的两张检验表，不另起检验表。
 *
 * `inspectionOrders.scene` 已是 `string(16)`，`oqc` / `free` 都放得下，不用改列；
 * `sourceId` / `purchaseOrderId` 已可空，自由质检单直接写 null。
 * 本条只给销售出库单加一个可空回链列，仿 `fqcInspectionId`；不带该列的出库过账
 * 与既有 IQC / IPQC / FQC 路径逐字节不变。不建外键、不建 CHECK。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010066_oqc_inspection',
  async up({ builder }) {
    await builder.alterCollection('stockDocs', (collection) => {
      collection.string('oqcInspectionId', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('stockDocs', (collection) => {
      collection.dropField('oqcInspectionId');
    });
  },
});

export default migration;
