import { authenticationToken, type AuthEnv } from '@nocobase/app-plugin-authentication';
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
import { Hono, type Context } from 'hono';
import { getRequestLocale, getRequestTranslator } from '@nocobase/i18n/server';
import { z } from 'zod';

import {
  CreateFlowStageBody,
  CreateTargetBody,
  FlowStageIdParam,
  FlowStageListQuery,
  FlowStageListSchema,
  ProgressListSchema,
  ProgressQuery,
  TargetIdParam,
  TargetListQuery,
  TargetPageSchema,
  UpdateFlowStageBody,
  UpdateTargetBody,
} from './sales-goals-schemas.js';
import {
  MAX_FLOW_STAGES,
  SalesGoalRuleError,
  salesGoalServiceToken,
  type SalesGoalRuleCode,
  type SalesGoalService,
  type Viewer,
} from '../providers/sales-goals.js';

/**
 * R-086 第 8 条：销售流程设置与员工目标管理七个端点。
 * 先授权、后参数校验、后读内容；没有 DELETE 路由（阶段停用走 status）。
 * 员工目标 sales / dept_manager 只看自己，root 用 viewAll 看全部；
 * 金额列（targetAmount / actualAmount）只有持 salesOrders.viewPrice 才出现。
 */
type GoalContext = Context<AuthEnv & AuthorizationEnv>;
type Decision = AuthorizationDecision<CompositeResourceConditions>;

const STAGES = { type: 'composite', id: 'salesFlowStages' } as const;
const TARGETS = { type: 'composite', id: 'salesTargets' } as const;

const RULE_STATUS: Readonly<
  Record<SalesGoalRuleCode, { readonly status: ApiErrorStatus; readonly httpStatus?: 403 | 422 }>
> = {
  invalid: { status: 'INVALID_ARGUMENT', httpStatus: 422 },
  'not-found': { status: 'NOT_FOUND' },
  'scope-forbidden': { status: 'PERMISSION_DENIED', httpStatus: 403 },
  'stage-limit': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'stage-duplicated': { status: 'ALREADY_EXISTS', httpStatus: 422 },
  'stage-inactive': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'target-duplicated': { status: 'ALREADY_EXISTS', httpStatus: 422 },
  'period-invalid': { status: 'INVALID_ARGUMENT', httpStatus: 422 },
};

const REASONS: Readonly<Record<SalesGoalRuleCode, string>> = {
  invalid: 'SALES_GOAL_INVALID',
  'not-found': 'SALES_GOAL_NOT_FOUND',
  'scope-forbidden': 'SALES_TARGET_SCOPE_FORBIDDEN',
  'stage-limit': 'SALES_FLOW_STAGE_LIMIT',
  'stage-duplicated': 'SALES_FLOW_STAGE_DUPLICATED',
  'stage-inactive': 'SALES_FLOW_STAGE_INACTIVE',
  'target-duplicated': 'SALES_TARGET_PERIOD_DUPLICATED',
  'period-invalid': 'SALES_TARGET_PERIOD_INVALID',
};

const objectResponse = (
  schema: Parameters<typeof resolver>[0],
  description: string,
) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

const errors = {
  '400': apiErrorResponse(400),
  '401': apiErrorResponse(401),
  '403': apiErrorResponse(403),
  '404': apiErrorResponse(404),
  '422': {
    description: 'The request violates a sales-goal rule (422).',
    content: {
      'application/json': {
        schema: resolver(z.object({ error: z.object({ reason: z.string() }) })),
      },
    },
  },
  '500': apiErrorResponse(500),
} as const;

function apiError(
  status: ApiErrorStatus,
  reason: string,
  message: string,
  httpStatus?: 403 | 422,
): ApiError {
  return new ApiError({
    status,
    reason,
    domain: 'salesGoals',
    message,
    ...(httpStatus === undefined ? {} : { httpStatus }),
  });
}

