import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  isUniqueConstraintViolation,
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

import { codeServiceToken, type CodeService } from './codes.js';
import { employeeServiceToken, type EmployeeService } from './employee-service.js';

/**
 * R-092 单台产品码的读写与两个扫码入口的服务挂点。
 *
 * 一台一码：unitCode 全表唯一；生成时锁工单行、在同一事务里重查「计划数 − 已生成数」，
 * 不用建单时的快照。报工草稿只校验码、不回写；过账才把四个报工列写回码。
 * 入库扫码锁工单与码行，扫过的码同事务写 received 与批次，失败整单回滚。
 * 人员只回 { userId, name }，没有邮箱、手机、工号、部门。
 */

/** R-079 接入批次⑥b：单台码的更正不记价格，经办人只记「改过」。 */
const OPLOG_UNIT_FIELDS = ['status', 'unitCode', 'workOrderId'] as const;

export type ProductUnitRuleCode =
  | 'not-found'
  | 'state-invalid'
  | 'exceed-plan'
  | 'code-duplicate'
  | 'work-order-mismatch'
  | 'already-received'
  | 'qty-mismatch'
  | 'receipt-exceed-good'
  | 'invalid-input';

export class ProductUnitRuleError extends Error {
  public constructor(
    readonly code: ProductUnitRuleCode,
    readonly detail?: string,
  ) {
    super(`Product unit rule violated: ${code}`);
    this.name = 'ProductUnitRuleError';
  }
}

function fail(code: ProductUnitRuleCode, detail?: string): never {
  throw new ProductUnitRuleError(code, detail);
}

export type Row = Record<string, unknown>;
const PRODUCT_CODE_PREFIX = 'SN';

export interface ProductUnitQuery {
  readonly workOrderId?: string;
  readonly status?: string;
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ProductUnitReceiptLine {
  readonly id: string;
  readonly itemId: string;
  readonly batchNo: string;
  readonly qty: number;
}

export interface ProductUnitsReader {
  list(query: ProductUnitQuery): Promise<{ items: readonly Row[]; total: number }>;
  lookup(code: string): Promise<Row>;
  trace(code: string): Promise<Row>;
  /** R-006：按领料批次反查工单下的单台码；粒度只到工单，不按单台记领料。 */
  traceByBatch(
    itemId: string,
    batchNo: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: readonly Row[]; total: number }>;
}

export interface ProductUnitsMutations {
  /** 只判码的归属与状态（建单流程里要在数量上限之前判一次，给出准确的原因）。 */
  assertCodesReceivable(
    knex: Knex,
    input: { workOrderId: string; codes: readonly string[] },
  ): Promise<void>;
  generate(workOrderId: string, qty: number, actorId: string, log?: OperationLogCall): Promise<{ codes: string[] }>;
  voidUnit(id: string, log?: OperationLogCall, reason?: string): Promise<Row>;
  /** 报工草稿：只校验码归属和状态，不回写。 */
  assertReportCode(tx: DatabaseConnection, code: string, workOrderId: string): Promise<void>;
  /** 报工过账：回写四个报工列并把码置 reported。 */
  markReported(tx: DatabaseConnection, reportId: string, log?: OperationLogCall): Promise<void>;
  /** 完工入库：校验数量与良品上限，逐码锁定并绑定入库单与批次。 */
  bindReceipt(
    tx: DatabaseConnection,
    input: {
      workOrderId: string;
      codes: readonly string[];
      stockDocId: string;
      lines: readonly ProductUnitReceiptLine[];
    },
  ): Promise<void>;
}

const iso = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? '';
};
const decimal = (value: unknown): number => Number(value ?? 0);
const text = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : JSON.stringify(value);
};

