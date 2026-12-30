import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import { ApiError } from '@nocobase/app-server/router';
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

import {
  approvalsServiceToken,
  type ApprovalRow,
  type ApprovalsService,
} from '../approvals-service.js';
import {
  operationLogNow,
  recordOperation,
  sanitizeChangeEntries,
  type ChangeEntry,
} from '../helpers/record-operation.js';
import { WRITE_ENDPOINT_REGISTRY } from '../operation-log-registry.js';
import { OPERATION_LOG_DOC_TYPES } from '../operation-logs-resources.js';
import {
  correctionAFieldsOf,
  correctionStatusAllowed,
  isCorrectionDocType,
} from '../../shared/document-corrections.js';
import {
  approverResolutionServiceToken,
  type ApproverResolutionService,
} from './approver-resolution.js';

/**
 * R-080 一期第二片：更正申请的读写服务。
 *
 * 一条申请一张表行：申请中（requested）也留得住，这是只用日志表做不到的。审批单由
 * `approvals.create` 在同一事务里建；终态由 lifecycle 的 onEnterState 在转移事务里
 * 调 `onApprovalFinal` 写回，通过时另经 recordOperation 追加一条 `correct`。
 * 撤回由本服务的端点处理：先改申请状态，再把审批单撤回，同一个事务。
 *
 * R-137 第一片：批准的 A 类表头字段回写到原单（核对改前值 → 回写 → 写 appliedAt →
 * 记 correct）；明细行、金额、日期、仓库等不在 A 类里的字段仍只走红冲预案，不在这里改。
 */
export type CorrectionActor = { readonly id: string; readonly name?: string; readonly requestId?: string };

export type DocumentCorrectionRuleCode =
  | 'doc-type-unsupported'
  | 'doc-not-found'
  | 'doc-forbidden'
  | 'status-not-allowed'
  | 'in-progress'
  | 'no-approver'
  | 'not-found'
  | 'not-withdrawable'
  | 'field-not-correctable'
  | 'field-type-mismatch'
  | 'source-changed';

export class DocumentCorrectionRuleError extends Error {
  public constructor(
    readonly code: DocumentCorrectionRuleCode,
    readonly detail?: string,
  ) {
    super(
      detail === undefined
        ? `Document correction rule violated: ${code}`
        : `Document correction rule violated: ${code} (${detail})`,
    );
    this.name = 'DocumentCorrectionRuleError';
  }
}

function fail(code: DocumentCorrectionRuleCode, detail?: string): never {
  throw new DocumentCorrectionRuleError(code, detail);
}

/** 财务类单据：支出、到票、收入、开票、应收与应付对账（裁决 3）。 */
export const FINANCE_DOC_TYPES: readonly string[] = [
  'expenses', 'invoiceReceipts', 'incomeRecords', 'saleInvoiceRecords',
  'receivableRecons', 'payableRecons',
];

/** 主数据直接改，不进更正流程；其余在 OPERATION_LOG_DOC_TYPES 里且有 A 类字段清单的才是四类可更正单据。 */
const MASTER_DATA_DOC_TYPES: readonly string[] = ['items'];

const DOC_NO_COLUMNS: readonly string[] = [
  'doc_no', 'order_no', 'request_no', 'docnumber', 'code', 'no',
];

const REQUEST_LOG_FIELDS = ['docType', 'docId', 'docNo', 'reason', 'status'] as const;

/**
 * 更正明细只收表头字段键：字母开头、只含字母数字下划线。带点、方括号、斜杠的
 * 嵌套路径（`lines.0.qty`）一律拒绝 —— 后端白名单按一级键裁剪，嵌套路径取不到值。
 */
const FIELD_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/u;

/** 明细里的值只能是标量；对象 / 数组不是「改前改后」能落库的形状。 */
function isScalarValue(value: unknown): value is string | number | boolean | null {
  return value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean';
}

/** 接口里的字段键是驼峰，数据库列是下划线（裸 knex 行同样如此）。 */
function columnNameOf(fieldKey: string): string {
  return fieldKey.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
}

/** 由 `format_type` 的结果归到四种值类型；未知列按任意标量处理。 */
type FieldValueKind = 'number' | 'date' | 'boolean' | 'text' | 'any';

