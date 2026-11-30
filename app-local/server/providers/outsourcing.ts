import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';

import { type OperationLogCall } from '../helpers/operation-log-call.js';
import { recordOperation } from '../helpers/record-operation.js';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';

import { CODE_PREFIXES, codeServiceToken, type CodeService } from './codes.js';
import {
  StockRuleError,
  stockMutationsToken,
  type CreateDocInput,
  type OperationContext,
  type StockLineInput,
  type StockMutations,
} from './inventory.js';
import { fail, OutsourceRuleError, type OutsourceRuleCode } from './outsourcing-rules.js';

/**
 * R-094 第一片：整单委外加工单的读写服务。
 *
 * 建单即在同一事务生成一张 other_out 领料出库草稿，点完成生成一张 other_in 回厂入库草稿，
 * 两者都走 R-020 的出入库单写服务与过账算法，不另写库存流水。发料/回厂按行上限、状态流转
 * 由 outsourcing-progress 挂在过账事务里。加工费只存字段，窄读由路由按 feeView 裁键。
 */
/** R-079 接入批次⑥b：委外单白名单只放日期/状态/仓库/备注，加工费与往来单位只记「改过」。 */
const OPLOG_FIELDS = ['recordDate', 'status', 'remark', 'sourceWarehouseId', 'targetWarehouseId'] as const;
const OPLOG_SENSITIVE = ['processingFee', 'partnerId'] as const;

export type OutsourceStatus = 'draft' | 'issued' | 'completed' | 'void';

export interface Ref { readonly id: string; readonly name: string; }
export interface PartnerRef extends Ref { readonly code: string; }
export interface ItemRef {
  readonly id: string; readonly code: string; readonly name: string;
  readonly itemType: string; readonly unitCode: string;
}

export interface OutsourceLineInput {
  readonly itemId: string;
  readonly batchNo?: string;
  readonly productionDate?: string | null;
  readonly expiryDate?: string | null;
  readonly qty: number;
  readonly note?: string | null;
}
export interface CreateOutsourceInput {
  readonly recordDate: string;
  readonly sourceWarehouseId: string;
  readonly targetWarehouseId: string;
  readonly partnerId: string;
  readonly processingFee?: number | null;
  readonly remark?: string;
  readonly productLines: readonly OutsourceLineInput[];
  readonly materialLines: readonly OutsourceLineInput[];
}
export interface UpdateOutsourceInput {
  readonly recordDate?: string;
  readonly sourceWarehouseId?: string;
  readonly targetWarehouseId?: string;
  readonly partnerId?: string;
  readonly processingFee?: number | null;
  readonly remark?: string;
  readonly productLines?: readonly OutsourceLineInput[];
  readonly materialLines?: readonly OutsourceLineInput[];
}
export interface OutsourceLineRecord extends OutsourceLineInput {
  readonly id: string;
  readonly orderId: string;
  readonly batchNo: string;
  readonly item: ItemRef;
}
export interface OutsourcingOrderRecord {
  readonly id: string;
  readonly docNo: string;
  readonly recordDate: string;
  readonly sourceWarehouseId: string;
  readonly targetWarehouseId: string;
  readonly partnerId: string;
  readonly status: OutsourceStatus;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly partner: PartnerRef;
  readonly sourceWarehouse: Ref;
  readonly targetWarehouse: Ref;
  readonly productLines: readonly OutsourceLineRecord[];
  readonly materialLines: readonly OutsourceLineRecord[];
  /** 只有持 feeView 的会话才有这个键。 */
  readonly processingFee?: number | null;
}
export interface OutsourceListQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: OutsourceStatus;
  readonly partnerId?: string;
  readonly from?: string;
  readonly to?: string;
}
export interface Page<T> { readonly items: readonly T[]; readonly total: number; }

export interface OutsourcingReader {
  list(query: OutsourceListQuery): Promise<Page<Omit<OutsourcingOrderRecord, 'productLines' | 'materialLines'>>>;
  detail(id: string, withFee: boolean): Promise<OutsourcingOrderRecord | undefined>;
  stockDocIds(id: string): Promise<{ issueDocId: string | null; receiptDocId: string | null }>;
}

