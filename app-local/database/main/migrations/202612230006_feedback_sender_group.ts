import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-001 S4：`fqcMessages` 加可空列 `senderGroupId`（群内标识）。
 *
 * 与原文七列同样「录入后不可改」：只建不改；默认可空，历史行不回填；
 * 原文七列与本片之前的其余列原样保留。`down` 把这一列删干净。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612230006_feedback_sender_group',
  async up({ builder }) {
    await builder.alterCollection('fqcMessages', (collection) => {
      collection.string('senderGroupId', { length: 128 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('fqcMessages', (collection) => {
      collection.dropField('senderGroupId');
    });
  },
});

export default migration;
