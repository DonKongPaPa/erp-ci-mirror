import type { Knex } from 'knex';

import { roundAmount } from './doc-amounts.js';
import { stateOfRecon } from './recon-status.js';

/**
 * R-065 回写：订单的已付 / 已到票 / 已收按订单重算。
 *
 * 用户 2026-12-03 裁决：对账单上逐单写明核销金额，推翻原按快照金额推算每单金额的做法。
 * - 直接指向订单的 confirmed 财务单行全额计入该订单；
 * - 经 confirmed 对账单登记的行，按对账快照明细上的 `settled_amount` 逐单回写：
 *   某订单的金额 = 该订单来源单据所在快照行的明示核销金额之和。
 * - 快照行的 `settled_amount` 是 null（没填）就不回写该订单；不回落、不推算、不取整。
 * - 一张对账单只要有来源单据指不到订单，那一行不回写，并记一行只含对账单 id 与原因码的日志。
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

const SKIP_SETTLED_UNMAPPED = 'settled-source-unmapped';
const SKIP_LOG_MESSAGE = 'recon writeback skipped: settled line cannot be mapped to an order';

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

/** 对账单快照的来源单据指回的订单 id；只用于决定重算哪些订单。 */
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

/** 触及这些订单的对账单：重算某张订单时要把所有相关对账单都算进来，不能只看本次单据的引用。 */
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

interface SettledRow {
  recon_id: string;
  amount: string | number | null;
  source_type: string | null;
  source_id: string | null;
}

/**
 * confirmed 对账单的明示核销金额，按订单汇总（单位分）。
 * 只取填了 `settled_amount` 的快照行；没填的行不参与，也不按快照金额推算。
 */
async function settledByOrder(
  knex: Knex,
  side: ReconSide,
  reconIds: readonly string[],
  logger: WriteBackLogger | undefined,
): Promise<Map<string, number>> {
  const ids = [...new Set(reconIds.filter((id) => id !== ''))];
  if (ids.length === 0) return new Map();
  const recon = RECON_SIDE[side];
  const confirmedIds = (await knex(recon.reconTable)
    .select('id').whereIn('id', ids).where({ status: 'confirmed' }) as readonly { id: string }[])
    .map((row) => row.id);
  if (confirmedIds.length === 0) return new Map();
  const rows = await knex('recon_snapshot_lines')
    .leftJoin('stock_docs', 'stock_docs.id', 'recon_snapshot_lines.source_doc_id')
    .select(
      'recon_snapshot_lines.recon_id as recon_id',
      'recon_snapshot_lines.settled_amount as amount',
      'stock_docs.source_type as source_type',
      'stock_docs.source_id as source_id',
    )
    .whereIn('recon_snapshot_lines.recon_id', confirmedIds)
    .whereNotNull('recon_snapshot_lines.settled_amount') as readonly SettledRow[];

  const byOrder = new Map<string, number>();
  for (const row of rows) {
    if (row.source_type !== recon.sourceType || row.source_id === null || row.source_id === '') {
      logger?.warn(
        { event: 'finance-recon-writeback-skip', reconId: row.recon_id, reason: SKIP_SETTLED_UNMAPPED },
        SKIP_LOG_MESSAGE,
      );
      continue;
    }
    const cents = centsOf(row.amount);
    byOrder.set(row.source_id, (byOrder.get(row.source_id) ?? 0) + cents);
  }
  return byOrder;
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
  /** 要加锁的对账单：本次单据引用的 + 触及这些订单的。 */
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
  const settled = await settledByOrder(knex, side, plan.reconIds, logger);
  const orderTable = side === 'payable' ? 'purchase_orders' : 'sales_orders';
  for (const orderId of [...plan.orderIds].sort()) {
    const result = await knex.raw<{ rows?: readonly { total: string | number }[] }>(
      `select coalesce(sum(l.amount), 0) as total
         from ${config.lines} l
         join ${config.header} r on r.id = l.record_id
        where l.${config.linkColumn} = ? and r.status = 'confirmed'`,
      [orderId],
    );
    const totalCents = centsOf(result.rows?.[0]?.total ?? 0) + (settled.get(orderId) ?? 0);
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
