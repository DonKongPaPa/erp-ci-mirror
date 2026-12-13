import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R019-06（2026-12-13 用户答「做（默认）」）：物料「设为隐藏」。
 *
 * 隐藏 = 列表与选择器里默认不出现；停用 = 禁止新引用，两件事互相独立。
 * 只给 items 加一列非空、默认 false 的布尔列：存量行与导入器建出的行都不隐藏，
 * 不回填、不改既有列。`down` 只删这一列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612130003_add_item_hidden',
  async up({ builder }) {
    await builder.alterCollection('items', (collection) => {
      collection.boolean('hidden').notNull().defaultTo(false);
    });
  },
  async down({ builder }) {
    await builder.alterCollection('items', (collection) => {
      collection.dropField('hidden');
    });
  },
});

export default migration;
