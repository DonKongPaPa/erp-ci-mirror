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
  ApiError,
  apiErrorResponse,
  apiValidator,
  defineApiRoutes,
  describeRoute,
  resolver,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { Hono, type Context } from 'hono';

import { redactOperationLogs } from '../operation-log-redaction.js';
import {
  OPERATION_LOG_DOC_TYPES,
  type OperationLogDocType,
} from '../operation-logs-resources.js';
import {
  operationLogServiceToken,
  type OperationLogQuery,
  type OperationLogService,
} from '../providers/operation-logs.js';
import {
  DocLogParam,
  OperationLogListSchema,
} from './operation-logs-schemas.js';

type LogContext = Context<AuthEnv & AuthorizationEnv>;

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
  '500': apiErrorResponse(500),
} as const;

function apiError(
  status: 'PERMISSION_DENIED' | 'NOT_FOUND' | 'INVALID_ARGUMENT',
  reason: string,
  message: string,
): ApiError {
  return new ApiError({
    status,
    reason,
    domain: 'operationLogs',
    message,
  });
}

/** 先授权后读内容：403 的错误体没有任何记录内容，也不回显单据号。 */
function forbidden(reason: 'OPLOG_DOC_FORBIDDEN' | 'OPLOG_QUERY_FORBIDDEN'): ApiError {
  return apiError(
    'PERMISSION_DENIED',
    reason,
    'You do not have permission to read these operation logs.',
  );
}

function notFound(reason: string): ApiError {
  return apiError('NOT_FOUND', reason, 'That document does not exist.');
}

/** page / pageSize 不在 1–100 时用本片的规则码，而不是框架通用校验文案。 */
function pageOf(context: LogContext): { page: number; pageSize: number } {
  const raw = context.req.query();
  const page = raw.page === undefined ? 1 : Number(raw.page);
  const pageSize = raw.pageSize === undefined ? 20 : Number(raw.pageSize);
  if (
    !Number.isInteger(page) || page < 1 || page > 100 ||
    !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100
  ) {
    throw apiError('INVALID_ARGUMENT', 'OPLOG_PAGE_INVALID', 'page and pageSize must be between 1 and 100.');
  }
  return { page, pageSize };
}

function filtersOf(context: LogContext): OperationLogQuery {
  const raw = context.req.query();
  return {
    ...(raw.actorId === undefined ? {} : { actorId: raw.actorId }),
    ...(raw.docType === undefined ? {} : { docType: raw.docType }),
    ...(raw.action === undefined ? {} : { action: raw.action }),
    ...(raw.from === undefined ? {} : { from: raw.from }),
    ...(raw.to === undefined ? {} : { to: raw.to }),
  };
}

/** 价格 / 金额的可见性：持有该单据类型全部价格动作才回改前改后值；缺一个就裁。 */
async function priceAllowed(
  context: LogContext,
  config: OperationLogDocType,
): Promise<boolean> {
  if (config.priceActions.length === 0 || config.priceResource === undefined) return false;
  for (const action of config.priceActions) {
    const decision = await context.get('authz').authorize({
      resource: { type: 'composite', id: config.priceResource },
      action,
    });
    if (decision.effect === 'deny') return false;
  }
  return true;
}

/**
 * R-079 的两个只读端点：单据详情入口先按本单读动作授权、再按本单范围判定；
 * 全局查询先按新窄动作授权。没有 PATCH / DELETE，记录只追加。
 * 两个端点都在服务端按价格动作裁剪 changeSummary。
 */
export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const service: OperationLogService = app.container.resolve(operationLogServiceToken);

    for (const base of ['/operation-logs', '/operation-logs/*']) {
      router.use(base, auth.required(), authz.middleware());
    }

    router.get(
      '/operation-logs/doc/:docType/:docId',
      describeRoute({
        tags: ['Operation logs'],
        summary: 'Read the operation log of one document',
        description: 'Requires the document type own view action and the same record scope as the document detail endpoint. Out-of-scope documents return the same 404 as the detail endpoint.',
        operationId: 'getDocumentOperationLogs',
        responses: {
          '200': objectResponse(OperationLogListSchema, 'One page of operation logs'),
          ...errors,
        },
      }),
      apiValidator('param', DocLogParam),
      async (context) => {
        const { docType, docId } = context.req.valid('param');
        const config = OPERATION_LOG_DOC_TYPES[docType];
        if (config === undefined) throw notFound('OPLOG_NOT_FOUND');
        const decision = await context.get('authz').authorize({
          resource: { type: 'composite', id: config.resource },
          action: config.action,
        });
        if (decision.effect === 'deny') throw forbidden('OPLOG_DOC_FORBIDDEN');
        const policy = decision.conditions?.database?.[config.collection];
        const { page, pageSize } = pageOf(context);
        const result = await service.doc(config, docId, policy, page, pageSize);
        if (result === undefined) throw notFound(config.notFoundReason);
        const allowPrices = await priceAllowed(context, config);
        return context.json({
          ...result,
          items: redactOperationLogs(result.items, () => allowPrices),
        });
      },
    );

    router.get(
      '/operation-logs/query',
      describeRoute({
        tags: ['Operation logs'],
        summary: 'Query operation logs across documents',
        description: 'Requires operationLogs.query (admin by default). Returns only the OperationLog keys; never email, phone, department or IP.',
        operationId: 'queryOperationLogs',
        responses: {
          '200': objectResponse(OperationLogListSchema, 'One page of operation logs'),
          ...errors,
        },
      }),
      async (context) => {
        const decision = await context.get('authz').authorize({
          resource: { type: 'composite', id: 'operationLogs' },
          action: 'query',
        });
        if (decision.effect === 'deny') throw forbidden('OPLOG_QUERY_FORBIDDEN');
        const { page, pageSize } = pageOf(context);
        const result = await service.query(filtersOf(context), page, pageSize);
        // 每条按自己的 docType 判价格动作：管理员（unrestricted）天然全通过，不裁；
        // 只拿 operationLogs.query 的角色没有价格动作，一律裁。
        const prices = new Map<string, boolean>();
        for (const config of Object.values(OPERATION_LOG_DOC_TYPES)) {
          prices.set(config.docType, await priceAllowed(context, config));
        }
        return context.json({
          ...result,
          items: redactOperationLogs(result.items, (docType) => prices.get(docType) ?? false),
        });
      },
    );

    return new Hono().route('/', router);
  },
);
