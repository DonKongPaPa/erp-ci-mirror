import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  authorizationToken,
  type AuthorizationEnv,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import { databaseManagerToken } from '@nocobase/db';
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
  getRequestId,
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
  BIZ_DICT_TYPES,
  bizDictReaderToken,
  CUSTOMER_DICT_TYPES,
  DICT_TYPE_LABEL_KEYS,
  BizDictRuleError,
  isCustomerDictType,
  isPartyContactDictType,
  PARTY_CONTACT_DICT_TYPES,
  type BizDictRuleCode,
  type BizDictUpdateInput,
} from '../providers/biz-dict.js';
import { departmentServiceToken } from '../providers/departments.js';
import {
  employeeServiceToken,
  type PersonOption,
} from '../providers/employee-service.js';
import { resolveTicketScope } from '../ticket-scope.js';
type BizDictAction = 'view' | 'manage';
type BizContext = Context<AuthEnv & AuthorizationEnv>;
type BizDecision = AuthorizationDecision<CompositeResourceConditions>;

/** 422 不在框架状态表里，照 R-012/R-020 用 httpStatus 显式指定。 */
const RULE_STATUS: Readonly<
  Record<BizDictRuleCode, { readonly status: ApiErrorStatus; readonly httpStatus?: 422 }>
> = {
  'type-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'code-taken': { status: 'ALREADY_EXISTS' },
  'code-immutable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'empty-patch': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'field-not-applicable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'value-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'code-inactive': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'not-found': { status: 'NOT_FOUND' },
  'type-locked': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
};

/** 规则码逐项写死，任务书点名的是 `DICT_*` 这套名字。 */
const RULE_REASON: Readonly<Record<BizDictRuleCode, string>> = {
  'type-invalid': 'DICT_TYPE_INVALID',
  'code-taken': 'DICT_CODE_TAKEN',
  'code-immutable': 'DICT_CODE_IMMUTABLE',
  'empty-patch': 'DICT_EMPTY_PATCH',
  'field-not-applicable': 'DICT_FIELD_NOT_APPLICABLE',
  'value-invalid': 'DICT_VALUE_INVALID',
  'code-inactive': 'DICT_VALUE_INVALID',
  'not-found': 'DICT_NOT_FOUND',
  'type-locked': 'DICT_TYPE_LOCKED',
};

const camelOf = (code: BizDictRuleCode): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

const unprocessable = objectResponse(
  z.object({ error: z.object({ reason: z.string(), message: z.string() }) }),
  'The request violates a dictionary rule (422).',
);

function bizDictApiError(
  error: unknown,
  translate: Translator,
  locale: string,
): ApiError {
  if (!(error instanceof BizDictRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: RULE_REASON[error.code],
    domain: 'bizDict',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`bizDict.errors.${camelOf(error.code)}`, {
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
  context: BizContext,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw bizDictApiError(
      error,
      getRequestTranslator(context),
      getRequestLocale(context) ?? 'zh-CN',
    );
  }
};

/** 一次请求只授权一次；handler 第一行调用，进服务之前就已经结束。 */
async function authorizeBizDict(
  context: BizContext,
  action: BizDictAction,
): Promise<BizDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'bizDict' },
    action,
  });
  if (decision.effect === 'deny') {
    throw new AuthorizationDeniedError(decision);
  }
  return decision;
}

/**
 * 客户档案字典的读授权。默认只认 `customers.view`；联系人通用枚举
 * （社媒类型 / 决策角色，2026-12-07 裁决）允许 `suppliers.view` 兜底。
 * 两个判定都在读内容之前完成。
 */
async function authorizeCustomerDictRead(
  context: BizContext,
  dictType: string,
): Promise<void> {
  const customers = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'customers' },
    action: 'view',
  });
  if (customers.effect !== 'deny') return;
  if (isPartyContactDictType(dictType)) {
    const suppliers = await context.get('authz').authorize({
      resource: { type: 'composite', id: 'suppliers' },
      action: 'view',
    });
    if (suppliers.effect !== 'deny') return;
  }
  throw new AuthorizationDeniedError(customers);
}

