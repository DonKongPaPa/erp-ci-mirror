import { randomUUID } from 'node:crypto';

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
import type { Knex } from 'knex';

import { recordOperation, type OperationLogInput } from '../helpers/record-operation.js';

import { bomExploderToken, type BomExploder } from './bom-explode.js';
import { BomRuleError, round4 } from './boms.js';
import { CODE_PREFIXES, codeServiceToken, type CodeService } from './codes.js';
import {
  stockMutationsToken,
  StockRuleError,
  type StockMutations,
} from './inventory.js';

/** R-079 接入：路由传来的会话操作人；requestId 缺失时由服务层生成一个。 */
export interface OperationContext {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
  readonly generatedReason?: string;
}

const OP_WHITELIST: readonly string[] = [
  'itemId', 'qty', 'batchNo', 'warehouseId', 'remark', 'status',
];
const OP_SENSITIVE: readonly string[] = [
  'handlerUserId', 'takerUserId', 'takerDepartmentId', 'handlerName', 'takerName',
  'contactName', 'contactPhone', 'contactEmail', 'email', 'phone', 'mobile',
  'address', 'password', 'token', 'apiKey', 'idNumber', 'departmentId', 'jobNo',
];

async function logOperation(
  knex: Knex,
  op: OperationContext | undefined,
  input: Omit<OperationLogInput, 'requestId' | 'whitelist' | 'sensitiveFields'>,
): Promise<void> {
  if (op === undefined) return;
  await recordOperation(knex, op.actor, {
    ...input,
    requestId: op.requestId,
    ...(op.generatedReason === undefined ? {} : { reason: op.generatedReason }),
    whitelist: OP_WHITELIST,
    sensitiveFields: OP_SENSITIVE,
  });
}

interface OpLine {
  readonly itemId: string;
  readonly qty: string | number;
  readonly warehouseId?: string | null;
  readonly batchNo?: string | null;
}
function lineChanges(lines: readonly OpLine[]): { field: string; after: unknown }[] {
  return lines.flatMap((line) => [
    { field: 'itemId', after: line.itemId },
    { field: 'qty', after: line.qty },
    ...(line.warehouseId === undefined || line.warehouseId === null
      ? [] : [{ field: 'warehouseId', after: line.warehouseId }]),
    ...(line.batchNo === undefined || line.batchNo === null
      ? [] : [{ field: 'batchNo', after: line.batchNo }]),
  ]);
}

/**
 * R-020 复刻波 3 加片三：按工单领料、退料与完工入库的服务。
 *
 * 草稿按行占用库存：占用是草稿领料行的派生量，不另写库存流水；作废草稿后
 * 行不再计入占用，现存量与流水都不变。过账只走 R-020 既有的库存建单与过账服务，
 * 已过账作废也走它生成反向单据冲回，不另写一套流水。
 * 超领不拦但置 overIssued，超出的数量不回写 BOM/请购需求。
 */

export type ProductionMaterialRuleCode =
  | 'not-found'
  | 'work-order-invalid'
  | 'warehouse-invalid'
  | 'qty-invalid'
  | 'not-draft'
  | 'issue-required'
  | 'issue-mismatch'
  | 'return-exceed'
  | 'bom-not-effective'
  | 'bom-failed'
  | 'receipt-no-good'
  | 'receipt-exceed-good';

export class ProductionMaterialRuleError extends Error {
  public constructor(
    readonly code: ProductionMaterialRuleCode,
    readonly detail?: string,
  ) {
    super(`Production material rule violated: ${code}`);
    this.name = 'ProductionMaterialRuleError';
  }
}

function fail(code: ProductionMaterialRuleCode, detail?: string): never {
  throw new ProductionMaterialRuleError(code, detail);
}

export type Row = Record<string, unknown>;
export interface PageQuery {
  readonly status?: string;
  readonly workOrderId?: string;
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}
export interface IssueLineInput {
  readonly itemId: string;
  readonly qty: number;
  readonly plannedQty?: number | null;
  readonly bomNodeId?: string | null;
  readonly warehouseId?: string | null;
  readonly batchNo?: string | null;
  readonly note?: string | null;
}
export interface CreateIssueInput {
  readonly workOrderId: string;
  readonly issueDate?: string | null;
  readonly warehouseId: string;
  readonly remark?: string;
  readonly lines: readonly IssueLineInput[];
}
export type UpdateIssueInput = Partial<CreateIssueInput>;
export interface ReturnLineInput {
  readonly issueLineId: string;
  readonly qty: number;
  readonly itemId?: string | null;
  readonly note?: string | null;
}
export interface CreateReturnInput {
  readonly workOrderId: string;
  readonly returnDate?: string | null;
  readonly warehouseId: string;
  readonly remark?: string;
  readonly lines: readonly ReturnLineInput[];
}
export interface ReceivableQuery {
  readonly workOrderId?: string;
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

const num = (value: unknown): number => Number(value ?? 0);
const asText = (value: unknown): string =>
  typeof value === 'string' && value.trim() !== '' ? value : '';
const iso = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? '';
};
const today = (): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());

