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
  type ApiErrorStatus,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { getRequestTranslator } from '@nocobase/i18n/server';
import { Hono, type Context as HonoContext } from 'hono';

import {
  DASHBOARD_DIMENSIONS,
  productionDashboardToken,
  type DashboardDimension,
} from '../providers/production-dashboard.js';
import { PRODUCTION_DASHBOARD_RESOURCE } from '../production-dashboard-resources.js';
import {
  BoardListSchema, BoardQuery, StatListSchema, StatQuery,
} from './production-dashboard-schemas.js';

type Context = HonoContext<AuthEnv & AuthorizationEnv>;
type RuleCode = 'dimension-invalid' | 'range-invalid' | 'page-invalid';

class DashboardRuleError extends Error {
  public constructor(
    readonly code: RuleCode,
    detail: string,
  ) {
    super(detail);
    this.name = 'DashboardRuleError';
  }
}

const RULE: Readonly<Record<RuleCode, {
  status: ApiErrorStatus; reason: string; key: string; fallback: string;
}>> = {
  'dimension-invalid': {
    status: 'INVALID_ARGUMENT', reason: 'PROD_DASH_DIMENSION_INVALID',
    key: 'productionDashboard.errors.dimensionInvalid',
    fallback: 'Dimension must be workCenter, operation, shift or item.',
  },
  'range-invalid': {
    status: 'INVALID_ARGUMENT', reason: 'PROD_DASH_RANGE_INVALID',
    key: 'productionDashboard.errors.rangeInvalid',
    fallback: 'Both from and to are required, and from must not be after to.',
  },
  'page-invalid': {
    status: 'INVALID_ARGUMENT', reason: 'PROD_DASH_PAGE_INVALID',
    key: 'productionDashboard.errors.pageInvalid',
    fallback: 'page and pageSize must be between 1 and 100.',
  },
};

function ruleError(context: Context, error: unknown): ApiError {
  if (!(error instanceof DashboardRuleError)) throw error;
  const config = RULE[error.code];
  return new ApiError({
    status: config.status, reason: config.reason, domain: 'productionDashboard',
    message: getRequestTranslator(context)(config.key, { defaultValue: config.fallback }),
    httpStatus: 400, cause: error,
  });
}

async function withRules<T>(context: Context, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw ruleError(context, error);
  }
}

const requireView = async (context: Context): Promise<void> => {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: PRODUCTION_DASHBOARD_RESOURCE },
    action: 'view',
  });
  if (decision.effect === 'deny') {
    throw new ApiError({
      status: 'PERMISSION_DENIED', reason: 'PROD_DASH_FORBIDDEN',
      domain: 'productionDashboard',
      message: 'You do not have permission to view production dashboards.',
      httpStatus: 403,
    });
  }
};

/** 校验全部在授权之后做；无动作的角色先吃 403，不会因为坏参数先得到 400。 */
function dimensionOf(value: string | undefined): DashboardDimension {
  if (value === undefined || !DASHBOARD_DIMENSIONS.includes(value as DashboardDimension)) {
    throw new DashboardRuleError('dimension-invalid', String(value ?? ''));
  }
  return value as DashboardDimension;
}

function rangeOf(from: string | undefined, to: string | undefined): {
  from: string; to: string;
} {
  if (from === undefined || to === undefined || from === '' || to === '' || from > to) {
    throw new DashboardRuleError('range-invalid', `${from ?? ''}..${to ?? ''}`);
  }
  return { from, to };
}

/** 工单进度板的日期是可选筛选项；只给一端仍按非法区间处理。 */
function optionalRangeOf(from: string | undefined, to: string | undefined): {
  from?: string; to?: string;
} {
  if (from === undefined && to === undefined) return {};
  return rangeOf(from, to);
}

function pageOf(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!/^\d+$/u.test(value)) throw new DashboardRuleError('page-invalid', value);
  const parsed = Number(value);
  if (parsed < 1 || parsed > 100) throw new DashboardRuleError('page-invalid', value);
  return parsed;
}

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const dashboards = app.container.resolve(productionDashboardToken);
  for (const base of ['/production/board', '/production/stats']) {
    router.use(base, auth.required(), authz.middleware());
  }

  router.get(
    '/production/board',
    describeRoute({
      tags: ['Production dashboards'], summary: 'List work order progress',
      operationId: 'listProductionBoard',
      responses: {
        '200': objectResponse(BoardListSchema, 'Work order progress and totals'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await requireView(context);
      await next();
    },
    apiValidator('query', BoardQuery),
    async (context) => {
      await requireView(context);
      return await withRules(context, async () => {
        const query = context.req.valid('query');
        const result = await dashboards.board({
          ...(query.status === undefined ? {} : { status: query.status }),
          ...(query.workCenterId === undefined ? {} : { workCenterId: query.workCenterId }),
          ...(query.salesOrderId === undefined ? {} : { salesOrderId: query.salesOrderId }),
          ...optionalRangeOf(query.from, query.to),
          page: pageOf(query.page, 1), pageSize: pageOf(query.pageSize, 20),
        });
        return context.json(result);
      });
    },
  );

  router.get(
    '/production/stats',
    describeRoute({
      tags: ['Production dashboards'], summary: 'Aggregate production statistics',
      operationId: 'listProductionStats',
      responses: {
        '200': objectResponse(StatListSchema, 'Aggregated statistics by dimension'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await requireView(context);
      await next();
    },
    apiValidator('query', StatQuery),
    async (context) => {
      await requireView(context);
      return await withRules(context, async () => {
        const query = context.req.valid('query');
        const result = await dashboards.stats({
          dimension: dimensionOf(query.dimension),
          ...rangeOf(query.from, query.to),
          ...(query.workCenterId === undefined ? {} : { workCenterId: query.workCenterId }),
          page: pageOf(query.page, 1), pageSize: pageOf(query.pageSize, 20),
        });
        return context.json(result);
      });
    },
  );

  return new Hono().route('/', router);
});
