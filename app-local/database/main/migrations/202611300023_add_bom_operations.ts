import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-019 复刻补齐 第 3 条：BOM 自带的工序区。
 *
 * 每道工序带自己的加工单价与附件，与 W3-1 的全局 `operations` 目录不是同一份数据；
 * `operationCode` / `name` 是快照，`sourceKey` 是旧系统导入稳定键。
 * 只建表、不建外键、不建 CHECK，校验都在服务层。
 * 设计原文写 011；并入主线时 014 已被 #622 的迁移档案表占用，020–022 预留给并行片，
 * 按任务书接编为 023（全仓各分支没有其它 023）。
 * `uq_bom_operations_source` 是部分唯一索引：sourceKey 为空的行不占位。
 * 附件不落本表列：与 `boms` 一致，走 `doc_files` 的 owner 绑定（ownerType `bom_operation`）。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300023_add_bom_operations',
  async up({ builder, connection }) {
    await builder.createCollection('bomOperations', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('bomId', { length: 64 }).notNull();
      collection.integer('stepNo').notNull();
      collection.string('operationId', { length: 64 }).nullable();
      collection.string('operationCode', { length: 64 }).notNull();
      collection.string('name', { length: 128 }).notNull();
      collection.decimal('unitWorkload', { precision: 18, scale: 4 }).nullable();
      collection.string('workCenterId', { length: 64 }).nullable();
      collection.string('ownerUserId', { length: 64 }).nullable();
      collection.decimal('unitPrice', { precision: 18, scale: 2 }).nullable();
      collection.string('note', { length: 500 }).nullable();
      collection.string('sourceKey', { length: 64 }).nullable();
      collection.datetimeTz('createdAt', { precision: 0 }).notNull();
      collection.datetimeTz('updatedAt', { precision: 0 }).notNull();
      collection.primary('id', { name: 'pk_bom_operations' });
      collection.unique(['bomId', 'stepNo'], { name: 'uq_bom_operations_step' });
      collection.index(['bomId'], { name: 'ix_bom_operations_bom' });
    });

    // predicate 里的绑定参数 Postgres 不接受；部分唯一索引用字面量写死条件。
    const knex = await connection.client<{
      raw(sql: string, bindings?: unknown[]): Promise<unknown>;
    }>();
    await knex.raw(
      `create unique index uq_bom_operations_source on ?? (??, ??) where ?? is not null`,
      ['bom_operations', 'bom_id', 'source_key', 'source_key'],
    );
  },
  async down({ builder, connection }) {
    const knex = await connection.client<{
      raw(sql: string, bindings?: unknown[]): Promise<unknown>;
    }>();
    await knex.raw('drop index if exists uq_bom_operations_source');
    await builder.dropCollection('bomOperations');
  },
});

export default migration;
