import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 复刻补齐 第 6 条（R-023）：报工记录补工作中心、设备与质检状态三列。
 * 三列都可空、不回填；质检状态是可导入字段，端点不接受手工写入，
 * 与 IPQC 结果的联动规则未查到，本片不自动改写。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300013_add_work_report_fields',
  async up({ builder }) {
    await builder.alterCollection('workReports', (collection) => {
      collection.string('workCenterId', { length: 64 }).nullable();
      collection.string('equipment', { length: 64 }).nullable();
      collection.string('inspectionStatus', { length: 16 }).nullable();
      collection.index('workCenterId', { name: 'ix_work_reports_work_center' });
    });
  },
  async down({ builder }) {
    await builder.alterCollection('workReports', (collection) => {
      collection.dropIndex('ix_work_reports_work_center');
    });
    await builder.alterCollection('workReports', (collection) => {
      collection.dropField('workCenterId');
      collection.dropField('equipment');
      collection.dropField('inspectionStatus');
    });
  },
});

export default migration;
