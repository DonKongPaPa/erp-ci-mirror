import type { Knex } from 'knex';

import type {
  LegacyDomain,
  LegacyRawRow,
  LoadedDomain,
  LoadedExport,
} from './legacy-import.js';
import type {
  LegacyDocDomain,
  LoadedDocDomain,
  LoadedDocExport,
} from './legacy-doc-import.js';

/**
 * R-068 验收第 10 条的对账抽查：导入后按域比对旧导出件与新库。
 *
 * 只回行数、单号与差异码；金额只在内部比合计，报告里不出现金额值，
 * 也不出现客户 / 联系人 / 地址等原始列值。新库一侧一律经
 * `legacy_code_mappings` 关联到目标表，不靠新号或名称猜。
 */

export interface ReconcileInput {
  readonly master?: LoadedExport;
  readonly docs?: LoadedDocExport;
}

export interface ReconcileOptions {
  /** 批次 id 或 idem_key；给了就只展示这一批，找不到直接报错。 */
  readonly batch?: string;
  readonly now?: Date;
}

export type ReconcileCode =
  | 'ROW_COUNT_MISMATCH'
  | 'AMOUNT_MISMATCH'
  | 'DOC_NO_MISSING'
  | 'DOC_NO_EXTRA';

export interface ReconcileBatch {
  readonly id: string;
  readonly idemKey: string;
  readonly phase: string | null;
}

export interface ReconcileDomainResult {
  readonly domain: string;
  readonly kind: 'master' | 'doc';
  readonly oldRows: number;
  readonly newRows: number;
  readonly rowDiff: number;
  readonly amount: 'match' | 'mismatch' | 'not-applicable';
  /** 单据域才有；主数据域为 null。 */
  readonly docNos: {
    readonly old: number;
    readonly new: number;
    readonly missing: readonly string[];
    readonly extra: readonly string[];
  } | null;
  readonly codes: readonly ReconcileCode[];
}

export interface ReconcileReport {
  readonly dir: string;
  readonly exportBatch: string;
  readonly batches: readonly ReconcileBatch[];
  readonly domains: readonly ReconcileDomainResult[];
  readonly codes: readonly ReconcileCode[];
  readonly reconciledAt: string;
}

const MASTER_TARGET: Readonly<Record<Exclude<LegacyDomain, 'stock_opening'>, string>> = {
  item: 'items',
  customer: 'customers',
  supplier: 'suppliers',
  bom: 'boms',
};

const DOC_HEAD: Readonly<Record<LegacyDocDomain, { table: string; docNo: string }>> = {
  purchase_order: { table: 'purchase_orders', docNo: 'order_no' },
  sales_order: { table: 'sales_orders', docNo: 'order_no' },
  stock_in: { table: 'stock_docs', docNo: 'doc_no' },
  stock_out: { table: 'stock_docs', docNo: 'doc_no' },
};

function amountOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function amountKey(value: number): number {
  return Math.round(value * 10_000);
}

function rowAmount(row: LegacyRawRow, key: string): number | null {
  return amountOf(row[key]);
}

function docAmount(row: LegacyRawRow): number | null {
  return rowAmount(row, 'aggregateAmount');
}

function openingCost(row: LegacyRawRow): number | null {
  return rowAmount(row, 'openingCost') ?? rowAmount(row, 'costAmount');
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort((left, right) => left.localeCompare(right));
}

