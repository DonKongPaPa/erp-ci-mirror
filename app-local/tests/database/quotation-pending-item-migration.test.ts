// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-135 第一片：报价明细的 item_id 改为可空、新增 pending_item_name（文本，可空，100 字）。
 * 只改 quotation_lines 这两列：不建 CHECK、不加索引、不回填存量行。down 删列并把 item_id 收回非空。
 */
const sources = [{
  packageName: 'quotation-pending-item-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

async function columnInfo(
  connection: { client<T>(): Promise<T> },
  table: string,
  column: string,
): Promise<{
  is_nullable: string;
  character_maximum_length: number | null;
}> {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{
    rows?: { is_nullable: string; character_maximum_length: number | null }[];
  }>(
    `select is_nullable, character_maximum_length from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = ?`,
    [table, column],
  );
  const row = result.rows?.[0];
  expect(row, `${table}.${column} 必须存在`).toBeDefined();
  return row!;
}

describe('R-135：报价单待定行的迁移', () => {
  describeMigration('202612210001_quotation_pending_item', {
    sources,
    before: async ({ connection, expectCollection }) => {
      await expectCollection('quotationLines').toHaveField('itemId', {
        type: 'string', length: 64, nullable: false,
      });
      await expectCollection('quotationLines').not.toHaveField('pendingItemName');
      const itemId = await columnInfo(connection, 'quotation_lines', 'item_id');
      expect(itemId.is_nullable, '迁移前 item_id 非空').toBe('NO');
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('quotationLines').toHaveField('itemId', {
        type: 'string', length: 64, nullable: true,
      });
      await expectCollection('quotationLines').toHaveField('pendingItemName', {
        type: 'string', length: 100, nullable: true,
      });
      const itemId = await columnInfo(connection, 'quotation_lines', 'item_id');
      expect(itemId.is_nullable, '迁移后 item_id 可空').toBe('YES');
      expect(itemId.character_maximum_length, 'item_id 长度仍为 64').toBe(64);
      const pending = await columnInfo(connection, 'quotation_lines', 'pending_item_name');
      expect(pending.is_nullable, 'pending_item_name 可空').toBe('YES');
      expect(pending.character_maximum_length, 'pending_item_name 长度 100').toBe(100);

      // 可以落一条待定行；断言后删掉，避免 down 把 item_id 收回非空时被这行挡住。
      const now = '2026-12-21T02:00:00.000Z';
      const quoteId = `q-pending-${Math.random().toString(36).slice(2, 10)}`;
      const lineId = `l-pending-${Math.random().toString(36).slice(2, 10)}`;
      await connection.query.insertInto('quotations').values({
        id: quoteId,
        doc_no: `QT-PENDING-${quoteId.slice(-6)}`,
        quote_date: '2026-12-21',
        created_by_id: 'tester',
        created_at: now,
        updated_at: now,
      }).execute();
      await connection.query.insertInto('quotation_lines').values({
        id: lineId,
        quotation_id: quoteId,
        item_id: null,
        pending_item_name: '按图定制法兰',
        qty: 20,
      }).execute();
      const stored = await connection.query.selectFrom('quotation_lines')
        .selectAll().where('id', '=', lineId).executeTakeFirstOrThrow();
      expect(stored.itemId).toBeNull();
      expect(stored.pendingItemName).toBe('按图定制法兰');
      await connection.query.deleteFrom('quotation_lines').where('id', '=', lineId).execute();
      await connection.query.deleteFrom('quotations').where('id', '=', quoteId).execute();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('quotationLines').not.toHaveField('pendingItemName');
      await expectCollection('quotationLines').toHaveField('itemId', {
        type: 'string', length: 64, nullable: false,
      });
    },
  });
});
