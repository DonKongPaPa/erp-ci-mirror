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
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';

import { codeServiceToken, type CodeService } from './codes.js';
import { recordOperation } from '../helpers/record-operation.js';
import { docFilesToken, type DocFiles, type DocFileView } from './doc-files.js';
import { partnerRefs } from './partner-refs.js';
import type { LineViolation } from './line-violations.js';

/**
 * R-070 IQC：采购检验单的读写服务。
 *
 * 合格、不合格、可入库、退货四个数量由服务端从收货/检验/合格数量算出，请求体里的同名字段一律忽略。
 * 明细随整单替换、与头同一事务；状态只在 pending 可改。仓管建入库单时按检验行余额校验并锁行，
 * 两笔事务同时用同一行时后到的一笔会被行锁挡到前一笔提交，再按已用数量拒绝。
 */
export type InspectionStatus = 'pending' | 'passed' | 'partial' | 'failed' | 'void';
export type InspectionTypeCode = 'full' | 'sampling' | 'exempt';
// R-117：OQC（出货检验）与自由质检单共用同一批端点与两张表，靠 scene 区分。
export type InspectionScene = 'iqc' | 'ipqc' | 'fqc' | 'oqc' | 'free';
export type InspectionVerdict = 'pass' | 'fail';

export type IqcRuleCode =
  | 'iqc-not-found'
  | 'iqc-not-pending'
  | 'iqc-duplicate-item'
  | 'iqc-qty-invalid'
  | 'iqc-received-exceed'
  | 'iqc-not-releasable'
  | 'iqc-releasable-exceed'
  | 'iqc-order-invalid'
  | 'iqc-person-invalid'
  | 'item-not-found'
  | 'item-inactive'
  | 'document-not-found'
  // R-070 复刻波 3 加片二：同一套检验服务上的新场景与新挂点规则。
  | 'inspection-not-found'
  | 'inspection-not-pending'
  | 'inspection-not-completed'
  | 'inspection-referenced'
  | 'inspection-source-invalid'
  | 'inspection-verdict-invalid'
  | 'inspection-releasable-exceed'
  | 'fqc-not-releasable'
  | 'fqc-releasable-exceed'
  // R-099：工单来源的 FQC 累计检验量不能超过末道工序累计良品。
  | 'fqc-received-exceed'
  // R-117：OQC 挂点与出库过账闸门。
  | 'oqc-not-releasable'
  | 'oqc-releasable-exceed';

export class IqcRuleError extends Error {
  public constructor(
    readonly code: IqcRuleCode,
    readonly detail?: string,
    readonly violations?: readonly LineViolation[],
  ) {
    super(detail ?? `IQC rule violated: ${code}`);
    this.name = 'IqcRuleError';
  }
}

function fail(
  code: IqcRuleCode,
  detail?: string,
  violations?: readonly LineViolation[],
): never {
  throw new IqcRuleError(code, detail, violations);
}

export interface ItemRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}
export interface PersonRef { readonly userId: string; readonly name: string; }
export interface OrderRef {
  readonly id: string;
  readonly orderNo: string;
  readonly orderDate: string;
}
export interface SupplierRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface InspectionLineRecord {
  readonly id: string;
  readonly itemId: string;
  readonly item: ItemRef;
  readonly purchaseQty: number;
  readonly workOrderOperationId: string | null;
  readonly sourceLineId: string | null;
  readonly inspectionTypeCode: InspectionTypeCode;
  readonly receivedQty: number;
  readonly inspectionQty: number;
  readonly qualifiedQty: number;
  readonly unqualifiedQty: number;
  readonly releasableQty: number;
  readonly returnQty: number;
  readonly samplingQty: number;
  readonly samplingQualifiedQty: number;
  readonly lossQty: number;
  readonly retainedQty: number;
  readonly note: string | null;
}

/** 上游摘要只回单号与状态，不含客户、金额、工价与经办人联系方式。 */
export interface SourceRef {
  readonly id: string;
  readonly docNo: string;
  readonly status: string;
}

/** IPQC 挂的工单工序行摘要：序号与名称，不带数量、金额或经办人。 */
export interface WorkOrderOperationRef {
  readonly id: string;
  readonly stepNo: number;
  readonly name: string;
}

/** FQC 被完工入库单引用：只要单号与状态，不带数量、金额或经办人。 */
export interface FqcReference {
  readonly stockDocId: string;
  readonly docNo: string;
  readonly status: string;
}

export interface InspectionRecord {
  readonly id: string;
  readonly docNo: string;
  readonly inspectionDate: string;
  readonly scene: InspectionScene;
  readonly sourceId: string | null;
  readonly verdict: InspectionVerdict | null;
  readonly status: InspectionStatus;
  readonly purchaseOrder: OrderRef | null;
  readonly workOrder: SourceRef | null;
  readonly stockDoc: SourceRef | null;
  readonly workOrderOperation: WorkOrderOperationRef | null;
  readonly referencedBy: readonly FqcReference[];
  readonly supplier: SupplierRef | null;
  readonly inspector: PersonRef | null;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly InspectionLineRecord[];
  readonly files: readonly DocFileView[];
}

/** 列表的物品概要：只回编码、名称、规格、单位，不带单价与供应商联系人。 */
export interface InspectionItemSummary {
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}

/** 列表沿用 IQC 的非空 purchaseOrder 契约（采 8 报表按它取单号）；非 IQC 行给空摘要。 */
export interface InspectionSummary {
  readonly id: string;
  readonly docNo: string;
  readonly inspectionDate: string;
  readonly scene: InspectionScene;
  readonly sourceId: string | null;
  readonly verdict: InspectionVerdict | null;
  readonly status: InspectionStatus;
  readonly purchaseOrder: OrderRef;
  readonly workOrder: SourceRef | null;
  readonly stockDoc: SourceRef | null;
  readonly supplier: SupplierRef | null;
  readonly inspector: PersonRef | null;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 列表行在摘要之外多物品概要与新建人；两者都读时联表算，不落库。 */
export interface InspectionListItem extends InspectionSummary {
  readonly itemSummary: readonly InspectionItemSummary[];
  readonly createdBy: PersonRef | null;
}

export interface ReceivableInspection {
  readonly id: string;
  readonly docNo: string;
  readonly inspectionDate: string;
  readonly status: 'passed' | 'partial';
  readonly purchaseOrderId: string;
  readonly lines: readonly {
    readonly inspectionLineId: string;
    readonly itemId: string;
    readonly warehouseId: string;
    readonly batchNo: string;
    readonly releasableQty: number;
    readonly remainQty: number;
  }[];
}

/** 仓管建完工入库单用的窄读：只回可入库需要的列，没有备注、检验人、单价。 */
export interface FqcReceivableInspection {
  readonly id: string;
  readonly docNo: string;
  readonly inspectionDate: string;
  readonly status: 'passed' | 'partial';
  readonly sourceId: string;
  readonly workOrderId: string | null;
  readonly lines: readonly {
    readonly inspectionLineId: string;
    readonly itemId: string;
    readonly warehouseId: string;
    readonly batchNo: string;
    readonly releasableQty: number;
    readonly remainQty: number;
  }[];
}

export interface PageQuery {
  readonly page: number;
  readonly pageSize: number;
}
export interface InspectionListQuery extends PageQuery {
  /** R-071 检验侧条目 6：检验结果列表按完成状态筛；路由把逗号多值拆进来。 */
  readonly statuses?: readonly InspectionStatus[];
  readonly scene?: InspectionScene;
  readonly workOrderId?: string;
  readonly purchaseOrderId?: string;
  readonly supplierId?: string;
  readonly inspectorUserId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly q?: string;
}
export interface ReceivableQuery extends PageQuery {
  readonly purchaseOrderId?: string;
  readonly q?: string;
}
export interface FqcReceivableQuery extends PageQuery {
  readonly workOrderId?: string;
  readonly q?: string;
}
/** 新建检验单时选采购订单行用的窄查询；只按单号找，授权仍走 inspectionOrders.view。 */
export interface OrderOptionsQuery extends PageQuery {
  readonly q?: string;
  /** R-021 条目 11：按订单 id 预填检验单（详情页「检验」按钮）。 */
  readonly purchaseOrderId?: string;
}
/** 新建检验单按场景选来源单据的窄查询；三个端点共用，授权走 inspectionOrders.create。 */
export interface SourceOptionsQuery extends PageQuery {
  readonly q?: string;
}
/** IPQC 的工单选项：标识、单号、产品摘要与状态，不含工价、客户与经办人。 */
export interface WorkOrderSourceOption {
  readonly id: string;
  readonly docNo: string;
  readonly product: { readonly code: string; readonly name: string };
  readonly status: string;
}
/** FQC 的完工入库选项：标识、单号、单据日期与仓库名，不含金额与联系人。 */
export interface ProductionReceiptSourceOption {
  readonly id: string;
  readonly docNo: string;
  readonly docDate: string;
  readonly warehouseName: string;
}
/** OQC 的销售出库选项：标识、单号、单据日期与客户名，不含金额与联系方式。 */
export interface SalesIssueSourceOption {
  readonly id: string;
  readonly docNo: string;
  readonly docDate: string;
  readonly customerName: string | null;
}
/** 只回建检验单需要的列：单号、日期、供应商摘要与可检明细，不回单价、经办人、联系方式。 */
export interface InspectionOrderOption {
  readonly id: string;
  readonly orderNo: string;
  readonly orderDate: string;
  readonly supplier: SupplierRef | null;
  readonly lines: readonly {
    readonly itemId: string;
    readonly item: ItemRef;
    readonly purchaseQty: number;
    /** 采购数量减去其它未作废检验单已占的收货数量，页面据此预填收货数量。 */
    readonly receivedRemainQty: number;
  }[];
}
export interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
}

export interface InspectionLineInput {
  readonly itemId: string;
  readonly inspectionTypeCode: string;
  readonly receivedQty: number;
  readonly inspectionQty: number;
  readonly qualifiedQty: number;
  readonly samplingQty: number;
  readonly samplingQualifiedQty: number;
  readonly lossQty?: number;
  readonly retainedQty?: number;
  readonly note?: string | null;
  readonly workOrderOperationId?: string | null;
  readonly sourceLineId?: string | null;
}
export interface CreateInspectionInput {
  readonly inspectionDate?: string | null;
  readonly scene?: InspectionScene;
  readonly sourceId?: string | null;
  readonly verdict?: string | null;
  readonly purchaseOrderId?: string | null;
  readonly inspectorUserId?: string | null;
  readonly remark?: string;
  readonly fileIds?: readonly string[];
  readonly lines: readonly InspectionLineInput[];
}
export interface UpdateInspectionInput {
  readonly inspectionDate?: string | null;
  readonly inspectorUserId?: string | null;
  readonly verdict?: string | null;
  readonly remark?: string;
  readonly fileIds?: readonly string[];
  readonly lines?: readonly InspectionLineInput[];
}

