import type { Knex } from 'knex';

import { roundAmount } from './doc-amounts.js';
import { stateOfRecon } from './recon-status.js';

/**
 * R-065 回写：订单的已付 / 已到票 / 已收按订单重算。
 *
 * 口径是「状态 confirmed 的财务单行按订单汇总」：
 * - 直接指向订单的行全额计入该订单；
 * - 经对账单登记的行，按「各订单在这张对账单里的快照金额占比」分摊到订单。占比的依据是
 *   `recon_snapshot_lines` 的来源单据（`stock_docs.source_type` + `source_id`）：某订单的
 *   占比 = 该订单来源单据的快照金额之和 ÷ 整张对账单的快照金额之和。
 * - 每张订单分到的金额 = 该笔金额 × 占比，按分向下取整；余数不分（钱只能少报，不能多报）。
 * - 一张对账单只要有来源单据指不到订单，整张对账单登记的金额都不回写（记 0），不猜比例；
 *   同时记一行只含对账单 id 与原因码的服务端日志。
 *
 * 回写仍是重算：先加锁，再求和写回。重复执行、作废、并发都不会漂。
 */

type PurchaseKind = 'expense' | 'invoiceReceipt';
type SalesKind = 'income' | 'saleInvoice';
type ReconSide = 'payable' | 'receivable';

/** 服务端日志的最小接口；没有 loggingToken 时回退 console。只记 id 与原因码。 */
export interface WriteBackLogger {
  warn(bindings: Record<string, unknown>, message: string): void;
}

interface OrderWriteBack {
  readonly header: string;
  readonly lines: string;
  readonly linkColumn: string;
  readonly writeBack: string;
  /** 这张财务单回写到对账单的哪一列。 */
  readonly reconColumn: string;
}

const PURCHASE_ORDER: Readonly<Record<PurchaseKind, OrderWriteBack>> = {
  expense: {
    header: 'expense_records', lines: 'expense_record_lines',
    linkColumn: 'purchase_order_id', writeBack: 'paid_amount',
    reconColumn: 'reconciled_paid_amount',
  },
  invoiceReceipt: {
    header: 'invoice_receipt_records', lines: 'invoice_receipt_record_lines',
    linkColumn: 'purchase_order_id', writeBack: 'invoiced_amount',
    reconColumn: 'reconciled_invoice_amount',
  },
};

const SALES_ORDER: Readonly<Record<SalesKind, OrderWriteBack>> = {
  income: {
    header: 'income_records', lines: 'income_record_lines',
    linkColumn: 'sales_order_id', writeBack: 'received_amount',
    reconColumn: 'reconciled_income_amount',
  },
  saleInvoice: {
    header: 'sale_invoice_records', lines: 'sale_invoice_record_lines',
    linkColumn: 'sales_order_id', writeBack: 'invoiced_amount',
    reconColumn: 'reconciled_invoice_amount',
  },
};

const RECON_SIDE: Readonly<Record<ReconSide, { linkColumn: string; reconTable: string; sourceType: string }>> = {
  payable: {
    linkColumn: 'payable_recon_id', reconTable: 'payable_recons', sourceType: 'purchase_order',
  },
  receivable: {
    linkColumn: 'receivable_recon_id', reconTable: 'receivable_recons', sourceType: 'sales_order',
  },
};

const SKIP_SOURCE_UNMAPPED = 'source-unmapped';
const SKIP_SNAPSHOT_AMOUNT_ZERO = 'snapshot-amount-zero';
const SKIP_LOG_MESSAGE = 'recon writeback skipped: snapshot cannot be fully allocated to orders';

const num = (value: unknown): number => Number(value);
/** 金额按分取整：列是 decimal(18,2)，分是最小单位。 */
const centsOf = (value: unknown): number => Math.round(num(value) * 100);

/**
 * 所有回写入口**唯一**的加锁点：先锁对账单头，再锁订单头；两类目标都按 id 排序后逐行加锁。
 *
 * 顺序固定是为了避免并发反向加锁造成的 40P01：收入 / 开票 / 支出 / 到票的 confirm 与
 * void、应付与应收对账单的 void 全部走这里，**不许在别处写 `for update`**。
 * 排序是为了让两张共享订单的对账单并发重算时也按同一顺序拿锁。
 */
