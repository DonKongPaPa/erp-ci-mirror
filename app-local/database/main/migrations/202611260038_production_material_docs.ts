import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-020 复刻波 3 加片三：按工单领料、退料与完工入库落的四张表。
 *
 * 只建自己的四张表，并给 stock_docs / stock_doc_lines 加可空回链列；
 * 不改八种原因枚举、现存量、流水与既有过账算法。不建外键、不建数据库 CHECK，
 * 校验都在服务层。时间戳带时区、精确到秒；数量 decimal(18,4)。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611260038_production_material_docs',
  async up({ builder }) {
    await builder.createCollection('productionIssueDocs', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('docNo', { length: 32 }).notNull();
      collection.string('workOrderId', { length: 64 }).notNull();
      collection.date('issueDate').notNull();
      collection.string('warehouseId', { length: 64 }).notNull();
      collection.string('status', { length: 16 }).notNull().defaultTo('draft');
      collection.string('remark', { length: 1000 }).notNull().defaultTo('');
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt', { precision: 0 }).notNull();
      collection.datetimeTz('updatedAt', { precision: 0 }).notNull();
      collection.primary('id', { name: 'pk_production_issue_docs' });
      collection.unique('docNo', { name: 'uq_production_issue_docs_doc_no' });
      collection.index('workOrderId', { name: 'ix_production_issue_docs_wo' });
    });

    await builder.createCollection('productionIssueLines', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('issueId', { length: 64 }).notNull();
      collection.string('itemId', { length: 64 }).notNull();
      collection.decimal('plannedQty', { precision: 18, scale: 4 }).notNull();
      collection.decimal('qty', { precision: 18, scale: 4 }).notNull();
      collection.string('bomNodeId', { length: 64 }).nullable();
      collection.string('warehouseId', { length: 64 }).nullable();
      collection.string('batchNo', { length: 32 }).nullable();
      collection.boolean('overIssued').notNull().defaultTo(false);
      collection.string('note', { length: 500 }).nullable();
      collection.primary('id', { name: 'pk_production_issue_lines' });
      collection.index('issueId', { name: 'ix_production_issue_lines_issue' });
    });

    await builder.createCollection('materialReturnDocs', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('docNo', { length: 32 }).notNull();
      collection.string('workOrderId', { length: 64 }).notNull();
      collection.date('returnDate').notNull();
      collection.string('warehouseId', { length: 64 }).notNull();
      collection.string('status', { length: 16 }).notNull().defaultTo('draft');
      collection.string('remark', { length: 1000 }).notNull().defaultTo('');
      collection.string('createdById', { length: 64 }).notNull();
      collection.datetimeTz('createdAt', { precision: 0 }).notNull();
      collection.datetimeTz('updatedAt', { precision: 0 }).notNull();
      collection.primary('id', { name: 'pk_material_return_docs' });
      collection.unique('docNo', { name: 'uq_material_return_docs_doc_no' });
      collection.index('workOrderId', { name: 'ix_material_return_docs_wo' });
    });

    await builder.createCollection('materialReturnLines', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('returnId', { length: 64 }).notNull();
      collection.string('issueLineId', { length: 64 }).notNull();
      collection.string('itemId', { length: 64 }).notNull();
      collection.decimal('qty', { precision: 18, scale: 4 }).notNull();
      collection.string('note', { length: 500 }).nullable();
      collection.primary('id', { name: 'pk_material_return_lines' });
      collection.index('returnId', { name: 'ix_material_return_lines_return' });
      collection.index('issueLineId', { name: 'ix_material_return_lines_issue_line' });
    });

    await builder.alterCollection('stockDocs', (collection) => {
      collection.string('workOrderId', { length: 64 }).nullable();
      collection.string('productionIssueId', { length: 64 }).nullable();
      collection.string('materialReturnId', { length: 64 }).nullable();
    });

    await builder.alterCollection('stockDocLines', (collection) => {
      collection.string('issueLineId', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('stockDocLines', (collection) => {
      collection.dropField('issueLineId');
    });
    await builder.alterCollection('stockDocs', (collection) => {
      collection.dropField('workOrderId');
      collection.dropField('productionIssueId');
      collection.dropField('materialReturnId');
    });
    await builder.dropCollection('materialReturnLines');
    await builder.dropCollection('materialReturnDocs');
    await builder.dropCollection('productionIssueLines');
    await builder.dropCollection('productionIssueDocs');
  },
});

export default migration;
