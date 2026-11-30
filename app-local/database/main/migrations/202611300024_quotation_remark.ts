import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-022 复刻补齐第 6 条：报价单备注。
 *
 * 只加一列可空 `remark` string(1000)，不回填；表单与列表共用这一列。
 * `down` 只删这一列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300024_quotation_remark',
  async up({ builder }) {
    await builder.alterCollection('quotations', (collection) => {
      collection.string('remark', { length: 1000 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('quotations', (collection) => {
      collection.dropField('remark');
    });
  },
});

export default migration;
