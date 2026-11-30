import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-008 S2a 迁移 B：单据附件表记下自己在哪个盘。
 *
 * 非空、默认 local：加列时存量行按默认值回填，读内容因此能按行上的 disk 选盘，
 * 换盘时旧文件仍读得到。down 只删列，不碰盘上的对象。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300007_doc_files_disk',
  async up({ builder }) {
    await builder.alterCollection('docFiles', (collection) => {
      collection.string('disk', { length: 32 }).notNull().defaultTo('local');
    });
  },
  async down({ builder }) {
    await builder.dropField('docFiles', 'disk');
  },
});

export default migration;
