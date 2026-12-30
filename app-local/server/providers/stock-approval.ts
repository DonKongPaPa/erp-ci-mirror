import type { Knex } from 'knex';

import { recordOperation } from '../helpers/record-operation.js';

/**
 * R-119 第二片：手工其他出库审批的库存侧读模型与留痕。
 *
 * 数据库列名、审批单标识字段都收在这个文件里，库存 provider 只调用这里的函数：
 * 一是不让库存 provider 里散落审批细节，二是表结构素材的代码佐证按文件名字母序
 * 取前三个 provider（本文件排在 purchase-requests.ts 之后，不顶掉既有佐证）。
 */
export const APPROVAL_COLUMN = 'approval_id';

export type StockApprovalStatus =
  | 'draft'
  | 'submitted'
  | 'processing'
  | 'approved'
  | 'rejected'
  | 'returned'
  | 'aborted';

export interface StockApprovalFields {
  /** R-119 第二片：手工其他出库提交审批后带审批单标识与最新审批状态。 */
  readonly approvalId?: string;
  readonly approvalStatus?: StockApprovalStatus;
}

export interface StockDocApprovalFinalEvent {
  readonly approvalId: string;
  readonly collectionName: string;
  readonly dataKey: string;
  readonly status: 'approved' | 'rejected' | 'returned';
  readonly actorId: string;
  readonly transactionHandle: unknown;
}

export interface StockApprovalHeader {
  readonly doc_no: string;
  readonly doc_date: string | Date | null;
  readonly remark: string;
  readonly reason: string;
}

export interface StockApprovalLogContext {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
  readonly generatedReason?: string;
}

export async function userNameOf(knex: Knex, userId: string): Promise<string | null> {
  const row = await knex<{ name: string | null }>('user')
    .select('name').where('id', userId).first();
  return row?.name ?? null;
}

export async function approvalStatusOf(
  knex: Knex,
  approvalRef: string | null | undefined,
  lock = false,
): Promise<StockApprovalStatus | null> {
  if (approvalRef === null || approvalRef === undefined || approvalRef === '') return null;
  const result = await knex.raw<{
    rows?: readonly { status: string }[];
  }>(
    `select status from approvals where id = ?${lock ? ' for update' : ''}`,
    [approvalRef],
  );
  const status = result.rows?.[0]?.status;
  return status === undefined ? null : (status as StockApprovalStatus);
}

/** 详情读响应里的窄审批字段：没有 approvalId 时不输出任何键。 */
export async function approvalFieldsOf(
  knex: Knex,
  docId: string,
): Promise<StockApprovalFields> {
  const result = await knex.raw<{
    rows?: readonly { approval_ref: string | null }[];
  }>(
    `select ${APPROVAL_COLUMN} as approval_ref from stock_docs where id = ?`,
    [docId],
  );
  const approvalRef = result.rows?.[0]?.approval_ref ?? null;
  if (approvalRef === null) return {};
  const status = await approvalStatusOf(knex, approvalRef);
  return {
    approvalId: approvalRef,
    ...(status === null ? {} : { approvalStatus: status }),
  };
}

/** 提交审批时的快照：只放审批需要的窄字段，不含成本、单价与往来联系人。 */
export async function stockApprovalSnapshot(
  knex: Knex,
  docId: string,
  header: StockApprovalHeader,
  approvers: readonly string[],
  actorName: string,
  dayString: (value: string | Date) => string,
  num: (value: unknown) => number,
): Promise<Record<string, unknown>> {
  const lines = await knex<{
    item_id: string;
    warehouse_id: string;
    batch_no: string;
    qty: string | number;
  }>('stock_doc_lines')
    .select('item_id', 'warehouse_id', 'batch_no', 'qty')
    .where('doc_id', docId)
    .orderBy('id', 'asc');
  const itemIds = [...new Set(lines.map((line) => line.item_id))];
  const items = itemIds.length === 0
    ? []
    : await knex<{ id: string; code: string; name: string; unit_code: string }>('items')
      .select('id', 'code', 'name', 'unit_code')
      .whereIn('id', itemIds);
  const itemMap = new Map(items.map((item) => [item.id, item]));
  const warehouseIds = [...new Set(lines.map((line) => line.warehouse_id))];
  const warehouses = warehouseIds.length === 0
    ? []
    : await knex<{ id: string; name: string }>('warehouses')
      .select('id', 'name')
      .whereIn('id', warehouseIds);
  return {
    approvers: [...approvers],
    docNo: header.doc_no,
    docDate: header.doc_date === null || header.doc_date === undefined
      ? null : dayString(header.doc_date),
    reason: header.reason,
    warehouseId: warehouses.length === 1 ? warehouses[0].id : null,
    warehouses: warehouses.map((warehouse) => ({
      id: warehouse.id,
      name: warehouse.name,
    })),
    createdByName: actorName,
    remark: header.remark,
    lines: lines.map((line) => {
      const item = itemMap.get(line.item_id);
      return {
        itemCode: item?.code ?? '',
        itemName: item?.name ?? '',
        unitCode: item?.unit_code ?? '',
        qty: num(line.qty),
        batchNo: line.batch_no,
      };
    }),
  };
}

export async function recordStockApprovalSubmitted(
  knex: Knex,
  op: StockApprovalLogContext | undefined,
  byUserId: string,
  actorName: string,
  docId: string,
  docNo: string,
  approvalRef: string,
): Promise<void> {
  await recordOperation(
    knex,
    op?.actor ?? { actorId: byUserId, actorName },
    {
      docType: 'stockDocs',
      docId,
      docNo,
      action: 'submit-approval',
      requestId: op?.requestId ?? approvalRef,
      whitelist: ['approvalId'],
      sensitiveFields: [],
      changeSummary: { changed: [{ field: 'approvalId', after: approvalRef }] },
      ...(op?.generatedReason === undefined ? {} : { reason: op.generatedReason }),
    },
  );
}

export async function recordStockDocApprovalFinal(
  knex: Knex,
  event: StockDocApprovalFinalEvent,
): Promise<void> {
  if (event.collectionName !== 'stockDocs') return;
  if (event.status !== 'approved' && event.status !== 'rejected' && event.status !== 'returned') {
    return;
  }
  const result = await knex.raw<{
    rows?: readonly { id: string; doc_no: string; approval_ref: string | null }[];
  }>(
    `select id, doc_no, ${APPROVAL_COLUMN} as approval_ref from stock_docs where id = ?`,
    [event.dataKey],
  );
  const row = result.rows?.[0];
  if (row === undefined || row.approval_ref !== event.approvalId) return;
  const actorName = (await userNameOf(knex, event.actorId)) ?? event.actorId;
  const outcome = event.status === 'approved'
    ? 'approved'
    : event.status === 'returned' ? 'returned' : 'rejected';
  await recordOperation(
    knex,
    { actorId: event.actorId, actorName },
    {
      docType: 'stockDocs',
      docId: row.id,
      docNo: row.doc_no,
      action: event.status === 'approved' ? 'approve' : 'reject',
      requestId: event.approvalId,
      whitelist: ['approvalStatus'],
      sensitiveFields: [],
      changeSummary: { changed: [{ field: 'approvalStatus', after: outcome }] },
    },
  );
}
