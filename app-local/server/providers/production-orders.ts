import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';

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
import {
  recordOperation,
  type ChangeEntry,
  type OperationActor,
} from '../helpers/record-operation.js';
import { bomExploderToken, type BomExploder } from './bom-explode.js';
import { BomRuleError } from './boms.js';
import { codeServiceToken, CODE_PREFIXES, type CodeService } from './codes.js';
import { employeeServiceToken, type EmployeeService } from './employee-service.js';

/**
 * R-023 W3-3：内部生产单与生产工单的读写与四态流转。
 *
 * 下达时按 asOf = demandDate ?? 当天调 R-019 唯一的 effective 入口锁 BOM 版本；
 * 工单工序只能由 processRouteSteps 带出；四态不能回退，重启是工序级、数量累计不清零。
 * 人员只回 { userId, name }，工单详情的 BOM / 销售订单 / 产品都只回摘要，没有金额。
 */

/** R-079 接入批次⑥b：工单白名单只放数量/日期/状态/备注，其余只记「改过」。 */
const OPLOG_FIELDS = ['planQty', 'demandDate', 'status', 'priority', 'remark'] as const;
const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

export type ProductionRuleCode =
  | 'not-found'
  | 'state-invalid'
  | 'bom-not-effective'
  | 'not-editable'
  | 'operation-not-in-route'
  | 'invalid-input'
  | 'owner-inactive'
  /** RS-MFG-012：已关闭的工单不能复制。 */
  | 'not-copyable'
  /** RS-MFG-015：内部生产单下还有未完成工单。 */
  | 'internal-not-completed'
  /** R-155 S2：0 工序工单不允许上线。 */
  | 'no-operations';

export class ProductionRuleError extends Error {
  public constructor(
    readonly code: ProductionRuleCode,
    readonly detail?: string,
  ) {
    super(`Production rule violated: ${code}`);
    this.name = 'ProductionRuleError';
  }
}

function fail(code: ProductionRuleCode, detail?: string): never {
  throw new ProductionRuleError(code, detail);
}

export type Row = Record<string, unknown>;
export interface PersonRef {
  readonly userId: string;
  readonly name: string;
}
export interface InternalLineInput {
  readonly section: 'product' | 'material';
  readonly itemId: string;
  readonly bomId?: string | null;
  readonly plannedQty: number;
  readonly note?: string | null;
}
export interface CreateInternalInput {
  readonly demandDate?: string | null;
  readonly productionDepartmentId: string;
  readonly productionUserId: string;
  readonly salesOrderId?: string | null;
  readonly remark?: string;
  readonly lines: readonly InternalLineInput[];
}
export type UpdateInternalInput = Partial<CreateInternalInput>;
export interface WorkOrderOperationInput {
  readonly operationId: string;
  readonly planQty: number;
}
/** R-155 S5：下达按成品映射的流程与工序条目；命中就用条目，未命中回落顶层。 */
export interface IssueItemRouteInput {
  readonly processRouteId?: string | null;
  readonly operations?: readonly WorkOrderOperationInput[];
}
/** R-155 S2：内部生产单下达时可选带的工艺流程与工序，规则同 POST /work-orders。 */
export interface IssueInternalInput {
  readonly processRouteId?: string | null;
  readonly operations?: readonly WorkOrderOperationInput[];
  readonly routesByItemId?: Readonly<Record<string, IssueItemRouteInput>>;
}
export interface CreateWorkOrderInput {
  readonly productId: string;
  readonly planQty: number;
  // 复刻补齐 第 5 条：旧系统工单名称、计划起止、负责人与导入来源键。
  readonly name?: string | null;
  readonly plannedStartAt?: string | null;
  readonly plannedEndAt?: string | null;
  readonly ownerUserId?: string | null;
  readonly sourceKey?: string | null;
  readonly demandDate?: string | null;
  readonly salesOrderId?: string | null;
  readonly priority?: string | null;
  readonly remark?: string;
  /** 工序只能从这张工艺流程带出；operations 为空时不带工序。 */
  readonly processRouteId?: string | null;
  readonly operations?: readonly WorkOrderOperationInput[];
}
export interface InternalQuery {
  readonly status?: string;
  readonly demandDateFrom?: string;
  readonly demandDateTo?: string;
  readonly page: number;
  readonly pageSize: number;
}
export interface WorkOrderQuery {
  readonly status?: string;
  readonly salesOrderId?: string;
  readonly productId?: string;
  /** RS-MFG-015：内部生产单详情用它列出其下工单。 */
  readonly internalProductionOrderId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly pageSize: number;
}
export type WorkOrderAction = 'online' | 'complete' | 'close';

/** RS-MFG-012：复制时的可选覆盖；不给就沿用源工单的需求日期。 */
export interface CopyWorkOrderInput {
  readonly demandDate?: string | null;
}

/** R-079 接入批次①：字段口径与登记表逐行一致；部门与人员标识只记「改过」。 */
const INTERNAL_WHITELIST = ['demandDate', 'remark', 'plannedQty', 'note', 'status'] as const;
const SENSITIVE_FIELDS = ['productionDepartmentId', 'productionUserId'] as const;
const ISSUE_WHITELIST = ['status', 'workOrderCount'] as const;

/** 操作人姓名按 actorId 在同一事务里查快照，不扩路由层的授权。 */
async function operationActor(knex: Knex, userId: string): Promise<OperationActor> {
  const row = await knex<{ name: string | null }>('user')
    .select('name').where('id', userId).first();
  return { actorId: userId, actorName: row?.name ?? userId };
}

/** Row 的字段是 unknown；摘要里只接受真正的字符串，不做隐式对象串化。 */
const stringOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

export interface WorkOrderDetailVisibility {
  readonly inspections: boolean;
  readonly stock: boolean;
}

