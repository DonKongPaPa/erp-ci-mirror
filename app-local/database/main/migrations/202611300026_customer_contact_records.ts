import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 复刻补齐（客户经营与销售 第 3 条）：联系记录表 `customer_contact_records`。
 *
 * 只新建这一张表；不建外键、不建数据库 CHECK。内容非空 / 超长、沟通方式字典在用值
 * 都由服务端规则判定。索引按设计逐字落：客户 + 联系时间倒序 —— 倒序要用原生 SQL
 * 建，集合构建器的 order 选项在物理索引上不生效（本项目踩过）。
 * `down` 只删这张表；第 1 条加在 customers 上的 lastContactAt 列不归本迁移清。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300026_customer_contact_records',
  async up({ builder, connection }) {
    await builder.createCollection('customerContactRecords', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('customerId', { length: 64 }).notNull();
      collection.datetimeTz('contactAt').notNull();
      collection.datetimeTz('nextContactAt').nullable();
      collection.string('methodCode', { length: 32 }).nullable();
      collection.string('contactPerson', { length: 128 }).nullable();
      collection.string('content', { length: 2000 }).notNull();
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_customer_contact_records' });
    });
    const knex = await connection.client<{
      raw(sql: string, bindings?: unknown[]): Promise<unknown>;
    }>();
    await knex.raw(
      'create index ix_customer_contact_records_customer_time on ?? (??, ?? desc)',
      ['customer_contact_records', 'customer_id', 'contact_at'],
    );
  },
  async down({ builder }) {
    await builder.dropCollection('customerContactRecords');
  },
});

export default migration;