interface HeaderRow {
  id: string;
  doc_no: string;
  work_order_id: string;
  issue_date: string | Date;
  warehouse_id: string;
  status: string;
  remark: string;
  created_by_id: string;
  created_at: string | Date;
  updated_at: string | Date;
  return_date?: string | Date;
}
interface IssueLineRow {
  id: string;
  issue_id: string;
  item_id: string;
  planned_qty: string | number;
  qty: string | number;
  bom_node_id: string | null;
  warehouse_id: string | null;
  batch_no: string | null;
  over_issued: boolean;
  note: string | null;
}
interface ReturnLineRow {
  id: string;
  return_id: string;
  issue_line_id: string;
  item_id: string;
  qty: string | number;
  note: string | null;
}

const ITEM_FIELDS = ['id', 'code', 'name', 'spec', 'unit_code'] as const;

export interface ProductionMaterialsReader {
  /** 现存的派生占用：未作废草稿领料行在同一库存维度上的数量之和。 */
  occupiedOf(
    itemId: string,
    warehouseId: string,
    batchNo?: string,
    excludeIssueId?: string,
  ): Promise<number>;
  listIssues(query: PageQuery): Promise<{ items: Row[]; total: number }>;
  detailIssue(id: string): Promise<Row>;
  listReturns(query: PageQuery): Promise<{ items: Row[]; total: number }>;
  detailReturn(id: string): Promise<Row>;
  receivableOptions(query: ReceivableQuery): Promise<{ items: Row[]; total: number }>;
}

