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
import { z } from 'zod';

import { assertLegacyDocumentWritable } from '../legacy-doc-readonly.js';
import { redactChangeSummary } from '../operation-log-redaction.js';
import { OPERATION_LOG_DOC_TYPES } from '../operation-logs-resources.js';
import {
  DocumentCorrectionRuleError,
  documentCorrectionsServiceToken,
  type CorrectionView,
  type DocumentCorrectionRuleCode,
} from '../providers/document-corrections.js';
import {
  CorrectionDetailResponse,
  CorrectionIdParam,
  CorrectionListQuery,
  CorrectionListResponse,
  CreateCorrectionBody,
  WithdrawCorrectionBody,
} from './document-correction-schemas.js';

/**
 * R-080 一期第二片：更正申请四条端点。每条 handler 先授权、后读内容；
 * 请求路径先授权 documentCorrections.request，读路径先判 review / view。
 * 写请求校验 Origin 与幂等键，不提供修改与删除。
 */
type CorrectionContext = Context<AuthEnv & AuthorizationEnv>;

const RULE_STATUS: Readonly<
  Record<DocumentCorrectionRuleCode, { status: ApiErrorStatus; httpStatus?: 422 }>
> = {
  'doc-type-unsupported': { status: 'INVALID_ARGUMENT', httpStatus: 422 },
  'doc-not-found': { status: 'NOT_FOUND' },
  'doc-forbidden': { status: 'PERMISSION_DENIED' },
  'status-not-allowed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'in-progress': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'no-approver': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'not-found': { status: 'NOT_FOUND' },
  'not-withdrawable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'field-not-correctable': { status: 'INVALID_ARGUMENT', httpStatus: 422 },
  'field-type-mismatch': { status: 'INVALID_ARGUMENT', httpStatus: 422 },
  'source-changed': { status: 'ABORTED' },
};

const RULE_REASON: Readonly<Record<DocumentCorrectionRuleCode, string>> = {
  'doc-type-unsupported': 'DOC_CORRECTION_DOC_TYPE_UNSUPPORTED',
  'doc-not-found': 'CORRECTION_DOC_NOT_FOUND',
  'doc-forbidden': 'CORRECTION_DOC_FORBIDDEN',
  'status-not-allowed': 'DOC_CORRECTION_STATUS_NOT_ALLOWED',
  'in-progress': 'CORRECTION_IN_PROGRESS',
  'no-approver': 'CORRECTION_NO_APPROVER',
  'not-found': 'CORRECTION_NOT_FOUND',
  'not-withdrawable': 'CORRECTION_NOT_WITHDRAWABLE',
  'field-not-correctable': 'DOC_CORRECTION_FIELD_NOT_CORRECTABLE',
  'field-type-mismatch': 'CORRECTION_FIELD_TYPE_MISMATCH',
  'source-changed': 'DOC_CORRECTION_SOURCE_CHANGED',
};

const camelOf = (code: string): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

function apiError(
  status: ApiErrorStatus,
  reason: string,
  message: string,
  httpStatus?: 422,
): ApiError {
  return new ApiError({
    status,
    reason,
    domain: 'documentCorrections',
    message,
    ...(httpStatus === undefined ? {} : { httpStatus }),
  });
}

function ruleError(
  error: DocumentCorrectionRuleError,
  translate: Translator,
  locale: string,
): ApiError {
  const spec = RULE_STATUS[error.code];
  const reason = error.code === 'doc-not-found'
    ? (error.detail ?? RULE_REASON[error.code])
    : RULE_REASON[error.code];
  return new ApiError({
    status: spec.status,
    reason,
    domain: 'documentCorrections',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`documentCorrections.errors.${camelOf(error.code)}`, {
        defaultValue: error.message,
      }),
    },
    ...(spec.httpStatus === undefined ? {} : { httpStatus: spec.httpStatus }),
    cause: error,
  });
}

const objectResponse = (
  schema: Parameters<typeof resolver>[0],
  description: string,
) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

const unprocessable = objectResponse(
  z.object({ error: z.object({ reason: z.string(), message: z.string() }) }),
  'The request violates a correction rule (422).',
);

