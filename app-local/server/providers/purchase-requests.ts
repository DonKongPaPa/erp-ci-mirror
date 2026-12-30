import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  type DatabaseConnection,
  type DatabaseManager,
  type RepositoryPolicy,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import { assertActiveCodes } from './biz-dict.js';
import type { LineViolation } from './line-violations.js';
import { recordOperation } from '../helpers/record-operation.js';
import {
  approvalsServiceToken,
  type ApprovalRow,
  type ApprovalsService,
} from '../approvals-service.js';
import { CODE_PREFIXES, codeServiceToken, type CodeService } from './codes.js';
import { docFilesToken, type DocFiles, type DocFileView } from './doc-files.js';
import {
  approverResolutionServiceToken,
  type ApproverResolutionService,
} from './approver-resolution.js';
import type { Knex } from 'knex';

/**
 * R-021 波 1 加片：请购单的读服务与写服务。
 *
 * 只在两处接 R-017：submit 建审批单、审批终态由 lifecycle 在转移事务里回调写回。
 * 审批人按部门编码走 R-017 的部门选择器；解析不到就逐级上报，到顶仍无人则拒绝提交，
 * 绝不自动通过。预计单价只算请购单自己的合计，转出的采购订单价格一律留空。
 */
export type RequestStatus =
  | 'draft' | 'approving' | 'approved' | 'rejected' | 'void' | 'converted';

export type PurchaseRequestRuleCode =
  | 'not-found'
  | 'not-editable'
  | 'not-applicant'
  | 'no-lines'
  | 'not-approved'
  | 'converted'
  | 'empty-patch'
  | 'line-invalid'
  | 'item-not-found'
  | 'item-inactive'
  | 'department-not-found'
  | 'department-inactive'
  | 'dict-code-invalid'
  | 'person-invalid'
  | 'sales-order-invalid'
  | 'sales-order-line-invalid'
  | 'approval-failed';

export class PurchaseRequestRuleError extends Error {
  public constructor(
    readonly code: PurchaseRequestRuleCode,
    readonly detail?: string,
    readonly violations?: readonly LineViolation[],
  ) {
    super(
      detail === undefined
        ? `Purchase request rule violated: ${code}`
        : `Purchase request rule violated: ${code} (${detail})`,
    );
    this.name = 'PurchaseRequestRuleError';
  }
}

function fail(code: PurchaseRequestRuleCode, detail?: string, violations?: readonly LineViolation[]): never {
  throw new PurchaseRequestRuleError(code, detail, violations);
}

interface RequestRow {
  id: string;
  docNo: string;
  requestDate: string | Date;
  requiredDate: string | Date | null;
  departmentId: string;
  requesterUserId: string;
  projectCode: string | null;
  customText1: string | null;
  customText2: string | null;
  description: string;
  status: RequestStatus;
  approvalId: string | null;
  convertedOrderId: string | null;
  totalQty: string | number | null;
  estimatedTotal: string | number | null;
  shortageQueryId: string | null;
  salesOrderId: string | null;
  createdById: string;
  createdAt: string | Date;
  updatedAt: string | Date;
}

interface LineRow {
  id: string;
  request_id: string;
  item_id: string;
  qty: string | number;
  expected_price: string | number | null;
  expected_amount: string | number | null;
  sales_order_line_id: string | null;
}

interface ItemRow {
  id: string;
  code: string;
  name: string;
  spec: string | null;
  unit_code: string;
}

export interface RequestLineInput {
  readonly itemId: string;
  readonly qty: number;
  readonly expectedPrice?: number | null;
  /** R-130 第一片：这一行对应的来源销售订单行；可省略。 */
  readonly salesOrderLineId?: string | null;
}

export interface CreateRequestInput {
  readonly requestDate?: string;
  /** R-130 补记：需求日期；不传时带来源的单按确认交期 / 最迟到货日补默认值。 */
  readonly requiredDate?: string | null;
  readonly departmentId: string;
  /** R-019 波 3 加片二：缺料转出的请购单回链；普通端点不收这个键。 */
  readonly shortageQueryId?: string | null;
  /** R-130 第一片：来源销售订单的窄引用；可省略。 */
  readonly salesOrderId?: string | null;
  readonly requesterUserId?: string;
  readonly projectCode?: string;
  readonly customText1?: string;
  readonly customText2?: string;
  readonly description?: string;
  readonly fileIds?: readonly string[];
}

export interface UpdateRequestInput {
  readonly requestDate?: string;
  /** R-130 补记：改草稿可改或清空需求日期。 */
  readonly requiredDate?: string | null;
  readonly departmentId?: string;
  /** R-130 第一片：改单时可以补或清除来源销售订单。 */
  readonly salesOrderId?: string | null;
  readonly requesterUserId?: string;
  readonly projectCode?: string | null;
  readonly customText1?: string | null;
  readonly customText2?: string | null;
  readonly description?: string;
  readonly fileIds?: readonly string[];
}

export interface SetLinesInput {
  readonly lines: readonly RequestLineInput[];
  readonly replace?: boolean;
}

export interface RequestListQuery {
  readonly departmentId?: string;
  readonly requesterUserId?: string;
  readonly projectCode?: string;
  readonly status?: RequestStatus;
  readonly salesOrderId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly mine?: boolean;
  readonly page: number;
  readonly pageSize: number;
}

export interface RequestLineView {
  readonly id: string;
  readonly itemId: string;
  readonly qty: number;
  readonly expectedPrice: number | null;
  readonly expectedAmount: number | null;
  /** R-130 第一片：来源销售订单行；普通行是 null。 */
  readonly salesOrderLineId: string | null;
  readonly item: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly spec: string | null;
    readonly unitCode: string;
  };
}

