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

import {
  productUnitsToken,
  ProductUnitRuleError,
  type ProductUnitQuery,
  type ProductUnitRuleCode,
} from '../providers/product-units.js';
import { operationLogCallOf } from '../helpers/operation-log-call.js';
import { VoidReasonBody } from './schemas.js';

type ContextOf = Context<AuthEnv & AuthorizationEnv>;
type Decision = AuthorizationDecision<CompositeResourceConditions>;
type Resource = 'productUnits' | 'workOrders' | 'workReports' | 'inventory';

const RULE_STATUS: Readonly<
  Record<ProductUnitRuleCode, { status: ApiErrorStatus; httpStatus?: 422 }>
> = {
  'not-found': { status: 'NOT_FOUND' },
  'state-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'exceed-plan': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'code-duplicate': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'work-order-mismatch': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'already-received': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'qty-mismatch': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'receipt-exceed-good': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'invalid-input': { status: 'INVALID_ARGUMENT' },
};
const RULE_REASON: Readonly<Record<ProductUnitRuleCode, string>> = {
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
  if (!(error instanceof ProductUnitRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: RULE_REASON[error.code],
    domain: 'productUnits',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`productUnits.errors.${error.code}`, {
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

/** 先授权、后读请求内容。追溯分段用 allows()：缺动作就少一个键，不是整单 403。 */
async function allows(context: ContextOf, resource: Resource, action: string): Promise<boolean> {
  const decision: Decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: resource },
    action,
  });
  return decision.effect !== 'deny';
}

async function requireAction(context: ContextOf, resource: Resource, action: string): Promise<void> {
  const decision: Decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: resource },
    action,
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
}

/**
 * R-006 反查：不新建整项「追溯 · 读」动作，拿两张单据各自的读动作当门槛。
 * 缺任一项即 403 TRACE_FORBIDDEN，响应不带 items，与既有追溯入口的拒绝口径一致。
 */
async function requireTraceByBatch(context: ContextOf): Promise<void> {
  const authz = context.get('authz');
  const order = await authz.authorize({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'view',
  });
  if (order.effect === 'deny') throw traceForbidden();
  const stock = await authz.authorize({
    resource: { type: 'composite', id: 'inventory' },
    action: 'stockView',
  });
  if (stock.effect === 'deny') throw traceForbidden();
}

function traceForbidden(): ApiError {
  return new ApiError({
    status: 'PERMISSION_DENIED',
    reason: 'TRACE_FORBIDDEN',
    domain: 'productUnits',
    message: 'You do not have permission to trace product units by material batch.',
    httpStatus: 403,
  });
}

function actorOf(context: ContextOf): string {
  const session = context.get('auth');
  if (session === null || session.user.id === undefined || session.user.id === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'productUnits',
      message: 'An authenticated user is required.',
    });
  }
  return String(session.user.id);
}

const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);

export const GenerateBody = z.object({
  qty: z.number().int().positive(),
});
export const ListQuery = z.object({
  workOrderId: z.string().min(1).max(64).optional(),
  status: z.string().max(16).optional(),
  q: z.string().min(1).max(64).optional(),
  page,
  pageSize,
});
export const LookupQuery = z.object({
  code: z.string().min(1).max(64),
});
export const TraceByBatchQuery = z.object({
  itemId: z.string().min(1).max(64),
  batchNo: z.string().min(1).max(64),
  page,
  pageSize,
});

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});
const unprocessable = objectResponse(
  z.object({ error: z.object({ reason: z.string(), message: z.string() }) }),
  'The request violates a product-unit rule (422).',
);
const unitSchema = z.object({ id: z.string(), unitCode: z.string() }).passthrough();
const paged = objectResponse(
  z.object({
    items: z.array(unitSchema), total: z.number(), page: z.number(), pageSize: z.number(),
  }),
  'One page of product unit codes.',
);
const pagedBatch = objectResponse(
  z.object({
    items: z.array(z.object({
      unitCode: z.string(),
      workOrderId: z.string(),
      workOrderNo: z.string().nullable(),
      status: z.string(),
      batchNo: z.string().nullable(),
    })),
    total: z.number(), page: z.number(), pageSize: z.number(),
  }),
  'One page of product units under work orders that issued the given material batch.',
);

/**
 * R-092：一台一码的生成、列表、作废、窄读定位与按单据读权限分段裁的追溯。
 * 没有 DELETE，也没有从 received / void 回退的端点。
 */
