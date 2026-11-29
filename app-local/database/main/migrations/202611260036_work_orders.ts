import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-023 W3-3 内部生产单与生产工单：四张新表。
 *
 * 只建自己的表；不建外键、不建数据库 CHECK，规则在服务端。
 * 时间戳带时区、精确到秒；数量 decimal(18,4)。不建「上线单号」列（语义未查到）；
 * 工单不写任何库存占用字段（工单本身不占库存）。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611260036_work_orders',
  async up({ builder }) {
    await builder.createCollection('internalProductionOrders', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('docNo', { length: 64 }).notNull();
      collection.date('demandDate').nullable();
      collection.string('productionDepartmentId', { length: 64 }).notNull();
      collection.string('productionUserId', { length: 64 }).notNull();
      collection.string('salesOrderId', { length: 64 }).nullable();
      collection.string('status', { length: 16 }).notNull().defaultTo('draft');
      collection.string('remark', { length: 1000 }).notNull().defaultTo('');
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt', { precision: 0 }).notNull();
      collection.datetimeTz('updatedAt', { precision: 0 }).notNull();
      collection.primary('id', { name: 'pk_internal_prod_orders' });
      collection.unique(['docNo'], { name: 'uq_internal_prod_orders_doc_no' });
      collection.index(['status', 'demandDate'], { name: 'ix_internal_prod_orders_status' });
    });

    await builder.createCollection('internalProductionOrderLines', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('orderId', { length: 64 }).notNull();
      collection.string('section', { length: 16 }).notNull();
      collection.string('itemId', { length: 64 }).notNull();
      collection.string('bomId', { length: 64 }).nullable();
      collection.decimal('plannedQty', { precision: 18, scale: 4 }).notNull();
      collection.string('note', { length: 500 }).nullable();
      collection.primary('id', { name: 'pk_internal_prod_lines' });
      collection.index(['orderId', 'section'], { name: 'ix_internal_prod_lines_order' });
    });

    await builder.createCollection('workOrders', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('docNo', { length: 64 }).notNull();
      collection.string('salesOrderId', { length: 64 }).nullable();
      collection.string('internalProductionOrderId', { length: 64 }).nullable();
      collection.string('productId', { length: 64 }).notNull();
      collection.date('demandDate').nullable();
      collection.decimal('planQty', { precision: 18, scale: 4 }).notNull();
      collection.string('lockedBomId', { length: 64 }).notNull();
      collection.string('lockedBomVersion', { length: 16 }).notNull();
      collection.string('priority', { length: 32 }).nullable();
      collection.string('status', { length: 16 }).notNull().defaultTo('issued');
      collection.string('remark', { length: 1000 }).notNull().defaultTo('');
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt', { precision: 0 }).notNull();
      collection.datetimeTz('updatedAt', { precision: 0 }).notNull();
      collection.primary('id', { name: 'pk_work_orders' });
      collection.unique(['docNo'], { name: 'uq_work_orders_doc_no' });
      collection.index(['status', 'createdAt'], { name: 'ix_work_orders_status' });
      collection.index(['salesOrderId'], { name: 'ix_work_orders_sales' });
    });

    await builder.createCollection('workOrderOperations', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('workOrderId', { length: 64 }).notNull();
      collection.string('operationId', { length: 64 }).notNull();
      collection.integer('stepNo').notNull();
      collection.decimal('planQty', { precision: 18, scale: 4 }).notNull();
      collection.decimal('goodQty', { precision: 18, scale: 4 }).notNull().defaultTo(0);
      collection.decimal('badQty', { precision: 18, scale: 4 }).notNull().defaultTo(0);
      collection.integer('reopenCount').notNull().defaultTo(0);
      collection.string('status', { length: 16 }).notNull().defaultTo('issued');
      collection.primary('id', { name: 'pk_work_order_ops' });
      collection.unique(['workOrderId', 'operationId'], { name: 'uq_work_order_ops' });
      collection.index(['workOrderId', 'stepNo'], { name: 'ix_work_order_ops_wo' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('workOrderOperations');
    await builder.dropCollection('workOrders');
    await builder.dropCollection('internalProductionOrderLines');
    await builder.dropCollection('internalProductionOrders');
  },
});

export default migration;
