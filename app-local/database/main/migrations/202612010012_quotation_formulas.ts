import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-022 复刻补齐第 7 条：报价公式表 `quotation_formulas`。
 *
 * 只新建这一张表；不建外键、不建数据库 CHECK。`expression` 是 json 列，存
 * 公式编辑器的只读预览文本（本片不做可执行的公式引擎）；`resultCode` /
 * `decimalPlaces` 的取值旧系统没拍到，只建结构不录值，服务层只挡长度与必填。
 * 附件走 `doc_files`，`ownerType = quotation_formula`。
 * `down` 只删这张表。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010012_quotation_formulas',
  async up({ builder }) {
    await builder.createCollection('quotationFormulas', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('name', { length: 128 }).notNull();
      collection.string('itemId', { length: 64 }).nullable();
      collection.string('resultCode', { length: 32 }).notNull();
      collection.string('decimalPlaces', { length: 8 }).notNull();
      collection.json('expression').nullable();
      collection.string('remark', { length: 1000 }).nullable();
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_quotation_formulas' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('quotationFormulas');
  },
});

export default migration;
