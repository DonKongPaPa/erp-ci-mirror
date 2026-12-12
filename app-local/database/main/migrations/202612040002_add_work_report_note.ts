import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * RS-MFG-013：报工记录补备注一列。设备列已在 `202611300013` 建过
 * （`equipment` string(64) 可空），本迁移只补缺的 `note`，两个字段都可空、不回填；
 * 良品率仍然读时算，不落库。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612040002_add_work_report_note',
  async up({ builder }) {
    await builder.alterCollection('workReports', (collection) => {
      collection.string('note', { length: 500 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('workReports', (collection) => {
      collection.dropField('note');
    });
  },
});

export default migration;