export interface PurchaseRequestView {
  readonly id: string;
  readonly docNo: string;
  readonly requestDate: string;
  /** R-130 补记：需求日期；为空是 null。 */
  readonly requiredDate: string | null;
  readonly status: RequestStatus;
  readonly department: { readonly id: string; readonly name: string };
  readonly requester: { readonly userId: string; readonly name: string };
  readonly projectCode: string | null;
  readonly projectLabel: string | null;
  readonly customText1: string | null;
  readonly customText2: string | null;
  readonly description: string;
  readonly approvalId: string | null;
  readonly convertedOrderId: string | null;
  readonly totalQty: number | null;
  readonly estimatedTotal: number | null;
  readonly shortageQueryId: string | null;
  /** R-130 第一片：来源销售订单的窄引用（只有编号、单号与状态）。 */
  readonly salesOrderId: string | null;
  readonly salesOrderNo: string | null;
  readonly salesOrderStatus: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly RequestLineView[];
  readonly files: readonly DocFileView[];
}

export interface ConvertedOrder {
  readonly request: PurchaseRequestView;
  readonly purchaseOrderId: string;
}

export interface ApprovalFinalEvent {
  readonly approvalId: string;
  readonly collectionName: string;
  readonly dataKey: string;
  readonly status: 'approved' | 'rejected';
  readonly transactionHandle: unknown;
}

/** R-079：姓名快照由端点从会话带来；老调用方只给 id 时回落到 id。 */
export type PurchaseRequestActor = { readonly id: string; readonly name?: string; readonly requestId?: string };
const opActor = (actor: PurchaseRequestActor) => ({
  actorId: actor.id,
  actorName: actor.name ?? actor.id,
});
const requestIdOf = (actor: PurchaseRequestActor): string => actor.requestId ?? randomUUID();
// R-109：requesterUserId 是审批必需信息，移出敏感字段后留下真实前后值。
// departmentId 仍命中全局兜底的 /department/，值只记「已修改」；另写一条 deptName
// 旁证（部门名，不命中 matcher），让审批人看得出改成了哪个部门。
const EDIT_FIELDS = [
  'requestDate', 'requiredDate', 'requesterUserId', 'projectCode', 'customText1', 'customText2',
  'description', 'deptName',
] as const;
const EDIT_SENSITIVE = [] as const;
const STATUS_FIELDS = ['status'] as const;
const LINE_FIELDS = ['totalQty', 'estimatedTotal'] as const;
/** 转出的采购订单是新建单据；只记业务字段，联系方式等敏感字段照旧只记「改过」。 */
const GENERATED_ORDER_FIELDS = ['status', 'purchaseRequestId', 'orderDate', 'remark'] as const;
const GENERATED_ORDER_SENSITIVE = [
  'contactPhone', 'deliveryAddress', 'contactName', 'handlerUserId',
] as const;

/** 服务到服务调用的审批授权：端点已对请购单动作授权，这里只补建单所需的库范围。 */
const INTERNAL_APPROVAL_POLICY: RepositoryPolicy = {
  read: true,
  create: true,
  update: true,
  delete: false,
};

const num = (value: string | number | null | undefined): number =>
  value === null || value === undefined ? Number.NaN : Number(value);
const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;
const dayString = (value: string | Date): string => {
  if (typeof value === 'string') return value.slice(0, 10);
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(value);
};
const today = (): string => dayString(new Date());
const nullable = <T>(value: T | undefined): T | null => value ?? null;

