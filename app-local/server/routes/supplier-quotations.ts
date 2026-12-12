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
  type CompositeResourceConditions,
  type AuthorizationDecision,
} from '@nocobase/authorization/core';
import {
  ApiError,
  apiErrorResponse,
  apiValidator,
  defineApiRoutes,
  describeRoute,
  executeIdempotentMutation,
  getRequestId,
  resolver,
  type ApiErrorStatus,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { databaseManagerToken } from '@nocobase/db';
import {
  getRequestLocale,
  getRequestTranslator,
  type Translator,
} from '@nocobase/i18n/server';
import { Hono, type Context } from 'hono';

import {
  CreateSupplierQuotationBody,
  SupplierQuotationDetailSchema,
  SupplierQuotationIdParam,
  SupplierQuotationListQuery,
  SupplierQuotationPageSchema,
  UpdateSupplierQuotationBody,
} from './supplier-quotation-schemas.js';
import {
  SupplierQuotationRuleError,
  supplierQuotationServiceToken,
  type SupplierQuotationRuleCode,
} from '../providers/supplier-quotations.js';

/**
 * 复刻补齐（采购与库存流水线，R-071 条目 10 / R-015）：供应商报价五个端点。
 *
 * 读 view，写 create / update / void；五个端点都先授权、后参数校验、后读内容。
 * 不提供 DELETE：作废是 POST /:id/void，只改状态。读响应不回 createdById。
 */
type QuotationContext = Context<AuthEnv & AuthorizationEnv>;
type QuotationAction = 'view' | 'create' | 'update' | 'void';
type QuotationDecision = AuthorizationDecision<CompositeResourceConditions>;

const RESOURCE = { type: 'composite', id: 'supplierQuotations' } as const;

const RULE_STATUS: Readonly<
  Record<SupplierQuotationRuleCode, {
    readonly status: ApiErrorStatus;
    readonly httpStatus?: 409 | 422;
    readonly reason: string;
  }>
> = {
  invalid: { status: 'FAILED_PRECONDITION', httpStatus: 422, reason: 'QUOTATION_INVALID' },
  'not-found': { status: 'NOT_FOUND', reason: 'QUOTATION_NOT_FOUND' },
  'not-active': { status: 'FAILED_PRECONDITION', httpStatus: 422, reason: 'QUOTATION_NOT_ACTIVE' },
  'date-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422, reason: 'QUOTATION_DATE_INVALID' },
  'price-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422, reason: 'QUOTATION_PRICE_INVALID' },
  'supplier-not-found': { status: 'NOT_FOUND', reason: 'QUOTATION_SUPPLIER_INVALID' },
  'supplier-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422, reason: 'QUOTATION_SUPPLIER_INVALID' },
  'item-not-found': { status: 'NOT_FOUND', reason: 'ITEM_NOT_FOUND' },
  'item-inactive': { status: 'FAILED_PRECONDITION', httpStatus: 422, reason: 'ITEM_INACTIVE' },
  'source-duplicated': { status: 'ALREADY_EXISTS', httpStatus: 409, reason: 'QUOTATION_SOURCE_DUPLICATED' },
  'file-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422, reason: 'QUOTATION_FILE_INVALID' },
};

const camelOf = (code: SupplierQuotationRuleCode): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

function quotationApiError(
  error: unknown,
  translate: Translator,
  locale: string,
): ApiError {
  if (!(error instanceof SupplierQuotationRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: rule.reason,
    domain: 'supplierQuotations',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`supplierQuotations.errors.${camelOf(error.code)}`, {
        reason: error.detail ?? '',
        defaultValue: error.message,
      }),
    },
    metadata: error.detail === undefined ? undefined : { reason: error.detail },
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

async function authorizeQuotation(
  context: QuotationContext,
  action: QuotationAction,
): Promise<QuotationDecision> {
  const decision = await context.get('authz').authorize({ resource: RESOURCE, action });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
  return decision;
}

function actorOf(context: QuotationContext): string {
  const session = context.get('auth');
  if (session?.user === undefined) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'supplierQuotations',
      message: 'An authenticated user is required.',
    });
  }
  return session.user.id;
}

