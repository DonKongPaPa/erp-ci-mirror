// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-134 第一部分的迁移：sales_orders 加客户确认的四列、docFiles 加可空的类别列。
 * 四列与类别都可空、无默认值；不建外键与 CHECK；down 逆序删除（先删 docFiles.category，
 * 再按相反顺序删 sales_orders 四列）。既有销售订单与附件行迁移后两处仍是 null。
 */
const sources = [{
  packageName: 'sales-order-customer-confirmation-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

interface ColumnInfo {
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
  character_maximum_length: number | null;
}

const columnsOf = async (
  connection: { client<T>(): Promise<T> },
  table: string,
  names: readonly string[],
): Promise<Record<string, ColumnInfo>> => {
  const knex = await connection.client<Knex>();
  const result = await knex.raw<{ rows?: ColumnInfo[] }>(
    `select column_name, data_type, is_nullable, column_default, character_maximum_length
       from information_schema.columns
      where table_schema = current_schema() and table_name = ? and column_name = any(?)`,
    [table, [...names]],
  );
  return Object.fromEntries((result.rows ?? []).map((row) => [row.column_name, row]));
};

const OLD_ORDER_ID = `so-r134-${randomUUID()}`;
const OLD_FILE_ID = `df-r134-${randomUUID()}`;

describe('R-134：销售订单客户确认与附件类别的迁移', () => {
  describeMigration('202612220008_sales_order_customer_confirmation', {
    sources,
    before: async ({ connection }) => {
      const now = '2026-12-22T02:00:00.000Z';
      await connection.query.insertInto('salesOrders').values({
        id: OLD_ORDER_ID,
        orderNo: `XS-R134-${randomUUID().slice(0, 8)}`,
        customerId: 'customer-r134',
        orderDate: '2026-12-22',
        status: 'draft',
        remark: '',
        createdById: 'tester',
        createdAt: now,
        updatedAt: now,
      }).execute();
      await connection.query.insertInto('docFiles').values({
        id: OLD_FILE_ID,
        ownerType: 'sales_order',
        ownerId: OLD_ORDER_ID,
        name: '旧附件.pdf',
        contentType: 'application/pdf',
        size: 3,
        storageKey: `doc-files/${OLD_FILE_ID}.pdf`,
        disk: 'local',
        createdById: 'tester',
        createdAt: now,
      }).execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('salesOrders').toHaveField('customerConfirmedAt', {
        type: 'datetimeTz', nullable: true,
      });
      await expectCollection('salesOrders').toHaveField('customerConfirmMethod', {
        type: 'string', length: 32, nullable: true,
      });
      await expectCollection('salesOrders').toHaveField('customerConfirmNote', {
        type: 'string', length: 1000, nullable: true,
      });
      await expectCollection('salesOrders').toHaveField('customerConfirmedById', {
        type: 'string', length: 64, nullable: true,
      });
      await expectCollection('docFiles').toHaveField('category', {
        type: 'string', length: 32, nullable: true,
      });
      expect((await expectCollection('salesOrders').toExist()).foreignKeys).toHaveLength(0);
      expect((await expectCollection('docFiles').toExist()).foreignKeys).toHaveLength(0);

      const orders = await columnsOf(connection, 'sales_orders', [
        'customer_confirmed_at', 'customer_confirm_method',
        'customer_confirm_note', 'customer_confirmed_by_id',
      ]);
      expect(orders.customer_confirmed_at?.data_type).toBe('timestamp with time zone');
      expect(orders.customer_confirmed_at?.is_nullable).toBe('YES');
      expect(orders.customer_confirmed_at?.column_default).toBeNull();
      expect(Number(orders.customer_confirm_method?.character_maximum_length)).toBe(32);
      expect(orders.customer_confirm_method?.is_nullable).toBe('YES');
      expect(orders.customer_confirm_method?.column_default).toBeNull();
      expect(Number(orders.customer_confirm_note?.character_maximum_length)).toBe(1000);
      expect(orders.customer_confirm_note?.is_nullable).toBe('YES');
      expect(Number(orders.customer_confirmed_by_id?.character_maximum_length)).toBe(64);
      expect(orders.customer_confirmed_by_id?.is_nullable).toBe('YES');

      const files = await columnsOf(connection, 'doc_files', ['category']);
      expect(Number(files.category?.character_maximum_length)).toBe(32);
      expect(files.category?.is_nullable).toBe('YES');
      expect(files.category?.data_type).toBe('character varying');
      expect(files.category?.column_default).toBeNull();

      const oldOrder = await connection.query.selectFrom('salesOrders')
        .selectAll().where('id', '=', OLD_ORDER_ID).executeTakeFirstOrThrow();
      expect(oldOrder.customerConfirmedAt).toBeNull();
      expect(oldOrder.customerConfirmMethod).toBeNull();
      expect(oldOrder.customerConfirmNote).toBeNull();
      expect(oldOrder.customerConfirmedById).toBeNull();
      const oldFile = await connection.query.selectFrom('docFiles')
        .selectAll().where('id', '=', OLD_FILE_ID).executeTakeFirstOrThrow();
      expect(oldFile.category).toBeNull();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('docFiles').not.toHaveField('category');
      await expectCollection('salesOrders').not.toHaveField('customerConfirmedAt');
      await expectCollection('salesOrders').not.toHaveField('customerConfirmMethod');
      await expectCollection('salesOrders').not.toHaveField('customerConfirmNote');
      await expectCollection('salesOrders').not.toHaveField('customerConfirmedById');
    },
  });
});
