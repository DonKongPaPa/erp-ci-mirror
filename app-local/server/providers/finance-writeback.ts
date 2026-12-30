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
  /** 这个单据类型有退款标记列 is_refund；回写时退款行按负数计入。 */
  readonly hasRefund: boolean;
}

const PURCHASE_ORDER: Readonly<Record<PurchaseKind, OrderWriteBack>> = {
  expense: {
    header: 'expense_records', lines: 'expense_record_lines',
    linkColumn: 'purchase_order_id', writeBack: 'paid_amount',
    reconColumn: 'reconciled_paid_amount', hasRefund: false,
  },
  invoiceReceipt: {
    header: 'invoice_receipt_records', lines: 'invoice_receipt_record_lines',
    linkColumn: 'purchase_order_id', writeBack: 'invoiced_amount',
    reconColumn: 'reconciled_invoice_amount', hasRefund: false,
  },
};

const SALES_ORDER: Readonly<Record<SalesKind, OrderWriteBack>> = {
  income: {
    header: 'income_records', lines: 'income_record_lines',
    linkColumn: 'sales_order_id', writeBack: 'received_amount',
    reconColumn: 'reconciled_income_amount', hasRefund: true,
  },
  saleInvoice: {
    header: 'sale_invoice_records', lines: 'sale_invoice_record_lines',
    linkColumn: 'sales_order_id', writeBack: 'invoiced_amount',
    reconColumn: 'reconciled_invoice_amount', hasRefund: false,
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
 * 回写里唯一给金额带符号的地方：收入记录的退款行存正数，进合计时乘 −1。
 * 其它地方（明细、页面、合计）都按正数处理。
 */
function signedAmount(config: OrderWriteBack, alias = 'l', headerAlias = 'r'): string {
  return config.hasRefund
    ? `(case when ${headerAlias}.is_refund then -${alias}.amount else ${alias}.amount end)`
    : `${alias}.amount`;
}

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
    .where('recon_snapshot_lines.side', side === 'receivable' ? 'out' : 'in')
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
    .where('recon_snapshot_lines.side', side === 'receivable' ? 'out' : 'in')
    .where('stock_docs.source_type', RECON_SIDE[side].sourceType);
  return (rows as readonly { recon_id: string }[]).map((row) => row.recon_id);
}

interface RefundOrderTotalRow {
  order_id: string;
  total: string | number;
}

interface RefundReconTotalRow {
  recon_id: string;
  total: string | number;
}

interface SettledRow {
  recon_id: string;
  side: string;
  amount: string | number | null;
  source_type: string | null;
  source_id: string | null;
}

interface ReconRefundRow {
  recon_id: string;
  total: string | number;
}

/**
 * 严格认定「对账单的出库快照行都指向同一张销售订单」：
 * 只要有一行指不到销售订单（手工出库、来源为空、单据缺失）或指向多张订单，返回 undefined。
 * 兜底回写、绑对账单退款回写/退款合计与退款确认校验都走这一个口径（补记三 L）。
 */
function strictSalesOrderOfOutRows(rows: readonly {
  readonly side?: string | null;
  readonly source_type: string | null;
  readonly source_id: string | null;
}[]): string | undefined {
  let count = 0;
  const orders = new Set<string>();
  for (const row of rows) {
    if (row.side !== undefined && row.side !== null && row.side !== 'out') continue;
    count += 1;
    if (row.source_type !== 'sales_order' || row.source_id === null || row.source_id === '') {
      return undefined;
    }
    orders.add(row.source_id);
  }
  if (count === 0 || orders.size !== 1) return undefined;
  return [...orders][0];
}

/**
 * confirmed 对账单的核销金额，按订单汇总（单位分）。
 * - 填了 `settled_amount` 的快照行按明示金额计入对应订单；null 与 0 都算「没填」，不按快照金额推算。
 * - 收款侧补白（2026-12-22 小修片 C）：整张对账单的逐单核销金额为空（null 或 0）、
 *   且来源单据里指回订单的行只指向一张销售订单时，把绑定该对账单的已确认收款 / 开票金额全额回写到那张订单。
 *   非订单来源的行（如退货入库单）忽略；指回多张订单时仍只认逐单明示金额，不推算。
 */
async function settledByOrder(
  knex: Knex,
  side: ReconSide,
  config: OrderWriteBack,
  reconIds: readonly string[],
  logger: WriteBackLogger | undefined,
): Promise<Map<string, number>> {
  const ids = [...new Set(reconIds.filter((id) => id !== ''))];
  if (ids.length === 0) return new Map();
  const recon = RECON_SIDE[side];
  const snapshotSide = side === 'receivable' ? 'out' : 'in';
  const confirmedIds = (await knex(recon.reconTable)
    .select('id').whereIn('id', ids).where({ status: 'confirmed' }) as readonly { id: string }[])
    .map((row) => row.id);
  if (confirmedIds.length === 0) return new Map();
  const rows = await knex('recon_snapshot_lines')
    .leftJoin('stock_docs', 'stock_docs.id', 'recon_snapshot_lines.source_doc_id')
    .select(
      'recon_snapshot_lines.recon_id as recon_id',
      'recon_snapshot_lines.side as side',
      'recon_snapshot_lines.settled_amount as amount',
      'stock_docs.source_type as source_type',
      'stock_docs.source_id as source_id',
    )
    .whereIn('recon_snapshot_lines.recon_id', confirmedIds) as readonly SettledRow[];

  const byOrder = new Map<string, number>();
  for (const row of rows) {
    if (row.amount === null) continue;
    // G：只认快照的订单侧行；退货行不参与订单路径/逐单核销。
    if (row.side !== snapshotSide) continue;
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

  if (side !== 'receivable') return byOrder;

  const rowsByRecon = new Map<string, SettledRow[]>();
  for (const row of rows) {
    const list = rowsByRecon.get(row.recon_id) ?? [];
    list.push(row);
    rowsByRecon.set(row.recon_id, list);
  }
  const ordersOfRecon = (reconRows: readonly SettledRow[]): string | undefined =>
    strictSalesOrderOfOutRows(reconRows);
  const fallbackRecons = new Set<string>();
  for (const reconId of confirmedIds) {
    const reconRows = rowsByRecon.get(reconId) ?? [];
    if (reconRows.length === 0) continue;
    const allEmpty = reconRows.every((row) => row.amount === null || centsOf(row.amount) === 0);
    if (!allEmpty) continue;
    const orderId = ordersOfRecon(reconRows);
    if (orderId === undefined) continue;
    const bound = await knex.raw<{ rows?: readonly { total: string | number }[] }>(
      `select coalesce(sum(${signedAmount(config)}), 0) as total
         from ${config.lines} l
         join ${config.header} r on r.id = l.record_id
        where l.${recon.linkColumn} = ? and r.status = 'confirmed'`,
      [reconId],
    );
    const cents = centsOf(bound.rows?.[0]?.total ?? 0);
    if (cents !== 0) byOrder.set(orderId, (byOrder.get(orderId) ?? 0) + cents);
    fallbackRecons.add(reconId);
  }

  // C：绑对账单的已确认退款一律落到唯一出库订单（不看逐单核销金额是否为空）；
  // 全空兜底已把带符号的绑对账单行算进去，这里只补有逐单核销金额的对账单。
  if (config.hasRefund) {
    const remaining = confirmedIds.filter((id) => !fallbackRecons.has(id));
    if (remaining.length > 0) {
      const refundRows = await knex(`${config.lines} as l`)
        .join(`${config.header} as r`, 'r.id', 'l.record_id')
        .whereIn(`l.${recon.linkColumn}`, remaining)
        .where('r.status', 'confirmed')
        .where('r.is_refund', true)
        .groupBy(`l.${recon.linkColumn}`)
        .select(
          `l.${recon.linkColumn} as recon_id`,
          knex.raw('coalesce(sum(l.amount), 0) as total'),
        ) as unknown as readonly ReconRefundRow[];
      const refundCents = new Map(refundRows.map((row) => [row.recon_id, centsOf(row.total)]));
      for (const reconId of remaining) {
        const refund = refundCents.get(reconId) ?? 0;
        if (refund === 0) continue;
        const orderId = ordersOfRecon(rowsByRecon.get(reconId) ?? []);
        if (orderId === undefined) continue;
        byOrder.set(orderId, (byOrder.get(orderId) ?? 0) - refund);
      }
    }
  }
  return byOrder;
}

/**
 * 应收对账单某一列（收款或开票）已登记金额（分）：绑该对账单的已确认行（收入侧退款取负）
 * + 快照出库行订单上的绑订单已确认行（排除绑在别的对账单上的行）。
 * 回写核销列与逐单核销金额上限校验共用这一个函数，同源同号。
 */
export async function receivableReconColumnCents(
  knex: Knex,
  kind: SalesKind,
  reconId: string,
): Promise<number> {
  if (reconId === '') return 0;
  const config = SALES_ORDER[kind];
  const bound = await knex(`${config.lines} as l`)
    .join(`${config.header} as r`, 'r.id', 'l.record_id')
    .where('l.receivable_recon_id', reconId)
    .where('r.status', 'confirmed')
    .select(knex.raw(`coalesce(sum(${signedAmount(config)}), 0) as total`))
    .first() as { total?: string | number } | undefined;
  let totalCents = centsOf(bound?.total ?? 0);
  const orderRows = await knex('recon_snapshot_lines as s')
    .join('stock_docs as d', 'd.id', 's.source_doc_id')
    .distinct('d.source_id as order_id')
    .where('s.recon_id', reconId)
    .where('s.side', 'out')
    .where('d.source_type', 'sales_order')
    .whereNotNull('d.source_id')
    .whereNot('d.source_id', '') as readonly { order_id: string }[];
  const orderIds = [...new Set(orderRows.map((row) => row.order_id))];
  if (orderIds.length > 0) {
    const orderBound = await knex(`${config.lines} as l`)
      .join(`${config.header} as r`, 'r.id', 'l.record_id')
      .whereIn('l.sales_order_id', orderIds)
      .whereNull('l.receivable_recon_id')
      .where('r.status', 'confirmed')
      .select(knex.raw(`coalesce(sum(${signedAmount(config)}), 0) as total`))
      .first() as { total?: string | number } | undefined;
    totalCents += centsOf(orderBound?.total ?? 0);
  }
  return totalCents;
}

const salesKindOf = (config: OrderWriteBack): SalesKind =>
  config === SALES_ORDER.income ? 'income' : 'saleInvoice';

/**
 * 对账单两列核销额（调用前已由 lockWriteBackTargets 锁住对账单头）。
 *
 * 应收侧（R-138 第 3 节）：绑订单的已确认收入 / 开票记录，若订单在这张对账单的快照里，
 * 也计入它对应的核销列。绑对账单与绑订单两条路径互斥（一行只绑一种），
 * 订单集合先去重，同一笔不重复计。
 */
async function writeBackReconColumns(
  knex: Knex,
  side: ReconSide,
  config: OrderWriteBack,
  reconIds: readonly string[],
): Promise<void> {
  const recon = RECON_SIDE[side];
  for (const reconId of [...new Set(reconIds)].sort()) {
    if (reconId === '') continue;
    let totalCents = 0;
    if (side === 'receivable') {
      const headerRow = await knex<{ id: string; status: string }>(recon.reconTable)
        .select('status').where({ id: reconId }).first();
      if (headerRow?.status === 'confirmed') {
        totalCents = await receivableReconColumnCents(knex, salesKindOf(config), reconId);
      }
    } else {
      const result = await knex.raw<{ rows?: readonly { total: string | number }[] }>(
        `select coalesce(sum(${signedAmount(config)}), 0) as total
           from ${config.lines} l
           join ${config.header} r on r.id = l.record_id
           join ${recon.reconTable} p on p.id = l.${recon.linkColumn}
          where l.${recon.linkColumn} = ? and r.status = 'confirmed' and p.status = 'confirmed'`,
        [reconId],
      );
      totalCents = centsOf(result.rows?.[0]?.total ?? 0);
    }
    const total = roundAmount(totalCents / 100, 2);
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
  /** 要加锁与重算核销列的对账单：本次单据引用的 + 触及这些订单的。 */
  readonly reconIds: readonly string[];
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
  };
}

/** 作废预览用：与重算同一套范围（要重算的订单与对账单）。 */
export async function writeBackTargetIds(
  knex: Knex,
  side: ReconSide,
  orderIds: readonly string[],
  reconIds: readonly string[],
): Promise<{ orderIds: string[]; reconIds: string[] }> {
  const plan = await planWriteBack(knex, side, orderIds, reconIds);
  return { orderIds: [...plan.orderIds], reconIds: [...plan.reconIds] };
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
  // I：只有应收侧按订单路径扩大核销列范围；应付侧仍只重算本单据引用的对账单。
  await writeBackReconColumns(knex, side, config, side === 'payable' ? reconIds : plan.reconIds);
  const settled = await settledByOrder(knex, side, config, plan.reconIds, logger);
  const orderTable = side === 'payable' ? 'purchase_orders' : 'sales_orders';
  for (const orderId of [...plan.orderIds].sort()) {
    const result = await knex.raw<{ rows?: readonly { total: string | number }[] }>(
      `select coalesce(sum(${signedAmount(config)}), 0) as total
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


/**
 * 订单的退款合计（正数）：与 sales_orders.received_amount 同口径：
 * 绑订单的已确认退款行 + 单订单对账单（逐单核销金额为空）兜底回写到这张订单的退款行。
 * 只用于响应里的 refundedAmount，不参与回写。
 */
export async function refundedAmountsOfSalesOrders(
  knex: Knex,
  orderIds: readonly string[],
): Promise<Map<string, number>> {
  const ids = [...new Set(orderIds.filter((id) => id !== ''))];
  const result = new Map<string, number>();
  if (ids.length === 0) return result;
  const add = (orderId: string, cents: number): void => {
    if (cents === 0) return;
    result.set(orderId, (result.get(orderId) ?? 0) + cents);
  };
  const amounts = (): Map<string, number> =>
    new Map([...result.entries()].map(([orderId, cents]) => [orderId, roundAmount(cents / 100, 2)]));
  const direct = await knex('income_record_lines as l')
    .join('income_records as r', 'r.id', 'l.record_id')
    .whereIn('l.sales_order_id', ids)
    .where('r.status', 'confirmed')
    .where('r.is_refund', true)
    .groupBy('l.sales_order_id')
    .select('l.sales_order_id as order_id', knex.raw('coalesce(sum(l.amount), 0) as total')) as unknown as
    readonly RefundOrderTotalRow[];
  for (const row of direct) add(row.order_id, centsOf(row.total));

  const refundReconRows = await knex('income_record_lines as l')
    .join('income_records as r', 'r.id', 'l.record_id')
    .join('receivable_recons as p', 'p.id', 'l.receivable_recon_id')
    .where('r.status', 'confirmed')
    .where('r.is_refund', true)
    .where('p.status', 'confirmed')
    .whereNotNull('l.receivable_recon_id')
    .whereNot('l.receivable_recon_id', '')
    .groupBy('l.receivable_recon_id')
    .select(
      'l.receivable_recon_id as recon_id',
      knex.raw('coalesce(sum(l.amount), 0) as total'),
    ) as unknown as readonly ReconRefundRow[];
  if (refundReconRows.length === 0) return amounts();
  const refundReconIds = refundReconRows.map((row) => row.recon_id);
  const snapshotRows = await knex('recon_snapshot_lines as s')
    .leftJoin('stock_docs as d', 'd.id', 's.source_doc_id')
    .select(
      's.recon_id as recon_id',
      's.side as side',
      'd.source_type as source_type',
      'd.source_id as source_id',
    )
    .whereIn('s.recon_id', refundReconIds)
    .where('s.side', 'out') as readonly {
      recon_id: string; side: string; source_type: string | null; source_id: string | null;
    }[];
  const rowsByRecon = new Map<string, typeof snapshotRows[number][]>();
  for (const row of snapshotRows) {
    const list = rowsByRecon.get(row.recon_id) ?? [];
    list.push(row);
    rowsByRecon.set(row.recon_id, list);
  }
  for (const row of refundReconRows) {
    const orderId = strictSalesOrderOfOutRows(rowsByRecon.get(row.recon_id) ?? []);
    if (orderId === undefined || !ids.includes(orderId)) continue;
    add(orderId, centsOf(row.total));
  }
  return amounts();
}

/**
 * 应收对账单的退款合计（正数）：绑这张对账单的已确认退款行 + 快照来源订单上的已确认退款行。
 * 与应收对账单的核销列同一口径（R-138 第 3 节）。
 */
export async function refundedAmountsOfReceivableRecons(
  knex: Knex,
  reconIds: readonly string[],
): Promise<Map<string, number>> {
  const ids = [...new Set(reconIds.filter((id) => id !== ''))];
  const result = new Map<string, number>();
  if (ids.length === 0) return result;
  const confirmedRows = await knex<{ id: string }>('receivable_recons')
    .select('id').whereIn('id', ids).where('status', 'confirmed');
  const activeIds = confirmedRows.map((row) => row.id);
  if (activeIds.length === 0) return result;
  const snapshotRows = await knex('recon_snapshot_lines as s')
    .leftJoin('stock_docs as d', 'd.id', 's.source_doc_id')
    .select(
      's.recon_id as recon_id',
      's.side as side',
      'd.source_type as source_type',
      'd.source_id as source_id',
    )
    .whereIn('s.recon_id', activeIds)
    .where('s.side', 'out') as readonly {
      recon_id: string; side: string; source_type: string | null; source_id: string | null;
    }[];
  const rowsByRecon = new Map<string, typeof snapshotRows[number][]>();
  for (const row of snapshotRows) {
    const list = rowsByRecon.get(row.recon_id) ?? [];
    list.push(row);
    rowsByRecon.set(row.recon_id, list);
  }
  const ordersByRecon = new Map<string, Set<string>>();
  const strictOrderByRecon = new Map<string, string>();
  for (const reconId of activeIds) {
    const rows = rowsByRecon.get(reconId) ?? [];
    const mapped = new Set<string>();
    for (const row of rows) {
      if (row.source_type === 'sales_order' && row.source_id !== null && row.source_id !== '') {
        mapped.add(row.source_id);
      }
    }
    if (mapped.size > 0) ordersByRecon.set(reconId, mapped);
    const strict = strictSalesOrderOfOutRows(rows);
    if (strict !== undefined) strictOrderByRecon.set(reconId, strict);
  }
  const bound = await knex('income_record_lines as l')
    .join('income_records as r', 'r.id', 'l.record_id')
    .whereIn('l.receivable_recon_id', activeIds)
    .where('r.status', 'confirmed')
    .where('r.is_refund', true)
    .groupBy('l.receivable_recon_id')
    .select('l.receivable_recon_id as recon_id', knex.raw('coalesce(sum(l.amount), 0) as total')) as unknown as
    readonly RefundReconTotalRow[];
  const byRecon = new Map(bound.map((row) => [row.recon_id, centsOf(row.total)]));
  const allOrderIds = [...new Set([...ordersByRecon.values()].flatMap((set) => [...set]))];
  const orderRefund = new Map<string, number>();
  if (allOrderIds.length > 0) {
    const rows = await knex('income_record_lines as l')
      .join('income_records as r', 'r.id', 'l.record_id')
      .whereIn('l.sales_order_id', allOrderIds)
      .where('r.status', 'confirmed')
      .where('r.is_refund', true)
      .groupBy('l.sales_order_id')
      .select('l.sales_order_id as order_id', knex.raw('coalesce(sum(l.amount), 0) as total')) as unknown as
      readonly RefundOrderTotalRow[];
    for (const row of rows) orderRefund.set(row.order_id, centsOf(row.total));
  }
  for (const reconId of activeIds) {
    // 绑对账单的退款与订单退款合计同口径：只有严格单订单对账单才把绑对账单退款计入。
    let cents = strictOrderByRecon.has(reconId) ? (byRecon.get(reconId) ?? 0) : 0;
    for (const orderId of ordersByRecon.get(reconId) ?? []) {
      cents += orderRefund.get(orderId) ?? 0;
    }
    if (cents !== 0) result.set(reconId, roundAmount(cents / 100, 2));
  }
  return result;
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
