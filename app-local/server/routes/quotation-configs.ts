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
import {
  getRequestLocale,
  getRequestTranslator,
  type Translator,
} from '@nocobase/i18n/server';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { operationLogCallOf } from '../helpers/operation-log-call.js';
import { DocFileRuleError } from '../providers/doc-files.js';
import {
  QUOTATION_INPUT_MODES,
  QuotationConfigRuleError,
  quotationConfigMutationsToken,
  quotationConfigReaderToken,
  type QuotationConfigRuleCode,
} from '../providers/quotation-configs.js';
import { FileIdsSchema } from './schemas.js';

/**
 * R-022 复刻补齐第 7 条：报价参数与报价公式的七条端点。
 *
 * 参数：列表 / 新建 / 修改；公式：列表 / 新建 / 修改 / 只读预览。
 * 先授权、后校验、再读内容；没有 DELETE 路由。预览只回存下来的文本，不执行算术，
 * 也不碰报价单。响应不回 `createdById` 与 `storageKey`。
 */
type ConfigAction = 'view' | 'create' | 'update';
type ConfigContext = Context<AuthEnv & AuthorizationEnv>;
type ConfigDecision = AuthorizationDecision<CompositeResourceConditions>;

const RESOURCE_ID = 'quotationConfigs';
const TAG = 'Quotation configs';

const RULE_STATUS: Readonly<
  Record<QuotationConfigRuleCode, { readonly status: ApiErrorStatus; readonly httpStatus?: 422 }>
> = {
  'param-not-found': { status: 'NOT_FOUND' },
  'formula-not-found': { status: 'NOT_FOUND' },
  'param-name-taken': { status: 'ALREADY_EXISTS' },
  'param-range-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'formula-item-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
};

const RULE_REASON: Readonly<Record<QuotationConfigRuleCode, string>> = {
  'param-not-found': 'QUOTATION_PARAM_NOT_FOUND',
  'formula-not-found': 'QUOTATION_FORMULA_NOT_FOUND',
  'param-name-taken': 'QUOTATION_PARAM_NAME_TAKEN',
  'param-range-invalid': 'QUOTATION_PARAM_RANGE_INVALID',
  'formula-item-invalid': 'QUOTATION_FORMULA_ITEM_INVALID',
};

const camelOf = (code: string): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

function configApiError(
  error: unknown,
  translate: Translator,
  locale: string,
): ApiError {
  if (error instanceof DocFileRuleError) {
    const status = error.code === 'file-not-found'
      ? 'NOT_FOUND'
      : error.code === 'file-unavailable'
        ? 'FAILED_PRECONDITION'
        : 'INVALID_ARGUMENT';
    return new ApiError({
      status,
      reason: error.code === 'file-not-found'
        ? 'FILE_NOT_FOUND'
        : error.code === 'file-unavailable'
          ? 'FILE_UNAVAILABLE'
          : 'FILE_TOO_MANY',
      domain: 'docFiles',
      message: error.message,
      ...(status === 'FAILED_PRECONDITION' ? { httpStatus: 422 as const } : {}),
      cause: error,
    });
  }
  if (!(error instanceof QuotationConfigRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: RULE_REASON[error.code],
    domain: 'quotationConfigs',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`quotationConfigs.errors.${camelOf(error.code)}`, {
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
  context: ConfigContext,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw configApiError(
      error,
      getRequestTranslator(context),
      getRequestLocale(context) ?? 'zh-CN',
    );
  }
};

async function authorizeConfig(
  context: ConfigContext,
  action: ConfigAction,
): Promise<ConfigDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: RESOURCE_ID },
    action,
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
  return decision;
}

const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const id = z.string().min(1).max(64);
const optionalText = (max: number) => z.string().max(max).nullable().optional();

export const ParamListQuery = z.object({
  q: z.string().min(1).max(128).optional(),
  inputMode: z.enum(QUOTATION_INPUT_MODES).optional(),
  page,
  pageSize,
});

export const CreateParamBody = z.object({
  name: z.string().min(1).max(128),
  unit: z.string().min(1).max(32),
  inputMode: z.enum(QUOTATION_INPUT_MODES).optional(),
  minValue: z.number().finite().nullable().optional(),
  maxValue: z.number().finite().nullable().optional(),
});