function ruleError(error: SalesGoalRuleError, context?: GoalContext): ApiError {
  const rule = RULE_STATUS[error.code];
  const reason = REASONS[error.code];
  const message = `${reason}${error.detail === undefined ? '' : `: ${error.detail}`}`;
  // 新码按请求语言回文案；其余规则码维持原有 reason 文案，不在这一片扩大改动面。
  if (error.code === 'scope-forbidden' && context !== undefined) {
    return new ApiError({
      status: rule.status,
      reason,
      domain: 'salesGoals',
      message,
      localizedMessage: {
        locale: getRequestLocale(context) ?? 'zh-CN',
        message: getRequestTranslator(context)('salesGoals.errors.scopeForbidden', {
          defaultValue: message,
        }),
      },
      ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
      cause: error,
    });
  }
  return apiError(rule.status, reason, message, rule.httpStatus);
}

async function decide(
  context: GoalContext,
  resource: typeof STAGES | typeof TARGETS,
  action: 'view' | 'create' | 'update' | 'viewAll',
): Promise<Decision> {
  return await context.get('authz').authorize({ resource, action });
}

async function requireAction(
  context: GoalContext,
  resource: typeof STAGES | typeof TARGETS,
  action: 'view' | 'create' | 'update' | 'viewAll',
): Promise<void> {
  const decision = await decide(context, resource, action);
  if (decision.effect === 'deny') {
    throw new AuthorizationDeniedError(decision);
  }
}

/** root 天然持 viewAll；sales / dept_manager 没有这条动作，只看自己。 */
async function viewer(context: GoalContext): Promise<Viewer> {
  const session = context.get('auth');
  const userId = session?.user?.id === undefined ? '' : String(session.user.id);
  if (userId === '') {
    throw apiError('UNAUTHENTICATED', 'AUTHENTICATION_REQUIRED', 'An authenticated user is required.');
  }
  const all = (await decide(context, TARGETS, 'viewAll')).effect !== 'deny';
  return { userId, all };
}

async function withPrice(context: GoalContext): Promise<boolean> {
  return (await context.get('authz').authorize({
    resource: { type: 'composite', id: 'salesOrders' },
    action: 'viewPrice',
  })).effect !== 'deny';
}