const objectResponse = (
  schema: Parameters<typeof resolver>[0],
  description: string,
) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const service = app.container.resolve(supplierQuotationServiceToken);
  const database = app.container.resolve(databaseManagerToken);

  for (const base of ['/supplier-quotations', '/supplier-quotations/*']) {
    router.use(base, auth.required(), authz.middleware());
  }

  const authorizeFirst = (action: QuotationAction) =>
    async (context: QuotationContext, next: () => Promise<void>): Promise<void> => {
      await authorizeQuotation(context, action);
      await next();
    };

  const withMappedErrors = async <T>(
    context: QuotationContext,
    work: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw quotationApiError(
        error,
        getRequestTranslator(context),
        getRequestLocale(context) ?? 'zh-CN',
      );
    }
  };

  router.get(
    '/supplier-quotations',
    describeRoute({
      tags: ['Supplier quotations'],
      summary: 'List supplier quotations',
      operationId: 'listSupplierQuotations',
      responses: {
        '200': objectResponse(SupplierQuotationPageSchema, 'one page of supplier quotations'),
        '400': apiErrorResponse(400),
        '401': apiErrorResponse(401),
        '403': apiErrorResponse(403),
      },
    }),
    authorizeFirst('view'),
    apiValidator('query', SupplierQuotationListQuery),
    async (context) => {
      const query = context.req.valid('query');
      const result = await withMappedErrors(context, () => service.list(query));
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/supplier-quotations/:id',
    describeRoute({
      tags: ['Supplier quotations'],
      summary: 'Read one supplier quotation',
      operationId: 'getSupplierQuotation',
      responses: {
        '200': objectResponse(SupplierQuotationDetailSchema, 'one supplier quotation'),
        '400': apiErrorResponse(400),
        '401': apiErrorResponse(401),
        '403': apiErrorResponse(403),
        '404': apiErrorResponse(404),
      },
    }),
    authorizeFirst('view'),
    apiValidator('param', SupplierQuotationIdParam),
    async (context) => {
      const detail = await withMappedErrors(
        context,
        () => service.detail(context.req.param('id')),
      );
      return context.json(detail);
    },
  );

  router.post(
    '/supplier-quotations',
    describeRoute({
      tags: ['Supplier quotations'],
      summary: 'Create a supplier quotation',
      operationId: 'createSupplierQuotation',
      responses: {
        '201': objectResponse(SupplierQuotationDetailSchema, 'created supplier quotation'),
        '400': apiErrorResponse(400),
        '401': apiErrorResponse(401),
        '403': apiErrorResponse(403),
        '404': apiErrorResponse(404),
        '409': objectResponse(SupplierQuotationDetailSchema, 'sourceKey already exists (409)'),
        '422': objectResponse(SupplierQuotationDetailSchema, 'A quotation rule was violated (422)'),
      },
    }),
    authorizeFirst('create'),
    apiValidator('json', CreateSupplierQuotationBody),
    async (context) => {
      const body = context.req.valid('json');
      const actorId = actorOf(context);
      const result = await withMappedErrors(context, async () =>
        executeIdempotentMutation({
          connection: database.connection(),
          key: context.req.header('Idempotency-Key')?.trim() || getRequestId(context),
          principal: actorId,
          operation: 'createSupplierQuotation',
          input: body,
          // 已过 authorizeFirst；重放也要再看一次当前权限。
          authorize: async () => { await authorizeQuotation(context, 'create'); },
          authorizeReplay: () => undefined,
          execute: async (tx) => service.createInTransaction(tx, body, actorId),
        }),
      );
      return context.json(result.data, 201);
    },
  );

  router.patch(
    '/supplier-quotations/:id',
    describeRoute({
      tags: ['Supplier quotations'],
      summary: 'Update an active supplier quotation',
      operationId: 'updateSupplierQuotation',
      responses: {
        '200': objectResponse(SupplierQuotationDetailSchema, 'updated supplier quotation'),
        '400': apiErrorResponse(400),
        '401': apiErrorResponse(401),
        '403': apiErrorResponse(403),
        '404': apiErrorResponse(404),
        '422': objectResponse(SupplierQuotationDetailSchema, 'A quotation rule was violated (422)'),
      },
    }),
    authorizeFirst('update'),
    apiValidator('param', SupplierQuotationIdParam),
    apiValidator('json', UpdateSupplierQuotationBody),
    async (context) => {
      const body = context.req.valid('json');
      const actorId = actorOf(context);
      const result = await withMappedErrors(context, async () =>
        executeIdempotentMutation({
          connection: database.connection(),
          key: context.req.header('Idempotency-Key')?.trim() || getRequestId(context),
          principal: actorId,
          operation: 'updateSupplierQuotation',
          input: { ...body, id: context.req.param('id') },
          authorize: async () => { await authorizeQuotation(context, 'update'); },
          authorizeReplay: () => undefined,
          execute: async (tx) =>
            service.updateInTransaction(tx, context.req.param('id'), body, actorId),
        }),
      );
      return context.json(result.data);
    },
  );

  router.post(
    '/supplier-quotations/:id/void',
    describeRoute({
      tags: ['Supplier quotations'],
      summary: 'Void an active supplier quotation',
      operationId: 'voidSupplierQuotation',
      responses: {
        '200': objectResponse(SupplierQuotationDetailSchema, 'voided supplier quotation'),
        '401': apiErrorResponse(401),
        '403': apiErrorResponse(403),
        '404': apiErrorResponse(404),
        '422': objectResponse(SupplierQuotationDetailSchema, 'A quotation rule was violated (422)'),
      },
    }),
    authorizeFirst('void'),
    apiValidator('param', SupplierQuotationIdParam),
    async (context) => {
      const actorId = actorOf(context);
      const result = await withMappedErrors(context, async () =>
        executeIdempotentMutation({
          connection: database.connection(),
          key: context.req.header('Idempotency-Key')?.trim() || getRequestId(context),
          principal: actorId,
          operation: 'voidSupplierQuotation',
          input: { id: context.req.param('id') },
          authorize: async () => { await authorizeQuotation(context, 'void'); },
          authorizeReplay: () => undefined,
          execute: async (tx) => service.voidInTransaction(tx, context.req.param('id')),
        }),
      );
      return context.json(result.data);
    },
  );

  return new Hono().route('/', router);
});