export class PurchaseRequestService {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly docFiles: DocFiles,
    private readonly approvals: ApprovalsService,
    private readonly approvers: ApproverResolutionService,
  ) {}

  private connection(): DatabaseConnection {
    return this.database.connection();
  }

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.connection()).client<Knex>();
  }

  private async findRow(
    connection: DatabaseConnection,
    id: string,
    policy?: RepositoryPolicy,
  ): Promise<RequestRow | undefined> {
    const repository = connection.repository<RequestRow>('purchaseRequests');
    const row = policy === undefined
      ? await repository.findOne({ filter: { id } })
      : await repository.withPolicy(policy).findOne({ filter: { id } });
    return typeof row?.id === 'string' ? (row as RequestRow) : undefined;
  }

  private requireRow(row: RequestRow | undefined): RequestRow {
    if (row === undefined) fail('not-found');
    return row;
  }

  private requireView(view: PurchaseRequestView | undefined): PurchaseRequestView {
    if (view === undefined) fail('not-found');
    return view;
  }

  /** 只有这张单当前还挂在给定状态的审批单上，才把修改同步写进审批详情的操作记录。 */
  private async approvalForLog(
    connection: DatabaseConnection,
    row: RequestRow,
    statuses: readonly ApprovalRow['status'][],
  ): Promise<ApprovalRow | undefined> {
    if (row.approvalId === null) return undefined;
    const found = await connection.repository<ApprovalRow>('approvals')
      .withPolicy(INTERNAL_APPROVAL_POLICY)
      .findOne({ filter: { id: row.approvalId } });
    if (found === null || found === undefined || typeof found.id !== 'string') return undefined;
    const approval = found as ApprovalRow;
    return statuses.includes(approval.status) ? approval : undefined;
  }

  /** 审批详情只查 docType=approval，修改必须在这里再留一行才能被审批人看到。 */
  private async mirrorApprovalLog(
    knex: Knex,
    actor: PurchaseRequestActor,
    approval: ApprovalRow,
    action: string,
    whitelist: readonly string[],
    changed: readonly { field: string; before?: unknown; after?: unknown; changed?: true }[],
  ): Promise<void> {
    await recordOperation(knex, opActor(actor), {
      docType: 'approval', docId: approval.id, docNo: null,
      action, requestId: requestIdOf(actor),
      whitelist, sensitiveFields: [],
      changeSummary: { changed: [...changed] },
    });
  }

  /** 先授权后读内容：仓储绑上决策里的范围，别人的单与不存在的单都是同一个 404。 */
  public async detail(
    id: string,
    policy?: RepositoryPolicy,
  ): Promise<PurchaseRequestView | undefined> {
    const connection = this.connection();
    const row = await this.findRow(connection, id, policy);
    return row === undefined ? undefined : await this.viewOf(connection, row);
  }

  public async list(
    query: RequestListQuery,
    policy?: RepositoryPolicy,
  ): Promise<{ items: PurchaseRequestView[]; total: number; page: number; pageSize: number }> {
    const connection = this.connection();
    const repository = connection.repository<RequestRow>('purchaseRequests');
    const rows = (policy === undefined
      ? await repository.findMany()
      : await repository.withPolicy(policy).findMany()) as RequestRow[];
    const visible = rows.filter((row) => {
      if (query.departmentId !== undefined && row.departmentId !== query.departmentId) return false;
      if (query.requesterUserId !== undefined && row.requesterUserId !== query.requesterUserId) return false;
      if (query.projectCode !== undefined && row.projectCode !== query.projectCode) return false;
      if (query.status !== undefined && row.status !== query.status) return false;
      if (query.salesOrderId !== undefined && row.salesOrderId !== query.salesOrderId) return false;
      const date = dayString(row.requestDate ?? new Date(0));
      if (query.from !== undefined && date < query.from) return false;
      if (query.to !== undefined && date > query.to) return false;
      return true;
    }).sort((left, right) => {
      const a = String(left.createdAt);
      const b = String(right.createdAt);
      return a === b ? String(left.id).localeCompare(String(right.id)) : b.localeCompare(a);
    });
    const start = (query.page - 1) * query.pageSize;
    const items = await Promise.all(
      visible.slice(start, start + query.pageSize).map(
        (row) => this.viewOf(connection, row, false),
      ),
    );
    return { items, total: visible.length, page: query.page, pageSize: query.pageSize };
  }

  public async create(input: CreateRequestInput, actor: PurchaseRequestActor): Promise<PurchaseRequestView> {
    const knex = await this.knex();
    await this.checkDepartment(knex, input.departmentId);
    await this.checkPerson(knex, input.requesterUserId ?? actor.id);
    if (input.projectCode !== undefined && input.projectCode !== null) {
      await this.checkProject(input.projectCode);
    }
    const sourceOrder = await this.requireSalesOrder(knex, input.salesOrderId);
    const requiredDate = input.requiredDate !== undefined
      ? input.requiredDate
      : input.salesOrderId !== undefined && input.salesOrderId !== null
        ? await this.defaultRequiredDate(knex, input.salesOrderId)
        : null;
    const id = randomUUID();
    const now = new Date();
    await this.database.connection().transaction(async (tx) => {
      const txKnex = await this.knex(tx);
      await this.insertHeader(tx, id, { ...input, requiredDate }, actor, now);
      const stored = await txKnex<{ doc_no: string }>('purchase_requests')
        .select('doc_no').where('id', id).first();
      await recordOperation(txKnex, opActor(actor), {
        docType: 'purchaseRequests', docId: id, docNo: stored?.doc_no ?? null,
        action: 'create', requestId: requestIdOf(actor),
        ...(sourceOrder === undefined
          ? {}
          : { reason: `由销售订单 ${sourceOrder.order_no} 提请购` }),
        whitelist: EDIT_FIELDS, sensitiveFields: EDIT_SENSITIVE,
        changeSummary: { changed: [
          { field: 'requestDate', after: input.requestDate ?? today() },
          ...(requiredDate === null ? [] : [{ field: 'requiredDate', after: requiredDate }]),
          { field: 'departmentId', after: input.departmentId },
          { field: 'requesterUserId', after: input.requesterUserId ?? actor.id },
          ...(input.projectCode === undefined ? [] : [{ field: 'projectCode', after: input.projectCode }]),
          ...(input.customText1 === undefined ? [] : [{ field: 'customText1', after: input.customText1 }]),
          ...(input.customText2 === undefined ? [] : [{ field: 'customText2', after: input.customText2 }]),
          ...(input.description === undefined ? [] : [{ field: 'description', after: input.description }]),
        ] },
      });
      await this.docFiles.bind(txKnex, 'purchase_request', id, input.fileIds, actor.id);
    });
    return this.requireView(await this.detail(id));
  }

  /**
   * R-019 波 3 加片二：缺料转请购复用本服务的落库逻辑，在调用方给的事务里建草稿，
   * 与缺料单回链同一事务提交。预计单价留空，不写金额；不改状态机与审批。
   */
  public async createFromShortage(
    input: CreateRequestInput & { readonly shortageQueryId: string },
    actor: { readonly id: string },
    lines: readonly RequestLineInput[],
    transaction: DatabaseConnection,
  ): Promise<string> {
    const knex = await this.knex(transaction);
    await this.checkDepartment(knex, input.departmentId);
    await this.checkPerson(knex, actor.id);
    if (lines.length === 0) fail('no-lines');
    await this.checkItems(knex, lines);
    const id = randomUUID();
    await this.insertHeader(transaction, id, input, actor, new Date());
    for (const line of lines) {
      await knex('purchase_request_lines').insert({
        id: randomUUID(),
        request_id: id,
        item_id: line.itemId,
        qty: line.qty,
        expected_price: null,
        expected_amount: null,
        sales_order_line_id: line.salesOrderLineId ?? null,
      });
    }
    const totalQty = lines.reduce((sum, line) => sum + line.qty, 0);
    await knex('purchase_requests').where('id', id).update({ total_qty: totalQty });
    return id;
  }

  /** 建单头：普通建单与缺料转出共用这一处写入，回链列只由后者给值。 */
  private async insertHeader(
    tx: DatabaseConnection,
    id: string,
    input: CreateRequestInput,
    actor: { readonly id: string },
    now: Date,
  ): Promise<void> {
    const knex = await this.knex(tx);
    await knex('purchase_requests').insert({
      id,
      doc_no: await this.codes.nextCode(tx, CODE_PREFIXES.purchaseRequest),
      request_date: input.requestDate ?? today(),
      required_date: input.requiredDate ?? null,
      department_id: input.departmentId,
      requester_user_id: input.requesterUserId ?? actor.id,
      project_code: nullable(input.projectCode),
      custom_text1: nullable(input.customText1),
      custom_text2: nullable(input.customText2),
      description: input.description ?? '',
      status: 'draft',
      approval_id: null,
      converted_order_id: null,
      total_qty: null,
      estimated_total: null,
      shortage_query_id: input.shortageQueryId ?? null,
      sales_order_id: input.salesOrderId ?? null,
      created_by_id: actor.id,
      created_at: now,
      updated_at: now,
    });
  }

  public async update(
    id: string,
    input: UpdateRequestInput,
    actor: PurchaseRequestActor,
    policy?: RepositoryPolicy,
  ): Promise<PurchaseRequestView> {
    const row = this.requireRow(await this.findRow(this.connection(), id, policy));
    if (row.status !== 'draft' && row.status !== 'rejected') fail('not-editable', row.status);
    const knex = await this.knex();
    if (input.departmentId !== undefined) await this.checkDepartment(knex, input.departmentId);
    if (input.requesterUserId !== undefined) await this.checkPerson(knex, input.requesterUserId);
    if (input.projectCode !== undefined && input.projectCode !== null) {
      await this.checkProject(input.projectCode);
    }
    if (input.salesOrderId !== undefined && input.salesOrderId !== null) {
      await this.requireSalesOrder(knex, input.salesOrderId);
    }
    const values: Record<string, unknown> = { updated_at: new Date() };
    if (input.requestDate !== undefined) values.request_date = input.requestDate;
    if (input.requiredDate !== undefined) values.required_date = input.requiredDate;
    if (input.salesOrderId !== undefined) values.sales_order_id = input.salesOrderId;
    if (input.departmentId !== undefined) values.department_id = input.departmentId;
    if (input.requesterUserId !== undefined) values.requester_user_id = input.requesterUserId;
    if (input.projectCode !== undefined) values.project_code = input.projectCode;
    if (input.customText1 !== undefined) values.custom_text1 = input.customText1;
    if (input.customText2 !== undefined) values.custom_text2 = input.customText2;
    if (input.description !== undefined) values.description = input.description;
    if (Object.keys(values).length === 1 && input.fileIds === undefined) fail('empty-patch');
    await this.database.connection().transaction(async (tx) => {
      const txKnex = await this.knex(tx);
      await txKnex('purchase_requests').where('id', id).update(values);
      const oldDept = input.departmentId === undefined ? undefined
        : await txKnex<{ title: string }>('departments').select('title').where('id', row.departmentId).first();
      const newDept = input.departmentId === undefined ? undefined
        : await txKnex<{ title: string }>('departments').select('title').where('id', input.departmentId).first();
      const changed = [
        ...(input.requestDate === undefined ? [] : [{ field: 'requestDate', before: dayString(row.requestDate), after: input.requestDate }]),
        ...(input.requiredDate === undefined ? [] : [{
          field: 'requiredDate',
          before: row.requiredDate === null || row.requiredDate === undefined ? null : dayString(row.requiredDate),
          after: input.requiredDate,
        }]),
        ...(input.departmentId === undefined ? [] : [{ field: 'departmentId', before: row.departmentId, after: input.departmentId }]),
        ...(input.departmentId === undefined ? [] : [{ field: 'deptName', before: oldDept?.title ?? row.departmentId, after: newDept?.title ?? input.departmentId }]),
        ...(input.requesterUserId === undefined ? [] : [{ field: 'requesterUserId', before: row.requesterUserId, after: input.requesterUserId }]),
        ...(input.projectCode === undefined ? [] : [{ field: 'projectCode', before: row.projectCode, after: input.projectCode }]),
        ...(input.customText1 === undefined ? [] : [{ field: 'customText1', before: row.customText1, after: input.customText1 }]),
        ...(input.customText2 === undefined ? [] : [{ field: 'customText2', before: row.customText2, after: input.customText2 }]),
        ...(input.description === undefined ? [] : [{ field: 'description', before: row.description, after: input.description }]),
      ];
      await recordOperation(txKnex, opActor(actor), {
        docType: 'purchaseRequests', docId: id, docNo: row.docNo,
        action: 'update', requestId: requestIdOf(actor),
        whitelist: EDIT_FIELDS, sensitiveFields: EDIT_SENSITIVE,
        changeSummary: { changed },
      });
      const approval = await this.approvalForLog(tx, row, ['draft']);
      if (approval !== undefined) {
        await this.mirrorApprovalLog(txKnex, actor, approval, 'update', EDIT_FIELDS, changed);
      }
      if (input.fileIds !== undefined) {
        await this.docFiles.bind(txKnex, 'purchase_request', id, input.fileIds, actor.id);
      }
    });
    return this.requireView(await this.detail(id, policy));
  }

  public async setLines(
    id: string,
    input: SetLinesInput,
    actor: PurchaseRequestActor,
    policy?: RepositoryPolicy,
  ): Promise<PurchaseRequestView> {
    const row = this.requireRow(await this.findRow(this.connection(), id, policy));
    if (row.status !== 'draft' && row.status !== 'rejected') fail('not-editable', row.status);
    if (input.lines.length === 0) fail('line-invalid');
    const knex = await this.knex();
    await this.checkItems(knex, input.lines);
    await this.checkSalesOrderLines(knex, row.salesOrderId ?? null, input.lines);
    const existing = await knex<{ item_id: string }>('purchase_request_lines')
      .where('request_id', id).select('item_id');
    const combined = input.replace === false
      ? [...existing.map((line) => line.item_id), ...input.lines.map((line) => line.itemId)]
      : input.lines.map((line) => line.itemId);
    if (new Set(combined).size !== combined.length) {
      const seenItems = new Set<string>();
      const duplicates: LineViolation[] = [];
      for (const [index, line] of input.lines.entries()) {
        if (seenItems.has(line.itemId)) duplicates.push({ line: index + 1, field: 'item' });
        seenItems.add(line.itemId);
      }
      fail('line-invalid', undefined, duplicates.length > 0 ? duplicates : undefined);
    }

    await this.database.connection().transaction(async (tx) => {
      const txKnex = await this.knex(tx);
      if (input.replace !== false) {
        await txKnex('purchase_request_lines').where('request_id', id).delete();
      }
      for (const line of input.lines) {
        const expectedAmount = line.expectedPrice === null || line.expectedPrice === undefined
          ? null
          : round2(line.qty * line.expectedPrice);
        await txKnex('purchase_request_lines').insert({
          id: randomUUID(),
          request_id: id,
          item_id: line.itemId,
          qty: line.qty,
          expected_price: line.expectedPrice ?? null,
          expected_amount: expectedAmount,
          sales_order_line_id: line.salesOrderLineId ?? null,
        });
      }
      const all = await txKnex<LineRow>('purchase_request_lines').where('request_id', id);
      const totalQty = all.reduce((sum, line) => sum + num(line.qty), 0);
      const priced = all.filter((line) => line.expected_price !== null && line.expected_price !== undefined);
      const estimatedTotal = priced.length === 0
        ? null
        : round2(priced.reduce((sum, line) => sum + num(line.expected_amount), 0));
      await txKnex('purchase_requests').where('id', id).update({
        total_qty: totalQty,
        estimated_total: estimatedTotal,
        updated_at: new Date(),
      });
      const changed = [
        { field: 'totalQty', before: row.totalQty, after: totalQty },
        { field: 'estimatedTotal', before: row.estimatedTotal, after: estimatedTotal },
      ];
      await recordOperation(txKnex, opActor(actor), {
        docType: 'purchaseRequests', docId: id, docNo: row.docNo,
        action: 'set_lines', requestId: requestIdOf(actor),
        whitelist: LINE_FIELDS, sensitiveFields: [],
        changeSummary: { changed },
      });
      const approval = await this.approvalForLog(tx, row, ['draft']);
      if (approval !== undefined) {
        await this.mirrorApprovalLog(txKnex, actor, approval, 'set_lines', LINE_FIELDS, changed);
      }
    });
    return this.requireView(await this.detail(id, policy));
  }

  public async submit(
    id: string,
    actor: PurchaseRequestActor,
    policy?: RepositoryPolicy,
  ): Promise<PurchaseRequestView> {
    const connection = this.connection();
    const row = this.requireRow(await this.findRow(connection, id, policy));
    if (row.status !== 'draft' && row.status !== 'rejected') fail('not-editable', row.status);
    const knex = await this.knex(connection);
    const lines = await knex<LineRow>('purchase_request_lines').where('request_id', id);
    if (lines.length === 0) fail('no-lines');

    const department = await knex<{ code: string }>('departments')
      .select('code').where('id', row.departmentId).first();
    if (department === undefined) fail('department-not-found', row.departmentId);
    // R-080：审批人解析抽成共享服务，行为与原来的私有方法逐字一致。
    const approvers = await this.approvers.resolveDepartment(connection, department.code, actor.id);
    // 这里只在连 root 都解析不到时走到；用内部原因码，不把部门编码露给用户。
    if (approvers.length === 0) fail('approval-failed', 'no-approver');

    const snapshot = await this.snapshot(connection, row, approvers);
    try {
      await this.database.connection().transaction(async (tx) => {
        // R-109：撤回留下的审批单是 draft，重提复用它，撤回与修改的记录才不会被新单切断。
        // 驳回是终态，没有可复用的草稿，仍按原样开一张新的。
        const reusable = await this.approvalForLog(tx, row, ['draft']);
        const approval = reusable === undefined
          ? await this.approvals.create({
              collectionName: 'purchaseRequests',
              dataKey: id,
              workflowKey: 'purchase_request',
              data: snapshot,
              submit: true,
            }, actor, INTERNAL_APPROVAL_POLICY, tx, false)
          : await this.approvals.update(reusable, { data: snapshot, submit: true }, actor, tx);
        const txKnex = await this.knex(tx);
        const updated = await txKnex('purchase_requests')
          .where('id', id).whereIn('status', ['draft', 'rejected'])
          .update({ status: 'approving', approval_id: approval.id, updated_at: new Date() });
        if (updated === 0) fail('not-editable');
        await recordOperation(txKnex, opActor(actor), {
          docType: 'purchaseRequests', docId: id, docNo: row.docNo,
          action: 'submit', requestId: requestIdOf(actor),
          whitelist: STATUS_FIELDS, sensitiveFields: [],
          changeSummary: { changed: [{ field: 'status', before: row.status, after: 'approving' }] },
        });
      });
    } catch (error) {
      if (error instanceof PurchaseRequestRuleError) throw error;
      fail('approval-failed', error instanceof Error ? error.message : String(error));
    }
    return this.requireView(await this.detail(id, policy));
  }

  /**
   * R-109：审批中只有申请人本人能撤回；业务单与审批单在同一事务里回到可编辑状态。
   * 审批单复用，撤回原因与后续修改留在同一条审批时间线上。
   */
  public async withdraw(
    id: string,
    actor: PurchaseRequestActor,
    policy?: RepositoryPolicy,
    reason?: string,
  ): Promise<PurchaseRequestView> {
    const row = this.requireRow(await this.findRow(this.connection(), id, policy));
    if (row.status !== 'approving') fail('not-editable', row.status);
    if (row.requesterUserId !== actor.id) fail('not-applicant', row.requesterUserId);
    if (row.convertedOrderId !== null) fail('converted');
    const approval = await this.approvalForLog(this.connection(), row, ['submitted']);
    if (approval === undefined) fail('approval-failed', 'not-withdrawable');

    await this.database.connection().transaction(async (tx) => {
      const txKnex = await this.knex(tx);
      const updated = await txKnex('purchase_requests')
        .where('id', id).where('status', 'approving')
        .update({ status: 'draft', updated_at: new Date() });
      if (updated === 0) fail('not-editable');
      // 先记业务单这一行：没有原因时 recordOperation 直接 400，整笔回滚。
      await recordOperation(txKnex, opActor(actor), {
        docType: 'purchaseRequests', docId: id, docNo: row.docNo,
        action: 'withdraw', reason, requestId: requestIdOf(actor),
        whitelist: STATUS_FIELDS, sensitiveFields: [],
        changeSummary: { changed: [{ field: 'status', before: 'approving', after: 'draft' }] },
      });
      try {
        await this.approvals.withdraw(approval, actor, { connection: tx, reason });
      } catch (error) {
        fail('approval-failed', error instanceof Error ? error.message : String(error));
      }
    });
    return this.requireView(await this.detail(id, policy));
  }

  public async void(
    id: string,
    actor: PurchaseRequestActor,
    policy?: RepositoryPolicy,
    reason?: string,
  ): Promise<PurchaseRequestView> {
    const row = this.requireRow(await this.findRow(this.connection(), id, policy));
    if (row.status !== 'draft' && row.status !== 'rejected') fail('not-editable', row.status);
    await this.database.connection().transaction(async (tx) => {
      const txKnex = await this.knex(tx);
      await txKnex('purchase_requests').where('id', id).whereIn('status', ['draft', 'rejected'])
        .update({ status: 'void', updated_at: new Date() });
      await recordOperation(txKnex, opActor(actor), {
        docType: 'purchaseRequests', docId: id, docNo: row.docNo,
        action: 'void', reason, requestId: requestIdOf(actor),
        whitelist: STATUS_FIELDS, sensitiveFields: [],
        changeSummary: { changed: [{ field: 'status', before: row.status, after: 'void' }] },
      });
    });
    return this.requireView(await this.detail(id, policy));
  }

  public async convert(
    id: string,
    actor: PurchaseRequestActor,
    policy?: RepositoryPolicy,
  ): Promise<ConvertedOrder> {
    const row = this.requireRow(await this.findRow(this.connection(), id, policy));
    if (row.convertedOrderId !== null) fail('converted');
    if (row.status !== 'approved') fail('not-approved', row.status);
    const knex = await this.knex();
    const lines = await knex<LineRow>('purchase_request_lines').where('request_id', id).orderBy('id', 'asc');
    if (lines.length === 0) fail('no-lines');

    let orderId = '';
    await this.database.connection().transaction(async (tx) => {
      const txKnex = await this.knex(tx);
      const locked = await txKnex<{
        status: string; description: string;
        project_code: string | null; converted_order_id: string | null;
        required_date: string | Date | null;
      }>('purchase_requests').where('id', id).forUpdate().first();
      if (locked === undefined) fail('not-found');
      if (locked.converted_order_id !== null) fail('converted');
      if (locked.status !== 'approved') fail('not-approved', locked.status);
      orderId = randomUUID();
      const now = new Date();
      const orderNo = await this.codes.nextCode(tx, CODE_PREFIXES.purchaseOrder);
      // R-130 补记：需求日期带到采购订单的头与行；请购单为空时两处仍为空。
      const requiredDate = locked.required_date === null || locked.required_date === undefined
        ? null
        : dayString(locked.required_date);
      await txKnex('purchase_orders').insert({
        id: orderId,
        order_no: orderNo,
        // 请购单没有供应商列；采购补上之后再按既有流程提交。
        supplier_id: '',
        order_date: today(),
        status: 'draft',
        remark: locked.description,
        created_by_id: actor.id,
        warehouse_id: null,
        project_code: locked.project_code,
        handler_user_id: actor.id,
        purchase_request_id: id,
        discount_amount: 0,
        total_qty: null,
        tax_included_total: null,
        tax_excluded_total: null,
        tax_total: null,
        payable_total: null,
        latest_delivery_date: requiredDate,
        created_at: now,
        updated_at: now,
      });
      for (const line of lines) {
        await txKnex('purchase_order_lines').insert({
          id: randomUUID(),
          order_id: orderId,
          item_id: line.item_id,
          qty: line.qty,
          // 预计单价是估算，不是询价结果：价格与金额列一律留空。
          price: null,
          received_qty: 0,
          tax_rate: null,
          tax_excluded_price: null,
          tax_excluded_amount: null,
          tax_amount: null,
          tax_included_amount: null,
          delivery_date: requiredDate,
          note: null,
        });
      }
      await txKnex('purchase_requests').where('id', id).update({
        converted_order_id: orderId, status: 'converted', updated_at: now,
      });
      await recordOperation(txKnex, opActor(actor), {
        docType: 'purchaseRequests', docId: id, docNo: row.docNo,
        action: 'convert', requestId: requestIdOf(actor),
        reason: `转为采购订单 ${orderNo}`,
        whitelist: STATUS_FIELDS, sensitiveFields: [],
        changeSummary: { changed: [{ field: 'status', before: 'approved', after: 'converted' }] },
      });
      // 代建的采购订单自己一行：操作人、requestId 与源单那行相同，理由写明来源。
      await recordOperation(txKnex, opActor(actor), {
        docType: 'purchaseOrders', docId: orderId, docNo: orderNo,
        action: 'create', requestId: requestIdOf(actor),
        reason: `由请购单 ${row.docNo ?? id} 转来`,
        whitelist: GENERATED_ORDER_FIELDS, sensitiveFields: GENERATED_ORDER_SENSITIVE,
        changeSummary: { changed: [
          { field: 'status', after: 'draft' },
          { field: 'purchaseRequestId', after: id },
        ] },
      });
    });
    return { request: this.requireView(await this.detail(id, policy)), purchaseOrderId: orderId };
  }

  /** lifecycle 在审批终态的转移事务里调用；带审批单标识的条件更新保证只写一次。 */
  public async onApprovalFinal(event: ApprovalFinalEvent): Promise<void> {
    if (
      event.collectionName !== 'purchaseRequests' ||
      (event.status !== 'approved' && event.status !== 'rejected')
    ) {
      return;
    }
    const connection = event.transactionHandle as DatabaseConnection;
    const knex = await this.knex(connection);
    await knex('purchase_requests')
      .where('id', event.dataKey)
      .where('approval_id', event.approvalId)
      .where('status', 'approving')
      .update({ status: event.status, updated_at: new Date() });
  }

  /**
   * R-130 补记：带来源新建时的需求日期默认值，口径与 R-064 订单总台账一致 ——
   * 最新一条已确认评审的确认交期，没有就取销售订单的最迟到货日，两者都没有则留空。
   */
  private async defaultRequiredDate(knex: Knex, salesOrderId: string): Promise<string | null> {
    const confirmed = await knex<{
      sales_order_id: string;
      kind: string;
      status: string;
      confirmed_delivery_date: string | Date | null;
      confirmed_at: string | Date | null;
      created_at: string | Date;
    }>('order_reviews')
      .select('confirmed_delivery_date', 'confirmed_at', 'created_at')
      .where({ sales_order_id: salesOrderId, kind: 'sales', status: 'confirmed' });
    const stamp = (value: string | Date | null): number =>
      value === null || value === undefined ? 0 : new Date(value).getTime();
    const latest = confirmed.sort((left, right) =>
      stamp(right.confirmed_at ?? right.created_at) - stamp(left.confirmed_at ?? left.created_at),
    )[0];
    if (latest?.confirmed_delivery_date !== null && latest?.confirmed_delivery_date !== undefined) {
      return dayString(latest.confirmed_delivery_date);
    }
    const order = await knex<{ id: string; latest_delivery_date: string | Date | null }>('sales_orders')
      .select('latest_delivery_date').where({ id: salesOrderId }).first();
    return order?.latest_delivery_date === null || order?.latest_delivery_date === undefined
      ? null
      : dayString(order.latest_delivery_date);
  }

  /**
   * R-130 第一片：来源销售订单必须是存在且未取消的订单。
   * 返回值给建单操作记录取单号；没给来源时返回 undefined。
   */
  private async requireSalesOrder(
    knex: Knex,
    salesOrderId: string | null | undefined,
  ): Promise<{ readonly id: string; readonly order_no: string } | undefined> {
    if (salesOrderId === undefined || salesOrderId === null) return undefined;
    const row = await knex<{ id: string; order_no: string; status: string }>('sales_orders')
      .select('id', 'order_no', 'status').where({ id: salesOrderId }).first();
    if (row === undefined || row.status === 'cancelled') {
      fail('sales-order-invalid', salesOrderId);
    }
    return { id: row.id, order_no: row.order_no };
  }

  /** 每行的 salesOrderLineId 必须属于表头那张来源订单；没给表头来源时带行来源一律被拒。 */
  private async checkSalesOrderLines(
    knex: Knex,
    salesOrderId: string | null,
    lines: readonly RequestLineInput[],
  ): Promise<void> {
    const violations: LineViolation[] = [];
    let hasSourceLine = false;
    for (const [index, line] of lines.entries()) {
      if (line.salesOrderLineId === undefined || line.salesOrderLineId === null) continue;
      hasSourceLine = true;
      if (salesOrderId === null) {
        violations.push({ line: index + 1, field: 'salesOrderLineId' });
        continue;
      }
      const found = await knex<{ id: string; order_id: string }>('sales_order_lines')
        .select('order_id').where({ id: line.salesOrderLineId }).first();
      if (found === undefined || found.order_id !== salesOrderId) {
        violations.push({ line: index + 1, field: 'salesOrderLineId' });
      }
    }
    if (!hasSourceLine) return;
    if (salesOrderId === null) fail('sales-order-line-invalid', undefined, violations);
    await this.requireSalesOrder(knex, salesOrderId);
    if (violations.length > 0) fail('sales-order-line-invalid', undefined, violations);
  }

  private async checkDepartment(knex: Knex, departmentId: string): Promise<void> {
    const row = await knex<{ active: boolean }>('departments')
      .select('active').where('id', departmentId).first();
    if (row === undefined) fail('department-not-found', departmentId);
    if (row.active !== true) fail('department-inactive', departmentId);
  }

  private async checkPerson(knex: Knex, userId: string): Promise<void> {
    const row = await knex<{ user_id: string; status: string }>('employees')
      .select('status').where({ user_id: userId }).first();
    if (row === undefined || row.status !== 'active') fail('person-invalid', userId);
  }

  private async checkProject(code: string): Promise<void> {
    try {
      await assertActiveCodes(this.connection(), 'project', [code]);
    } catch (_error) {
      fail('dict-code-invalid', code);
    }
  }

  private async checkItems(knex: Knex, lines: readonly RequestLineInput[]): Promise<void> {
    const violations: LineViolation[] = [];
    let firstCode: PurchaseRequestRuleCode | undefined;
    let firstDetail: string | undefined;
    const mark = (row: number, field: string, code: PurchaseRequestRuleCode, why?: string): void => {
      firstCode ??= code;
      firstDetail ??= why;
      violations.push({ line: row, field });
    };
    for (const [index, line] of lines.entries()) {
      const row = index + 1;
      if (!Number.isFinite(line.qty) || line.qty <= 0) mark(row, 'qty', 'line-invalid');
      if (line.expectedPrice !== undefined && line.expectedPrice !== null &&
          (!Number.isFinite(line.expectedPrice) || line.expectedPrice < 0)) {
        mark(row, 'expectedPrice', 'line-invalid');
      }
      const found = await knex<{ id: string; status: string }>('items')
        .select('id', 'status').where({ id: line.itemId }).first();
      if (found === undefined) mark(row, 'item', 'item-not-found', line.itemId);
      else if (found.status !== 'active') mark(row, 'item', 'item-inactive', line.itemId);
    }
    if (violations.length > 0) fail(firstCode ?? 'line-invalid', firstDetail, violations);
  }

  /** 审批人只看到本节声明的窄列：没有电话、邮箱，没有附件的 storageKey 与上传人。 */
  private async snapshot(
    connection: DatabaseConnection,
    row: RequestRow,
    approvers: readonly string[],
  ): Promise<Record<string, unknown>> {
    const view = await this.viewOf(connection, row);
    return {
      id: view.id,
      docNo: view.docNo,
      requestDate: view.requestDate,
      requiredDate: view.requiredDate,
      department: view.department,
      requester: view.requester,
      projectCode: view.projectCode,
      projectLabel: view.projectLabel,
      customText1: view.customText1,
      customText2: view.customText2,
      description: view.description,
      totalQty: view.totalQty,
      estimatedTotal: view.estimatedTotal,
      ...(view.salesOrderNo === null ? {} : { salesOrderNo: view.salesOrderNo }),
      lines: view.lines,
      files: view.files,
      approvers: [...approvers],
    };
  }

  private async viewOf(
    connection: DatabaseConnection,
    row: RequestRow,
    withLines = true,
  ): Promise<PurchaseRequestView> {
    const knex = await this.knex(connection);
    const [department, requester, dict, lineRows, files, salesOrder] = await Promise.all([
      knex<{ id: string; title: string }>('departments')
        .select('id', 'title').where({ id: row.departmentId }).first(),
      knex<{ id: string; name: string }>('user')
        .select('id', 'name').where({ id: row.requesterUserId }).first(),
      row.projectCode === null
        ? Promise.resolve(undefined)
        : knex<{ name: string }>('biz_dict_entries')
          .select('name').where('dict_type', 'project').where('code', row.projectCode).first(),
      withLines
        ? knex<LineRow>('purchase_request_lines').where('request_id', row.id).orderBy('id', 'asc')
        : Promise.resolve([] as LineRow[]),
      withLines
        ? this.docFiles.filesOf(knex, 'purchase_request', row.id)
        : Promise.resolve([] as DocFileView[]),
      row.salesOrderId === null
        ? Promise.resolve(undefined)
        : knex<{ id: string; order_no: string; status: string }>('sales_orders')
          .select('order_no', 'status').where({ id: row.salesOrderId }).first(),
    ]);
    let lines: RequestLineView[] = [];
    if (lineRows.length > 0) {
      const itemIds = [...new Set(lineRows.map((line) => line.item_id))];
      const items = itemIds.length === 0
        ? []
        : await knex<ItemRow>('items')
          .select('id', 'code', 'name', 'spec', 'unit_code').whereIn('id', itemIds);
      const byId = new Map(items.map((item) => [item.id, item]));
      lines = lineRows.map((line) => {
        const item = byId.get(line.item_id);
        return {
          id: line.id,
          itemId: line.item_id,
          qty: num(line.qty),
          expectedPrice: line.expected_price === null ? null : num(line.expected_price),
          expectedAmount: line.expected_amount === null ? null : num(line.expected_amount),
          salesOrderLineId: line.sales_order_line_id ?? null,
          item: item === undefined
            ? { id: line.item_id, code: '', name: '', spec: null, unitCode: '' }
            : { id: item.id, code: item.code, name: item.name, spec: item.spec, unitCode: item.unit_code },
        };
      });
    }
    return {
      id: row.id,
      docNo: row.docNo,
      requestDate: dayString(row.requestDate),
      requiredDate: row.requiredDate === null || row.requiredDate === undefined
        ? null
        : dayString(row.requiredDate),
      status: row.status,
      department: { id: row.departmentId, name: department?.title ?? '' },
      requester: { userId: row.requesterUserId, name: requester?.name ?? row.requesterUserId },
      projectCode: row.projectCode,
      projectLabel: dict?.name ?? null,
      customText1: row.customText1,
      customText2: row.customText2,
      description: row.description,
      approvalId: row.approvalId,
      convertedOrderId: row.convertedOrderId,
      totalQty: row.totalQty === null ? null : num(row.totalQty),
      estimatedTotal: row.estimatedTotal === null ? null : num(row.estimatedTotal),
      shortageQueryId: row.shortageQueryId ?? null,
      salesOrderId: row.salesOrderId ?? null,
      salesOrderNo: salesOrder?.order_no ?? null,
      salesOrderStatus: salesOrder?.status ?? null,
      createdAt: String(row.createdAt),
      updatedAt: String(row.updatedAt),
      lines,
      files: [...files],
    };
  }
}

export const purchaseRequestsServiceToken: ServiceToken<PurchaseRequestService> =
  createServiceToken<PurchaseRequestService>('app/purchase-requests-service');

export default class PurchaseRequestsProvider extends ServiceProvider<Application> {
  public readonly name = 'app.purchase-requests';

  public override register(): void {
    this.app.container.singleton(purchaseRequestsServiceToken, () =>
      new PurchaseRequestService(
        this.app.container.resolve(databaseManagerToken),
        this.app.container.resolve(codeServiceToken),
        this.app.container.resolve(docFilesToken),
        this.app.container.resolve(approvalsServiceToken),
        this.app.container.resolve(approverResolutionServiceToken),
      ),
    );
  }
}
