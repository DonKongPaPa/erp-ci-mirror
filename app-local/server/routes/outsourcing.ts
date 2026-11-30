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
} from '@nocobase/i18n/server';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import {
  CreateOutsourceBody,
  OutsourceListQuery,
  OutsourceListSchema,
  OutsourceSchema,
  UpdateOutsourceBody,
} from './outsourcing-schemas.js';
import { VoidReasonBody } from './schemas.js';
import {
  OutsourceRuleError,
  type OutsourceRuleCode,
} from '../providers/outsourcing-rules.js';
import {
  outsourcingMutationsToken,
  outsourcingReaderToken,
  type OutsourcingOrderRecord,
} from '../providers/outsourcing.js';
import { operationLogCallOf } from '../helpers/operation-log-call.js';

type OutsourceAction = 'view' | 'create' | 'update' | 'complete' | 'void' | 'feeView';
type OutsourceContext = Context<AuthEnv & AuthorizationEnv>;
type OutsourceDecision = AuthorizationDecision<CompositeResourceConditions>;

const RULE_STATUS: Readonly<
  Record<OutsourceRuleCode, { readonly status: ApiErrorStatus; readonly httpStatus?: 422 }>
> = {
  'not-found': { status: 'NOT_FOUND' },
  'state-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'issue-exceed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'receipt-exceed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'qty-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'warehouse-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'partner-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'already-received': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'not-draft': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'fee-forbidden': { status: 'PERMISSION_DENIED' },
};
const RULE_REASON: Readonly<Record<OutsourceRuleCode, string>> = {
  'not-found': 'OUTSOURCE_NOT_FOUND',
  'state-invalid': 'OUTSOURCE_STATE_INVALID',
  'issue-exceed': 'OUTSOURCE_ISSUE_EXCEED',
  'receipt-exceed': 'OUTSOURCE_RECEIPT_EXCEED',
  'qty-invalid': 'OUTSOURCE_QTY_INVALID',
  'warehouse-invalid': 'OUTSOURCE_WAREHOUSE_INVALID',
  'partner-invalid': 'OUTSOURCE_PARTNER_INVALID',
  'already-received': 'OUTSOURCE_ALREADY_RECEIVED',
  'not-draft': 'OUTSOURCE_NOT_DRAFT',
  'fee-forbidden': 'OUTSOURCE_FEE_FORBIDDEN',
};

function ruleError(
  error: OutsourceRuleError,
  translator: (key: string, options?: Record<string, unknown>) => string,
  locale: string,
): ApiError {
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: RULE_REASON[error.code],
    domain: 'outsourcing',
    message: error.message,
    localizedMessage: {
      locale,
      message: translator(`outsourcing.errors.${error.code}`, {
        reason: error.detail ?? '',
        defaultValue: error.message,
      }),
    },
    metadata: error.detail === undefined ? undefined : { reason: error.detail },
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

async function authorizeOutsource(
  context: OutsourceContext,
  action: OutsourceAction,
): Promise<OutsourceDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'outsourcingOrders' },
    action,
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
  return decision;
}

/** 只读判定、不抛错：feeView 决定响应里出不出 processingFee 这个键。 */
async function hasFeeView(context: OutsourceContext): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'outsourcingOrders' },
    action: 'feeView',
  });
  return decision.effect !== 'deny';
}

function feeForbidden(translator: (key: string, options?: Record<string, unknown>) => string, locale: string): ApiError {
  return new ApiError({
    status: 'PERMISSION_DENIED',
    reason: 'OUTSOURCE_FEE_FORBIDDEN',
    domain: 'outsourcing',
    message: 'Reading the processing fee requires outsourcingOrders.feeView.',
    localizedMessage: {
      locale,
      message: translator('outsourcing.errors.fee-forbidden', { defaultValue: 'Reading the processing fee requires outsourcingOrders.feeView.' }),
    },
  });
}

function actorOf(context: OutsourceContext): string {
  const session = context.get('auth');
  if (session === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED', reason: 'AUTHENTICATION_REQUIRED',
      domain: 'outsourcing', message: 'An authenticated user is required.',
    });
  }
  return session.user.id;
}

const withMappedErrors = async <T>(
  context: OutsourceContext,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof OutsourceRuleError) {
      throw ruleError(error, getRequestTranslator(context), getRequestLocale(context) ?? 'zh-CN');
    }
    throw error;
  }
};

const trimFee = (record: OutsourcingOrderRecord): OutsourcingOrderRecord => {
  const { processingFee: _fee, ...rest } = record;
  return rest;
};

const DetailQuery = z.object({ includeFee: z.enum(['true', 'false']).optional() });
const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});
const unprocessable = objectResponse(
  z.object({ error: z.object({ reason: z.string(), message: z.string() }) }),
  'The request violates an outsourcing rule (422).',
);

/**
 * R-094 第一片的六条端点：先授权、再读内容。写请求带 Origin 与幂等键（框架全局守）。
 * 不提供 DELETE；过账沿用既有 POST /stock-docs/:id/post，不新增端点。
 */
