import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-080 一期第二片：更正申请表 `document_corrections`。
 *
 * 只新建这一张表；不建外键、不建数据库 CHECK。状态机（requested / approved /
 * rejected / returned / withdrawn）与「必填原因」都是服务端规则，不塞进约束。
 * `details` 是 text(JSON)：申请人手填的 [{ field, before, after }]，入库前经该单据类型
 * 的白名单与敏感字段裁剪（与 operation_logs 同一套），裁掉的只留 { field, changed: true }。
 * 三个索引照设计逐字落；时间带时区、精确到秒由写入端负责。`down` 只删这张表。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611260043_document_corrections',
  async up({ builder }) {
    await builder.createCollection('documentCorrections', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('docType', { length: 64 }).nullable();
      collection.string('docId', { length: 64 }).nullable();
      collection.string('docNo', { length: 64 }).nullable();
      collection.text('reason').notNull();
      collection.text('details').notNull();
      collection.string('status', { length: 16 }).notNull();
      collection.string('approvalId', { length: 64 }).nullable();
      collection.string('requestedByUserId', { length: 64 }).notNull();
      collection.string('requestId', { length: 64 }).notNull();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('decidedAt').nullable();
      collection.primary('id', { name: 'pk_document_corrections' });
      collection.index(['docType', 'docId', 'createdAt'], {
        name: 'ix_document_corrections_doc',
      });
      collection.index(['status', 'createdAt'], {
        name: 'ix_document_corrections_status_at',
      });
      collection.index(['requestedByUserId', 'createdAt'], {
        name: 'ix_document_corrections_requester_at',
      });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('documentCorrections');
  },
});

export default migration;