export interface InspectionReader {
  list(query: InspectionListQuery, scenes?: readonly InspectionScene[]): Promise<Page<InspectionListItem>>;
  detail(id: string, scenes?: readonly InspectionScene[]): Promise<InspectionRecord | undefined>;
  receivable(query: ReceivableQuery): Promise<Page<ReceivableInspection>>;
  fqcReceivable(query: FqcReceivableQuery): Promise<Page<FqcReceivableInspection>>;
  orderOptions(query: OrderOptionsQuery): Promise<Page<InspectionOrderOption>>;
  /** 三个来源窄读：能建检验单就能选它的来源单据；只回认单所需的最小字段。 */
  sourceWorkOrders(query: SourceOptionsQuery): Promise<Page<WorkOrderSourceOption>>;
  /** R-099：FQC 新来源——末道工序已有过账报工的工单。 */
  sourceFqcWorkOrders(query: SourceOptionsQuery): Promise<Page<WorkOrderSourceOption>>;
  sourceProductionReceipts(query: SourceOptionsQuery): Promise<Page<ProductionReceiptSourceOption>>;
  sourceSalesIssues(query: SourceOptionsQuery): Promise<Page<SalesIssueSourceOption>>;
}
/** R-079 ⑥a：操作人由端点从会话带来；姓名与请求标识缺省时回落。 */
export interface InspectionActor {
  readonly id: string;
  readonly name?: string;
  readonly requestId?: string;
}
const opActor = (actor: InspectionActor) => ({
  actorId: actor.id, actorName: actor.name ?? actor.id,
});
const requestIdOf = (actor: InspectionActor): string => actor.requestId ?? randomUUID();

export interface InspectionMutations {
  create(
    input: CreateInspectionInput,
    actor: InspectionActor,
    options?: InspectionWriteOptions,
  ): Promise<InspectionRecord>;
  update(id: string, input: UpdateInspectionInput, actor: InspectionActor): Promise<InspectionRecord>;
  complete(
    id: string,
    actor: InspectionActor,
    options?: InspectionWriteOptions,
  ): Promise<InspectionRecord>;
  revokeComplete(id: string, actor: InspectionActor, reason?: string): Promise<InspectionRecord>;
  void(id: string, actor: InspectionActor, reason?: string): Promise<InspectionRecord>;
}

/** R-099：一步事务里复用检验单写入；可在外层事务里跑并跳过中间动作的重复留痕。 */
export interface InspectionWriteOptions {
  readonly transaction?: DatabaseConnection;
  readonly skipLog?: boolean;
}

interface HeaderRow {
  id: string;
  doc_no: string;
  inspection_date: string | Date;
  inspector_user_id: string;
  scene: InspectionScene;
  source_id: string | null;
  verdict: InspectionVerdict | null;
  purchase_order_id: string | null;
  supplier_id: string | null;
  status: string;
  remark: string;
  created_by_id: string;
  completed_at: string | Date | null;
  voided_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}
interface LineRow {
  id: string;
  order_id: string;
  item_id: string;
  purchase_qty: string | number;
  work_order_operation_id: string | null;
  source_line_id: string | null;
  inspection_type_code: string;
  received_qty: string | number;
  inspection_qty: string | number;
  qualified_qty: string | number;
  unqualified_qty: string | number;
  releasable_qty: string | number;
  return_qty: string | number;
  sampling_qty: string | number;
  sampling_qualified_qty: string | number;
  loss_qty: string | number;
  retained_qty: string | number;
  note: string | null;
}
interface RefRow { id: string; code?: string | null; name: string | null; }
interface DocRefRow { id: string; doc_no: string; status: string; }
interface ItemRow {
  id: string; code: string; name: string; spec: string | null; unit_code: string;
}
interface OrderRow {
  id: string;
  order_no: string;
  order_date: string | Date;
  warehouse_id: string | null;
  supplier_id?: string | null;
}

const num = (value: string | number): number => Number(value);

