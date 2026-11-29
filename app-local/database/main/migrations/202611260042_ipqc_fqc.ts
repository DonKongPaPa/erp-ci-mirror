import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-070 复刻波 3 加片二：IPQC 挂工单、FQC 挂完工入库。
 *
 * 复用 IQC 已落地的两张检验表，只加场景列与挂点列；不另起检验表、不建外键、
 * 不建数据库 CHECK。purchaseOrderId 放宽为可空，存量 IQC 行照旧。
 * 时间戳带时区、精确到秒；数量沿用 decimal(18,4)。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611260042_ipqc_fqc',
  async up({ builder }) {
    await builder.alterCollection('inspectionOrders', (collection) => {
      collection.string('scene', { length: 16 }).notNull().defaultTo('iqc');
      collection.string('sourceId', { length: 64 }).nullable();
      collection.string('verdict', { length: 16 }).nullable();
      // IQC 用 purchaseOrderId；IPQC / FQC 改用 sourceId，这一列必须能为空。
      collection.alterField('purchaseOrderId', { type: 'string', length: 64, nullable: true });
    });

    await builder.alterCollection('inspectionLines', (collection) => {
      collection.string('workOrderOperationId', { length: 64 }).nullable();
      collection.string('sourceLineId', { length: 64 }).nullable();
    });

    await builder.alterCollection('stockDocs', (collection) => {
      collection.string('fqcInspectionId', { length: 64 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('stockDocs', (collection) => {
      collection.dropField('fqcInspectionId');
    });
    await builder.alterCollection('inspectionLines', (collection) => {
      collection.dropField('sourceLineId');
      collection.dropField('workOrderOperationId');
    });
    await builder.alterCollection('inspectionOrders', (collection) => {
      collection.dropField('verdict');
      collection.dropField('sourceId');
      collection.dropField('scene');
      collection.alterField('purchaseOrderId', { type: 'string', length: 64, nullable: false });
    });
  },
});

export default migration;
