import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  authorizationToken,
  type AuthorizationEnv,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  AuthorizationDeniedError,
  type AuthorizationDecision,
  type CompositeResourceConditions,
} from '@nocobase/authorization/core';
import {
  databaseManagerToken,
  type DatabaseManager,
  type RepositoryFilter,
  type RepositoryPolicy,
} from '@nocobase/db';
import {
  ApiError,
  apiErrorResponse,
  getRequestId,
  dataResponse,
  apiValidator,
  defineApiRoutes,
  describeRoute,
  listResponse,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import {
  getRequestLocale,
  getRequestTranslator,
} from '@nocobase/i18n/server';
import { Hono, type Context } from 'hono';
import type { Knex } from 'knex';
import { z } from 'zod';

import {
  AddSignBody,
  ApprovalIdParam,
  AssignBody,
  CandidatesQuery,
  CreateApprovalBody,
  DelegateBody,
  DecideBody,
  MineQuery,
  ReturnBody,
  TaskIdParam,
  TasksQuery,
  UpdateApprovalBody,
} from './approval-schemas.js';
import { VoidReasonBody } from './schemas.js';
import {
  approvalsServiceToken,
  narrowDocumentLines,
  type ApprovalDocumentLine,
  type ApprovalRow,
  type RecordRow,
} from '../approvals-service.js';
import { employeeServiceToken } from '../providers/employee-service.js';

type ApprovalContext = Context<AuthEnv & AuthorizationEnv>;
type Decision = AuthorizationDecision<CompositeResourceConditions>;

/** 422 没有共享错误响应组件，照其它路由就地声明。 */
const unprocessableResponse = {
  description: 'The request violates an approval rule (422).',
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/ApiErrorBody' },
    },
  },
} as const;

const errorResponses = {
  '400': apiErrorResponse(400),
  '401': apiErrorResponse(401),
  '403': apiErrorResponse(403),
  '404': apiErrorResponse(404),
  '409': apiErrorResponse(409),
  '422': unprocessableResponse,
  '500': apiErrorResponse(500),
} as const;

/** 转交/加签的在职拒绝按请求语言回文案；错误码 CANDIDATE_INACTIVE 保持不变。 */
function localizeCandidateInactive(error: unknown, context: ApprovalContext): never {
  if (error instanceof ApiError && error.reason === 'CANDIDATE_INACTIVE') {
    const translate = getRequestTranslator(context);
    throw new ApiError({
      status: error.status,
      reason: error.reason,
      domain: error.domain,
      message: error.message,
      localizedMessage: {
        locale: getRequestLocale(context) ?? 'zh-CN',
        message: translate('approvals.errors.candidateInactive', {
          defaultValue: error.message,
        }),
      },
      httpStatus: error.code,
      cause: error,
    });
  }
  throw error;
}

/**
 * 一个请求只授权一次；拿到决策里的数据库范围后再查内容。
 * `require` 不能用：业务动作的结果是「有条件放行」，require 对它一律拒绝。
 */
async function authorizeApproval(
  context: ApprovalContext,
  action: 'submit' | 'review' | 'assign',
): Promise<Decision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'approval' },
    action,
  });
  if (decision.effect === 'deny' || decision.conditions?.database === undefined) {
    throw new AuthorizationDeniedError(decision);
  }
  return decision;
}

/** 先授权后校验内容：json 校验器排在它后面，未授权者拿到 403 而不是 400。 */
const authorizeFirst = (action: 'submit' | 'review' | 'assign') =>
  async (context: ApprovalContext, next: () => Promise<void>): Promise<void> => {
    await authorizeApproval(context, action);
    await next();
  };

/**
 * 详情端点要给申请人与审批人两类调用者：两个业务动作各问一次，各拿各的范围。
 * 没有对应范围就当作没有这项业务授权，统一落到 404，不用 403 暴露编号是否存在。
 */
async function optionalApprovalDecision(
  context: ApprovalContext,
  action: 'submit' | 'review' | 'assign',
  collection: string,
): Promise<Decision | undefined> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'approval' },
    action,
  });
  return decision.effect !== 'deny' && decision.conditions?.database?.[collection]
    ? decision
    : undefined;
}

function policyOf(decision: Decision, collection: string): RepositoryPolicy {
  const policy = decision.conditions?.database?.[collection];
  if (!policy) throw new AuthorizationDeniedError(decision);
  return policy;
}

