// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-068 工具片二 A：只断言本片新增的表、列、索引与约束。
 * describeMigration 自带 up → down → 再 up 的往返，并在 down 后逐字段比对整库快照。
 */
const sources = [
  {
    packageName: 'legacy-schema-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const DOCUMENTS = [
  ['purchaseOrders', 'purchase_orders'],
  ['salesOrders', 'sales_orders'],
  ['stockDocs', 'stock_docs'],
  ['returnDocs', 'return_docs'],
  ['expenseRecords', 'expense_records'],
  ['incomeRecords', 'income_records'],
  ['invoiceReceiptRecords', 'invoice_receipt_records'],
  ['saleInvoiceRecords', 'sale_invoice_records'],
  ['receivableRecons', 'receivable_recons'],
  ['payableRecons', 'payable_recons'],
  ['financeRequestDocs', 'finance_request_docs'],
] as const;

const NEW_TABLES = [
  ['legacyCodeMappings', 'legacy_code_mappings'],
  ['legacyValueMaps', 'legacy_value_maps'],
  ['legacyDocLinks', 'legacy_doc_links'],
  ['legacyImportBatches', 'legacy_import_batches'],
  ['legacyImportIssues', 'legacy_import_issues'],
] as const;

async function indexNames(
  connection: { schemaInspector: { getPhysicalCollection(args: { tableName: string }): Promise<{ indexes: { name: string; indexdef?: string }[] } | undefined> } },
  table: string,
): Promise<string[]> {
  const physical = await connection.schemaInspector.getPhysicalCollection({ tableName: table });
  return (physical?.indexes ?? []).map((index) => index.name).sort();
}

async function columnInfo(
  connection: { client<T>(): Promise<T> },
  table: string,
  column: string,
): Promise<{ data_type: string; is_nullable: string; column_default: string | null; numeric_precision: number | null; numeric_scale: number | null }> {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{
    rows?: {
      data_type: string;
      is_nullable: string;
      column_default: string | null;
      numeric_precision: number | null;
      numeric_scale: number | null;
    }[];
  }>(
    `select data_type, is_nullable, column_default, numeric_precision, numeric_scale
       from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = ?`,
    [table, column],
  );
  const row = result.rows?.[0];
  expect(row, `${table}.${column} 必须存在`).toBeDefined();
  return row!;
}

describe('R-068 工具片二 A：迁移档案表与来源标记的迁移', () => {
  describeMigration('202611300014_legacy_migration_schema', {
    sources,
    before: async ({ connection }) => {
      // 存量行：加列后应得到默认来源标记 ''，source_key 为空。
      const now = '2026-11-30T02:00:00.000Z';
      await connection.query.insertInto('purchase_orders').values({
        id: `po-existing-${randomUUID()}`,
        order_no: `CG-OLD-${randomUUID().slice(0, 6)}`,
        supplier_id: 'su-existing',
        order_date: '2023-11-30',
        created_by_id: 'tester',
        created_at: now,
        updated_at: now,
      }).execute();
    },
    up: async ({ connection, expectCollection }) => {
      // 五张新表与唯一键。
      for (const [collection] of NEW_TABLES) {
        await expectCollection(collection).toExist();
      }
      await expectCollection('legacyCodeMappings').toHaveField('domain', { type: 'string' });
      await expectCollection('legacyCodeMappings').toHaveField('legacyKey', { type: 'string' });
      await expectCollection('legacyCodeMappings').toHaveField('newCode', { type: 'string' });
      await expectCollection('legacyCodeMappings').toHaveField('newTable', { type: 'string' });
      await expectCollection('legacyCodeMappings').toHaveField('newId', { type: 'string' });
      await expectCollection('legacyCodeMappings').toHaveIndex(['domain', 'legacyKey'], { unique: true });
      await expectCollection('legacyValueMaps').toHaveIndex(['mapType', 'legacyValue'], { unique: true });
      await expectCollection('legacyImportBatches').toHaveIndex(['idemKey'], { unique: true });
      await expectCollection('legacyImportIssues').toHaveIndex(
        ['batchId', 'sourceKey', 'field', 'legacyValue'], { unique: true },
      );

      // 双向索引：两端都能按来源键查边。
      await expectCollection('legacyDocLinks').toHaveIndex(['fromDomain', 'fromSourceKey']);
      await expectCollection('legacyDocLinks').toHaveIndex(['toDomain', 'toSourceKey']);
      const links = await indexNames(connection, 'legacy_doc_links');
      expect(links, '关联边必须有双向索引与唯一约束').toEqual(expect.arrayContaining([
        'ix_legacy_doc_links_from', 'ix_legacy_doc_links_to', 'uq_legacy_doc_links_edge',
      ]));

      // 十一类单据的来源标记与来源键索引。
      for (const [collection, table] of DOCUMENTS) {
        await expectCollection(collection).toHaveField('sourceSystem', { type: 'string' });
        await expectCollection(collection).toHaveField('sourceKey', { type: 'string' });
        await expectCollection(collection).toHaveIndex(['sourceKey']);
        expect(await indexNames(connection, table)).toContain(`ix_${table}_source_key`);
        const info = await columnInfo(connection, table, 'source_system');
        expect(info.is_nullable, `${table}.source_system 可空`).toBe('YES');
        expect(info.column_default, `${table}.source_system 默认空`).toBe("''::character varying");
      }

      // 期初成本：数值可空币种默认 CNY。
      await expectCollection('stockBalances').toHaveField('openingCost', { type: 'decimal' });
      await expectCollection('stockBalances').toHaveField('openingCostCurrency', { type: 'string' });
      const cost = await columnInfo(connection, 'stock_balances', 'opening_cost');
      expect(cost.numeric_precision).toBe(18);
      expect(cost.numeric_scale).toBe(4);
      expect(cost.is_nullable).toBe('YES');
      const currency = await columnInfo(connection, 'stock_balances', 'opening_cost_currency');
      expect(currency.column_default).toBe("'CNY'::character varying");

      // 存量行默认值：不回填、默认空来源。
      const existing = await connection.query
        .selectFrom('purchase_orders').selectAll().execute();
      expect(existing.length).toBe(1);
      expect(existing[0].sourceSystem).toBe('');
      expect(existing[0].sourceKey).toBeNull();

      // 唯一约束真的生效：同 (domain, legacy_key) 第二行被拒。
      await connection.query.insertInto('legacy_code_mappings').values({
        id: `lcm-${randomUUID()}`,
        domain: 'items', legacy_key: 'OLD-1', new_code: 'NEW-1',
      }).execute();
      await expect(
        connection.query.insertInto('legacy_code_mappings').values({
          id: `lcm-${randomUUID()}`,
          domain: 'items', legacy_key: 'OLD-1', new_code: 'NEW-2',
        }).execute(),
      ).rejects.toThrow();
    },
    down: async ({ connection, expectCollection }) => {
      for (const [collection] of NEW_TABLES) {
        await expectCollection(collection).not.toExist();
      }
      for (const [collection, table] of DOCUMENTS) {
        await expectCollection(collection).not.toHaveField('sourceSystem');
        await expectCollection(collection).not.toHaveField('sourceKey');
        await expectCollection(collection).not.toHaveIndex(['sourceKey']);
        expect(await indexNames(connection, table)).not.toContain(`ix_${table}_source_key`);
      }
      await expectCollection('stockBalances').not.toHaveField('openingCost');
      await expectCollection('stockBalances').not.toHaveField('openingCostCurrency');
    },
  });
});
