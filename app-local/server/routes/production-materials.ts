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
  getRequestId,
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

import {
  productionMaterialsToken,
  ProductionMaterialRuleError,
  type CreateIssueInput,
  type CreateReturnInput,
  type PageQuery,
  type ProductionMaterialRuleCode,
  type ReceivableQuery,
  type UpdateIssueInput,
} from '../providers/production-materials.js';
import {
  CreateIssueBody,
  CreateReturnBody,
  DocListQuery,
  ReceivableQuery as ReceivableQuerySchema,
  UpdateIssueBody,
} from './production-material-schemas.js';
import { VoidReasonBody } from './schemas.js';

type ContextOf = Context<AuthEnv & AuthorizationEnv>;
type Decision = AuthorizationDecision<CompositeResourceConditions>;

const RULE_STATUS: Readonly<
  Record<ProductionMaterialRuleCode, { status: ApiErrorStatus; httpStatus?: 422 }>
> = {
  'not-found': { status: 'NOT_FOUND' },
  'work-order-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'warehouse-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'qty-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'not-draft': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'issue-required': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'issue-mismatch': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'return-exceed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'bom-not-effective': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'bom-failed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'receipt-no-good': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'receipt-exceed-good': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
};
const RULE_REASON: Readonly<Record<ProductionMaterialRuleCode, string>> = {
  'not-found': 'ISSUE_NOT_FOUND',
  'work-order-invalid': 'ISSUE_WORK_ORDER_INVALID',
  'warehouse-invalid': 'ISSUE_WAREHOUSE_INVALID',
  'qty-invalid': 'ISSUE_QTY_INVALID',
  'not-draft': 'ISSUE_NOT_DRAFT',
  'issue-required': 'RETURN_ISSUE_REQUIRED',
  'issue-mismatch': 'RETURN_ISSUE_MISMATCH',
  'return-exceed': 'RETURN_EXCEED_ISSUED',
  'bom-not-effective': 'ISSUE_BOM_NOT_EFFECTIVE',
  'bom-failed': 'ISSUE_BOM_NOT_EFFECTIVE',
  'receipt-no-good': 'RECEIPT_NO_GOOD',
  'receipt-exceed-good': 'RECEIPT_EXCEED_GOOD',
};

function apiError(error: unknown, translate: Translator, locale: string): ApiError {
  if (!(error instanceof ProductionMaterialRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: RULE_REASON[error.code],
    domain: 'productionMaterials',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`productionMaterials.errors.${error.code}`, {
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

/** handler 第一行先授权，再读请求内容；一次请求只授权一次。 */
async function authorize(
  context: ContextOf,
  resource: 'productionIssues' | 'materialReturns' | 'workOrders',
  action: string,
): Promise<Decision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: resource },
    action,
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
  return decision;
}

function actorOf(context: ContextOf): string {
  const session = context.get('auth');
  if (session === null || session.user.id === undefined || session.user.id === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'productionMaterials',
      message: 'An authenticated user is required.',
    });
  }
  return String(session.user.id);
}

/** R-079：操作人来自会话；请求标识优先用幂等键，缺失由服务层生成一个。 */
function operationOf(context: ContextOf): {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
} {
  const actorId = actorOf(context);
  const session = context.get('auth');
  return {
    actor: { actorId, actorName: String(session?.user.name ?? actorId) },
    // 有幂等键就用它；否则用框架的 x-request-id / 生成标识，同一次请求共用。
    requestId: context.req.header('Idempotency-Key') ?? getRequestId(context),
  };
}

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});
const paged = objectResponse(
  z.object({
    items: z.array(z.object({ id: z.string() }).passthrough()),
    total: z.number(), page: z.number(), pageSize: z.number(),
  }),
  'One page of production documents.',
);
const unprocessable = objectResponse(
  z.object({ error: z.object({ reason: z.string(), message: z.string() }) }),
  'The request violates a production material rule (422).',
);

/**
 * R-020 复刻波 3：领料单五端点、退料单五端点与可入库工单窄读。
 * 没有 DELETE；已过账不能再改草稿，作废领料单走冲回。
 */
