// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * R-067 第一片验收 1：两张表的列、主键、唯一约束、三个索引逐项钉在物理结构上；
 * down 只清掉本片绑定出去的 docFiles 行，其它 ownerType 的附件一行不碰。
 */
const sources = [
  {
    packageName: 'process-documents-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const DOC_FIELDS = [
  'id', 'itemId', 'docKey', 'category', 'name', 'version',
  'description', 'status', 'uploaderId', 'createdAt',
].sort();
const CHANGE_FIELDS = [
  'id', 'processDocumentId', 'fromVersion', 'toVersion',
  'reason', 'actorId', 'at', 'recipients',
].sort();

const processDocFileId = `pd-attach-${randomUUID()}`;
const otherFileId = `po-attach-${randomUUID()}`;

describe('R-067：工艺文件表迁移', () => {
  describeMigration('202611260034_process_documents', {
    sources,
    before: async ({ connection }) => {
      // docFiles 由更早的迁移建出：两种 ownerType 各一行，down 只能删前一种。
      const knex = await connection.client<Knex>();
      const now = new Date();
      await knex('doc_files').insert([
        {
          id: processDocFileId,
          owner_type: 'processDocument',
          owner_id: `pd-${randomUUID()}`,
          name: '工艺文件.pdf',
          content_type: 'application/pdf',
          size: 3,
          storage_key: `doc-files/${processDocFileId}.pdf`,
          created_by_id: 'migration-test',
          created_at: now,
        },
        {
          id: otherFileId,
          owner_type: 'purchase_order',
          owner_id: `po-${randomUUID()}`,
          name: '采购附件.pdf',
          content_type: 'application/pdf',
          size: 3,
          storage_key: `doc-files/${otherFileId}.pdf`,
          created_by_id: 'migration-test',
          created_at: now,
        },
      ]);
    },
    up: async ({ connection, expectCollection }) => {
      const documents = await expectCollection('processDocuments').toExist();
      expect(Object.keys(documents.fields).sort()).toEqual(DOC_FIELDS);
      expect(documents.primaryKey).toEqual(['id']);
      expect(documents.foreignKeys).toHaveLength(0);
      await expectCollection('processDocuments').toHaveField('itemId', {
        type: 'string', length: 64, nullable: false,
      });
      await expectCollection('processDocuments').toHaveField('docKey', {
        type: 'string', length: 64, nullable: false,
      });
      await expectCollection('processDocuments').toHaveField('version', {
        type: 'integer', nullable: false,
      });
      await expectCollection('processDocuments').toHaveField('description', {
        type: 'string', length: 500, nullable: true,
      });

      const changes = await expectCollection('processDocumentChanges').toExist();
      expect(Object.keys(changes.fields).sort()).toEqual(CHANGE_FIELDS);
      expect(changes.primaryKey).toEqual(['id']);
      expect(changes.foreignKeys).toHaveLength(0);
      await expectCollection('processDocumentChanges').toHaveField('fromVersion', {
        type: 'integer', nullable: true,
      });
      await expectCollection('processDocumentChanges').toHaveField('reason', {
        type: 'string', length: 1000, nullable: false,
      });

      const knex = await connection.client<Knex>();
      const physical = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'process_documents',
      });
      const column = (name: string) =>
        physical?.columns.find((entry) => entry.columnName === name);
      expect(column('created_at')?.dataType).toBe('datetimeTz');
      expect(column('created_at')?.nativeType).toContain('with time zone');
      expect(column('status')?.default?.value).toBe('active');
      expect([...(physical?.indexes.map((index) => index.name) ?? [])].sort()).toEqual([
        'ix_process_documents_item_category_status',
        'ix_process_documents_key_version',
        'pk_process_documents',
        'uq_process_documents_item_key_version',
      ]);
      const changePhysical = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'process_document_changes',
      });
      expect(
        changePhysical?.columns.find((entry) => entry.columnName === 'at')?.dataType,
      ).toBe('datetimeTz');
      expect(
        changePhysical?.columns.find((entry) => entry.columnName === 'recipients')?.dataType,
      ).toBe('text');
      expect(
        [...(changePhysical?.indexes.map((index) => index.name) ?? [])].sort(),
      ).toEqual(['ix_process_doc_changes_doc_at', 'pk_process_document_changes']);

      // 唯一索引真的挡住同一 (itemId, docKey, version) 的第二行。
      const id = `pd-${randomUUID()}`;
      const docKey = `key-${randomUUID()}`;
      await knex('process_documents').insert({
        id,
        item_id: 'item-migration-test',
        doc_key: docKey,
        category: 'drawing',
        name: '图纸.pdf',
        version: 1,
        status: 'active',
        uploader_id: 'migration-test',
        created_at: new Date(),
      });
      await expect(
        knex('process_documents').insert({
          id: `pd-${randomUUID()}`,
          item_id: 'item-migration-test',
          doc_key: docKey,
          category: 'drawing',
          name: '图纸-2.pdf',
          version: 1,
          status: 'active',
          uploader_id: 'migration-test',
          created_at: new Date(),
        }),
      ).rejects.toThrow();
    },
    down: async ({ connection, expectCollection }) => {
      await expectCollection('processDocuments').not.toExist();
      await expectCollection('processDocumentChanges').not.toExist();
      const knex = await connection.client<Knex>();
      const processDocs = await knex('doc_files')
        .where({ id: processDocFileId });
      const others = await knex('doc_files').where({ id: otherFileId });
      expect(processDocs, '本片绑定的附件应被清掉').toHaveLength(0);
      expect(others, '其它 ownerType 的附件不应被碰').toHaveLength(1);
    },
  });
});
