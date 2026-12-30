// @vitest-environment node
import path from 'node:path';
import { createDatabaseTest } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { expect } from 'vitest';

/**
 * D-074：整张业务表的精确结构只在这里钉一次。
 *
 * 各片的 `*-migration*.test.ts` 只断言本片新增/改动的列、索引与约束，不再枚举整表；
 * 这张快照从真 Postgres 的信息模式读回：表 → 列（类型 / 可空 / 默认值 / 长度 / 精度）
 * 和索引（名字与定义）。框架自己的表（__nocobase_*）不进快照，归属清单写在
 * BUSINESS_TABLES 里，新增业务表时先加进这份数据。
 *
 * 更新（两步，缺一不可）：
 *   1. 新表先把集合名登记进下面的 BUSINESS_TABLES；
 *   2. mise exec node@24 -- pnpm exec vitest run tests/database/schema-snapshot.test.ts -u
 * 第 1 步没做就带 -u 跑，归属清单那道断言先失败、快照比对根本不执行，vitest 会把整份快照当成
 * 没人引用的过期文件删掉（2026-11-29 踩过；从提交里恢复即可）。
 * 更新必须在合并请求正文里写明是哪条迁移带来的变化，不能无条件接受。
 */
const migrations = [
  {
    packageName: 'schema-snapshot-test',
    directory: path.resolve(
      import.meta.dirname,
      '../../database/main/migrations',
    ),
  },
];

/** 业务表的归属清单：数据，不从库里反推。 */
const BUSINESS_TABLES = [
  'appSettings', 'approvalRecords', 'approvalRounds', 'approvals', 'bizDictEntries',
  'bomLines', 'boms', 'codeSequences', 'departmentMemberHistory',
  'departmentMembers', 'departments', 'defectItems', 'deviceCode', 'docFiles',
  'employeeChanges', 'employees', 'expenseRecordLines', 'expenseRecords',
  'financeRequestDocs', 'financeRequestLines', 'fqcFeedbackFiles', 'fqcFeedbackReminders',
  'fqcMessages', 'fqcRoutingRules', 'fqcScreeningReviews', 'fqcScreenings',
  // R-001 S1：迁移 202612230005_wechat_groups 新建的两张表。
  'fqcWechatGroupChanges', 'fqcWechatGroups',
  'fqcTickets', 'incomeRecordLines', 'incomeRecords', 'inspectionLines',
  'inspectionOrders', 'invoiceReceiptRecordLines', 'invoiceReceiptRecords',
  'itemCategories', 'items', 'jobGrades',
  // R019-07：迁移 202612130004_create_label_templates 新建的标签模板表。
  'labelTemplates', 'lifecycleEffectRuns',
  'lifecycleTransitions', 'materialShortageLines', 'materialShortageProducts',
  'materialShortageQueries', 'mutationReceipts', 'operationLogs', 'operationPrices',
  'operations', 'orderReviewLines', 'orderReviews', 'outsourcingMaterialLines',
  'outsourcingOrders', 'outsourcingProductLines', 'partnerAddresses', 'partnerContacts',
  'partners', 'payableRecons', 'positions', 'processDocumentChanges', 'processDocuments',
  // R-096：迁移 202611260043_partners_split 新建的五张表（旧的 partners 三张冻结保留）。
  'businessEntities', 'customers', 'suppliers', 'contacts', 'customerAddresses',
  'processRouteSteps', 'processRoutes', 'productUnits',
  'purchaseOrderLines', 'purchaseOrders', 'purchaseRequestLines',
  'purchaseRequests', 'quotationFormulas', 'quotationLines', 'quotationParams', 'quotations', 'receivableRecons',
  'reconSnapshotLines', 'reportDefinitions', 'reportExportTraces',
  'reportFavorites', 'reportRules', 'returnDocLines', 'returnDocs',
  'saleInvoiceRecordLines', 'saleInvoiceRecords', 'salesOrderLines',
  'salesOrders', 'shifts', 'stockBalances', 'stockDocLines', 'stockDocs',
  'stocktakingDocLines', 'stocktakingDocs', 'stockTransactions',
  'transferDocLines', 'transferDocs', 'units', 'warehouses', 'workCenters',
  // R-023 W3-3/W3-4：迁移 202611260036_work_orders 与 202611260037_work_reports 新建的五张表。
  'internalProductionOrderLines', 'internalProductionOrders', 'workOrderOperations',
  'workOrders', 'workReports',
  // R-023 复刻补齐 第 4 条：迁移 202611300018_add_work_time_settings 新建的设置表。
  'workTimeSettings',
  // R-019 复刻补齐 第 3 条：迁移 202611300023_add_bom_operations 新建的 BOM 工序区表。
  'bomOperations',
  // R-020 复刻波 3：迁移 202611260038_production_material_docs 的四张新表。
  'productionIssueDocs', 'productionIssueLines',
  'materialReturnDocs', 'materialReturnLines',
  // R-080 一期第二片：迁移 202611260043_document_corrections 新建的申请表。
  'documentCorrections',
  // R011-01：迁移 202611300006_staff_baseline_ledger 新建的 staff 基线账本。
  'staffBaselineLedger',
  // R017-07 撤回：迁移 202611300010_grant_revocation_ledger 新建的撤销账本。
  'grantRevocationLedger',
  // R-068 工具片二 A：迁移 202611300014_legacy_migration_schema 新建的五张迁移档案表。
  'legacyCodeMappings', 'legacyValueMaps', 'legacyDocLinks',
  'legacyImportBatches', 'legacyImportIssues',
  // R-071 第 3 条：迁移 202611300026_customer_contact_records 新建的联系记录表。
  'customerContactRecords',
  // R-015（#720）：迁移 202612010052_supplier_quotations 新建的供应商报价表。
  'supplierQuotations',
  // R-086 第 8 条：迁移 202612010053_sales_goals 新建的销售目标与流程三张表。
  'salesFlowStages', 'salesTargets', 'salesTargetProgress',
].sort();