async function authorizeBizOptions(context: BizContext): Promise<BizDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  if (decision.effect === 'deny') {
    throw new AuthorizationDeniedError(decision);
  }
  return decision;
}

/**
 * R028-02：q 缺失、空串、只有空白都回同一个 400。
 * 放在授权之后：无授权的人先得到 403，连请求内容都不读。
 */
function requirePersonSearchTerm(q: string | undefined): string {
  const term = q === undefined ? '' : q.trim();
  if (term === '') {
    throw new ApiError({
      status: 'INVALID_ARGUMENT',
      reason: 'PERSON_OPTIONS_Q_REQUIRED',
      domain: 'bizDict',
      message: 'A non-empty name keyword (q) is required.',
    });
  }
  return term;
}

/** 操作人。`auth.required()` 已挡过未登录，这里是类型收窄的兜底。 */
function actorOf(context: BizContext): string {
  const session = context.get('auth');
  if (session === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'bizDict',
      message: 'An authenticated user is required.',
    });
  }
  return session.user.id;
}

const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const optionPageSize = z.coerce.number().int().min(1).max(20).default(20);
const dictDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const dictCode = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/u);
const dictStatus = z.enum(['active', 'inactive']);
/** 列表独有的取值：`all` 只表示在用加已停用，不是一行的状态（PATCH 与响应仍只认 dictStatus）。 */
const listStatus = z.enum(['active', 'inactive', 'all']);

export const EntryListQuery = z.object({
  /** 分组筛选；不传就是所有分组混列。 */
  dictType: z.string().min(1).max(32).optional(),
  status: listStatus.optional(),
  q: z.string().min(1).max(128).optional(),
  page,
  pageSize,
});

export const CreateEntryBody = z.object({
  dictType: z.string().min(1).max(32),
  code: dictCode,
  name: z.string().min(1).max(128),
  rate: z.number().optional(),
  startDate: dictDate.optional(),
  endDate: dictDate.optional(),
  description: z.string().max(4000).optional(),
  isDefault: z.boolean().optional(),
  sort: z.number().int().optional(),
});

/** passthrough：路由要先看见不可改的 `code`/`dictType`，不能让 zod 静默剥掉。 */
export const UpdateEntryBody = z
  .object({
    name: z.string().min(1).max(128).optional(),
    rate: z.number().nullable().optional(),
    startDate: dictDate.nullable().optional(),
    endDate: dictDate.nullable().optional(),
    description: z.string().max(4000).nullable().optional(),
    isDefault: z.boolean().optional(),
    sort: z.number().int().optional(),
    status: dictStatus.optional(),
  })
  .passthrough();

export const ReorderBody = z.object({
  dictType: z.string().min(1).max(32),
  ids: z.array(z.string().min(1).max(64)),
});

export const PersonOptionsQuery = z.object({
  /**
   * 必填，去空白后至少一个字。空值与「只有空白」由 handler 统一回
   * `PERSON_OPTIONS_Q_REQUIRED`（先授权后读内容，schema 不能替它挡）。
   * 带了 `userId` 时不再要求 q（R028-02 尾巴 C / D-149：筛选回显按标识取姓名）。
   */
  q: z.string().max(64).optional(),
  /**
   * R028-02 尾巴 C：按标识取一页摘要，逗号分隔、最多 20 个。
   * 只用于筛选控件回显已保存的标识；仍要 `bizOptions.view`、仍走同一组数据范围与四列。
   */
  userId: z
    .string()
    .min(1)
    .max(64 * 20 + 20)
    .refine(
      (value) => {
        const ids = value.split(',');
        return ids.length <= 20 && ids.every((id) => id !== '' && id.length <= 64);
      },
      { message: 'userId accepts at most 20 comma-separated ids' },
    )
    .optional(),
  departmentId: z.string().min(1).max(64).optional(),
  page,
  pageSize: optionPageSize,
});

export const DepartmentOptionsQuery = z.object({
  q: z.string().min(1).max(64).optional(),
});

