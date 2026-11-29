// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * R-079 验收第 4 条：迁移只建 operation_logs 一张表、11 列、主键与三个索引；
 * down 只删这张表；不建外键、不建数据库 CHECK、不动任何已有表。
 */
const sources = [
  {
    packageName: 'operation-logs-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const FIELDS = [
  'id', 'at', 'actorId', 'actorName', 'docType', 'docId', 'docNo',
  'action', 'changeSummary', 'reason', 'requestId',
].sort();

describe('R-079：operation_logs 的迁移', () => {
  describeMigration('202611260033_create_operation_logs', {
    sources,
    up: async ({ connection, expectCollection }) => {
      const logs = await expectCollection('operationLogs').toExist();
      expect(Object.keys(logs.fields).sort(), '十一列逐项钉住').toEqual(FIELDS);
      expect(logs.primaryKey, '主键只有 id').toEqual(['id']);

      await expectCollection('operationLogs').toHaveField('id', { nullable: false });
      await expectCollection('operationLogs').toHaveField('at', { nullable: false });
      await expectCollection('operationLogs').toHaveField('actorId', { nullable: false });
      await expectCollection('operationLogs').toHaveField('actorName', { nullable: false });
      await expectCollection('operationLogs').toHaveField('docType', { nullable: false });
      await expectCollection('operationLogs').toHaveField('docId', { nullable: true });
      await expectCollection('operationLogs').toHaveField('docNo', { nullable: true });
      await expectCollection('operationLogs').toHaveField('action', { nullable: false });
      await expectCollection('operationLogs').toHaveField('changeSummary', { nullable: true });
      await expectCollection('operationLogs').toHaveField('reason', { nullable: true });
      await expectCollection('operationLogs').toHaveField('requestId', { nullable: false });

      // 三个索引逐项钉住；多一个少一个都红。物理索引名从 schemaInspector 读。
      await expectCollection('operationLogs').toHaveIndex(['actorId', 'at']);
      await expectCollection('operationLogs').toHaveIndex(['docType', 'docId', 'at']);
      await expectCollection('operationLogs').toHaveIndex(['action', 'at']);
      const physical = await connection.schemaInspector.getPhysicalCollection({
        tableName: 'operation_logs',
      });
      expect([...(physical?.indexes.map((index) => index.name) ?? [])].sort()).toEqual([
        'ix_operation_logs_action_at',
        'ix_operation_logs_actor_at',
        'ix_operation_logs_doc',
        'pk_operation_logs',
      ]);
      expect(logs.foreignKeys).toHaveLength(0);

      // 真库插入一行再读回：datetimeTz 带时区、可空列空着能落库。
      await connection.query
        .insertInto('operationLogs')
        .values({
          id: 'oplog-migration-sample',
          at: '2026-11-28T04:00:00.000Z',
          actorId: 'actor-1',
          actorName: '测试操作人',
          docType: 'purchaseOrders',
          action: 'create',
          requestId: 'req-1',
        })
        .execute();
      const row = await connection.query
        .selectFrom('operationLogs')
        .selectAll()
        .where('id', '=', 'oplog-migration-sample')
        .executeTakeFirstOrThrow();
      expect(row).toMatchObject({
        actorId: 'actor-1',
        docType: 'purchaseOrders',
        action: 'create',
      });
      expect(row.docId).toBeNull();
      expect(row.changeSummary).toBeNull();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('operationLogs').not.toExist();
    },
  });
});