/** R-079：姓名快照由会话带来，服务层记操作记录时只取 id / name 两个键。 */
function actorOf(context: ApprovalContext): { readonly id: string; readonly name: string; readonly requestId: string } {
  const session = context.get('auth');
  const user = session?.user;
  if (user?.id === undefined || String(user.id).length === 0) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'approvals',
      message: 'An authenticated user is required.',
    });
  }
  // 服务账号只经 API key 起作用，业务端点不给。
  if ((user as { kind?: unknown }).kind === 'service') {
    throw new ApiError({
      status: 'PERMISSION_DENIED',
      reason: 'SERVICE_ACCOUNT_NOT_ALLOWED',
      domain: 'approvals',
      message: 'Service accounts cannot use approval endpoints.',
    });
  }
  return {
    id: String(user.id),
    name: String(user.name ?? user.id),
    requestId: context.req.header('Idempotency-Key')?.trim() || getRequestId(context),
  };
}

function requireOrigin(context: ApprovalContext): void {
  const origin = context.req.header('origin');
  if (origin === undefined || origin.trim().length === 0) {
    throw new ApiError({
      status: 'PERMISSION_DENIED',
      reason: 'INVALID_CSRF_ORIGIN',
      domain: 'approvals',
      message: 'The request origin is not trusted for a cookie-authenticated write.',
    });
  }
}

function notFoundError(kind: 'APPROVAL' | 'TASK'): ApiError {
  return new ApiError({
    status: 'NOT_FOUND',
    reason: `${kind}_NOT_FOUND`,
    domain: 'approvals',
    message: 'The requested record was not found.',
  });
}

/** 仓储返回的是 Partial；补齐标识后才交给服务层，避免 undefined 悄悄传下去。 */
function fullApproval(row: Partial<ApprovalRow> | undefined): ApprovalRow | undefined {
  return typeof row?.id === 'string' ? (row as ApprovalRow) : undefined;
}
function fullTask(row: Partial<RecordRow> | undefined): RecordRow | undefined {
  return typeof row?.id === 'string' && typeof row.roundId === 'string'
    ? (row as RecordRow)
    : undefined;
}

function asBody(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * SIMU-F11：任务列表的申请单列要按单号找待办，回包补一个窄字段 docNo ——
 * 按单据类型把审批单的 dataKey 解析成业务单号；类型不认识或单据已删时回 null，
 * 页面回落「类型名 + 短 id」。只补单号这一列，不带任何其它业务明细。
 */
const DOC_NO_COLLECTIONS = [
  'purchaseRequests',
  'financeRequestDocs',
  'documentCorrections',
  'stockDocs',
] as const;

/**
 * SIMU-F17 复核：明细以提交时的轮次快照为准；只有旧审批（快照里没有 lines）才
 * 回落到按 dataKey 实时读原单，并在回包里标 source，让页面说明这不是提交时的内容。
 * 资格已由 GET /approvals/:id 的申请人 ∪ 各轮审批人范围判过，不借 purchaseRequests.view。
 * 只回六列：物料编码/名称、单位、数量、单价、金额；物料档案的全局备注不进回包。
 */
type DocumentLinesSource = 'snapshot' | 'live';

async function documentLinesOf(
  database: DatabaseManager,
  approval: ApprovalRow,
  rounds: readonly { readonly round: number; readonly snapshot: unknown }[],
): Promise<{
  readonly lines: readonly ApprovalDocumentLine[];
  readonly source: DocumentLinesSource;
}> {
  if (approval.collectionName !== 'purchaseRequests') {
    return { lines: [], source: 'snapshot' };
  }
  const round = rounds.find((item) => item.round === approval.currentRound) ?? rounds.at(-1);
  const snapshot = round?.snapshot;
  if (snapshot !== null && typeof snapshot === 'object') {
    const lines = (snapshot as Record<string, unknown>).lines;
    if (Array.isArray(lines)) {
      return { lines: narrowDocumentLines(lines), source: 'snapshot' };
    }
  }
  // 旧审批的快照没带 lines：回落到当前原单，页面会给「不是提交时内容」的提示。
  const knex = await database.connection().client<Knex>();
  const rows = await knex('purchase_request_lines')
    .innerJoin('items', 'items.id', 'purchase_request_lines.item_id')
    .select([
      'items.code as item_code',
      'items.name as item_name',
      'items.unit_code as unit_code',
      'purchase_request_lines.qty as qty',
      'purchase_request_lines.expected_price as expected_price',
      'purchase_request_lines.expected_amount as expected_amount',
    ])
    .where('purchase_request_lines.request_id', approval.dataKey)
    .orderBy('purchase_request_lines.id', 'asc') as unknown as readonly Record<string, unknown>[];
  const num = (value: unknown): number => Number(value ?? 0);
  const text = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return '';
  };
  return {
    source: 'live',
    lines: rows.map((row) => ({
      itemCode: text(row.item_code),
      itemName: text(row.item_name),
      unitCode: text(row.unit_code),
      qty: num(row.qty),
      expectedPrice: row.expected_price === null || row.expected_price === undefined
        ? null : num(row.expected_price),
      expectedAmount: row.expected_amount === null || row.expected_amount === undefined
        ? null : num(row.expected_amount),
    })),
  };
}

