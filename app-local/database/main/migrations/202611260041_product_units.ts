import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-092 单台产品码：一台一码，一张新表。
 *
 * unitCode 全表唯一是「一台一码」的物理兜底；数量不落这张表，每次生成的件数
 * 由服务端在同一事务里按工单计划余额重查。班次只来自报工记录，客户与发货
 * 不建边（Q19 / Q64），所以这三列都不建。不建外键与 CHECK，规则在服务端。
 * 时间戳带时区、精确到秒。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611260041_product_units',
  async up({ builder }) {
    await builder.createCollection('productUnits', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('unitCode', { length: 64 }).notNull();
      collection.string('itemId', { length: 64 }).notNull();
      collection.string('workOrderId', { length: 64 }).notNull();
      collection.string('workOrderOperationId', { length: 64 }).nullable();
      collection.string('batchNo', { length: 64 }).nullable();
      collection.string('reportId', { length: 64 }).nullable();
      collection.datetimeTz('reportedAt', { precision: 0 }).nullable();
      collection.string('employeeUserId', { length: 64 }).nullable();
      collection.string('status', { length: 16 }).notNull().defaultTo('generated');
      collection.string('receiptStockDocId', { length: 64 }).nullable();
      collection.string('receiptLineId', { length: 64 }).nullable();
      collection.datetimeTz('receivedAt', { precision: 0 }).nullable();
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt', { precision: 0 }).notNull();
      collection.datetimeTz('updatedAt', { precision: 0 }).notNull();
      collection.primary('id', { name: 'pk_product_units' });
      collection.unique(['unitCode'], { name: 'uq_product_units_code' });
      collection.index(['workOrderId', 'status'], { name: 'ix_product_units_wo' });
      collection.index(['receiptStockDocId'], { name: 'ix_product_units_receipt' });
    });

    // 报工草稿不回写码；过账要找到草稿扫的码，只能在报工行上留一个可空关联列。
    // 不改已执行的 037，也不改报工的既有行为：没有这个可选键时列为 null。
    await builder.alterCollection('workReports', (collection) => {
      collection.string('productUnitCode', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.dropCollection('productUnits');
    await builder.alterCollection('workReports', (collection) => {
      collection.dropField('productUnitCode');
    });
  },
});

export default migration;
