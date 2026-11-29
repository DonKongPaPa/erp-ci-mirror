import { defineMigration, type MigrationDefinition } from '@nocobase/db';
import type { Knex } from 'knex';

/**
 * R-067 第一片「工艺文件」：一行一版本的文件表 + 只追加的变更记录表。
 *
 * 文件内容不进这两张表，复用 R-008/R-021 的 docFiles 附件层，按
 * ownerType='processDocument'、ownerId=版本行 id 绑定。两张表都不建外键、
 * 不建数据库 CHECK；时间戳带时区、精确到秒。
 *
 * 唯一索引钉住 (itemId, docKey, version)：版本由服务端按 docKey 推导，
 * 同一份文件同一版本只能有一行。down 先清掉本片绑定出去的附件行，
 * 再删两张表；其它 ownerType 的附件一行不碰。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611260034_process_documents',
  async up({ builder }) {
    await builder.createCollection('processDocuments', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('itemId', { length: 64 }).notNull();
      collection.string('docKey', { length: 64 }).notNull();
      collection.string('category', { length: 16 }).notNull();
      collection.string('name', { length: 255 }).notNull();
      collection.integer('version').notNull();
      collection.string('description', { length: 500 }).nullable();
      collection.string('status', { length: 16 }).notNull().defaultTo('active');
      collection.string('uploaderId', { length: 64 }).notNull();
      collection.datetimeTz('createdAt').notNull();
      collection.primary('id', { name: 'pk_process_documents' });
      collection.unique(['itemId', 'docKey', 'version'], {
        name: 'uq_process_documents_item_key_version',
      });
      collection.index(['itemId', 'category', 'status'], {
        name: 'ix_process_documents_item_category_status',
      });
      collection.index(['docKey', 'version'], {
        name: 'ix_process_documents_key_version',
      });
    });
    await builder.createCollection('processDocumentChanges', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('processDocumentId', { length: 64 }).notNull();
      collection.integer('fromVersion').nullable();
      collection.integer('toVersion').notNull();
      collection.string('reason', { length: 1000 }).notNull();
      collection.string('actorId', { length: 64 }).notNull();
      collection.datetimeTz('at').notNull();
      collection.text('recipients').notNull();
      collection.primary('id', { name: 'pk_process_document_changes' });
      collection.index(['processDocumentId', 'at'], {
        name: 'ix_process_doc_changes_doc_at',
      });
    });
  },
  async down({ builder, connection }) {
    const knex = await connection.client<Knex>();
    await knex('doc_files').where({ owner_type: 'processDocument' }).delete();
    await builder.dropCollection('processDocumentChanges');
    await builder.dropCollection('processDocuments');
  },
});

export default migration;
