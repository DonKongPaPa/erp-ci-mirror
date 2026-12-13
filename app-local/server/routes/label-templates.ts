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
  emptyResponse,
  resolver,
  type ApiErrorStatus,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { AuthorizationDeniedError } from '@nocobase/authorization/core';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { operationLogCallOf } from '../helpers/operation-log-call.js';
import {
  labelTemplatesToken,
  LabelTemplateRuleError,
  type LabelTemplateRuleCode,
  type LabelTemplateService,
  type LabelTemplateUpdateInput,
} from '../providers/label-templates.js';
import {
  CreateLabelTemplateBody,
  LabelTemplateListSchema,
  LabelTemplateParam,
  LabelTemplateSchema,
  UpdateLabelTemplateBody,
} from '../label-templates-schemas.js';

type TemplateContext = Context<AuthEnv & AuthorizationEnv>;

/**
 * R019-07 六条端点：模板的列表 / 详情 / 新建 / 修改 / 删除 / 设默认。
 *
 * 先授权、后校验、后读内容：读要 `labelTemplates.view`（销售与采购，即能打印的人），
 * 写要 `bizDict.manage`（与维护单据打印模板同一批人，默认只有 root）。
 * 打印本身没有端点、不写库。
 */
const RULE_STATUS: Readonly<
  Record<LabelTemplateRuleCode, { readonly status: ApiErrorStatus; readonly httpStatus?: 422 }>
> = {
  'name-taken': { status: 'ALREADY_EXISTS', httpStatus: 422 },
  'size-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'fields-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'font-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'not-found': { status: 'NOT_FOUND' },
  'default-cannot-delete': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
};

const RULE_REASON: Readonly<Record<LabelTemplateRuleCode, string>> = {
  'name-taken': 'LABEL_TEMPLATE_NAME_TAKEN',
  'size-invalid': 'LABEL_TEMPLATE_SIZE_INVALID',
  'fields-invalid': 'LABEL_TEMPLATE_FIELDS_INVALID',
  'font-invalid': 'LABEL_TEMPLATE_FONT_INVALID',
  'not-found': 'LABEL_TEMPLATE_NOT_FOUND',
  'default-cannot-delete': 'LABEL_TEMPLATE_DEFAULT_CANNOT_DELETE',
};

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

const unprocessable = objectResponse(
  z.object({ error: z.object({ reason: z.string(), message: z.string() }) }),
  'The request violates a label template rule (422).',
);

function templateApiError(error: unknown): ApiError {
  if (!(error instanceof LabelTemplateRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: RULE_REASON[error.code],
    domain: 'labelTemplate',
    message: error.message,
    metadata: error.detail === undefined ? undefined : { reason: error.detail },
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

const withMappedErrors = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw templateApiError(error);
  }
};

/** 读模板：`labelTemplates.view`。 */
async function authorizeView(context: TemplateContext): Promise<void> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'labelTemplates' },
    action: 'view',
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
}

/** 维护模板：沿用 bizDict.manage（root），不新造维护动作。 */
async function authorizeManage(context: TemplateContext): Promise<void> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'bizDict' },
    action: 'manage',
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const service: LabelTemplateService = app.container.resolve(labelTemplatesToken);

    for (const base of ['/label-templates', '/label-templates/*']) {
      router.use(base, auth.required(), authz.middleware());
    }

    router.get(
      '/label-templates',
      describeRoute({
        tags: ['Label templates'],
        summary: 'List label templates',
        description:
          'Requires labelTemplates.view. The default template comes first, the rest by name. No createdById is returned.',
        operationId: 'listLabelTemplates',
        responses: {
          '200': objectResponse(LabelTemplateListSchema, 'All label templates'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await authorizeView(context);
        return context.json({ items: await service.list() });
      },
    );

    router.get(
      '/label-templates/:id',
      describeRoute({
        tags: ['Label templates'],
        summary: 'Read one label template',
        description: 'Requires labelTemplates.view. An unknown id returns 404.',
        operationId: 'getLabelTemplate',
        responses: {
          '200': objectResponse(LabelTemplateSchema, 'The label template'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      apiValidator('param', LabelTemplateParam),
      async (context) => {
        await authorizeView(context);
        const template = await service.detail(context.req.param('id'));
        if (template === undefined) {
          throw templateApiError(new LabelTemplateRuleError('not-found'));
        }
        return context.json(template);
      },
    );

    router.post(
      '/label-templates',
      describeRoute({
        tags: ['Label templates'],
        summary: 'Create a label template',
        description:
          'Requires bizDict.manage. Width and height are millimetres (10–300); fields are an ordered non-empty subset of the six supported keys. Setting isDefault clears the previous default in the same transaction.',
        operationId: 'createLabelTemplate',
        responses: {
          '201': objectResponse(LabelTemplateSchema, 'The created template'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeManage(context);
        await next();
      },
      apiValidator('json', CreateLabelTemplateBody),
      async (context) => {
        await authorizeManage(context);
        const body = context.req.valid('json');
        const op = operationLogCallOf(context);
        const template = await withMappedErrors(() =>
          service.create(body, op.actor.actorId, op),
        );
        return context.json(template, 201);
      },
    );

    router.patch(
      '/label-templates/:id',
      describeRoute({
        tags: ['Label templates'],
        summary: 'Update a label template',
        description:
          'Requires bizDict.manage. Only the six template columns can change; an empty patch returns the current row.',
        operationId: 'updateLabelTemplate',
        responses: {
          '200': objectResponse(LabelTemplateSchema, 'The updated template'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeManage(context);
        await next();
      },
      apiValidator('param', LabelTemplateParam),
      apiValidator('json', UpdateLabelTemplateBody),
      async (context) => {
        await authorizeManage(context);
        const patch: LabelTemplateUpdateInput = context.req.valid('json');
        if (Object.keys(patch).length === 0) {
          const current = await service.detail(context.req.param('id'));
          if (current === undefined) {
            throw templateApiError(new LabelTemplateRuleError('not-found'));
          }
          return context.json(current);
        }
        return context.json(await withMappedErrors(() =>
          service.update(context.req.param('id'), patch, operationLogCallOf(context)),
        ));
      },
    );

    router.delete(
      '/label-templates/:id',
      describeRoute({
        tags: ['Label templates'],
        summary: 'Delete a label template',
        description:
          'Requires bizDict.manage. The current default template cannot be deleted (422); set another default first.',
        operationId: 'deleteLabelTemplate',
        responses: {
          '204': emptyResponse('The template was deleted.'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      apiValidator('param', LabelTemplateParam),
      async (context) => {
        await authorizeManage(context);
        await withMappedErrors(() =>
          service.remove(context.req.param('id'), operationLogCallOf(context)),
        );
        return context.body(null, 204);
      },
    );

    router.post(
      '/label-templates/:id/default',
      describeRoute({
        tags: ['Label templates'],
        summary: 'Make a label template the default',
        description:
          'Requires bizDict.manage. Clears the previous default and sets this one in one transaction.',
        operationId: 'setLabelTemplateDefault',
        responses: {
          '200': objectResponse(LabelTemplateSchema, 'The updated template'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      apiValidator('param', LabelTemplateParam),
      async (context) => {
        await authorizeManage(context);
        return context.json(await withMappedErrors(() =>
          service.setDefault(context.req.param('id'), operationLogCallOf(context)),
        ));
      },
    );

    return new Hono().route('/', router);
  },
);
