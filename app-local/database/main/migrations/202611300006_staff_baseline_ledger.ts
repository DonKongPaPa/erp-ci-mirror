import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R011-01：记录哪些人曾经被指派过基线角色 staff。
 *
 * 框架把 `authorizationPermissionSetAssignments` 的撤销做成硬删除，撤掉之后库里没有痕迹，
 * 于是 upgrade-r026 分不清「管理员撤掉的」和「从来没有过的存量账号」，重跑会把撤销加回来。
 * 这张账本只记「曾经有过」：有 staff 指派而没有账本行的才是待补的存量账号；有账本行而没有
 * 指派的按管理员撤销处理，不再加回。建人初始化器与升级命令都写它，失败不阻塞建人。
 *
 * 只建这一张表，不建外键、不建 CHECK；`down` 只删这张表。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300006_staff_baseline_ledger',
  async up({ builder }) {
    await builder.createCollection('staffBaselineLedger', (collection) => {
      collection.string('userId', { length: 64 }).notNull();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('userId', { name: 'pk_staff_baseline_ledger' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('staffBaselineLedger');
  },
});

export default migration;