async function docNoByApprovalId(
  database: DatabaseManager,
  approvals: readonly ApprovalRow[],
): Promise<ReadonlyMap<string, string | null>> {
  const keysByCollection = new Map<string, readonly string[]>();
  for (const row of approvals) {
    const keys = keysByCollection.get(row.collectionName) ?? [];
    if (!keys.includes(row.dataKey))
      keysByCollection.set(row.collectionName, [...keys, row.dataKey]);
  }
  const docNoByDataKey = new Map<string, Map<string, string | null>>();
  for (const collection of DOC_NO_COLLECTIONS) {
    const keys = keysByCollection.get(collection);
    if (keys === undefined) continue;
    const rows = await database
      .connection()
      .repository<{ id: string; docNo: string | null }>(collection)
      .findMany({
        filter: (filter) =>
          filter.or(keys.map((id) => filter.string('id').eq(id))),
      });
    docNoByDataKey.set(
      collection,
      new Map(rows.map((row) => [String(row.id), row.docNo ?? null])),
    );
  }
  return new Map(
    approvals.map((row) => [
      String(row.id),
      docNoByDataKey.get(row.collectionName)?.get(row.dataKey) ?? null,
    ]),
  );
}

/**
 * 待办列表「事项」列的金额按权限裁：金额来自提交快照，快照是财务单据的内容。
 * 「财务读」按 financeRequestDocs 的行级范围判定 —— 范围是全量（finance 角色
 * 没有「仅本人」这把，看全部）才回金额；只有 creatorOwn 过滤器（staff 基线）
 * 或没有授权的会话读不到别人的单，也不回别人单据的金额。组合动作的决策恒为
 * conditional，effect 判不出宽窄，只有范围能。
 */
async function mayReadFinanceAmounts(context: ApprovalContext): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'financeRequests' },
    action: 'view',
  });
  const read = decision.conditions?.database?.financeRequestDocs?.read;
  return read === true || (typeof read === 'object' && read !== null && read.scope === true);
}

