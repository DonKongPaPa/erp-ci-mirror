import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-135 第一片：报价明细允许「待定」——item_id 改为可空，新增 pending_item_name。
 *
 * 一行要么有 item_id、要么有 pending_item_name，由服务层校验，不建数据库 CHECK
 * （沿用本库做法）。不建索引、不回填存量行；pending_item_name 是文本、可空、最长 100 字。
 * down 先删新增列，再把 item_id 收回非空（若库里已有待定行，回滚会失败，按设计不可逆）。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612210001_quotation_pending_item',
  async up({ builder }) {
    await builder.alterCollection('quotationLines', (collection) => {
      collection.alterField('itemId', { type: 'string', length: 64, nullable: true });
      collection.string('pendingItemName', { length: 100 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('quotationLines', (collection) => {
      collection.dropField('pendingItemName');
      collection.alterField('itemId', { type: 'string', length: 64, nullable: false });
    });
  },
});

export default migration;
