import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R019-07：标签模板一张新表。只建表、不回填、不改既有表。
 *
 * 宽高只存毫米数，范围（10–300）在服务层校验；字段与顺序存 json 数组，
 * 字段键的合法性也在服务层校验。默认位用部分唯一索引约束「全表至多一条
 * is_default = true」，非默认行不受限制。不存图片、条码 / 二维码与打印记录。
 *
 * 部分索引的 WHERE 条件用字面量写死：编译器的 predicate 会把 true 变成绑定
 * 参数，Postgres 不允许在部分索引的 WHERE 里用参数（202611260031 踩过）。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612130004_create_label_templates',
  async up({ builder, connection }) {
    await builder.createCollection('labelTemplates', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('name', { length: 128 }).notNull();
      collection.decimal('widthMm', { precision: 6, scale: 1 }).notNull();
      collection.decimal('heightMm', { precision: 6, scale: 1 }).notNull();
      collection.json('fields').notNull();
      collection.string('fontSize', { length: 16 }).notNull().defaultTo('medium');
      collection.boolean('isDefault').notNull().defaultTo(false);
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt', { precision: 0 }).notNull();
      collection.datetimeTz('updatedAt', { precision: 0 }).notNull();
      collection.primary('id', { name: 'pk_label_templates' });
      collection.unique(['name'], { name: 'uq_label_templates_name' });
    });

    const knex = await connection.client<{
      raw(sql: string, bindings?: unknown[]): Promise<unknown>;
    }>();
    await knex.raw(
      `create unique index uq_label_templates_default on ?? (??) where ?? = true`,
      ['label_templates', 'is_default', 'is_default'],
    );
  },
  async down({ builder, connection }) {
    const knex = await connection.client<{
      raw(sql: string, bindings?: unknown[]): Promise<unknown>;
    }>();
    await knex.raw('drop index if exists uq_label_templates_default');
    await builder.dropCollection('labelTemplates');
  },
});

export default migration;