const physicalName = (collection: string): string =>
  collection.replace(/[A-Z]/gu, (c) => `_${c.toLowerCase()}`);

interface ColumnInfo {
  data_type: string;
  is_nullable: string;
  column_default: string | null;
  character_maximum_length: number | null;
  numeric_precision: number | null;
  numeric_scale: number | null;
}

interface IndexInfo {
  indexname: string;
  indexdef: string;
}

const test = createDatabaseTest({ migrations });

test('业务表结构与入库快照一致', async ({ connection }) => {
  const knex = await connection.client<Knex>();

  // 归属清单由数据说了算：多一张没登记的业务表就在这里红。
  const actual: string[] = [];
  for await (const collection of connection.schemaInspector.scanPhysicalCollections({
    kinds: ['table'],
  })) {
    if (!collection.tableName.startsWith('__nocobase_')) {
      actual.push(collection.tableName);
    }
  }
  expect(actual.sort(), '业务表归属清单需要更新').toEqual(
    BUSINESS_TABLES.map(physicalName).sort(),
  );

  const snapshot: Record<string, {
    columns: Record<string, ColumnInfo>;
    indexes: IndexInfo[];
  }> = {};
  for (const collection of BUSINESS_TABLES) {
    const table = physicalName(collection);
    const columns = await knex.raw<{ rows?: (ColumnInfo & { column_name: string })[] }>(
      `select column_name, data_type, is_nullable, column_default,
              character_maximum_length, numeric_precision, numeric_scale
         from information_schema.columns
        where table_schema = current_schema() and table_name = ?
        order by ordinal_position`,
      [table],
    );
    const indexes = await knex.raw<{ rows?: IndexInfo[] }>(
      `select indexname, indexdef from pg_indexes
        where schemaname = current_schema() and tablename = ?
        order by indexname`,
      [table],
    );
    expect(columns.rows?.length, `${table} 没有列`).toBeGreaterThan(0);
    snapshot[collection] = {
      columns: Object.fromEntries(
        (columns.rows ?? []).map((row) => {
          const { column_name, ...info } = row;
          return [column_name, info];
        }),
      ),
      indexes: (indexes.rows ?? []).map((row) => ({
        indexname: row.indexname,
        // 每次测试落的 schema 名是随机的，不属于表结构，去掉再做快照。
        indexdef: row.indexdef.replace(/\bON\s+[^\s]+\./gu, 'ON '),
      })),
    };
  }
  expect(snapshot).toMatchSnapshot();
});