export interface OutsourcingMutations {
  create(input: CreateOutsourceInput, byUserId: string, transaction?: DatabaseConnection, log?: OperationLogCall): Promise<OutsourcingOrderRecord>;
  update(id: string, input: UpdateOutsourceInput, byUserId: string, log?: OperationLogCall): Promise<OutsourcingOrderRecord>;
  complete(id: string, byUserId: string, log?: OperationLogCall): Promise<{ receiptDocId: string }>;
  void(id: string, byUserId: string, log?: OperationLogCall, reason?: string): Promise<OutsourcingOrderRecord>;
}

interface OrderRow {
  id: string; doc_no: string; record_date: string;
  source_warehouse_id: string; target_warehouse_id: string;
  partner_id: string; processing_fee: string | number | null;
  status: OutsourceStatus; remark: string; created_by_id: string;
  created_at: string | Date; updated_at: string | Date;
}
interface LineRow {
  id: string; order_id: string; item_id: string; batch_no: string;
  production_date: string | null; expiry_date: string | null;
  qty: string | number; note: string | null;
}
interface StockDocIdRow { id: string; reason: string; }

const num = (value: string | number | null | undefined): number =>
  value === null || value === undefined ? 0 : Number(value);
const nullableNum = (value: string | number | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);
const iso = (value: string | Date): string => String(value instanceof Date ? value.toISOString() : value);

function validateLines(lines: readonly OutsourceLineInput[]): void {
  if (lines.length === 0) return fail('qty-invalid', 'lines-empty');
  for (const line of lines) {
    if (typeof line.itemId !== 'string' || line.itemId.trim() === '' ||
        typeof line.qty !== 'number' || !Number.isFinite(line.qty) || line.qty <= 0 ||
        (line.batchNo ?? '').length > 64 || (line.note ?? '').length > 500) {
      return fail('qty-invalid', line.itemId);
    }
    if (line.productionDate && line.expiryDate && line.expiryDate < line.productionDate) {
      return fail('qty-invalid', 'expiry-before-production');
    }
  }
}

async function warehousesOf(
  knex: Knex, ids: readonly string[],
): Promise<Map<string, Ref>> {
  const unique = [...new Set(ids)];
  const rows = await knex<{ id: string; name: string; status: string }>('warehouses')
    .select('id', 'name', 'status').whereIn('id', unique);
  const found = new Map(rows.map((row) => [row.id, row]));
  for (const id of unique) {
    const row = found.get(id);
    if (row === undefined || row.status !== 'active') return fail('warehouse-invalid', id);
  }
  return new Map(rows.map((row) => [row.id, { id: row.id, name: row.name }]));
}

/** R-096：委外加工方按供应商侧校验；名称在实体上。 */
async function supplierOf(knex: Knex, id: string): Promise<PartnerRef> {
  const row = await knex<{ id: string; code: string; name: string; status: string }>('suppliers as s')
    .join('business_entities as e', 'e.id', 's.entity_id')
    .select('s.id as id', 's.code as code', 'e.name as name', 's.status as status')
    .where('s.id', id)
    .first<{ id: string; code: string; name: string; status: string } | undefined>();
  if (row === undefined || row.status !== 'active') {
    return fail('partner-invalid', id);
  }
  return { id: row.id, code: row.code, name: row.name };
}

async function itemsOf(
  knex: Knex, ids: readonly string[],
): Promise<Map<string, ItemRef>> {
  const unique = [...new Set(ids)];
  const rows = await knex<{
    id: string; code: string; name: string; item_type: string; unit_code: string; status: string;
  }>('items').select('id', 'code', 'name', 'item_type', 'unit_code', 'status').whereIn('id', unique);
  const found = new Map(rows.map((row) => [row.id, row]));
  for (const id of unique) {
    const row = found.get(id);
    if (row === undefined || row.status !== 'active') return fail('qty-invalid', `item:${id}`);
  }
  return new Map(rows.map((row) => [row.id, {
    id: row.id, code: row.code, name: row.name,
    itemType: row.item_type, unitCode: row.unit_code,
  }]));
}

async function lineRowsOf(knex: Knex, table: string, orderId: string): Promise<readonly LineRow[]> {
  return await knex<LineRow>(table).where('order_id', orderId).orderBy('id', 'asc');
}

