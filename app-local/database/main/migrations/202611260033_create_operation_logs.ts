import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-079 底座：只追加的操作记录表 `operation_logs`，不动任何已有表。
 *
 * 列、主键与三个索引逐字取自 R-079.md「数据模型」；时间列统一 datetimeTz，
 * 精确到秒由写入端负责。`changeSummary` / `reason` 用 text，不建数据库 CHECK：
 * 「作废 / 撤回 / 更正必须填原因」在 recordOperation 助手里判定，规则码
 * `OPLOG_REASON_REQUIRED`，不把业务规则塞进约束。
 *
 * 不建外键：写入对象可能是任何业务单据，关联按标识读（与项目其他表一致）。
 * `down` 只删这一张表，索引与主键随表一起消失。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611260033_create_operation_logs',
  async up({ builder }) {
    await builder.createCollection('operationLogs', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.datetimeTz('at').notNull();
      collection.string('actorId', { length: 64 }).notNull();
      collection.string('actorName', { length: 128 }).notNull();
      collection.string('docType', { length: 64 }).notNull();
      collection.string('docId', { length: 64 }).nullable();
      collection.string('docNo', { length: 128 }).nullable();
      collection.string('action', { length: 64 }).notNull();
      collection.text('changeSummary').nullable();
      collection.text('reason').nullable();
      collection.string('requestId', { length: 64 }).notNull();
      collection.primary('id', { name: 'pk_operation_logs' });
      collection.index(['actorId', 'at'], {
        name: 'ix_operation_logs_actor_at',
      });
      collection.index(['docType', 'docId', 'at'], {
        name: 'ix_operation_logs_doc',
      });
      collection.index(['action', 'at'], {
        name: 'ix_operation_logs_action_at',
      });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('operationLogs');
  },
});

export default migration;
