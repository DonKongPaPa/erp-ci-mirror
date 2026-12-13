import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';

/**
 * R-068 冻结日：发号序列对齐。
 *
 * 导入工具直接写业务表（`legacy-doc-import.ts` / `legacy-import.ts` 不写
 * `code_sequences`），发号器又只做计数器自增、不查业务表。冻结日当天旧系统已经
 * 开过的单迁入后，新系统按同一前缀从 0001 发号就会领到已有单号，撞唯一索引。
 *
 * 这里逐张「用发号器」的业务表扫描标准形状 `<前缀>-<8 位日期或空>-<序号>` 的现成
 * 单号，按 `(prefix, period)` 把 `code_sequences.last_no` 抬到现有最大值。只增不减；
 * `ON CONFLICT DO UPDATE SET last_no = GREATEST(...)` 保证并发发号也不会被调小。
 */

export interface CodeNumberSource {
  readonly prefix: string;
  readonly table: string;
  readonly column: string;
}

/**
 * 盘点方法：`server/providers` 里每一处 `codes.nextCode()` 的调用点，取它写入的
 * 表与列；`CODE_PREFIXES` 之外还有四个硬编码前缀（QT / DB / PD / SN），一并列入。
 * 迁移工具实际会写的是 items / customers / suppliers / boms / purchase_orders /
 * sales_orders / stock_docs；其余表列进清单是为了手填或将来迁入时不漏。
 */
export const CODE_NUMBER_SOURCES: readonly CodeNumberSource[] = [
  { prefix: 'M', table: 'items', column: 'code' },
  { prefix: 'P', table: 'items', column: 'code' },
  { prefix: 'BOM', table: 'boms', column: 'doc_no' },
  { prefix: 'QL', table: 'material_shortage_queries', column: 'doc_no' },
  { prefix: 'CU', table: 'customers', column: 'code' },
  { prefix: 'SU', table: 'suppliers', column: 'code' },
  { prefix: 'BJ', table: 'supplier_quotations', column: 'quotation_no' },
  { prefix: 'CG', table: 'purchase_orders', column: 'order_no' },
  { prefix: 'XS', table: 'sales_orders', column: 'order_no' },
  { prefix: 'RK', table: 'stock_docs', column: 'doc_no' },
  { prefix: 'CK', table: 'stock_docs', column: 'doc_no' },
  { prefix: 'EXP', table: 'expense_records', column: 'doc_no' },
  { prefix: 'RCV', table: 'invoice_receipt_records', column: 'doc_no' },
  { prefix: 'QG', table: 'purchase_requests', column: 'doc_no' },
  { prefix: 'QK', table: 'finance_request_docs', column: 'doc_no' },
  { prefix: 'BX', table: 'finance_request_docs', column: 'doc_no' },
  { prefix: 'INCM', table: 'income_records', column: 'doc_no' },
  { prefix: 'SI', table: 'sale_invoice_records', column: 'doc_no' },
  { prefix: 'YS', table: 'receivable_recons', column: 'doc_no' },
  { prefix: 'YF', table: 'payable_recons', column: 'doc_no' },
  { prefix: 'TH', table: 'return_docs', column: 'doc_no' },
  { prefix: 'JY', table: 'inspection_orders', column: 'doc_no' },
  { prefix: 'BL', table: 'defect_items', column: 'code' },
  { prefix: 'GY', table: 'process_routes', column: 'doc_no' },
  { prefix: 'WW', table: 'outsourcing_orders', column: 'doc_no' },
  { prefix: 'SC', table: 'internal_production_orders', column: 'doc_no' },
  { prefix: 'GD', table: 'work_orders', column: 'doc_no' },
  { prefix: 'BG', table: 'work_reports', column: 'doc_no' },
  { prefix: 'LL', table: 'production_issue_docs', column: 'doc_no' },
  { prefix: 'TL', table: 'material_return_docs', column: 'doc_no' },
  // CODE_PREFIXES 之外、同样由发号器发出的四个前缀。
  { prefix: 'QT', table: 'quotations', column: 'doc_no' },
  { prefix: 'DB', table: 'transfer_docs', column: 'doc_no' },
  { prefix: 'PD', table: 'stocktaking_docs', column: 'doc_no' },
  { prefix: 'SN', table: 'product_units', column: 'unit_code' },
];

export interface CodeAlignRow {
  readonly prefix: string;
  readonly period: string;
  readonly previous: number;
  readonly next: number;
}

export interface CodeAlignResult {
  readonly dryRun: boolean;
  readonly adjustments: readonly CodeAlignRow[];
}

interface SequenceRow {
  readonly last_no?: string | number;
}

/** `(prefix, period)` 的现有值；同样用 GREATEST 保证只增不减。 */
const ALIGN_SQL = `
  INSERT INTO code_sequences (prefix, period, last_no)
  VALUES (?, ?, ?)
  ON CONFLICT (prefix, period)
  DO UPDATE SET last_no = GREATEST(code_sequences.last_no, EXCLUDED.last_no)
  RETURNING last_no
`;

function sourcePattern(prefix: string): RegExp {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`^${escaped}-(?:(\\d{8})-)?(\\d+)$`, 'u');
}

/**
 * 只读业务表（`dryRun` 时完全不写），按 `(prefix, period)` 取最大序号。
 * 返回将调整的行；`previous` 是 `code_sequences` 当前值，`next` 是执行后的目标值。
 */
export async function alignCodeSequences(
  connection: DatabaseConnection,
  options: { readonly dryRun?: boolean } = {},
): Promise<CodeAlignResult> {
  const dryRun = options.dryRun === true;
  return await connection.transaction(async (tx) => {
    const knex = await tx.client<Knex>();
    const adjustments: CodeAlignRow[] = [];
    for (const source of CODE_NUMBER_SOURCES) {
      const pattern = sourcePattern(source.prefix);
      const rows = await knex
        .select({ code: source.column })
        .from(source.table)
        .where(source.column, 'like', `${source.prefix}-%`);
      const maxByPeriod = new Map<string, number>();
      for (const row of rows as readonly { code?: string | null }[]) {
        const code = typeof row.code === 'string' ? row.code : '';
        const match = pattern.exec(code);
        if (match === null) continue;
        const serial = Number(match[2]);
        if (!Number.isSafeInteger(serial) || serial < 1) continue;
        const period = match[1] ?? '';
        const current = maxByPeriod.get(period) ?? 0;
        if (serial > current) maxByPeriod.set(period, serial);
      }
      for (const [period, max] of maxByPeriod) {
        const existing = await knex('code_sequences')
          .where({ prefix: source.prefix, period })
          .first<SequenceRow>('last_no');
        const previous = existing === undefined ? 0 : Number(existing.last_no);
        if (max <= previous) continue;
        if (dryRun) {
          adjustments.push({ prefix: source.prefix, period, previous, next: max });
          continue;
        }
        const result = await knex.raw<{ rows?: readonly SequenceRow[] }>(
          ALIGN_SQL,
          [source.prefix, period, max],
        );
        // GREATEST 可能保留了并发发号抬高的值：按库里真实结果报告。
        const next = Number(result.rows?.[0]?.last_no);
        if (!Number.isSafeInteger(next) || next <= previous) continue;
        adjustments.push({ prefix: source.prefix, period, previous, next });
      }
    }
    adjustments.sort((left, right) =>
      left.prefix.localeCompare(right.prefix) || left.period.localeCompare(right.period),
    );
    return { dryRun, adjustments };
  });
}