function dayString(value: string | Date): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${value.getFullYear()}-${month}-${day}`;
}

/** 新建不传检验日期时按 Asia/Shanghai 的当天填，与出入库单同一口径。 */
function today(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

async function countOf(base: Knex.QueryBuilder): Promise<number> {
  const row = (await base.clone().clear('select').count('* as count').first()) as
    | { count?: string | number }
    | undefined;
  return Number(row?.count ?? 0);
}

function derivedQuantities(line: InspectionLineInput) {
  return {
    unqualified: line.inspectionQty - line.qualifiedQty,
    releasable: line.qualifiedQty,
    return: line.receivedQty - line.qualifiedQty,
  };
}

interface QuantityCheckInput {
  readonly receivedQty: number;
  readonly inspectionQty: number;
  readonly qualifiedQty: number;
  readonly samplingQty: number;
  readonly samplingQualifiedQty: number;
  readonly lossQty?: number;
  readonly retainedQty?: number;
  readonly inspectionTypeCode?: string;
}

/** 小修片 A 第 2 条：合格数不得大于检验数、不合格数不得为负；新建/修改/完成共用。 */
function validateQuantities(line: QuantityCheckInput, lineNo?: number): void {
  const at = (field: string): LineViolation[] =>
    lineNo === undefined ? [] : [{ line: lineNo, field }];
  const quantities = [
    'receivedQty', 'inspectionQty', 'qualifiedQty',
    'samplingQty', 'samplingQualifiedQty',
  ] as const;
  const nonNegative: { readonly field: string; readonly value: number }[] = [
    ...quantities.map((field) => ({ field, value: line[field] })),
    { field: 'lossQty', value: line.lossQty ?? 0 },
    { field: 'retainedQty', value: line.retainedQty ?? 0 },
  ];
  const negative = nonNegative.filter(
    (entry) => !Number.isFinite(entry.value) || entry.value < 0,
  );
  if (negative.length > 0) {
    return fail(
      'iqc-qty-invalid',
      'negative',
      negative.flatMap((entry) => at(entry.field)),
    );
  }
  if (!(line.receivedQty > 0) || !(line.inspectionQty > 0)) {
    const violations: LineViolation[] = [
      ...(!(line.receivedQty > 0) ? at('receivedQty') : []),
      ...(!(line.inspectionQty > 0) ? at('inspectionQty') : []),
    ];
    return fail('iqc-qty-invalid', 'positive', violations);
  }
  if (line.inspectionQty > line.receivedQty) {
    return fail('iqc-qty-invalid', 'qualified', at('inspectionQty'));
  }
  if (line.qualifiedQty > line.inspectionQty) {
    return fail('iqc-qty-invalid', 'qualified', at('qualifiedQty'));
  }
  if (line.samplingQty > line.inspectionQty) {
    return fail('iqc-qty-invalid', 'sampling', at('samplingQty'));
  }
  if (line.samplingQualifiedQty > line.samplingQty) {
    return fail('iqc-qty-invalid', 'sampling', at('samplingQualifiedQty'));
  }
  if (line.inspectionTypeCode === 'sampling' && !(line.samplingQty > 0)) {
    return fail('iqc-qty-invalid', 'sampling-required', at('samplingQty'));
  }
}

/**
 * 三个原始数量（收货/检验/合格）必填，另四个数量与抽检下限照旧；
 * 每条失败尽量带 { line, field }，页面据此把提示落到具体那一行那一格。
 */
function validateLines(lines: readonly InspectionLineInput[]): void {
  if (lines.length === 0) return fail('iqc-qty-invalid', 'lines');
  const seen = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const lineNo = index + 1;
    if (typeof line.itemId !== 'string' || line.itemId.trim() === '') {
      return fail('iqc-qty-invalid', 'itemId', [{ line: lineNo, field: 'itemId' }]);
    }
    if (seen.has(line.itemId)) {
      return fail('iqc-duplicate-item', line.itemId, [{ line: lineNo, field: 'itemId' }]);
    }
    seen.add(line.itemId);

    const required = (['receivedQty', 'inspectionQty', 'qualifiedQty'] as const)
      .filter((field) => !Number.isFinite(line[field]));
    if (required.length > 0) {
      return fail(
        'iqc-qty-invalid',
        'required',
        required.map((field) => ({ line: lineNo, field })),
      );
    }
    validateQuantities(line, lineNo);
    if ((line.note ?? '').length > 500) {
      return fail('iqc-qty-invalid', 'note', [{ line: lineNo, field: 'note' }]);
    }
  }
}

async function requireActivePerson(knex: Knex, userId: string): Promise<void> {
  const row = await knex<{ user_id: string; status: string }>('employees')
    .select('user_id', 'status').where({ user_id: userId }).first();
  if (row === undefined || row.status !== 'active') return fail('iqc-person-invalid', userId);
}

async function isActivePerson(knex: Knex, userId: string): Promise<boolean> {
  const row = await knex<{ user_id: string }>('employees')
    .select('user_id').where('user_id', userId).where('status', 'active').first();
  return row !== undefined;
}

/** 同一采购订单行上其它未作废检验单已占的收货数量。 */
async function occupiedReceived(
  knex: Knex,
  purchaseOrderId: string,
  itemId: string,
  excludeOrderId?: string,
): Promise<number> {
  const result = await knex.raw<{ rows?: readonly { qty: string | number | null }[] }>(
    `select coalesce(sum(il.received_qty), 0) as qty
       from inspection_lines il
       join inspection_orders io on io.id = il.order_id
      where io.purchase_order_id = ? and il.item_id = ? and io.status <> 'void'
        and (?::text is null or io.id <> ?)`,
    [purchaseOrderId, itemId, excludeOrderId ?? null, excludeOrderId ?? null],
  );
  return num(result.rows?.[0]?.qty ?? 0);
}

async function requireOrder(
  knex: Knex,
  purchaseOrderId: string,
  lines: readonly InspectionLineInput[],
): Promise<OrderRow> {
  const order = await knex<OrderRow & { status: string }>('purchase_orders')
    .select('id', 'order_no', 'order_date', 'warehouse_id', 'status', 'supplier_id')
    .where({ id: purchaseOrderId }).first();
  if (order === undefined || order.status === 'draft' || order.status === 'cancelled') {
    return fail('iqc-order-invalid', purchaseOrderId);
  }
  for (const line of lines) {
    const poLine = await knex<{ qty: string | number }>('purchase_order_lines')
      .select('qty').where('order_id', purchaseOrderId)
      .where('item_id', line.itemId).first();
    if (poLine === undefined) return fail('iqc-order-invalid', line.itemId);
    if (line.receivedQty > num(poLine.qty)) {
      return fail('iqc-received-exceed', line.itemId);
    }
  }
  return order;
}

async function requireItems(knex: Knex, ids: readonly string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return;
  const rows = await knex<{ id: string; status: string }>('items')
    .select('id', 'status').whereIn('id', unique);
  const found = new Map(rows.map((row) => [row.id, row.status]));
  for (const id of unique) {
    if (!found.has(id)) return fail('item-not-found', id);
    if (found.get(id) !== 'active') return fail('item-inactive', id);
  }
}

/* 复刻波 3 加片二：IQC 的规则码保留，IPQC / FQC 用设计里的通用码。 */
const notFoundCodeOf = (scene: InspectionScene): IqcRuleCode =>
  scene === 'iqc' ? 'iqc-not-found' : 'inspection-not-found';
const notPendingCodeOf = (scene: InspectionScene): IqcRuleCode =>
  scene === 'iqc' ? 'iqc-not-pending' : 'inspection-not-pending';

function requireScene(value: string | undefined): InspectionScene {
  if (value === undefined || value === null || value === 'iqc') return 'iqc';
  if (value === 'ipqc' || value === 'fqc' || value === 'oqc' || value === 'free') return value;
  return fail('inspection-source-invalid', 'scene');
}

function validateVerdict(value: string | null | undefined): void {
  if (value === undefined || value === null) return;
  if (value !== 'pass' && value !== 'fail') return fail('inspection-verdict-invalid', String(value));
}

/** IPQC 的挂点：工单必须已上线或完工；工序行必须属于这张工单。 */
async function requireIpqcSource(
  knex: Knex,
  sourceId: string | null | undefined,
  lines: readonly InspectionLineInput[],
): Promise<void> {
  if (sourceId === undefined || sourceId === null || sourceId.trim() === '') {
    return fail('inspection-source-invalid', 'sourceId');
  }
  const order = await knex<{ id: string; status: string }>('work_orders')
    .select('id', 'status').where({ id: sourceId }).first();
  if (order === undefined || !['online', 'completed'].includes(order.status)) {
    return fail('inspection-source-invalid', sourceId);
  }
  for (const line of lines) {
    if (line.workOrderOperationId === undefined || line.workOrderOperationId === null) continue;
    const operation = await knex<{ id: string; work_order_id: string }>('work_order_operations')
      .select('id').where({ id: line.workOrderOperationId, work_order_id: sourceId }).first();
    if (operation === undefined) return fail('inspection-source-invalid', line.workOrderOperationId);
  }
}

/** 工单来源 FQC：该工单下未作废 FQC 的累计收货（检验批量），排除正在改的这一张。 */
async function occupiedFqcReceived(
  knex: Knex,
  workOrderId: string,
  excludeOrderId?: string,
): Promise<number> {
  const result = await knex.raw<{ rows?: readonly { qty: string | number | null }[] }>(
    `select coalesce(sum(il.received_qty), 0) as qty
       from inspection_lines il
       join inspection_orders io on io.id = il.order_id
      where io.scene = 'fqc' and io.status <> 'void'
        and (?::text is null or io.id <> ?)
        and (
          io.source_id = ?
          or io.source_id in (
            select sd.id from stock_docs sd where sd.work_order_id = ?
          )
        )`,
    [excludeOrderId ?? null, excludeOrderId ?? null, workOrderId, workOrderId],
  );
  return num(result.rows?.[0]?.qty ?? 0);
}

/**
 * R-099：FQC 的挂点同时认两种来源。
 * - 历史来源：已过账的完工入库单（produce_receipt / posted），明细行按 sourceLineId 归属校验；
 * - 新来源：末道工序已有过账报工的工单（online / completed），明细行必须是工单产品、
 *   且累计检验数量（received）不能超过末道工序累计良品。
 */
async function requireFqcSource(
  knex: Knex,
  sourceId: string | null | undefined,
  lines: readonly InspectionLineInput[],
  excludeOrderId?: string,
): Promise<void> {
  if (sourceId === undefined || sourceId === null || sourceId.trim() === '') {
    return fail('inspection-source-invalid', 'sourceId');
  }
  const doc = await knex<{ id: string; reason: string; status: string }>('stock_docs')
    .select('id', 'reason', 'status').where({ id: sourceId }).first();
  if (doc !== undefined) {
    if (doc.reason !== 'production_receipt' || doc.status !== 'posted') {
      return fail('inspection-source-invalid', sourceId);
    }
    for (const line of lines) {
      if (line.sourceLineId === undefined || line.sourceLineId === null) continue;
      const docLine = await knex<{ id: string; item_id: string; doc_id: string }>('stock_doc_lines')
        .select('item_id').where({ id: line.sourceLineId, doc_id: sourceId }).first();
      if (docLine === undefined || docLine.item_id !== line.itemId) {
        return fail('inspection-source-invalid', line.sourceLineId);
      }
    }
    return;
  }
  // 工单来源：先锁工单头再算累计上限；与一步事务同一把锁，并发的第二张 FQC
  // 会等第一张提交后再读已占用数量并被 FQC_RECEIVED_EXCEED 拦住。
  const order = await knex<{ id: string; product_id: string; status: string }>('work_orders')
    .select('id', 'product_id', 'status').where({ id: sourceId }).forUpdate().first();
  if (order === undefined || !['online', 'completed'].includes(order.status)) {
    return fail('inspection-source-invalid', sourceId);
  }
  const operations = await knex<{ id: string; step_no: number; good_qty: string | number }>(
    'work_order_operations',
  ).select('id', 'step_no', 'good_qty').where('work_order_id', sourceId);
  if (operations.length === 0) return fail('inspection-source-invalid', sourceId);
  const lastStep = Math.max(...operations.map((row) => Number(row.step_no)));
  const lastOperations = operations.filter((row) => Number(row.step_no) === lastStep);
  const lastGood = lastOperations.reduce((sum, row) => sum + num(row.good_qty), 0);
  const postedReport = await knex<{ id: string }>('work_reports')
    .select('id')
    .whereIn('work_order_operation_id', lastOperations.map((row) => row.id))
    .where('status', 'posted')
    .first();
  if (postedReport === undefined) return fail('inspection-source-invalid', sourceId);
  let wanted = 0;
  for (const line of lines) {
    if (line.itemId !== order.product_id) {
      return fail('inspection-source-invalid', line.itemId);
    }
    if (line.sourceLineId !== undefined && line.sourceLineId !== null) {
      return fail('inspection-source-invalid', line.sourceLineId);
    }
    wanted += line.receivedQty;
  }
  const occupied = await occupiedFqcReceived(knex, sourceId, excludeOrderId);
  if (!(wanted > 0) || wanted + occupied > lastGood) {
    return fail('fqc-received-exceed', sourceId);
  }
}

/**
 * R-117 OQC 的挂点：已过账的销售出库单；明细行必须属于这张出库单。
 * 与 FQC 一样只校验挂点，不写上游状态；不新表、不新发号器。
 */
async function requireOqcSource(
  knex: Knex,
  sourceId: string | null | undefined,
  lines: readonly InspectionLineInput[],
): Promise<void> {
  if (sourceId === undefined || sourceId === null || sourceId.trim() === '') {
    return fail('inspection-source-invalid', 'sourceId');
  }
  const doc = await knex<{ id: string; doc_type: string; reason: string; status: string }>(
    'stock_docs',
  )
    .select('id', 'doc_type', 'reason', 'status').where({ id: sourceId }).first();
  if (doc === undefined || doc.doc_type !== 'out' ||
      doc.reason !== 'sales_issue' || doc.status !== 'posted') {
    return fail('inspection-source-invalid', sourceId);
  }
  for (const line of lines) {
    if (line.sourceLineId === undefined || line.sourceLineId === null) continue;
    const docLine = await knex<{ id: string; item_id: string; doc_id: string }>('stock_doc_lines')
      .select('item_id').where({ id: line.sourceLineId, doc_id: sourceId }).first();
    if (docLine === undefined || docLine.item_id !== line.itemId) {
      return fail('inspection-source-invalid', line.sourceLineId);
    }
  }
}

function summaryOf(
  row: HeaderRow,
  sources: {
    orders: Map<string, OrderRef>;
    suppliers: Map<string, SupplierRef>;
    people: Map<string, PersonRef>;
    workOrders: Map<string, SourceRef>;
    stockDocs: Map<string, SourceRef>;
  },
): InspectionSummary {
  const purchaseOrder: OrderRef = row.scene === 'iqc' && row.purchase_order_id !== null
    ? (sources.orders.get(row.purchase_order_id) ?? {
        id: row.purchase_order_id, orderNo: row.purchase_order_id, orderDate: '',
      })
    : { id: '', orderNo: '', orderDate: '' };
  const sourceId = row.source_id ?? null;
  return {
    id: row.id,
    docNo: row.doc_no,
    inspectionDate: dayString(row.inspection_date),
    scene: row.scene,
    sourceId,
    verdict: row.verdict,
    status: row.status as InspectionStatus,
    purchaseOrder,
    workOrder: row.scene === 'ipqc' && sourceId !== null
      ? (sources.workOrders.get(sourceId) ?? { id: sourceId, docNo: sourceId, status: '' })
      : row.scene === 'fqc' && sourceId !== null && sources.workOrders.has(sourceId)
        ? sources.workOrders.get(sourceId)!
        : null,
    stockDoc: row.scene === 'oqc' && sourceId !== null
      ? (sources.stockDocs.get(sourceId) ?? { id: sourceId, docNo: sourceId, status: '' })
      : row.scene === 'fqc' && sourceId !== null && !sources.workOrders.has(sourceId)
        ? (sources.stockDocs.get(sourceId) ?? { id: sourceId, docNo: sourceId, status: '' })
        : null,
    supplier: sources.suppliers.get(row.supplier_id ?? '') ?? null,
    inspector: sources.people.get(row.inspector_user_id) ?? null,
    remark: row.remark,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function itemView(row: ItemRow): ItemRef {
  return {
    id: row.id, code: row.code, name: row.name,
    spec: row.spec ?? null, unitCode: row.unit_code,
  };
}

function lineView(row: LineRow, items: Map<string, ItemRef>): InspectionLineRecord {
  const fallback: ItemRef = {
    id: row.item_id, code: row.item_id, name: row.item_id, spec: null, unitCode: '',
  };
  return {
    id: row.id,
    itemId: row.item_id,
    item: items.get(row.item_id) ?? fallback,
    purchaseQty: num(row.purchase_qty),
    workOrderOperationId: row.work_order_operation_id ?? null,
    sourceLineId: row.source_line_id ?? null,
    inspectionTypeCode: row.inspection_type_code as InspectionTypeCode,
    receivedQty: num(row.received_qty),
    inspectionQty: num(row.inspection_qty),
    qualifiedQty: num(row.qualified_qty),
    unqualifiedQty: num(row.unqualified_qty),
    releasableQty: num(row.releasable_qty),
    returnQty: num(row.return_qty),
    samplingQty: num(row.sampling_qty),
    samplingQualifiedQty: num(row.sampling_qualified_qty),
    lossQty: num(row.loss_qty),
    retainedQty: num(row.retained_qty),
    note: row.note ?? null,
  };
}

async function refsOf(knex: Knex, rows: readonly HeaderRow[]): Promise<{
  orders: Map<string, OrderRef>;
  suppliers: Map<string, SupplierRef>;
  people: Map<string, PersonRef>;
  creators: Map<string, PersonRef>;
  workOrders: Map<string, SourceRef>;
  stockDocs: Map<string, SourceRef>;
}> {
  const orderIds = [...new Set(rows.flatMap((row) =>
    row.scene === 'iqc' && row.purchase_order_id !== null ? [row.purchase_order_id] : []))];
  const supplierIds = [...new Set(rows.flatMap((row) =>
    row.supplier_id === null ? [] : [row.supplier_id]))];
  // 检验人与新建人一起取姓名：列表要显示新建人，任何响应都只回标识与姓名。
  const userIds = [...new Set(rows.flatMap((row) => [
    row.inspector_user_id, row.created_by_id,
  ]))];
  const workOrderIds = [...new Set(rows.flatMap((row) =>
    (row.scene === 'ipqc' || row.scene === 'fqc') && row.source_id !== null
      ? [row.source_id] : []))];
  const stockDocIds = [...new Set(rows.flatMap((row) =>
    (row.scene === 'fqc' || row.scene === 'oqc') && row.source_id !== null
      ? [row.source_id] : []))];
  const [orders, suppliers, people, workOrders, stockDocs] = await Promise.all([
    orderIds.length === 0 ? [] : knex<OrderRow>('purchase_orders')
      .select('id', 'order_no', 'order_date').whereIn('id', orderIds),
    supplierIds.length === 0
      ? new Map<string, { id: string; code: string; name: string }>()
      : partnerRefs(knex, 'suppliers', supplierIds),
    userIds.length === 0 ? [] : knex<RefRow>('user')
      .select('id', 'name').whereIn('id', userIds),
    workOrderIds.length === 0 ? [] : knex<DocRefRow>('work_orders')
      .select('id', 'doc_no', 'status').whereIn('id', workOrderIds),
    stockDocIds.length === 0 ? [] : knex<DocRefRow>('stock_docs')
      .select('id', 'doc_no', 'status').whereIn('id', stockDocIds),
  ]);
  const orderRefs = new Map<string, OrderRef>(orders.map((row) => [
    row.id, {
      id: row.id, orderNo: row.order_no, orderDate: dayString(row.order_date),
    },
  ]));
  const sourceOf = (rowsWithStatus: readonly DocRefRow[]) =>
    new Map<string, SourceRef>(rowsWithStatus.map((row) => [
      row.id, { id: row.id, docNo: row.doc_no, status: row.status },
    ]));
  const peopleRefs = new Map(people.map((row) => [
    row.id, { userId: row.id, name: row.name ?? row.id },
  ]));
  return {
    orders: orderRefs,
    suppliers: new Map([...suppliers].map(([id, row]) => [
      id, { id: row.id, code: row.code ?? row.id, name: row.name ?? row.id },
    ] as const)),
    people: peopleRefs,
    creators: peopleRefs,
    workOrders: sourceOf(workOrders),
    stockDocs: sourceOf(stockDocs),
  };
}

interface ListItemRow {
  order_id: string;
  item_id: string;
  code: string;
  name: string;
  spec: string | null;
  unit_code: string;
}

/** 列表的物品概要：按单取明细联物料，同一物料只留一条；不落库、不带单价。 */
async function itemSummariesOf(
  knex: Knex,
  orderIds: readonly string[],
): Promise<Map<string, readonly InspectionItemSummary[]>> {
  if (orderIds.length === 0) return new Map();
  const rows = (await knex('inspection_lines as il')
    .join('items as i', 'i.id', 'il.item_id')
    .select('il.order_id', 'il.item_id', 'i.code', 'i.name', 'i.spec', 'i.unit_code')
    .whereIn('il.order_id', orderIds)
    .orderBy('il.id', 'asc')) as ListItemRow[];
  const summaries = new Map<string, InspectionItemSummary[]>();
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${row.order_id}:${row.item_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const list = summaries.get(row.order_id) ?? [];
    list.push({
      code: row.code, name: row.name,
      spec: row.spec ?? null, unitCode: row.unit_code,
    });
    summaries.set(row.order_id, list);
  }
  return summaries;
}

interface OperationSummaryRow {
  id: string;
  work_order_id: string;
  step_no: string | number;
  operation_id: string;
}

interface OperationNameRow { id: string; name: string; }
interface FqcReferenceRow { id: string; doc_no: string; status: string; fqc_inspection_id: string; }

/**
 * IPQC 详情的工序摘要：多工序时取明细里第一条挂点，限定在本单的工单下；
 * 工序行已删或工序基表缺行时回空，不回悬空标识。
 */
async function operationSummaryOf(
  knex: Knex,
  row: HeaderRow,
  lines: readonly LineRow[],
): Promise<WorkOrderOperationRef | null> {
  if (row.scene !== 'ipqc') return null;
  const operationRowId = lines.find(
    (line) => line.work_order_operation_id !== null,
  )?.work_order_operation_id;
  if (operationRowId === undefined || operationRowId === null) return null;
  const operation = await knex<OperationSummaryRow>('work_order_operations')
    .where({ id: operationRowId, work_order_id: row.source_id ?? '' })
    .select('id', 'step_no', 'operation_id')
    .first();
  if (operation === undefined) return null;
  const master = await knex<OperationNameRow>('operations')
    .where({ id: operation.operation_id })
    .select('id', 'name')
    .first();
  return {
    id: operation.id,
    stepNo: Number(operation.step_no),
    name: master?.name ?? '',
  };
}

/** FQC 详情的引用清单：按创建时间正序，只回单号与状态，非 FQC 回空数组。 */
async function fqcReferencesOf(
  knex: Knex,
  row: HeaderRow,
): Promise<readonly FqcReference[]> {
  if (row.scene !== 'fqc') return [];
  const docs = await knex<FqcReferenceRow>('stock_docs')
    .where({ fqc_inspection_id: row.id })
    .select('id', 'doc_no', 'status')
    .orderBy('created_at', 'asc');
  return docs.map((doc) => ({
    stockDocId: doc.id, docNo: doc.doc_no, status: doc.status,
  }));
}

async function readDetail(
  knex: Knex,
  docFiles: DocFiles,
  id: string,
  scenes?: readonly InspectionScene[],
): Promise<InspectionRecord | undefined> {
  const row = await knex<HeaderRow>('inspection_orders').where({ id }).first();
  if (row === undefined) return undefined;
  if (scenes !== undefined && !scenes.includes(row.scene)) return undefined;
  const lineRows = await knex<LineRow>('inspection_lines')
    .where({ order_id: id }).orderBy('id', 'asc');
  const refs = await refsOf(knex, [row]);
  const itemRows = await knex<ItemRow>('items')
    .select('id', 'code', 'name', 'spec', 'unit_code')
    .whereIn('id', lineRows.map((line) => line.item_id));
  const items = new Map(itemRows.map((item) => [item.id, itemView(item)]));
  const summary = summaryOf(row, refs);
  const [workOrderOperation, referencedBy, files] = await Promise.all([
    operationSummaryOf(knex, row, lineRows),
    fqcReferencesOf(knex, row),
    docFiles.filesOf(knex, 'inspection', id),
  ]);
  return {
    ...summary,
    // 详情里非 IQC 行不给空的采购订单摘要，改由 workOrder / stockDoc 带出上游。
    purchaseOrder: row.scene === 'iqc' ? summary.purchaseOrder : null,
    workOrderOperation,
    referencedBy,
    lines: lineRows.map((line) => lineView(line, items)),
    files,
  };
}

export class DatabaseInspectionReader implements InspectionReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly docFiles: DocFiles,
  ) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  public async list(
    query: InspectionListQuery,
    scenes?: readonly InspectionScene[],
  ): Promise<Page<InspectionListItem>> {
    const knex = await this.knex();
    const allowed = scenes === undefined ? undefined : [...new Set(scenes)];
    if (allowed !== undefined && allowed.length === 0) {
      return { items: [], total: 0 };
    }
    const base = knex<HeaderRow>('inspection_orders').modify((builder) => {
      if (query.statuses !== undefined && query.statuses.length > 0) {
        void builder.whereIn('status', [...query.statuses]);
      }
      if (query.scene !== undefined) void builder.where('scene', query.scene);
      if (allowed !== undefined) void builder.whereIn('scene', allowed);
      if (query.workOrderId !== undefined) void builder.where('source_id', query.workOrderId);
      if (query.purchaseOrderId !== undefined) {
        void builder.where('purchase_order_id', query.purchaseOrderId);
      }
      if (query.supplierId !== undefined) void builder.where('supplier_id', query.supplierId);
      if (query.inspectorUserId !== undefined) {
        void builder.where('inspector_user_id', query.inspectorUserId);
      }
      if (query.from !== undefined) void builder.where('inspection_date', '>=', query.from);
      if (query.to !== undefined) void builder.where('inspection_date', '<=', query.to);
      if (query.q !== undefined && query.q !== '') {
        void builder.where((inner) => {
          inner.whereILike('doc_no', `%${query.q}%`).orWhereILike('remark', `%${query.q}%`);
        });
      }
    });
    const total = await countOf(base);
    const rows = (await base.clone()
      .orderBy('created_at', 'desc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as HeaderRow[];
    const refs = await refsOf(knex, rows);
    const itemSummaries = await itemSummariesOf(knex, rows.map((row) => row.id));
    return {
      items: rows.map((row) => ({
        ...summaryOf(row, refs),
        itemSummary: itemSummaries.get(row.id) ?? [],
        createdBy: refs.creators.get(row.created_by_id) ?? null,
      })),
      total,
    };
  }

  public async detail(
    id: string,
    scenes?: readonly InspectionScene[],
  ): Promise<InspectionRecord | undefined> {
    return await readDetail(await this.knex(), this.docFiles, id, scenes);
  }

  public async receivable(query: ReceivableQuery): Promise<Page<ReceivableInspection>> {
    const knex = await this.knex();
    const rows = await knex<LineRow>('inspection_lines as il')
      .select('il.*', 'io.doc_no', 'io.inspection_date', 'io.status as order_status',
        'io.purchase_order_id')
      .join('inspection_orders as io', 'io.id', 'il.order_id')
      .whereIn('io.status', ['passed', 'partial'])
      .modify((builder) => {
        if (query.purchaseOrderId !== undefined) {
          void builder.where('io.purchase_order_id', query.purchaseOrderId);
        }
        if (query.q !== undefined && query.q !== '') {
          void builder.whereILike('io.doc_no', `%${query.q}%`);
        }
      })
      .orderBy('il.id', 'asc') as unknown as (LineRow & {
        doc_no: string;
        inspection_date: string | Date;
        order_status: string;
        purchase_order_id: string;
      })[];
    const orderIds = [...new Set(rows.map((row) => row.purchase_order_id))];
    const orderRows = orderIds.length === 0 ? [] : await knex<OrderRow>('purchase_orders')
      .select('id', 'warehouse_id').whereIn('id', orderIds);
    const warehouses = new Map(orderRows.map((row) => [row.id, row.warehouse_id ?? '']));

    const used = new Map<string, number>();
    if (rows.length > 0) {
  const usedRows = await knex.raw<{
    rows?: readonly { order_id: string; item_id: string; qty: string | number }[];
  }>(
    `select sd.inspection_id as order_id, sdl.item_id, sum(sdl.qty) as qty
           from stock_docs sd
           join stock_doc_lines sdl on sdl.doc_id = sd.id
          where sd.inspection_id is not null
          group by sd.inspection_id, sdl.item_id`,
      );
      for (const row of usedRows.rows ?? []) {
        used.set(`${String(row.order_id)}:${String(row.item_id)}`, Number(row.qty));
      }
    }

    const grouped = new Map<string, ReceivableInspection>();
    for (const row of rows) {
      const remain = num(row.releasable_qty) - (used.get(`${row.order_id}:${row.item_id}`) ?? 0);
      if (!(remain > 0)) continue;
      let order = grouped.get(row.order_id);
      if (order === undefined) {
        order = {
          id: row.order_id,
          docNo: row.doc_no,
          inspectionDate: dayString(row.inspection_date),
          status: row.order_status as 'passed' | 'partial',
          purchaseOrderId: row.purchase_order_id,
          lines: [],
        };
        grouped.set(row.order_id, order);
      }
      (order.lines as { inspectionLineId: string; itemId: string; warehouseId: string; batchNo: string; releasableQty: number; remainQty: number }[]).push({
        inspectionLineId: row.id,
        itemId: row.item_id,
        warehouseId: warehouses.get(row.purchase_order_id) ?? '',
        batchNo: '',
        releasableQty: num(row.releasable_qty),
        remainQty: remain,
      });
    }
    const all = [...grouped.values()];
    const offset = (query.page - 1) * query.pageSize;
    return {
      items: all.slice(offset, offset + query.pageSize),
      total: all.length,
    };
  }

  /**
   * R-070 加片二：仓管建完工入库单的窄读。只取 FQC 且已 passed / partial 的检验行，
   * 余额按该检验行上未作废的完工入库单累计扣减；响应里没有备注、检验人、单价。
   */
  public async fqcReceivable(
    query: FqcReceivableQuery,
  ): Promise<Page<FqcReceivableInspection>> {
    const knex = await this.knex();
    const rows = await knex<LineRow>('inspection_lines as il')
      .select('il.*', 'io.doc_no', 'io.inspection_date', 'io.status as order_status',
        'io.source_id', 'sd.id as source_doc_id', 'sd.work_order_id as doc_work_order_id',
        'wo.id as wo_id')
      .join('inspection_orders as io', 'io.id', 'il.order_id')
      .leftJoin('stock_docs as sd', 'sd.id', 'io.source_id')
      .leftJoin('work_orders as wo', 'wo.id', 'io.source_id')
      .where('io.scene', 'fqc')
      .whereIn('io.status', ['passed', 'partial'])
      .whereRaw('(sd.id is not null or wo.id is not null)')
      .modify((builder) => {
        if (query.workOrderId !== undefined) {
          const wanted = query.workOrderId;
          void builder.where((inner) => {
            inner.where('sd.work_order_id', wanted).orWhere('wo.id', wanted);
          });
        }
        if (query.q !== undefined && query.q !== '') {
          void builder.whereILike('io.doc_no', `%${query.q}%`);
        }
      })
      .orderBy('il.id', 'asc') as unknown as (LineRow & {
        doc_no: string;
        inspection_date: string | Date;
        order_status: string;
        source_id: string;
        source_doc_id: string | null;
        doc_work_order_id: string | null;
        wo_id: string | null;
      })[];

    const used = new Map<string, number>();
    if (rows.length > 0) {
      const usedRows = await knex.raw<{
        rows?: readonly { order_id: string; item_id: string; qty: string | number }[];
      }>(
        `select sd.fqc_inspection_id as order_id, sdl.item_id, sum(sdl.qty) as qty
           from stock_docs sd
           join stock_doc_lines sdl on sdl.doc_id = sd.id
          where sd.fqc_inspection_id is not null
            and (sd.status <> 'void' or sd.posted_at is not null)
          group by sd.fqc_inspection_id, sdl.item_id`,
      );
      for (const row of usedRows.rows ?? []) {
        used.set(`${String(row.order_id)}:${String(row.item_id)}`, Number(row.qty));
      }
    }

    const sourceIds = [...new Set(rows.flatMap((row) =>
      row.source_doc_id === null ? [] : [row.source_doc_id]))];
    const sourceLines = sourceIds.length === 0 ? [] : await knex<{
      doc_id: string; item_id: string; warehouse_id: string; batch_no: string;
    }>('stock_doc_lines').select('doc_id', 'item_id', 'warehouse_id', 'batch_no')
      .whereIn('doc_id', sourceIds);
    const locations = new Map(sourceLines.map((row) =>
      [`${row.doc_id}:${row.item_id}`, { warehouseId: row.warehouse_id, batchNo: row.batch_no }]));

    const grouped = new Map<string, FqcReceivableInspection>();
    for (const row of rows) {
      const remain = num(row.releasable_qty) -
        (used.get(`${row.order_id}:${row.item_id}`) ?? 0);
      if (!(remain > 0)) continue;
      let order = grouped.get(row.order_id);
      if (order === undefined) {
        order = {
          id: row.order_id,
          docNo: row.doc_no,
          inspectionDate: dayString(row.inspection_date),
          status: row.order_status as 'passed' | 'partial',
          sourceId: row.source_id,
          workOrderId: row.doc_work_order_id ?? row.wo_id ?? null,
          lines: [],
        };
        grouped.set(row.order_id, order);
      }
      const location = row.source_doc_id === null
        ? undefined
        : locations.get(`${row.source_doc_id}:${row.item_id}`);
      (order.lines as {
        inspectionLineId: string; itemId: string; warehouseId: string; batchNo: string;
        releasableQty: number; remainQty: number;
      }[]).push({
        inspectionLineId: row.id,
        itemId: row.item_id,
        warehouseId: location?.warehouseId ?? '',
        batchNo: location?.batchNo ?? '',
        releasableQty: num(row.releasable_qty),
        remainQty: remain,
      });
    }
    const all = [...grouped.values()];
    const offset = (query.page - 1) * query.pageSize;
    return { items: all.slice(offset, offset + query.pageSize), total: all.length };
  }

  /**
   * R-070 页面片：新建检验单的「从采购订单选行」数据源。只读，授权走 inspectionOrders.view，
   * 不给质量岗额外开 purchaseOrders 的读；可检状态与 requireOrder 一致（非草稿、非取消）。
   * 每行回采购数量与扣除其它未作废检验单后的余额，四个算列仍由服务端在写时算。
   */
  public async orderOptions(
    query: OrderOptionsQuery,
  ): Promise<Page<InspectionOrderOption>> {
    const knex = await this.knex();
    const base = knex<OrderRow & { status: string; supplier_id: string | null }>(
      'purchase_orders',
    )
      .select('id', 'order_no', 'order_date', 'supplier_id')
      .whereIn('status', ['ordered', 'partially_received'])
      .modify((builder) => {
        if (query.q !== undefined && query.q !== '') {
          void builder.whereILike('order_no', `%${query.q}%`);
        }
        // R-021 条目 11：按订单 id 取一张；不带时行为逐字不变。
        if (query.purchaseOrderId !== undefined) {
          void builder.where('id', query.purchaseOrderId);
        }
      });
    const total = await countOf(base);
    const rows = (await base.clone()
      .orderBy('created_at', 'desc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as (OrderRow & {
      status: string;
      supplier_id: string | null;
    })[];
    const supplierIds = [...new Set(rows.map((row) => row.supplier_id).filter(
      (id): id is string => id !== null && id !== '',
    ))];
    const supplierRows = supplierIds.length === 0
      ? new Map<string, { id: string; code: string; name: string }>()
      : await partnerRefs(knex, 'suppliers', supplierIds);
    const suppliers = new Map(
      [...supplierRows].map(([id, row]) => [id, { id: row.id, code: row.code, name: row.name }] as const),
    );
    const items: InspectionOrderOption[] = [];
    for (const row of rows) {
      const lines = await knex<{
        item_id: string; qty: string | number; order_id: string;
      }>('purchase_order_lines')
        .select('item_id', 'qty').where({ order_id: row.id }).orderBy('id', 'asc');
      const itemIds = [...new Set(lines.map((line) => line.item_id))];
      const itemRows = itemIds.length === 0 ? [] : await knex<ItemRow>('items')
        .select('id', 'code', 'name', 'spec', 'unit_code').whereIn('id', itemIds);
      const byItem = new Map(itemRows.map((item) => [item.id, item]));
      const optionLines: InspectionOrderOption['lines'][number][] = [];
      for (const line of lines) {
        const item = byItem.get(line.item_id);
        if (item === undefined) continue;
        const occupied = await occupiedReceived(knex, row.id, line.item_id);
        const remain = num(line.qty) - occupied;
        optionLines.push({
          itemId: line.item_id,
          item: {
            id: item.id, code: item.code, name: item.name,
            spec: item.spec, unitCode: item.unit_code,
          },
          purchaseQty: num(line.qty),
          receivedRemainQty: Math.max(0, remain),
        });
      }
      const supplierRef = row.supplier_id === null ? undefined
        : suppliers.get(row.supplier_id);
      items.push({
        id: row.id,
        orderNo: row.order_no,
        orderDate: dayString(row.order_date),
        supplier: supplierRef === undefined ? null : {
          id: supplierRef.id,
          code: supplierRef.code ?? '',
          name: supplierRef.name ?? '',
        },
        lines: optionLines,
      });
    }
    return { items, total };
  }

  /**
   * 新建检验单的来源窄读，与 requireIpqcSource 同口径：只列已上线或完工的工单。
   * 只回标识、单号、产品摘要与状态；工价、客户与经办人不属于这个授权层级。
   */
  public async sourceWorkOrders(
    query: SourceOptionsQuery,
  ): Promise<Page<WorkOrderSourceOption>> {
    const knex = await this.knex();
    const base = knex<{ id: string; doc_no: string; product_id: string; status: string }>(
      'work_orders',
    )
      .select('id', 'doc_no', 'product_id', 'status')
      .whereIn('status', ['online', 'completed'])
      .modify((builder) => {
        if (query.q !== undefined && query.q !== '') {
          void builder.whereILike('doc_no', `%${query.q}%`);
        }
      });
    const total = await countOf(base);
    const rows = (await base.clone()
      .orderBy('doc_no', 'asc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as {
      id: string; doc_no: string; product_id: string; status: string;
    }[];
    const productIds = [...new Set(rows.map((row) => row.product_id))];
    const products = productIds.length === 0
      ? []
      : await knex<ItemRow>('items').select('id', 'code', 'name').whereIn('id', productIds);
    const byProduct = new Map(products.map((item) => [item.id, item]));
    return {
      items: rows.map((row) => {
        const product = byProduct.get(row.product_id);
        return {
          id: row.id,
          docNo: row.doc_no,
          product: { code: product?.code ?? '', name: product?.name ?? '' },
          status: row.status,
        };
      }),
      total,
    };
  }

  /** 两个来源库存单据共用的窄查询：只列已过账、指定类型与原因的单据。 */
  private async sourceDocRows(
    knex: Knex,
    query: SourceOptionsQuery,
    docType: 'in' | 'out',
    reason: string,
  ): Promise<{
    rows: readonly {
      id: string; doc_no: string; doc_date: string | Date | null; partner_id: string | null;
    }[];
    warehouses: Map<string, string>;
    total: number;
  }> {
    const base = knex<{
      id: string; doc_no: string; doc_date: string | Date | null; partner_id: string | null;
    }>('stock_docs')
      .select('id', 'doc_no', 'doc_date', 'partner_id')
      .where('doc_type', docType)
      .where('reason', reason)
      .where('status', 'posted')
      .modify((builder) => {
        if (query.q !== undefined && query.q !== '') {
          void builder.whereILike('doc_no', `%${query.q}%`);
        }
      });
    const total = await countOf(base);
    const rows = (await base.clone()
      .orderBy('doc_no', 'asc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as {
      id: string; doc_no: string; doc_date: string | Date | null; partner_id: string | null;
    }[];
    const docIds = rows.map((row) => row.id);
    const lines = docIds.length === 0 ? [] : await knex<{
      doc_id: string; warehouse_id: string | null;
    }>('stock_doc_lines').select('doc_id', 'warehouse_id').whereIn('doc_id', docIds);
    const warehouseIds = [...new Set(lines.map((line) => line.warehouse_id).filter(
      (id): id is string => id !== null && id !== '',
    ))];
    const found = warehouseIds.length === 0 ? [] : await knex<{ id: string; name: string }>(
      'warehouses',
    ).select('id', 'name').whereIn('id', warehouseIds);
    const byWarehouse = new Map(found.map((warehouse) => [warehouse.id, warehouse.name]));
    const warehouses = new Map<string, string>();
    for (const line of lines) {
      if (!warehouses.has(line.doc_id)) {
        warehouses.set(line.doc_id, line.warehouse_id === null
          ? '' : (byWarehouse.get(line.warehouse_id) ?? ''));
      }
    }
    return { rows, warehouses, total };
  }

  /** FQC 窄读：已过账的完工入库，回单号、日期与仓库名，不回金额与联系人。 */
  public async sourceProductionReceipts(
    query: SourceOptionsQuery,
  ): Promise<Page<ProductionReceiptSourceOption>> {
    const knex = await this.knex();
    const { rows, warehouses, total } = await this.sourceDocRows(
      knex, query, 'in', 'production_receipt',
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        docNo: row.doc_no,
        docDate: row.doc_date === null ? '' : dayString(row.doc_date),
        warehouseName: warehouses.get(row.id) ?? '',
      })),
      total,
    };
  }

  /**
   * R-099 FQC 新来源的窄读：只列末道工序已有过账报工、且未关闭的工单。
   * 回标识、单号、产品摘要与状态；授权沿用例 inspectionOrders.create。
   */
  public async sourceFqcWorkOrders(
    query: SourceOptionsQuery,
  ): Promise<Page<WorkOrderSourceOption>> {
    const knex = await this.knex();
    const base = knex<{ id: string; doc_no: string; product_id: string; status: string }>(
      'work_orders as wo',
    )
      .select('wo.id', 'wo.doc_no', 'wo.product_id', 'wo.status')
      .whereIn('wo.status', ['online', 'completed'])
      .whereExists(
        knex('work_order_operations as op')
          .join('work_reports as wr', 'wr.work_order_operation_id', 'op.id')
          .select(knex.raw('1'))
          .whereRaw('op.work_order_id = wo.id')
          .where('wr.status', 'posted')
          .whereRaw(`op.step_no = (
            select max(step_no) from work_order_operations where work_order_id = wo.id
          )`),
      )
      .modify((builder) => {
        if (query.q !== undefined && query.q !== '') {
          void builder.whereILike('wo.doc_no', `%${query.q}%`);
        }
      });
    const total = await countOf(base);
    const rows = (await base.clone()
      .orderBy('wo.doc_no', 'asc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as {
      id: string; doc_no: string; product_id: string; status: string;
    }[];
    const productIds = [...new Set(rows.map((row) => row.product_id))];
    const products = productIds.length === 0
      ? []
      : await knex<ItemRow>('items').select('id', 'code', 'name').whereIn('id', productIds);
    const byProduct = new Map(products.map((item) => [item.id, item]));
    return {
      items: rows.map((row) => {
        const product = byProduct.get(row.product_id);
        return {
          id: row.id,
          docNo: row.doc_no,
          product: { code: product?.code ?? '', name: product?.name ?? '' },
          status: row.status,
        };
      }),
      total,
    };
  }

  /** OQC 窄读：已过账的销售出库，客户只回名字，不回电话、地址与联系方式。 */
  public async sourceSalesIssues(
    query: SourceOptionsQuery,
  ): Promise<Page<SalesIssueSourceOption>> {
    const knex = await this.knex();
    const { rows, total } = await this.sourceDocRows(knex, query, 'out', 'sales_issue');
    const partnerIds = [...new Set(rows.map((row) => row.partner_id).filter(
      (id): id is string => id !== null && id !== '',
    ))];
    const partners = partnerIds.length === 0
      ? new Map<string, { name: string | null }>()
      : await partnerRefs(knex, 'customers', partnerIds);
    return {
      items: rows.map((row) => ({
        id: row.id,
        docNo: row.doc_no,
        docDate: row.doc_date === null ? '' : dayString(row.doc_date),
        customerName: row.partner_id === null || row.partner_id === ''
          ? null : (partners.get(row.partner_id)?.name ?? null),
      })),
      total,
    };
  }
}

export class DatabaseInspectionMutations implements InspectionMutations {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly docFiles: DocFiles,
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

  private async requirePending(knex: Knex, id: string): Promise<HeaderRow> {
    const result = await knex.raw<{ rows?: readonly HeaderRow[] }>(
      `select * from inspection_orders where id = ? for update`, [id],
    );
    const row = result.rows?.[0];
    if (row === undefined) return fail('iqc-not-found', id);
    if (row.status !== 'pending') return fail(notPendingCodeOf(row.scene), id);
    return row;
  }

  /**
   * 各场景查各的挂点；IQC 走原采购订单，返回供应商摘要供存量响应使用。
   * R-117：OQC 挂已过账的销售出库；free 跳过全部上游校验（只放开这一个场景）。
   */
  private async requireSource(
    knex: Knex,
    scene: InspectionScene,
    sourceId: string | null | undefined,
    purchaseOrderId: string | null | undefined,
    lines: readonly InspectionLineInput[],
    excludeOrderId?: string,
  ): Promise<string | null> {
    if (scene === 'free') return null;
    if (scene === 'iqc') {
      if (purchaseOrderId === undefined || purchaseOrderId === null || purchaseOrderId === '') {
        return fail('iqc-order-invalid', 'purchaseOrderId');
      }
      const order = await requireOrder(knex, purchaseOrderId, lines);
      return order.supplier_id ?? null;
    }
    if (scene === 'ipqc') await requireIpqcSource(knex, sourceId, lines);
    else if (scene === 'oqc') await requireOqcSource(knex, sourceId, lines);
    else await requireFqcSource(knex, sourceId, lines, excludeOrderId);
    return null;
  }

  public async create(
    input: CreateInspectionInput,
    actor: InspectionActor,
    options?: InspectionWriteOptions,
  ): Promise<InspectionRecord> {
    const byUserId = actor.id;
    validateLines(input.lines);
    if ((input.remark ?? '').length > 1000) return fail('iqc-qty-invalid', 'remark');
    const scene = requireScene(input.scene);
    validateVerdict(input.verdict);
    const verdict = (input.verdict ?? null) as InspectionVerdict | null;
    return await this.inTransaction(options?.transaction, async (tx) => {
      const knex = await this.knex(tx);
      const supplierId = await this.requireSource(
        knex, scene, input.sourceId, input.purchaseOrderId, input.lines,
      );
      await requireItems(knex, input.lines.map((line) => line.itemId));
      let inspectorUserId: string | null = null;
      if (input.inspectorUserId !== undefined && input.inspectorUserId !== null) {
        await requireActivePerson(knex, input.inspectorUserId);
        inspectorUserId = input.inspectorUserId;
      } else if (input.inspectorUserId === undefined && await isActivePerson(knex, byUserId)) {
        inspectorUserId = byUserId;
      }
      const docNo = await this.codes.nextCode(tx, 'JY');
      const id = randomUUID();
      const now = new Date();
      await knex('inspection_orders').insert({
        id,
        doc_no: docNo,
        inspection_date: input.inspectionDate ?? today(),
        inspector_user_id: inspectorUserId ?? byUserId,
        scene,
        // 自由质检单三个上游标识一律落 null；即使请求里带了也不保存。
        source_id: scene === 'iqc' || scene === 'free' ? null : (input.sourceId ?? null),
        verdict,
        purchase_order_id: scene === 'iqc' ? input.purchaseOrderId ?? null : null,
        supplier_id: scene === 'iqc' ? supplierId : null,
        status: 'pending',
        remark: input.remark ?? '',
        created_by_id: byUserId,
        completed_at: null,
        voided_at: null,
        created_at: now,
        updated_at: now,
      });
      await this.insertLines(
        knex, id, scene, scene === 'iqc' ? input.purchaseOrderId ?? null : null, input.lines,
      );
      if (options?.skipLog !== true) {
        await recordOperation(knex, opActor(actor), {
          docType: 'inspectionOrders', docId: id, docNo,
          action: 'create',
          changeSummary: { changed: [
            { field: 'scene', after: scene },
            { field: 'lineCount', after: input.lines.length },
            { field: 'inspectionDate', after: input.inspectionDate ?? today() },
            ...(input.remark === undefined ? [] : [{ field: 'remark', after: input.remark }]),
          ] },
          requestId: requestIdOf(actor),
          whitelist: ['scene', 'inspectionDate', 'remark', 'verdict', 'lineCount'],
          sensitiveFields: [],
        });
      }
      await this.docFiles.bind(knex, 'inspection', id, input.fileIds, byUserId);
      return await this.detailIn(tx, id, scene);
    });
  }

  public async update(
    id: string,
    input: UpdateInspectionInput,
    actor: InspectionActor,
  ): Promise<InspectionRecord> {
    const byUserId = actor.id;
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const row = await this.requirePending(knex, id);
      if (input.inspectionDate === undefined && input.inspectorUserId === undefined &&
          input.verdict === undefined && input.remark === undefined &&
          input.fileIds === undefined && input.lines === undefined) {
        return fail('iqc-qty-invalid', 'empty-update');
      }
      validateVerdict(input.verdict);
      const verdict = input.verdict === undefined
        ? undefined
        : ((input.verdict ?? null) as InspectionVerdict | null);
      if (input.lines !== undefined) {
        validateLines(input.lines);
        await this.requireSource(
          knex, row.scene, row.source_id, row.purchase_order_id, input.lines, id,
        );
        await requireItems(knex, input.lines.map((line) => line.itemId));
      }
      if (input.inspectorUserId !== undefined && input.inspectorUserId !== null) {
        await requireActivePerson(knex, input.inspectorUserId);
      }
      await knex('inspection_orders').where({ id }).update({
        ...(input.inspectionDate === undefined ? {} : { inspection_date: input.inspectionDate }),
        ...(input.inspectorUserId === undefined ? {} : { inspector_user_id: input.inspectorUserId }),
        ...(verdict === undefined ? {} : { verdict }),
        ...(input.remark === undefined ? {} : { remark: input.remark }),
        updated_at: new Date(),
      });
      if (input.lines !== undefined) {
        await knex('inspection_lines').where({ order_id: id }).delete();
        await this.insertLines(knex, id, row.scene, row.purchase_order_id, input.lines, id);
      }
      await recordOperation(knex, opActor(actor), {
        docType: 'inspectionOrders', docId: id, docNo: row.doc_no,
        action: 'update',
        changeSummary: { changed: [
          ...(input.inspectionDate === undefined ? [] : [{ field: 'inspectionDate', before: dayString(row.inspection_date), after: input.inspectionDate }]),
          ...(input.verdict === undefined ? [] : [{ field: 'verdict', before: row.verdict, after: input.verdict }]),
          ...(input.remark === undefined ? [] : [{ field: 'remark', before: row.remark, after: input.remark }]),
          ...(input.lines === undefined ? [] : [{ field: 'lineCount', after: input.lines.length }]),
        ] },
        requestId: requestIdOf(actor),
        whitelist: ['inspectionDate', 'verdict', 'remark', 'lineCount'],
        sensitiveFields: [],
      });
      await this.docFiles.bind(knex, 'inspection', id, input.fileIds, byUserId);
      return await this.detailIn(tx, id, row.scene);
    });
  }

  public async complete(
    id: string,
    actor: InspectionActor,
    options?: InspectionWriteOptions,
  ): Promise<InspectionRecord> {
    return await this.inTransaction(options?.transaction, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requirePending(knex, id);
      const lines = await knex<LineRow>('inspection_lines').where({ order_id: id });
      if (lines.length === 0) return fail('iqc-qty-invalid', 'lines');
      // 完成时再校验一遍库里已有的明细数量，不放过存量不合法的行。
      for (const [index, line] of lines.entries()) {
        validateQuantities({
          receivedQty: num(line.received_qty),
          inspectionQty: num(line.inspection_qty),
          qualifiedQty: num(line.qualified_qty),
          samplingQty: num(line.sampling_qty),
          samplingQualifiedQty: num(line.sampling_qualified_qty),
          lossQty: num(line.loss_qty),
          retainedQty: num(line.retained_qty),
          inspectionTypeCode: line.inspection_type_code,
        }, index + 1);
      }
      const qualifiedAll = lines.every((line) =>
        num(line.qualified_qty) === num(line.inspection_qty));
      const qualifiedNone = lines.every((line) => num(line.qualified_qty) === 0);
      const status: InspectionStatus = qualifiedAll ? 'passed' : qualifiedNone ? 'failed' : 'partial';
      // 判定可由检验员先填；没填时按合格情况算出，不因缺字段挡住完成。
      const verdict: InspectionVerdict = header.verdict ?? (qualifiedAll ? 'pass' : 'fail');
      for (const line of lines) {
        const derived = derivedQuantities({
          itemId: line.item_id,
          inspectionTypeCode: line.inspection_type_code,
          receivedQty: num(line.received_qty),
          inspectionQty: num(line.inspection_qty),
          qualifiedQty: num(line.qualified_qty),
          samplingQty: num(line.sampling_qty),
          samplingQualifiedQty: num(line.sampling_qualified_qty),
        });
        await knex('inspection_lines').where({ id: line.id }).update({
          unqualified_qty: derived.unqualified,
          releasable_qty: derived.releasable,
          return_qty: derived.return,
        });
      }
      await knex('inspection_orders').where({ id }).update({
        status, verdict, completed_at: new Date(), updated_at: new Date(),
      });
      if (options?.skipLog !== true) {
        await recordOperation(knex, opActor(actor), {
          docType: 'inspectionOrders', docId: id, docNo: header.doc_no,
          action: 'complete',
          changeSummary: { changed: [
            { field: 'status', before: header.status, after: status },
            { field: 'verdict', before: header.verdict, after: verdict },
          ] },
          requestId: requestIdOf(actor),
          whitelist: ['status', 'verdict'],
          sensitiveFields: [],
        });
      }
      return await this.detailIn(tx, id, header.scene);
    });
  }

  public async revokeComplete(
    id: string,
    actor: InspectionActor,
    reason?: string,
  ): Promise<InspectionRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const result = await knex.raw<{ rows?: readonly HeaderRow[] }>(
        `select * from inspection_orders where id = ? for update`, [id],
      );
      const row = result.rows?.[0];
      if (row === undefined) return fail('iqc-not-found', id);
      if (row.status !== 'passed' && row.status !== 'partial' && row.status !== 'failed') {
        return fail('inspection-not-completed', id);
      }
      // 三类库存回链：未作废的都算，已过账的即使作废了也算（与占用口径一致）。
      const refs = await knex.raw<{ rows?: readonly { doc_no: string }[] }>(
        `select doc_no from stock_docs
          where (inspection_id = ? or fqc_inspection_id = ? or oqc_inspection_id = ?)
            and (status <> 'void' or posted_at is not null)
          limit 1`,
        [id, id, id],
      );
      const blocking = refs.rows?.[0];
      if (blocking !== undefined) return fail('inspection-referenced', blocking.doc_no);
      await knex('inspection_orders').where({ id }).update({
        status: 'pending',
        verdict: null,
        completed_at: null,
        updated_at: new Date(),
      });
      await recordOperation(knex, opActor(actor), {
        docType: 'inspectionOrders', docId: id, docNo: row.doc_no,
        action: 'revokeComplete', reason: reason?.trim(),
        changeSummary: { changed: [
          { field: 'status', before: row.status, after: 'pending' },
          { field: 'verdict', before: row.verdict, after: null },
        ] },
        requestId: requestIdOf(actor),
        whitelist: ['status', 'verdict'],
        sensitiveFields: [],
      });
      return await this.detailIn(tx, id, row.scene);
    });
  }

  public async void(id: string, actor: InspectionActor, reason?: string): Promise<InspectionRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const row = await this.requirePending(knex, id);
      await knex('inspection_orders').where({ id }).update({
        status: 'void', voided_at: new Date(), updated_at: new Date(),
      });
      await recordOperation(knex, opActor(actor), {
        docType: 'inspectionOrders', docId: id, docNo: row.doc_no,
        action: 'void', reason,
        changeSummary: { changed: [{ field: 'status', before: row.status, after: 'void' }] },
        requestId: requestIdOf(actor),
        whitelist: ['status'],
        sensitiveFields: [],
      });
      return await this.detailIn(tx, id, row.scene);
    });
  }

  private async insertLines(
    knex: Knex,
    orderId: string,
    scene: InspectionScene,
    purchaseOrderId: string | null,
    lines: readonly InspectionLineInput[],
    excludeOrderId?: string,
  ): Promise<void> {
    for (const line of lines) {
      let purchaseQty = 0;
      if (scene === 'iqc') {
        const poLine = await knex<{ qty: string | number }>('purchase_order_lines')
          .select('qty').where('order_id', purchaseOrderId ?? '')
          .where('item_id', line.itemId).first();
        if (poLine === undefined) return fail('iqc-order-invalid', line.itemId);
        const occupied = await occupiedReceived(
          knex, purchaseOrderId ?? '', line.itemId, excludeOrderId,
        );
        if (line.receivedQty > num(poLine.qty) - occupied) {
          return fail('iqc-received-exceed', line.itemId);
        }
        purchaseQty = num(poLine.qty);
      }
      const derived = derivedQuantities(line);
      await knex('inspection_lines').insert({
        id: randomUUID(),
        order_id: orderId,
        item_id: line.itemId.trim(),
        purchase_qty: purchaseQty,
        work_order_operation_id: scene === 'ipqc' ? (line.workOrderOperationId ?? null) : null,
        source_line_id: scene === 'fqc' ? (line.sourceLineId ?? null) : null,
        inspection_type_code: line.inspectionTypeCode,
        received_qty: line.receivedQty,
        inspection_qty: line.inspectionQty,
        qualified_qty: line.qualifiedQty,
        unqualified_qty: derived.unqualified,
        releasable_qty: derived.releasable,
        return_qty: derived.return,
        sampling_qty: line.samplingQty,
        sampling_qualified_qty: line.samplingQualifiedQty,
        loss_qty: line.lossQty ?? 0,
        retained_qty: line.retainedQty ?? 0,
        note: line.note ?? null,
      });
    }
  }

  private async detailIn(
    tx: DatabaseConnection,
    id: string,
    scene: InspectionScene = 'iqc',
  ): Promise<InspectionRecord> {
    const row = await readDetail(await this.knex(tx), this.docFiles, id);
    if (row === undefined) return fail(notFoundCodeOf(scene), id);
    return row;
  }
}

/**
 * 仓管建采购入库单时的挂点：只在这个键带上时才校验并锁检验行。
 * 不带 inspectionId 的调用直接返回，老路径逐字节照旧。
 */
export async function reserveInspection(
  knex: Knex,
  input: {
    readonly inspectionId?: string;
    readonly sourceId?: string;
    /** 改草稿时排除这张单自己原来的行，数量没变的保存不会被自己的占用挡住。 */
    readonly excludeDocId?: string;
    readonly lines: readonly {
      readonly itemId: string;
      readonly qty: number;
      readonly inspectionLineId?: string;
    }[];
  },
): Promise<void> {
  if (input.inspectionId === undefined) return;
  const result = await knex.raw<{ rows?: readonly HeaderRow[] }>(
    `select * from inspection_orders where id = ? for update`, [input.inspectionId],
  );
  const order = result.rows?.[0];
  if (order === undefined || (order.status !== 'passed' && order.status !== 'partial')) {
    return fail('iqc-not-releasable', input.inspectionId);
  }
  if (input.sourceId !== undefined && input.sourceId !== order.purchase_order_id) {
    return fail('iqc-not-releasable', 'purchaseOrder');
  }
  const locked = await knex.raw<{ rows?: readonly LineRow[] }>(
    `select * from inspection_lines where order_id = ? for update`, [input.inspectionId],
  );
  const lines = locked.rows ?? [];
  const usedRows = await knex.raw<{
    rows?: readonly { item_id: string; qty: string | number }[];
  }>(
    `select sdl.item_id, sum(sdl.qty) as qty
       from stock_docs sd
       join stock_doc_lines sdl on sdl.doc_id = sd.id
      where sd.inspection_id = ? and sd.status <> 'void'
        and sd.id <> ?
      group by sdl.item_id`,
    [input.inspectionId, input.excludeDocId ?? ''],
  );
  const used = new Map((usedRows.rows ?? []).map((row) => [String(row.item_id), Number(row.qty)]));
  for (const line of input.lines) {
    const inspectionLine = line.inspectionLineId === undefined
      ? lines.find((candidate) => candidate.item_id === line.itemId)
      : lines.find((candidate) => candidate.id === line.inspectionLineId);
    if (inspectionLine === undefined || inspectionLine.item_id !== line.itemId) {
      return fail('iqc-not-releasable', line.itemId);
    }
    const remain = num(inspectionLine.releasable_qty) - (used.get(line.itemId) ?? 0);
    if (line.qty > remain) return fail('iqc-releasable-exceed', line.itemId);
  }
}

/**
 * R-070 加片二：完工入库挂 FQC 检验单时的校验与行锁。
 *
 * 只在这个键带上时才校验；不带 fqcInspectionId 的完工入库直接返回，老路径逐字节照旧。
 * 改草稿重查时传 mode='patch'：用库里上游的最新占用重算，排除这张单自己原来的行，
 * 超限时回 INSPECTION_RELEASABLE_EXCEED（新建时回 FQC_RELEASABLE_EXCEED）。
 */
export async function reserveFqcInspection(
  knex: Knex,
  input: {
    readonly fqcInspectionId?: string;
    readonly workOrderId?: string | null;
    readonly reason?: string;
    /** 改草稿时排除这张单自己原来的行，数量没变的保存不会被自己的占用挡住。 */
    readonly excludeDocId?: string;
    readonly mode?: 'create' | 'patch';
    readonly lines: readonly {
      readonly itemId: string;
      readonly qty: number;
      readonly fqcInspectionLineId?: string;
    }[];
  },
): Promise<void> {
  if (input.fqcInspectionId === undefined) return;
  if (input.reason !== undefined && input.reason !== 'production_receipt') {
    return fail('fqc-not-releasable', 'reason');
  }
  const result = await knex.raw<{ rows?: readonly HeaderRow[] }>(
    `select * from inspection_orders where id = ? for update`, [input.fqcInspectionId],
  );
  const order = result.rows?.[0];
  if (order === undefined || order.scene !== 'fqc' ||
      (order.status !== 'passed' && order.status !== 'partial')) {
    return fail('fqc-not-releasable', input.fqcInspectionId);
  }
  if (input.workOrderId !== undefined && input.workOrderId !== null) {
    // R-099：FQC 来源可能是历史入库单（取它的 work_order_id），也可能是工单本身。
    const sourceDoc = await knex<{ id: string; work_order_id: string | null }>('stock_docs')
      .select('work_order_id').where({ id: order.source_id ?? '' }).first();
    if (sourceDoc !== undefined) {
      if (sourceDoc.work_order_id !== input.workOrderId) {
        return fail('fqc-not-releasable', 'workOrder');
      }
    } else {
      const sourceOrder = await knex<{ id: string }>('work_orders')
        .select('id').where({ id: order.source_id ?? '' }).first();
      if (sourceOrder === undefined || sourceOrder.id !== input.workOrderId) {
        return fail('fqc-not-releasable', 'workOrder');
      }
    }
  }
  const locked = await knex.raw<{ rows?: readonly LineRow[] }>(
    `select * from inspection_lines where order_id = ? for update`, [input.fqcInspectionId],
  );
  const lines = locked.rows ?? [];
  const usedRows = await knex.raw<{
    rows?: readonly { item_id: string; qty: string | number }[];
  }>(
    `select sdl.item_id, sum(sdl.qty) as qty
       from stock_docs sd
       join stock_doc_lines sdl on sdl.doc_id = sd.id
      where sd.fqc_inspection_id = ?
        and (sd.status <> 'void' or sd.posted_at is not null)
        and sd.id <> ?
      group by sdl.item_id`,
    [input.fqcInspectionId, input.excludeDocId ?? ''],
  );
  const used = new Map((usedRows.rows ?? []).map((row) => [String(row.item_id), Number(row.qty)]));
  const exceedCode: IqcRuleCode = input.mode === 'patch'
    ? 'inspection-releasable-exceed' : 'fqc-releasable-exceed';
  for (const line of input.lines) {
    const inspectionLine = line.fqcInspectionLineId === undefined
      ? lines.find((candidate) => candidate.item_id === line.itemId)
      : lines.find((candidate) => candidate.id === line.fqcInspectionLineId);
    if (inspectionLine === undefined || inspectionLine.item_id !== line.itemId) {
      return fail('fqc-not-releasable', line.itemId);
    }
    const remain = num(inspectionLine.releasable_qty) - (used.get(line.itemId) ?? 0);
    if (line.qty > remain) return fail(exceedCode, line.itemId);
  }
}

/**
 * R-117：销售出库过账时的 OQC 闸门，仿 `reserveFqcInspection`。
 *
 * 只在这个键带上时才校验；不带 oqcInspectionId 的出库过账直接返回，老路径逐字节照旧。
 * 「要求已存在且未通过」→ OQC_NOT_RELEASABLE；超可放行数量 → OQC_RELEASABLE_EXCEED。
 * 不写上游状态、不生成下游单据；特批由调用方在记录原因后显式跳过本闸门。
 */
export async function reserveOqcInspection(
  knex: Knex,
  input: {
    readonly oqcInspectionId?: string;
    readonly reason?: string;
    /** 过账时排除这张出库单自己已占的行，草稿重查也不会被自己的数量挡住。 */
    readonly excludeDocId?: string;
    readonly lines: readonly {
      readonly itemId: string;
      readonly qty: number;
    }[];
  },
): Promise<void> {
  if (input.oqcInspectionId === undefined) return;
  if (input.reason !== undefined && input.reason !== 'sales_issue') {
    return fail('oqc-not-releasable', 'reason');
  }
  const result = await knex.raw<{ rows?: readonly HeaderRow[] }>(
    `select * from inspection_orders where id = ? for update`, [input.oqcInspectionId],
  );
  const order = result.rows?.[0];
  if (order === undefined || order.scene !== 'oqc' ||
      (order.status !== 'passed' && order.status !== 'partial')) {
    return fail('oqc-not-releasable', input.oqcInspectionId);
  }
  const locked = await knex.raw<{ rows?: readonly LineRow[] }>(
    `select * from inspection_lines where order_id = ? for update`, [input.oqcInspectionId],
  );
  const lines = locked.rows ?? [];
  const usedRows = await knex.raw<{
    rows?: readonly { item_id: string; qty: string | number }[];
  }>(
    `select sdl.item_id, sum(sdl.qty) as qty
       from stock_docs sd
       join stock_doc_lines sdl on sdl.doc_id = sd.id
      where sd.oqc_inspection_id = ?
        and sd.status <> 'void'
        and sd.id <> ?
      group by sdl.item_id`,
    [input.oqcInspectionId, input.excludeDocId ?? ''],
  );
  const used = new Map((usedRows.rows ?? []).map((row) => [String(row.item_id), Number(row.qty)]));
  for (const line of input.lines) {
    const inspectionLine = lines.find((candidate) => candidate.item_id === line.itemId);
    if (inspectionLine === undefined) return fail('oqc-not-releasable', line.itemId);
    const remain = num(inspectionLine.releasable_qty) - (used.get(line.itemId) ?? 0);
    if (line.qty > remain) return fail('oqc-releasable-exceed', line.itemId);
  }
}

export const inspectionReaderToken: ServiceToken<InspectionReader> =
  createServiceToken<InspectionReader>('app/inspection-reader');
export const inspectionMutationsToken: ServiceToken<InspectionMutations> =
  createServiceToken<InspectionMutations>('app/inspection-mutations');

export default class IqcProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.iqc';

  public override register(): void {
    this.app.container.singleton(inspectionReaderToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseInspectionReader(
        database,
        this.app.container.resolve(docFilesToken),
      );
    });
    this.app.container.singleton(inspectionMutationsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseInspectionMutations(
        database,
        this.app.container.resolve(codeServiceToken),
        this.app.container.resolve(docFilesToken),
      );
    });
  }
}