async function masterRows(db: Knex, domain: LoadedDomain): Promise<{
  newRows: number;
  newAmount: number | null;
}> {
  if (domain.domain === 'stock_opening') {
    const mapped = await db('legacy_code_mappings')
      .where({ domain: 'stock_balance' })
      .select<{ new_id: string | null }[]>('new_id');
    const keys = new Set(mapped.map((row) => row.new_id).filter((key): key is string => key !== null));
    const balances = await db('stock_balances')
      .select<{ item_id: string; warehouse_id: string; opening_cost: string | null }[]>(
        'item_id', 'warehouse_id', 'opening_cost',
      );
    const present = balances.filter((row) => keys.has(`${row.item_id}|${row.warehouse_id}`));
    const total = present.reduce((sum, row) => sum + (Number(row.opening_cost) || 0), 0);
    return { newRows: present.length, newAmount: total };
  }
  const table = MASTER_TARGET[domain.domain];
  const count = await db('legacy_code_mappings as m')
    .join(`${table} as t`, 't.id', 'm.new_id')
    .where('m.domain', '=', domain.domain)
    .count<{ count: string }>('* as count')
    .first();
  return { newRows: Number(count?.count ?? 0), newAmount: null };
}

async function docRows(db: Knex, domain: LoadedDocDomain): Promise<{
  newRows: number;
  docNos: string[];
  newAmount: number;
}> {
  const target = DOC_HEAD[domain.domain];
  const rows = await db('legacy_code_mappings as m')
    .join(`${target.table} as t`, 't.id', 'm.new_id')
    .where('m.domain', '=', 'doc')
    .where('m.legacy_key', 'like', `${domain.domain}:%`)
    .select<{ doc_no: string | null; amount: string | null }[]>(
      `t.${target.docNo} as doc_no`, 't.tax_included_total as amount',
    );
  return {
    newRows: rows.length,
    docNos: rows.map((row) => row.doc_no).filter((docNo): docNo is string => docNo !== null),
    newAmount: rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
  };
}

function masterResult(domain: LoadedDomain, newRows: number, newAmount: number | null): ReconcileDomainResult {
  const oldRows = domain.rows.length;
  const amounts = domain.domain === 'stock_opening'
    ? domain.rows.map(openingCost).filter((value): value is number => value !== null)
    : [];
  const oldAmount = amounts.length === 0 ? null : amounts.reduce((sum, value) => sum + value, 0);
  const amount = oldAmount === null || newAmount === null
    ? 'not-applicable'
    : amountKey(oldAmount) === amountKey(newAmount) ? 'match' : 'mismatch';
  const codes: ReconcileCode[] = [];
  if (oldRows !== newRows) codes.push('ROW_COUNT_MISMATCH');
  if (amount === 'mismatch') codes.push('AMOUNT_MISMATCH');
  return {
    domain: domain.domain,
    kind: 'master',
    oldRows,
    newRows,
    rowDiff: oldRows - newRows,
    amount,
    docNos: null,
    codes,
  };
}

function docResult(
  domain: LoadedDocDomain,
  newRows: number,
  newDocNos: readonly string[],
  newAmount: number,
): ReconcileDomainResult {
  const oldRows = domain.docs.length;
  const oldDocNos = domain.docs.map((doc) => doc.key);
  const oldSet = new Set(oldDocNos);
  const newSet = new Set(newDocNos);
  const missing = sorted([...oldSet].filter((docNo) => !newSet.has(docNo)));
  const extra = sorted([...newSet].filter((docNo) => !oldSet.has(docNo)));
  const amounts = domain.docs.map((doc) => docAmount(doc.listRow)).filter((value): value is number => value !== null);
  const oldAmount = amounts.length === 0 ? null : amounts.reduce((sum, value) => sum + value, 0);
  const amount = oldAmount === null ? 'not-applicable' : amountKey(oldAmount) === amountKey(newAmount) ? 'match' : 'mismatch';
  const codes: ReconcileCode[] = [];
  if (oldRows !== newRows) codes.push('ROW_COUNT_MISMATCH');
  if (amount === 'mismatch') codes.push('AMOUNT_MISMATCH');
  if (missing.length > 0) codes.push('DOC_NO_MISSING');
  if (extra.length > 0) codes.push('DOC_NO_EXTRA');
  return {
    domain: domain.domain,
    kind: 'doc',
    oldRows,
    newRows,
    rowDiff: oldRows - newRows,
    amount,
    docNos: { old: oldRows, new: newRows, missing, extra },
    codes,
  };
}