export const UpdateParamBody = z.object({
  name: z.string().min(1).max(128).optional(),
  unit: z.string().min(1).max(32).optional(),
  inputMode: z.enum(QUOTATION_INPUT_MODES).optional(),
  minValue: z.number().finite().nullable().optional(),
  maxValue: z.number().finite().nullable().optional(),
});

export const FormulaListQuery = z.object({
  q: z.string().min(1).max(128).optional(),
  itemId: id.optional(),
  page,
  pageSize,
});

export const CreateFormulaBody = z.object({
  name: z.string().min(1).max(128),
  itemId: id.nullable().optional(),
  resultCode: z.string().min(1).max(32),
  decimalPlaces: z.string().min(1).max(8),
  expression: optionalText(4000),
  remark: optionalText(1000),
  fileIds: FileIdsSchema,
});

export const UpdateFormulaBody = z.object({
  name: z.string().min(1).max(128).optional(),
  itemId: id.nullable().optional(),
  resultCode: z.string().min(1).max(32).optional(),
  decimalPlaces: z.string().min(1).max(8).optional(),
  expression: optionalText(4000),
  remark: optionalText(1000),
  fileIds: FileIdsSchema,
});

const inputMode = z.enum(QUOTATION_INPUT_MODES);
const param = z.object({
  id: z.string(),
  name: z.string(),
  unit: z.string(),
  inputMode,
  minValue: z.number().nullable(),
  maxValue: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const item = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  spec: z.string().nullable(),
  unitCode: z.string(),
});
const file = z.object({
  id: z.string(), name: z.string(), contentType: z.string(), size: z.number(),
});
const formula = z.object({
  id: z.string(),
  name: z.string(),
  itemId: z.string().nullable(),
  item: item.nullable(),
  resultCode: z.string(),
  decimalPlaces: z.string(),
  expression: z.string().nullable(),
  remark: z.string().nullable(),
  files: z.array(file),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const paged = <T extends z.ZodTypeAny>(row: T) =>
  z.object({ items: z.array(row), total: z.number(), page: z.number(), pageSize: z.number() });

const ParamListSchema = paged(param);
const FormulaListSchema = paged(formula);
const FormulaPreviewSchema = z.object({ id: z.string(), preview: z.string() });

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

const unprocessable = objectResponse(
  z.object({ error: z.object({ reason: z.string(), message: z.string() }) }),
  'The request violates a quotation config rule (422).',
);

/** R-022 复刻补齐第 7 条：七条端点。 */
export function createQuotationConfigApiRoutes(): AppApiRouteContribution<Application> {
  return defineApiRoutes((app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const reader = app.container.resolve(quotationConfigReaderToken);
    const mutations = app.container.resolve(quotationConfigMutationsToken);

    for (const route of ['/quotation-params', '/quotation-params/*',
      '/quotation-formulas', '/quotation-formulas/*']) {
      router.use(route, auth.required(), authz.middleware());
    }

    router.get(
      '/quotation-params',
      describeRoute({
        tags: [TAG],
        summary: 'List quotation parameters',
        operationId: 'listQuotationParams',
        responses: {
          '200': objectResponse(ParamListSchema, 'One page of quotation parameters'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeConfig(context, 'view');
        await next();
      },
      apiValidator('query', ParamListQuery),
      async (context) => {
        await authorizeConfig(context, 'view');
        const query = context.req.valid('query');
        const result = await reader.listParams(query);
        return context.json({
          items: result.items, total: result.total, page: query.page, pageSize: query.pageSize,
        });
      },
    );

    router.post(
      '/quotation-params',
      describeRoute({
        tags: [TAG],
        summary: 'Create a quotation parameter',
        description: 'Requires quotationConfigs.create. The input mode defaults to manual; the minimum must not exceed the maximum.',
        operationId: 'createQuotationParam',
        responses: {
          '201': objectResponse(param, 'The created parameter'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '409': apiErrorResponse(409),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeConfig(context, 'create');
        await next();
      },
      apiValidator('json', CreateParamBody),
      async (context) => {
        await authorizeConfig(context, 'create');
        const body = context.req.valid('json');
        const call = operationLogCallOf(context);
        const row = await withMappedErrors(context, async () =>
          mutations.createParam(body, call.actor.actorId, call.requestId));
        return context.json(row, 201);
      },
    );

    router.patch(
      '/quotation-params/:id',
      describeRoute({
        tags: [TAG],
        summary: 'Update a quotation parameter',
        operationId: 'updateQuotationParam',
        responses: {
          '200': objectResponse(param, 'The updated parameter'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '409': apiErrorResponse(409),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeConfig(context, 'update');
        await next();
      },
      apiValidator('json', UpdateParamBody),
      async (context) => {
        await authorizeConfig(context, 'update');
        const body = context.req.valid('json');
        const call = operationLogCallOf(context);
        const row = await withMappedErrors(context, async () =>
          mutations.updateParam(context.req.param('id'), body, call.actor.actorId, call.requestId));
        return context.json(row);
      },
    );

    router.get(
      '/quotation-formulas',
      describeRoute({
        tags: [TAG],
        summary: 'List quotation formulas',
        operationId: 'listQuotationFormulas',
        responses: {
          '200': objectResponse(FormulaListSchema, 'One page of quotation formulas'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeConfig(context, 'view');
        await next();
      },
      apiValidator('query', FormulaListQuery),
      async (context) => {
        await authorizeConfig(context, 'view');
        const query = context.req.valid('query');
        const result = await reader.listFormulas(query);
        return context.json({
          items: result.items, total: result.total, page: query.page, pageSize: query.pageSize,
        });
      },
    );

    router.post(
      '/quotation-formulas',
      describeRoute({
        tags: [TAG],
        summary: 'Create a quotation formula',
        description: 'Requires quotationConfigs.create. The expression is stored as a read-only preview text; it is never evaluated.',
        operationId: 'createQuotationFormula',
        responses: {
          '201': objectResponse(formula, 'The created formula'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeConfig(context, 'create');
        await next();
      },
      apiValidator('json', CreateFormulaBody),
      async (context) => {
        await authorizeConfig(context, 'create');
        const body = context.req.valid('json');
        const call = operationLogCallOf(context);
        const row = await withMappedErrors(context, async () =>
          mutations.createFormula(body, call.actor.actorId, call.requestId));
        return context.json(row, 201);
      },
    );

    router.patch(
      '/quotation-formulas/:id',
      describeRoute({
        tags: [TAG],
        summary: 'Update a quotation formula',
        operationId: 'updateQuotationFormula',
        responses: {
          '200': objectResponse(formula, 'The updated formula'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeConfig(context, 'update');
        await next();
      },
      apiValidator('json', UpdateFormulaBody),
      async (context) => {
        await authorizeConfig(context, 'update');
        const body = context.req.valid('json');
        const call = operationLogCallOf(context);
        const row = await withMappedErrors(context, async () =>
          mutations.updateFormula(context.req.param('id'), body, call.actor.actorId, call.requestId));
        return context.json(row);
      },
    );

    router.get(
      '/quotation-formulas/:id/preview',
      describeRoute({
        tags: [TAG],
        summary: 'Read the stored preview text of a quotation formula',
        description: 'Returns the stored text only. Nothing is evaluated and no quotation is touched.',
        operationId: 'previewQuotationFormula',
        responses: {
          '200': objectResponse(FormulaPreviewSchema, 'The read-only preview'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await authorizeConfig(context, 'view');
        const row = await withMappedErrors(context, async () =>
          reader.formulaPreview(context.req.param('id')));
        if (row === undefined) {
          throw configApiError(
            new QuotationConfigRuleError('formula-not-found'),
            getRequestTranslator(context),
            getRequestLocale(context) ?? 'zh-CN',
          );
        }
        return context.json(row);
      },
    );

    return new Hono().route('/', router);
  });
}

/** R-022 复刻补齐第 7 条：报价参数与公式的七条端点。 */
export const apiRoutes = createQuotationConfigApiRoutes();
