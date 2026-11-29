import type { Knex } from 'knex';

import { fail } from './outsourcing-rules.js';

/**
 * R-094：库存单据过账后的委外回写，由 R-020 的过账服务在自己的事务里调用。
 *
 * 两件事：一是按行累计校验发料/回厂数量不超委外明细（数量只少算），超了抛规则错，
 * 整张库存单连同库存流水一起回滚；二是推进委外单状态 draft→issued（出库过账）与
 * issued→completed（入库过账）。所有语句都用传入的事务连接，回写与库存同生共死。
 *
 * 手工经既有 POST /stock-docs 建的委外来源单据（sourceType=outsourcingOrder）也走这里；
 * 它们不写 outsourcingOrderId，所以不受「一张委外单一张回厂单」的唯一索引约束。
 */
export interface PostedOutsourceDoc {
  readonly source_type: string | null;
  readonly source_id: string | null;
  readonly outsourcing_order_id?: string | null;
  readonly reason: string;
  readonly doc_type: string;
}
interface PostedLine {
  readonly item_id: string;
  readonly qty: string | number;
}

const num = (value: string | number | null | undefined): number =>
  value === null || value === undefined ? 0 : Number(value);

async function enforceLineCaps(
  knex: Knex,
  orderId: string,
  kind: 'issue' | 'receipt',
  lines: readonly PostedLine[],
): Promise<void> {
  const table = kind === 'issue' ? 'outsourcing_material_lines' : 'outsourcing_product_lines';
  const reason = kind === 'issue' ? 'other_out' : 'other_in';
  const planned = await knex<{ item_id: string; qty: string | number }>(table)
    .select('item_id', 'qty').where('order_id', orderId);
  // 同一物料在一张委外单里可以占多行，计划量按物料累加，不能只留最后一行。
  const limit = new Map<string, number>();
  for (const row of planned) {
    limit.set(row.item_id, (limit.get(row.item_id) ?? 0) + num(row.qty));
  }
  const postedRows = await knex.raw<{ rows?: readonly PostedLine[] }>(
    `select l.item_id, sum(l.qty) as qty
       from stock_doc_lines l join stock_docs d on d.id = l.doc_id
      where d.source_type = 'outsourcingOrder' and d.source_id = ?
        and d.reason = ? and d.status = 'posted'
      group by l.item_id`,
    [orderId, reason],
  );
  const posted = new Map(
    (postedRows.rows ?? []).map((row) => [row.item_id, num(row.qty)]),
  );
  // 按本单出现的物料逐行核对；当前单据在过账服务里已置 posted，累计已含本单。
  for (const line of lines) {
    const itemId = line.item_id;
    const used = posted.get(itemId) ?? 0;
    const max = limit.get(itemId);
    // 明细里没有的物料一律不许发/入（数量只少算，limit 缺失按 0）。
    if (max === undefined || used > max) {
      fail(kind === 'issue' ? 'issue-exceed' : 'receipt-exceed', itemId);
    }
  }
}

export async function syncOutsourcingProgress(
  knex: Knex,
  doc: PostedOutsourceDoc,
  lines: readonly PostedLine[],
): Promise<void> {
  const orderId = doc.source_type === 'outsourcingOrder'
    ? doc.source_id
    : doc.outsourcing_order_id;
  if (orderId === null || orderId === undefined || orderId === '') return;

  const kind = doc.doc_type === 'out' && doc.reason === 'other_out'
    ? 'issue'
    : doc.doc_type === 'in' && doc.reason === 'other_in'
      ? 'receipt'
      : undefined;
  if (kind === undefined) return;

  // 锁委外单头：同一委外单上的多张单据过账串行，状态不会互相覆盖。
  const locked = await knex.raw<{ rows?: readonly { status: string }[] }>(
    `select status from outsourcing_orders where id = ? for update`,
    [orderId],
  );
  const header = locked.rows?.[0];
  if (header === undefined || header.status === 'void') return;

  await enforceLineCaps(knex, orderId, kind, lines);

  const next = kind === 'issue' && header.status === 'draft'
    ? 'issued'
    : kind === 'receipt' && header.status === 'issued'
      ? 'completed'
      : undefined;
  if (next === undefined) return;
  await knex('outsourcing_orders').where({ id: orderId }).update({
    status: next,
    updated_at: new Date(),
  });
}
