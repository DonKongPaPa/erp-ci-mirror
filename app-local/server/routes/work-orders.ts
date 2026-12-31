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
  getRequestId,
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
  productionOrdersToken,
  ProductionRuleError,
  type InternalQuery,
  type ProductionRuleCode,
  type WorkOrderAction,
  type WorkOrderQuery,
} from '../providers/production-orders.js';
import { fqcReceiveToken } from '../providers/fqc-receive.js';
import { IqcRuleError } from '../providers/iqc.js';
import { StockRuleError } from '../providers/inventory.js';
import { iqcApiError } from './iqc.js';
import { stockRuleApiError } from './inventory.js';
import { operationLogCallOf } from '../helpers/operation-log-call.js';

type ContextOf = Context<AuthEnv & AuthorizationEnv>;
type Decision = AuthorizationDecision<CompositeResourceConditions>;

const RULE_STATUS: Readonly<
  Record<ProductionRuleCode, { status: ApiErrorStatus; httpStatus?: 422 }>
> = {
  'not-found': { status: 'NOT_FOUND' },
  'state-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'bom-not-effective': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'not-editable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'operation-not-in-route': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'invalid-input': { status: 'INVALID_ARGUMENT' },
  'owner-inactive': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'not-copyable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'internal-not-completed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'no-operations': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
};
const RULE_REASON: Readonly<Record<ProductionRuleCode, string>> = {
  'not-found': 'WO_NOT_FOUND',
  'state-invalid': 'WO_STATE_INVALID',
  'bom-not-effective': 'WO_BOM_NOT_EFFECTIVE',
  'not-editable': 'WO_NOT_EDITABLE',
  'operation-not-in-route': 'WO_OPERATION_NOT_IN_ROUTE',
  'invalid-input': 'WO_INVALID_INPUT',
  'owner-inactive': 'WO_INVALID_INPUT',
  'not-copyable': 'WORK_ORDER_NOT_COPYABLE',
  'internal-not-completed': 'INTERNAL_ORDER_NOT_COMPLETED',
  'no-operations': 'WO_NO_OPERATIONS',
};

function apiError(
  error: unknown,
  translate: Translator,
  locale: string,
): ApiError {
  if (error instanceof IqcRuleError) return iqcApiError(error, translate, locale);
  if (error instanceof StockRuleError) return stockRuleApiError(error, translate, locale);
  if (!(error instanceof ProductionRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: RULE_REASON[error.code],
    domain: 'workOrders',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`workOrders.errors.${error.code}`, {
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
  resource: 'internalProductionOrders' | 'workOrders' | 'inspectionOrders' | 'inventory',
  action: string,
): Promise<Decision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: resource },
    action,
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
  return decision;
}

/** 可选查看权探测：不抛错，只用于裁剪工单详情里的关联单据段。 */
async function allows(
  context: ContextOf,
  resource: 'inspectionOrders' | 'inventory',
  action: string,
): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: resource },
    action,
  });
  return decision.effect !== 'deny';
}

function actorOf(context: ContextOf): string {
  const session = context.get('auth');
  if (session === null || session.user.id === undefined || session.user.id === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'workOrders',
      message: 'An authenticated user is required.',
    });
  }
  return String(session.user.id);
}

/** R-079：同一次请求的所有操作记录共用一个 requestId；幂等键优先，缺失取框架标识。 */
function requestIdOf(context: ContextOf): string {
  return context.req.header('Idempotency-Key') ?? getRequestId(context);
}

const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const optionalId = z.string().min(1).max(64).optional();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

/** RS-MFG-012：复制工单的请求体；无 body 或只带 demandDate。 */
export const CopyWorkOrderBody = z.object({
  demandDate: date.optional(),
});

