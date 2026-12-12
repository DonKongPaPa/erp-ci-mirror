import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 复刻补齐（采购与库存流水线，R-071 条目 10 / R-015）：供应商报价表 `supplier_quotations`。
 *
 * 只新建这一张表；不建外键、不建数据库 CHECK。供应商 / 物品引用有效性、价格与有效期
 * 规则都由服务端规则判定（QUOTATION_* 规则码）。索引按设计逐字落：报价编号唯一，
 * 数据导入稳定键上普通索引加部分唯一（幂等靠它），供应商 + 报价日期、物品 + 供应商
 * 两个组合索引。`sourceKey` 的部分唯一要用原生 SQL 带 WHERE 子句，集合构建器不收。
 * `down` 只删这张表；授权种子与登记清单不归本迁移清。
 *
 * 号段：本片原按当时最大 `202612010050` 顺延取 51，与并行的
 * `202612010051_sales_order_sales_party`（#718）撞号，改为 52（当时 52 未被占）。
 * 设计里的占位号 `202611300012` 写于当时最大号 010，若再撞号则只改本片号。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010052_supplier_quotations',
  async up({ builder, connection }) {
    await builder.createCollection('supplierQuotations', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('quotationNo', { length: 32 }).notNull();
      collection.string('sourceKey', { length: 64 }).nullable();
      collection.string('supplierId', { length: 64 }).notNull();
      collection.string('itemId', { length: 64 }).notNull();
      collection.string('quoteMethod', { length: 16 }).notNull().defaultTo('standard');
      collection.date('quoteDate').notNull();
      collection.date('validFrom').nullable();
      collection.date('validUntil').nullable();
      collection.decimal('taxIncludedPrice', { precision: 18, scale: 4 }).notNull();
      collection.string('remark', { length: 500 }).notNull().defaultTo('');
      collection.string('status', { length: 16 }).notNull().defaultTo('active');
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_supplier_quotations' });
      collection.unique('quotationNo', { name: 'uq_supplier_quotations_no' });
    });
    const knex = await connection.client<{
      raw(sql: string, bindings?: unknown[]): Promise<unknown>;
    }>();
    await knex.raw(
      'create index ix_supplier_quotations_supplier on ?? (??, ??)',
      ['supplier_quotations', 'supplier_id', 'quote_date'],
    );
    await knex.raw(
      'create index ix_supplier_quotations_item on ?? (??, ??)',
      ['supplier_quotations', 'item_id', 'supplier_id'],
    );
    await knex.raw(
      'create index ix_supplier_quotations_source_key on ?? (??)',
      ['supplier_quotations', 'source_key'],
    );
    await knex.raw(
      'create unique index uq_supplier_quotations_source_key on ?? (??) where ?? is not null',
      ['supplier_quotations', 'source_key', 'source_key'],
    );
  },
  async down({ builder }) {
    await builder.dropCollection('supplierQuotations');
  },
});

export default migration;
