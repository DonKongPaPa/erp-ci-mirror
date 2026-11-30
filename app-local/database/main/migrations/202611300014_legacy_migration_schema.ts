import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-068 工具片二 A：迁移档案表 + 单据来源标记 / 期初成本列。
 *
 * 排在四路复刻流水线补列（202611300011–013）之后；只加表和可空列，不改旧列，
 * 不回填历史数据。来源标记与业务状态正交：只读判定由「source_system = legacy
 * 且已完结」在写端点上做，不新增状态值。期初成本是切换日快照，过账路径不写它。
 * `down` 先删索引再删列（Postgres 删列会连带删索引），再删本片新建的表。
 */
const DOCUMENT_COLLECTIONS = [
  'purchaseOrders', 'salesOrders', 'stockDocs', 'returnDocs', 'expenseRecords',
  'incomeRecords', 'invoiceReceiptRecords', 'saleInvoiceRecords',
  'receivableRecons', 'payableRecons', 'financeRequestDocs',
] as const;

const physicalName = (collection: string): string =>
  collection.replace(/[A-Z]/gu, (c) => `_${c.toLowerCase()}`);

const migration: MigrationDefinition = defineMigration({
  name: '202611300014_legacy_migration_schema',
  async up({ builder }) {
    await builder.createCollection('legacyCodeMappings', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('domain', { length: 32 }).notNull();
      collection.string('legacyKey', { length: 128 }).notNull();
      collection.string('newCode', { length: 128 }).nullable();
      collection.string('newTable', { length: 64 }).nullable();
      collection.string('newId', { length: 64 }).nullable();
      collection.string('note', { length: 500 }).nullable();
      collection.primary('id', { name: 'pk_legacy_code_mappings' });
      collection.unique(['domain', 'legacyKey'], { name: 'uq_legacy_code_mappings_domain_key' });
    });

    await builder.createCollection('legacyValueMaps', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('mapType', { length: 32 }).notNull();
      collection.string('legacyValue', { length: 128 }).notNull();
      collection.string('newValue', { length: 128 }).nullable();
      collection.string('note', { length: 500 }).nullable();
      collection.primary('id', { name: 'pk_legacy_value_maps' });
      collection.unique(['mapType', 'legacyValue'], { name: 'uq_legacy_value_maps_type_value' });
    });

    await builder.createCollection('legacyDocLinks', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('fromDomain', { length: 32 }).notNull();
      collection.string('fromSourceKey', { length: 128 }).notNull();
      collection.string('toDomain', { length: 32 }).notNull();
      collection.string('toSourceKey', { length: 128 }).notNull();
      collection.string('relation', { length: 32 }).notNull();
      collection.primary('id', { name: 'pk_legacy_doc_links' });
      collection.unique(['fromDomain', 'fromSourceKey', 'toDomain', 'toSourceKey', 'relation'], {
        name: 'uq_legacy_doc_links_edge',
      });
      collection.index(['fromDomain', 'fromSourceKey'], { name: 'ix_legacy_doc_links_from' });
      collection.index(['toDomain', 'toSourceKey'], { name: 'ix_legacy_doc_links_to' });
    });

    await builder.createCollection('legacyImportBatches', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('idemKey', { length: 128 }).notNull();
      collection.string('dir', { length: 512 }).nullable();
      collection.string('manifestSha256', { length: 64 }).nullable();
      collection.string('phase', { length: 32 }).nullable();
      collection.json('checkpoint').nullable();
      collection.json('counts').nullable();
      collection.datetimeTz('startedAt').nullable();
      collection.datetimeTz('finishedAt').nullable();
      collection.primary('id', { name: 'pk_legacy_import_batches' });
      collection.unique('idemKey', { name: 'uq_legacy_import_batches_idem' });
    });

    await builder.createCollection('legacyImportIssues', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('batchId', { length: 64 }).notNull();
      collection.string('sourceKey', { length: 128 }).notNull();
      collection.string('field', { length: 64 }).notNull();
      collection.string('legacyValue', { length: 256 }).nullable();
      collection.string('reason', { length: 64 }).nullable();
      collection.string('status', { length: 32 }).nullable();
      collection.primary('id', { name: 'pk_legacy_import_issues' });
      collection.unique(['batchId', 'sourceKey', 'field', 'legacyValue'], {
        name: 'uq_legacy_import_issues_row',
      });
    });

    for (const collectionName of DOCUMENT_COLLECTIONS) {
      await builder.alterCollection(collectionName, (collection) => {
        collection.string('sourceSystem', { length: 32 }).nullable().defaultTo('');
        collection.string('sourceKey', { length: 128 }).nullable();
        collection.index('sourceKey', {
          name: `ix_${physicalName(collectionName)}_source_key`,
        });
      });
    }

    await builder.alterCollection('stockBalances', (collection) => {
      collection.decimal('openingCost', { precision: 18, scale: 4 }).nullable();
      collection.string('openingCostCurrency', { length: 16 }).nullable().defaultTo('CNY');
    });
  },
  async down({ builder }) {
    await builder.alterCollection('stockBalances', (collection) => {
      collection.dropField('openingCost');
      collection.dropField('openingCostCurrency');
    });

    // 索引要先单独删：同一 alterCollection 里 builder 先落字段删除，Postgres 删列会连带删索引。
    for (const collectionName of DOCUMENT_COLLECTIONS) {
      await builder.alterCollection(collectionName, (collection) => {
        collection.dropIndex(`ix_${physicalName(collectionName)}_source_key`);
      });
    }
    for (const collectionName of DOCUMENT_COLLECTIONS) {
      await builder.alterCollection(collectionName, (collection) => {
        collection.dropField('sourceSystem');
        collection.dropField('sourceKey');
      });
    }

    await builder.dropCollection('legacyImportIssues');
    await builder.dropCollection('legacyImportBatches');
    await builder.dropCollection('legacyDocLinks');
    await builder.dropCollection('legacyValueMaps');
    await builder.dropCollection('legacyCodeMappings');
  },
});

export default migration;
