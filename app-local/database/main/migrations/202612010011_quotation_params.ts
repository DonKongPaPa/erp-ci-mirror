import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-022 复刻补齐第 7 条：报价参数表 `quotation_params`。
 *
 * 两条新迁移（编号按并入时主线最大号顺延：011 / 012）。只新建这一张表；
 * 不建外键、不建数据库 CHECK：最小 / 最大值的大小关系由服务层判定，输入方式
 * 的取值由服务层按 `manual` / `auto` 收口。`name` 唯一，建成后不可重名。
 * `createdById` 是审计列，任何读响应都不回。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010011_quotation_params',
  async up({ builder }) {
    await builder.createCollection('quotationParams', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('name', { length: 128 }).notNull();
      collection.string('unit', { length: 32 }).notNull();
      collection.string('inputMode', { length: 16 }).notNull().defaultTo('manual');
      collection.decimal('minValue', { precision: 18, scale: 4 }).nullable();
      collection.decimal('maxValue', { precision: 18, scale: 4 }).nullable();
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_quotation_params' });
      collection.unique(['name'], { name: 'uq_quotation_params_name' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('quotationParams');
  },
});

export default migration;
