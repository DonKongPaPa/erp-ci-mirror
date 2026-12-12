import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * RS-SET-025 / RS-SET-026：全局设置的键值表。
 *
 * 号段：`202612010053` 已由 sales-goals (#756) 先合入主线，本片顺延取 54。表形状沿用
 * R-072 第三批 RS-SET-019 对 `appSettings` 的设计（code 主键、value json、
 * updatedById、updatedAt），本片只建表、不预置行：提醒天数走代码默认值，
 * 通知规则初始为空。没有外键与数据库 CHECK，取值在服务端校验。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010054_app_settings',
  async up({ builder }) {
    await builder.createCollection('appSettings', (collection) => {
      collection.string('code', { length: 64 }).notNull();
      collection.json('value').notNull();
      collection.string('updatedById', { length: 64 }).nullable();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('code', { name: 'pk_app_settings' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('appSettings');
  },
});

export default migration;
