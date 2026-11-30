import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-008 S4 迁移 A 的列部分：反馈附件表记下内容什么时候被清除。
 *
 * 可空：空表示内容还在；清内容时由清理任务写时间，文件行本身不删。
 * 另一片（S2b）负责复合索引，本片不碰。down 只删列，不恢复盘上的内容。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300009_fqc_feedback_files_purged',
  async up({ builder }) {
    await builder.alterCollection('fqcFeedbackFiles', (collection) => {
      collection.datetime('purgedAt').nullable();
    });
  },
  async down({ builder }) {
    await builder.dropField('fqcFeedbackFiles', 'purgedAt');
  },
});

export default migration;
