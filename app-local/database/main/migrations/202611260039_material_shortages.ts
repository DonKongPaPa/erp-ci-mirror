import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-019 复刻波 3 加片二（W3-5）：缺料查询单、上表成品行、下表计算行三张表，
 * 并给请购单头加回链列与索引。
 *
 * 设计小结写「两张新表」，但数据模型逐列列了三张表、验收也要求三张表的列逐项钉住；
 * 这里按逐列定义建三张表，并把这处措辞矛盾写进交付。占位 039；不动任何已执行迁移。
 * 数量 decimal(18,4)、时间戳带时区精确到秒；不建外键、不建 CHECK，校验全在服务层。
 * down 先删三张表，再删请购单的列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611260039_material_shortages',
  async up({ builder }) {
    await builder.createCollection('materialShortageQueries', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('docNo', { length: 32 }).notNull();
      collection.date('queryDate').notNull();
      collection.string('status', { length: 16 }).notNull().defaultTo('draft');
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt', { precision: 0 }).notNull();
      collection.datetimeTz('updatedAt', { precision: 0 }).notNull();
      collection.primary('id', { name: 'pk_material_shortage_queries' });
      collection.unique(['docNo'], { name: 'uq_material_shortage_queries_doc_no' });
      collection.index(['queryDate'], { name: 'ix_shortage_queries_date' });
      collection.index(['status'], { name: 'ix_shortage_queries_status' });
    });

    await builder.createCollection('materialShortageProducts', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('queryId', { length: 64 }).notNull();
      collection.string('productId', { length: 64 }).notNull();
      collection.decimal('sets', { precision: 18, scale: 4 }).notNull();
      collection.string('lockedBomId', { length: 64 }).notNull();
      collection.string('lockedBomVersion', { length: 16 }).notNull();
      collection.primary('id', { name: 'pk_material_shortage_products' });
      collection.index(['queryId'], { name: 'ix_shortage_products_query' });
    });

    await builder.createCollection('materialShortageLines', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('queryId', { length: 64 }).notNull();
      collection.string('productRowId', { length: 64 }).notNull();
      collection.string('itemId', { length: 64 }).notNull();
      collection.decimal('demandQty', { precision: 18, scale: 4 }).notNull();
      collection.decimal('onHandQty', { precision: 18, scale: 4 }).notNull();
      collection.decimal('shortageQty', { precision: 18, scale: 4 }).notNull();
      collection.boolean('selected').notNull().defaultTo(true);
      collection.string('purchaseRequestId', { length: 64 }).nullable();
      collection.primary('id', { name: 'pk_material_shortage_lines' });
      collection.index(['queryId'], { name: 'ix_shortage_lines_query' });
    });

    await builder.alterCollection('purchaseRequests', (collection) => {
      collection.string('shortageQueryId', { length: 64 }).nullable();
      collection.index('shortageQueryId', { name: 'ix_purchase_requests_shortage' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('materialShortageLines');
    await builder.dropCollection('materialShortageProducts');
    await builder.dropCollection('materialShortageQueries');
    await builder.alterCollection('purchaseRequests', (collection) => {
      collection.dropField('shortageQueryId');
    });
  },
});

export default migration;