export const InternalListQuery = z.object({
  status: z.string().max(16).optional(),
  demandDateFrom: date.optional(),
  demandDateTo: date.optional(),
  page,
  pageSize,
});
export const WorkOrderListQuery = z.object({
  status: z.string().max(16).optional(),
  salesOrderId: optionalId,
  productId: optionalId,
  // RS-MFG-015：内部生产单详情按来源单收窄其下工单。
  internalProductionOrderId: optionalId,
  from: date.optional(),
  to: date.optional(),
  page,
  pageSize,
});
const InternalLineBody = z.object({
  section: z.enum(['product', 'material']),
  itemId: z.string().min(1).max(64),
  bomId: optionalId.nullable(),
  plannedQty: z.number(),
  note: z.string().max(500).nullable().optional(),
});
export const CreateInternalBody = z.object({
  demandDate: date.nullable().optional(),
  productionDepartmentId: z.string().min(1).max(64),
  productionUserId: z.string().min(1).max(64),
  salesOrderId: optionalId.nullable(),
  remark: z.string().max(1000).optional(),
  lines: z.array(InternalLineBody),
});
export const UpdateInternalBody = CreateInternalBody.partial().passthrough();
const IssueOperationBody = z.object({
  operationId: z.string().min(1).max(64),
  planQty: z.number(),
});
const IssueRouteBody = z.object({
  processRouteId: optionalId.nullable(),
  operations: z.array(IssueOperationBody).optional(),
});
/** R-155 S2：下达可选带工艺流程与工序；S5 增加按成品映射 routesByItemId。空 body 仍合法，所以不进 apiValidator。 */
export const IssueInternalBody = z.object({
  processRouteId: optionalId.nullable(),
  operations: z.array(IssueOperationBody).optional(),
  routesByItemId: z.record(
    z.string().min(1).max(64),
    IssueRouteBody,
  ).optional(),
});
export const CreateWorkOrderBody = z.object({
  productId: z.string().min(1).max(64),
  planQty: z.number(),
  name: z.string().trim().max(128).nullable().optional(),
  plannedStartAt: z.string().datetime({ offset: true }).nullable().optional(),
  plannedEndAt: z.string().datetime({ offset: true }).nullable().optional(),
  ownerUserId: z.string().max(64).nullable().optional(),
  sourceKey: z.string().max(64).nullable().optional(),
  demandDate: date.nullable().optional(),
  salesOrderId: optionalId.nullable(),
  priority: z.string().max(32).nullable().optional(),
  remark: z.string().max(1000).optional(),
  processRouteId: optionalId.nullable(),
  operations: z.array(z.object({
    operationId: z.string().min(1).max(64),
    planQty: z.number(),
  })).optional(),
}).passthrough();

/** R-099 一步完工检验并入库：仓库必填由服务层在业务校验之后回 422，schema 不先挡。 */
export const FqcAndReceiveBody = z.object({
  warehouseId: z.string().min(1).max(64).optional(),
  batchNo: z.string().max(64).optional(),
});

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});
const unprocessable = objectResponse(
  z.object({ error: z.object({ reason: z.string(), message: z.string() }) }),
  'The request violates a production rule (422).',
);
const paged = objectResponse(
  z.object({
    items: z.array(z.object({ id: z.string() }).passthrough()),
    total: z.number(), page: z.number(), pageSize: z.number(),
  }),
  'One page of production records.',
);

/**
 * R-023 W3-3：内部生产单四端点、工单六端点 + 工序重启。
 * 没有 DELETE 与作废端点；已下达工单不接受 lockedBomId / lockedBomVersion，回 422。
 */
