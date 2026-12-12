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

import { type OperationLogCall } from '../helpers/operation-log-call.js';
import { recordOperation } from '../helpers/record-operation.js';
import type { Knex } from 'knex';

import { codeServiceToken, CODE_PREFIXES, type CodeService } from './codes.js';
import { employeeServiceToken, type EmployeeService } from './employee-service.js';
import { productUnitsToken, type ProductUnitsMutations } from './product-units.js';

/**
 * R-023 W3-4：报工的读写与过账。
 *
 * 良品累计不超工序计划数，不良不占上限但单条不超计划且必须挂在用不良品项；
 * 草稿 PATCH 用库里的最新累计重算上限；过账后不能撤销、不能改数。
 * 过账在工单工序行锁内重查累计：两个人同时过账必然串行，第二个拿不到超额的量。
 * 良品率读时算、不落库；员工只回 { userId, name }。
 */

/** R-079 接入批次⑥b：报工白名单只放数量/日期/状态/班次，经办人只记「改过」。 */
const OPLOG_FIELDS = [
  'goodQty', 'badQty', 'reportedAt', 'status', 'shiftId', 'equipment', 'note',
] as const;
const OPLOG_SENSITIVE = ['employeeUserId'] as const;
const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

export type WorkReportRuleCode =
  | 'not-found'
  | 'qty-invalid'
  | 'exceed-plan'
  | 'not-draft'
  | 'defect-required'
  | 'defect-invalid'
  | 'invalid-input'
  | 'state-invalid'
  | 'employee-mismatch';

export class WorkReportRuleError extends Error {
  public constructor(
    readonly code: WorkReportRuleCode,
    readonly detail?: string,
  ) {
    super(`Work report rule violated: ${code}`);
    this.name = 'WorkReportRuleError';
  }
}

function fail(code: WorkReportRuleCode, detail?: string): never {
  throw new WorkReportRuleError(code, detail);
}

export type Row = Record<string, unknown>;
/** 会话身份：actorId 与员工编号都来自会话，不读请求体里的 actor 类字段。 */
export interface ReportActor {
  readonly actorId: string;
  readonly employeeUserId: string;
  readonly mayReportForOthers: boolean;
}
export interface WorkReportInput {
  // 复刻补齐 第 6 条：工作中心与设备随报工记录写入；质检状态不由此端点收。
  readonly workCenterId?: string | null;
  readonly equipment?: string | null;
  /** RS-MFG-013：报工备注，可空。 */
  readonly note?: string | null;
  readonly workOrderOperationId: string;
  readonly shiftId: string;
  readonly employeeUserId?: string | null;
  readonly goodQty: number;
  readonly badQty: number;
  readonly defectItemId?: string | null;
  readonly simultaneousComplete?: boolean;
  readonly reportedAt?: string | null;
  /** R-092：扫码定位带进来的单台码；草稿只校验归属、不回写码状态。 */
  readonly productUnitCode?: string | null;
  /** 默认 draft；posted 由路由二次授权后才传进来。 */
  readonly status?: 'draft' | 'posted';
}
export interface WorkReportPatch {
  readonly shiftId?: string;
  readonly employeeUserId?: string;
  readonly goodQty?: number;
  readonly badQty?: number;
  readonly defectItemId?: string | null;
  readonly simultaneousComplete?: boolean;
  readonly reportedAt?: string | null;
  /** RS-MFG-013：设备与备注在草稿上可改；过账后仍然只读。 */
  readonly equipment?: string | null;
  readonly note?: string | null;
}
export interface WorkReportQuery {
  readonly workOrderId?: string;
  readonly shiftId?: string;
  readonly employeeUserId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly pageSize: number;
}

const iso = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? '';
};
const decimal = (value: unknown): number => Number(value ?? 0);
const round4 = (value: number): number => Math.round(value * 10000) / 10000;
const asText = (value: unknown): string =>
  typeof value === 'string' && value.trim() !== '' ? value : '';

export interface WorkReportsReader {
  list(query: WorkReportQuery): Promise<{ items: readonly Row[]; total: number }>;
  detail(id: string): Promise<Row>;
  create(input: WorkReportInput, actor: ReportActor, postNow: boolean, log?: OperationLogCall): Promise<Row>;
  update(id: string, patch: WorkReportPatch, actor: ReportActor, log?: OperationLogCall): Promise<Row>;
  post(id: string, log?: OperationLogCall): Promise<Row>;
}