async function lineViews(
  rows: readonly LineRow[],
  items: Map<string, ItemRef>,
): Promise<readonly OutsourceLineRecord[]> {
  return rows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    itemId: row.item_id,
    batchNo: row.batch_no,
    productionDate: row.production_date,
    expiryDate: row.expiry_date,
    qty: num(row.qty),
    note: row.note,
    item: items.get(row.item_id) ?? {
      id: row.item_id, code: '', name: '', itemType: '', unitCode: '',
    },
  }));
}

async function orderView(
  knex: Knex,
  row: OrderRow,
  withFee: boolean,
): Promise<OutsourcingOrderRecord> {
  const [partner, warehouses, products, materials] = await Promise.all([
    supplierOf(knex, row.partner_id),
    warehousesOf(knex, [row.source_warehouse_id, row.target_warehouse_id]),
    lineRowsOf(knex, 'outsourcing_product_lines', row.id),
    lineRowsOf(knex, 'outsourcing_material_lines', row.id),
  ]);
  const items = await itemsOf(knex, [...products, ...materials].map((line) => line.item_id));
  const base: Omit<OutsourcingOrderRecord, 'processingFee'> = {
    id: row.id,
    docNo: row.doc_no,
    recordDate: iso(row.record_date),
    sourceWarehouseId: row.source_warehouse_id,
    targetWarehouseId: row.target_warehouse_id,
    partnerId: row.partner_id,
    status: row.status,
    remark: row.remark,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    partner,
    sourceWarehouse: warehouses.get(row.source_warehouse_id)!,
    targetWarehouse: warehouses.get(row.target_warehouse_id)!,
    productLines: await lineViews(products, items),
    materialLines: await lineViews(materials, items),
  };
  return {
    ...base,
    ...(withFee ? { processingFee: nullableNum(row.processing_fee) } : {}),
  };
}

async function stockDocIds(
  knex: Knex, orderId: string,
): Promise<{ issueDocId: string | null; receiptDocId: string | null }> {
  const rows = await knex<StockDocIdRow>('stock_docs')
    .select('id', 'reason').where('outsourcing_order_id', orderId);
  return {
    issueDocId: rows.find((row) => row.reason === 'other_out')?.id ?? null,
    receiptDocId: rows.find((row) => row.reason === 'other_in')?.id ?? null,
  };
}

function stockLines(
  lines: readonly OutsourceLineInput[],
  warehouseId: string,
): readonly StockLineInput[] {
  return lines.map((line) => ({
    itemId: line.itemId,
    warehouseId,
    batchNo: line.batchNo ?? '',
    qty: line.qty,
    productionDate: line.productionDate ?? null,
    expiryDate: line.expiryDate ?? null,
    note: line.note ?? null,
  }));
}

function mapStockError(error: unknown): never {
  if (error instanceof StockRuleError) {
    if (error.code === 'warehouse-not-found' || error.code === 'warehouse-inactive') {
      fail('warehouse-invalid', error.detail);
    }
    if (error.code === 'partner-mismatch') fail('partner-invalid', error.detail);
    fail('qty-invalid', error.detail);
  }
  throw error;
}

export class DatabaseOutsourcingReader implements OutsourcingReader {
  public constructor(private readonly database: DatabaseManager) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  public async list(query: OutsourceListQuery): Promise<Page<Omit<OutsourcingOrderRecord, 'productLines' | 'materialLines'>>> {
    const knex = await this.knex();
    const builder = knex<OrderRow>('outsourcing_orders').select('*');
    if (query.status !== undefined) void builder.where('status', query.status);
    if (query.partnerId !== undefined) void builder.where('partner_id', query.partnerId);
    if (query.from !== undefined) void builder.where('record_date', '>=', query.from);
    if (query.to !== undefined) void builder.where('record_date', '<=', query.to);
    const total = await builder.clone().clearSelect().count<{ count: string | number }[]>();
    const rows = await builder.orderBy('created_at', 'desc')
      .limit(query.pageSize).offset((query.page - 1) * query.pageSize);
    const items = [];
    for (const row of rows) {
      const full = await orderView(knex, row, false);
      const { productLines: _p, materialLines: _m, ...summary } = full;
      items.push(summary);
    }
    return { items, total: Number(total[0]?.count ?? 0) };
  }

  public async detail(id: string, withFee: boolean): Promise<OutsourcingOrderRecord | undefined> {
    const knex = await this.knex();
    const row = await knex<OrderRow>('outsourcing_orders').where('id', id).first();
    if (row === undefined) return undefined;
    return await orderView(knex, row, withFee);
  }

