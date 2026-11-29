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
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { CodeAvailabilityQuery } from './schemas.js';

type CodeAvailabilityType = z.infer<typeof CodeAvailabilityQuery>['type'];
type CheckContext = Context<AuthEnv & AuthorizationEnv>;
type CheckDecision = AuthorizationDecision<CompositeResourceConditions>;

/**
 * 五类编码字段共用的一次实现。每类仍走自己已有的读动作 —— 这里只是把
 * 「类型 → 资源/动作/表/编码列/身份列」写死成一张表，不新增授权点、不扩大读面。
 * 身份列是 unit 的 code（它是主键），其余四类是 id。
 */
interface Target {
  readonly resource: string;
  readonly action: string;
  readonly table: string;
  readonly codeField: string;
  readonly idField: string;
  /** 只有字典条目的编码是在字典类型内唯一，查重必须带上这个范围。 */
  readonly scopeField?: 'dictType';
}

const TARGETS: Readonly<Record<CodeAvailabilityType, Target>> = {
  warehouse: {
    resource: 'inventory',
    action: 'warehouseView',
    table: 'warehouses',
    codeField: 'code',
    idField: 'id',
  },
  shift: {
    resource: 'shifts',
    action: 'view',
    table: 'shifts',
    codeField: 'id',
    idField: 'id',
  },
  unit: {
    resource: 'items',
    action: 'view',
    table: 'units',
    codeField: 'code',
    idField: 'code',
  },
  category: {
    resource: 'items',
    action: 'view',
    table: 'itemCategories',
    codeField: 'code',
    idField: 'id',
  },
  bizDictEntry: {
    resource: 'bizDict',
    action: 'view',
    table: 'bizDictEntries',
    codeField: 'code',
    idField: 'id',
    scopeField: 'dictType',
  },
};

/** 授权在任何取数之前完成；被拒时连编码是否被占用都算不出来。 */
async function authorizeCheck(
  context: CheckContext,
  target: Target,
): Promise<CheckDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: target.resource },
    action: target.action,
  });
  if (decision.effect === 'deny') {
    throw new AuthorizationDeniedError(decision);
  }
  return decision;
}

const response = {
  description: 'Whether the code is available. No occupant information is returned.',
  content: {
    'application/json': {
      schema: resolver(z.object({ available: z.boolean() })),
    },
  },
};

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const database = app.container.resolve(databaseManagerToken);

    router.use('/code-availability', auth.required(), authz.middleware());

    router.get(
      '/code-availability',
      describeRoute({
        tags: ['Business master data'],
        summary: 'Check whether a code is already taken',
        description:
          'Requires the read action of the owning resource (inventory.warehouseView, shifts.view, items.view or bizDict.view). Returns only { available }. authorize runs before any lookup, so callers without the read action get 403 and cannot probe code occupancy. bizDictEntry codes are unique within a dictType, so dictType is required for that type.',
        operationId: 'checkCodeAvailability',
        responses: {
          '200': response,
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      apiValidator('query', CodeAvailabilityQuery),
      async (context) => {
        const query = context.req.valid('query');
        const target = TARGETS[query.type];
        // 这一行在任何数据库查询之前。
        await authorizeCheck(context, target);

        const filter: Record<string, string> = {
          [target.codeField]: query.code.trim(),
        };
        if (target.scopeField === 'dictType') {
          if (query.dictType === undefined || query.dictType === '') {
            throw new ApiError({
              status: 'INVALID_ARGUMENT',
              reason: 'DICT_TYPE_REQUIRED',
              domain: 'codeAvailability',
              message: 'dictType is required for a dictionary entry code check.',
            });
          }
          filter.dictType = query.dictType;
        }
        // 动态列名只来自上面写死的表；过滤形状由 zod 的输入收窄。
        const rows = await database
          .repository<Record<string, unknown>>(target.table)
          .findMany({ filter: filter as never });
        const taken = rows.some(
          (row) => query.excludeId === undefined || row[target.idField] !== query.excludeId,
        );
        return context.json({ available: !taken });
      },
    );

    return new Hono().route('/', router);
  },
);