const errors = {
  '400': apiErrorResponse(400),
  '401': apiErrorResponse(401),
  '403': apiErrorResponse(403),
  '404': apiErrorResponse(404),
  '422': unprocessable,
} as const;

/** 姓名快照只取 id / name 两个键；服务账号不能走业务端点。 */
function actorOf(context: CorrectionContext): {
  readonly id: string; readonly name: string; readonly requestId: string;
} {
  const user = context.get('auth')?.user;
  if (user?.id === undefined || String(user.id).length === 0) {
    throw apiError('UNAUTHENTICATED', 'AUTHENTICATION_REQUIRED', 'An authenticated user is required.');
  }
  if ((user as { kind?: unknown }).kind === 'service') {
    throw apiError('PERMISSION_DENIED', 'SERVICE_ACCOUNT_NOT_ALLOWED', 'Service accounts cannot use correction endpoints.');
  }
  return {
    id: String(user.id),
    name: String(user.name ?? user.id),
    requestId: context.req.header('Idempotency-Key')?.trim() || getRequestId(context),
  };
}

function requireOrigin(context: CorrectionContext): void {
  const origin = context.req.header('origin');
  if (origin === undefined || origin.trim().length === 0) {
    throw apiError(
      'PERMISSION_DENIED',
      'INVALID_CSRF_ORIGIN',
      'The request origin is not trusted for a cookie-authenticated write.',
    );
  }
}

async function decide(
  context: CorrectionContext,
  action: 'request' | 'view' | 'review',
): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'documentCorrections' },
    action,
  });
  return decision.effect !== 'deny';
}

/** review 看全部；只有 view 时申请人只看自己的；两者都没有回 403。 */
async function readAll(context: CorrectionContext): Promise<boolean> {
  if (await decide(context, 'review')) return true;
  if (await decide(context, 'view')) return false;
  throw apiError('PERMISSION_DENIED', 'CORRECTION_VIEW_FORBIDDEN', 'You do not have permission to read correction requests.');
}

/**
 * #485 路由顺序：带请求体 / 查询串的端点在参数校验之前先授权。
 * 与处理函数里同一套动作、同一段错误文案；授权目标不依赖已校验入参，无需豁免。
 * 与主线一致写成工厂调用（authorizeFirst('…')），守门才能识别为授权中间件。
 */
const authorizeFirst = (action: 'request' | 'read') =>
  async (context: CorrectionContext, next: () => Promise<void>): Promise<void> => {
    if (action === 'request') {
      if (!(await decide(context, 'request'))) {
        throw apiError('PERMISSION_DENIED', 'CORRECTION_REQUEST_FORBIDDEN', 'You do not have permission to request a correction.');
      }
    } else {
      await readAll(context);
    }
    await next();
  };