export async function lockWriteBackTargets(
  knex: Knex,
  side: ReconSide,
  reconIds: readonly string[],
  orderIds: readonly string[],
): Promise<void> {
  const reconTable = RECON_SIDE[side].reconTable;
  for (const reconId of [...new Set(reconIds)].sort()) {
    if (reconId === '') continue;
    await knex.raw(`select id from ${reconTable} where id = ? for update`, [reconId]);
  }
  const orderTable = side === 'payable' ? 'purchase_orders' : 'sales_orders';
  for (const orderId of [...new Set(orderIds)].sort()) {
    if (orderId === '') continue;
    await knex.raw(`select id from ${orderTable} where id = ? for update`, [orderId]);
  }
}

/** 对账单快照的来源单据指回的订单 id；只用于决定重算哪些订单，不参与分摊判断。 */
async function orderIdsOfRecons(
  knex: Knex,
  side: ReconSide,
  reconIds: readonly string[],
): Promise<string[]> {
  const ids = [...new Set(reconIds.filter((id) => id !== ''))];
  if (ids.length === 0) return [];
  const rows = await knex('recon_snapshot_lines')
    .join('stock_docs', 'stock_docs.id', 'recon_snapshot_lines.source_doc_id')
    .distinct('stock_docs.source_id as order_id')
    .whereIn('recon_snapshot_lines.recon_id', ids)
    .where('stock_docs.source_type', RECON_SIDE[side].sourceType)
    .whereNotNull('stock_docs.source_id')
    .whereNot('stock_docs.source_id', '');
  return (rows as readonly { order_id: string }[]).map((row) => row.order_id);
}

/** 分摊到这些订单的对账单：重算某张订单时要把所有触及它的对账单都算进来，不能只看本次单据的引用。 */
async function reconIdsOfOrders(
  knex: Knex,
  side: ReconSide,
  orderIds: readonly string[],
): Promise<string[]> {
  const ids = [...new Set(orderIds.filter((id) => id !== ''))];
  if (ids.length === 0) return [];
  const rows = await knex('recon_snapshot_lines')
    .join('stock_docs', 'stock_docs.id', 'recon_snapshot_lines.source_doc_id')
    .distinct('recon_snapshot_lines.recon_id as recon_id')
    .whereIn('stock_docs.source_id', ids)
    .where('stock_docs.source_type', RECON_SIDE[side].sourceType);
  return (rows as readonly { recon_id: string }[]).map((row) => row.recon_id);
}

interface SnapshotRow {
  recon_id: string;
  amount: string | number | null;
  source_type: string | null;
  source_id: string | null;
}

/**
 * 每张 confirmed 对账单的占比；来源单据有任何一个指不到订单、或快照金额合计为 0 的，
 * 整张不进结果（登记金额一律记 0），并记一行原因码日志。
 */