async function resolveBatches(
  db: Knex,
  dirs: readonly string[],
  batch: string | undefined,
): Promise<ReconcileBatch[]> {
  if (batch !== undefined) {
    const found = await db('legacy_import_batches')
      .where((query) => { void query.where('id', '=', batch).orWhere('idem_key', '=', batch); })
      .first<{ id: string }>('id');
    if (found === undefined) throw new Error(`没有找到批次：${batch}`);
  }
  const rows = await db('legacy_import_batches')
    .modify((query) => {
      if (batch !== undefined) {
        void query.andWhere((inner) => {
          void inner.where('id', '=', batch).orWhere('idem_key', '=', batch);
        });
      } else {
        void query.whereIn('dir', [...dirs]);
      }
    })
    .orderBy('idem_key')
    .select<{ id: string; idem_key: string; phase: string | null }[]>('id', 'idem_key', 'phase');
  return rows.map((row) => ({ id: row.id, idemKey: row.idem_key, phase: row.phase }));
}

export async function reconcileLegacyImport(
  db: Knex,
  input: ReconcileInput,
  options: ReconcileOptions = {},
): Promise<ReconcileReport> {
  const dir = input.master?.dir ?? input.docs?.dir;
  if (dir === undefined) throw new Error('reconcile 至少需要一类导出件');
  if (input.master !== undefined && input.docs !== undefined && input.master.dir !== input.docs.dir) {
    throw new Error('主数据与单据导出件不在同一目录，不能放在同一次对账');
  }
  const dirs = new Set<string>([dir]);
  for (const domain of input.master?.domains ?? []) dirs.add(domain.dir);
  for (const domain of input.docs?.domains ?? []) dirs.add(domain.dir);
  const batches = await resolveBatches(db, [...dirs], options.batch);
  const domains: ReconcileDomainResult[] = [];
  for (const domain of input.master?.domains ?? []) {
    const fresh = await masterRows(db, domain);
    domains.push(masterResult(domain, fresh.newRows, fresh.newAmount));
  }
  for (const domain of input.docs?.domains ?? []) {
    const fresh = await docRows(db, domain);
    domains.push(docResult(domain, fresh.newRows, fresh.docNos, fresh.newAmount));
  }
  const codes = sorted(new Set(domains.flatMap((domain) => domain.codes))) as ReconcileCode[];
  return {
    dir,
    exportBatch: input.docs?.exportBatch ?? input.master?.exportBatch ?? '',
    batches,
    domains,
    codes,
    reconciledAt: (options.now ?? new Date()).toISOString(),
  };
}

export function formatReconcileReport(report: ReconcileReport): string {
  const lines = [
    `reconcile dir=${report.dir} exportBatch=${report.exportBatch} domains=${report.domains.length} batches=${report.batches.length} codes=${report.codes.join(',') || 'none'}`,
  ];
  for (const batch of report.batches) {
    lines.push(`batch ${batch.id} ${batch.phase ?? 'unknown'}`);
  }
  for (const domain of report.domains) {
    const rowPart = `oldRows=${domain.oldRows} newRows=${domain.newRows} diff=${domain.rowDiff} amount=${domain.amount}`;
    if (domain.docNos === null) {
      lines.push(`${domain.domain} ${rowPart} codes=${domain.codes.join(',') || 'none'}`);
      continue;
    }
    lines.push(`${domain.domain} ${rowPart} docs=${domain.docNos.old}/${domain.docNos.new} codes=${domain.codes.join(',') || 'none'}`);
    for (const docNo of domain.docNos.missing) lines.push(`${domain.domain} missing=${docNo}`);
    for (const docNo of domain.docNos.extra) lines.push(`${domain.domain} extra=${docNo}`);
  }
  return lines.join('\n');
}