/** 明细里的价格 / 金额按被更正单据的价格动作裁；没有动作只回 { field, changed: true }。 */
async function redactView(context: CorrectionContext, view: CorrectionView): Promise<CorrectionView> {
  const config = view.docType === null ? undefined : OPERATION_LOG_DOC_TYPES[view.docType];
  if (config === undefined || config.priceResource === undefined || config.priceActions.length === 0) {
    return view;
  }
  for (const action of config.priceActions) {
    const decision = await context.get('authz').authorize({
      resource: { type: 'composite', id: config.priceResource },
      action,
    });
    if (decision.effect === 'deny') {
      return { ...view, details: redactChangeSummary(view.details, false) };
    }
  }
  return { ...view, details: redactChangeSummary(view.details, true) };
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const service = app.container.resolve(documentCorrectionsServiceToken);
  const database = app.container.resolve(databaseManagerToken);

  for (const base of ['/document-corrections', '/document-corrections/*']) {
    router.use(base, auth.required(), authz.middleware());
  }

  router.post(
    '/document-corrections',
    describeRoute({
      tags: ['Document corrections'],
      summary: 'Request a correction for a submitted document',
      operationId: 'createDocumentCorrection',
      responses: {
        '201': objectResponse(CorrectionDetailResponse, 'The correction request and its approval'),
        ...errors,
      },
    }),
    authorizeFirst('request'),
    apiValidator('json', CreateCorrectionBody),
    async (context) => {
      if (!(await decide(context, 'request'))) {
        throw apiError('PERMISSION_DENIED', 'CORRECTION_REQUEST_FORBIDDEN', 'You do not have permission to request a correction.');
      }
      requireOrigin(context);
      const actor = actorOf(context);
      const body = context.req.valid('json');
      const config = OPERATION_LOG_DOC_TYPES[body.docType];
      if (config !== undefined) {
        await assertLegacyDocumentWritable(database, config.table, body.docId);
      }
      try {
        const created = await service.create(body, actor, async () => {
          if (config === undefined) return;
          const decision = await context.get('authz').authorize({
            resource: { type: 'composite', id: config.resource },
            action: config.action,
          });
          if (decision.effect === 'deny') throw new DocumentCorrectionRuleError('doc-forbidden');
        });
        return context.json({ data: created }, 201);
      } catch (error) {
        if (error instanceof DocumentCorrectionRuleError) {
          throw ruleError(
            error,
            getRequestTranslator(context),
            getRequestLocale(context) ?? 'zh-CN',
          );
        }
        throw error;
      }
    },
  );

  router.get(
    '/document-corrections',
    describeRoute({
      tags: ['Document corrections'],
      summary: 'List correction requests (own records, or all for reviewers)',
      operationId: 'listDocumentCorrections',
      responses: {
        '200': objectResponse(CorrectionListResponse, 'One page of correction requests'),
        ...errors,
      },
    }),
    authorizeFirst('read'),
    apiValidator('query', CorrectionListQuery),
    async (context) => {
      const all = await readAll(context);
      const raw = context.req.valid('query');
      const page = await service.list({
        ...(raw.docType === undefined ? {} : { docType: raw.docType }),
        ...(raw.docId === undefined ? {} : { docId: raw.docId }),
        ...(raw.status === undefined ? {} : { status: raw.status }),
        page: raw.page ?? 1,
        pageSize: raw.pageSize ?? 20,
      }, actorOf(context), all);
      return context.json({
        ...page,
        items: await Promise.all(page.items.map((item) => redactView(context, item))),
      });
    },
  );

  router.get(
    '/document-corrections/:id',
    describeRoute({
      tags: ['Document corrections'],
      summary: 'Read one correction request',
      operationId: 'getDocumentCorrection',
      responses: {
        '200': objectResponse(CorrectionDetailResponse, 'The correction request'),
        ...errors,
      },
    }),
    apiValidator('param', CorrectionIdParam),
    async (context) => {
      const all = await readAll(context);
      const { id } = context.req.valid('param');
      const found = await service.find(id, actorOf(context), all);
      if (found === undefined) throw apiError('NOT_FOUND', 'CORRECTION_NOT_FOUND', 'That correction request does not exist.');
      return context.json({ data: await redactView(context, found) });
    },
  );

  router.post(
    '/document-corrections/:id/withdraw',
    describeRoute({
      tags: ['Document corrections'],
      summary: 'Withdraw a correction request before anyone acts on it',
      operationId: 'withdrawDocumentCorrection',
      responses: {
        '200': objectResponse(CorrectionDetailResponse, 'The withdrawn correction request'),
        ...errors,
      },
    }),
    apiValidator('param', CorrectionIdParam),
    authorizeFirst('request'),
    apiValidator('json', WithdrawCorrectionBody),
    async (context) => {
      if (!(await decide(context, 'request'))) {
        throw apiError('PERMISSION_DENIED', 'CORRECTION_REQUEST_FORBIDDEN', 'You do not have permission to withdraw a correction request.');
      }
      requireOrigin(context);
      const { id } = context.req.valid('param');
      const { reason } = context.req.valid('json');
      try {
        return context.json({ data: await service.withdraw(id, reason, actorOf(context)) });
      } catch (error) {
        if (error instanceof DocumentCorrectionRuleError) {
          throw ruleError(
            error,
            getRequestTranslator(context),
            getRequestLocale(context) ?? 'zh-CN',
          );
        }
        throw error;
      }
    },
  );

  return new Hono().route('/', router);
});
