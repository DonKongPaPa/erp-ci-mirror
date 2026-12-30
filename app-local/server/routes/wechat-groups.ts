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
  resolver,
  type ApiErrorStatus,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { operationLogCallOf } from '../helpers/operation-log-call.js';
import {
  WechatGroupRuleError,
  wechatGroupsToken,
  type WechatGroupRuleCode,
} from '../providers/wechat-groups.js';
import {
  CreateWechatGroupBody,
  UpdateWechatGroupBody,
  WechatGroupChangeSchema,
  WechatGroupListQuery,
  WechatGroupSchema,
} from './wechat-group-schemas.js';

/**
 * R-001 S1：群客户对应表的四个端点（增、改、查、变更记录）。
 * 不提供删除：客户解绑走 `status=disabled`。
 *
 * 授权边界：
 * - POST / PATCH 要 `fqcWechatGroups.manage`（质量主管与 root）；
 * - GET 列表要 `fqcWechatGroups.view`；GET 变更记录要 `fqcWechatGroupChanges.view`
 *   （质量主管、root、质量员）；
 * - 响应只回契约列出的列，变更记录只回五项；没有消息正文、昵称与微信号。
 */
type WechatContext = Context<AuthEnv & AuthorizationEnv>;
type WechatDecision = AuthorizationDecision<CompositeResourceConditions>;
type WechatAction = 'view' | 'manage';

const RULE_STATUS: Readonly<
  Record<
    WechatGroupRuleCode,
    { readonly status: ApiErrorStatus; readonly reason: string }
  >
> = {
  duplicate: { status: 'ALREADY_EXISTS', reason: 'WECHAT_GROUP_DUPLICATE' },
  'not-found': { status: 'NOT_FOUND', reason: 'WECHAT_GROUP_NOT_FOUND' },
};

const objectResponse = (
  schema: Parameters<typeof resolver>[0],
  description: string,
) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

const listGroupsSchema = z.object({ data: z.array(WechatGroupSchema) });
const listChangesSchema = z.object({ data: z.array(WechatGroupChangeSchema) });
const oneGroupSchema = z.object({ data: WechatGroupSchema });

async function authorizeGroups(
  context: WechatContext,
  action: WechatAction,
): Promise<WechatDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'fqcWechatGroups' },
    action,
  });
  if (decision.effect === 'deny') {
    throw new AuthorizationDeniedError(decision);
  }
  return decision;
}

async function authorizeChanges(
  context: WechatContext,
): Promise<WechatDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'fqcWechatGroupChanges' },
    action: 'view',
  });
  if (decision.effect === 'deny') {
    throw new AuthorizationDeniedError(decision);
  }
  return decision;
}

function ruleError(error: unknown): ApiError {
  if (!(error instanceof WechatGroupRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: rule.reason,
    domain: 'quality',
    message: error.message,
    cause: error,
  });
}

const withMappedErrors = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw ruleError(error);
  }
};

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const service = app.container.resolve(wechatGroupsToken);

    for (const base of ['/quality/wechat-groups', '/quality/wechat-groups/*']) {
      router.use(base, auth.required(), authz.middleware());
    }

    const authorizeManageFirst =
      () =>
      async (
        context: WechatContext,
        next: () => Promise<void>,
      ): Promise<void> => {
        await authorizeGroups(context, 'manage');
        await next();
      };
    const authorizeViewFirst =
      () =>
      async (
        context: WechatContext,
        next: () => Promise<void>,
      ): Promise<void> => {
        await authorizeGroups(context, 'view');
        await next();
      };

    router.get(
      '/quality/wechat-groups',
      describeRoute({
        tags: ['Quality'],
        summary: 'List WeChat group-to-customer rows',
        description:
          'Requires fqcWechatGroups.view. Returns id, groupExternalId, customerName, status, note, updatedBy and updatedAt only. Optional status and groupExternalId filters.',
        operationId: 'listWechatGroups',
        responses: {
          '200': objectResponse(listGroupsSchema, 'The group rows'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeViewFirst(),
      apiValidator('query', WechatGroupListQuery),
      async (context) => {
        const query = context.req.valid('query');
        return context.json({ data: await service.list(query) });
      },
    );

    router.get(
      '/quality/wechat-groups/:id/changes',
      describeRoute({
        tags: ['Quality'],
        summary: 'List change records of one WeChat group row (newest first)',
        description:
          'Requires fqcWechatGroupChanges.view. Returns field, oldValue, newValue, changedBy and changedAt only.',
        operationId: 'listWechatGroupChanges',
        responses: {
          '200': objectResponse(
            listChangesSchema,
            'The change records, newest first',
          ),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeChanges(context);
        await next();
      },
      async (context) => {
        const id = context.req.param('id');
        const changes = await withMappedErrors(() => service.changes(id));
        return context.json({ data: changes });
      },
    );

    router.post(
      '/quality/wechat-groups',
      describeRoute({
        tags: ['Quality'],
        summary: 'Register one WeChat group to a customer',
        description:
          'Requires fqcWechatGroups.manage. A duplicate (channel, groupExternalId) answers 409 WECHAT_GROUP_DUPLICATE. Writes one change record in the same transaction.',
        operationId: 'createWechatGroup',
        responses: {
          '201': objectResponse(oneGroupSchema, 'The created group row'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '409': apiErrorResponse(409),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeManageFirst(),
      apiValidator('json', CreateWechatGroupBody),
      async (context) => {
        const body = context.req.valid('json');
        const row = await withMappedErrors(() =>
          service.create(body, operationLogCallOf(context)),
        );
        return context.json({ data: row }, 201);
      },
    );

    router.patch(
      '/quality/wechat-groups/:id',
      describeRoute({
        tags: ['Quality'],
        summary:
          'Change the customer name, note or status of one WeChat group row',
        description:
          'Requires fqcWechatGroups.manage. Only customerName, note and status can change; groupExternalId and channel are immutable. Disabling is status=disabled and keeps the row. Writes one change record per changed field in the same transaction.',
        operationId: 'updateWechatGroup',
        responses: {
          '200': objectResponse(oneGroupSchema, 'The updated group row'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeManageFirst(),
      apiValidator('json', UpdateWechatGroupBody),
      async (context) => {
        const id = context.req.param('id');
        const body = context.req.valid('json');
        if (Object.keys(body).length === 0) {
          throw new ApiError({
            status: 'INVALID_ARGUMENT',
            reason: 'EMPTY_UPDATE',
            domain: 'quality',
            message: 'At least one field is required.',
          });
        }
        const row = await withMappedErrors(() =>
          service.update(id, body, operationLogCallOf(context)),
        );
        return context.json({ data: row });
      },
    );

    return new Hono().route('/', router);
  },
);
