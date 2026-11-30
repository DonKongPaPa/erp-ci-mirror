import { requireSignInSession } from '@nocobase/app-plugin-api-keys/server';
import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication/server';
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  ApiError,
  apiErrorResponse,
  apiValidator,
  dataResponse,
  defineApiRoutes,
  describeRoute,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { type Context, Hono } from 'hono';
import { z } from 'zod';

import { isDevAccountSwitcherEnabled } from '../dev-tools/settings.js';
import {
  appendCorrection,
  readTendencySources,
} from '../dev-tools/tendencies-files.js';
import {
  buildSnapshot,
  DIMENSION_IDS,
  signalsFromSources,
  type DimensionId,
} from '../dev-tools/tendencies.js';

/**
 * R-088 用户倾向画像的开发区端点。沿用开发工具的开关：关着、或不是开发环境就一条路由都不注册（404）。
 * 开着时先认会话、再判管理员、最后才读文件 —— 403 的响应体里不会有任何信号文本。
 * 纠正只追加，不修改也不删除；这个模块只由 `server/dev-tools/register.ts` 动态引入（R-073）。
 */

const DimensionSchema = z.object({
  id: z.string(),
  label: z.string(),
  samples: z.number(),
  accepted: z.number(),
  overturned: z.number(),
  supplemented: z.number(),
  defect: z.number(),
  silent: z.number(),
  conclusion: z.string(),
  evidence: z.array(z.string()),
});

const SignalSchema = z.object({
  id: z.string(),
  source: z.string(),
  dimension: z.string().nullable(),
  direction: z.string(),
  text: z.string(),
});

const SnapshotSchema = z.object({
  generatedAt: z.string(),
  dimensions: z.array(DimensionSchema),
  signals: z.object({
    total: z.number(),
    unmapped: z.number(),
    items: z.array(SignalSchema),
  }),
});

const CorrectionSchema = z.object({ note: z.string().max(1000).optional() });

function adminOnly(): ApiError {
  return new ApiError({
    status: 'PERMISSION_DENIED',
    reason: 'DEV_TOOLS_ADMIN_ONLY',
    domain: 'devTools',
    message: 'The tendencies page is available to administrators only.',
  });
}

function badRequest(reason: string): ApiError {
  return new ApiError({
    status: 'INVALID_ARGUMENT',
    reason,
    domain: 'devTools',
    message: 'The correction is not valid.',
  });
}

function unavailable(error: unknown): ApiError {
  return new ApiError({
    status: 'UNAVAILABLE',
    reason: 'TENDENCIES_SOURCE_MISSING',
    domain: 'devTools',
    message:
      error instanceof Error ? error.message : '倾向画像的数据源读取失败',
  });
}

/** 「管理员」是不受限权限集的指派人，与看板、待确认事项、测试反馈同一判定。 */
async function requireAdmin(
  context: Context<AuthEnv>,
  authz: AppAuthorization,
): Promise<void> {
  const userId = context.get('auth')?.user?.id;
  if (userId === undefined || userId === null) throw adminOnly();
  const effective = await authz.permissionSets.getEffective({
    principal: { type: 'user', id: String(userId) },
  });
  const admin = effective.some(
    (set) => authz.permissionSets.protection(set.key)?.unrestricted === true,
  );
  if (!admin) throw adminOnly();
}

export function createTendenciesRoutes(): AppApiRouteContribution<Application> {
  return defineApiRoutes((app) => {
    if (!isDevAccountSwitcherEnabled(app)) return new Hono();
    const router = new Hono<AuthEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);

    router.use('/dev/tendencies', auth.optional(), requireSignInSession());
    router.use('/dev/tendencies/*', auth.optional(), requireSignInSession());

    router.get(
      '/dev/tendencies',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Read the user tendency profile',
        description:
          'Development builds only, administrators only. Rebuilds the ten dimensions from four signal sources on every request; never writes the in-repo profile page.',
        operationId: 'getDevTendencies',
        responses: {
          '200': dataResponse(SnapshotSchema),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '503': apiErrorResponse(503),
        },
      }),
      async (context) => {
        await requireAdmin(context, authz);
        try {
          const { sources, corrections } = await readTendencySources();
          return context.json({
            data: buildSnapshot(signalsFromSources(sources), corrections),
          });
        } catch (error) {
          if (
            error instanceof Error &&
            error.name === 'TendenciesUnavailable'
          ) {
            throw unavailable(error);
          }
          throw error;
        }
      },
    );

    router.post(
      '/dev/tendencies/:dimension/corrections',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Append a correction to one decision dimension',
        description:
          'Development builds only, administrators only. Appends a correction signal to the untracked corrections file; never edits or deletes an existing one.',
        operationId: 'postDevTendencyCorrection',
        responses: {
          '201': dataResponse(
            z.object({ dimension: z.string(), at: z.string() }),
          ),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '503': apiErrorResponse(503),
        },
      }),
      async (context, next) => {
        await requireAdmin(context, authz);
        await next();
      },
      apiValidator('json', CorrectionSchema),
      async (context) => {
        await requireAdmin(context, authz);
        const dimension = context.req.param('dimension');
        if (!DIMENSION_IDS.includes(dimension as DimensionId)) {
          throw badRequest('UNKNOWN_DIMENSION');
        }
        const note = context.req.valid('json').note ?? '';
        const at = new Date().toISOString();
        try {
          const correction = await appendCorrection(
            dimension as DimensionId,
            note,
            at,
          );
          return context.json(
            { data: { dimension: correction.dimension, at: correction.at } },
            201,
          );
        } catch (error) {
          if (
            error instanceof Error &&
            error.name === 'TendenciesUnavailable'
          ) {
            throw unavailable(error);
          }
          throw error;
        }
      },
    );

    return new Hono().route('/', router);
  });
}

export const apiRoutes = createTendenciesRoutes();

export default apiRoutes;