async function reconShares(
  knex: Knex,
  side: ReconSide,
  reconIds: readonly string[],
  logger: WriteBackLogger | undefined,
): Promise<Map<string, ReconShare>> {
  const ids = [...new Set(reconIds.filter((id) => id !== ''))];
  if (ids.length === 0) return new Map();
  const recon = RECON_SIDE[side];
  const confirmedRows = await knex(recon.reconTable)
    .select('id').whereIn('id', ids).where({ status: 'confirmed' }) as readonly { id: string }[];
  const confirmedIds = confirmedRows.map((row) => row.id);
  if (confirmedIds.length === 0) return new Map();
  const rows = await knex('recon_snapshot_lines')
    .leftJoin('stock_docs', 'stock_docs.id', 'recon_snapshot_lines.source_doc_id')
    .select(
      'recon_snapshot_lines.recon_id as recon_id',
      'recon_snapshot_lines.tax_included_amount as amount',
      'stock_docs.source_type as source_type',
      'stock_docs.source_id as source_id',
    )
    .whereIn('recon_snapshot_lines.recon_id', confirmedIds) as readonly SnapshotRow[];

  const grouped = new Map<string, { total: number; byOrder: Map<string, number>; unmapped: boolean }>();
  for (const id of confirmedIds) grouped.set(id, { total: 0, byOrder: new Map(), unmapped: false });
  for (const row of rows) {
    const group = grouped.get(row.recon_id);
    if (group === undefined) continue;
    group.total += centsOf(row.amount);
    if (row.source_type !== recon.sourceType || row.source_id === null || row.source_id === '') {
      group.unmapped = true;
      continue;
    }
    group.byOrder.set(row.source_id, (group.byOrder.get(row.source_id) ?? 0) + centsOf(row.amount));
  }

  const shares = new Map<string, ReconShare>();
  for (const [reconId, group] of grouped) {
    if (group.unmapped) {
      logger?.warn(
        { event: 'finance-recon-writeback-skip', reconId, reason: SKIP_SOURCE_UNMAPPED },
        SKIP_LOG_MESSAGE,
      );
      continue;
    }
    if (group.total <= 0) {
      logger?.warn(
        { event: 'finance-recon-writeback-skip', reconId, reason: SKIP_SNAPSHOT_AMOUNT_ZERO },
        SKIP_LOG_MESSAGE,
      );
      continue;
    }
    shares.set(reconId, { total: group.total, byOrder: group.byOrder });
  }
  return shares;
}

interface ReconShare {
  /** 整张对账单快照金额之和，单位分。 */
  readonly total: number;
  /** 订单 → 该订单来源单据的快照金额之和，单位分。 */
  readonly byOrder: ReadonlyMap<string, number>;
}

/**
 * 经对账单登记的行按订单分摊到的金额（分）。每行单独向下取整，余数丢弃；
 * 分摊不出来的对账单不计入任何订单。
 */
async function reconAllocatedCents(
  knex: Knex,
  side: ReconSide,
  config: OrderWriteBack,
  reconIds: readonly string[],
  logger: WriteBackLogger | undefined,
): Promise<Map<string, number>> {
  const shares = await reconShares(knex, side, reconIds, logger);
  if (shares.size === 0) return new Map();
  const reconLink = RECON_SIDE[side].linkColumn;
  const rows = await knex(`${config.lines} as l`)
    .join(`${config.header} as r`, 'r.id', 'l.record_id')
    .select(`l.${reconLink} as recon_id`, 'l.amount')
    .whereIn(`l.${reconLink}`, [...shares.keys()])
    .where('r.status', 'confirmed') as readonly { recon_id: string; amount: string | number }[];

  const allocated = new Map<string, number>();
  for (const row of rows) {
    const share = shares.get(row.recon_id);
    if (share === undefined) continue;
    const lineCents = centsOf(row.amount);
    for (const [orderId, orderCents] of share.byOrder) {
      const part = Math.floor((lineCents * orderCents) / share.total);
      if (part === 0) continue;
      allocated.set(orderId, (allocated.get(orderId) ?? 0) + part);
    }
  }
  return allocated;
}

/** 对账单两列核销额（调用前已由 lockWriteBackTargets 锁住对账单头）。 */
async function writeBackReconColumns(
  knex: Knex,
  side: ReconSide,
  config: OrderWriteBack,
  reconIds: readonly string[],
): Promise<void> {
  const recon = RECON_SIDE[side];
  for (const reconId of [...new Set(reconIds)].sort()) {
    if (reconId === '') continue;
    const result = await knex.raw<{ rows?: readonly { total: string | number }[] }>(
      `select coalesce(sum(l.amount), 0) as total
         from ${config.lines} l
         join ${config.header} r on r.id = l.record_id
         join ${recon.reconTable} p on p.id = l.${recon.linkColumn}
        where l.${recon.linkColumn} = ? and r.status = 'confirmed' and p.status = 'confirmed'`,
      [reconId],
    );
    const total = roundAmount(num(result.rows?.[0]?.total ?? 0), 2);
    await knex(recon.reconTable).where({ id: reconId }).update({
      [config.reconColumn]: total, updated_at: new Date(),
    });
    const firstColumn = side === 'payable' ? 'reconciled_paid_amount' : 'reconciled_income_amount';
    const row = await knex<Record<string, string | number>>(recon.reconTable)
      .select('period_amount', firstColumn, 'reconciled_invoice_amount')
      .where('id', reconId).first();
    if (row !== undefined) {
      await knex(recon.reconTable).where({ id: reconId }).update({
        recon_status: stateOfRecon(
          num(row.period_amount), num(row[firstColumn]), num(row.reconciled_invoice_amount),
        ),
      });
    }
  }
}

