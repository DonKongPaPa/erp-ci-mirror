// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * R-019 复刻补齐 第 3 条：BOM 工序区的列、唯一约束与部分唯一索引钉在真 Postgres 上；
 * down 把表与索引删干净。附件复用 doc_files，不在本表加 fileIds 列（与 boms 一致）。
 */
const sources = [
  {
    packageName: 'bom-operations-migration-test',
    directory: path.resolve(
      import.meta.dirname,
      '../../database/main/migrations',
    ),
  },
];

describe('R-019 复刻补齐：BOM 工序区的迁移', () => {
  describeMigration('202611300023_add_bom_operations', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const table = await expectCollection('bomOperations').toExist();
      expect(table.primaryKey).toEqual(['id']);
      const requiredStrings = new Set(['id', 'bomId', 'operationCode', 'name']);
      for (const [field, length] of [
        ['id', 64],
        ['bomId', 64],
        ['operationId', 64],
        ['operationCode', 64],
        ['name', 128],
        ['workCenterId', 64],
        ['ownerUserId', 64],
        ['note', 500],
        ['sourceKey', 64],
      ] as const) {
        await expectCollection('bomOperations').toHaveField(field, {
          type: 'string',
          length,
          nullable: !requiredStrings.has(field),
        });
      }
      await expectCollection('bomOperations').toHaveField('stepNo', {
        type: 'integer',
        nullable: false,
      });
      await expectCollection('bomOperations').toHaveField('unitWorkload', {
        type: 'decimal',
        nullable: true,
      });
      await expectCollection('bomOperations').toHaveField('unitPrice', {
        type: 'decimal',
        nullable: true,
      });
      for (const field of ['createdAt', 'updatedAt'] as const) {
        await expectCollection('bomOperations').toHaveField(field, {
          type: 'datetimeTz',
          nullable: false,
        });
      }
      await expectCollection('bomOperations').toHaveIndex(['bomId', 'stepNo'], {
        unique: true,
      });
      await expectCollection('bomOperations').toHaveIndex(['bomId']);
      expect(table.foreignKeys).toHaveLength(0);
      expect(Object.keys(table.fields), '附件不该落成本表列').not.toContain('fileIds');

      // 来源键唯一必须是部分索引：sourceKey 为空的行不占位。
      const knex = await connection.client<{
        raw(sql: string, bindings?: unknown[]): Promise<unknown>;
      }>();
      const raw = await knex.raw(
        `select indexdef from pg_indexes where schemaname = current_schema() and indexname = 'uq_bom_operations_source'`,
      );
      const rows = (raw.rows ?? raw) as { indexdef?: string }[];
      expect(rows).toHaveLength(1);
      expect(rows[0]?.indexdef ?? '').toContain('WHERE');
      expect(rows[0]?.indexdef ?? '').toContain('source_key');
      expect(rows[0]?.indexdef ?? '').toContain('IS NOT NULL');

      const now = new Date();
      const insert = (id: string, stepNo: number, sourceKey: string | null) =>
        connection.query
          .insertInto('bomOperations')
          .values({
            id,
            bomId: 'BOM-OP-MIG-1',
            stepNo,
            operationCode: 'OP-01',
            name: '工序快照',
            sourceKey,
            createdAt: now,
            updatedAt: now,
          })
          .execute();
      await insert('OPROW-MIG-1', 1, null);
      // 两行 sourceKey 都为空：部分唯一索引不拦。
      await insert('OPROW-MIG-2', 2, null);
      await insert('OPROW-MIG-3', 3, 'SRC-1');
      // 同一 BOM 的同一 sourceKey 只能一行。
      await expect(insert('OPROW-MIG-4', 4, 'SRC-1')).rejects.toThrow();
      // 同一 BOM 的 stepNo 唯一，由数据库兜底。
      await expect(insert('OPROW-MIG-5', 1, 'SRC-2')).rejects.toThrow();

      const saved = await connection.query
        .selectFrom('bomOperations')
        .selectAll()
        .where('id', '=', 'OPROW-MIG-1')
        .executeTakeFirstOrThrow();
      expect(saved.operationId).toBeNull();
      expect(saved.unitWorkload).toBeNull();
      expect(saved.workCenterId).toBeNull();
      expect(saved.ownerUserId).toBeNull();
      expect(saved.unitPrice).toBeNull();
      expect(saved.note).toBeNull();
      expect(saved.sourceKey).toBeNull();
    },
    down: async ({ connection, expectCollection }) => {
      await expectCollection('bomOperations').not.toExist();
      // 部分唯一索引随表删；单独核一遍，防止 down 只删表不删索引的写法。
      const knex = await connection.client<{
        raw(sql: string, bindings?: unknown[]): Promise<unknown>;
      }>();
      const raw = await knex.raw(
        `select indexname from pg_indexes where schemaname = current_schema() and indexname = 'uq_bom_operations_source'`,
      );
      expect(raw.rows ?? raw).toHaveLength(0);
    },
  });
});
