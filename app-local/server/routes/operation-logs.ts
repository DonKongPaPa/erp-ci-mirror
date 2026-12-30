import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  authorizationToken,
  type AuthorizationEnv,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import { databaseManagerToken } from '@nocobase/db';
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

import { resolveDocReadAccess } from '../operation-log-read-access.js';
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
  LogQuery,
  OperationLogListSchema,
  OperationLogOptionsSchema,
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

/** 先授权后校验与读内容：没有 operationLogs.query 的请求一律先 403。 */
function requireQuery(): (
  context: LogContext,
  next: () => Promise<void>,
) => Promise<void> {
  return async (context, next) => {
    const decision = await context.get('authz').authorize({
      resource: { type: 'composite', id: 'operationLogs' },
      action: 'query',
    });
    if (decision.effect === 'deny') throw forbidden('OPLOG_QUERY_FORBIDDEN');
    await next();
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
    const database = app.container.resolve(databaseManagerToken);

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
        // 「谁可以读」只在 resolveDocReadAccess 里判定；这里只翻译结论。
        const access = await resolveDocReadAccess(context, docType, docId, database);
        if (access.verdict === 'forbidden') throw forbidden('OPLOG_DOC_FORBIDDEN');
        if (access.verdict === 'not-found') throw notFound('OPLOG_NOT_FOUND');
        const { page, pageSize } = pageOf(context);
        const result = access.existenceChecked
          ? await service.logsOf(access.config.docType, docId, page, pageSize)
          : await service.doc(access.config, docId, access.policy, page, pageSize);
        if (result === undefined) throw notFound(access.config.notFoundReason);
        const allowPrices = await priceAllowed(context, access.config);
        return context.json({
          ...result,
          items: redactOperationLogs(result.items, () => allowPrices),
        });
      },
    );

    router.get(
      '/operation-logs/options',
      describeRoute({
        tags: ['Operation logs'],
        summary: 'List the filter options for operation logs',
        description: 'Requires operationLogs.query. Returns the registered document types and action codes, deduplicated and sorted.',
        operationId: 'getOperationLogOptions',
        responses: {
          '200': objectResponse(OperationLogOptionsSchema, 'Registered document types and action codes'),
          ...errors,
        },
      }),
      requireQuery(),
      async (context) => context.json(service.options()),
    );

    router.get(
      '/operation-logs/query',
      describeRoute({
        tags: ['Operation logs'],
        summary: 'Query operation logs across documents',
        description: 'Requires operationLogs.query (admin by default). from / to take YYYY-MM-DD (Asia/Shanghai whole day) or an ISO instant with a time zone offset precise to the second; to includes the whole second. q matches doc no., reason and actor name case-insensitively; order asc/desc sorts by time then id. Returns only the OperationLog keys; never email, phone, department or IP.',
        operationId: 'queryOperationLogs',
        responses: {
          '200': objectResponse(OperationLogListSchema, 'One page of operation logs'),
          ...errors,
        },
      }),
      requireQuery(),
      apiValidator('query', LogQuery),
      async (context) => {
        const valid = context.req.valid('query');
        const filters: OperationLogQuery = {
          ...(valid.actorId === undefined ? {} : { actorId: valid.actorId }),
          ...(valid.docType === undefined ? {} : { docType: valid.docType }),
          ...(valid.action === undefined ? {} : { action: valid.action }),
          ...(valid.from === undefined ? {} : { from: valid.from }),
          ...(valid.to === undefined ? {} : { to: valid.to }),
          ...(valid.q === undefined ? {} : { q: valid.q }),
          ...(valid.order === undefined ? {} : { order: valid.order }),
        };
        const { page, pageSize } = pageOf(context);
        const result = await service.query(filters, page, pageSize);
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