const EntrySchema = z.object({
  id: z.string(),
  dictType: z.string(),
  code: z.string(),
  name: z.string(),
  rate: z.number().nullable(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  description: z.string().nullable(),
  isDefault: z.boolean(),
  sort: z.number(),
  status: dictStatus,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const paged = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    items: z.array(item),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
  });

const EntryListSchema = paged(EntrySchema);
const PersonOptionSchema = z.object({
  userId: z.string(),
  name: z.string().nullable(),
  departmentId: z.string().nullable(),
  departmentName: z.string().nullable(),
});
const DepartmentOptionSchema = z.object({ id: z.string(), name: z.string() });
const TypesSchema = z.object({
  items: z.array(z.object({ dictType: z.string(), label: z.string() })),
});

const UPDATE_KEYS = [
  'name', 'rate', 'startDate', 'endDate', 'description',
  'isDefault', 'sort', 'status',
] as const;

const byName = (left: PersonOption, right: PersonOption): number => {
  const a = left.name ?? '';
  const b = right.name ?? '';
  if (a !== b) return a < b ? -1 : 1;
  return left.userId < right.userId ? -1 : left.userId > right.userId ? 1 : 0;
};

/**
 * R-072 的七条端点：字典五条、选项两条。每条都在 handler 第一行授权，之后才读请求内容、
 * 才碰服务，所以无授权的人发一个非法建单请求得到 403，不是 422/409。
 * 没有 DELETE 路由（停任用 PATCH status）；两条选项端点只回逐列拼出的窄行。
 */

/** R-079：操作人来自会话；requestId 优先幂等键，缺失取框架请求标识，同一次请求共用。 */
function operationOf(context: BizContext): {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
} {
  const session = context.get('auth');
  const actorId = String(session?.user?.id ?? '');
  return {
    actor: { actorId, actorName: String(session?.user?.name ?? actorId) },
    requestId: context.req.header('Idempotency-Key') ?? getRequestId(context),
  };
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const reader = app.container.resolve(bizDictReaderToken);
    const employees = app.container.resolve(employeeServiceToken);
    const departments = app.container.resolve(departmentServiceToken);
    const database = app.container.resolve(databaseManagerToken);
    const logger = app.container.has(loggingToken)
      ? app.container.resolve(loggingToken).getLogger('biz-dict')
      : undefined;

    for (const base of [
      '/biz-dict',
      '/biz-dict/*',
      '/person-options',
      '/department-options',
    ]) {
      router.use(base, auth.required(), authz.middleware());
    }

    router.get(
      '/biz-dict/types',
      describeRoute({
        tags: ['Business dictionary'],
        summary: 'List the business dictionary types',
        operationId: 'listBizDictTypes',
        responses: {
          '200': objectResponse(TypesSchema, 'The dictionary types'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await authorizeBizDict(context, 'view');
        const translate = getRequestTranslator(context);
        return context.json({
          items: BIZ_DICT_TYPES.map((dictType) => ({
            dictType,
            label: translate(DICT_TYPE_LABEL_KEYS[dictType], {
              defaultValue: dictType,
            }),
          })),
        });
      },
    );

    router.get(
      '/biz-dict/entries',
      describeRoute({
        tags: ['Business dictionary'],
        summary: 'List dictionary entries, optionally narrowed to one type',
        description:
          'Without dictType this lists every authorized type mixed together; q matches code, name and description (fuzzy).',
        operationId: 'listBizDictEntries',
        responses: {
          '200': objectResponse(EntryListSchema, 'One page of entries'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeBizDict(context, 'view');
        await next();
      },
      apiValidator('query', EntryListQuery),
      async (context) => {
        await authorizeBizDict(context, 'view');
        const query = context.req.valid('query');
        // 客户相关类型：字典读之外还要客户档案的读授权，仍先授权后读内容。
        // 联系人通用枚举（社媒类型 / 决策角色）允许 suppliers.view 兜底，其余七类不变。
        // 混列时不能靠「库里恰好没有值」漏掉授权：没有 customers.view 就把读不了的类型剔除。
        let excludedTypes: readonly string[] = [];
        if (query.dictType !== undefined) {
          if (isCustomerDictType(query.dictType)) {
            await authorizeCustomerDictRead(context, query.dictType);
          }
        } else {
          const customers = await context.get('authz').authorize({
            resource: { type: 'composite', id: 'customers' },
            action: 'view',
          });
          if (customers.effect === 'deny') {
            const suppliers = await context.get('authz').authorize({
              resource: { type: 'composite', id: 'suppliers' },
              action: 'view',
            });
            const contactDictionaries =
              suppliers.effect === 'deny' ? [] : PARTY_CONTACT_DICT_TYPES;
            excludedTypes = CUSTOMER_DICT_TYPES.filter(
              (dictType) => !(contactDictionaries as readonly string[]).includes(dictType),
            );
          }
        }
        const result = await withMappedErrors(context, () =>
          reader.list({ ...query, excludedTypes }),
        );
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.post(
      '/biz-dict/entries/reorder',
      describeRoute({
        tags: ['Business dictionary'],
        summary: 'Rewrite the sort order of one dictionary type',
        operationId: 'reorderBizDictEntries',
        responses: {
          '200': objectResponse(EntryListSchema, 'All active entries of the type'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeBizDict(context, 'manage');
        await next();
      },
      apiValidator('json', ReorderBody),
      async (context) => {
        await authorizeBizDict(context, 'manage');
        const body = context.req.valid('json');
        const items = await withMappedErrors(context, () =>
          reader.reorder(body.dictType, body.ids, operationOf(context)),
        );
        return context.json({ items });
      },
    );

    router.post(
      '/biz-dict/entries',
      describeRoute({
        tags: ['Business dictionary'],
        summary: 'Create a dictionary entry',
        description: 'Requires bizDict.manage. Codes are immutable and unique within a type.',
        operationId: 'createBizDictEntry',
        responses: {
          '201': objectResponse(EntrySchema, 'The created entry'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '409': apiErrorResponse(409),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeBizDict(context, 'manage');
        await next();
      },
      apiValidator('json', CreateEntryBody),
      async (context) => {
        await authorizeBizDict(context, 'manage');
        const body = context.req.valid('json');
        const row = await withMappedErrors(context, () =>
          reader.create(body, actorOf(context), undefined, operationOf(context)),
        );
        return context.json(row, 201);
      },
    );

    router.patch(
      '/biz-dict/entries/:id',
      describeRoute({
        tags: ['Business dictionary'],
        summary: 'Update a dictionary entry',
        description:
          'Requires bizDict.manage. The code and dictType are immutable (422); status inactive deactivates the entry.',
        operationId: 'updateBizDictEntry',
        responses: {
          '200': objectResponse(EntrySchema, 'The updated entry'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeBizDict(context, 'manage');
        await next();
      },
      apiValidator('json', UpdateEntryBody),
      async (context) => {
        await authorizeBizDict(context, 'manage');
        const body = context.req.valid('json');
        if (
          Object.prototype.hasOwnProperty.call(body, 'code') ||
          Object.prototype.hasOwnProperty.call(body, 'dictType')
        ) {
          throw bizDictApiError(
            new BizDictRuleError('code-immutable'),
            getRequestTranslator(context),
            getRequestLocale(context) ?? 'zh-CN',
          );
        }
        const patch: Record<string, unknown> = {};
        for (const key of UPDATE_KEYS) {
          if (Object.prototype.hasOwnProperty.call(body, key)) {
            patch[key] = body[key];
          }
        }
        const row = await withMappedErrors(context, () =>
          reader.update(context.req.param('id'), patch as BizDictUpdateInput, undefined, operationOf(context)),
        );
        return context.json(row);
      },
    );

    router.get(
      '/person-options',
      describeRoute({
        tags: ['Business options'],
        summary: 'Narrow person picker for document assignees',
        description:
          'Requires bizOptions.view. Returns only active employees as userId, name, departmentId and departmentName. q matches names only; userId is an optional comma-separated list of at most 20 ids for restoring a saved filter, and q is then optional. Email, phone and employee numbers are never read or returned.',
        operationId: 'listPersonOptions',
        responses: {
          '200': objectResponse(paged(PersonOptionSchema), 'One page of people'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeBizOptions(context);
        await next();
      },
      apiValidator('query', PersonOptionsQuery),
      async (context) => {
        // 先授权后读内容：这一行在任何取数之前。
        const decision = await authorizeBizOptions(context);
        const query = context.req.valid('query');
        const requested =
          query.userId === undefined
            ? undefined
            : [...new Set(query.userId.split(','))];
        // D-149：带 userId 的回显请求不要求 q；不带时原有规则不变。
        const term =
          requested === undefined
            ? requirePersonSearchTerm(query.q)
            : (query.q?.trim() ?? '');
        const { departmentId, page: currentPage, pageSize: size } = query;

        // 范围读判定结果里成员表的读；读法照 ticket-scope 的 resolveTicketScope。
        const scope = resolveTicketScope(
          decision.conditions?.database?.['departmentMembers']?.read,
        );
        if (scope === null) {
          // 解析不出的形状按窄的做：空结果，并留一条 warn，不猜。
          logger?.warn(
            { event: 'person-options-scope', principal: actorOf(context) },
            'person-options: unreadable department scope, returning no rows',
          );
          return context.json({ items: [], total: 0, page: currentPage, pageSize: size });
        }

        let allowed: Set<string> | undefined;
        if (scope.kind === 'departments') {
          const memberSets = await Promise.all(
            [...scope.ids].map((id) => departments.memberIdsOf(id)),
          );
          allowed = new Set(memberSets.flat());
        }
        if (requested !== undefined) {
          // 按标识取姓名仍受同一组范围约束，不因为多一个入参就放宽。
          const wanted = new Set(requested);
          allowed =
            allowed === undefined
              ? wanted
              : new Set([...allowed].filter((id) => wanted.has(id)));
        }
        if (departmentId !== undefined) {
          // departmentId 只能在范围之内再过滤，不能借它看到范围外的人。
          const inDepartment = new Set(
            await departments.memberIdsOf(departmentId),
          );
          allowed =
            allowed === undefined
              ? inDepartment
              : new Set([...allowed].filter((id) => inDepartment.has(id)));
        }
        let rows = await employees.activePersonOptions(
          allowed === undefined ? undefined : [...allowed],
        );
        const needle = term.toLowerCase();
        if (needle !== '') {
          rows = rows.filter((row) =>
            (row.name ?? '').toLowerCase().includes(needle),
          );
        }
        rows = [...rows].sort(byName);
        const total = rows.length;
        return context.json({
          items: rows.slice((currentPage - 1) * size, currentPage * size),
          total,
          page: currentPage,
          pageSize: size,
        });
      },
    );

    router.get(
      '/department-options',
      describeRoute({
        tags: ['Business options'],
        summary: 'Narrow department picker for document headers',
        description:
          'Requires bizOptions.view. Returns only active departments as id and name.',
        operationId: 'listDepartmentOptions',
        responses: {
          '200': objectResponse(
            z.object({ items: z.array(DepartmentOptionSchema) }),
            'The active departments',
          ),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeBizOptions(context);
        await next();
      },
      apiValidator('query', DepartmentOptionsQuery),
      async (context) => {
        await authorizeBizOptions(context);
        const { q } = context.req.valid('query');
        const rows = await database
          .repository<{ id: string; title: string; active: boolean; sortOrder: number }>(
            'departments',
          )
          .findMany({ filter: { active: true } });
        const term = q?.toLowerCase();
        const items = rows
          .filter(
            (row) => term === undefined || row.title.toLowerCase().includes(term),
          )
          .sort((left, right) =>
            left.sortOrder !== right.sortOrder
              ? left.sortOrder - right.sortOrder
              : left.title < right.title
                ? -1
                : left.title > right.title
                  ? 1
                  : 0,
          )
          .map((row) => ({ id: row.id, name: row.title }));
        return context.json({ items });
      },
    );

    return new Hono().route('/', router);
  },
);