export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const orders = app.container.resolve(productionOrdersToken);
  const fqcReceive = app.container.resolve(fqcReceiveToken);

  for (const base of [
    '/internal-production-orders', '/internal-production-orders/*',
    '/work-orders', '/work-orders/*',
  ]) {
    router.use(base, auth.required(), authz.middleware());
  }

  router.get(
    '/internal-production-orders',
    describeRoute({
      tags: ['MES internal production orders'],
      summary: 'List internal production orders (without lines)',
      operationId: 'listInternalProductionOrders',
      responses: {
        '200': paged, '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'internalProductionOrders', 'view');
      await next();
    },
    apiValidator('query', InternalListQuery),
    async (context) => {
      await authorize(context, 'internalProductionOrders', 'view');
      const query = context.req.valid('query') as InternalQuery;
      const result = await withMappedErrors(context, () => orders.listInternal(query));
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/internal-production-orders/:id',
    describeRoute({
      tags: ['MES internal production orders'],
      summary: 'Read one internal production order with its lines',
      operationId: 'getInternalProductionOrder',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The order'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'internalProductionOrders', 'view');
      const row = await withMappedErrors(context, () =>
        orders.detailInternal(context.req.param('id')));
      return context.json(row);
    },
  );

  router.post(
    '/internal-production-orders',
    describeRoute({
      tags: ['MES internal production orders'],
      summary: 'Create a draft internal production order',
      operationId: 'createInternalProductionOrder',
      responses: {
        '201': objectResponse(z.object({ id: z.string() }).passthrough(), 'The created order'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'internalProductionOrders', 'create');
      await next();
    },
    apiValidator('json', CreateInternalBody),
    async (context) => {
      await authorize(context, 'internalProductionOrders', 'create');
      const row = await withMappedErrors(context, () =>
        orders.createInternal(context.req.valid('json') as never, actorOf(context), requestIdOf(context)));
      return context.json(row, 201);
    },
  );

  router.patch(
    '/internal-production-orders/:id',
    describeRoute({
      tags: ['MES internal production orders'],
      summary: 'Update a draft internal production order, replacing all lines',
      operationId: 'updateInternalProductionOrder',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The updated order'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '404': apiErrorResponse(404),
        '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'internalProductionOrders', 'update');
      await next();
    },
    apiValidator('json', UpdateInternalBody),
    async (context) => {
      await authorize(context, 'internalProductionOrders', 'update');
      const row = await withMappedErrors(context, () =>
        orders.updateInternal(context.req.param('id'), context.req.valid('json') as never, actorOf(context), requestIdOf(context)));
      return context.json(row);
    },
  );

  router.post(
    '/internal-production-orders/:id/issue',
    describeRoute({
      tags: ['MES internal production orders'],
      summary: 'Issue an internal production order into work orders (locks BOM version)',
      description:
        'Optionally carries processRouteId and operations[{operationId, planQty}], or routesByItemId[itemId] = { processRouteId?, operations? } per product line, to bring in workflow operations; validation reuses the POST /work-orders rules.',
      operationId: 'issueInternalProductionOrder',
      responses: {
        '200': objectResponse(z.object({ workOrderIds: z.array(z.string()) }), 'The issued work orders'),
        '400': apiErrorResponse(400),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'internalProductionOrders', 'issue');
      const raw: unknown = await context.req.json().catch(() => undefined);
      const parsed = IssueInternalBody.safeParse(raw ?? {});
      if (!parsed.success) {
        // 空 body 合法所以不走 apiValidator；形状不对时按框架同款 INVALID_INPUT 回 400。
        throw new ApiError({
          status: 'INVALID_ARGUMENT',
          reason: 'INVALID_INPUT',
          domain: 'app',
          message: 'The issue body accepts processRouteId, operations[{operationId, planQty}] and routesByItemId[itemId] = { processRouteId?, operations? }.',
        });
      }
      const result = await withMappedErrors(context, () =>
        orders.issueInternal(
          context.req.param('id'), actorOf(context), requestIdOf(context), parsed.data,
        ));
      return context.json(result);
    },
  );

  router.post(
    '/internal-production-orders/:id/complete',
    describeRoute({
      tags: ['MES internal production orders'],
      summary: 'Mark an issued internal production order as production completed',
      description:
        'Requires internalProductionOrders.complete. Only an issued order can complete; every work order under it must already be completed, otherwise 422 INTERNAL_ORDER_NOT_COMPLETED.',
      operationId: 'completeInternalProductionOrder',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The completed order'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'internalProductionOrders', 'complete');
      const row = await withMappedErrors(context, () =>
        orders.completeInternal(context.req.param('id'), actorOf(context), requestIdOf(context)));
      return context.json(row);
    },
  );

  router.get(
    '/work-orders',
    describeRoute({
      tags: ['MES work orders'],
      summary: 'List work orders (no price columns)',
      operationId: 'listWorkOrders',
      responses: {
        '200': paged, '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'workOrders', 'view');
      await next();
    },
    apiValidator('query', WorkOrderListQuery),
    async (context) => {
      await authorize(context, 'workOrders', 'view');
      const query = context.req.valid('query') as WorkOrderQuery;
      const result = await withMappedErrors(context, () => orders.listWorkOrders(query));
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/work-orders/:id',
    describeRoute({
      tags: ['MES work orders'],
      summary: 'Read one work order with operations, locked BOM and sales order summary',
      operationId: 'getWorkOrder',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The work order'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'workOrders', 'view');
      const visibility = {
        inspections: await allows(context, 'inspectionOrders', 'view'),
        stock: await allows(context, 'inventory', 'stockView'),
      };
      const row = await withMappedErrors(context, () =>
        orders.detailWorkOrder(context.req.param('id'), visibility));
      return context.json(row);
    },
  );

  router.post(
    '/work-orders',
    describeRoute({
      tags: ['MES work orders'],
      summary: 'Create a work order issued now, locking the BOM version as of demandDate or today',
      description:
        'Requires workOrders.create. Operations, when given, must come from processRouteSteps of the given process route. lockedBomId and lockedBomVersion are not editable and return 422 WO_NOT_EDITABLE.',
      operationId: 'createWorkOrder',
      responses: {
        '201': objectResponse(z.object({ id: z.string() }).passthrough(), 'The created work order'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'workOrders', 'create');
      await next();
    },
    apiValidator('json', CreateWorkOrderBody),
    async (context) => {
      await authorize(context, 'workOrders', 'create');
      const body = context.req.valid('json') as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(body, 'lockedBomId') ||
          Object.prototype.hasOwnProperty.call(body, 'lockedBomVersion')) {
        throw apiError(
          new ProductionRuleError('not-editable', 'lockedBom'),
          getRequestTranslator(context),
          getRequestLocale(context) ?? 'zh-CN',
        );
      }
      const row = await withMappedErrors(context, () =>
        orders.createWorkOrder(body as never, actorOf(context), operationLogCallOf(context)));
      return context.json(row, 201);
    },
  );

  const operate = (action: WorkOrderAction) => async (context: ContextOf) => {
    await authorize(context, 'workOrders', 'operate');
    const row = await withMappedErrors(context, () =>
      orders.operateWorkOrder(
        String(context.req.param('id')), action, operationLogCallOf(context)));
    return context.json(row);
  };

  router.post(
    '/work-orders/:id/online',
    describeRoute({
      tags: ['MES work orders'], summary: 'Start a work order (issued → online)',
      operationId: 'onlineWorkOrder',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The work order'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    operate('online'),
  );
  router.post(
    '/work-orders/:id/complete',
    describeRoute({
      tags: ['MES work orders'], summary: 'Complete a work order (online → completed)',
      description: 'All operations must have reached their planned good + bad quantity.',
      operationId: 'completeWorkOrder',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The work order'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    operate('complete'),
  );
  router.post(
    '/work-orders/:id/close',
    describeRoute({
      tags: ['MES work orders'], summary: 'Close a work order (completed → closed)',
      operationId: 'closeWorkOrder',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The work order'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    operate('close'),
  );

  // RS-MFG-012：复制工单。要 create 与 view 两个动作；无 body 或只带 demandDate，
  // 所以请求体不进 apiValidator（空 body 合法），授权之后按 quality.ts 的写法宽松读取。
  router.post(
    '/work-orders/:id/copy',
    describeRoute({
      tags: ['MES work orders'],
      summary: 'Copy a work order into a new issued one without reports',
      description:
        'Requires workOrders.create and workOrders.view. The new order carries a new docNo, status issued, the copied plan/demand/priority/owner, the locked BOM and operation rows; reports and good counts stay at zero. A closed source returns 422 WORK_ORDER_NOT_COPYABLE.',
      operationId: 'copyWorkOrder',
      responses: {
        '201': objectResponse(z.object({ id: z.string() }).passthrough(), 'The new work order'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '404': apiErrorResponse(404),
        '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'workOrders', 'create');
      await authorize(context, 'workOrders', 'view');
      const raw: unknown = await context.req.json().catch(() => undefined);
      const parsed = CopyWorkOrderBody.safeParse(raw ?? {});
      if (!parsed.success) {
        // 空 body 合法所以不走 apiValidator；形状不对时按框架同款 INVALID_INPUT 回 400。
        throw new ApiError({
          status: 'INVALID_ARGUMENT',
          reason: 'INVALID_INPUT',
          domain: 'app',
          message: 'The copy body accepts only demandDate (YYYY-MM-DD).',
        });
      }
      const row = await withMappedErrors(context, () =>
        orders.copyWorkOrder(
          context.req.param('id'), parsed.data, actorOf(context), operationLogCallOf(context)));
      return context.json(row, 201);
    },
  );

  // R-099：一步做完「完工检验并入库」。只认最窄动作 workOrders.fqcAndReceive（管理员直通，
  // 仓管由种子持有）；授权先于请求体校验，任何一步失败整事务回滚。
  router.post(
    '/work-orders/:id/fqc-and-receive',
    describeRoute({
      tags: ['MES work orders'],
      summary: 'Create a passed FQC inspection and post a linked production receipt in one transaction',
      description:
        'Requires workOrders.fqcAndReceive. Uses the last operation accumulated good quantity, creates a passed FQC sourced from the work order, creates a production receipt linked to it and posts it. Any failure rolls back all writes. No other grant action is checked.',
      operationId: 'fqcAndReceiveWorkOrder',
      responses: {
        '201': objectResponse(
          z.object({
            inspectionId: z.string(), inspectionDocNo: z.string(),
            stockDocId: z.string(), stockDocNo: z.string(),
          }),
          'The created inspection and posted stock document',
        ),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '404': apiErrorResponse(404),
        '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'workOrders', 'fqcAndReceive');
      await next();
    },
    apiValidator('json', FqcAndReceiveBody),
    async (context) => {
      await authorize(context, 'workOrders', 'fqcAndReceive');
      const body = context.req.valid('json');
      const log = operationLogCallOf(context);
      const row = await withMappedErrors(context, () => fqcReceive.fqcAndReceive(
        context.req.param('id'),
        { warehouseId: body.warehouseId, batchNo: body.batchNo },
        { id: log.actor.actorId, name: log.actor.actorName, requestId: log.requestId },
      ));
      return context.json(row, 201);
    },
  );

  router.post(
    '/work-orders/:id/operations/:operationId/reopen',
    describeRoute({
      tags: ['MES work orders'],
      summary: 'Reopen one completed operation of an online work order',
      description: 'increments reopenCount and keeps the accumulated quantities.',
      operationId: 'reopenWorkOrderOperation',
      responses: {
        '200': objectResponse(z.object({ id: z.string() }).passthrough(), 'The work order'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorize(context, 'workOrders', 'operate');
      const row = await withMappedErrors(context, () =>
        orders.reopenOperation(
          context.req.param('id'), context.req.param('operationId'), operationLogCallOf(context)));
      return context.json(row);
    },
  );

  return new Hono().route('/', router);
});