  public async stockDocIds(id: string): Promise<{ issueDocId: string | null; receiptDocId: string | null }> {
    return await stockDocIds(await this.knex(), id);
  }
}

export class DatabaseOutsourcingMutations implements OutsourcingMutations {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly stockMutations: StockMutations,
  ) {}

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.database.connection()).client<Knex>();
  }

  private async inTransaction<T>(
    transaction: DatabaseConnection | undefined,
    work: (tx: DatabaseConnection) => Promise<T>,
  ): Promise<T> {
    if (transaction !== undefined) return await work(transaction);
    return await this.database.transaction(work);
  }

  private async lockOrder(knex: Knex, id: string): Promise<OrderRow> {
    const result = await knex.raw<{ rows?: readonly OrderRow[] }>(
      `select * from outsourcing_orders where id = ? for update`, [id],
    );
    const row = result.rows?.[0];
    if (row === undefined) return fail('not-found', id);
    return row;
  }

  public async create(
    input: CreateOutsourceInput,
    byUserId: string,
    transaction?: DatabaseConnection,
    log?: OperationLogCall,
  ): Promise<OutsourcingOrderRecord> {
    validateLines(input.productLines);
    validateLines(input.materialLines);
    if (input.remark !== undefined && input.remark.length > 1000) return fail('qty-invalid', 'remark');
    return await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      await warehousesOf(knex, [input.sourceWarehouseId, input.targetWarehouseId]);
      const partner = await supplierOf(knex, input.partnerId);
      await itemsOf(knex, [...input.productLines, ...input.materialLines].map((line) => line.itemId));
      void partner;
      const now = new Date();
      const id = randomUUID();
      const docNo = await this.codes.nextCode(tx, CODE_PREFIXES.outsourcingOrder);
      await knex('outsourcing_orders').insert({
        id,
        doc_no: docNo,
        record_date: input.recordDate,
        source_warehouse_id: input.sourceWarehouseId,
        target_warehouse_id: input.targetWarehouseId,
        partner_id: input.partnerId,
        processing_fee: input.processingFee ?? null,
        status: 'draft',
        remark: input.remark ?? '',
        created_by_id: byUserId,
        created_at: now,
        updated_at: now,
      });
      await this.insertLines(knex, 'outsourcing_product_lines', id, input.productLines);
      await this.insertLines(knex, 'outsourcing_material_lines', id, input.materialLines);
      // 同事务生成领料出库草稿：失败时委外单与明细一起回滚。
      await this.createStockDoc(
        {
          docType: 'out', reason: 'other_out', partnerId: input.partnerId,
          sourceType: 'outsourcingOrder', sourceId: id, outsourcingOrderId: id,
          remark: '委外发料', lines: stockLines(input.materialLines, input.sourceWarehouseId),
        },
        byUserId, tx,
        log === undefined ? undefined : {
          actor: log.actor, requestId: log.requestId,
          generatedReason: `委外加工单 ${docNo} 保存生成`,
        },
      );
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: 'outsourcingOrders', docId: id, docNo,
          action: 'create',
          changeSummary: { changed: [
            { field: 'recordDate', after: input.recordDate },
            { field: 'status', after: 'draft' },
            { field: 'remark', after: input.remark ?? '' },
            { field: 'sourceWarehouseId', after: input.sourceWarehouseId },
            { field: 'targetWarehouseId', after: input.targetWarehouseId },
            { field: 'processingFee', changed: true },
            { field: 'partnerId', changed: true },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
      const row = await this.lockOrder(knex, id);
      return await orderView(knex, row, true);
    });
  }

  public async update(
    id: string,
    input: UpdateOutsourceInput,
    byUserId: string,
    log?: OperationLogCall,
  ): Promise<OutsourcingOrderRecord> {
    if (input.productLines !== undefined) validateLines(input.productLines);
    if (input.materialLines !== undefined) validateLines(input.materialLines);
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const current = await this.lockOrder(knex, id);
      if (current.status !== 'draft') return fail('not-draft', id);
      const sourceWarehouseId = input.sourceWarehouseId ?? current.source_warehouse_id;
      const targetWarehouseId = input.targetWarehouseId ?? current.target_warehouse_id;
      const partnerId = input.partnerId ?? current.partner_id;
      await warehousesOf(knex, [sourceWarehouseId, targetWarehouseId]);
      await supplierOf(knex, partnerId);
      const asInputs = (rows: readonly LineRow[]): readonly OutsourceLineInput[] =>
        rows.map((row) => ({
          itemId: row.item_id, batchNo: row.batch_no, productionDate: row.production_date,
          expiryDate: row.expiry_date, qty: num(row.qty), note: row.note,
        }));
      const productInputs: readonly OutsourceLineInput[] = input.productLines
        ?? asInputs(await lineRowsOf(knex, 'outsourcing_product_lines', id));
      const materialInputs: readonly OutsourceLineInput[] = input.materialLines
        ?? asInputs(await lineRowsOf(knex, 'outsourcing_material_lines', id));
      await itemsOf(knex, [...productInputs, ...materialInputs].map((line) => line.itemId));
      await knex('outsourcing_orders').where({ id }).update({
        ...(input.recordDate === undefined ? {} : { record_date: input.recordDate }),
        source_warehouse_id: sourceWarehouseId,
        target_warehouse_id: targetWarehouseId,
        partner_id: partnerId,
        ...(input.processingFee === undefined ? {} : { processing_fee: input.processingFee }),
        ...(input.remark === undefined ? {} : { remark: input.remark }),
        updated_at: new Date(),
      });
      if (input.productLines !== undefined) {
        await knex('outsourcing_product_lines').where({ order_id: id }).delete();
        await this.insertLines(knex, 'outsourcing_product_lines', id, productInputs);
      }
      if (input.materialLines !== undefined) {
        await knex('outsourcing_material_lines').where({ order_id: id }).delete();
        await this.insertLines(knex, 'outsourcing_material_lines', id, materialInputs);
      }
      // 同步重建出库单草稿行：用库里最新明细，不沿用建单快照。
      const ids = await stockDocIds(knex, id);
      if (ids.issueDocId !== null && input.materialLines !== undefined) {
        try {
          await this.stockMutations.updateDoc(
            ids.issueDocId,
            { lines: stockLines(materialInputs, sourceWarehouseId) },
            byUserId, tx,
          );
        } catch (error) {
          mapStockError(error);
        }
      }
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: 'outsourcingOrders', docId: id,
          docNo: current.doc_no === undefined ? null : String(current.doc_no),
          action: 'update',
          changeSummary: { changed: [
            ...(input.recordDate === undefined ? [] : [{
              field: 'recordDate', before: String(current.record_date), after: input.recordDate,
            }]),
            ...(input.remark === undefined ? [] : [{
              field: 'remark', before: String(current.remark ?? ''), after: input.remark,
            }]),
            ...(input.sourceWarehouseId === undefined ? [] : [{
              field: 'sourceWarehouseId', before: String(current.source_warehouse_id), after: input.sourceWarehouseId,
            }]),
            ...(input.targetWarehouseId === undefined ? [] : [{
              field: 'targetWarehouseId', before: String(current.target_warehouse_id), after: input.targetWarehouseId,
            }]),
            ...(input.processingFee === undefined ? [] : [{ field: 'processingFee', changed: true as const }]),
            ...(input.partnerId === undefined ? [] : [{ field: 'partnerId', changed: true as const }]),
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
      return await orderView(knex, await this.lockOrder(knex, id), true);
    });
  }

  public async complete(
    id: string, byUserId: string, log?: OperationLogCall,
  ): Promise<{ receiptDocId: string }> {
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const current = await this.lockOrder(knex, id);
      if (current.status !== 'issued') return fail('state-invalid', id);
      // 一张入库单由库里的部分唯一索引挡并发：重复点完成时第二个事务在插入时拿到
      // 23505，映射到 OUTSOURCE_ALREADY_RECEIVED。这里不再另做一次「查了再插」的
      // 竞态判断——那会让唯一索引失去守门作用，也挡不住跨事务的重复完成。
      const productLines = await lineRowsOf(knex, 'outsourcing_product_lines', id);
      let doc;
      try {
        doc = await this.createStockDoc(
          {
            docType: 'in', reason: 'other_in', partnerId: current.partner_id,
            sourceType: 'outsourcingOrder', sourceId: id, outsourcingOrderId: id,
            remark: '委外回厂',
            lines: stockLines(productLines.map((row) => ({
              itemId: row.item_id, batchNo: row.batch_no, productionDate: row.production_date,
              expiryDate: row.expiry_date, qty: num(row.qty), note: row.note,
            })), current.target_warehouse_id),
          },
          byUserId, tx,
          log === undefined ? undefined : {
            actor: log.actor, requestId: log.requestId,
            generatedReason: `委外加工单 ${String(current.doc_no)} 完成生成`,
          },
        );
      } catch (error) {
        if (error instanceof OutsourceRuleError && error.code === 'already-received') throw error;
        mapStockError(error);
      }
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: 'outsourcingOrders', docId: id,
          docNo: String(current.doc_no),
          action: 'complete',
          reason: `生成库存单据 ${String(doc.docNo)}`,
          changeSummary: { changed: [
            { field: 'status', before: 'issued', after: 'completed' },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
      return { receiptDocId: doc.id };
    });
  }

  public async void(
    id: string, byUserId: string, log?: OperationLogCall, reason?: string,
  ): Promise<OutsourcingOrderRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const current = await this.lockOrder(knex, id);
      if (current.status !== 'draft') return fail('state-invalid', id);
      const ids = await stockDocIds(knex, id);
      if (ids.issueDocId !== null) {
        // R-079「代建的对象各记一行」：联动作废的领料出库草稿也留一行，操作人/请求标识随父单据，
        // 理由写明来源是这张委外单的作废（库存单本身没有作废理由入参）。
        await this.stockMutations.void(ids.issueDocId, byUserId, tx,
          log === undefined ? undefined : {
            actor: log.actor, requestId: log.requestId,
            generatedReason: `委外加工单 ${String(current.doc_no)} 作废联动`,
          });
      }
      await knex('outsourcing_orders').where({ id }).update({
        status: 'void', updated_at: new Date(),
      });
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: 'outsourcingOrders', docId: id,
          docNo: String(current.doc_no),
          action: 'void', reason,
          changeSummary: { changed: [
            { field: 'status', before: String(current.status), after: 'void' },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
      return await orderView(knex, await this.lockOrder(knex, id), true);
    });
  }

  private async insertLines(
    knex: Knex,
    table: string,
    orderId: string,
    lines: readonly OutsourceLineInput[],
  ): Promise<void> {
    if (lines.length === 0) return;
    await knex(table).insert(lines.map((line) => ({
      id: randomUUID(),
      order_id: orderId,
      item_id: line.itemId,
      batch_no: line.batchNo ?? '',
      production_date: line.productionDate ?? null,
      expiry_date: line.expiryDate ?? null,
      qty: line.qty,
      note: line.note ?? null,
    })));
  }

  private async createStockDoc(
    input: CreateDocInput,
    byUserId: string,
    tx: DatabaseConnection,
    op?: OperationContext,
  ) {
    try {
      return await this.stockMutations.createDoc(input, byUserId, tx, op);
    } catch (error) {
      // 唯一索引冲突：并发点完成只生成一张回厂单。
      if (error instanceof OutsourceRuleError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      if (detail.includes('uq_stock_docs_outsource_receipt') ||
          (error as { code?: string })?.code === '23505') {
        fail('already-received', idOfInput(input));
      }
      return mapStockError(error);
    }
  }
}

function idOfInput(input: CreateDocInput): string {
  return input.sourceId ?? '';
}

export const outsourcingReaderToken: ServiceToken<OutsourcingReader> =
  createServiceToken<OutsourcingReader>('app/outsourcing-reader');
export const outsourcingMutationsToken: ServiceToken<OutsourcingMutations> =
  createServiceToken<OutsourcingMutations>('app/outsourcing-mutations');

export default class OutsourcingProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.outsourcing';

  public override register(): void {
    this.app.container.singleton(outsourcingReaderToken, () =>
      new DatabaseOutsourcingReader(this.app.container.resolve(databaseManagerToken)));
    this.app.container.singleton(outsourcingMutationsToken, () =>
      new DatabaseOutsourcingMutations(
        this.app.container.resolve(databaseManagerToken),
        this.app.container.resolve(codeServiceToken),
        this.app.container.resolve(stockMutationsToken),
      ));
  }
}

// 让 OutsourceRuleCode 在类型位置可用（路由映射表逐项写死）。
export type { OutsourceRuleCode };
