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
import type { RepositoryPolicy } from '@nocobase/db';

import {
  ShortageRuleError,
  materialShortageServiceToken,
  type ShortageRuleCode,
} from '../providers/material-shortage.js';
import { operationLogCallOf } from '../helpers/operation-log-call.js';
import {
  ConvertShortageBody,
  ConvertResultSchema,
  CreateShortageBody,
  ShortageIdParam,
  ShortageListQuery,
  ShortageListSchema,
  ShortageViewSchema,
  UpdateShortageBody,
} from './material-shortage-schemas.js';
import { VoidReasonBody } from './schemas.js';

/**
 * R-019 波 3 加片二：六条端点。每条 handler 第一行先授权，再读请求内容；
 * 没有 DELETE，作废走 void。staff 的「仅本人」范围来自授权决策，绑到查询单仓储上。
 */
type ShortageAction = 'view' | 'create' | 'update' | 'convert' | 'void';
type ShortageContext = Context<AuthEnv & AuthorizationEnv>;
type ShortageDecision = AuthorizationDecision<CompositeResourceConditions>;

const RULE_STATUS: Readonly<
  Record<ShortageRuleCode, { readonly status: ApiErrorStatus; readonly httpStatus?: 422 }>
> = {
  'invalid-input': { status: 'INVALID_ARGUMENT' },
  'not-found': { status: 'NOT_FOUND' },
  'not-draft': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  converted: { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'too-many-products': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'bom-not-effective': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'bom-cycle': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'no-selected': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'department-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'product-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'convert-failed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
};

const REASON: Readonly<Record<ShortageRuleCode, string>> = {
  'invalid-input': 'SHORTAGE_INVALID_INPUT',
  'not-found': 'SHORTAGE_NOT_FOUND',
  'not-draft': 'SHORTAGE_NOT_DRAFT',
  converted: 'SHORTAGE_CONVERTED',
  'too-many-products': 'SHORTAGE_TOO_MANY_PRODUCTS',
  'bom-not-effective': 'SHORTAGE_BOM_NOT_EFFECTIVE',
  'bom-cycle': 'BOM_CYCLE',
  'no-selected': 'SHORTAGE_NO_SELECTED',
  'department-invalid': 'SHORTAGE_DEPARTMENT_INVALID',
  'product-invalid': 'SHORTAGE_PRODUCT_INVALID',
  'convert-failed': 'SHORTAGE_CONVERT_FAILED',
};

const camelOf = (code: ShortageRuleCode): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});
const unprocessable = objectResponse(
  ShortageViewSchema,
  'The request violates a material shortage rule (422).',
);
const errorResponses = {
  '400': apiErrorResponse(400),
  '401': apiErrorResponse(401),
  '403': apiErrorResponse(403),
  '404': apiErrorResponse(404),
  '422': unprocessable,
  '500': apiErrorResponse(500),
} as const;

function shortageApiError(error: unknown, translate: Translator, locale: string): ApiError {
  if (!(error instanceof ShortageRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: REASON[error.code],
    domain: 'materialShortages',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`materialShortage.errors.${camelOf(error.code)}`, {
        reason: error.detail ?? '',
        defaultValue: error.message,
      }),
    },
    metadata: error.detail === undefined ? undefined : { reason: error.detail },
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

const withMappedErrors = async <T>(
  context: ShortageContext,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw shortageApiError(
      error,
      getRequestTranslator(context),
      getRequestLocale(context) ?? 'zh-CN',
    );
  }
};

/** 一次请求只授权一次；决策里的数据库范围随后绑到查询单仓储上。 */
async function authorizeShortages(
  context: ShortageContext,
  action: ShortageAction,
): Promise<ShortageDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'materialShortages' },
    action,
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
  return decision;
}

function policyOf(decision: ShortageDecision): RepositoryPolicy | undefined {
  return decision.conditions?.database?.['materialShortageQueries'];
}

function actorOf(context: ShortageContext): string {
  const session = context.get('auth');
  if (session === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'materialShortages',
      message: 'An authenticated user is required.',
    });
  }
  if ((session.user as { kind?: unknown }).kind === 'service') {
    throw new ApiError({
      status: 'PERMISSION_DENIED',
      reason: 'SERVICE_ACCOUNT_NOT_ALLOWED',
      domain: 'materialShortages',
      message: 'Service accounts cannot use material shortage endpoints.',
    });
  }
  return String(session.user.id);
}

