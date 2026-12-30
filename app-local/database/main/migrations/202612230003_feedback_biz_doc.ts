import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-026 第二片（R026-02）：反馈单加业务单据类型与业务单号。
 *
 * `fqcMessages` 加两列，都可空、都不建索引（量小，列表搜索用模糊匹配）：
 * - `bizDocType` string(32)：`sales_order` / `purchase_order` / `receivable_recon` /
 *   `sales_return` / `other`，校验在接口 schema 里；库里只存码。
 * - `bizDocNo` string(64)：业务单号文本，去首尾空格后最多 64 字。
 *
 * 存量行的两列留空，不回填。down 把两列删干净。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612230003_feedback_biz_doc',
  async up({ builder }) {
    await builder.alterCollection('fqcMessages', (collection) => {
      collection.string('bizDocType', { length: 32 }).nullable();
      collection.string('bizDocNo', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('fqcMessages', (collection) => {
      collection.dropField('bizDocType');
      collection.dropField('bizDocNo');
    });
  },
});

export default migration;