/** 快照里的金额只有 finance_request 工作流带；没有这个键回 null，不编 0。 */
function snapshotAmount(snapshot: unknown): number | null {
  if (snapshot === null || typeof snapshot !== 'object') return null;
  const value = (snapshot as Record<string, unknown>).amount;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 申请人/经办人只回姓名（与详情端点同一口径），不回电话邮箱这类收件地址。 */
function snapshotApplicantName(snapshot: unknown): string | null {
  if (snapshot === null || typeof snapshot !== 'object') return null;
  const record = snapshot as Record<string, unknown>;
  for (const key of ['requester', 'handler']) {
    const person = record[key];
    if (person !== null && typeof person === 'object') {
      const name = (person as Record<string, unknown>).name;
      if (typeof name === 'string' && name !== '') return name;
    }
  }
  return null;
}

/**
 * 我的待办里当前可见的行：`pending` 要连到进行中的审批单才算一条（已撤回、已结束的不算）；
 * `done` 是经办人已办结的记录，天然属于已结束的审批单，不要求审批单仍在进行。
 * 过滤在分页之前，列表与只回计数共用同一份口径。
 */
async function visibleTasks(
  database: DatabaseManager,
  policy: RepositoryPolicy,
  scope: 'pending' | 'done',
  paged: { readonly limit: number; readonly offset: number } | Record<never, never>,
): Promise<{
  readonly visible: Partial<RecordRow>[];
  readonly rounds: { id: string; approvalId: string; snapshot: unknown }[];
  readonly approvals: ApprovalRow[];
}> {
  const rows = await database
    .connection()
    .repository<RecordRow>('approvalRecords')
    .withPolicy(policy)
    .findMany({
      filter: (filter) =>
        filter.or(
          (scope === 'pending'
            ? ['pending', 'assigned']
            : ['approved', 'rejected', 'returned', 'delegated', 'unprocessed', 'withdrawn']
          ).map((status) => filter.string('status').eq(status)),
        ),
    });
  const rounds = rows.length === 0
    ? []
    : await database
        .connection()
        .repository<{ id: string; approvalId: string; snapshot: unknown }>('approvalRounds')
        .findMany({
          filter: (filter) =>
            filter.or(
              rows.map((row) =>
                filter.string('id').eq(String(row.roundId ?? '')),
              ),
            ),
        });
  const approvalIds = rounds.map((round) => round.approvalId);
  const approvals = approvalIds.length === 0
    ? []
    : await database
        .connection()
        .repository<ApprovalRow>('approvals')
        .findMany({
          filter: (filter) =>
            filter.or(approvalIds.map((id) => filter.string('id').eq(id))),
        });
  const inProgress = new Set(
    approvals
      .filter((row) => row.status === 'submitted' || row.status === 'processing')
      .map((row) => String(row.id ?? '')),
  );
  const roundById = new Map(
    rounds.map((round) => [String(round.id ?? ''), round]),
  );
  const filtered = rows.filter((row) => {
    const round = roundById.get(String(row.roundId ?? ''));
    if (round === undefined) return false;
    return scope === 'pending'
      ? inProgress.has(String(round.approvalId ?? ''))
      : true;
  });
  const visible = 'limit' in paged
    ? filtered.slice(paged.offset, paged.offset + paged.limit)
    : filtered;
  return { visible, rounds, approvals };
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const database = app.container.resolve(databaseManagerToken);
  const service = app.container.resolve(approvalsServiceToken);
  const employees = app.container.resolve(employeeServiceToken);

  // 没有全局兜底：每个路由自己挂登录与授权中间件，授权动作在 handler 里逐条做。
  router.use('/approvals', auth.required(), authz.middleware());
  router.use('/approvals/*', auth.required(), authz.middleware());

  router.get(
    '/approvals/mine',
    describeRoute({
      tags: ['Approvals'],
      summary: 'List my approval requests',
      operationId: 'listMyApprovals',
      responses: {
        '200': listResponse(z.unknown()),
        ...errorResponses,
      },
    }),
    async (context, next) => {
      await authorizeApproval(context, 'submit');
      await next();
    },
    apiValidator('query', MineQuery),
    async (context) => {
      const decision = await authorizeApproval(context, 'submit');
      actorOf(context);
      const query = context.req.valid('query');
      const statuses: Record<string, readonly string[]> = {
        active: ['draft', 'submitted', 'processing', 'returned'],
        completed: ['approved', 'rejected', 'aborted'],
        all: [...statusesAll],
      };
      const scopeFilter: RepositoryFilter<ApprovalRow> = (filter) =>
        filter.or(
          [...statuses[query.scope]].map((status) =>
            filter.string('status').eq(status),
          ),
        );
      const repository = database
        .connection()
        .repository<ApprovalRow>('approvals')
        .withPolicy(policyOf(decision, 'approvals'));
      const rows = await repository.findMany({
        filter: scopeFilter,
        // 只回计数时不分页：总数要按权限裁剪后的全部行算，不是一页的行数。
        ...(query.countOnly
          ? {}
          : { limit: query.pageSize, offset: (query.page - 1) * query.pageSize }),
      });
      const withKeyword = (source: readonly Partial<ApprovalRow>[]): ApprovalRow[] =>
        (query.q
          ? source.filter((row) =>
              `${row.collectionName} ${row.dataKey} ${row.workflowKey}`
                .toLowerCase()
                .includes(query.q!.toLowerCase()),
            )
          : source) as ApprovalRow[];
      // 带策略的 findMany 给 Partial<ApprovalRow>；id 必有的行才继续往下取窄字段。
      const visible = withKeyword(rows);
      // total 必须与 countOnly 同一口径：分页时另跑一次不分页的全量查询，
      // 不能拿已经 limit/offset 过的本页行数当总数。
      const total = query.countOnly
        ? visible.length
        : withKeyword(await repository.findMany({ filter: scopeFilter })).length;
      // 只回计数：单据编号这些明细不再去取。
      if (query.countOnly) {
        return context.json({
          data: [],
          meta: { page: query.page, pageSize: query.pageSize, total },
        });
      }
      // 只补三个窄字段：金额与姓名来自最新一轮快照，单号由单据类型解析。
      // 退回重提会开新轮，历史轮次留痕 —— 取 round 最大的那一轮，不取第一条。
      const roundRows = visible.length === 0
        ? []
        : await database
            .connection()
            .repository<{ approvalId: string; round: number; snapshot: unknown }>('approvalRounds')
            .findMany({
              filter: (filter) =>
                filter.or(visible.map((row) => filter.string('approvalId').eq(row.id))),
            });
      const latestByApproval = new Map<string, { round: number; snapshot: unknown }>();
      for (const round of roundRows) {
        const approvalId = String(round.approvalId ?? '');
        const current = latestByApproval.get(approvalId);
        if (current === undefined || Number(round.round) > current.round) {
          latestByApproval.set(approvalId, {
            round: Number(round.round),
            snapshot: round.snapshot,
          });
        }
      }
      const docNos = await docNoByApprovalId(database, visible);
      // 申请人是审批单自身的 applicantId，不是业务单据快照里的经办人。一次批量取
      // 员工档案对应账号的姓名；查不到档案才回落到旧快照，不逐行查、不编造姓名。
      const applicantNames = await employees.displayByIds(
        [...new Set(visible.map((row) => row.applicantId))],
      );
      // 金额按财务读动作裁一次，与待办列表同一口径；姓名不受它裁。
      const canReadAmounts = await mayReadFinanceAmounts(context);
      return context.json({
        data: visible.map((row) => {
          const snapshot = latestByApproval.get(row.id)?.snapshot;
          return {
            id: row.id,
            status: row.status,
            currentRound: row.currentRound,
            workflowKey: row.workflowKey,
            collectionName: row.collectionName,
            dataKey: row.dataKey,
            docNo: docNos.get(row.id) ?? null,
            amount: canReadAmounts ? snapshotAmount(snapshot) : null,
            applicantName: applicantNames[row.applicantId]?.name ?? snapshotApplicantName(snapshot),
            lifecycleVersion: row.lifecycleVersion,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          };
        }),
        meta: { page: query.page, pageSize: query.pageSize, total },
      });
    },
  );

  router.get(
    '/approvals/tasks',
    describeRoute({
      tags: ['Approvals'],
      summary: 'List my approval tasks',
      operationId: 'listApprovalTasks',
      responses: { '200': listResponse(z.unknown()), ...errorResponses },
    }),
    async (context, next) => {
      await authorizeApproval(context, 'review');
      await next();
    },
    apiValidator('query', TasksQuery),
    async (context) => {
      const decision = await authorizeApproval(context, 'review');
      const query = context.req.valid('query');
      const policy = policyOf(decision, 'approvalRecords');
      const { visible, rounds, approvals } = await visibleTasks(
        database,
        policy,
        query.scope,
        // 只回计数时不分页：总数要按全部待办算，不是一页的行数。
        query.countOnly
          ? {}
          : { limit: query.pageSize, offset: (query.page - 1) * query.pageSize },
      );
      // total 必须与 countOnly 同一口径：分页时再跑一次不分页的全量查询，
      // 不能拿已经 limit/offset 过的本页行数当总数。
      const total = query.countOnly
        ? visible.length
        : (await visibleTasks(database, policy, query.scope, {})).visible.length;
      // 只回计数：单据编号这些明细不再去取。
      if (query.countOnly) {
        return context.json({
          data: [],
          meta: { page: query.page, pageSize: query.pageSize, total },
        });
      }
      const roundById = new Map(
        rounds.map((round) => [String(round.id ?? ''), round]),
      );
      const docNos = await docNoByApprovalId(database, approvals);
      const approvalById = new Map(
        approvals.map((approval) => [String(approval.id), approval]),
      );
      // 金额按财务读动作裁一次，不逐行问；姓名只回申请人/经办人的姓名。
      const canReadAmounts = await mayReadFinanceAmounts(context);
      return context.json({
        data: visible.map((row) => {
          const round = roundById.get(String(row.roundId ?? ''));
          const approvalId = round?.approvalId ?? '';
          const snapshot = round?.snapshot;
          return {
            id: row.id,
            approvalId,
            nodeKey: row.nodeKey,
            status: row.status,
            seq: row.seq,
            dueAt: row.dueAt ?? null,
            collectionName: approvalById.get(approvalId)?.collectionName ?? '',
            docNo: docNos.get(approvalId) ?? null,
            amount: canReadAmounts ? snapshotAmount(snapshot) : null,
            applicantName: snapshotApplicantName(snapshot),
          };
        }),
        meta: { page: query.page, pageSize: query.pageSize, total },
      });
    },
  );

  router.get(
    '/approvals/tasks/:id/candidates',
    describeRoute({
      tags: ['Approvals'],
      summary: 'Search candidates for one approval task',
      operationId: 'approvalTaskCandidates',
      responses: { '200': listResponse(z.unknown()), ...errorResponses },
    }),
    apiValidator('param', TaskIdParam),
    async (context, next) => {
      await authorizeApproval(context, 'review');
      await next();
    },
    apiValidator('query', CandidatesQuery),
    async (context) => {
      const decision = await authorizeApproval(context, 'review');
      const actor = actorOf(context);
      const { id } = context.req.valid('param');
      const query = context.req.valid('query');
      const task = await database
        .connection()
        .repository<RecordRow>('approvalRecords')
        .withPolicy(policyOf(decision, 'approvalRecords'))
        .findOne({ filter: { id } });
      // 别人调与任务不存在返回同一个 404，不能靠它探测编号是否存在。
      const ownTask = fullTask(task);
      if (!ownTask || ownTask.assigneeId !== actor.id) throw notFoundError('TASK');
      const round = await database
        .connection()
        .repository<{ id: string; approvalId: string; snapshot: unknown }>('approvalRounds')
        .findOne({ filter: { id: ownTask.roundId } });
      if (!round?.id || !round.approvalId) throw notFoundError('TASK');
      const approval = await database
        .connection()
        .repository<ApprovalRow>('approvals')
        .findOne({ filter: { id: round.approvalId } });
      const foundApproval = fullApproval(approval);
      if (!foundApproval) throw notFoundError('TASK');
      const result = await service.candidates(
        ownTask,
        foundApproval,
        query.type === 'delegate' ? 'delegate' : 'add',
        query.q,
        query.page,
        query.pageSize,
      );
      return context.json({
        data: result.rows,
        meta: { page: query.page, pageSize: query.pageSize, total: result.total },
      });
    },
  );

  router.get(
    '/approvals/:id',
    describeRoute({
      tags: ['Approvals'],
      summary: 'Get one approval request',
      operationId: 'getApproval',
      responses: { '200': dataResponse(z.unknown()), ...errorResponses },
    }),
    apiValidator('param', ApprovalIdParam),
    async (context) => {
      // 两个动作都在读内容之前授权；没有范围的人连审批单编号都读不到。
      const submitDecision = await optionalApprovalDecision(context, 'submit', 'approvals');
      const reviewDecision = await optionalApprovalDecision(context, 'review', 'approvalRecords');
      const assignDecision = await optionalApprovalDecision(context, 'assign', 'approvals');
      const actor = actorOf(context);
      const { id } = context.req.valid('param');
      let foundApproval: ApprovalRow | undefined;
      if (submitDecision) {
        const approval = await database
          .connection()
          .repository<ApprovalRow>('approvals')
          .withPolicy(policyOf(submitDecision, 'approvals'))
          .findOne({ filter: { id } });
        foundApproval = fullApproval(approval);
      }
      // 只持有 assign 的管理员也要能打开详情，才能看到并点击「指派」。
      if (!foundApproval && assignDecision) {
        const approval = await database
          .connection()
          .repository<ApprovalRow>('approvals')
          .withPolicy(policyOf(assignDecision, 'approvals'))
          .findOne({ filter: { id } });
        foundApproval = fullApproval(approval);
      }
      const reviewerTasks: RecordRow[] = [];
      // 双重身份也要取任务：available 是申请人动作与审批人动作的并集。
      if (reviewDecision) {
        // 先用 review 的「仅本人」范围取本人任务，再按轮次认领这张单；已处理的任务也算。
        const ownRecords = await database
          .connection()
          .repository<RecordRow>('approvalRecords')
          .withPolicy(policyOf(reviewDecision, 'approvalRecords'))
          .findMany({ filter: { assigneeId: actor.id } });
        if (ownRecords.length > 0) {
          const rounds = await database
            .connection()
            .repository<{ id: string; approvalId: string }>('approvalRounds')
            .findMany({
              filter: (filter) =>
                filter.or(
                  ownRecords.map((row) => filter.string('id').eq(String(row.roundId ?? ''))),
                ),
            });
          const ownRoundIds = new Set(
            rounds.filter((round) => round.approvalId === id).map((round) => String(round.id ?? '')),
          );
          if (ownRoundIds.size > 0) {
            for (const row of ownRecords) {
              const task = fullTask(row);
              if (task && ownRoundIds.has(task.roundId)) reviewerTasks.push(task);
            }
            const approval = await database
              .connection()
              .repository<ApprovalRow>('approvals')
              .findOne({ filter: { id } });
            foundApproval = fullApproval(approval);
          }
        }
      }
      if (!foundApproval) throw notFoundError('APPROVAL');
      const detail = await service.detail(foundApproval, actor, reviewerTasks);
      // SIMU-F17 复核：过了审批自己的授权才取明细；优先提交快照，旧审批才回落原单。
      // 不走请购单的行端点，也不看调用方有没有 purchaseRequests.view。
      const { lines: documentLines, source: documentLinesSource } =
        await documentLinesOf(database, foundApproval, detail.rounds);
      // 审批人只回姓名：详情里的记录不带姓名以外的用户资料，更没有邮箱、手机号。
      return context.json({
        data: {
          ...detail,
          documentLines,
          documentLinesSource,
          records: detail.records.map((record) => ({
            id: record.id,
            roundId: record.roundId,
            nodeKey: record.nodeKey,
            status: record.status,
            seq: record.seq,
            origin: record.origin ?? 'normal',
            assigneeName: (record as { assigneeName?: string | null }).assigneeName ?? null,
            comment: record.comment ?? null,
            actedAt: record.actedAt ?? null,
            prevRecordId: record.prevRecordId ?? null,
          })),
        },
      });
    },
  );

  router.post(
    '/approvals',
    describeRoute({
      tags: ['Approvals'],
      summary: 'Create an approval request',
      operationId: 'createApproval',
      responses: { '201': dataResponse(z.unknown()), ...errorResponses },
    }),
    async (context, next) => {
      await authorizeApproval(context, 'submit');
      await next();
    },
    apiValidator('json', CreateApprovalBody),
    async (context) => {
      const decision = await authorizeApproval(context, 'submit');
      requireOrigin(context);
      const actor = actorOf(context);
      const body = context.req.valid('json');
      const created = await service.create(
        {
          collectionName: body.collectionName,
          dataKey: body.dataKey,
          workflowKey: body.workflowKey,
          data: asBody(body.data),
          submit: body.submit,
        },
        actor,
        policyOf(decision, 'approvals'),
      );
      return context.json(
        {
          data: {
            id: created.id,
            status: created.status,
            currentRound: created.currentRound,
            lifecycleVersion: created.lifecycleVersion,
          },
        },
        201,
      );
    },
  );

  router.patch(
    '/approvals/:id',
    describeRoute({
      tags: ['Approvals'],
      summary: 'Update a draft or resubmit a returned approval',
      operationId: 'updateApproval',
      responses: { '200': dataResponse(z.unknown()), ...errorResponses },
    }),
    apiValidator('param', ApprovalIdParam),
    async (context, next) => {
      await authorizeApproval(context, 'submit');
      await next();
    },
    apiValidator('json', UpdateApprovalBody),
    async (context) => {
      const decision = await authorizeApproval(context, 'submit');
      requireOrigin(context);
      const actor = actorOf(context);
      const { id } = context.req.valid('param');
      const body = context.req.valid('json');
      const approval = await database
        .connection()
        .repository<ApprovalRow>('approvals')
        .withPolicy(policyOf(decision, 'approvals'))
        .findOne({ filter: { id } });
      const found = fullApproval(approval);
      if (!found) throw notFoundError('APPROVAL');
      const updated = await service.update(found, {
        data: body.data === undefined ? undefined : asBody(body.data),
        submit: body.submit,
      }, actor);
      return context.json({ data: viewOf(updated) });
    },
  );

  for (const action of ['withdraw', 'abort'] as const) {
    router.post(
      `/approvals/:id/${action}`,
      describeRoute({
        tags: ['Approvals'],
        summary: `${action} an approval request`,
        operationId: `${action}Approval`,
        responses: { '200': dataResponse(z.unknown()), ...errorResponses },
      }),
      apiValidator('param', ApprovalIdParam),
      async (context, next) => {
        await authorizeApproval(context, 'submit');
        await next();
      },
      apiValidator('json', VoidReasonBody),
      async (context) => {
        const decision = await authorizeApproval(context, 'submit');
        requireOrigin(context);
        const actor = actorOf(context);
        const { id } = context.req.valid('param');
        const approval = await database
          .connection()
          .repository<ApprovalRow>('approvals')
          .withPolicy(policyOf(decision, 'approvals'))
          .findOne({ filter: { id } });
        const found = fullApproval(approval);
        if (!found) throw notFoundError('APPROVAL');
        const reason = context.req.valid('json').reason;
        const changed = action === 'withdraw'
          ? await service.withdraw(found, actor, { reason })
          : await service.abort(found, actor, reason);
        return context.json({ data: viewOf(changed) });
      },
    );
  }

  // R-017 指派片：管理员动作，先授权再读内容；原因由 schema 校验，缺了 400。
  router.post(
    '/approvals/:id/assign',
    describeRoute({
      tags: ['Approvals'],
      summary: 'Assign the current round to another approver',
      operationId: 'assignApproval',
      responses: { '200': dataResponse(z.unknown()), ...errorResponses },
    }),
    apiValidator('param', ApprovalIdParam),
    authorizeFirst('assign'),
    apiValidator('json', AssignBody),
    async (context) => {
      const decision = await authorizeApproval(context, 'assign');
      requireOrigin(context);
      const actor = actorOf(context);
      const { id } = context.req.valid('param');
      const body = context.req.valid('json');
      const approval = await database
        .connection()
        .repository<ApprovalRow>('approvals')
        .withPolicy(policyOf(decision, 'approvals'))
        .findOne({ filter: { id } });
      const found = fullApproval(approval);
      if (!found) throw notFoundError('APPROVAL');
      const changed = await service.assign(found, body.toUserId, body.reason, actor);
      return context.json({ data: viewOf(changed) });
    },
  );

  const decisions = [
    { path: 'approve', schema: DecideBody, action: 'approve' },
    { path: 'reject', schema: DecideBody, action: 'reject' },
    { path: 'return', schema: ReturnBody, action: 'return' },
  ] as const;
  for (const entry of decisions) {
    router.post(
      `/approvals/tasks/:id/${entry.path}`,
      describeRoute({
        tags: ['Approvals'],
        summary: `${entry.path} an approval task`,
        operationId: `${entry.action}ApprovalTask`,
        responses: { '200': dataResponse(z.unknown()), ...errorResponses },
      }),
      apiValidator('param', TaskIdParam),
      async (context, next) => {
        await authorizeApproval(context, 'review');
        await next();
      },
      apiValidator('json', entry.schema),
      async (context) => {
        const decision = await authorizeApproval(context, 'review');
        requireOrigin(context);
        const actor = actorOf(context);
        const { id } = context.req.valid('param');
        const body = context.req.valid('json') as {
          comment?: string;
          data?: Record<string, unknown>;
          returnToNodeKey?: string;
        };
        const task = await database
          .connection()
          .repository<RecordRow>('approvalRecords')
          .withPolicy(policyOf(decision, 'approvalRecords'))
          .findOne({ filter: { id } });
        const ownTask = fullTask(task);
        if (!ownTask || ownTask.assigneeId !== actor.id) throw notFoundError('TASK');
        const round = await database
          .connection()
          .repository<{ id: string; approvalId: string }>('approvalRounds')
          .findOne({ filter: { id: ownTask.roundId } });
        if (!round?.id || !round.approvalId) throw notFoundError('TASK');
        const approval = await database
          .connection()
          .repository<ApprovalRow>('approvals')
          .findOne({ filter: { id: round.approvalId } });
        const found = fullApproval(approval);
        if (!found) throw notFoundError('TASK');
        const changed = await service.act(
          ownTask,
          found,
          entry.action,
          {
            comment: body.comment,
            data: body.data,
            returnToNodeKey: body.returnToNodeKey,
          },
          actor,
        );
        return context.json({ data: viewOf(changed) });
      },
    );
  }

  for (const entry of [
    { path: 'delegate', schema: DelegateBody, action: 'delegate' },
    { path: 'add-sign', schema: AddSignBody, action: 'addSign' },
  ] as const) {
    router.post(
      `/approvals/tasks/:id/${entry.path}`,
      describeRoute({
        tags: ['Approvals'],
        summary: `${entry.path} an approval task`,
        operationId: `${entry.action}ApprovalTask`,
        responses: { '200': dataResponse(z.unknown()), ...errorResponses },
      }),
      apiValidator('param', TaskIdParam),
      async (context, next) => {
        await authorizeApproval(context, 'review');
        await next();
      },
      apiValidator('json', entry.schema),
      async (context) => {
        const decision = await authorizeApproval(context, 'review');
        requireOrigin(context);
        const actor = actorOf(context);
        const { id } = context.req.valid('param');
        const body = context.req.valid('json') as {
          toUserId?: string;
          userIds?: readonly string[];
          comment?: string;
          position?: 'before' | 'after';
        };
        const task = await database
          .connection()
          .repository<RecordRow>('approvalRecords')
          .withPolicy(policyOf(decision, 'approvalRecords'))
          .findOne({ filter: { id } });
        const ownTask = fullTask(task);
        if (!ownTask || ownTask.assigneeId !== actor.id) throw notFoundError('TASK');
        const round = await database
          .connection()
          .repository<{ id: string; approvalId: string; snapshot: unknown }>('approvalRounds')
          .findOne({ filter: { id: ownTask.roundId } });
        if (!round?.id || !round.approvalId) throw notFoundError('TASK');
        const approval = await database
          .connection()
          .repository<ApprovalRow>('approvals')
          .findOne({ filter: { id: round.approvalId } });
        const foundApproval = fullApproval(approval);
        if (!foundApproval) throw notFoundError('TASK');
        const changed = await service.act(ownTask, foundApproval, entry.action, {
          comment: body.comment,
          toUserId: body.toUserId,
          userIds: body.userIds,
          position: body.position,
        }, actor).catch((error: unknown) => localizeCandidateInactive(error, context));
        return context.json({ data: viewOf(changed) });
      },
    );
  }

  return new Hono().route('/', router);
});

const statusesAll = ['draft', 'submitted', 'processing', 'returned', 'approved', 'rejected', 'aborted'] as const;

function viewOf(row: ApprovalRow) {
  return {
    id: row.id,
    status: row.status,
    currentRound: row.currentRound,
    lifecycleVersion: row.lifecycleVersion,
  };
}