function fieldValueKind(dataType: string | undefined): FieldValueKind {
  if (dataType === undefined) return 'any';
  const lower = dataType.toLowerCase();
  if (lower === 'date' || lower.startsWith('timestamp')) return 'date';
  if (lower === 'boolean') return 'boolean';
  if (
    lower.startsWith('numeric') ||
    lower.startsWith('decimal') ||
    lower === 'real' ||
    lower === 'double precision' ||
    lower.startsWith('integer') ||
    lower.startsWith('bigint') ||
    lower.startsWith('smallint')
  ) {
    return 'number';
  }
  return 'text';
}

/** 类型匹配：数字列收数字或数字串，日期列收可解析日期串，布尔列收布尔；其余收标量。 */
function matchesFieldKind(value: unknown, kind: FieldValueKind): boolean {
  if (value === undefined || value === null) return true;
  if (!isScalarValue(value)) return false;
  if (kind === 'number') {
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'string') {
      return value.trim() === '' || Number.isFinite(Number(value));
    }
    return false;
  }
  if (kind === 'date') {
    if (typeof value !== 'string') return false;
    return value.trim() === '' || !Number.isNaN(Date.parse(value));
  }
  if (kind === 'boolean') {
    return typeof value === 'boolean' || value === 'true' || value === 'false';
  }
  return typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean';
}

interface CorrectionRow {
  id: string;
  doc_type: string | null;
  doc_id: string | null;
  doc_no: string | null;
  reason: string;
  details: string;
  status: string;
  approval_id: string | null;
  requested_by_user_id: string;
  request_id: string;
  created_at: string | Date;
  decided_at: string | Date | null;
  applied_at: string | Date | null;
}

export interface CorrectionDetailInput {
  readonly field: string;
  readonly before?: unknown;
  readonly after?: unknown;
}

export interface CreateCorrectionInput {
  readonly docType: string;
  readonly docId: string;
  readonly reason: string;
  readonly details: readonly CorrectionDetailInput[];
}

