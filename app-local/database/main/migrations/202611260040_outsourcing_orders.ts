import { defineMigration, type MigrationDefinition } from '@nocobase/db';
import type { Knex } from 'knex';

/**
 * R-094 第一片：整单委外的三张表与 stockDocs 的回链列。
 *
 * 单头 + 加工成品明细 + 消耗原料明细；数量 decimal(18,4)、加工费 decimal(18,2)，
 * 时间列 datetimeTz、日期列 date（照 R-017/R-025）。不建外键、不建 CHECK，
 * 发料/回厂上限、状态机、供应商与仓库校验都在服务层守。
 * 八种出入库原因枚举与 R-020 过账算法不改：发料/回厂复用既有出入库单。
 *
 * stockDocs 加 outsourcingOrderId 与一条部分唯一索引：同一委外单只允许一张
 * reason=other_in 的回厂入库单（挡并发点完成）；出库单可以有多张，不受此索引约束。
 * 不回填、不改任何已执行的迁移。down 先删新表，再删索引与列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611260040_outsourcing_orders',
  async up({ builder, connection }) {
    await builder.createCollection('outsourcingOrders', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('docNo', { length: 64 }).notNull();
      collection.date('recordDate').notNull();
      collection.string('sourceWarehouseId', { length: 64 }).notNull();
      collection.string('targetWarehouseId', { length: 64 }).notNull();
      collection.string('partnerId', { length: 64 }).notNull();
      collection.decimal('processingFee', { precision: 18, scale: 2 }).nullable();
      collection.string('status', { length: 16 }).notNull().defaultTo('draft');
      collection.string('remark', { length: 1000 }).notNull().defaultTo('');
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_outsourcing_orders' });
      collection.unique('docNo', { name: 'uq_outsourcing_orders_doc_no' });
      collection.index(['status', 'recordDate'], {
        name: 'ix_outsourcing_orders_status',
      });
      collection.index('partnerId', { name: 'ix_outsourcing_orders_partner' });
    });

    await builder.createCollection('outsourcingProductLines', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('orderId', { length: 64 }).notNull();
      collection.string('itemId', { length: 64 }).notNull();
      collection.string('batchNo', { length: 64 }).notNull().defaultTo('');
      collection.date('productionDate').nullable();
      collection.date('expiryDate').nullable();
      collection.decimal('qty', { precision: 18, scale: 4 }).notNull();
      collection.string('note', { length: 500 }).nullable();
      collection.primary('id', { name: 'pk_outsource_product_lines' });
      collection.index('orderId', { name: 'ix_outsource_product_lines_order' });
    });

    await builder.createCollection('outsourcingMaterialLines', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('orderId', { length: 64 }).notNull();
      collection.string('itemId', { length: 64 }).notNull();
      collection.string('batchNo', { length: 64 }).notNull().defaultTo('');
      collection.date('productionDate').nullable();
      collection.date('expiryDate').nullable();
      collection.decimal('qty', { precision: 18, scale: 4 }).notNull();
      collection.string('note', { length: 500 }).nullable();
      collection.primary('id', { name: 'pk_outsource_material_lines' });
      collection.index('orderId', { name: 'ix_outsource_material_lines_order' });
    });

    await builder.alterCollection('stockDocs', (collection) => {
      collection.string('outsourcingOrderId', { length: 64 }).nullable();
    });
    // 部分唯一索引的谓词带等值条件；builder 的 predicate 会把值编译成参数，
    // DDL 里不允许 $1，所以这条索引用迁移事务连接的原生 SQL 建。
    const knex = await connection.client<Knex>();
    await knex.raw(
      `create unique index uq_stock_docs_outsource_receipt
         on stock_docs (outsourcing_order_id)
        where outsourcing_order_id is not null and reason = 'other_in'`,
    );
  },
  async down({ builder, connection }) {
    await builder.dropCollection('outsourcingMaterialLines');
    await builder.dropCollection('outsourcingProductLines');
    await builder.dropCollection('outsourcingOrders');
    const knex = await connection.client<Knex>();
    await knex.raw('drop index if exists uq_stock_docs_outsource_receipt');
    await builder.alterCollection('stockDocs', (collection) => {
      collection.dropField('outsourcingOrderId');
    });
  },
});

export default migration;
