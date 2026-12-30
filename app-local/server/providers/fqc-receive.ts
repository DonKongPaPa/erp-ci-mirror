import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import {
  inspectionMutationsToken,
  type InspectionMutations,
} from './iqc.js';
import {
  stockMutationsToken,
  StockRuleError,
  type StockMutations,
} from './inventory.js';
import { ProductionRuleError } from './production-orders.js';

/**
 * R-099：一步完成「完工检验并入库」。
 *
 * 一个事务里：锁工单与末道工序 -> 建合格 FQC 单（检验人=操作人）-> 建挂该 FQC 的
 * 生产入库单 -> 过账。任何一步失败整体回滚。操作记录只在 FQC 创建与入库过账各留一条；
 * FQC 完成与入库草稿创建是内部中间态，不重复留痕。
 */
export interface FqcReceiveActor {
  readonly id: string;
  readonly name: string;
  readonly requestId: string;
}

export interface FqcReceiveInput {
  readonly warehouseId?: string;
  readonly batchNo?: string;
}

export interface FqcReceiveResult {
  readonly inspectionId: string;
  readonly inspectionDocNo: string;
  readonly stockDocId: string;
  readonly stockDocNo: string;
}

export interface WorkOrderFqcReceive {
  fqcAndReceive(
    workOrderId: string,
    input: FqcReceiveInput,
    actor: FqcReceiveActor,
  ): Promise<FqcReceiveResult>;
}

interface WorkOrderRow {
  id: string;
  doc_no: string;
  product_id: string;
  status: string;
}

interface OperationRow {
  id: string;
  step_no: string | number;
  good_qty: string | number;
}

const num = (value: unknown): number => Number(value ?? 0);

export class DatabaseWorkOrderFqcReceive implements WorkOrderFqcReceive {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly inspections: InspectionMutations,
    private readonly stock: StockMutations,
  ) {}

  public async fqcAndReceive(
    workOrderId: string,
    input: FqcReceiveInput,
    actor: FqcReceiveActor,
  ): Promise<FqcReceiveResult> {
    return await this.database.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      const locked = await knex.raw<{ rows?: readonly WorkOrderRow[] }>(
        `select id, doc_no, product_id, status from work_orders where id = ? for update`,
        [workOrderId],
      );
      const order = locked.rows?.[0];
      if (order === undefined) {
        throw new ProductionRuleError('not-found', workOrderId);
      }
      if (!['online', 'completed'].includes(order.status)) {
        throw new ProductionRuleError('state-invalid', order.status);
      }
      const operations = await knex<OperationRow>('work_order_operations')
        .select('id', 'step_no', 'good_qty')
        .where('work_order_id', workOrderId);
      if (operations.length === 0) {
        throw new StockRuleError('receipt-no-good', workOrderId);
      }
      const lastStep = Math.max(...operations.map((row) => Number(row.step_no)));
      const lastOperations = operations.filter((row) => Number(row.step_no) === lastStep);
      const good = lastOperations.reduce((sum, row) => sum + num(row.good_qty), 0);
      if (!(good > 0)) {
        throw new StockRuleError('receipt-no-good', workOrderId);
      }
      const postedReport = await knex<{ id: string }>('work_reports')
        .select('id')
        .whereIn('work_order_operation_id', lastOperations.map((row) => row.id))
        .where('status', 'posted')
        .first();
      if (postedReport === undefined) {
        throw new StockRuleError('receipt-no-good', workOrderId);
      }
      const receivedRows = await knex.raw<{
        rows?: readonly { qty: string | number | null }[];
      }>(
        `select coalesce(sum(l.qty), 0) as qty
           from stock_doc_lines l join stock_docs d on d.id = l.doc_id
          where d.work_order_id = ? and d.reason = 'production_receipt'
            and d.status = 'posted'`,
        [workOrderId],
      );
      const remaining = good - num(receivedRows.rows?.[0]?.qty ?? 0);
      // 重复点击或已入过库：本次要入的数量是末道累计良品，余额不足就拒绝，不建第二张。
      if (!(remaining >= good)) {
        throw new StockRuleError('receipt-exceed-good', 'already-received');
      }
      const warehouseId = input.warehouseId?.trim() ?? '';
      if (warehouseId === '') {
        throw new ProductionRuleError('invalid-input', 'warehouseId');
      }

      const inspection = await this.inspections.create({
        scene: 'fqc',
        sourceId: workOrderId,
        verdict: 'pass',
        fileIds: [],
        lines: [{
          itemId: order.product_id,
          inspectionTypeCode: 'full',
          receivedQty: good,
          inspectionQty: good,
          qualifiedQty: good,
          samplingQty: 0,
          samplingQualifiedQty: 0,
        }],
      }, { id: actor.id, name: actor.name, requestId: actor.requestId }, {
        transaction: tx,
      });
      const completed = await this.inspections.complete(
        inspection.id,
        { id: actor.id, name: actor.name, requestId: actor.requestId },
        { transaction: tx, skipLog: true },
      );
      const inspectionLineId = completed.lines[0]?.id;
      if (inspectionLineId === undefined) {
        throw new StockRuleError('receipt-no-good', workOrderId);
      }
      const draft = await this.stock.createDoc({
        docType: 'in',
        reason: 'production_receipt',
        workOrderId,
        fqcInspectionId: completed.id,
        lines: [{
          itemId: order.product_id,
          warehouseId,
          batchNo: input.batchNo ?? '',
          qty: good,
          fqcInspectionLineId: inspectionLineId,
        }],
      }, actor.id, tx);
      const posted = await this.stock.post(draft.id, actor.id, tx, {
        actor: { actorId: actor.id, actorName: actor.name },
        requestId: actor.requestId,
      });
      return {
        inspectionId: completed.id,
        inspectionDocNo: completed.docNo,
        stockDocId: posted.id,
        stockDocNo: posted.docNo,
      };
    });
  }
}

export const fqcReceiveToken: ServiceToken<WorkOrderFqcReceive> =
  createServiceToken<WorkOrderFqcReceive>('app/work-order-fqc-receive');

export default class WorkOrderFqcReceiveProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.work-order-fqc-receive';

  public override register(): void {
    this.app.container.singleton(fqcReceiveToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseWorkOrderFqcReceive(
        database,
        this.app.container.resolve(inspectionMutationsToken),
        this.app.container.resolve(stockMutationsToken),
      );
    });
  }
}