function requireOrigin(context: ShortageContext): void {
  const origin = context.req.header('origin');
  if (origin === undefined || origin.trim().length === 0) {
    throw new ApiError({
      status: 'PERMISSION_DENIED',
      reason: 'INVALID_CSRF_ORIGIN',
      domain: 'materialShortages',
      message: 'The request origin is not trusted for a cookie-authenticated write.',
    });
  }
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const service = app.container.resolve(materialShortageServiceToken);

    for (const base of ['/material-shortages', '/material-shortages/*']) {
      router.use(base, auth.required(), authz.middleware());
    }

    router.get(
      '/material-shortages',
      describeRoute({
        tags: ['Material shortages'],
        summary: 'List material shortage queries',
        operationId: 'listMaterialShortages',
        responses: {
          '200': objectResponse(ShortageListSchema, 'One page of shortage queries'),
          ...errorResponses,
        },
      }),
      async (context, next) => {
        await authorizeShortages(context, 'view');
        await next();
      },
      apiValidator('query', ShortageListQuery),
      async (context) => {
        const decision = await authorizeShortages(context, 'view');
        const result = await withMappedErrors(context, () =>
          service.list(context.req.valid('query'), policyOf(decision)));
        return context.json(result);
      },
    );

    router.get(
      '/material-shortages/:id',
      describeRoute({
        tags: ['Material shortages'],
        summary: 'Read one material shortage query with products and lines',
        operationId: 'getMaterialShortage',
        responses: {
          '200': objectResponse(ShortageViewSchema, 'The query with its rows'),
          ...errorResponses,
        },
      }),
      apiValidator('param', ShortageIdParam),
      async (context) => {
        const decision = await authorizeShortages(context, 'view');
        const { id } = context.req.valid('param');
        const row = await withMappedErrors(context, () =>
          service.detail(id, policyOf(decision)));
        if (row === undefined) {
          throw shortageApiError(
            new ShortageRuleError('not-found'),
            getRequestTranslator(context),
            getRequestLocale(context) ?? 'zh-CN',
          );
        }
        return context.json(row);
      },
    );

    router.post(
      '/material-shortages',
      describeRoute({
        tags: ['Material shortages'],
        summary: 'Create a shortage query, expanding every product as of the query date',
        operationId: 'createMaterialShortage',
        responses: {
          '201': objectResponse(ShortageViewSchema, 'The created query with calculated lines'),
          ...errorResponses,
        },
      }),
      async (context, next) => {
        await authorizeShortages(context, 'create');
        await next();
      },
      apiValidator('json', CreateShortageBody),
      async (context) => {
        await authorizeShortages(context, 'create');
        requireOrigin(context);
        const actor = actorOf(context);
        const created = await withMappedErrors(context, () =>
          service.create(context.req.valid('json'), { id: actor }, operationLogCallOf(context)));
        return context.json(created, 201);
      },
    );

    router.patch(
      '/material-shortages/:id',
      describeRoute({
        tags: ['Material shortages'],
        summary: 'Update a draft and recompute all calculated lines',
        operationId: 'updateMaterialShortage',
        responses: {
          '200': objectResponse(ShortageViewSchema, 'The recomputed query'),
          ...errorResponses,
        },
      }),
      apiValidator('param', ShortageIdParam),
      async (context, next) => {
        await authorizeShortages(context, 'update');
        await next();
      },
      apiValidator('json', UpdateShortageBody),
      async (context) => {
        const decision = await authorizeShortages(context, 'update');
        requireOrigin(context);
        const { id } = context.req.valid('param');
        const updated = await withMappedErrors(context, () =>
          service.update(id, context.req.valid('json'), policyOf(decision), operationLogCallOf(context)));
        return context.json(updated);
      },
    );

    router.post(
      '/material-shortages/:id/convert',
      describeRoute({
        tags: ['Material shortages'],
        summary: 'Turn selected shortage lines into a draft purchase request',
        description:
          'Requires materialShortages.convert. Only selected lines with a positive shortage are transferred, with expectedPrice left empty; the purchase request is created through the R-021 service in the same transaction.',
        operationId: 'convertMaterialShortage',
        responses: {
          '200': objectResponse(ConvertResultSchema, 'The query id and created purchase request ids'),
          ...errorResponses,
        },
      }),
      apiValidator('param', ShortageIdParam),
      async (context, next) => {
        await authorizeShortages(context, 'convert');
        await next();
      },
      apiValidator('json', ConvertShortageBody),
      async (context) => {
        const decision = await authorizeShortages(context, 'convert');
        requireOrigin(context);
        const actor = actorOf(context);
        const { id } = context.req.valid('param');
        const result = await withMappedErrors(context, () =>
          service.convert(
            id, context.req.valid('json').departmentId, { id: actor }, policyOf(decision),
            operationLogCallOf(context)));
        return context.json(result);
      },
    );

    router.post(
      '/material-shortages/:id/void',
      describeRoute({
        tags: ['Material shortages'],
        summary: 'Void a shortage query (never delete; no occupancy is released)',
        operationId: 'voidMaterialShortage',
        responses: {
          '200': objectResponse(ShortageViewSchema, 'The voided query'),
          ...errorResponses,
        },
      }),
      apiValidator('param', ShortageIdParam),
      async (context, next) => {
        await authorizeShortages(context, 'void');
        await next();
      },
      apiValidator('json', VoidReasonBody),
      async (context) => {
        const decision = await authorizeShortages(context, 'void');
        requireOrigin(context);
        const { id } = context.req.valid('param');
        const voided = await withMappedErrors(context, () =>
          service.void(id, policyOf(decision), operationLogCallOf(context), context.req.valid('json').reason));
        return context.json(voided);
      },
    );

    return new Hono().route('/', router);
  },
);
