// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DEFAULT_ADMIN_CREDENTIALS, signIn } from '@nocobase/app-plugin-authentication/testing';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createPartner, createWarehouse, get, jsonOf, write, type Row } from '../helpers/orders.js';

const sources = [{
  packageName: 'recon-snapshot-detail-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

const COLUMNS = [
  'warehouse_id', 'doc_date', 'project_code', 'base_unit_code', 'base_qty', 'unit_relation',
  'batch_no', 'production_date', 'expiry_date', 'tax_amount', 'tax_excluded_price',
  'tax_excluded_amount', 'category_code', 'barcode', 'english_name', 'brand',
  'manufacturer_model', 'serial_no',
] as const;

const columnOf = async (
  connection: { client<T>(): Promise<T> }, name: string,
): Promise<Record<string, unknown> | undefined> => {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: Record<string, unknown>[] }>(
    `select column_name, data_type, is_nullable, column_default, character_maximum_length,
            numeric_precision, numeric_scale
       from information_schema.columns
      where table_schema = current_schema() and table_name = 'recon_snapshot_lines'
        and column_name = ?`,
    [name],
  );
  return result.rows?.[0];
};

describe('R-065 第二批：对账快照行补明细列', () => {
  describeMigration('202611300030_recon_snapshot_detail_columns', {
    sources,
    up: async ({ connection, expectCollection }) => {
      for (const column of COLUMNS) {
        expect(await columnOf(connection, column), `recon_snapshot_lines.${column} 必须存在`).toBeDefined();
      }
      for (const column of COLUMNS) {
        expect((await columnOf(connection, column))!.is_nullable).toBe('YES');
      }
      const taxAmount = await columnOf(connection, 'tax_amount');
      expect(taxAmount!.data_type).toBe('numeric');
      expect(taxAmount!.numeric_precision).toBe(18);
      expect(taxAmount!.numeric_scale).toBe(2);
      const baseQty = await columnOf(connection, 'base_qty');
      expect(baseQty!.numeric_scale).toBe(4);
      expect((await columnOf(connection, 'english_name'))!.character_maximum_length).toBe(255);
      await expectCollection('reconSnapshotLines').toHaveField('warehouseId');
    },
    down: async ({ connection }) => {
      for (const column of COLUMNS) {
        expect(await columnOf(connection, column), `${column} 必须已删除`).toBeUndefined();
      }
    },
  });
});

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

test('快照复制：docDate 月末 / 年末与物品主档复制，建后改源不变', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await createPartner(admin, { isSupplier: true });
  const itemId = await createItem(connection);
  await connection.query.updateTable('items').set({
    spec: 'SPEC-DB', categoryCode: 'CAT-DB', barcode: 'BAR-DB',
    englishName: 'DB Item', brand: 'BRAND-DB', manufacturerModel: 'MODEL-DB',
  }).where('id', '=', itemId).execute();
  const warehouse = await createWarehouse(admin);
  const docId = `doc-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id: docId, docNo: `RK-${randomUUID().slice(0, 8)}`, docType: 'in', reason: 'purchase_in',
    status: 'posted', docDate: '2026-02-28', remark: '', createdById: 'snap-db-test',
    createdAt: now, updatedAt: now, postedAt: now,
  }).execute();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `dl-${randomUUID()}`, docId, itemId, warehouseId: String(warehouse.id),
    batchNo: 'BATCH-DB', qty: 4, taxIncludedPrice: 25, taxRate: 13, taxIncludedAmount: 100,
    productionDate: '2026-01-31', expiryDate: '2027-01-31', taxAmount: 11.5, note: null,
  }).execute();

  const recon = await jsonOf(await admin.fetch('/payable-recons', write({
    reconDate: '2026-03-01', supplierId: supplier.id, periodAmount: 100,
    purchaseStockDocIds: [docId],
  })));
  const line = ((await jsonOf(await admin.fetch(`/payable-recons/${String(recon.id)}`, get()))).snapshotLines as Row[])[0]!;
  expect(line.docDate).toBe('2026-02-28');
  expect(line.batchNo).toBe('BATCH-DB');
  expect(line.item).toMatchObject({ spec: 'SPEC-DB', barcode: 'BAR-DB', categoryCode: 'CAT-DB' });

  await connection.query.updateTable('items').set({ name: 'Changed' }).where('id', '=', itemId).execute();
  await connection.query.updateTable('stock_doc_lines').set({ qty: 99 }).where('docId', '=', docId).execute();
  const again = ((await jsonOf(await admin.fetch(`/payable-recons/${String(recon.id)}`, get()))).snapshotLines as Row[])[0]!;
  expect(again.qty).toBe(4);
  expect(again.item.name).toBe('测试物料');
}, 30_000);