interface Plan {
  /** 要重算的订单：直接引用的 + 对账单来源指回的。 */
  readonly orderIds: readonly string[];
  /** 要加锁的对账单：本次单据引用的 + 触及这些订单的（分摊要用）。 */
  readonly reconIds: readonly string[];
  /** 需要重算核销列的对账单：本次单据真正引用的那些。 */
  readonly ownReconIds: readonly string[];
}

async function planWriteBack(
  knex: Knex,
  side: ReconSide,
  orderIds: readonly string[],
  reconIds: readonly string[],
): Promise<Plan> {
  const reconOrderIds = await orderIdsOfRecons(knex, side, reconIds);
  const involvedOrderIds = [...new Set([...orderIds, ...reconOrderIds])].filter((id) => id !== '');
  const touchingRecons = await reconIdsOfOrders(knex, side, involvedOrderIds);
  return {
    orderIds: involvedOrderIds,
    reconIds: [...new Set([...reconIds, ...touchingRecons])].filter((id) => id !== ''),
    ownReconIds: [...new Set(reconIds)].filter((id) => id !== ''),
  };
}

async function writeBackKind(
  knex: Knex,
  side: ReconSide,
  config: OrderWriteBack,
  orderIds: readonly string[],
  reconIds: readonly string[],
  logger: WriteBackLogger | undefined,
): Promise<void> {
  const plan = await planWriteBack(knex, side, orderIds, reconIds);
  // 所有入口的唯一加锁点：先对账单、后订单，均按 id 排序。
  await lockWriteBackTargets(knex, side, plan.reconIds, plan.orderIds);
  await writeBackReconColumns(knex, side, config, plan.ownReconIds);
  const allocated = await reconAllocatedCents(knex, side, config, plan.reconIds, logger);
  const orderTable = side === 'payable' ? 'purchase_orders' : 'sales_orders';
  for (const orderId of [...plan.orderIds].sort()) {
    const result = await knex.raw<{ rows?: readonly { total: string | number }[] }>(
      `select coalesce(sum(l.amount), 0) as total
         from ${config.lines} l
         join ${config.header} r on r.id = l.record_id
        where l.${config.linkColumn} = ? and r.status = 'confirmed'`,
      [orderId],
    );
    const totalCents = centsOf(result.rows?.[0]?.total ?? 0) + (allocated.get(orderId) ?? 0);
    await knex(orderTable).where({ id: orderId }).update({
      [config.writeBack]: roundAmount(totalCents / 100, 2),
      updated_at: new Date(),
    });
  }
}

/** 采购订单的已付 / 已到票 + 应付对账单的两列核销额；唯一加锁点是 lockWriteBackTargets。 */
export async function writeBackPurchaseOrders(
  knex: Knex,
  kind: PurchaseKind,
  orderIds: readonly string[],
  reconIds: readonly string[],
  logger?: WriteBackLogger,
): Promise<void> {
  await writeBackKind(knex, 'payable', PURCHASE_ORDER[kind], orderIds, reconIds, logger);
}

/** 销售订单的已收 / 已到票 + 应收对账单的两列核销额；唯一加锁点是 lockWriteBackTargets。 */
export async function writeBackSalesOrders(
  knex: Knex,
  kind: SalesKind,
  orderIds: readonly string[],
  reconIds: readonly string[],
  logger?: WriteBackLogger,
): Promise<void> {
  await writeBackKind(knex, 'receivable', SALES_ORDER[kind], orderIds, reconIds, logger);
}
