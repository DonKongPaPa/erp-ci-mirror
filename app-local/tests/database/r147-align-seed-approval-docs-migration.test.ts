// @vitest-environment node
import path from 'node:path';

import { describeMigration } from '@nocobase/app-testing/server';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

import { ALIGN_SEED_APPROVAL_DOCS_SQL } from '../../database/main/migrations/202612230007_align_seed_approval_docs.js';

/**
 * R-147：旧演示注入器直接 POST /approvals，留下「请购单 draft + approvalId null，
 * 审批单却在途」的不一致。修正迁移把这类请购单对齐到已有的在途审批单。
 */
const sources = [
  {
    packageName: 'r147-align-seed-approval-docs-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const suffix = Math.random().toString(36).slice(2, 8);
const ID = (name: string) => `r147-${name}-${suffix}`;
const PENDING = ID('pending');
const PROCESSING = ID('processing');
const APPROVED = ID('approved');
const LINKED = ID('linked');
const NO_APPROVAL = ID('no-approval');
const NOW = new Date('2026-12-26T02:00:00.000Z');

async function rowsOf(
  connection: DatabaseConnection,
): Promise<Map<string, { status: string; approvalId: string | null }>> {
  const knex = await connection.client<Knex>();
  const ids = [PENDING, PROCESSING, APPROVED, LINKED, NO_APPROVAL];
  const rows = await knex('purchase_requests')
    .whereIn('id', ids)
    .select('id', 'status', 'approval_id');
  return new Map(rows.map((row) => [
    String(row.id),
    { status: String(row.status), approvalId: row.approval_id === null ? null : String(row.approval_id) },
  ]));
}

describe('R-147：旧演示审批与原单对齐迁移', () => {
  describeMigration('202612230007_align_seed_approval_docs', {
    sources,
    before: async ({ connection }) => {
      const knex = await connection.client<Knex>();
      const request = (id: string, overrides: Record<string, unknown> = {}) => ({
        id,
        doc_no: `QG-147-${id}`,
        request_date: '2026-12-26',
        department_id: 'dept-test',
        requester_user_id: 'user-test',
        description: '',
        status: 'draft',
        approval_id: null,
        created_by_id: 'user-test',
        created_at: NOW,
        updated_at: NOW,
        ...overrides,
      });
      await knex('purchase_requests').insert([
        request(PENDING),
        request(PROCESSING),
        request(APPROVED),
        request(LINKED, { approval_id: 'apr-existing' }),
        request(NO_APPROVAL),
      ]);
      const approval = (id: string, dataKey: string, status: string, createdAt: Date) => ({
        id,
        collection_name: 'purchaseRequests',
        data_key: dataKey,
        workflow_key: 'purchase_request',
        status,
        applicant_id: 'user-test',
        current_round: 1,
        created_at: createdAt,
        updated_at: createdAt,
      });
      await knex('approvals').insert([
        approval('apr-pending', PENDING, 'submitted', NOW),
        approval('apr-processing', PROCESSING, 'processing', NOW),
        approval('apr-approved', APPROVED, 'approved', NOW),
        approval('apr-no-approval-other', 'other-doc', 'processing', NOW),
      ]);
    },
    up: async ({ connection }) => {
      const after = await rowsOf(connection);
      expect(after.get(PENDING)).toEqual({ status: 'approving', approvalId: 'apr-pending' });
      expect(after.get(PROCESSING)).toEqual({ status: 'approving', approvalId: 'apr-processing' });
      expect(after.get(APPROVED), '终态审批单不在途，不改').toEqual({
        status: 'draft', approvalId: null,
      });
      expect(after.get(LINKED), '已关联审批单的行不动').toEqual({
        status: 'draft', approvalId: 'apr-existing',
      });
      expect(after.get(NO_APPROVAL), '没有审批单的草稿不动').toEqual({
        status: 'draft', approvalId: null,
      });

      // 重复执行结果不变。
      const knex = await connection.client<Knex>();
      await knex.raw(ALIGN_SEED_APPROVAL_DOCS_SQL);
      const again = await rowsOf(connection);
      expect(again.get(PENDING)).toEqual({ status: 'approving', approvalId: 'apr-pending' });
      expect(again.get(PROCESSING)).toEqual({ status: 'approving', approvalId: 'apr-processing' });
      expect(again.get(APPROVED)).toEqual({ status: 'draft', approvalId: null });
    },
    down: async ({ connection }) => {
      // 数据对齐不回退；down 之后行保持对齐结果，再次 up 幂等。
      const rows = await rowsOf(connection);
      expect(rows.get(PENDING)).toEqual({ status: 'approving', approvalId: 'apr-pending' });
    },
  });
});
