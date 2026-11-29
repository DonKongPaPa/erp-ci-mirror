// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-019 加片二 验收 1：三张表的列、主键、索引逐项钉在真 Postgres 上；
 * purchaseRequests 多一列与一个索引；down 先删三张表再删列。
 * 设计小结写「两张新表」，数据模型与验收逐项列的是三张表，这里按逐列定义验。
 */
const sources = [
  {
    packageName: 'material-shortage-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const QUERY_FIELDS = [
  'id', 'docNo', 'queryDate', 'status', 'createdById', 'createdAt', 'updatedAt',
].sort();
const PRODUCT_FIELDS = [
  'id', 'queryId', 'productId', 'sets', 'lockedBomId', 'lockedBomVersion',
].sort();
const LINE_FIELDS = [
  'id', 'queryId', 'productRowId', 'itemId', 'demandQty', 'onHandQty',
  'shortageQty', 'selected', 'purchaseRequestId',
].sort();

interface ColumnInfo {
  data_type: string;
  is_nullable: string;
  character_maximum_length: number | null;
  numeric_precision: number | null;
  numeric_scale: number | null;
}
const columnsOf = async (
  connection: { client<T>(): Promise<T> },
  table: string,
): Promise<Record<string, ColumnInfo>> => {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: (ColumnInfo & { column_name: string })[] }>(
    `select column_name, data_type, is_nullable, character_maximum_length,
            numeric_precision, numeric_scale
       from information_schema.columns
      where table_schema = current_schema() and table_name = ?`,
    [table],
  );
  return Object.fromEntries((result.rows ?? []).map((row) => [row.column_name, row]));
};

describe('R-019 加片二：缺料查询的迁移', () => {
  describeMigration('202611260039_material_shortages', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const queries = await expectCollection('materialShortageQueries').toExist();
      expect(queries.primaryKey).toEqual(['id']);
      expect(Object.keys(queries.fields).sort()).toEqual(QUERY_FIELDS);
      expect(queries.foreignKeys).toHaveLength(0);
      await expectCollection('materialShortageQueries').toHaveIndex(['docNo'], { unique: true });
      await expectCollection('materialShortageQueries').toHaveIndex(['queryDate']);
      await expectCollection('materialShortageQueries').toHaveIndex(['status']);

      const products = await expectCollection('materialShortageProducts').toExist();
      expect(products.primaryKey).toEqual(['id']);
      expect(Object.keys(products.fields).sort()).toEqual(PRODUCT_FIELDS);
      await expectCollection('materialShortageProducts').toHaveIndex(['queryId']);

      const lines = await expectCollection('materialShortageLines').toExist();
      expect(lines.primaryKey).toEqual(['id']);
      expect(Object.keys(lines.fields).sort()).toEqual(LINE_FIELDS);
      await expectCollection('materialShortageLines').toHaveIndex(['queryId']);

      const queryColumns = await columnsOf(connection, 'material_shortage_queries');
      expect(queryColumns.id?.character_maximum_length).toBe(64);
      expect(queryColumns.doc_no?.character_maximum_length).toBe(32);
      expect(queryColumns.status?.character_maximum_length).toBe(16);
      expect(queryColumns.status?.is_nullable).toBe('NO');
      expect(queryColumns.created_by_id?.is_nullable).toBe('NO');
      expect(queryColumns.query_date?.data_type).toBe('date');
      expect(queryColumns.created_at?.data_type).toBe('timestamp with time zone');

      const productColumns = await columnsOf(connection, 'material_shortage_products');
      expect(productColumns.locked_bom_id?.character_maximum_length).toBe(64);
      expect(productColumns.locked_bom_version?.character_maximum_length).toBe(16);
      expect({
        precision: Number(productColumns.sets?.numeric_precision),
        scale: Number(productColumns.sets?.numeric_scale),
      }).toEqual({ precision: 18, scale: 4 });

      const lineColumns = await columnsOf(connection, 'material_shortage_lines');
      for (const field of ['demand_qty', 'on_hand_qty', 'shortage_qty']) {
        expect({
          precision: Number(lineColumns[field]?.numeric_precision),
          scale: Number(lineColumns[field]?.numeric_scale),
        }).toEqual({ precision: 18, scale: 4 }, `${field} 精度`);
      }
      expect(lineColumns.selected?.is_nullable).toBe('NO');
      expect(lineColumns.purchase_request_id?.is_nullable).toBe('YES');

      const now = new Date();
      await connection.query.insertInto('materialShortageQueries').values({
        id: 'QL-MIG-1',
        docNo: 'QL-20261128-0001',
        queryDate: '2026-03-15',
        createdById: 'mig-test',
        createdAt: now,
        updatedAt: now,
      }).execute();
      const saved = await connection.query
        .selectFrom('materialShortageQueries')
        .selectAll().where('id', '=', 'QL-MIG-1').executeTakeFirstOrThrow();
      expect(saved.status).toBe('draft');

      await connection.query.insertInto('materialShortageLines').values({
        id: 'QL-MIG-LINE-1',
        queryId: 'QL-MIG-1',
        productRowId: 'QL-MIG-PRODUCT-1',
        itemId: 'ITEM-MIG-1',
        demandQty: 6,
        onHandQty: 4,
        shortageQty: 2,
      }).execute();
      const line = await connection.query
        .selectFrom('materialShortageLines')
        .selectAll().where('id', '=', 'QL-MIG-LINE-1').executeTakeFirstOrThrow();
      expect(line.selected).toBe(true);
      expect(line.purchaseRequestId).toBeNull();

      const requests = await expectCollection('purchaseRequests').toExist();
      expect(Object.keys(requests.fields)).toContain('shortageQueryId');
      const physical = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'purchase_requests',
      });
      expect(physical?.indexes.map((index) => index.name))
        .toContain('ix_purchase_requests_shortage');
      const requestColumns = await columnsOf(connection, 'purchase_requests');
      expect(requestColumns.shortage_query_id?.character_maximum_length).toBe(64);
      expect(requestColumns.shortage_query_id?.is_nullable).toBe('YES');
    },
    down: async ({ expectCollection }) => {
      await expectCollection('materialShortageLines').not.toExist();
      await expectCollection('materialShortageProducts').not.toExist();
      await expectCollection('materialShortageQueries').not.toExist();
      const requests = await expectCollection('purchaseRequests').toExist();
      expect(Object.keys(requests.fields)).not.toContain('shortageQueryId');
    },
  });
});
