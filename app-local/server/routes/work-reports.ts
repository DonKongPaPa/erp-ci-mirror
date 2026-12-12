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
  ApiError,
  apiErrorResponse,
  apiValidator,
  defineApiRoutes,
  describeRoute,
  resolver,
  type ApiErrorStatus,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import {
  getRequestLocale,
  getRequestTranslator,
  type Translator,
} from '@nocobase/i18n/server';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { ProductUnitRuleError, type ProductUnitRuleCode } from '../providers/product-units.js';
import {
  workReportsToken,
  WorkReportRuleError,
  type ReportActor,
  type WorkReportQuery,
  type WorkReportRuleCode,
} from '../providers/work-reports.js';
import { operationLogCallOf } from '../helpers/operation-log-call.js';

type ContextOf = Context<AuthEnv & AuthorizationEnv>;
type Decision = AuthorizationDecision<CompositeResourceConditions>;

const RULE_STATUS: Readonly<
  Record<WorkReportRuleCode, { status: ApiErrorStatus; httpStatus?: 422 }>
> = {
  'not-found': { status: 'NOT_FOUND' },
  'qty-invalid': { status: 'INVALID_ARGUMENT', httpStatus: 422 },
  'exceed-plan': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'not-draft': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'defect-required': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'defect-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'invalid-input': { status: 'INVALID_ARGUMENT' },
  'state-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'employee-mismatch': { status: 'INVALID_ARGUMENT', httpStatus: 422 },
};
const RULE_REASON: Readonly<Record<WorkReportRuleCode, string>> = {
  'not-found': 'REPORT_NOT_FOUND',
  'qty-invalid': 'REPORT_QTY_INVALID',
  'exceed-plan': 'REPORT_EXCEED_PLAN',
  'not-draft': 'REPORT_NOT_DRAFT',
  'defect-required': 'REPORT_DEFECT_REQUIRED',
  'defect-invalid': 'REPORT_DEFECT_INVALID',
  'invalid-input': 'REPORT_INVALID_INPUT',
  'state-invalid': 'WO_STATE_INVALID',
  'employee-mismatch': 'REPORT_EMPLOYEE_MISMATCH',
};

/** R-092：扫码挂接的规则码沿用产品码端点的原因名，客户端按 reason 分流。 */
const UNIT_RULE_REASON: Readonly<Record<ProductUnitRuleCode, string>> = {
  'not-found': 'UNIT_NOT_FOUND',
  'state-invalid': 'UNIT_STATE_INVALID',
  'exceed-plan': 'UNIT_EXCEED_PLAN',
  'code-duplicate': 'UNIT_CODE_DUPLICATE',
  'work-order-mismatch': 'UNIT_WORK_ORDER_MISMATCH',
  'already-received': 'UNIT_ALREADY_RECEIVED',
  'qty-mismatch': 'UNIT_QTY_MISMATCH',
  'receipt-exceed-good': 'RECEIPT_EXCEED_GOOD',
  'invalid-input': 'UNIT_INVALID_INPUT',
};

function apiError(
  error: unknown,
  translate: Translator,
  locale: string,
): ApiError {
  if (error instanceof ProductUnitRuleError) {
    return new ApiError({
      status: error.code === 'not-found' ? 'NOT_FOUND' : 'FAILED_PRECONDITION',
      reason: UNIT_RULE_REASON[error.code],
      domain: 'productUnits',
      message: error.message,
      metadata: error.detail === undefined ? undefined : { reason: error.detail },
      ...(error.code === 'not-found' ? {} : { httpStatus: 422 as const }),
      cause: error,
    });
  }
  if (!(error instanceof WorkReportRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: RULE_REASON[error.code],
    domain: 'workReports',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`workReports.errors.${error.code}`, {
        defaultValue: error.message,
      }),
    },
    metadata: error.detail === undefined ? undefined : { reason: error.detail },
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

const withMappedErrors = async <T>(
  context: ContextOf,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw apiError(error, getRequestTranslator(context), getRequestLocale(context) ?? 'zh-CN');
  }
};

/** handler 第一行先授权，再读请求内容。 */
async function authorize(context: ContextOf, action: 'view' | 'create' | 'post'): Promise<Decision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'workReports' },
    action,
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
  return decision;
}

/** 报工人身份只从会话取：root（不受限权限集指派人）才允许替别人报工。 */
async function reportActorOf(context: ContextOf): Promise<ReportActor> {
  const session = context.get('auth');
  if (session === null || session.user.id === undefined || session.user.id === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'workReports',
      message: 'An authenticated user is required.',
    });
  }
  const employeeUserId = String(session.user.id);
  const unrestricted = (await context.get('authz').snapshot()).unrestricted;
  return { actorId: employeeUserId, employeeUserId, mayReportForOthers: unrestricted };
}

const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const dateTime = z.string().min(1).max(40);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