export interface ProductionOrdersReader {
  listInternal(query: InternalQuery): Promise<{ items: readonly Row[]; total: number }>;
  detailInternal(id: string): Promise<Row>;
  createInternal(input: CreateInternalInput, actorId: string, requestId: string): Promise<Row>;
  updateInternal(id: string, patch: UpdateInternalInput, actorId: string, requestId: string): Promise<Row>;
  issueInternal(
    id: string, actorId: string, requestId: string, input?: IssueInternalInput,
  ): Promise<{ workOrderIds: string[] }>;
  listWorkOrders(query: WorkOrderQuery): Promise<{ items: readonly Row[]; total: number }>;
  detailWorkOrder(id: string, visibility?: WorkOrderDetailVisibility): Promise<Row>;
  createWorkOrder(input: CreateWorkOrderInput, actorId: string, log?: OperationLogCall): Promise<Row>;
  /** RS-MFG-012：复制工单；新单不带报工与良品数，已关闭的源回 not-copyable。 */
  copyWorkOrder(id: string, input: CopyWorkOrderInput, actorId: string, log?: OperationLogCall): Promise<Row>;
  /** RS-MFG-015：内部生产单生产完成；只允许 issued，且其下工单必须全部 completed。 */
  completeInternal(id: string, actorId: string, requestId: string): Promise<Row>;
  operateWorkOrder(id: string, action: WorkOrderAction, log?: OperationLogCall): Promise<Row>;
  reopenOperation(id: string, operationId: string, log?: OperationLogCall): Promise<Row>;
  /** 报工服务只用它取工序摘要，不做跨模块写。 */
  operationOf(id: string): Promise<Row | undefined>;
}

const iso = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? '';
};
const decimal = (value: unknown): number => Number(value ?? 0);
const today = (): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
const asText = (value: unknown): string =>
  typeof value === 'string' && value.trim() !== '' ? value : '';

