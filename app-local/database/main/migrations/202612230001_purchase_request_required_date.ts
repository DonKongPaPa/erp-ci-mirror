import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-130 补记（需求日期与转单带交期）：请购单头加 `requiredDate`（日期，可空）。
 *
 * 迁移号 202612230001：写前查当前最大为 202612220006，在途还有 007、008，
 * 取大于当前最大号。只加一列、不修正任何存量行；不加索引。
 * `down` 删这一列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612230001_purchase_request_required_date',
  async up({ builder }) {
    await builder.alterCollection('purchaseRequests', (collection) => {
      collection.date('requiredDate').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('purchaseRequests', (collection) => {
      collection.dropField('requiredDate');
    });
  },
});

export default migration;