export class DatabaseProductUnitsService implements ProductUnitsReader, ProductUnitsMutations {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly employees: EmployeeService,
  ) {}

  private async person(userId: string): Promise<{ userId: string; name: string }> {
    const display = await this.employees.displayByIds([userId]);
    return { userId, name: display[userId]?.name ?? '' };
  }

  private async view(row: Row): Promise<Row> {
    const employeeUserId = row.employeeUserId === null || row.employeeUserId === undefined
      ? null
      : text(row.employeeUserId);
    return {
      id: row.id,
      unitCode: row.unitCode,
      itemId: row.itemId,
      workOrderId: row.workOrderId,
      workOrderOperationId: row.workOrderOperationId ?? null,
      batchNo: row.batchNo ?? null,
      reportId: row.reportId ?? null,
      reportedAt: iso(row.reportedAt),
      employee: employeeUserId === null
        ? null
        : await this.person(employeeUserId),
      status: row.status,
      receiptStockDocId: row.receiptStockDocId ?? null,
      receiptLineId: row.receiptLineId ?? null,
      receivedAt: iso(row.receivedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  public async list(query: ProductUnitQuery): Promise<{
    items: readonly Row[]; total: number;
  }> {
    const knex = await this.database.connection().client<Knex>();
    const base = knex('product_units').modify((builder) => {
      if (query.workOrderId !== undefined) void builder.where('work_order_id', query.workOrderId);
      if (query.status !== undefined) void builder.where('status', query.status);
      if (query.q !== undefined && query.q !== '') void builder.whereILike('unit_code', `%${query.q}%`);
    });
    const totalRow = await base.clone().count('id as count').first<{ count?: number | string }>();
    const total = Number(totalRow?.count ?? 0);
    const rows = await base.clone()
      .select<Row[]>([
        'id', 'unit_code as unitCode', 'item_id as itemId',
        'work_order_id as workOrderId', 'work_order_operation_id as workOrderOperationId',
        'batch_no as batchNo', 'report_id as reportId', 'reported_at as reportedAt',
        'employee_user_id as employeeUserId', 'status',
        'receipt_stock_doc_id as receiptStockDocId', 'receipt_line_id as receiptLineId',
        'received_at as receivedAt', 'created_at as createdAt', 'updated_at as updatedAt',
      ])
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    return {
      items: await Promise.all(rows.map((row: Row) => this.view(row))),
      total,
    };
  }

  public async lookup(code: string): Promise<Row> {
    const knex = await this.database.connection().client<Knex>();
    const unit = await knex('product_units')
      .select([
        'unit_code as unitCode', 'work_order_id as workOrderId', 'status',
      ])
      .where({ unit_code: code }).first<Row | undefined>();
    if (unit === undefined) fail('not-found', code);
    if (unit.status === 'void' || unit.status === 'received') fail('state-invalid', text(unit.status) ?? '');
    const order = await knex('work_orders')
      .select('doc_no as workOrderNo').where({ id: unit.workOrderId }).first<Row | undefined>();
    const operations = await knex('work_order_operations as wo')
      .leftJoin('operations as o', 'o.id', 'wo.operation_id')
      .select([
        'wo.id as workOrderOperationId', 'wo.step_no as stepNo',
        'o.name as operationName', 'wo.status as status',
      ])
      .where({ 'wo.work_order_id': unit.workOrderId })
      .orderBy('wo.step_no', 'asc') as Row[];
    return {
      unitCode: unit.unitCode,
      workOrderId: unit.workOrderId,
      workOrderNo: order?.workOrderNo ?? null,
      operations: operations.map((row) => ({
        workOrderOperationId: row.workOrderOperationId,
        stepNo: Number(row.stepNo),
        operationName: row.operationName ?? null,
        status: row.status,
      })),
      status: unit.status,
    };
  }

  public async trace(code: string): Promise<Row> {
    const knex = await this.database.connection().client<Knex>();
    const unit = await knex('product_units')
      .select([
        'unit_code as unitCode', 'item_id as itemId', 'work_order_id as workOrderId',
        'report_id as reportId', 'batch_no as batchNo', 'received_at as receivedAt',
        'receipt_stock_doc_id as receiptStockDocId',
      ])
      .where({ unit_code: code }).first<Row | undefined>();
    if (unit === undefined) fail('not-found', code);
    const workOrderId = text(unit.workOrderId) ?? '';

    const order = await knex('work_orders')
      .select([
        'id', 'doc_no as docNo', 'product_id as productId', 'plan_qty as planQty',
        'demand_date as demandDate', 'status', 'created_at as createdAt',
      ])
      .where({ id: workOrderId }).first<Row | undefined>();

    const reportRows = await knex('work_reports')
      .select([
        'id', 'doc_no as docNo', 'reported_at as reportedAt', 'shift_id as shiftId',
        'employee_user_id as employeeUserId', 'good_qty as goodQty', 'bad_qty as badQty',
      ])
      .where({ work_order_id: workOrderId, status: 'posted' })
      .orderBy('reported_at', 'asc') as Row[];
    const names = await this.employees.displayByIds(
      reportRows.map((row) => text(row.employeeUserId) ?? ''));
    const reports = await Promise.all(reportRows.map(async (row) => {
      const userId = text(row.employeeUserId) ?? '';
      return {
        id: row.id,
        docNo: row.docNo,
        reportedAt: iso(row.reportedAt),
        shiftId: row.shiftId,
        employee: { userId, name: names[userId]?.name ?? '' },
        goodQty: decimal(row.goodQty),
        badQty: decimal(row.badQty),
        primary: row.id === unit.reportId,
      };
    }));

    // 当前库存来源枚举没有工单，按 W3-0 约定的 source_type/source_id 找按工单领料的出库单；
    // 没有记录时回空数组，不编造批次。
    const batchRows = await knex('stock_doc_lines as l')
      .join('stock_docs as d', 'd.id', 'l.doc_id')
      .distinct('l.batch_no as batchNo')
      .where({ 'd.doc_type': 'out', 'd.source_type': 'work_order', 'd.source_id': workOrderId })
      .orderBy('l.batch_no', 'asc') as Row[];
    const batches = batchRows
      .map((row) => text(row.batchNo) ?? '')
      .filter((batchNo) => batchNo !== '');

    let receipt: Row | null = null;
    if (unit.receiptStockDocId !== null && unit.receiptStockDocId !== undefined) {
      const doc = await knex('stock_docs')
        .select(['id', 'doc_no as docNo', 'doc_type as docType'])
        .where({ id: unit.receiptStockDocId }).first<Row | undefined>();
      receipt = {
        id: doc?.id ?? unit.receiptStockDocId,
        docNo: doc?.docNo ?? null,
        batchNo: unit.batchNo ?? null,
        receivedAt: iso(unit.receivedAt),
      };
    }

    return {
      unitCode: unit.unitCode,
      itemId: unit.itemId,
      workOrder: order === undefined ? null : {
        id: order.id, docNo: order.docNo, productId: order.productId,
        planQty: decimal(order.planQty), demandDate: iso(order.demandDate),
        status: order.status, createdAt: iso(order.createdAt),
      },
      reports,
      batches,
      receipt,
    };
  }

  public async traceByBatch(
    itemId: string,
    batchNo: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: readonly Row[]; total: number }> {
    const knex = await this.database.connection().client<Knex>();
    // 与正向追溯同一条路：领料出库单里 (物料, 批次) 的行属于哪张工单。
    // 领料按工单记、不按单台记，所以结果只能到工单这一层。
    const orders = await knex('stock_doc_lines as l')
      .join('stock_docs as d', 'd.id', 'l.doc_id')
      .distinct('d.source_id as workOrderId')
      .where({
        'd.doc_type': 'out',
        'd.source_type': 'work_order',
        'l.item_id': itemId,
        'l.batch_no': batchNo,
      })
      .orderBy('d.source_id', 'asc') as Row[];
    const workOrderIds = orders
      .map((row) => text(row.workOrderId) ?? '')
      .filter((workOrderId) => workOrderId !== '');
    if (workOrderIds.length === 0) return { items: [], total: 0 };

    const base = knex('product_units as pu')
      .leftJoin('work_orders as wo', 'wo.id', 'pu.work_order_id')
      .whereIn('pu.work_order_id', workOrderIds);
    const totalRow = await base.clone().count('pu.id as count').first<{
      count?: number | string;
    }>();
    const rows = await base.clone()
      .select<Row[]>([
        'pu.unit_code as unitCode', 'pu.work_order_id as workOrderId',
        'wo.doc_no as workOrderNo', 'pu.status as status', 'pu.batch_no as batchNo',
      ])
      .orderBy('pu.created_at', 'desc')
      .orderBy('pu.id', 'desc')
      .limit(pageSize)
      .offset((page - 1) * pageSize);
    return {
      items: rows.map((row) => ({
        unitCode: text(row.unitCode) ?? '',
        workOrderId: text(row.workOrderId) ?? '',
        workOrderNo: text(row.workOrderNo) ?? null,
        status: text(row.status) ?? '',
        batchNo: text(row.batchNo) ?? null,
      })),
      total: Number(totalRow?.count ?? 0),
    };
  }

  public async generate(
    workOrderId: string, qty: number, actorId: string, log?: OperationLogCall,
  ): Promise<{ codes: string[] }> {
    // 一台一码：数量必须是正整数；小数按保守口径整单拒绝，不向下取整悄悄少发。
    if (!Number.isSafeInteger(qty) || qty <= 0) fail('invalid-input', 'qty');
    return await this.database.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      const order = await knex('work_orders')
        .select(['id', 'product_id as productId', 'plan_qty as planQty'])
        .where({ id: workOrderId }).forUpdate().first<Row | undefined>();
      if (order === undefined) fail('not-found', workOrderId);
      const countRow = await knex('product_units')
        .count<{ count?: number | string }[]>('id as count')
        .where({ work_order_id: workOrderId }).first();
      const generated = Number(countRow?.count ?? 0);
      if (generated + qty > decimal(order.planQty)) fail('exceed-plan', String(order.planQty));

      const codes: string[] = [];
      const now = new Date().toISOString();
      for (let index = 0; index < qty; index += 1) {
        const code = await this.codes.nextCode(tx, PRODUCT_CODE_PREFIX, { period: 'none' });
        try {
          await knex('product_units').insert({
            id: randomUUID(),
            unit_code: code,
            item_id: order.productId,
            work_order_id: workOrderId,
            status: 'generated',
            created_by_id: actorId,
            created_at: now,
            updated_at: now,
          });
        } catch (error) {
          if (isUniqueConstraintViolation(error)) fail('code-duplicate', code);
          throw error;
        }
        codes.push(code);
      }
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: 'workOrders', docId: workOrderId,
          docNo: null,
          action: 'generate',
          changeSummary: { changed: [
            { field: 'qty', after: qty },
            { field: 'unitCode', after: codes.join(',') },
          ] },
          requestId: log.requestId,
          whitelist: ['qty', ...OPLOG_UNIT_FIELDS],
          sensitiveFields: [],
        });
      }
      return { codes };
    });
  }

  public async voidUnit(id: string, log?: OperationLogCall, reason?: string): Promise<Row> {
    return await this.database.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      const row = await knex('product_units')
        .select([
          'id', 'unit_code as unitCode', 'item_id as itemId',
          'work_order_id as workOrderId', 'work_order_operation_id as workOrderOperationId',
          'batch_no as batchNo', 'report_id as reportId', 'reported_at as reportedAt',
          'employee_user_id as employeeUserId', 'status',
          'receipt_stock_doc_id as receiptStockDocId', 'receipt_line_id as receiptLineId',
          'received_at as receivedAt', 'created_at as createdAt', 'updated_at as updatedAt',
        ])
        .where({ id }).forUpdate().first<Row | undefined>();
      if (row === undefined) fail('not-found', id);
      if (row.status !== 'generated') fail('state-invalid', text(row.status) ?? '');
      await knex('product_units').where({ id }).update({
        status: 'void', updated_at: new Date(),
      });
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: 'productUnits', docId: id,
          docNo: text(row.unitCode) ?? null,
          action: 'void', reason,
          changeSummary: { changed: [
            { field: 'status', before: text(row.status), after: 'void' },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_UNIT_FIELDS,
          sensitiveFields: [],
        });
      }
      return await this.view({ ...row, status: 'void' });
    });
  }

  public async assertReportCode(
    tx: DatabaseConnection,
    code: string,
    workOrderId: string,
  ): Promise<void> {
    const knex = await tx.client<Knex>();
    const row = await knex('product_units')
      .select(['work_order_id as workOrderId', 'status', 'unit_code as unitCode'])
      .where({ unit_code: code }).forUpdate().first<Row | undefined>();
    if (row === undefined) fail('not-found', code);
    if (text(row.workOrderId) !== workOrderId) fail('work-order-mismatch', code);
    if (row.status !== 'generated') {
      if (row.status === 'received') fail('already-received', code);
      fail('state-invalid', text(row.status) ?? '');
    }
  }

  public async markReported(
    tx: DatabaseConnection, reportId: string, log?: OperationLogCall,
  ): Promise<void> {
    const knex = await tx.client<Knex>();
    const report = await knex('work_reports')
      .select([
        'id', 'doc_no as docNo', 'product_unit_code as productUnitCode',
        'work_order_id as workOrderId', 'employee_user_id as employeeUserId',
        'reported_at as reportedAt',
      ])
      .where({ id: reportId }).first<Row | undefined>();
    if (report === undefined) return;
    const code = report.productUnitCode === null || report.productUnitCode === undefined
      ? null
      : text(report.productUnitCode);
    if (code === null || code === '') return;
    const unit = await knex('product_units')
      .select(['id', 'unit_code as unitCode', 'work_order_id as workOrderId', 'status'])
      .where({ unit_code: code }).forUpdate().first<Row | undefined>();
    if (unit === undefined) fail('not-found', code);
    if (text(unit.workOrderId) !== text(report.workOrderId)) fail('work-order-mismatch', code);
    if (unit.status !== 'generated') {
      if (unit.status === 'received') fail('already-received', code);
      fail('state-invalid', text(unit.status) ?? '');
    }
    await knex('product_units').where({ unit_code: code }).update({
      report_id: reportId,
      reported_at: report.reportedAt,
      employee_user_id: report.employeeUserId,
      status: 'reported',
      updated_at: new Date(),
    });
    if (log !== undefined) {
      await recordOperation(knex, log.actor, {
        docType: 'productUnits', docId: String(unit.id),
        docNo: text(unit.unitCode) ?? null,
        action: 'report',
        reason: `报工 ${text(report.docNo) ?? reportId} 过账回写`,
        changeSummary: { changed: [
          { field: 'status', before: text(unit.status), after: 'reported' },
        ] },
        requestId: log.requestId,
        whitelist: OPLOG_UNIT_FIELDS,
        sensitiveFields: [],
      });
    }
  }

  /** 先把每个码的归属与状态判清楚，再算良品上限：已入过、作废、跨工单的码不能被「良品不够」盖掉原因。
   *  真正防并发的是 bindReceipt 里逐码的 FOR UPDATE，这里只负责给出准确的原因。 */
  private async precheckStates(
    knex: Knex,
    workOrderId: string,
    codes: readonly string[],
  ): Promise<void> {
    const prechecked = await knex('product_units')
      .select(['unit_code as unitCode', 'work_order_id as workOrderId', 'status'])
      .whereIn('unit_code', [...codes]) as Row[];
    const byCode = new Map(prechecked.map((row) => [text(row.unitCode) ?? '', row]));
    for (const code of codes) {
      const row = byCode.get(code);
      if (row === undefined) fail('not-found', code);
      if (text(row.workOrderId) !== workOrderId) fail('work-order-mismatch', code);
      if (row.status === 'received') fail('already-received', code);
      if (row.status !== 'reported') fail('state-invalid', text(row.status) ?? '');
    }
  }

  public async assertCodesReceivable(
    knex: Knex,
    input: { workOrderId: string; codes: readonly string[] },
  ): Promise<void> {
    if (input.workOrderId === '' || input.codes.length === 0) fail('invalid-input', 'productUnitCodes');
    await this.precheckStates(knex, input.workOrderId, input.codes);
  }

  public async bindReceipt(
    tx: DatabaseConnection,
    input: {
      workOrderId: string;
      codes: readonly string[];
      stockDocId: string;
      lines: readonly ProductUnitReceiptLine[];
    },
  ): Promise<void> {
    const knex = await tx.client<Knex>();
    if (input.workOrderId === '' || input.codes.length === 0) fail('invalid-input', 'productUnitCodes');
    const totalQty = input.lines.reduce((sum, line) => sum + decimal(line.qty), 0);
    if (input.codes.length !== totalQty) fail('qty-mismatch', String(totalQty));
    await this.precheckStates(knex, input.workOrderId, input.codes);

    // 锁工单行让同一工单的两次入库串行；已入库只数本工单已绑定的码。
    const order = await knex('work_orders')
      .select('id').where({ id: input.workOrderId }).forUpdate().first<Row | undefined>();
    if (order === undefined) fail('not-found', input.workOrderId);
    const receivedRow = await knex('product_units')
      .count<{ count?: number | string }[]>('id as count')
      .where({ work_order_id: input.workOrderId, status: 'received' }).first();
    const received = Number(receivedRow?.count ?? 0);
    // 末道工序按 stepNo 最大取；并列时取最小的良品累计，数量只少算。
    const lastStep = await knex('work_order_operations')
      .max<{ max?: number | string }[]>('step_no as max')
      .where({ work_order_id: input.workOrderId }).first();
    let good = 0;
    if (lastStep?.max !== null && lastStep?.max !== undefined) {
      const ops = await knex('work_order_operations')
        .select(['id', 'good_qty as goodQty'])
        .where({ work_order_id: input.workOrderId, step_no: lastStep.max }) as Row[];
      good = ops.length === 0 ? 0 : Math.min(...ops.map((op) => decimal(op.goodQty)));
    }
    if (input.codes.length > good - received) {
      fail('receipt-exceed-good', `${good} - ${received}`);
    }

    const sortedLines = [...input.lines].sort((left, right) => left.id.localeCompare(right.id));
    for (const code of input.codes) {
      const unit = await knex('product_units')
        .select([
          'item_id as itemId', 'work_order_id as workOrderId', 'status',
        ])
        .where({ unit_code: code }).forUpdate().first<Row | undefined>();
      if (unit === undefined) fail('not-found', code);
      if (text(unit.workOrderId) !== input.workOrderId) fail('work-order-mismatch', code);
      if (unit.status === 'received') fail('already-received', code);
      if (unit.status !== 'reported') fail('state-invalid', text(unit.status) ?? '');
      const line = sortedLines.find((entry) => entry.itemId === unit.itemId) ?? sortedLines[0];
      await knex('product_units').where({ unit_code: code }).update({
        status: 'received',
        receipt_stock_doc_id: input.stockDocId,
        receipt_line_id: line.id,
        batch_no: line.batchNo,
        received_at: new Date(),
        updated_at: new Date(),
      });
    }
  }
}

export const productUnitsToken: ServiceToken<DatabaseProductUnitsService> =
  createServiceToken<DatabaseProductUnitsService>('app/product-units');

export default class ProductUnitsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.product-units';

  public override register(): void {
    this.app.container.singleton(productUnitsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      const employees = this.app.container.resolve(employeeServiceToken);
      return new DatabaseProductUnitsService(database, codes, employees);
    });
  }
}