export class DatabaseProductionOrdersService implements ProductionOrdersReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly bomExploder: BomExploder,
    private readonly employees: EmployeeService,
  ) {}

  private async person(userId: string): Promise<PersonRef> {
    const display = await this.employees.displayByIds([userId]);
    return { userId, name: display[userId]?.name ?? '' };
  }

  private async assertActiveDepartment(id: string): Promise<void> {
    const dept = await this.database.repository<Row>('departments').findOne({
      filter: { id, active: true } as never,
    });
    if (dept === undefined) fail('invalid-input', 'productionDepartmentId');
  }

  private async assertActiveEmployee(userId: string): Promise<void> {
    if (!(await this.employees.isActive(userId))) fail('invalid-input', 'productionUserId');
  }

  private async assertSalesOrder(id: string | null | undefined): Promise<void> {
    if (id === null || id === undefined || id === '') return;
    const order = await this.database.repository<Row>('salesOrders').findOne({
      filter: { id } as never,
    });
    if (order === undefined) fail('invalid-input', 'salesOrderId');
  }

  private normalizeLines(lines: readonly InternalLineInput[] | undefined): InternalLineInput[] {
    if (!Array.isArray(lines) || lines.length === 0) fail('invalid-input', 'lines');
    // Array.isArray 会把 readonly 数组收窄成 any[]；这里收回声明的入参类型。
    const list = lines as readonly InternalLineInput[];
    return list.map((line) => {
      if (line.section !== 'product' && line.section !== 'material') {
        fail('invalid-input', 'section');
      }
      if (!asText(line.itemId)) fail('invalid-input', 'itemId');
      if (!(Number.isFinite(line.plannedQty) && line.plannedQty > 0)) {
        fail('invalid-input', 'plannedQty');
      }
      return line;
    });
  }

  private async lockBom(productId: string, asOf: string): Promise<{ bomId: string; version: string }> {
    try {
      const brief = await this.bomExploder.effective(productId, asOf);
      return { bomId: brief.bomId, version: brief.version };
    } catch (error) {
      if (error instanceof BomRuleError && error.code === 'not-effective') {
        fail('bom-not-effective', productId);
      }
      throw error;
    }
  }

  private async bomSummary(bomId: string): Promise<Row> {
    const row = await this.database.repository<Row>('boms').findOne({
      filter: { id: bomId } as never,
    });
    return {
      bomId,
      docNo: row?.docNo ?? '',
      version: row?.version ?? '',
      effectiveFrom: iso(row?.effectiveFrom),
      effectiveTo: iso(row?.effectiveTo),
    };
  }

  private async productSummary(productId: string): Promise<Row> {
    const row = await this.database.repository<Row>('items').findOne({
      filter: { id: productId } as never,
    });
    return {
      id: productId,
      code: row?.code ?? '',
      name: row?.name ?? '',
      spec: row?.spec ?? null,
      unitCode: row?.unitCode ?? '',
    };
  }

  private async internalView(row: Row): Promise<Row> {
    return {
      id: row.id,
      docNo: row.docNo,
      demandDate: iso(row.demandDate),
      productionDepartmentId: row.productionDepartmentId,
      productionUser: await this.person(String(row.productionUserId)),
      salesOrderId: row.salesOrderId ?? null,
      status: row.status,
      remark: row.remark ?? '',
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private lineView(row: Row): Row {
    return {
      id: row.id,
      orderId: row.orderId,
      section: row.section,
      itemId: row.itemId,
      bomId: row.bomId ?? null,
      plannedQty: decimal(row.plannedQty),
      note: row.note ?? null,
    };
  }

  /** 负责人只回标识与姓名，不带邮箱、手机、工号或部门。 */
  private async ownerSummary(userId: string): Promise<Row> {
    const user = await this.database.repository<Row>('user').findOne({
      filter: { id: userId } as never,
    });
    return { userId, name: stringOrNull(user?.name) ?? userId };
  }

  /**
   * 良品进度读时算：良品数 / 不良数为各工序之和；良品率分母为 0 回 0；
   * 单道工序百分比 = min(良品 / 计划, 1)，计划为 0 时该块回 null（页面显示 —）。
   */
  private async progressOf(workOrderId: string): Promise<Row> {
    const operations = await this.operationViews(workOrderId) as {
      readonly operationId: string;
      readonly stepNo: number;
      readonly planQty: unknown;
      readonly goodQty: unknown;
      readonly badQty: unknown;
      readonly operation: { readonly name?: unknown } | null;
    }[];
    const goodOf = (op: (typeof operations)[number]) => decimal(op.goodQty);
    const planOf = (op: (typeof operations)[number]) => Number(op.planQty);
    const goodQty = operations.reduce((sum, op) => sum + goodOf(op), 0);
    const badQty = operations.reduce((sum, op) => sum + decimal(op.badQty), 0);
    const denominator = goodQty + badQty;
    return {
      goodQty,
      badQty,
      goodRate: denominator === 0 ? 0 : goodQty / denominator,
      goodProgress: operations.map((op) => ({
        operationId: op.operationId,
        stepNo: op.stepNo,
        name: typeof op.operation?.name === 'string' ? op.operation.name : null,
        goodQty: goodOf(op),
        planQty: planOf(op),
        // 没有人报工（良品与不良都为 0）显示 —；有过报工即使良品为 0 也显示百分比。
        percent:
          goodOf(op) + decimal(op.badQty) === 0 || planOf(op) <= 0
            ? null
            : Math.min(goodOf(op) / planOf(op), 1),
      })),
    };
  }

  private async workOrderView(row: Row): Promise<Row> {
    const salesOrder = row.salesOrderId === null || row.salesOrderId === undefined
      ? null
      : await this.database.repository<Row>('salesOrders').findOne({
        filter: { id: asText(row.salesOrderId) } as never,
      });
    return {
      id: row.id,
      docNo: row.docNo,
      name: row.name ?? null,
      plannedStartAt: iso(row.plannedStartAt),
      plannedEndAt: iso(row.plannedEndAt),
      owner: row.ownerUserId === null || row.ownerUserId === undefined
        ? null
        : await this.ownerSummary(asText(row.ownerUserId) ?? ''),
      sourceKey: row.sourceKey ?? null,
      ...(await this.progressOf(String(row.id))),
      salesOrderId: row.salesOrderId ?? null,
      salesOrder: salesOrder === undefined || salesOrder === null ? null : {
        id: salesOrder.id,
        orderNo: salesOrder.orderNo,
        orderDate: iso(salesOrder.orderDate),
      },
      internalProductionOrderId: row.internalProductionOrderId ?? null,
      productId: row.productId,
      product: await this.productSummary(String(row.productId)),
      demandDate: iso(row.demandDate),
      planQty: decimal(row.planQty),
      lockedBom: await this.bomSummary(String(row.lockedBomId)),
      lockedBomVersion: row.lockedBomVersion,
      priority: row.priority ?? null,
      status: row.status,
      remark: row.remark ?? '',
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private async operationViews(workOrderId: string): Promise<Row[]> {
    const rows = await this.database.repository<Row>('workOrderOperations').findMany({
      filter: { workOrderId } as never,
    });
    const operations = await this.database.repository<Row>('operations').findMany({});
    const byId = new Map(operations.map((entry) => [String(entry.id), entry]));
    return rows
      .sort((left, right) => Number(left.stepNo) - Number(right.stepNo))
      .map((row) => {
        const base = byId.get(String(row.operationId));
        return {
          id: row.id,
          workOrderId: row.workOrderId,
          operationId: row.operationId,
          operation: base === undefined ? null : {
            id: base.id, code: base.code, name: base.name,
          },
          stepNo: Number(row.stepNo),
          planQty: decimal(row.planQty),
          goodQty: decimal(row.goodQty),
          badQty: decimal(row.badQty),
          reopenCount: Number(row.reopenCount),
          status: row.status,
        };
      });
  }

  public async listInternal(query: InternalQuery): Promise<{
    items: readonly Row[]; total: number;
  }> {
    const filter: Record<string, unknown> = {};
    if (query.status !== undefined) filter.status = query.status;
    if (query.demandDateFrom !== undefined || query.demandDateTo !== undefined) {
      // 日期是 date 列；用应用层过滤，避免方言差异（本片只跑 Postgres，但排序口径一处）。
    }
    const rows = await this.database.repository<Row>('internalProductionOrders').findMany({
      filter: Object.keys(filter).length === 0 ? undefined : filter as never,
    });
    const matched = rows.filter((row) => {
      const date = iso(row.demandDate);
      if (date === null) return query.demandDateFrom === undefined && query.demandDateTo === undefined;
      if (query.demandDateFrom !== undefined && date < query.demandDateFrom) return false;
      if (query.demandDateTo !== undefined && date > query.demandDateTo) return false;
      return true;
    }).sort((left, right) => String(left.docNo) < String(right.docNo) ? -1 : 1);
    const items = await Promise.all(
      matched.slice((query.page - 1) * query.pageSize, query.page * query.pageSize)
        .map((row) => this.internalView(row)),
    );
    return { items, total: matched.length };
  }

  public async detailInternal(id: string): Promise<Row> {
    const row = await this.database.repository<Row>('internalProductionOrders').findOne({
      filter: { id } as never,
    });
    if (row === undefined) fail('not-found', id);
    const lines = await this.database.repository<Row>('internalProductionOrderLines').findMany({
      filter: { orderId: id } as never,
    });
    return {
      ...(await this.internalView(row)),
      lines: lines.map((line) => this.lineView(line)),
    };
  }

  public async createInternal(input: CreateInternalInput, actorId: string, requestId: string): Promise<Row> {
    const lines = this.normalizeLines(input.lines);
    await this.assertActiveDepartment(input.productionDepartmentId);
    await this.assertActiveEmployee(input.productionUserId);
    await this.assertSalesOrder(input.salesOrderId);
    return await this.database.transaction(async (tx) => {
      const now = new Date().toISOString();
      const docNo = await this.codes.nextCode(tx, CODE_PREFIXES.internalProductionOrder);
      const { record } = await tx.repository<Row>('internalProductionOrders').createOne({
        values: {
          id: randomUUID(),
          docNo,
          demandDate: input.demandDate ?? null,
          productionDepartmentId: input.productionDepartmentId,
          productionUserId: input.productionUserId,
          salesOrderId: input.salesOrderId ?? null,
          status: 'draft',
          remark: input.remark ?? '',
          createdById: actorId,
          createdAt: now,
          updatedAt: now,
        } as never,
      });
      for (const line of lines) {
        await tx.repository<Row>('internalProductionOrderLines').createOne({
          values: {
            id: randomUUID(),
            orderId: String(record.id),
            section: line.section,
            itemId: line.itemId,
            bomId: line.bomId ?? null,
            plannedQty: line.plannedQty,
            note: line.note ?? null,
          } as never,
        });
      }
      const knex = await tx.client<Knex>();
      const changed: ChangeEntry[] = [
        { field: 'status', after: 'draft' },
        ...(input.demandDate === undefined || input.demandDate === null
          ? []
          : [{ field: 'demandDate', after: input.demandDate }]),
        ...(input.remark === undefined ? [] : [{ field: 'remark', after: input.remark }]),
        { field: 'plannedQty', after: lines.reduce((sum, line) => sum + line.plannedQty, 0) },
        // 部门与人员标识即使传进摘要也只记「改过」。
        { field: 'productionDepartmentId', after: input.productionDepartmentId },
        { field: 'productionUserId', after: input.productionUserId },
      ];
      await recordOperation(knex, await operationActor(knex, actorId), {
        docType: 'internalProductionOrders',
        docId: String(record.id),
        docNo: stringOrNull(record.docNo),
        action: 'create',
        changeSummary: { changed },
        requestId,
        whitelist: INTERNAL_WHITELIST,
        sensitiveFields: SENSITIVE_FIELDS,
      });
      return await this.internalView(record);
    });
  }

  public async updateInternal(id: string, patch: UpdateInternalInput, actorId: string, requestId: string): Promise<Row> {
    const current = await this.database.repository<Row>('internalProductionOrders').findOne({
      filter: { id } as never,
    });
    if (current === undefined) fail('not-found', id);
    if (current.status !== 'draft') fail('not-editable', String(current.status));
    const allowed = new Set([
      'demandDate', 'productionDepartmentId', 'productionUserId', 'salesOrderId', 'remark', 'lines',
    ]);
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) fail('invalid-input', key);
    }
    if (patch.productionDepartmentId !== undefined) {
      await this.assertActiveDepartment(patch.productionDepartmentId);
    }
    if (patch.productionUserId !== undefined) {
      await this.assertActiveEmployee(patch.productionUserId);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'salesOrderId')) {
      await this.assertSalesOrder(patch.salesOrderId ?? null);
    }
    const lines = Object.prototype.hasOwnProperty.call(patch, 'lines')
      ? this.normalizeLines(patch.lines)
      : undefined;
    return await this.database.transaction(async (tx) => {
      const { record } = await tx.repository<Row>('internalProductionOrders').updateOne({
        filter: { id } as never,
        values: {
          ...(patch.demandDate === undefined ? {} : { demandDate: patch.demandDate }),
          ...(patch.productionDepartmentId === undefined ? {} : { productionDepartmentId: patch.productionDepartmentId }),
          ...(patch.productionUserId === undefined ? {} : { productionUserId: patch.productionUserId }),
          ...(Object.prototype.hasOwnProperty.call(patch, 'salesOrderId')
            ? { salesOrderId: patch.salesOrderId ?? null } : {}),
          ...(patch.remark === undefined ? {} : { remark: patch.remark }),
          updatedAt: new Date().toISOString(),
        } as never,
      });
      if (lines !== undefined) {
        await tx.repository<Row>('internalProductionOrderLines').deleteMany({
          filter: { orderId: id } as never,
        });
        for (const line of lines) {
          await tx.repository<Row>('internalProductionOrderLines').createOne({
            values: {
              id: randomUUID(),
              orderId: id,
              section: line.section,
              itemId: line.itemId,
              bomId: line.bomId ?? null,
              plannedQty: line.plannedQty,
              note: line.note ?? null,
            } as never,
          });
        }
      }
      const knex = await tx.client<Knex>();
      const changed: ChangeEntry[] = [
        ...(patch.demandDate === undefined
          ? []
          : [{ field: 'demandDate', before: iso(current.demandDate), after: patch.demandDate }]),
        ...(patch.remark === undefined ? [] : [{ field: 'remark', before: stringOrNull(current.remark) ?? '', after: patch.remark }]),
        ...(lines === undefined ? [] : [{ field: 'plannedQty', after: lines.reduce((sum, line) => sum + line.plannedQty, 0) }]),
        ...(patch.productionDepartmentId === undefined
          ? []
          : [{ field: 'productionDepartmentId', before: stringOrNull(current.productionDepartmentId) ?? '', after: patch.productionDepartmentId }]),
        ...(patch.productionUserId === undefined
          ? []
          : [{ field: 'productionUserId', before: stringOrNull(current.productionUserId) ?? '', after: patch.productionUserId }]),
      ];
      await recordOperation(knex, await operationActor(knex, actorId), {
        docType: 'internalProductionOrders',
        docId: id,
        docNo: stringOrNull(current.docNo),
        action: 'update',
        changeSummary: { changed },
        requestId,
        whitelist: INTERNAL_WHITELIST,
        sensitiveFields: SENSITIVE_FIELDS,
      });
      return await this.internalView(record);
    });
  }

  public async issueInternal(
    id: string, actorId: string, requestId: string, input?: IssueInternalInput,
  ): Promise<{ workOrderIds: string[] }> {
    const order = await this.database.repository<Row>('internalProductionOrders').findOne({
      filter: { id } as never,
    });
    if (order === undefined) fail('not-found', id);
    if (order.status !== 'draft') fail('state-invalid', String(order.status));
    const lines = await this.database.repository<Row>('internalProductionOrderLines').findMany({
      filter: { orderId: id, section: 'product' } as never,
    });
    if (lines.length === 0) fail('invalid-input', 'lines');
    const asOf = iso(order.demandDate) ?? today();
    const locked = new Map<string, { bomId: string; version: string }>();
    for (const line of lines) {
      const productId = String(line.itemId);
      if (!locked.has(productId)) locked.set(productId, await this.lockBom(productId, asOf));
    }
    return await this.database.transaction(async (tx) => {
      const workOrderIds: string[] = [];
      const workOrderNos: string[] = [];
      const now = new Date().toISOString();
      const knex = await tx.client<Knex>();
      for (const line of lines) {
        const productId = String(line.itemId);
        const version = locked.get(productId)!;
        const docNo = await this.codes.nextCode(tx, CODE_PREFIXES.workOrder);
        const { record } = await tx.repository<Row>('workOrders').createOne({
          values: {
            id: randomUUID(),
            docNo,
            salesOrderId: order.salesOrderId ?? null,
            internalProductionOrderId: id,
            productId,
            demandDate: iso(order.demandDate),
            planQty: line.plannedQty,
            lockedBomId: version.bomId,
            lockedBomVersion: version.version,
            priority: null,
            status: 'issued',
            remark: order.remark ?? '',
            createdById: actorId,
            createdAt: now,
            updatedAt: now,
          } as never,
        });
        workOrderIds.push(String(record.id));
        workOrderNos.push(docNo);
        // R-155 S2/S5：下达带工艺流程工序，规则复用与 POST /work-orders 同一个方法；
        // 先按成品查 routesByItemId，命中用该条目的流程与工序，未命中回落顶层。
        const routesByItemId = input?.routesByItemId;
        const byItem =
          routesByItemId !== undefined && Object.hasOwn(routesByItemId, productId)
            ? routesByItemId[productId]
            : undefined;
        await this.operationsFromRoute(
          tx,
          String(record.id),
          productId,
          byItem === undefined ? input?.processRouteId : byItem.processRouteId,
          byItem === undefined ? input?.operations : byItem.operations,
        );
        // 下达代建的工单自己记一行：同一事务、同操作人与 requestId，理由写明来源。
        await recordOperation(knex, await operationActor(knex, actorId), {
          docType: 'workOrders', docId: String(record.id), docNo,
          action: 'create',
          reason: `由内部生产单 ${stringOrNull(order.docNo) ?? id} 下达生成`,
          changeSummary: { changed: [
            { field: 'planQty', after: line.plannedQty },
            { field: 'status', after: 'issued' },
          ] },
          requestId,
          whitelist: ['planQty', 'demandDate', 'status', 'priority', 'remark'],
          sensitiveFields: [],
        });
      }
      await tx.repository<Row>('internalProductionOrders').updateOne({
        filter: { id } as never,
        values: { status: 'issued', updatedAt: now } as never,
      });
      await recordOperation(knex, await operationActor(knex, actorId), {
        docType: 'internalProductionOrders',
        docId: id,
        docNo: stringOrNull(order.docNo),
        action: 'issue',
        reason: `下达生成工单 ${workOrderNos.join('、')}`,
        changeSummary: {
          changed: [
            { field: 'status', before: stringOrNull(order.status) ?? '', after: 'issued' },
            { field: 'workOrderCount', after: workOrderIds.length },
          ],
        },
        requestId,
        whitelist: ISSUE_WHITELIST,
        sensitiveFields: [],
      });
      return { workOrderIds };
    });
  }

  public async listWorkOrders(query: WorkOrderQuery): Promise<{
    items: readonly Row[]; total: number;
  }> {
    const filter: Record<string, unknown> = {};
    if (query.status !== undefined) filter.status = query.status;
    if (query.salesOrderId !== undefined) filter.salesOrderId = query.salesOrderId;
    if (query.productId !== undefined) filter.productId = query.productId;
    if (query.internalProductionOrderId !== undefined) {
      filter.internalProductionOrderId = query.internalProductionOrderId;
    }
    const rows = await this.database.repository<Row>('workOrders').findMany({
      filter: Object.keys(filter).length === 0 ? undefined : filter as never,
    });
    const matched = rows.filter((row) => {
      const created = iso(row.createdAt) ?? '';
      if (query.from !== undefined && created.slice(0, 10) < query.from) return false;
      if (query.to !== undefined && created.slice(0, 10) > query.to) return false;
      return true;
    }).sort((left, right) => String(right.createdAt) < String(left.createdAt) ? -1 : 1);
    const items = await Promise.all(
      matched.slice((query.page - 1) * query.pageSize, query.page * query.pageSize)
        .map((row) => this.workOrderView(row)),
    );
    return { items, total: matched.length };
  }

  public async detailWorkOrder(
    id: string,
    visibility?: WorkOrderDetailVisibility,
  ): Promise<Row> {
    const row = await this.database.repository<Row>('workOrders').findOne({
      filter: { id } as never,
    });
    if (row === undefined) fail('not-found', id);
    const operations = await this.operationViews(id);
    return {
      ...(await this.workOrderView(row)),
      operations,
      fqcReceipt: await this.fqcReceiptOf(row, operations, visibility),
    };
  }

  /**
   * R-099：工单详情的完工检验与入库摘要。只读、不落库；判断一步入口是否可点：
   * 工单 online/completed、末道工序有已过账报工且良品 > 0、还没有未作废的完工入库单与 FQC 单。
   * R-155 S6：同时回报缺项码 blockers，按固定顺序列出全部命中项，空数组等价于 ready。
   */
  private async fqcReceiptOf(
    row: Row,
    operations: readonly Row[],
    visibility?: WorkOrderDetailVisibility,
  ): Promise<Row> {
    const workOrderId = String(row.id);
    const knex = await this.database.connection().client<Knex>();
    const lastStep = operations.length === 0
      ? undefined
      : Math.max(...operations.map((op) => Number(op.stepNo)));
    const lastOperations = operations.filter((op) => Number(op.stepNo) === lastStep);
    const lastGoodQty = lastOperations.reduce(
      (sum, op) => sum + decimal(op.goodQty), 0,
    );
    const operationIds = lastOperations.map((op) => String(op.id));
    const postedReport = operationIds.length === 0
      ? undefined
      : await knex<{ id: string }>('work_reports')
        .select('id')
        .whereIn('work_order_operation_id', operationIds)
        .where('status', 'posted')
        .first();
    const inspectionRows = await knex('inspection_orders as io')
      .select('io.id', 'io.doc_no', 'io.status', 'io.verdict')
      .where('io.scene', 'fqc')
      .whereNot('io.status', 'void')
      .andWhere((builder) => {
        builder
          .where('io.source_id', workOrderId)
          .orWhereIn('io.source_id',
            knex('stock_docs').select('id').where('work_order_id', workOrderId));
      })
      .orderBy('io.created_at', 'asc') as unknown as readonly {
        id: string; doc_no: string; status: string; verdict: string | null;
      }[];
    const receiptRows = await knex('stock_docs')
      .select('id', 'doc_no', 'status')
      .where({ work_order_id: workOrderId, reason: 'production_receipt' })
      .whereNot('status', 'void')
      .orderBy('created_at', 'asc') as unknown as readonly {
        id: string; doc_no: string; status: string;
      }[];
    const status = String(row.status);
    const ready = ['online', 'completed'].includes(status) &&
      postedReport !== undefined &&
      lastGoodQty > 0 &&
      inspectionRows.length === 0 &&
      receiptRows.length === 0;
    const blockers: string[] = [];
    if (!['online', 'completed'].includes(status)) blockers.push('WO_NOT_ONLINE');
    if (operations.length === 0) blockers.push('WO_NO_OPERATIONS');
    if (!(lastGoodQty > 0)) blockers.push('WO_NO_GOOD_QTY');
    if (postedReport === undefined) blockers.push('WO_NO_POSTED_REPORT');
    if (inspectionRows.length > 0) blockers.push('WO_ALREADY_INSPECTED');
    if (receiptRows.length > 0) blockers.push('WO_HAS_RECEIPT_DOC');
    return {
      ready,
      blockers,
      lastGoodQty,
      // 按调用者的查看权裁剪：没有检验单查看动作不回检验单段，没有库存查看动作不回入库单段；
      // 链接与单号只给能直接读那两张单的人。
      inspections: visibility?.inspections === true
        ? inspectionRows.map((one) => ({
            id: one.id,
            docNo: one.doc_no,
            status: one.status,
            verdict: one.verdict,
          }))
        : [],
      receipts: visibility?.stock === true
        ? receiptRows.map((one) => ({
            id: one.id,
            docNo: one.doc_no,
            status: one.status,
          }))
        : [],
    };
  }

  /** 工序只能由工艺流程带出；直接传流程外的 operationId 一律拒绝。 */
  private async operationsFromRoute(
    tx: DatabaseConnection,
    workOrderId: string,
    productId: string,
    routeId: string | null | undefined,
    inputs: readonly WorkOrderOperationInput[] | undefined,
  ): Promise<void> {
    const list = inputs ?? [];
    if (list.length === 0) return;
    if (routeId === null || routeId === undefined || routeId === '') {
      fail('operation-not-in-route', 'processRouteId');
    }
    const route = await tx.repository<Row>('processRoutes').findOne({
      filter: { id: routeId } as never,
    });
    if (route === undefined || route.active !== true || String(route.productId) !== productId) {
      fail('operation-not-in-route', routeId);
    }
    const steps = await tx.repository<Row>('processRouteSteps').findMany({
      filter: { routeId } as never,
    });
    const byOperation = new Map(steps.map((step) => [String(step.operationId), step]));
    const seen = new Set<string>();
    for (const input of list) {
      const step = byOperation.get(input.operationId);
      if (step === undefined) fail('operation-not-in-route', input.operationId);
      if (seen.has(input.operationId)) fail('invalid-input', 'operationId');
      seen.add(input.operationId);
      if (!(Number.isFinite(input.planQty) && input.planQty > 0)) {
        fail('invalid-input', 'planQty');
      }
      await tx.repository<Row>('workOrderOperations').createOne({
        values: {
          id: randomUUID(),
          workOrderId,
          operationId: input.operationId,
          stepNo: Number(step.stepNo),
          planQty: input.planQty,
          goodQty: 0,
          badQty: 0,
          reopenCount: 0,
          status: 'issued',
        } as never,
      });
    }
  }

  public async createWorkOrder(
    input: CreateWorkOrderInput, actorId: string, log?: OperationLogCall,
  ): Promise<Row> {
    if (!asText(input.productId)) fail('invalid-input', 'productId');
    if (!(Number.isFinite(input.planQty) && input.planQty > 0)) fail('invalid-input', 'planQty');
    if (input.ownerUserId !== null && input.ownerUserId !== undefined && input.ownerUserId !== '') {
      if (!(await this.employees.isActive(input.ownerUserId))) fail('owner-inactive', 'ownerUserId');
    }
    await this.assertSalesOrder(input.salesOrderId);
    // 已下达工单不允许改锁版快照：create 不接受 lockedBomId，显式传值由路由剥掉。
    const asOf = iso(input.demandDate) ?? today();
    const version = await this.lockBom(input.productId, asOf);
    const id = await this.database.transaction(async (tx) => {
      const now = new Date().toISOString();
      const docNo = await this.codes.nextCode(tx, CODE_PREFIXES.workOrder);
      const { record } = await tx.repository<Row>('workOrders').createOne({
        values: {
          id: randomUUID(),
          docNo,
          name: asText(input.name) === '' ? null : input.name ?? null,
          plannedStartAt: iso(input.plannedStartAt),
          plannedEndAt: iso(input.plannedEndAt),
          ownerUserId: asText(input.ownerUserId) === '' ? null : input.ownerUserId ?? null,
          sourceKey: asText(input.sourceKey) === '' ? null : input.sourceKey ?? null,
          salesOrderId: input.salesOrderId ?? null,
          internalProductionOrderId: null,
          productId: input.productId,
          demandDate: iso(input.demandDate),
          planQty: input.planQty,
          lockedBomId: version.bomId,
          lockedBomVersion: version.version,
          priority: asText(input.priority ?? '') === '' ? null : input.priority,
          status: 'issued',
          remark: input.remark ?? '',
          createdById: actorId,
          createdAt: now,
          updatedAt: now,
        } as never,
      });
      await this.operationsFromRoute(
        tx, String(record.id), input.productId, input.processRouteId, input.operations,
      );
      if (log !== undefined) {
        await recordOperation(await tx.client<Knex>(), log.actor, {
          docType: 'workOrders', docId: String(record.id), docNo,
          action: 'create',
          changeSummary: { changed: [
            ...(input.name === undefined ? [] : [{ field: 'name', after: input.name }]),
            ...(input.ownerUserId === undefined ? [] : [{ field: 'ownerUserId', after: input.ownerUserId }]),
            { field: 'planQty', after: input.planQty },
            ...(input.demandDate === undefined ? [] : [{ field: 'demandDate', after: iso(input.demandDate) }]),
            { field: 'status', after: 'issued' },
            ...(input.priority === undefined ? [] : [{ field: 'priority', after: input.priority }]),
            ...(input.remark === undefined ? [] : [{ field: 'remark', after: input.remark }]),
          ] },
          requestId: log.requestId,
          whitelist: [...OPLOG_FIELDS, 'name', 'ownerUserId', 'plannedStartAt', 'plannedEndAt'],
          sensitiveFields: [],
        });
      }
      return String(record.id);
    });
    return await this.detailWorkOrder(id);
  }

  /**
   * RS-MFG-012：复制工单。新单号、status=issued；按设计只复制 planQty、demandDate、
   * priority、ownerUserId 与锁版 BOM、工序行；报工与良品数不复制（新单从零开始），
   * 销售订单与内部生产单的关联、名称与计划起止也不带走。
   */
  public async copyWorkOrder(
    id: string, input: CopyWorkOrderInput, actorId: string, log?: OperationLogCall,
  ): Promise<Row> {
    const source = await this.database.repository<Row>('workOrders').findOne({
      filter: { id } as never,
    });
    if (source === undefined) fail('not-found', id);
    if (String(source.status) === 'closed') fail('not-copyable', stringOrNull(source.docNo) ?? id);
    const newId = await this.database.transaction(async (tx) => {
      const now = new Date().toISOString();
      const docNo = await this.codes.nextCode(tx, CODE_PREFIXES.workOrder);
      const demandDate = input.demandDate !== undefined ? iso(input.demandDate) : iso(source.demandDate);
      const { record } = await tx.repository<Row>('workOrders').createOne({
        values: {
          id: randomUUID(),
          docNo,
          salesOrderId: null,
          internalProductionOrderId: null,
          productId: source.productId,
          demandDate,
          planQty: decimal(source.planQty),
          lockedBomId: source.lockedBomId,
          lockedBomVersion: source.lockedBomVersion,
          priority: source.priority ?? null,
          ownerUserId: source.ownerUserId ?? null,
          status: 'issued',
          remark: '',
          createdById: actorId,
          createdAt: now,
          updatedAt: now,
        } as never,
      });
      const createdId = String(record.id);
      const operations = await tx.repository<Row>('workOrderOperations').findMany({
        filter: { workOrderId: id } as never,
      });
      for (const operation of [...operations].sort(
        (left, right) => Number(left.stepNo) - Number(right.stepNo),
      )) {
        await tx.repository<Row>('workOrderOperations').createOne({
          values: {
            id: randomUUID(),
            workOrderId: createdId,
            operationId: operation.operationId,
            stepNo: Number(operation.stepNo),
            planQty: decimal(operation.planQty),
            goodQty: 0,
            badQty: 0,
            reopenCount: 0,
            status: 'issued',
          } as never,
        });
      }
      if (log !== undefined) {
        await recordOperation(await tx.client<Knex>(), log.actor, {
          docType: 'workOrders', docId: createdId, docNo,
          action: 'copy',
          reason: `复制自工单 ${stringOrNull(source.docNo) ?? id}`,
          changeSummary: { changed: [
            { field: 'planQty', after: decimal(source.planQty) },
            { field: 'demandDate', after: demandDate },
            { field: 'status', after: 'issued' },
          ] },
          requestId: log.requestId,
          whitelist: [...OPLOG_FIELDS, 'ownerUserId'],
          sensitiveFields: [],
        });
      }
      return createdId;
    });
    // 与 createWorkOrder 同一写法：详情在事务提交之后读，别的事务看不见未提交的行。
    return await this.detailWorkOrder(newId);
  }

  /**
   * RS-MFG-015：内部生产单生产完成。只允许 issued；其下所有工单必须已经 completed，
   * 否则 422 INTERNAL_ORDER_NOT_COMPLETED。检查与写入在同一个事务里，完成后再有人
   * 往这张单下开工单也进不来（下达只在 draft 上发生）。
   */
  public async completeInternal(id: string, actorId: string, requestId: string): Promise<Row> {
    return await this.database.transaction(async (tx) => {
      const order = await tx.repository<Row>('internalProductionOrders').findOne({
        filter: { id } as never,
      });
      if (order === undefined) fail('not-found', id);
      const status = String(order.status);
      if (status !== 'issued') fail('state-invalid', status);
      const workOrders = await tx.repository<Row>('workOrders').findMany({
        filter: { internalProductionOrderId: id } as never,
      });
      const unfinished = workOrders.filter((row) => String(row.status) !== 'completed');
      if (workOrders.length === 0 || unfinished.length > 0) {
        fail('internal-not-completed',
          unfinished.map((row) => stringOrNull(row.docNo) ?? String(row.id)).sort().join('、'));
      }
      const { record } = await tx.repository<Row>('internalProductionOrders').updateOne({
        filter: { id } as never,
        values: { status: 'completed', updatedAt: new Date().toISOString() } as never,
      });
      const knex = await tx.client<Knex>();
      await recordOperation(knex, await operationActor(knex, actorId), {
        docType: 'internalProductionOrders',
        docId: id,
        docNo: stringOrNull(order.docNo),
        action: 'complete',
        reason: `全部 ${workOrders.length} 张工单已完成`,
        changeSummary: {
          changed: [
            { field: 'status', before: status, after: 'completed' },
            { field: 'workOrderCount', after: workOrders.length },
          ],
        },
        requestId,
        whitelist: ISSUE_WHITELIST,
        sensitiveFields: [],
      });
      return await this.internalView(record);
    });
  }

  public async operateWorkOrder(
    id: string, action: WorkOrderAction, log?: OperationLogCall,
  ): Promise<Row> {
    await this.database.transaction(async (tx) => {
      const row = await tx.repository<Row>('workOrders').findOne({
        filter: { id } as never,
      });
      if (row === undefined) fail('not-found', id);
      const status = String(row.status);
      const before = status;
      const target = action === 'online' ? 'online' : action === 'complete' ? 'completed' : 'closed';
      if (
        (action === 'online' && status !== 'issued') ||
        (action === 'complete' && status !== 'online') ||
        (action === 'close' && status !== 'completed')
      ) {
        fail('state-invalid', status);
      }
      if (action === 'online') {
        // R-155 S2：0 工序工单不允许上线，避免上线后报工、单台码与生产入库全断。
        const operations = await tx.repository<Row>('workOrderOperations').findMany({
          filter: { workOrderId: id } as never,
        });
        if (operations.length === 0) fail('no-operations', 'online');
      }
      if (action === 'complete') {
        const operations = await tx.repository<Row>('workOrderOperations').findMany({
          filter: { workOrderId: id } as never,
        });
        if (operations.length === 0) fail('state-invalid', 'no-operations');
        for (const operation of operations) {
          if (decimal(operation.goodQty) + decimal(operation.badQty) < decimal(operation.planQty)) {
            fail('state-invalid', String(operation.operationId));
          }
        }
      }
      await tx.repository<Row>('workOrders').updateOne({
        filter: { id } as never,
        values: { status: target, updatedAt: new Date().toISOString() } as never,
      });
      if (action === 'online') {
        await tx.repository<Row>('workOrderOperations').updateMany({
          filter: { workOrderId: id, status: 'issued' } as never,
          values: { status: 'online' } as never,
        });
      }
      if (log !== undefined) {
        await recordOperation(await tx.client<Knex>(), log.actor, {
          docType: 'workOrders', docId: id,
          docNo: textOrNull(row.docNo),
          action,
          changeSummary: { changed: [
            { field: 'status', before, after: target },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: [],
        });
      }
    });
    return await this.detailWorkOrder(id);
  }

  public async reopenOperation(
    id: string, operationId: string, log?: OperationLogCall,
  ): Promise<Row> {
    await this.database.transaction(async (tx) => {
      const order = await tx.repository<Row>('workOrders').findOne({
        filter: { id } as never,
      });
      if (order === undefined) fail('not-found', id);
      if (order.status !== 'online') fail('state-invalid', String(order.status));
      const operation = await tx.repository<Row>('workOrderOperations').findOne({
        filter: { id: operationId, workOrderId: id } as never,
      });
      if (operation === undefined) fail('not-found', operationId);
      if (operation.status !== 'completed') fail('state-invalid', String(operation.status));
      await tx.repository<Row>('workOrderOperations').updateOne({
        filter: { id: operationId } as never,
        values: {
          status: 'online',
          reopenCount: Number(operation.reopenCount) + 1,
        } as never,
      });
      if (log !== undefined) {
        await recordOperation(await tx.client<Knex>(), log.actor, {
          docType: 'workOrders', docId: id,
          docNo: textOrNull(order.docNo),
          action: 'reopen',
          changeSummary: { changed: [
            { field: 'status', before: String(operation.status), after: 'online' },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: [],
        });
      }
    });
    return await this.detailWorkOrder(id);
  }

  public async operationOf(id: string): Promise<Row | undefined> {
    return await this.database.repository<Row>('workOrderOperations').findOne({
      filter: { id } as never,
    });
  }
}

export const productionOrdersToken: ServiceToken<DatabaseProductionOrdersService> =
  createServiceToken<DatabaseProductionOrdersService>('app/production-orders-reader');

export default class ProductionOrdersProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.production-orders';

  public override register(): void {
    this.app.container.singleton(productionOrdersToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      const bomExploder = this.app.container.resolve(bomExploderToken);
      const employees = this.app.container.resolve(employeeServiceToken);
      return new DatabaseProductionOrdersService(database, codes, bomExploder, employees);
    });
  }
}