export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const reader = app.container.resolve(outsourcingReaderToken);
    const mutations = app.container.resolve(outsourcingMutationsToken);

    for (const base of ['/outsourcing-orders', '/outsourcing-orders/*']) {
      // 没有 DELETE 路由：未登记的方法直接交给 Hono 回 404，不被授权中间件改写成 403。
      router.use(base, async (context, next) => {
        if (context.req.method === 'DELETE') return context.notFound();
        await next();
      }, auth.required(), authz.middleware());
    }

    router.get(
      '/outsourcing-orders',
      describeRoute({
        tags: ['Outsourcing'],
        summary: 'List outsourcing orders',
        description: 'Requires outsourcingOrders.view. The list never carries processingFee.',
        operationId: 'listOutsourcingOrders',
        responses: {
          '200': objectResponse(OutsourceListSchema, 'One page of outsourcing orders'),
          '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeOutsource(context, 'view');
        await next();
      },
      apiValidator('query', OutsourceListQuery),
      async (context) => {
        await authorizeOutsource(context, 'view');
        const query = context.req.valid('query');
        const result = await reader.list(query);
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      '/outsourcing-orders/:id',
      describeRoute({
        tags: ['Outsourcing'],
        summary: 'Read an outsourcing order',
        description: 'Requires outsourcingOrders.view. processingFee appears only with outsourcingOrders.feeView; includeFee=true without it returns 403.',
        operationId: 'getOutsourcingOrder',
        responses: {
          '200': objectResponse(OutsourceSchema, 'The outsourcing order'),
          '401': apiErrorResponse(401), '403': apiErrorResponse(403),
          '404': apiErrorResponse(404), '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeOutsource(context, 'view');
        await next();
      },
      apiValidator('query', DetailQuery),
      async (context) => {
        await authorizeOutsource(context, 'view');
        const feeView = await hasFeeView(context);
        const includeFee = context.req.valid('query').includeFee === 'true';
        if (includeFee && !feeView) {
          throw feeForbidden(getRequestTranslator(context), getRequestLocale(context) ?? 'zh-CN');
        }
        const record = await withMappedErrors(context, async () =>
          await reader.detail(context.req.param('id'), feeView));
        if (record === undefined) {
          throw ruleError(
            new OutsourceRuleError('not-found', context.req.param('id')),
            getRequestTranslator(context), getRequestLocale(context) ?? 'zh-CN',
          );
        }
        return context.json(record);
      },
    );

    router.post(
      '/outsourcing-orders',
      describeRoute({
        tags: ['Outsourcing'],
        summary: 'Create an outsourcing order',
        description: 'Requires outsourcingOrders.create. Creates a draft other_out issue document in the same transaction.',
        operationId: 'createOutsourcingOrder',
        responses: {
          '201': objectResponse(OutsourceSchema, 'The created draft order'),
          '401': apiErrorResponse(401), '403': apiErrorResponse(403),
          '422': unprocessable, '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeOutsource(context, 'create');
        await next();
      },
      apiValidator('json', CreateOutsourceBody),
      async (context) => {
        await authorizeOutsource(context, 'create');
        const feeView = await hasFeeView(context);
        const record = await withMappedErrors(context, async () =>
          await mutations.create(context.req.valid('json'), actorOf(context), undefined, operationLogCallOf(context)));
        return context.json(feeView ? record : trimFee(record), 201);
      },
    );

    router.patch(
      '/outsourcing-orders/:id',
      describeRoute({
        tags: ['Outsourcing'],
        summary: 'Update a draft outsourcing order',
        description: 'Requires outsourcingOrders.update. Draft only; rebuilds the issue draft lines from the latest details.',
        operationId: 'updateOutsourcingOrder',
        responses: {
          '200': objectResponse(OutsourceSchema, 'The updated order'),
          '401': apiErrorResponse(401), '403': apiErrorResponse(403),
          '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeOutsource(context, 'update');
        await next();
      },
      apiValidator('json', UpdateOutsourceBody),
      async (context) => {
        await authorizeOutsource(context, 'update');
        const feeView = await hasFeeView(context);
        const record = await withMappedErrors(context, async () =>
          await mutations.update(
            context.req.param('id'), context.req.valid('json'), actorOf(context), operationLogCallOf(context)));
        return context.json(feeView ? record : trimFee(record));
      },
    );

    router.post(
      '/outsourcing-orders/:id/complete',
      describeRoute({
        tags: ['Outsourcing'],
        summary: 'Complete an issued outsourcing order',
        description: 'Requires outsourcingOrders.complete. Generates one draft other_in receipt document; a second call returns 422 OUTSOURCE_ALREADY_RECEIVED.',
        operationId: 'completeOutsourcingOrder',
        responses: {
          '200': objectResponse(z.object({ receiptDocId: z.string() }), 'The receipt draft id'),
          '401': apiErrorResponse(401), '403': apiErrorResponse(403),
          '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await authorizeOutsource(context, 'complete');
        const result = await withMappedErrors(context, async () =>
          await mutations.complete(context.req.param('id'), actorOf(context), operationLogCallOf(context)));
        return context.json(result);
      },
    );

    router.post(
      '/outsourcing-orders/:id/void',
      describeRoute({
        tags: ['Outsourcing'],
        summary: 'Void a draft outsourcing order',
        description: 'Requires outsourcingOrders.void. Draft only; voids the issue draft in the same transaction.',
        operationId: 'voidOutsourcingOrder',
        responses: {
          '200': objectResponse(OutsourceSchema, 'The voided order'),
          '401': apiErrorResponse(401), '403': apiErrorResponse(403),
          '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeOutsource(context, 'void');
        await next();
      },
      apiValidator('json', VoidReasonBody),
      async (context) => {
        await authorizeOutsource(context, 'void');
        const feeView = await hasFeeView(context);
        const record = await withMappedErrors(context, async () =>
          await mutations.void(context.req.param('id'), actorOf(context), operationLogCallOf(context), context.req.valid('json').reason));
        return context.json(feeView ? record : trimFee(record));
      },
    );

    return new Hono().route('/', router);
  },
);