/** #485：带请求体 / 查询串的端点，授权中间件排在参数校验之前。 */
const authorizeFirst = (
  resource: typeof STAGES | typeof TARGETS,
  action: 'view' | 'create' | 'update' | 'viewAll',
) => async (context: GoalContext, next: () => Promise<void>): Promise<void> => {
  await requireAction(context, resource, action);
  await next();
};

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const service: SalesGoalService = app.container.resolve(salesGoalServiceToken);

  for (const base of [
    '/sales-flow-stages',
    '/sales-flow-stages/*',
    '/sales-targets',
    '/sales-targets/*',
  ]) {
    router.use(base, auth.required(), authz.middleware());
  }

  router.get(
    '/sales-flow-stages',
    describeRoute({
      tags: ['Sales goals'],
      summary: 'List sales flow stages',
      operationId: 'listSalesFlowStages',
      responses: {
        '200': objectResponse(FlowStageListSchema, 'Ordered stages'),
        ...errors,
      },
    }),
    authorizeFirst(STAGES, 'view'),
    apiValidator('query', FlowStageListQuery),
    async (context) => {
      const query = context.req.valid('query');
      try {
        return context.json({
          items: await service.listStages(query.status),
        });
      } catch (error) {
        if (error instanceof SalesGoalRuleError) throw ruleError(error);
        throw error;
      }
    },
  );

  router.post(
    '/sales-flow-stages',
    describeRoute({
      tags: ['Sales goals'],
      summary: `Create a sales flow stage (at most ${MAX_FLOW_STAGES})`,
      operationId: 'createSalesFlowStage',
      responses: {
        '201': objectResponse(FlowStageListSchema.shape.items.element, 'The created stage'),
        ...errors,
      },
    }),
    authorizeFirst(STAGES, 'create'),
    apiValidator('json', CreateFlowStageBody),
    async (context) => {
      try {
        const created = await service.createStage(context.req.valid('json'));
        return context.json(created, 201);
      } catch (error) {
        if (error instanceof SalesGoalRuleError) throw ruleError(error);
        throw error;
      }
    },
  );

  router.patch(
    '/sales-flow-stages/:id',
    describeRoute({
      tags: ['Sales goals'],
      summary: 'Update a sales flow stage (disable with status, never delete)',
      operationId: 'updateSalesFlowStage',
      responses: {
        '200': objectResponse(FlowStageListSchema.shape.items.element, 'The updated stage'),
        ...errors,
      },
    }),
    apiValidator('param', FlowStageIdParam),
    authorizeFirst(STAGES, 'update'),
    apiValidator('json', UpdateFlowStageBody),
    async (context) => {
      try {
        const { id } = context.req.valid('param');
        return context.json(await service.updateStage(id, context.req.valid('json')));
      } catch (error) {
        if (error instanceof SalesGoalRuleError) throw ruleError(error);
        throw error;
      }
    },
  );

  router.get(
    '/sales-targets',
    describeRoute({
      tags: ['Sales goals'],
      summary: 'List employee sales targets (own scope unless viewAll)',
      operationId: 'listSalesTargets',
      responses: {
        '200': objectResponse(TargetPageSchema, 'One page of targets'),
        ...errors,
      },
    }),
    authorizeFirst(TARGETS, 'view'),
    apiValidator('query', TargetListQuery),
    async (context) => {
      const withAmount = await withPrice(context);
      const query = context.req.valid('query');
      try {
        return context.json(await service.listTargets({
          ...(query.period === undefined ? {} : { period: query.period }),
          ...(query.periodKey === undefined ? {} : { periodKey: query.periodKey }),
          ...(query.userId === undefined ? {} : { userId: query.userId }),
          page: query.page,
          pageSize: query.pageSize,
        }, await viewer(context), withAmount));
      } catch (error) {
        if (error instanceof SalesGoalRuleError) throw ruleError(error);
        throw error;
      }
    },
  );

  router.post(
    '/sales-targets',
    describeRoute({
      tags: ['Sales goals'],
      summary: 'Create an employee sales target (one per user / period / key)',
      operationId: 'createSalesTarget',
      responses: {
        '201': objectResponse(TargetPageSchema.shape.items.element, 'The created target'),
        ...errors,
      },
    }),
    authorizeFirst(TARGETS, 'create'),
    apiValidator('json', CreateTargetBody),
    async (context) => {
      const current = await viewer(context);
      try {
        const created = await service.createTarget(
          context.req.valid('json'),
          current,
        );
        return context.json(created, 201);
      } catch (error) {
        if (error instanceof SalesGoalRuleError) throw ruleError(error, context);
        throw error;
      }
    },
  );

  router.patch(
    '/sales-targets/:id',
    describeRoute({
      tags: ['Sales goals'],
      summary: 'Update a sales target amount or quantity',
      operationId: 'updateSalesTarget',
      responses: {
        '200': objectResponse(TargetPageSchema.shape.items.element, 'The updated target'),
        ...errors,
      },
    }),
    apiValidator('param', TargetIdParam),
    authorizeFirst(TARGETS, 'update'),
    apiValidator('json', UpdateTargetBody),
    async (context) => {
      const withAmount = await withPrice(context);
      const current = await viewer(context);
      try {
        const { id } = context.req.valid('param');
        return context.json(await service.updateTarget(
          id,
          context.req.valid('json'),
          current,
          withAmount,
        ));
      } catch (error) {
        if (error instanceof SalesGoalRuleError) throw ruleError(error, context);
        throw error;
      }
    },
  );

  // 静态段先于任何 /:id 类路由注册。
  router.get(
    '/sales-targets/progress',
    describeRoute({
      tags: ['Sales goals'],
      summary: 'Target completion by period (amounts need salesOrders.viewPrice)',
      operationId: 'salesTargetProgress',
      responses: {
        '200': objectResponse(ProgressListSchema, 'Target and actual amounts with completion rate'),
        ...errors,
      },
    }),
    authorizeFirst(TARGETS, 'view'),
    apiValidator('query', ProgressQuery),
    async (context) => {
      const withAmount = await withPrice(context);
      const query = context.req.valid('query');
      const items = await service.progress({
        ...(query.period === undefined ? {} : { period: query.period }),
        ...(query.periodKey === undefined ? {} : { periodKey: query.periodKey }),
        ...(query.userId === undefined ? {} : { userId: query.userId }),
      }, await viewer(context), withAmount);
      return context.json({ items });
    },
  );

  return new Hono().route('/', router);
});
