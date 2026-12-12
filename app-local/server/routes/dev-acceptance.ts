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

import {
  appendVerdict,
  buildSnapshot,
  USER_VERDICTS,
  verdictError,
  type AcceptanceSnapshot,
} from '../dev-tools/acceptance.js';
import {
  AcceptanceUnavailable,
  mutateState,
  readAcceptanceState,
  readChecklist,
} from '../dev-tools/acceptance-files.js';
import { isDevAccountSwitcherEnabled } from '../dev-tools/settings.js';

/**
 * 待验收事项的端点。沿用开发工具的开关：关着、或不是开发环境就一条路由都不注册（404）。
 * 开着时先认会话、再判管理员、最后才读文件 —— 403 的响应体里不会有任何验收标准文本。
 * 只有读取与逐条追加结论两个端点，没有修改与删除端点。这个模块只由
 * `server/dev-tools/register.ts` 动态引入（R-073）。
 */

const VerdictSchema = z.object({
  verdict: z.enum(['pass', 'fail']),
  note: z.string().max(2000).optional(),
});

const LinkSchema = z.object({ title: z.string(), url: z.string() });
const RowSchema = z.object({
  id: z.string(),
  domain: z.string(),
  name: z.string(),
  lane: z.string(),
  status: z.string(),
  criteria: z.string(),
  verdict: z.string(),
  links: z.array(LinkSchema),
});
const VerdictRecordSchema = z.object({
  id: z.string(),
  verdict: z.enum(['pass', 'fail']),
  note: z.string().optional(),
  at: z.string(),
});
const SnapshotSchema = z.object({
  generatedAt: z.string(),
  counts: z.object({ pending: z.number(), answered: z.number() }),
  items: z.array(
    RowSchema.extend({
      group: z.enum(['pending', 'answered']),
      latest: VerdictRecordSchema.nullable(),
    }),
  ),
});

function adminOnly(): ApiError {
  return new ApiError({
    status: 'PERMISSION_DENIED',
    reason: 'DEV_TOOLS_ADMIN_ONLY',
    domain: 'devTools',
    message: 'The acceptance checklist is available to administrators only.',
  });
}

function badRequest(reason: string): ApiError {
  return new ApiError({
    status: 'INVALID_ARGUMENT',
    reason,
    domain: 'devTools',
    message: 'The acceptance verdict is not valid.',
  });
}

function unavailable(error: unknown): ApiError {
  return new ApiError({
    status: 'UNAVAILABLE',
    reason: 'ACCEPTANCE_SOURCE_MISSING',
    domain: 'devTools',
    message: error instanceof Error ? error.message : '待验收事项的数据源读取失败',
  });
}

/** 「管理员」是不受限权限集的指派人，与待确认事项同一判定。 */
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

export function createAcceptanceRoutes(): AppApiRouteContribution<Application> {
  return defineApiRoutes((app) => {
    if (!isDevAccountSwitcherEnabled(app)) return new Hono();
    const router = new Hono<AuthEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);

    router.use('/dev/acceptance', auth.optional(), requireSignInSession());
    router.use('/dev/acceptance/*', auth.optional(), requireSignInSession());

    router.get(
      '/dev/acceptance',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Read the acceptance checklist',
        description:
          'Development builds only, administrators only. Reads the checklist and the untracked state file on every request; never writes the checklist.',
        operationId: 'getDevAcceptance',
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
          const [rows, state] = await Promise.all([
            readChecklist(),
            readAcceptanceState(),
          ]);
          const snapshot: AcceptanceSnapshot = buildSnapshot(rows, state);
          return context.json({ data: snapshot });
        } catch (error) {
          if (error instanceof AcceptanceUnavailable) throw unavailable(error);
          throw error;
        }
      },
    );

    router.post(
      '/dev/acceptance/:id/verdict',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Record a pass/fail verdict for one acceptance row',
        description:
          'Development builds only, administrators only. Appends one verdict; the result is kept only in the untracked local state file.',
        operationId: 'postDevAcceptanceVerdict',
        responses: {
          '201': dataResponse(SnapshotSchema),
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
      apiValidator('json', VerdictSchema),
      async (context) => {
        await requireAdmin(context, authz);
        const id = context.req.param('id');
        const body = context.req.valid('json');
        const at = new Date().toISOString();
        const reason = verdictError({ id, verdict: body.verdict, note: body.note ?? '', at });
        if (reason !== null) throw badRequest(reason);
        if (!USER_VERDICTS.includes(body.verdict)) throw badRequest('INVALID_VERDICT');
        try {
          const rows = await readChecklist();
          if (!rows.some((row) => row.id === id)) throw badRequest('UNKNOWN_ID');
          const state = await mutateState((current) => {
            const next = appendVerdict(
              current,
              id,
              body.verdict,
              body.note ?? '',
              at,
            );
            return { state: next, result: next };
          });
          return context.json({ data: buildSnapshot(rows, state) }, 201);
        } catch (error) {
          if (error instanceof AcceptanceUnavailable) throw unavailable(error);
          throw error;
        }
      },
    );

    return new Hono().route('/', router);
  });
}

export const apiRoutes = createAcceptanceRoutes();

export default apiRoutes;
