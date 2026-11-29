import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-023 W3-4 报工：workReports 一张表。
 *
 * 一段一记录，跨班次就是多条；良品率不落库（读时算）。不建外键与 CHECK；
 * 报工不撤销、不改数，所以没有 deletedAt / voidedAt 之类列。
 * 时间戳带时区、精确到秒；数量 decimal(18,4)。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611260037_work_reports',
  async up({ builder }) {
    await builder.createCollection('workReports', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('docNo', { length: 64 }).notNull();
      collection.string('workOrderId', { length: 64 }).notNull();
      collection.string('workOrderOperationId', { length: 64 }).notNull();
      collection.string('shiftId', { length: 32 }).notNull();
      collection.string('employeeUserId', { length: 64 }).notNull();
      collection.decimal('goodQty', { precision: 18, scale: 4 }).notNull();
      collection.decimal('badQty', { precision: 18, scale: 4 }).notNull();
      collection.string('defectItemId', { length: 64 }).nullable();
      collection.boolean('simultaneousComplete').notNull().defaultTo(false);
      collection.string('status', { length: 16 }).notNull().defaultTo('draft');
      collection.datetimeTz('reportedAt', { precision: 0 }).notNull();
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt', { precision: 0 }).notNull();
      collection.datetimeTz('updatedAt', { precision: 0 }).notNull();
      collection.primary('id', { name: 'pk_work_reports' });
      collection.unique(['docNo'], { name: 'uq_work_reports_doc_no' });
      collection.index(['workOrderOperationId', 'reportedAt'], {
        name: 'ix_work_reports_wo_op',
      });
      collection.index(['shiftId', 'reportedAt'], { name: 'ix_work_reports_shift' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('workReports');
  },
});

export default migration;
