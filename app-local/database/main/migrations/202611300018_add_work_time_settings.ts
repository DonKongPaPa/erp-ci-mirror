import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 复刻补齐 第 4 条（R-023）：轻MES「工作时间」设置。
 * 旧系统只给出「工作日 / 工作时间」两个自定义控件的列名，完整字段没查到；
 * 这里按列名存最小可编辑文本，不接班次流转、不计算工时。`code` 供导入幂等。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300018_add_work_time_settings',
  async up({ builder }) {
    await builder.createCollection('workTimeSettings', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('code', { length: 64 }).notNull();
      collection.string('workdays', { length: 128 }).nullable();
      collection.string('workTime', { length: 256 }).nullable();
      collection.boolean('active').notNull().defaultTo(true);
      collection.datetimeTz('createdAt', { precision: 0 }).notNull();
      collection.datetimeTz('updatedAt', { precision: 0 }).notNull();
      collection.primary('id', { name: 'pk_work_time_settings' });
      collection.unique('code', { name: 'uq_work_time_settings_code' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('workTimeSettings');
  },
});

export default migration;
