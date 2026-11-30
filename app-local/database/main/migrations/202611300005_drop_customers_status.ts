import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-096 第五片之二：旧适配层下线，客户不再需要「启用 / 停用」状态。
 *
 * 202611260043_partners_split 暂留在 customers 上的 status 列在这里物理删除；
 * suppliers.status 照旧（供应商准入用它）。旧表 partners 三张仍然冻结不删。
 *
 * 同一批还给两张档案表的 entityId 加唯一约束：一张档案表的同一实体只能有一条档案，
 * 否则指定 entityId 的并发建档案先读后写会写出两条、或撞另一侧的 id 得到 500。
 * drop 带 ifExists：迁移重跑不报错；down 用第一片相同的列定义把列加回来、撤掉两条约束。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300005_drop_customers_status',
  async up({ builder }) {
    await builder.dropField('customers', 'status', { ifExists: true });
    await builder.alterCollection('customers', (collection) => {
      collection.unique('entityId', { name: 'uq_customers_entity' });
    });
    await builder.alterCollection('suppliers', (collection) => {
      collection.unique('entityId', { name: 'uq_suppliers_entity' });
    });
  },
  async down({ builder }) {
    await builder.alterCollection('customers', (collection) => {
      collection.dropConstraint('uq_customers_entity');
      collection.string('status', { length: 16 }).notNull().defaultTo('active');
    });
    await builder.alterCollection('suppliers', (collection) => {
      collection.dropConstraint('uq_suppliers_entity');
    });
  },
});

export default migration;
