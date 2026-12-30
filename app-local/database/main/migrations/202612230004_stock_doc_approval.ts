import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-119 第二片（R119-02）：手工新建的其他出库先审批后过账。
 *
 * `stockDocs` 加一列可空的 `approvalId`（指向 approvals.id），不加状态：
 * 审批中的单据仍是 draft，锁改与过账闸门按审批单状态判断。
 * 存量单据留空、不回填；系统生成的 other_out 也不写这一列。
 * down 把这一列删干净。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612230004_stock_doc_approval',
  async up({ builder }) {
    await builder.alterCollection('stockDocs', (collection) => {
      collection.string('approvalId', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('stockDocs', (collection) => {
      collection.dropField('approvalId');
    });
  },
});

export default migration;
