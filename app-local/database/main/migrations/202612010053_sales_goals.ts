import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-086 第 8 条（销售第 8 条五项）：销售目标与流程三张表。
 *
 * 三张表一次迁移建成：
 * - salesFlowStages 销售流程阶段（最多 15 阶段由服务端规则判定，不写库级 CHECK）；
 * - salesTargets 员工业绩目标，唯一键 (userId, period, periodKey)，重复期间被拒；
 * - salesTargetProgress 目标完成情况，由既有销售收入 / 订单汇总，不另录。
 *
 * 不建外键；人员、客户等引用有效性由服务端判定。员工只回 { userId, name }，
 * 不回邮箱手机号。金额 decimal(18,2)，数量 decimal(18,4)。
 * `down` 只删这三张表；授权种子与登记清单不归本迁移清。
 *
 * 号段：并入时当前最大迁移 202612010052，本片顺延取 53。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010053_sales_goals',
  async up({ builder }) {
    await builder.createCollection('salesFlowStages', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('code', { length: 32 }).notNull();
      collection.string('name', { length: 64 }).notNull();
      collection.integer('sort').notNull().defaultTo(0);
      collection.string('status', { length: 16 }).notNull().defaultTo('active');
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_sales_flow_stages' });
      collection.unique('code', { name: 'uq_sales_flow_stages_code' });
    });

    await builder.createCollection('salesTargets', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('userId', { length: 64 }).notNull();
      collection.string('period', { length: 8 }).notNull();
      collection.string('periodKey', { length: 16 }).notNull();
      collection.decimal('targetAmount', { precision: 18, scale: 2 }).notNull();
      collection.decimal('targetQty', { precision: 18, scale: 4 }).notNull().defaultTo(0);
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_sales_targets' });
      collection.unique(['userId', 'period', 'periodKey'], { name: 'uq_sales_targets_period' });
    });

    await builder.createCollection('salesTargetProgress', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('targetId', { length: 64 }).notNull();
      collection.string('periodKey', { length: 16 }).notNull();
      collection.decimal('actualAmount', { precision: 18, scale: 2 }).notNull().defaultTo(0);
      collection.decimal('actualQty', { precision: 18, scale: 4 }).notNull().defaultTo(0);
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_sales_target_progress' });
      collection.unique(['targetId', 'periodKey'], { name: 'uq_sales_target_progress_period' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('salesTargetProgress');
    await builder.dropCollection('salesTargets');
    await builder.dropCollection('salesFlowStages');
  },
});

export default migration;