export interface ProductionMaterialsMutations {
  createIssue(input: CreateIssueInput, actorId: string, op?: OperationContext): Promise<Row>;
  updateIssue(id: string, patch: UpdateIssueInput, op?: OperationContext): Promise<Row>;
  postIssue(
    id: string,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<Row>;
  voidIssue(id: string, actorId: string, op?: OperationContext, reason?: string): Promise<Row>;
  createReturn(input: CreateReturnInput, actorId: string, op?: OperationContext): Promise<Row>;
  postReturn(
    id: string,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<Row>;
  voidReturn(id: string, actorId: string, op?: OperationContext, reason?: string): Promise<Row>;
}

export class DatabaseProductionMaterialsService
  implements ProductionMaterialsReader, ProductionMaterialsMutations
{
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly bomExploder: BomExploder,
    private readonly stockMutations: StockMutations,
  ) {}

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.database.connection()).client<Knex>();
  }

  private async inTransaction<T>(
    tx: DatabaseConnection | undefined,
    work: (tx: DatabaseConnection) => Promise<T>,
  ): Promise<T> {
    return tx === undefined ? await this.database.transaction(work) : await work(tx);
  }

  /** 人员只回 { userId, name }；这里服务的单据本身不落人员姓名。 */
  private async itemOf(knex: Knex, itemId: string): Promise<Row> {
    const row = await knex<Row>('items').select([...ITEM_FIELDS]).where({ id: itemId }).first();
    return {
      id: itemId,
      code: row?.code ?? '',
      name: row?.name ?? '',
      spec: row?.spec ?? null,
      unitCode: row?.unit_code ?? '',
    };
  }

  private async requireWarehouse(knex: Knex, warehouseId: string): Promise<void> {
    const row = await knex<{ id: string; status: string }>('warehouses')
      .select('id', 'status').where({ id: warehouseId }).first();
    if (row === undefined || row.status !== 'active') fail('warehouse-invalid', warehouseId);
  }

  /** 领料只从 online / completed 工单建。 */
  private async requireIssueWorkOrder(knex: Knex, workOrderId: string): Promise<Row> {
    const row = await knex<Row>('work_orders').select('*').where({ id: workOrderId }).first();
    if (row === undefined) fail('not-found', workOrderId);
    if (!['online', 'completed'].includes(String(row.status))) {
      fail('work-order-invalid', String(row.status));
    }
    return row;
  }

  /** 建单时按工单锁定的 BOM 版本展开一层，带出计划消耗量与节点 id。 */
  private async plannedOf(
    workOrder: Row,
    lines: readonly IssueLineInput[],
  ): Promise<Map<string, { plannedQty: number; bomNodeId: string | null }>> {
    const result = new Map<string, { plannedQty: number; bomNodeId: string | null }>();
    const itemIds = [...new Set(lines.map((line) => line.itemId))];
    let matched: {
      nodeId: string;
      itemId: string;
      effectiveQty: number;
    }[] = [];
    try {
      // R-155 S3（R12Q-08 默认「乘」）：单台展开后按工单计划数乘开，计划消耗量 = 单耗 × planQty。
      const planQty = num(workOrder.plan_qty);
      const exploded = await this.bomExploder.explode(
        String(workOrder.product_id),
        iso(workOrder.demand_date) ?? today(),
        1,
        false,
      );
      matched = exploded.nodes.map((node) => ({
        nodeId: node.nodeId,
        itemId: node.itemId,
        effectiveQty: round4(node.effectiveQty * planQty),
      }));
    } catch (error) {
      if (error instanceof BomRuleError && error.code === 'not-effective') {
        fail('bom-not-effective', String(workOrder.product_id));
      }
      fail('bom-failed', error instanceof Error ? error.message : String(workOrder.product_id));
    }
    for (const itemId of itemIds) {
      const node = matched.find((entry) => entry.itemId === itemId);
      result.set(itemId, {
        // 数量只少算：BOM 没带出的物料计划量记 0，不拿实领量倒推需求。
        plannedQty: node === undefined ? 0 : node.effectiveQty,
        bomNodeId: node?.nodeId ?? null,
      });
    }
    return result;
  }

  /** 同一工单、同一物料的累计已领（不含作废单）：超耗按累计量判，不是只看本行。 */
  private async issuedBefore(
    knex: Knex,
    workOrderId: string,
    itemId: string,
    excludeIssueId?: string,
  ): Promise<number> {
    const row = await knex('production_issue_lines as l')
      .join('production_issue_docs as d', 'd.id', 'l.issue_id')
      .where('d.work_order_id', workOrderId)
      .where('d.status', '!=', 'void')
      .where('l.item_id', itemId)
      .modify((builder) => {
        if (excludeIssueId !== undefined) builder.whereNot('d.id', excludeIssueId);
      })
      .sum('l.qty as qty')
      .first() as { qty?: string | number } | undefined;
    return num(row?.qty ?? 0);
  }

  private normalizeIssueLines(lines: readonly IssueLineInput[] | undefined): IssueLineInput[] {
    if (!Array.isArray(lines) || lines.length === 0) fail('qty-invalid', 'lines');
    return (lines as readonly IssueLineInput[]).map((line) => {
      if (!asText(line.itemId)) fail('qty-invalid', 'itemId');
      if (!(Number.isFinite(line.qty) && line.qty > 0)) fail('qty-invalid', 'qty');
      if (
        line.plannedQty !== undefined && line.plannedQty !== null &&
        !(Number.isFinite(line.plannedQty) && line.plannedQty >= 0)
      ) {
        fail('qty-invalid', 'plannedQty');
      }
      if ((line.batchNo ?? '').length > 32) fail('qty-invalid', 'batchNo');
      return line;
    });
  }

  private normalizeReturnLines(lines: readonly ReturnLineInput[] | undefined): ReturnLineInput[] {
    if (!Array.isArray(lines) || lines.length === 0) fail('qty-invalid', 'lines');
    return (lines as readonly ReturnLineInput[]).map((line) => {
      if (!asText(line.issueLineId)) fail('issue-required', 'issueLineId');
      if (!(Number.isFinite(line.qty) && line.qty > 0)) fail('qty-invalid', 'qty');
      return line;
    });
  }

  /** 草稿占用按行从库里派生：同一物料、仓库、批次的未作废草稿领料行之和。 */
  public async occupiedOf(
    itemId: string,
    warehouseId: string,
    batchNo = '',
    excludeIssueId?: string,
  ): Promise<number> {
    const knex = await this.knex();
    const row = await knex('production_issue_lines as l')
      .join('production_issue_docs as d', 'd.id', 'l.issue_id')
      .where('d.status', 'draft')
      .where('l.item_id', itemId)
      .whereRaw('coalesce(l.warehouse_id, d.warehouse_id) = ?', [warehouseId])
      .whereRaw("coalesce(l.batch_no, '') = ?", [batchNo])
      .modify((builder) => {
        if (excludeIssueId !== undefined) builder.whereNot('d.id', excludeIssueId);
      })
      .sum('l.qty as qty')
      .first() as { qty?: string | number } | undefined;
    return num(row?.qty ?? 0);
  }

  private async lockHeader(knex: Knex, table: string, id: string): Promise<HeaderRow> {
    const result = await knex.raw<{ rows?: readonly HeaderRow[] }>(
      `select * from ?? where id = ? for update`,
      [table, id],
    );
    const row = result.rows?.[0];
    if (row === undefined) fail('not-found', id);
    return row;
  }

  private async issueLines(knex: Knex, issueId: string): Promise<IssueLineRow[]> {
    return await knex<IssueLineRow>('production_issue_lines')
      .where({ issue_id: issueId }).orderBy('id', 'asc');
  }

  private async issueView(knex: Knex, row: HeaderRow): Promise<Row> {
    const lines = await this.issueLines(knex, row.id);
    return {
      id: row.id,
      docNo: row.doc_no,
      workOrderId: row.work_order_id,
      issueDate: iso(row.issue_date),
      warehouseId: row.warehouse_id,
      status: row.status,
      remark: row.remark,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      lines: await Promise.all(lines.map(async (line) => ({
        id: line.id,
        issueId: line.issue_id,
        itemId: line.item_id,
        item: await this.itemOf(knex, line.item_id),
        plannedQty: num(line.planned_qty),
        qty: num(line.qty),
        bomNodeId: line.bom_node_id,
        warehouseId: line.warehouse_id,
        batchNo: line.batch_no,
        overIssued: Boolean(line.over_issued),
        note: line.note,
      }))),
    };
  }

  private async returnView(knex: Knex, row: HeaderRow): Promise<Row> {
    const lines = await knex<ReturnLineRow>('material_return_lines')
      .where({ return_id: row.id }).orderBy('id', 'asc');
    return {
      id: row.id,
      docNo: row.doc_no,
      workOrderId: row.work_order_id,
      returnDate: iso(row.return_date),
      warehouseId: row.warehouse_id,
      status: row.status,
      remark: row.remark,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      lines: await Promise.all(lines.map(async (line) => ({
        id: line.id,
        returnId: line.return_id,
        issueLineId: line.issue_line_id,
        itemId: line.item_id,
        item: await this.itemOf(knex, line.item_id),
        qty: num(line.qty),
        note: line.note,
      }))),
    };
  }

  private async paged(
    knex: Knex,
    table: string,
    query: PageQuery,
    view: (row: HeaderRow) => Promise<Row>,
  ): Promise<{ items: Row[]; total: number }> {
    const builder = knex<HeaderRow>(table).modify((sql) => {
      if (query.status !== undefined) sql.where('status', query.status);
      if (query.workOrderId !== undefined) sql.where('work_order_id', query.workOrderId);
      if (query.q !== undefined && query.q !== '') {
        sql.where((inner) => {
          void inner.whereILike('doc_no', `%${query.q}%`).orWhereILike('remark', `%${query.q}%`);
        });
      }
    });
    const rows = (await builder.orderBy('created_at', 'desc')) as HeaderRow[];
    return {
      items: await Promise.all(
        rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize).map(view),
      ),
      total: rows.length,
    };
  }

  public async listIssues(query: PageQuery): Promise<{ items: Row[]; total: number }> {
    const knex = await this.knex();
    return await this.paged(knex, 'production_issue_docs', query, (row) =>
      this.issueView(knex, row));
  }

  public async detailIssue(id: string): Promise<Row> {
    const knex = await this.knex();
    const row = await knex<HeaderRow>('production_issue_docs').where({ id }).first();
    if (row === undefined) fail('not-found', id);
    return await this.issueView(knex, row);
  }

  public async listReturns(query: PageQuery): Promise<{ items: Row[]; total: number }> {
    const knex = await this.knex();
    return await this.paged(knex, 'material_return_docs', query, (row) =>
      this.returnView(knex, row));
  }

  public async detailReturn(id: string): Promise<Row> {
    const knex = await this.knex();
    const row = await knex<HeaderRow>('material_return_docs').where({ id }).first();
    if (row === undefined) fail('not-found', id);
    return await this.returnView(knex, row);
  }

  public async createIssue(
    input: CreateIssueInput,
    actorId: string,
    op?: OperationContext,
  ): Promise<Row> {
    const lines = this.normalizeIssueLines(input.lines);
    const knex = await this.knex();
    const workOrder = await this.requireIssueWorkOrder(knex, input.workOrderId);
    await this.requireWarehouse(knex, input.warehouseId);
    const planned = await this.plannedOf(workOrder, lines);
    const id = await this.inTransaction(undefined, async (tx) => {
      const writer = await this.knex(tx);
      // 事务里再查一次：建单时的资格与仓库状态以库里最新值为准。
      await this.requireIssueWorkOrder(writer, input.workOrderId);
      await this.requireWarehouse(writer, input.warehouseId);
      const now = new Date().toISOString();
      const docNo = await this.codes.nextCode(tx, CODE_PREFIXES.productionIssue);
      const issueId = randomUUID();
      await writer('production_issue_docs').insert({
        id: issueId,
        doc_no: docNo,
        work_order_id: input.workOrderId,
        issue_date: input.issueDate ?? today(),
        warehouse_id: input.warehouseId,
        status: 'draft',
        remark: input.remark ?? '',
        created_by_id: actorId,
        created_at: now,
        updated_at: now,
      });
      const running = new Map<string, number>();
      for (const line of lines) {
        const fromBom = planned.get(line.itemId) ?? { plannedQty: 0, bomNodeId: null };
        const plannedQty = line.plannedQty === undefined || line.plannedQty === null
          ? fromBom.plannedQty
          : line.plannedQty;
        if (!running.has(line.itemId)) {
          running.set(line.itemId, await this.issuedBefore(writer, input.workOrderId, line.itemId));
        }
        const before = running.get(line.itemId) ?? 0;
        running.set(line.itemId, before + line.qty);
        await writer('production_issue_lines').insert({
          id: randomUUID(),
          issue_id: issueId,
          item_id: line.itemId,
          planned_qty: plannedQty,
          qty: line.qty,
          bom_node_id: line.bomNodeId === undefined ? fromBom.bomNodeId : line.bomNodeId,
          warehouse_id: line.warehouseId ?? null,
          batch_no: line.batchNo ?? null,
          over_issued: before + line.qty > plannedQty,
          note: line.note ?? null,
        });
      }
      await logOperation(writer, op, {
        docType: 'productionIssues', docId: issueId, docNo, action: 'create',
        changeSummary: {
          changed: [
            ...lineChanges(lines),
            ...(input.remark === undefined ? [] : [{ field: 'remark', after: input.remark }]),
            { field: 'status', after: 'draft' },
          ],
        },
      });
      return issueId;
    });
    return await this.detailIssue(id);
  }

  public async updateIssue(
    id: string,
    patch: UpdateIssueInput,
    op?: OperationContext,
  ): Promise<Row> {
    const allowed = new Set(['workOrderId', 'issueDate', 'warehouseId', 'remark', 'lines']);
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) fail('qty-invalid', key);
    }
    const lines = patch.lines === undefined ? undefined : this.normalizeIssueLines(patch.lines);
    await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.lockHeader(knex, 'production_issue_docs', id);
      if (header.status !== 'draft') fail('not-draft', header.status);
      const workOrderId = patch.workOrderId ?? String(header.work_order_id);
      const warehouseId = patch.warehouseId ?? String(header.warehouse_id);
      // 改草稿一律重查库里的工单状态、仓库在用；不沿用建单时的判定。
      const workOrder = await this.requireIssueWorkOrder(knex, workOrderId);
      await this.requireWarehouse(knex, warehouseId);
      if (lines !== undefined) {
        const planned = await this.plannedOf(workOrder, lines);
        // 整单替换；占用是草稿行的派生量，替换后从库里重新算，不缓存建单时的值。
        await knex('production_issue_lines').where({ issue_id: id }).delete();
        const running = new Map<string, number>();
        for (const line of lines) {
          const fromBom = planned.get(line.itemId) ?? { plannedQty: 0, bomNodeId: null };
          const plannedQty = line.plannedQty === undefined || line.plannedQty === null
            ? fromBom.plannedQty
            : line.plannedQty;
          if (!running.has(line.itemId)) {
            running.set(line.itemId, await this.issuedBefore(knex, workOrderId, line.itemId, id));
          }
          const before = running.get(line.itemId) ?? 0;
          running.set(line.itemId, before + line.qty);
          await knex('production_issue_lines').insert({
            id: randomUUID(),
            issue_id: id,
            item_id: line.itemId,
            planned_qty: plannedQty,
            qty: line.qty,
            bom_node_id: line.bomNodeId === undefined ? fromBom.bomNodeId : line.bomNodeId,
            warehouse_id: line.warehouseId ?? null,
            batch_no: line.batchNo ?? null,
            over_issued: before + line.qty > plannedQty,
            note: line.note ?? null,
          });
        }
      }
      await knex('production_issue_docs').where({ id }).update({
        work_order_id: workOrderId,
        warehouse_id: warehouseId,
        ...(patch.issueDate === undefined ? {} : { issue_date: patch.issueDate }),
        ...(patch.remark === undefined ? {} : { remark: patch.remark }),
        updated_at: new Date().toISOString(),
      });
      await logOperation(knex, op, {
        docType: 'productionIssues', docId: id, docNo: String(header.doc_no), action: 'update',
        changeSummary: {
          changed: [
            ...(patch.remark === undefined ? []
              : [{ field: 'remark', before: String(header.remark), after: patch.remark }]),
            ...lineChanges(lines ?? []),
          ],
        },
      });
    });
    return await this.detailIssue(id);
  }

  /** 从领料单生成 internal_use 出库单，沿用 R-020 的建单与过账服务。 */
  private async takerOf(knex: Knex, workOrder: Row, createdById: string): Promise<{
    takerDepartmentId: string;
    takerUserId: string;
  }> {
    if (asText(workOrder.internal_production_order_id) !== '') {
      const internal = await knex<Row>('internal_production_orders')
        .select('production_department_id', 'production_user_id')
        .where({ id: String(workOrder.internal_production_order_id) }).first();
      if (internal !== undefined) {
        return {
          takerDepartmentId: String(internal.production_department_id),
          takerUserId: String(internal.production_user_id),
        };
      }
    }
    const department = await knex<{ id: string }>('departments')
      .select('id').where('active', true).orderBy('created_at', 'asc').first();
    if (department === undefined) fail('warehouse-invalid', 'takerDepartmentId');
    return { takerDepartmentId: String(department.id), takerUserId: createdById };
  }

  private stockError(error: unknown): never {
    if (error instanceof StockRuleError) {
      if (error.code === 'insufficient') fail('qty-invalid', 'stock-insufficient');
      if (error.code === 'receipt-no-good') fail('receipt-no-good');
      if (error.code === 'receipt-exceed-good') fail('receipt-exceed-good');
    }
    throw error;
  }

  public async postIssue(
    id: string,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<Row> {
    await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.lockHeader(knex, 'production_issue_docs', id);
      if (header.status !== 'draft') fail('not-draft', header.status);
      const workOrder = await this.requireIssueWorkOrder(knex, String(header.work_order_id));
      const taker = await this.takerOf(knex, workOrder, String(header.created_by_id));
      const lines = await this.issueLines(knex, id);
      let generatedDocNo: string | undefined;
      try {
        const doc = await this.stockMutations.createDoc({
          docType: 'out',
          reason: 'internal_use',
          sourceType: 'productionIssue',
          sourceId: id,
          workOrderId: String(header.work_order_id),
          productionIssueId: id,
          takerDepartmentId: taker.takerDepartmentId,
          takerUserId: taker.takerUserId,
          lines: lines.map((line) => ({
            itemId: line.item_id,
            warehouseId: String(line.warehouse_id ?? header.warehouse_id),
            batchNo: line.batch_no ?? '',
            qty: num(line.qty),
          })),
        }, actorId, tx, op === undefined ? undefined : {
          ...op, generatedReason: `领料过账生成（领料单 ${id}）`,
        });
        generatedDocNo = String(doc.docNo);
        await this.stockMutations.post(String(doc.id), actorId, tx, op === undefined ? undefined : {
          ...op, generatedReason: `领料过账生成（领料单 ${id}）`,
        });
      } catch (error) {
        this.stockError(error);
      }
      await knex('production_issue_docs').where({ id }).update({
        status: 'posted', updated_at: new Date().toISOString(),
      });
      await logOperation(knex, op, {
        docType: 'productionIssues', docId: id, docNo: String(header.doc_no), action: 'post',
        ...(generatedDocNo === undefined ? {} : { reason: `生成库存单据 ${generatedDocNo}` }),
        changeSummary: { changed: [{ field: 'status', before: 'draft', after: 'posted' }] },
      });
    });
    return await this.detailIssue(id);
  }

  public async voidIssue(
    id: string,
    _actorId: string,
    op?: OperationContext,
    reason?: string,
  ): Promise<Row> {
    await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.lockHeader(knex, 'production_issue_docs', id);
      if (header.status === 'void') fail('not-draft', header.status);
      if (header.status === 'posted') {
        // 已过账不存在占用，作废必须库存加回、流水记反向：生成一张反向入库单走过账。
        const lines = await this.issueLines(knex, id);
        try {
          const doc = await this.stockMutations.createDoc({
            docType: 'in',
            reason: 'other_in',
            sourceType: 'productionIssue',
            sourceId: id,
            workOrderId: String(header.work_order_id),
            productionIssueId: id,
            lines: lines.map((line) => ({
              itemId: line.item_id,
              warehouseId: String(line.warehouse_id ?? header.warehouse_id),
              batchNo: line.batch_no ?? '',
              qty: num(line.qty),
            })),
          }, _actorId, tx, op === undefined ? undefined : {
            ...op, generatedReason: `领料作废冲回生成（领料单 ${id}）`,
          });
          await this.stockMutations.post(String(doc.id), _actorId, tx, op === undefined ? undefined : {
            ...op, generatedReason: `领料作废冲回生成（领料单 ${id}）`,
          });
        } catch (error) {
          this.stockError(error);
        }
      }
      // 草稿只改状态：行不再计入占用，现存量与流水都不动。
      await knex('production_issue_docs').where({ id }).update({
        status: 'void', updated_at: new Date().toISOString(),
      });
      await logOperation(knex, op, {
        docType: 'productionIssues', docId: id, docNo: String(header.doc_no), action: 'void',
        reason,
        changeSummary: { changed: [{ field: 'status', before: String(header.status), after: 'void' }] },
      });
    });
    return await this.detailIssue(id);
  }

  public async createReturn(
    input: CreateReturnInput,
    actorId: string,
    op?: OperationContext,
  ): Promise<Row> {
    const lines = this.normalizeReturnLines(input.lines);
    const knex = await this.knex();
    await this.requireWarehouse(knex, input.warehouseId);
    return await this.inTransaction(undefined, async (tx) => {
      const writer = await this.knex(tx);
      await this.requireWarehouse(writer, input.warehouseId);
      const wanted = new Map<string, number>();
      for (const line of lines) wanted.set(line.issueLineId, (wanted.get(line.issueLineId) ?? 0) + line.qty);
      const resolved: {
        issueLineId: string;
        itemId: string;
        qty: number;
        note: string | null;
      }[] = [];
      for (const line of lines) {
        const issueLine = await writer<IssueLineRow>('production_issue_lines')
          .select('*').where({ id: line.issueLineId }).first();
        if (issueLine === undefined) fail('issue-required', line.issueLineId);
        const header = await writer<HeaderRow>('production_issue_docs')
          .select('*').where({ id: issueLine.issue_id }).first();
        if (header === undefined || String(header.work_order_id) !== input.workOrderId ||
            header.status === 'void') {
          fail('issue-mismatch', line.issueLineId);
        }
        if (asText(line.itemId) !== '' && line.itemId !== issueLine.item_id) {
          fail('issue-mismatch', line.issueLineId);
        }
        const returned = await writer<{ qty: string | number }>('material_return_lines as l')
          .join('material_return_docs as d', 'd.id', 'l.return_id')
          .where('l.issue_line_id', line.issueLineId)
          .whereNot('d.status', 'void')
          .sum('l.qty as qty').first() as { qty?: string | number } | undefined;
        const left = num(issueLine.qty) - num(returned?.qty ?? 0);
        const ask = wanted.get(line.issueLineId) ?? line.qty;
        if (ask > left) fail('return-exceed', line.issueLineId);
        resolved.push({
          issueLineId: line.issueLineId,
          itemId: issueLine.item_id,
          qty: line.qty,
          note: line.note ?? null,
        });
      }
      const now = new Date().toISOString();
      const docNo = await this.codes.nextCode(tx, CODE_PREFIXES.materialReturn);
      const id = randomUUID();
      await writer('material_return_docs').insert({
        id,
        doc_no: docNo,
        work_order_id: input.workOrderId,
        return_date: input.returnDate ?? today(),
        warehouse_id: input.warehouseId,
        status: 'draft',
        remark: input.remark ?? '',
        created_by_id: actorId,
        created_at: now,
        updated_at: now,
      });
      for (const line of resolved) {
        await writer('material_return_lines').insert({
          id: randomUUID(),
          return_id: id,
          issue_line_id: line.issueLineId,
          item_id: line.itemId,
          qty: line.qty,
          note: line.note,
        });
      }
      await logOperation(writer, op, {
        docType: 'materialReturns', docId: id, docNo, action: 'create',
        changeSummary: {
          changed: [
            ...lineChanges(resolved),
            ...(input.remark === undefined ? [] : [{ field: 'remark', after: input.remark }]),
            { field: 'status', after: 'draft' },
          ],
        },
      });
      return id;
    }).then(async (id) => await this.detailReturn(id));
  }

  public async postReturn(
    id: string,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<Row> {
    await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.lockHeader(knex, 'material_return_docs', id);
      if (header.status !== 'draft') fail('not-draft', header.status);
      const lines = await knex<ReturnLineRow>('material_return_lines')
        .where({ return_id: id }).orderBy('id', 'asc');
      let generatedDocNo: string | undefined;
      try {
        const doc = await this.stockMutations.createDoc({
          docType: 'in',
          reason: 'other_in',
          sourceType: 'materialReturn',
          sourceId: id,
          workOrderId: String(header.work_order_id),
          materialReturnId: id,
          lines: lines.map((line) => ({
            itemId: line.item_id,
            warehouseId: String(header.warehouse_id),
            batchNo: '',
            qty: num(line.qty),
            issueLineId: line.issue_line_id,
          })),
        }, actorId, tx, op === undefined ? undefined : {
          ...op, generatedReason: `退料过账生成（退料单 ${id}）`,
        });
        generatedDocNo = String(doc.docNo);
        await this.stockMutations.post(String(doc.id), actorId, tx, op === undefined ? undefined : {
          ...op, generatedReason: `退料过账生成（退料单 ${id}）`,
        });
      } catch (error) {
        this.stockError(error);
      }
      await knex('material_return_docs').where({ id }).update({
        status: 'posted', updated_at: new Date().toISOString(),
      });
      await logOperation(knex, op, {
        docType: 'materialReturns', docId: id, docNo: String(header.doc_no), action: 'post',
        ...(generatedDocNo === undefined ? {} : { reason: `生成库存单据 ${generatedDocNo}` }),
        changeSummary: { changed: [{ field: 'status', before: 'draft', after: 'posted' }] },
      });
    });
    return await this.detailReturn(id);
  }

  public async voidReturn(
    id: string,
    _actorId: string,
    op?: OperationContext,
    reason?: string,
  ): Promise<Row> {
    await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.lockHeader(knex, 'material_return_docs', id);
      if (header.status !== 'draft') fail('not-draft', header.status);
      await knex('material_return_docs').where({ id }).update({
        status: 'void', updated_at: new Date().toISOString(),
      });
      await logOperation(knex, op, {
        docType: 'materialReturns', docId: id, docNo: String(header.doc_no), action: 'void',
        reason,
        changeSummary: { changed: [{ field: 'status', before: 'draft', after: 'void' }] },
      });
    });
    return await this.detailReturn(id);
  }

  /** 仓管的窄读：工单号、产品摘要、尚可入库良品数三个键，没有工价与客户。 */
  public async receivableOptions(query: ReceivableQuery): Promise<{ items: Row[]; total: number }> {
    const knex = await this.knex();
    const rows = await (knex<Row>('work_orders').modify((sql) => {
      if (query.workOrderId !== undefined) sql.where('id', query.workOrderId);
      if (query.q !== undefined && query.q !== '') sql.whereILike('doc_no', `%${query.q}%`);
    }).orderBy('doc_no', 'asc') as Promise<Row[]>);
    const items: Row[] = [];
    for (const row of rows) {
      const remaining = await this.receivableQty(knex, String(row.id));
      if (!(remaining > 0)) continue;
      items.push({
        docNo: row.doc_no,
        product: await this.itemOf(knex, String(row.product_id)),
        receivableQty: remaining,
      });
    }
    return {
      items: items.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
      total: items.length,
    };
  }

  private async receivableQty(knex: Knex, workOrderId: string): Promise<number> {
    const operations = await knex<{ step_no: number; good_qty: string | number }>(
      'work_order_operations',
    ).select('step_no', 'good_qty').where('work_order_id', workOrderId);
    if (operations.length === 0) return 0;
    const lastStep = Math.max(...operations.map((row) => Number(row.step_no)));
    const good = operations
      .filter((row) => Number(row.step_no) === lastStep)
      .reduce((sum, row) => sum + num(row.good_qty), 0);
    const received = await knex.raw<{ rows?: readonly { qty: string | number }[] }>(
      `select coalesce(sum(l.qty), 0) as qty
         from stock_doc_lines l join stock_docs d on d.id = l.doc_id
        where d.work_order_id = ? and d.reason = 'production_receipt'
          and d.status = 'posted'`,
      [workOrderId],
    );
    return Math.max(0, good - num(received.rows?.[0]?.qty ?? 0));
  }
}

export const productionMaterialsToken: ServiceToken<DatabaseProductionMaterialsService> =
  createServiceToken<DatabaseProductionMaterialsService>('app/production-materials');

export default class ProductionMaterialsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.production-materials';

  public override register(): void {
    this.app.container.singleton(productionMaterialsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseProductionMaterialsService(
        database,
        this.app.container.resolve(codeServiceToken),
        this.app.container.resolve(bomExploderToken),
        this.app.container.resolve(stockMutationsToken),
      );
    });
  }
}
