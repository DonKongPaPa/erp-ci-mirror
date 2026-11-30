import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-008 S2b：迁移 A 的索引部分。
 *
 * 每人未挂单上限按 `(ownerId, feedbackId)` 现查现算；清理任务按
 * `(feedbackId, createdAt)` 找未挂单候选。两个索引在 S2b 先上，
 * `purgedAt` 列属于 S4，不在这里。down 只撤这两个索引。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300008_fqc_feedback_files_indexes',
  async up({ builder }) {
    await builder.alterCollection('fqcFeedbackFiles', (collection) => {
      collection.index(['ownerId', 'feedbackId'], {
        name: 'ix_fqc_feedback_files_owner_feedback',
      });
      collection.index(['feedbackId', 'createdAt'], {
        name: 'ix_fqc_feedback_files_feedback_created',
      });
    });
  },
  async down({ builder }) {
    await builder.alterCollection('fqcFeedbackFiles', (collection) => {
      collection.dropIndex('ix_fqc_feedback_files_owner_feedback');
      collection.dropIndex('ix_fqc_feedback_files_feedback_created');
    });
  },
});

export default migration;
