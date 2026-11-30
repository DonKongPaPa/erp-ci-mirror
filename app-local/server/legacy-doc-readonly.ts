import { ApiError } from '@nocobase/app-server/router';
import type { DatabaseManager } from '@nocobase/db';
import type { Knex } from 'knex';

/**
 * R-068 工具片二第三片：迁移档案的「完结即只读」守卫。
 *
 * 11 张单据表的来源标记与状态正交；只有 source_system='legacy' 且状态已完结
 * 的迁移单在写端点回 403 LEGACY_DOCUMENT_READONLY。未结迁入单不冻结，
 * 仍可由新系统新建下游单据推进（原单头部与已迁入行不接收 PATCH）。
 */
const TERMINAL_STATUS: Readonly<Record<string, ReadonlySet<string>>> = {
  purchase_orders: new Set(['received', 'cancelled']),
  sales_orders: new Set(['shipped', 'cancelled']),
  stock_docs: new Set(['posted', 'void']),
  return_docs: new Set(['posted', 'void']),
  expense_records: new Set(['confirmed', 'void']),
  income_records: new Set(['confirmed', 'void']),
  invoice_receipt_records: new Set(['confirmed', 'void']),
  sale_invoice_records: new Set(['confirmed', 'void']),
  receivable_recons: new Set(['confirmed', 'void']),
  payable_recons: new Set(['confirmed', 'void']),
  finance_request_docs: new Set(['confirmed', 'void']),
};

export function isLegacyReadOnlyStatus(table: string, status: string | null | undefined): boolean {
  if (status === null || status === undefined) return false;
  return TERMINAL_STATUS[table]?.has(String(status)) === true;
}

export async function assertLegacyDocumentWritable(
  database: DatabaseManager,
  table: string,
  id: string,
): Promise<void> {
  const terminal = TERMINAL_STATUS[table];
  if (terminal === undefined) return;
  const knex = await database.connection().client<Knex>();
  const row = await knex(table)
    .where({ id })
    .first<{ source_system: string | null; status: string | null }>('source_system', 'status');
  if (row === undefined) return;
  if (String(row.source_system ?? '') !== 'legacy') return;
  if (!terminal.has(String(row.status ?? ''))) return;
  throw new ApiError({
    status: 'PERMISSION_DENIED',
    reason: 'LEGACY_DOCUMENT_READONLY',
    domain: 'legacyDocuments',
    message: 'Migrated legacy document is read-only.',
  });
}
