import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 复刻补齐（第三批，R-015）：供应商档案补旧系统的法人姓名与自定义字段。
 *
 * 只加两个可空列、不回填、不改既有列。legalPerson 是供应商档案字段，不是往来实体
 * 字段：同一实体既是客户又是供应商时各自可空。customFields 是 {name,value} 的
 * 数组、至多 10 组，按 R071-03 不做字段定义表、不做类型与校验引擎，原样存取。
 * `down` 逆序删列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010042_supplier_replica_fields',
  async up({ builder }) {
    await builder.alterCollection('suppliers', (collection) => {
      collection.string('legalPerson', { length: 128 }).nullable();
      collection.json('customFields').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('suppliers', (collection) => {
      collection.dropField('customFields');
      collection.dropField('legalPerson');
    });
  },
});

export default migration;