export const WorkReportListQuery = z.object({
  workOrderId: z.string().min(1).max(64).optional(),
  shiftId: z.string().min(1).max(32).optional(),
  employeeUserId: z.string().min(1).max(64).optional(),
  from: date.optional(),
  to: date.optional(),
  page,
  pageSize,
});
/** 数量在这里只解形成数字，正负由服务层判 422 REPORT_QTY_INVALID。 */
export const CreateWorkReportBody = z.object({
  // 质检状态不接受手工写入：即使带了也由服务层忽略。
  workCenterId: z.string().max(64).nullable().optional(),
  equipment: z.string().max(64).nullable().optional(),
  // RS-MFG-013：备注可空，长度与库里的 string(500) 一致。
  note: z.string().max(500).nullable().optional(),
  workOrderOperationId: z.string().min(1).max(64),
  shiftId: z.string().min(1).max(32),
  employeeUserId: z.string().min(1).max(64).optional(),
  goodQty: z.number(),
  badQty: z.number(),
  defectItemId: z.string().max(64).nullable().optional(),
  simultaneousComplete: z.boolean().optional(),
  reportedAt: dateTime.optional(),
  /** R-092：扫码定位带进来的单台码；草稿不回写码状态。 */
  productUnitCode: z.string().min(1).max(64).nullable().optional(),
  status: z.enum(['draft', 'posted']).optional(),
});
export const UpdateWorkReportBody = CreateWorkReportBody.omit({
  workOrderOperationId: true, status: true,
}).partial().passthrough();

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});
const unprocessable = objectResponse(
  z.object({ error: z.object({ reason: z.string(), message: z.string() }) }),
  'The request violates a work-report rule (422).',
);
const reportSchema = z.object({ id: z.string() }).passthrough();
const paged = objectResponse(
  z.object({
    items: z.array(reportSchema), total: z.number(), page: z.number(), pageSize: z.number(),
  }),
  'One page of work reports with server-computed goodRate.',
);

/**
 * R-023 W3-4：报工列表、建草稿/改草稿、过账。没有 DELETE，也没有改已过账报工的端点。
 * status=posted 的建单要同时持有 workReports.post；普通建单只查 create。
 */
export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const reports = app.container.resolve(workReportsToken);

  for (const base of ['/work-reports', '/work-reports/*']) {
    router.use(base, auth.required(), authz.middleware());
  }

  router.get(
    '/work-reports',
    describeRoute({
      tags: ['MES work reports'],
      summary: 'List work reports with the server-computed goodRate',
      operationId: 'listWorkReports',
      responses: {
        '200': paged, '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'view');
      await next();
    },
    apiValidator('query', WorkReportListQuery),
    async (context) => {
      await authorize(context, 'view');
      const query = context.req.valid('query') as WorkReportQuery;
      const result = await withMappedErrors(context, () => reports.list(query));
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  // 设计端点表未列出详情，但验收 9/10 要求「过账后详情只读」与「详情里拿不到工价」；
  // 补这一条只读端点，动作仍是 workReports.view，不增加任何写能力。
  router.get(
    '/work-reports/:id',
    describeRoute({
      tags: ['MES work reports'],
      summary: 'Read one work report (read-only, no price columns)',
      operationId: 'getWorkReport',
      responses: {
        '200': objectResponse(reportSchema, 'The work report'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'view');
      const row = await withMappedErrors(context, () =>
        reports.detail(String(context.req.param('id'))));
      return context.json(row);
    },
  );

  router.post(
    '/work-reports',
    describeRoute({
      tags: ['MES work reports'],
      summary: 'Create a work report draft (or post it in the same call with status=posted)',
      description:
        'Requires workReports.create; status=posted additionally requires workReports.post. Good quantity never exceeds the operation plan; bad quantity does not take up the plan but needs an active defect item.',
      operationId: 'createWorkReport',
      responses: {
        '201': objectResponse(reportSchema, 'The created work report'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'create');
      await next();
    },
    apiValidator('json', CreateWorkReportBody),
    async (context) => {
      await authorize(context, 'create');
      const body = context.req.valid('json');
      const postNow = body.status === 'posted';
      if (postNow) await authorize(context, 'post');
      const actor = await reportActorOf(context);
      const row = await withMappedErrors(context, () =>
        reports.create(body as never, actor, postNow, operationLogCallOf(context)));
      return context.json(row, 201);
    },
  );

  router.patch(
    '/work-reports/:id',
    describeRoute({
      tags: ['MES work reports'],
      summary: 'Update a work report draft, rechecking the latest accumulated good quantity',
      operationId: 'updateWorkReport',
      responses: {
        '200': objectResponse(reportSchema, 'The updated work report'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '404': apiErrorResponse(404),
        '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'create');
      await next();
    },
    apiValidator('json', UpdateWorkReportBody),
    async (context) => {
      await authorize(context, 'create');
      const actor = await reportActorOf(context);
      const row = await withMappedErrors(context, () =>
        reports.update(
          context.req.param('id'), context.req.valid('json') as never, actor, operationLogCallOf(context)));
      return context.json(row);
    },
  );

  router.post(
    '/work-reports/:id/post',
    describeRoute({
      tags: ['MES work reports'],
      summary: 'Post a work report, writing the accumulated quantities back to the operation',
      description: 'Irreversible: no delete route and no endpoint to change quantities after posting.',
      operationId: 'postWorkReport',
      responses: {
        '200': objectResponse(reportSchema, 'The posted work report'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'post');
      const row = await withMappedErrors(context, () =>
        reports.post(String(context.req.param('id')), operationLogCallOf(context)));
      return context.json(row);
    },
  );

  return new Hono().route('/', router);
});