export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const units = app.container.resolve(productUnitsToken);

  for (const base of ['/product-units', '/product-units/*', '/work-orders/:id/product-units']) {
    router.use(base, auth.required(), authz.middleware());
  }

  router.post(
    '/work-orders/:id/product-units',
    describeRoute({
      tags: ['MES product units'],
      summary: 'Generate one product unit code per piece of a work order',
      description:
        'Requires productUnits.generate. Quantity must be a positive integer and must not exceed the work-order plan minus codes already generated, rechecked in the same transaction.',
      operationId: 'generateProductUnits',
      responses: {
        '201': objectResponse(z.object({ codes: z.array(z.string()) }), 'The generated codes'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '404': apiErrorResponse(404),
        '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await requireAction(context, 'productUnits', 'generate');
      await next();
    },
    apiValidator('json', GenerateBody),
    async (context) => {
      await requireAction(context, 'productUnits', 'generate');
      const body = context.req.valid('json');
      const result = await withMappedErrors(context, () =>
        units.generate(
          context.req.param('id'), body.qty, actorOf(context), operationLogCallOf(context)));
      return context.json(result, 201);
    },
  );

  router.get(
    '/product-units',
    describeRoute({
      tags: ['MES product units'],
      summary: 'List product unit codes for planning and warehouse printing',
      operationId: 'listProductUnits',
      responses: {
        '200': paged, '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await requireAction(context, 'productUnits', 'view');
      await next();
    },
    apiValidator('query', ListQuery),
    async (context) => {
      await requireAction(context, 'productUnits', 'view');
      const query = context.req.valid('query') as ProductUnitQuery;
      const result = await withMappedErrors(context, () => units.list(query));
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.post(
    '/product-units/:id/void',
    describeRoute({
      tags: ['MES product units'],
      summary: 'Void a generated code that has not been reported or received',
      description:
        'Requires productUnits.void. Only generated codes can be voided; a voided code does not return capacity to the work order.',
      operationId: 'voidProductUnit',
      responses: {
        '200': objectResponse(unitSchema, 'The voided code'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await requireAction(context, 'productUnits', 'void');
      await next();
    },
    apiValidator('json', VoidReasonBody),
    async (context) => {
      await requireAction(context, 'productUnits', 'void');
      const row = await withMappedErrors(context, () =>
        units.voidUnit(context.req.param('id'), operationLogCallOf(context), context.req.valid('json').reason));
      return context.json(row);
    },
  );

  router.get(
    '/product-units/lookup',
    describeRoute({
      tags: ['MES product units'],
      summary: 'Locate a work order and its operations from one scanned code',
      description:
        'Requires the narrow productUnits.lookup action. Returns only the fields needed to open a work-report form.',
      operationId: 'lookupProductUnit',
      responses: {
        '200': objectResponse(z.object({ unitCode: z.string() }).passthrough(), 'The location'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '404': apiErrorResponse(404),
        '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await requireAction(context, 'productUnits', 'lookup');
      await next();
    },
    apiValidator('query', LookupQuery),
    async (context) => {
      await requireAction(context, 'productUnits', 'lookup');
      const row = await withMappedErrors(context, () =>
        units.lookup(context.req.valid('query').code));
      return context.json(row);
    },
  );

  router.get(
    '/product-units/trace-by-batch',
    describeRoute({
      tags: ['MES product units'],
      summary: 'Trace which finished units were made under work orders that issued one material batch',
      description:
        'Requires both workOrders.view and inventory.stockView. Issue is recorded per work order, not per unit, so the result covers every unit under the work orders that used the batch. No reporter, customer, quantity or money is returned.',
      operationId: 'traceProductUnitsByBatch',
      responses: {
        '200': pagedBatch, '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await requireTraceByBatch(context);
      await next();
    },
    apiValidator('query', TraceByBatchQuery),
    async (context) => {
      await requireTraceByBatch(context);
      const query = context.req.valid('query');
      const result = await units.traceByBatch(
        query.itemId, query.batchNo, query.page, query.pageSize);
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/product-units/:code/trace',
    describeRoute({
      tags: ['MES product units'],
      summary: 'Trace one code by existing document read actions, segment by segment',
      description:
        'Entry requires workOrders.view. workOrder, reports, batches and receipt segments appear only when the matching document read action is present. No customer or shipping segment exists.',
      operationId: 'traceProductUnit',
      responses: {
        '200': objectResponse(z.object({ unitCode: z.string() }).passthrough(), 'The trace'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await requireAction(context, 'workOrders', 'view');
      const full = await withMappedErrors(context, () =>
        units.trace(context.req.param('code')));
      const result: Record<string, unknown> = { unitCode: full.unitCode };
      result.workOrder = full.workOrder;
      if (await allows(context, 'workReports', 'view')) result.reports = full.reports;
      if (await allows(context, 'inventory', 'stockView')) {
        result.batches = full.batches;
        result.receipt = full.receipt;
      }
      return context.json(result);
    },
  );

  return new Hono().route('/', router);
});
