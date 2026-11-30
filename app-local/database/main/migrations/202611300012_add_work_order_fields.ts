import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 复刻补齐 第 5 条（R-023）：生产工单补名称、计划起止时间、负责人与导入来源键。
 * 只加可空列、不回填；`sourceKey` 的唯一约束给旧系统工单按来源键幂等导入用。
 * 良品数 / 不良数 / 良品率 / 良品进度都是读时从工序汇总，不落库。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300012_add_work_order_fields',
  async up({ builder }) {
    await builder.alterCollection('workOrders', (collection) => {
      collection.string('name', { length: 128 }).nullable();
      collection.datetimeTz('plannedStartAt', { precision: 0 }).nullable();
      collection.datetimeTz('plannedEndAt', { precision: 0 }).nullable();
      collection.string('ownerUserId', { length: 64 }).nullable();
      collection.string('sourceKey', { length: 64 }).nullable();
      collection.unique('sourceKey', { name: 'uq_work_orders_source' });
    });
  },
  async down({ builder }) {
    await builder.alterCollection('workOrders', (collection) => {
      collection.dropConstraint('uq_work_orders_source');
    });
    await builder.alterCollection('workOrders', (collection) => {
      collection.dropField('name');
      collection.dropField('plannedStartAt');
      collection.dropField('plannedEndAt');
      collection.dropField('ownerUserId');
      collection.dropField('sourceKey');
    });
  },
});

export default migration;
