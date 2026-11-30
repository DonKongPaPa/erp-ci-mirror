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
  ContactRangeQuery,
  ContactRecordPageSchema,
  ContactRecordViewSchema,
  ContactReportPageSchema,
  ContactReportQuery,
  CreateContactRecordBody,
  CustomerContactListQuery,
  FollowUpPageSchema,
  FollowUpQuery,
} from './contact-record-schemas.js';
import {
  ContactRecordRuleError,
  contactRecordServiceToken,
  type ContactRecordRuleCode,
} from '../providers/contact-records.js';

/**
 * 复刻补齐（客户经营与销售 第 3 条）：联系记录五个端点。
 *
 * 读 customerContactRecords 的 view，建 create；五个端点都先授权、后参数校验、后读内容。
 * 读侧不回 createdById；人员只回姓名。
 */
type ContactContext = Context<AuthEnv & AuthorizationEnv>;
type ContactAction = 'view' | 'create';
type ContactDecision = AuthorizationDecision<CompositeResourceConditions>;

const RESOURCE = { type: 'composite', id: 'customerContactRecords' } as const;

const RULE_STATUS: Readonly<
  Record<ContactRecordRuleCode, {
    readonly status: ApiErrorStatus;
    readonly httpStatus?: 422;
    readonly reason: string;
  }>
> = {
  invalid: { status: 'FAILED_PRECONDITION', httpStatus: 422, reason: 'CONTACT_RECORD_INVALID' },
  'not-found': { status: 'NOT_FOUND', reason: 'CONTACT_RECORD_NOT_FOUND' },
  'customer-not-found': { status: 'NOT_FOUND', reason: 'CUSTOMER_NOT_FOUND' },
  'method-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422, reason: 'CONTACT_METHOD_INVALID' },
};

const camelOf = (code: ContactRecordRuleCode): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

function contactApiError(
  error: unknown,
  translate: Translator,
  locale: string,
): ApiError {
  if (!(error instanceof ContactRecordRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: rule.reason,
    domain: 'customerContactRecords',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`contactRecords.errors.${camelOf(error.code)}`, {
        reason: error.detail ?? '',
        defaultValue: error.message,
      }),
    },
    metadata: error.detail === undefined ? undefined : { reason: error.detail },
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

async function authorizeContact(
  context: ContactContext,
  action: ContactAction,
): Promise<ContactDecision> {
  const decision = await context.get('authz').authorize({ resource: RESOURCE, action });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
  return decision;
}

function actorOf(context: ContactContext): string {
  const session = context.get('auth');
  if (session?.user === undefined) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'customerContactRecords',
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
  const service = app.container.resolve(contactRecordServiceToken);
  const database = app.container.resolve(databaseManagerToken);

  for (const base of ['/customers', '/customers/*', '/customer-contact-records', '/customer-contact-records/*']) {
    router.use(base, auth.required(), authz.middleware());
  }

  const authorizeFirst = (action: ContactAction) =>
    async (context: ContactContext, next: () => Promise<void>): Promise<void> => {
      await authorizeContact(context, action);
      await next();
    };

  const withMappedErrors = async <T>(
    context: ContactContext,
    work: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw contactApiError(
        error,
        getRequestTranslator(context),
        getRequestLocale(context) ?? 'zh-CN',
      );
    }
  };

  // 静态段必须在 /customers/:id 之前；本路由也先于 customers 路由登记。
  router.get(
    '/customers/follow-ups',
    describeRoute({
      tags: ['Contact records'],
      summary: 'Today follow-ups',
      operationId: 'listCustomerFollowUps',
      responses: {
        '200': objectResponse(FollowUpPageSchema, 'planned or done rows for today'),
        '400': apiErrorResponse(400),
        '401': apiErrorResponse(401),
        '403': apiErrorResponse(403),
      },
    }),
    authorizeFirst('view'),
    apiValidator('query', FollowUpQuery),
    async (context) => {
      const query = context.req.valid('query');
      const result = await withMappedErrors(context, () =>
        service.followUps(query.type, query),
      );
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/customers/:id/contact-records',
    describeRoute({
      tags: ['Contact records'],
      summary: 'List contact records of one customer',
      operationId: 'listCustomerContactRecords',
      responses: {
        '200': objectResponse(ContactRecordPageSchema, 'one page of contact records'),
        '400': apiErrorResponse(400),
        '401': apiErrorResponse(401),
        '403': apiErrorResponse(403),
        '404': apiErrorResponse(404),
      },
    }),
    authorizeFirst('view'),
    apiValidator('query', CustomerContactListQuery),
    async (context) => {
      const query = context.req.valid('query');
      const result = await withMappedErrors(context, () =>
        service.listForCustomer(context.req.param('id'), query),
      );
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.post(
    '/customers/:id/contact-records',
    describeRoute({
      tags: ['Contact records'],
      summary: 'Create a contact record',
      operationId: 'createCustomerContactRecord',
      responses: {
        '201': { description: 'created contact record' },
        '400': apiErrorResponse(400),
        '401': apiErrorResponse(401),
        '403': apiErrorResponse(403),
        '404': apiErrorResponse(404),
        '422': objectResponse(ContactRecordViewSchema, 'A contact record rule was violated (422)'),
      },
    }),
    authorizeFirst('create'),
    apiValidator('json', CreateContactRecordBody),
    async (context) => {
      const body = context.req.valid('json');
      const actorId = actorOf(context);
      const customerId = context.req.param('id');
      const result = await withMappedErrors(context, async () =>
        executeIdempotentMutation({
          connection: database.connection(),
          key: context.req.header('Idempotency-Key')?.trim() || getRequestId(context),
          principal: actorId,
          operation: 'createCustomerContactRecord',
          input: body,
          // 已过 authorizeFirst；重放也要再看一次当前权限。
          authorize: async () => { await authorizeContact(context, 'create'); },
          authorizeReplay: () => undefined,
          execute: async (tx) => service.createInTransaction(tx, customerId, body, actorId),
        }),
      );
      return context.json(result.data, 201);
    },
  );

  router.get(
    '/customer-contact-records/report',
    describeRoute({
      tags: ['Contact records'],
      summary: 'Contact record report',
      operationId: 'reportCustomerContactRecords',
      responses: {
        '200': objectResponse(ContactReportPageSchema, 'ten-column report rows'),
        '400': apiErrorResponse(400),
        '401': apiErrorResponse(401),
        '403': apiErrorResponse(403),
      },
    }),
    authorizeFirst('view'),
    apiValidator('query', ContactReportQuery),
    async (context) => {
      const query = context.req.valid('query');
      const result = await withMappedErrors(context, () => service.report(query));
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/customer-contact-records',
    describeRoute({
      tags: ['Contact records'],
      summary: 'List contact records by range',
      operationId: 'listCustomerContactRecordRange',
      responses: {
        '200': objectResponse(ContactRecordPageSchema, 'one page of contact records'),
        '400': apiErrorResponse(400),
        '401': apiErrorResponse(401),
        '403': apiErrorResponse(403),
      },
    }),
    authorizeFirst('view'),
    apiValidator('query', ContactRangeQuery),
    async (context) => {
      const query = context.req.valid('query');
      const result = await withMappedErrors(context, () =>
        service.listByRange(query.range, query),
      );
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  return new Hono().route('/', router);
});