export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const service = app.container.resolve(productionMaterialsToken);

  for (const base of [
    '/production-issues', '/production-issues/*',
    '/material-returns', '/material-returns/*',
    '/work-orders/receivable-options',
  ]) {
    router.use(base, auth.required(), authz.middleware());
  }

  router.get(
    '/production-issues',
    describeRoute({
      tags: ['Production materials'], summary: 'List issue documents without lines',
      operationId: 'listProductionIssues',
      responses: {
        '200': paged, '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'productionIssues', 'view');
      await next();
    },
    apiValidator('query', DocListQuery),
    async (context) => {
      await authorize(context, 'productionIssues', 'view');
      const query = context.req.valid('query') as PageQuery;
      const result = await withMappedErrors(context, () => service.listIssues(query));
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/production-issues/:id',
    describeRoute({
      tags: ['Production materials'], summary: 'Read one issue document with lines',
      operationId: 'getProductionIssue',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The issue document'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'productionIssues', 'view');
      const row = await withMappedErrors(context, () =>
        service.detailIssue(context.req.param('id')));
      return context.json(row);
    },
  );

  router.post(
    '/production-issues',
    describeRoute({
      tags: ['Production materials'], summary: 'Create a draft issue document',
      operationId: 'createProductionIssue',
      responses: {
        '201': objectResponse(z.object({ id: z.string() }).passthrough(), 'The created issue'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'productionIssues', 'create');
      await next();
    },
    apiValidator('json', CreateIssueBody),
    async (context) => {
      await authorize(context, 'productionIssues', 'create');
      const row = await withMappedErrors(context, () =>
        service.createIssue(context.req.valid('json') as CreateIssueInput, actorOf(context), operationOf(context)));
      return context.json(row, 201);
    },
  );

  router.patch(
    '/production-issues/:id',
    describeRoute({
      tags: ['Production materials'], summary: 'Update a draft issue document and recheck the work order and warehouse',
      operationId: 'updateProductionIssue',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The updated issue'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '404': apiErrorResponse(404),
        '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'productionIssues', 'update');
      await next();
    },
    apiValidator('json', UpdateIssueBody),
    async (context) => {
      await authorize(context, 'productionIssues', 'update');
      const row = await withMappedErrors(context, () =>
        service.updateIssue(context.req.param('id'), context.req.valid('json') as UpdateIssueInput, operationOf(context)));
      return context.json(row);
    },
  );

  router.post(
    '/production-issues/:id/post',
    describeRoute({
      tags: ['Production materials'], summary: 'Post an issue document into an internal-use stock document',
      operationId: 'postProductionIssue',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The posted issue'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'productionIssues', 'post');
      const row = await withMappedErrors(context, () =>
        service.postIssue(context.req.param('id'), actorOf(context), undefined, operationOf(context)));
      return context.json(row);
    },
  );

  router.post(
    '/production-issues/:id/void',
    describeRoute({
      tags: ['Production materials'], summary: 'Void an issue; a draft releases occupancy, a posted one reverses stock',
      operationId: 'voidProductionIssue',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The void issue'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'productionIssues', 'void');
      await next();
    },
    apiValidator('json', VoidReasonBody),
    async (context) => {
      await authorize(context, 'productionIssues', 'void');
      const row = await withMappedErrors(context, () =>
        service.voidIssue(context.req.param('id'), actorOf(context), operationOf(context), context.req.valid('json').reason));
      return context.json(row);
    },
  );

  router.get(
    '/material-returns',
    describeRoute({
      tags: ['Production materials'], summary: 'List material return documents without lines',
      operationId: 'listMaterialReturns',
      responses: {
        '200': paged, '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'materialReturns', 'view');
      await next();
    },
    apiValidator('query', DocListQuery),
    async (context) => {
      await authorize(context, 'materialReturns', 'view');
      const query = context.req.valid('query') as PageQuery;
      const result = await withMappedErrors(context, () => service.listReturns(query));
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/material-returns/:id',
    describeRoute({
      tags: ['Production materials'], summary: 'Read one material return document with lines',
      operationId: 'getMaterialReturn',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The return document'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'materialReturns', 'view');
      const row = await withMappedErrors(context, () =>
        service.detailReturn(context.req.param('id')));
      return context.json(row);
    },
  );

  router.post(
    '/material-returns',
    describeRoute({
      tags: ['Production materials'], summary: 'Create a draft material return document',
      description: 'Every line must point at an existing production issue line of the same work order and stay within its unreturned balance.',
      operationId: 'createMaterialReturn',
      responses: {
        '201': objectResponse(z.object({ id: z.string() }).passthrough(), 'The created return'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'materialReturns', 'create');
      await next();
    },
    apiValidator('json', CreateReturnBody),
    async (context) => {
      await authorize(context, 'materialReturns', 'create');
      const row = await withMappedErrors(context, () =>
        service.createReturn(context.req.valid('json') as CreateReturnInput, actorOf(context), operationOf(context)));
      return context.json(row, 201);
    },
  );

  router.post(
    '/material-returns/:id/post',
    describeRoute({
      tags: ['Production materials'], summary: 'Post a material return into an other-in stock document',
      operationId: 'postMaterialReturn',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The posted return'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'materialReturns', 'post');
      const row = await withMappedErrors(context, () =>
        service.postReturn(context.req.param('id'), actorOf(context), undefined, operationOf(context)));
      return context.json(row);
    },
  );

  router.post(
    '/material-returns/:id/void',
    describeRoute({
      tags: ['Production materials'], summary: 'Void a draft material return',
      operationId: 'voidMaterialReturn',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The void return'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'materialReturns', 'void');
      await next();
    },
    apiValidator('json', VoidReasonBody),
    async (context) => {
      await authorize(context, 'materialReturns', 'void');
      const row = await withMappedErrors(context, () =>
        service.voidReturn(context.req.param('id'), actorOf(context), operationOf(context), context.req.valid('json').reason));
      return context.json(row);
    },
  );

  router.get(
    '/work-orders/receivable-options',
    describeRoute({
      tags: ['Production materials'], summary: 'Narrow receipt options: doc number, product summary and receivable good qty',
      operationId: 'listReceivableWorkOrderOptions',
      responses: {
        '200': paged, '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'workOrders', 'receiptView');
      await next();
    },
    apiValidator('query', ReceivableQuerySchema),
    async (context) => {
      await authorize(context, 'workOrders', 'receiptView');
      const query = context.req.valid('query') as ReceivableQuery;
      const result = await withMappedErrors(context, () =>
        service.receivableOptions(query));
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  return new Hono().route('/', router);
});