export interface CorrectionListQuery {
  readonly docType?: string;
  readonly docId?: string;
  readonly status?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface CorrectionView {
  readonly id: string;
  readonly docType: string | null;
  readonly docId: string | null;
  readonly docNo: string | null;
  readonly reason: string;
  readonly details: unknown;
  readonly status: string;
  readonly approvalId: string | null;
  readonly approvalStatus: string | null;
  readonly requestedBy: { readonly id: string; readonly name: string };
  readonly requestId: string;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  readonly appliedAt: string | null;
}

export interface CorrectionPage {
  readonly items: readonly CorrectionView[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface CorrectionFinalEvent {
  readonly approvalId: string;
  readonly collectionName: string;
  readonly dataKey: string;
  readonly status: 'approved' | 'rejected' | 'returned';
  readonly transactionHandle: unknown;
}

const opActor = (actor: CorrectionActor): { actorId: string; actorName: string } => ({
  actorId: actor.id,
  actorName: actor.name ?? actor.id,
});
const requestIdOf = (actor: CorrectionActor): string => actor.requestId ?? randomUUID();

function parseDetails(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export class DocumentCorrectionService {
  /** 表名 → 列名 → 物理类型；同一进程内表结构不变，按表缓存。 */
  private readonly columnTypes = new Map<string, ReadonlyMap<string, string>>();

  public constructor(
    private readonly database: DatabaseManager,
    private readonly approvals: ApprovalsService,
    private readonly approvers: ApproverResolutionService,
  ) {}

  private connection(): DatabaseConnection {
    return this.database.connection();
  }

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.connection()).client<Knex>();
  }

  /** 该单据类型的白名单与敏感字段沿用 operation_logs 登记表；没有登记就一律只留「改过」。 */
  private fieldsFor(docType: string): {
    whitelist: readonly string[];
    sensitiveFields: readonly string[];
  } {
    const rows = WRITE_ENDPOINT_REGISTRY.filter(
      (row) => row.status === 'wired' && row.docType === docType,
    );
    return {
      whitelist: [...new Set(rows.flatMap((row) => row.whitelist))],
      sensitiveFields: [...new Set(rows.flatMap((row) => row.sensitiveFields))],
    };
  }

  private docConfig(docType: string) {
    const config = OPERATION_LOG_DOC_TYPES[docType];
    if (
      config === undefined ||
      !isCorrectionDocType(docType) ||
      MASTER_DATA_DOC_TYPES.includes(docType)
    ) {
      fail('doc-type-unsupported', docType);
    }
    return config;
  }

  private docNoOf(row: Record<string, unknown>): string | null {
    for (const column of DOC_NO_COLUMNS) {
      const value = row[column];
      if (typeof value === 'string' && value.length > 0) return value;
    }
    return null;
  }

  /**
   * 物理列类型走 `to_regclass`：它按当前 search_path 解析表名，与 knex 查单据用同一套
   * 解析规则，测试的独立 schema 也适用。取不到表（例如字段不在表头）时按未知类型处理。
   */
  private async columnTypesOf(knex: Knex, table: string): Promise<ReadonlyMap<string, string>> {
    const cached = this.columnTypes.get(table);
    if (cached !== undefined) return cached;
    type ColumnRow = { readonly column_name: string; readonly data_type: string };
    const result = await knex.raw<{ rows?: readonly ColumnRow[] }>(
      `select a.attname as column_name, format_type(a.atttypid, a.atttypmod) as data_type
         from pg_attribute a
        where a.attrelid = to_regclass(?) and a.attnum > 0 and not a.attisdropped`,
      [table],
    );
    const rows: readonly ColumnRow[] = Array.isArray(result) ? result : (result.rows ?? []);
    const map = new Map<string, string>(
      rows.map((row): [string, string] => [row.column_name, row.data_type]),
    );
    this.columnTypes.set(table, map);
    return map;
  }

  /**
   * 明细的形状校验（设计「发起时的校验顺序」最后一步）：
   * 字段键必须在设计四类单据的 A 类清单里、并在该单据的写登记字段里（与 operation_logs
   * 同一套），嵌套路径拒绝；before / after 必须是标量且与物理列类型匹配。
   */
  private assertDetailEntry(
    entry: CorrectionDetailInput,
    docType: string,
    allowed: readonly string[],
    types: ReadonlyMap<string, string>,
  ): void {
    const field = entry.field;
    const aFields = correctionAFieldsOf(docType);
    if (
      !FIELD_KEY_PATTERN.test(field) ||
      !aFields.includes(field) ||
      !allowed.includes(field)
    ) {
      fail('field-not-correctable', field);
    }
    // 先按原键找（少数列本来就是下划线），再按驼峰转下划线找。
    const column = types.has(field) ? field : columnNameOf(field);
    if (!types.has(column)) fail('field-not-correctable', field);
    const kind = fieldValueKind(types.get(column));
    if (!matchesFieldKind(entry.before, kind) || !matchesFieldKind(entry.after, kind)) {
      fail('field-type-mismatch', field);
    }
  }

  /** 把库里当前值与申请时记下的改前值按文本归一比较：空值（null / undefined / ''）视为同一空值。 */
  private sameFieldValue(current: unknown, expected: unknown): boolean {
    const normalize = (value: unknown): string => {
      if (value === null || value === undefined) return '';
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean') return String(value);
      if (value instanceof Date) return value.toISOString();
      return '';
    };
    return normalize(current) === normalize(expected);
  }

  private failSourceChanged(): never {
    throw new ApiError({
      status: 'ABORTED',
      reason: 'DOC_CORRECTION_SOURCE_CHANGED',
      domain: 'documentCorrections',
      message: 'The source document changed after the correction request was submitted.',
      localizedMessage: {
        locale: 'zh-CN',
        message: '原单内容已变化，请让申请人重新发起更正申请。',
      },
      httpStatus: 409,
    });
  }

  private async userName(knex: Knex, userId: string): Promise<string> {
    const row = await knex<{ name: string | null }>('user')
      .select('name').where('id', userId).first();
    return row?.name ?? userId;
  }

  /** 校验顺序（设计「接口契约」）：类型 → 存在 → 读动作（回调）→ 可改 → 进行中 → 形状。 */
  public async create(
    input: CreateCorrectionInput,
    actor: CorrectionActor,
    assertDocRead: () => Promise<void>,
  ): Promise<CorrectionView> {
    const config = this.docConfig(input.docType);
    const connection = this.connection();
    const knex = await this.knex(connection);
    const doc = await knex<Record<string, unknown>>(config.table)
      .where('id', input.docId).first();
    if (doc === undefined) fail('doc-not-found', config.notFoundReason);

    await assertDocRead();

    const status = typeof doc.status === 'string' ? doc.status : '';
    if (!correctionStatusAllowed(input.docType, status)) fail('status-not-allowed', status);

    const active = await knex<{ id: string }>('document_corrections')
      .select('id')
      .where('doc_type', input.docType)
      .where('doc_id', input.docId)
      .where('status', 'requested')
      .first();
    if (active !== undefined) fail('in-progress');

    if (typeof input.reason !== 'string' || input.reason.trim().length === 0 ||
        input.details.length === 0) {
      fail('in-progress', 'invalid-shape');
    }

    const fields = this.fieldsFor(input.docType);
    const allowedFields = [...fields.whitelist, ...fields.sensitiveFields];
    const aFields = correctionAFieldsOf(input.docType);
    const columnTypes = await this.columnTypesOf(knex, config.table);
    for (const entry of input.details) {
      if (typeof entry.field !== 'string' || entry.field.length === 0) {
        fail('in-progress', 'invalid-shape');
      }
      this.assertDetailEntry(entry, input.docType, allowedFields, columnTypes);
    }

    const approvers = FINANCE_DOC_TYPES.includes(input.docType)
      ? await this.approvers.resolveFinance()
      : await this.approvers.resolveApplicantDepartment(connection, actor.id);
    if (approvers.length === 0) fail('no-approver');

    // R-137：A 类字段批准后要按改前/改后值回写原单，明细必须保留值（含联系电话 / 地址 /
    // 收款方这类敏感 A 类字段）；只对 A 类清单开放，其余敏感字段仍按原规则裁剪。
    const details: readonly ChangeEntry[] = sanitizeChangeEntries(
      input.details.map((entry) => ({
        field: entry.field,
        ...(entry.before === undefined ? {} : { before: entry.before }),
        ...(entry.after === undefined ? {} : { after: entry.after }),
      })),
      aFields,
      fields.sensitiveFields,
      aFields,
    );

    const id = randomUUID();
    const now = operationLogNow();
    await this.database.connection().transaction(async (tx) => {
      const txKnex = await this.knex(tx);
      await txKnex('document_corrections').insert({
        id,
        doc_type: input.docType,
        doc_id: input.docId,
        doc_no: this.docNoOf(doc),
        reason: input.reason,
        details: JSON.stringify({ changed: details }),
        status: 'requested',
        approval_id: null,
        requested_by_user_id: actor.id,
        request_id: requestIdOf(actor),
        created_at: now,
        decided_at: null,
        applied_at: null,
      });
      const approval = await this.approvals.create({
        collectionName: 'documentCorrections',
        dataKey: id,
        workflowKey: 'document_correction',
        data: {
          approvers: [...approvers],
          docType: input.docType,
          docId: input.docId,
          reason: input.reason,
        },
        submit: true,
      }, actor, INTERNAL_APPROVAL_POLICY, tx, false);
      await txKnex('document_corrections').where('id', id).update({ approval_id: approval.id });
      await recordOperation(txKnex, opActor(actor), {
        docType: 'documentCorrections', docId: id, docNo: null,
        action: 'create', requestId: requestIdOf(actor),
        whitelist: REQUEST_LOG_FIELDS, sensitiveFields: [],
        changeSummary: { changed: [{ field: 'status', after: 'requested' }] },
      });
    });
    return await this.requireView(id, false);
  }

  /** 详情：all=false 时申请人也只能看自己的；审批人（review）走 all=true。 */
  public async find(id: string, actor: CorrectionActor, all: boolean): Promise<CorrectionView | undefined> {
    const knex = await this.knex();
    const row = await knex<CorrectionRow>('document_corrections').where('id', id).first();
    if (row === undefined) return undefined;
    if (!all && row.requested_by_user_id !== actor.id) return undefined;
    return await this.viewOf(knex, row);
  }

  public async requireView(id: string, all: boolean, actorId?: string): Promise<CorrectionView> {
    const knex = await this.knex();
    const row = await knex<CorrectionRow>('document_corrections').where('id', id).first();
    if (row === undefined) fail('not-found');
    if (!all && actorId !== undefined && row.requested_by_user_id !== actorId) fail('not-found');
    return await this.viewOf(knex, row);
  }

  public async list(
    query: CorrectionListQuery,
    actor: CorrectionActor,
    all: boolean,
  ): Promise<CorrectionPage> {
    const knex = await this.knex();
    const where = <T extends object>(
      builder: Knex.QueryBuilder<T, T[]>,
    ): Knex.QueryBuilder<T, T[]> => {
      let result = builder;
      if (query.docType !== undefined) result = result.where('doc_type', query.docType);
      if (query.docId !== undefined) result = result.where('doc_id', query.docId);
      if (query.status !== undefined) result = result.where('status', query.status);
      if (!all) result = result.where('requested_by_user_id', actor.id);
      return result;
    };
    const countRow = await where(knex('document_corrections'))
      .count('* as count').first() as { count?: unknown } | undefined;
    const total = Number(countRow?.count ?? 0);
    const rows = await where(knex<CorrectionRow>('document_corrections'))
      .orderBy('created_at', 'desc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    return {
      items: await Promise.all(rows.map((row) => this.viewOf(knex, row))),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** 撤回：只在 requested 且审批单无人处理时允许；原因由 recordOperation 的 withdraw 动作守。 */
  public async withdraw(
    id: string,
    reason: string,
    actor: CorrectionActor,
  ): Promise<CorrectionView> {
    const connection = this.connection();
    const knex = await this.knex(connection);
    const row = await knex<CorrectionRow>('document_corrections').where('id', id).first();
    if (row === undefined) fail('not-found');
    if (row.status !== 'requested' || row.approval_id === null) fail('not-withdrawable');

    const approval = await connection.repository<ApprovalRow>('approvals')
      .findOne({ filter: { id: row.approval_id } });
    if (approval === undefined || approval === null || typeof approval.id !== 'string') {
      fail('not-withdrawable');
    }
    const fullApproval = approval;
    // 「有人处理过」由审批服务自己的 withdraw 判定（它读当前轮与任务行），
    // 这里只把它的失败映射成 CORRECTION_NOT_WITHDRAWABLE，并让整个事务回滚。
    if (fullApproval.status !== 'submitted') fail('not-withdrawable');

    await this.database.connection().transaction(async (tx) => {
      const txKnex = await this.knex(tx);
      const updated = await txKnex('document_corrections')
        .where('id', id).where('status', 'requested')
        .update({ status: 'withdrawn', decided_at: operationLogNow() });
      if (updated === 0) fail('not-withdrawable');
      try {
        await this.approvals.withdraw(fullApproval, actor, { connection: tx });
      } catch {
        fail('not-withdrawable');
      }
      await recordOperation(txKnex, opActor(actor), {
        docType: 'documentCorrections', docId: id, docNo: row.doc_no,
        action: 'withdraw', reason, requestId: requestIdOf(actor),
        whitelist: REQUEST_LOG_FIELDS, sensitiveFields: [],
        changeSummary: { changed: [{ field: 'status', before: 'requested', after: 'withdrawn' }] },
      });
    });
    return await this.requireView(id, true);
  }

  /** lifecycle 在审批终态的转移事务里调用；条件更新保证同一终态只写一次。 */
  public async onApprovalFinal(event: CorrectionFinalEvent): Promise<void> {
    if (
      event.collectionName !== 'documentCorrections' ||
      event.status !== 'approved' && event.status !== 'rejected' && event.status !== 'returned'
    ) {
      return;
    }
    const connection = event.transactionHandle as DatabaseConnection;
    const knex = await this.knex(connection);
    const row = await knex<CorrectionRow>('document_corrections')
      .where('id', event.dataKey).forUpdate().first();
    if (row === undefined || row.approval_id !== event.approvalId || row.status !== 'requested') {
      return;
    }
    if (event.status !== 'approved') {
      const updated = await knex('document_corrections')
        .where('id', event.dataKey).where('approval_id', event.approvalId)
        .where('status', 'requested')
        .update({ status: event.status, decided_at: operationLogNow() });
      if (updated === 0) return;
      return;
    }

    if (row.doc_type === null || row.doc_id === null) {
      const updated = await knex('document_corrections')
        .where('id', event.dataKey).where('approval_id', event.approvalId)
        .where('status', 'requested')
        .update({ status: 'approved', decided_at: operationLogNow() });
      if (updated === 0) return;
      return;
    }

    const config = this.docConfig(row.doc_type);
    const aFields = correctionAFieldsOf(row.doc_type);
    const fields = this.fieldsFor(row.doc_type);
    const details = parseDetails(row.details);
    const changed: readonly ChangeEntry[] = (Array.isArray(details)
      ? details
      : (details as { changed?: readonly ChangeEntry[] } | null)?.changed ?? []) as readonly ChangeEntry[];

    // 第一步：逐个字段核对原单当前值仍等于申请时记下的改前值。
    const doc = await knex<Record<string, unknown>>(config.table)
      .where('id', row.doc_id).first();
    if (doc === undefined) this.failSourceChanged();
    const types = await this.columnTypesOf(knex, config.table);
    const patch: Record<string, unknown> = {};
    for (const entry of changed) {
      if (!aFields.includes(entry.field)) this.failSourceChanged();
      if (!Object.hasOwn(entry, 'before') || !Object.hasOwn(entry, 'after')) {
        this.failSourceChanged();
      }
      const column = types.has(entry.field) ? entry.field : columnNameOf(entry.field);
      if (!types.has(column)) this.failSourceChanged();
      if (!this.sameFieldValue(doc[column], entry.before)) this.failSourceChanged();
      patch[column] = entry.after;
    }

    // 第二步：写回原单的对应列，并刷新 updated_at；明细表一概不碰。
    const now = new Date();
    await knex(config.table).where('id', row.doc_id).update({
      ...patch,
      updated_at: now,
    });

    // 第三步：把申请改成已通过并写 appliedAt；条件更新兜住并发重复终态。
    const decidedAt = operationLogNow();
    const updated = await knex('document_corrections')
      .where('id', event.dataKey).where('approval_id', event.approvalId)
      .where('status', 'requested')
      .update({ status: 'approved', decided_at: decidedAt, applied_at: decidedAt });
    if (updated === 0) this.failSourceChanged();

    // 第四步：操作记录 correct 照旧给原单记一条，操作人仍是申请人；
    // A 类字段的改前改后值按设计写明「字段：改前 → 改后」。
    await recordOperation(knex, {
      actorId: row.requested_by_user_id,
      actorName: await this.userName(knex, row.requested_by_user_id),
    }, {
      docType: row.doc_type, docId: row.doc_id, docNo: row.doc_no,
      action: 'correct', reason: row.reason, requestId: row.request_id,
      whitelist: aFields, sensitiveFields: fields.sensitiveFields,
      revealSensitiveFields: aFields,
      changeSummary: { changed },
    });
  }

  private async viewOf(knex: Knex, row: CorrectionRow): Promise<CorrectionView> {
    const approvalId = row.approval_id;
    const approval = approvalId === null
      ? undefined
      : await knex<{ status: string | null }>('approvals')
        .select('status').where('id', approvalId).first();
    return {
      id: row.id,
      docType: row.doc_type,
      docId: row.doc_id,
      docNo: row.doc_no,
      reason: row.reason,
      details: parseDetails(row.details),
      status: row.status,
      approvalId,
      approvalStatus: approval?.status ?? null,
      requestedBy: {
        id: row.requested_by_user_id,
        name: await this.userName(knex, row.requested_by_user_id),
      },
      requestId: row.request_id,
      createdAt: new Date(row.created_at).toISOString(),
      decidedAt: row.decided_at === null ? null : new Date(row.decided_at).toISOString(),
      appliedAt: row.applied_at === null || row.applied_at === undefined
        ? null
        : new Date(row.applied_at).toISOString(),
    };
  }
}

/** 服务到服务调用的审批授权：端点已对更正申请动作授权，这里只补建单所需的库范围。 */
const INTERNAL_APPROVAL_POLICY = {
  read: true,
  create: true,
  update: true,
  delete: false,
};

export const documentCorrectionsServiceToken: ServiceToken<DocumentCorrectionService> =
  createServiceToken<DocumentCorrectionService>('app/document-corrections-service');

export default class DocumentCorrectionsProvider extends ServiceProvider<Application> {
  public readonly name = 'app.document-corrections';

  public override register(): void {
    this.app.container.singleton(documentCorrectionsServiceToken, () =>
      new DocumentCorrectionService(
        this.app.container.resolve(databaseManagerToken),
        this.app.container.resolve(approvalsServiceToken),
        this.app.container.resolve(approverResolutionServiceToken),
      ),
    );
  }
}