export class DatabaseWorkReportsService implements WorkReportsReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly employees: EmployeeService,
    private readonly productUnits: Pick<ProductUnitsMutations, 'assertReportCode' | 'markReported'>,
  ) {}

  private async person(userId: string): Promise<{ userId: string; name: string }> {
    const display = await this.employees.displayByIds([userId]);
    return { userId, name: display[userId]?.name ?? '' };
  }

  /** 报工人取会话身份；不传用会话，传别人只有不受限权限集指派人（root）可以。 */
  private reporter(requested: string | null | undefined, actor: ReportActor): string {
    if (requested === undefined || requested === null || requested === '') {
      return actor.employeeUserId;
    }
    if (requested !== actor.employeeUserId && !actor.mayReportForOthers) {
      fail('employee-mismatch', 'employeeUserId');
    }
    return requested;
  }

  /** 工作中心只回编号与名称，不带负责人与人员联系方式。 */
  private async workCenterSummary(value: unknown): Promise<Row | null> {
    const id = asText(value);
    if (id === '') return null;
    const center = await this.database.repository<Row>('workCenters').findOne({
      filter: { id } as never,
    });
    return center === undefined
      ? { id, code: null, name: null }
      : { id: center.id, code: asText(center.code) || null, name: asText(center.name) || null };
  }

  private async view(row: Row): Promise<Row> {
    const good = decimal(row.goodQty);
    const bad = decimal(row.badQty);
    const sum = good + bad;
    return {
      id: row.id,
      docNo: row.docNo,
      workOrderId: row.workOrderId,
      workOrderOperationId: row.workOrderOperationId,
      shiftId: row.shiftId,
      employee: await this.person(String(row.employeeUserId)),
      workCenter: await this.workCenterSummary(row.workCenterId),
      equipment: asText(row.equipment) === '' ? null : row.equipment ?? null,
      note: asText(row.note) === '' ? null : row.note ?? null,
      inspectionStatus: asText(row.inspectionStatus) === '' ? null : row.inspectionStatus ?? null,
      goodQty: good,
      badQty: bad,
      goodRate: sum === 0 ? 0 : round4(good / sum),
      defectItemId: row.defectItemId ?? null,
      simultaneousComplete: row.simultaneousComplete === true,
      status: row.status,
      reportedAt: iso(row.reportedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  /** 工单必须已上线：issued 还没开工，closed 是终态；都不许报工。 */
  private async assertReportable(tx: DatabaseConnection, workOrderId: string): Promise<void> {
    const order = await tx.repository<Row>('workOrders').findOne({
      filter: { id: workOrderId } as never,
    });
    if (order === undefined) fail('not-found', workOrderId);
    if (order.status !== 'online') fail('state-invalid', String(order.status));
  }

  private async lockOperation(
    tx: DatabaseConnection,
    operationId: string,
  ): Promise<Row> {
    const knex = await tx.client<Knex>();
    // 原始 knex 行是 snake_case；这里显式起别名，避免把 work_order_id 当成 workOrderId。
    const row = await knex('work_order_operations')
      .select([
        'id',
        'work_order_id as workOrderId',
        'operation_id as operationId',
        'step_no as stepNo',
        'plan_qty as planQty',
        'good_qty as goodQty',
        'bad_qty as badQty',
        'reopen_count as reopenCount',
        'status',
      ])
      .where({ id: operationId })
      .forUpdate()
      .first<Row | undefined>();
    if (row === undefined) fail('not-found', operationId);
    return row;
  }

  /** 只看已过账报工：草稿不计入上限，改草稿时拿的就是库里的最新累计。 */
  private async postedGood(
    tx: DatabaseConnection,
    operationId: string,
  ): Promise<number> {
    const posted = await tx.repository<Row>('workReports').findMany({
      filter: { workOrderOperationId: operationId, status: 'posted' } as never,
    });
    return posted.reduce((sum, row) => sum + decimal(row.goodQty), 0);
  }

  private async assertShiftActive(shiftId: string): Promise<void> {
    const shift = await this.database.repository<Row>('shifts').findOne({
      filter: { id: shiftId, active: true } as never,
    });
    if (shift === undefined) fail('invalid-input', 'shiftId');
  }

  private async assertEmployeeActive(userId: string): Promise<void> {
    if (!(await this.employees.isActive(userId))) fail('invalid-input', 'employeeUserId');
  }

  private async assertDefect(
    tx: DatabaseConnection,
    badQty: number,
    defectItemId: string | null | undefined,
    planQty: number,
  ): Promise<void> {
    if (badQty < 0 || badQty > planQty) fail('qty-invalid', 'badQty');
    if (badQty === 0) return;
    if (defectItemId === null || defectItemId === undefined || defectItemId === '') {
      fail('defect-required', 'defectItemId');
    }
    const defect = await tx.repository<Row>('defectItems').findOne({
      filter: { id: defectItemId, active: true } as never,
    });
    if (defect === undefined) fail('defect-invalid', defectItemId);
  }

  private assertGood(goodQty: number, planQty: number): void {
    // 一条报工至少要报一件良品；不良可以为 0（返工只报良品是正常路径）。
    if (!Number.isFinite(goodQty) || goodQty <= 0 || goodQty > planQty) {
      fail('qty-invalid', 'goodQty');
    }
  }

  /** 过账写回工序累计；达标（良品 + 不良）才置 completed，标志位不能绕过。 */
  private async postIn(
    tx: DatabaseConnection,
    id: string,
    operation: Row,
  ): Promise<void> {
    const report = await tx.repository<Row>('workReports').findOne({
      filter: { id } as never,
    });
    if (report === undefined) fail('not-found', id);
    if (report.status !== 'draft') fail('not-draft', String(report.status));
    const posted = await this.postedGood(tx, String(operation.id));
    if (posted + decimal(report.goodQty) > decimal(operation.planQty)) {
      fail('exceed-plan', String(operation.planQty));
    }
    const goodQty = decimal(operation.goodQty) + decimal(report.goodQty);
    const badQty = decimal(operation.badQty) + decimal(report.badQty);
    const reached = goodQty + badQty >= decimal(operation.planQty);
    await tx.repository<Row>('workOrderOperations').updateOne({
      filter: { id: String(operation.id) } as never,
      values: {
        goodQty,
        badQty,
        ...(reached ? { status: 'completed' } : {}),
      } as never,
    });
    await tx.repository<Row>('workReports').updateOne({
      filter: { id } as never,
      values: { status: 'posted', updatedAt: new Date().toISOString() } as never,
    });
  }

  public async list(query: WorkReportQuery): Promise<{
    items: readonly Row[]; total: number;
  }> {
    const filter: Record<string, unknown> = {};
    if (query.workOrderId !== undefined) filter.workOrderId = query.workOrderId;
    if (query.shiftId !== undefined) filter.shiftId = query.shiftId;
    if (query.employeeUserId !== undefined) filter.employeeUserId = query.employeeUserId;
    const rows = await this.database.repository<Row>('workReports').findMany({
      filter: Object.keys(filter).length === 0 ? undefined : filter as never,
    });
    const matched = rows.filter((row) => {
      const reportedAt = iso(row.reportedAt) ?? '';
      if (query.from !== undefined && reportedAt.slice(0, 10) < query.from) return false;
      if (query.to !== undefined && reportedAt.slice(0, 10) > query.to) return false;
      return true;
    }).sort((left, right) => String(right.reportedAt) < String(left.reportedAt) ? -1 : 1);
    const items = await Promise.all(
      matched.slice((query.page - 1) * query.pageSize, query.page * query.pageSize)
        .map((row) => this.view(row)),
    );
    return { items, total: matched.length };
  }

  /**
   * 详情的四个窄摘要（R-023 回包契约）：工单单号、工序行序号与工序名、班次标题、
   * 不良品编码与名。不带金额、销售订单与客户、人员收件地址；标识键仍由 view() 原样保留。
   */
  private async summaries(row: Row): Promise<Row> {
    const workOrder = await this.database.repository<Row>('workOrders').findOne({
      filter: { id: asText(row.workOrderId) } as never,
    });
    const line = await this.database.repository<Row>('workOrderOperations').findOne({
      filter: { id: asText(row.workOrderOperationId) } as never,
    });
    const operation = line === undefined
      ? undefined
      : await this.database.repository<Row>('operations').findOne({
          filter: { id: asText(line.operationId) } as never,
        });
    const shiftId = asText(row.shiftId);
    const shift = shiftId === ''
      ? undefined
      : await this.database.repository<Row>('shifts').findOne({
          filter: { id: shiftId } as never,
        });
    const defectItemId = asText(row.defectItemId);
    const defect = defectItemId === ''
      ? undefined
      : await this.database.repository<Row>('defectItems').findOne({
          filter: { id: defectItemId } as never,
        });
    return {
      workOrder: workOrder === undefined ? null
        : { id: workOrder.id, docNo: workOrder.docNo },
      operation: line === undefined ? null : {
        id: line.id,
        stepNo: Number(line.stepNo),
        name: operation?.name ?? '',
      },
      shift: shift === undefined ? null : { id: shift.id, title: shift.title },
      defectItems: defect === undefined ? [] : [{
        defectItem: { id: defect.id, code: defect.code, name: defect.name },
      }],
    };
  }

  public async detail(id: string): Promise<Row> {
    const row = await this.database.repository<Row>('workReports').findOne({
      filter: { id } as never,
    });
    if (row === undefined) fail('not-found', id);
    return { ...await this.view(row), ...await this.summaries(row) };
  }

  public async create(
    input: WorkReportInput,
    actor: ReportActor,
    postNow: boolean,
    log?: OperationLogCall,
  ): Promise<Row> {
    const employeeUserId = this.reporter(input.employeeUserId, actor);
    await this.assertShiftActive(input.shiftId);
    await this.assertEmployeeActive(employeeUserId);
    const id = await this.database.transaction(async (tx) => {
      const operation = await this.lockOperation(tx, input.workOrderOperationId);
      const planQty = decimal(operation.planQty);
      await this.assertReportable(tx, String(operation.workOrderId));
      this.assertGood(input.goodQty, planQty);
      await this.assertDefect(tx, input.badQty, input.defectItemId, planQty);
      const posted = await this.postedGood(tx, String(operation.id));
      if (posted + input.goodQty > planQty) fail('exceed-plan', String(planQty));
      if (input.productUnitCode !== undefined && input.productUnitCode !== null &&
          input.productUnitCode !== '') {
        await this.productUnits.assertReportCode(
          tx, input.productUnitCode, String(operation.workOrderId));
      }
      const now = new Date().toISOString();
      const docNo = await this.codes.nextCode(tx, CODE_PREFIXES.workReport);
      const { record } = await tx.repository<Row>('workReports').createOne({
        values: {
          id: randomUUID(),
          docNo,
          workOrderId: operation.workOrderId,
          workOrderOperationId: operation.id,
          shiftId: input.shiftId,
          employeeUserId,
          workCenterId: asText(input.workCenterId) === '' ? null : input.workCenterId ?? null,
          equipment: asText(input.equipment) === '' ? null : input.equipment ?? null,
          note: asText(input.note) === '' ? null : input.note ?? null,
          goodQty: input.goodQty,
          badQty: input.badQty,
          defectItemId: input.badQty > 0 ? input.defectItemId ?? null : null,
          simultaneousComplete: input.simultaneousComplete === true,
          // R-092：草稿只存关联，码的四个报工列与状态都等过账才写。
          productUnitCode: input.productUnitCode ?? null,
          status: 'draft',
          reportedAt: iso(input.reportedAt) ?? now,
          createdById: actor.actorId,
          createdAt: now,
          updatedAt: now,
        } as never,
      });
      if (postNow) await this.postIn(tx, String(record.id), operation);
      if (log !== undefined) {
        await recordOperation(await tx.client<Knex>(), log.actor, {
          docType: 'workReports', docId: String(record.id), docNo,
          action: 'create',
          changeSummary: { changed: [
            { field: 'goodQty', after: input.goodQty },
            { field: 'badQty', after: input.badQty },
            { field: 'reportedAt', after: iso(input.reportedAt) ?? now },
            { field: 'status', after: postNow ? 'posted' : 'draft' },
            { field: 'shiftId', after: input.shiftId },
            ...(input.equipment === undefined ? [] : [{ field: 'equipment', after: input.equipment }]),
            ...(input.note === undefined ? [] : [{ field: 'note', after: input.note }]),
            { field: 'employeeUserId', changed: true },
          ] },
          requestId: log.requestId,
          whitelist: [...OPLOG_FIELDS, 'workCenterId'],
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
      return String(record.id);
    });
    return await this.detail(id);
  }

  public async update(
    id: string, patch: WorkReportPatch, actor: ReportActor, log?: OperationLogCall,
  ): Promise<Row> {
    const current = await this.database.repository<Row>('workReports').findOne({
      filter: { id } as never,
    });
    if (current === undefined) fail('not-found', id);
    if (current.status !== 'draft') fail('not-draft', String(current.status));
    const allowed = new Set([
      'shiftId', 'employeeUserId', 'goodQty', 'badQty', 'defectItemId',
      'simultaneousComplete', 'reportedAt', 'equipment', 'note',
    ]);
    // body 里的会话类字段一律忽略，不让调用方借它们冒充 actor。
    const sessionFields = new Set([
      'actor', 'actorId', 'createdById', 'updatedById', 'sessionUserId', 'userId',
    ]);
    for (const key of Object.keys(patch)) {
      if (sessionFields.has(key)) continue;
      if (!allowed.has(key)) fail('invalid-input', key);
    }
    const employeeUserId = patch.employeeUserId === undefined
      ? undefined
      : this.reporter(patch.employeeUserId, actor);
    if (patch.shiftId !== undefined) await this.assertShiftActive(patch.shiftId);
    if (employeeUserId !== undefined) await this.assertEmployeeActive(employeeUserId);
    await this.database.transaction(async (tx) => {
      const operation = await this.lockOperation(tx, String(current.workOrderOperationId));
      const planQty = decimal(operation.planQty);
      const goodQty = patch.goodQty === undefined ? decimal(current.goodQty) : patch.goodQty;
      const badQty = patch.badQty === undefined ? decimal(current.badQty) : patch.badQty;
      const defectItemId = Object.prototype.hasOwnProperty.call(patch, 'defectItemId')
        ? patch.defectItemId
        : current.defectItemId;
      this.assertGood(goodQty, planQty);
      await this.assertDefect(tx, badQty, defectItemId as string | null | undefined, planQty);
      const posted = await this.postedGood(tx, String(operation.id));
      if (posted + goodQty > planQty) fail('exceed-plan', String(planQty));
      await tx.repository<Row>('workReports').updateOne({
        filter: { id } as never,
        values: {
          ...(patch.shiftId === undefined ? {} : { shiftId: patch.shiftId }),
          ...(employeeUserId === undefined ? {} : { employeeUserId }),
          goodQty,
          badQty,
          defectItemId: badQty > 0 ? defectItemId ?? null : null,
          ...(patch.simultaneousComplete === undefined
            ? {} : { simultaneousComplete: patch.simultaneousComplete }),
          ...(patch.reportedAt === undefined ? {} : { reportedAt: patch.reportedAt }),
          ...(patch.equipment === undefined
            ? {} : { equipment: asText(patch.equipment) === '' ? null : patch.equipment }),
          ...(patch.note === undefined
            ? {} : { note: asText(patch.note) === '' ? null : patch.note }),
          updatedAt: new Date().toISOString(),
        } as never,
      });
      if (log !== undefined) {
        await recordOperation(await tx.client<Knex>(), log.actor, {
          docType: 'workReports', docId: id,
          docNo: textOrNull(current.docNo),
          action: 'update',
          changeSummary: { changed: [
            ...(patch.goodQty === undefined ? [] : [{
              field: 'goodQty', before: decimal(current.goodQty), after: patch.goodQty,
            }]),
            ...(patch.badQty === undefined ? [] : [{
              field: 'badQty', before: decimal(current.badQty), after: patch.badQty,
            }]),
            ...(patch.reportedAt === undefined ? [] : [{
              field: 'reportedAt', before: iso(current.reportedAt), after: patch.reportedAt,
            }]),
            ...(patch.shiftId === undefined ? [] : [{
              field: 'shiftId', before: String(current.shiftId), after: patch.shiftId,
            }]),
            ...(patch.equipment === undefined ? [] : [{
              field: 'equipment', before: current.equipment ?? null, after: patch.equipment,
            }]),
            ...(patch.note === undefined ? [] : [{
              field: 'note', before: current.note ?? null, after: patch.note,
            }]),
            ...(employeeUserId === undefined ? [] : [{ field: 'employeeUserId', changed: true as const }]),
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
    });
    return await this.detail(id);
  }

  public async post(id: string, log?: OperationLogCall): Promise<Row> {
    const current = await this.database.repository<Row>('workReports').findOne({
      filter: { id } as never,
    });
    if (current === undefined) fail('not-found', id);
    if (current.status !== 'draft') fail('not-draft', String(current.status));
    await this.database.transaction(async (tx) => {
      // 行锁拿在工单工序上；两个会话同时过账时第二个在锁上等待，再按库里最新累计重查。
      const operation = await this.lockOperation(tx, String(current.workOrderOperationId));
      await this.assertReportable(tx, String(operation.workOrderId));
      await this.postIn(tx, id, operation);
      // R-092：过账与码回写同一事务；码被作废或占用时整单回滚。
      await this.productUnits.markReported(tx, id, log);
      if (log !== undefined) {
        await recordOperation(await tx.client<Knex>(), log.actor, {
          docType: 'workReports', docId: id,
          docNo: textOrNull(current.docNo),
          action: 'post',
          changeSummary: { changed: [
            { field: 'status', before: 'draft', after: 'posted' },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
    });
    return await this.detail(id);
  }
}

export const workReportsToken: ServiceToken<DatabaseWorkReportsService> =
  createServiceToken<DatabaseWorkReportsService>('app/work-reports-reader');

export default class WorkReportsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.work-reports';

  public override register(): void {
    this.app.container.singleton(workReportsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      const employees = this.app.container.resolve(employeeServiceToken);
      const productUnits = this.app.container.resolve(productUnitsToken);
      return new DatabaseWorkReportsService(database, codes, employees, productUnits);
    });
  }
}
