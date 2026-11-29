import { randomUUID } from 'node:crypto';

import {
  authenticationToken,
  type AuthEnv,
  type AuthSession,
} from '@nocobase/app-plugin-authentication';
import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import { defineHttpMiddleware, getRequestId } from '@nocobase/app-server/router';
import { databaseManagerToken } from '@nocobase/db';
import type { Context } from 'hono';
import type { Knex } from 'knex';

import { operationLogNow } from './helpers/record-operation.js';
import {
  WRITE_ENDPOINT_REGISTRY,
  type WriteEndpointRegistration,
} from './operation-log-registry.js';

/**
 * R-079 路由层兜底：框架自带写端点（登记表里 via === 'fallback' 的 181 行）的操作留痕。
 *
 * 这些端点的处理器在依赖包里，应用侧进不了它们的事务，所以不逐个改，而是在所有请求
 * 都经过的应用级 HTTP 中间件上记一笔。它跑在路由级鉴权之前，故自己解析用户会话
 * （照 server/ai-guard.ts 的写法）；匿名、机器凭据解析不出用户会话，不记。
 *
 * 四条同时满足才写：写方法 + 匹配到的路由模板命中兜底登记行、await next() 后是 2xx、
 * 能解析出用户会话。写只取路径参数，不读请求体，changeSummary / reason 一律 null。
 * 写在业务提交之后，不保证同事务；写失败只记错误日志，绝不动业务响应。
 */

const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/** 机器凭据与匿名请求都不记；运行令牌/机器密钥连会话都解析不出，这里再显式挡一道。 */
const MACHINE_CREDENTIAL_HEADERS = [
  'x-api-key',
  'x-nocobase-runner-key',
  'x-nocobase-run-token',
] as const;

export interface FallbackActor {
  readonly actorId: string;
  readonly actorName: string;
}

/** 落库行的形状与 recordOperation 写出来的一致：actor 只有 id/name，时间戳秒级带时区。 */
export interface FallbackLogRow {
  readonly id: string;
  readonly at: string;
  readonly actor_id: string;
  readonly actor_name: string;
  readonly doc_type: string;
  readonly doc_id: string | null;
  readonly doc_no: string | null;
  readonly action: string;
  readonly change_summary: string | null;
  readonly reason: string | null;
  readonly request_id: string;
}

export interface OperationLogFallbackOptions {
  /** 测试夹具用它追加/标显式接入的假端点；生产用登记表默认值。 */
  readonly registry?: readonly WriteEndpointRegistration[];
  /** 测试夹具用它观察写失败的错误日志；生产取容器里的 logger。 */
  readonly logger?: { error(...args: unknown[]): unknown };
}

/**
 * Hono 在中间件运行前已匹配好路由；跳过 ALL 中间件，取真正应答的那条模板。
 * 与框架 declaredRouteOf / safePath 取模板的口径一致，注册成 ALL 的兜底自己不会被算进去。
 */
function matchedTemplate(context: Context): { method: string; path: string } | undefined {
  const routes = context.req.matchedRoutes;
  for (let index = context.req.routeIndex; index < routes.length; index += 1) {
    const route = routes[index];
    if (route === undefined || route.method === 'ALL') continue;
    if (route.method !== context.req.method.toUpperCase()) continue;
    return { method: route.method.toUpperCase(), path: route.path };
  }
  return undefined;
}

/** 只取路径参数；不读请求体，也没有 filterByTk / body.id 这些兜底里拿不到的东西。 */
function pathParamOf(template: string, actual: string, name: string): string | null {
  const pattern = template.split('/');
  const values = actual.split('/');
  if (pattern.length !== values.length) return null;
  for (let index = 0; index < pattern.length; index += 1) {
    if (pattern[index] !== `:${name}`) continue;
    const raw = values[index];
    if (raw === undefined || raw === '') return null;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

async function actorOf(
  context: Context<AuthEnv>,
  authentication: NonNullable<ReturnType<typeof authenticationOf>> | undefined,
): Promise<FallbackActor | undefined> {
  const headers = context.req.raw.headers;
  if (MACHINE_CREDENTIAL_HEADERS.some((name) => (headers.get(name) ?? '').trim() !== '')) {
    return undefined;
  }
  let session: AuthSession | undefined;
  try {
    session =
      context.get('auth') ??
      (await authentication?.getSession(headers, {
        disableRefresh: true,
        disableCookieCache: true,
      }));
  } catch {
    return undefined;
  }
  if (!session || session.credential) return undefined;
  const actorId = session.user?.id === undefined ? '' : String(session.user.id);
  if (actorId === '') return undefined;
  const rawName = session.user?.name;
  const actorName = rawName === undefined || rawName === null || rawName === '' ? actorId : String(rawName);
  return { actorId, actorName };
}

function authenticationOf(app: Application) {
  return app.container.has(authenticationToken)
    ? app.container.resolve(authenticationToken)
    : undefined;
}

export function createOperationLogFallback(
  options: OperationLogFallbackOptions = {},
) {
  return defineHttpMiddleware<Application>({
    name: '@nocobase/app-local/operation-log-fallback',
    register(router, app) {
      const authentication = authenticationOf(app);
      const database = app.container.resolve(databaseManagerToken);
      const logger =
        options.logger ??
        (app.container.has(loggingToken)
          ? app.container.resolve(loggingToken).getLogger('operation-logs')
          : undefined);
      const byKey = new Map<string, WriteEndpointRegistration>();
      for (const row of options.registry ?? WRITE_ENDPOINT_REGISTRY) {
        if (row.via === 'fallback') {
          byKey.set(`${row.method.toUpperCase()} ${row.pathPattern}`, row);
        }
      }

      router.use('*', async (rawContext, next) => {
        const context = rawContext as unknown as Context<AuthEnv>;
        const method = context.req.method.toUpperCase();
        if (!WRITE_METHODS.has(method)) {
          await next();
          return;
        }
        const template = matchedTemplate(context);
        const row = template === undefined
          ? undefined
          : byKey.get(`${method} ${template.path}`);
        if (row === undefined) {
          await next();
          return;
        }
        const actor = await actorOf(context, authentication);
        if (actor === undefined) {
          await next();
          return;
        }

        await next();
        const status = context.res.status;
        if (status < 200 || status >= 300) return;

        const requestId = getRequestId(context);
        const log: FallbackLogRow = {
          id: randomUUID(),
          at: operationLogNow(),
          actor_id: actor.actorId,
          actor_name: actor.actorName,
          doc_type: row.docType,
          doc_id:
            row.docIdParam === undefined || template === undefined
              ? null
              : pathParamOf(template.path, context.req.path, row.docIdParam),
          doc_no: null,
          action: row.action,
          change_summary: null,
          reason: null,
          request_id: requestId,
        };
        try {
          const knex = await database.connection().client<Knex>();
          await knex('operation_logs').insert(log);
        } catch (error) {
          // 业务已经提交，写失败只记日志；异常上抛会被 api.onError 改成 500，覆盖成功响应。
          logger?.error(
            {
              event: 'operationLog.fallback.writeFailed',
              method,
              path: template?.path,
              requestId,
              error: error instanceof Error ? error.message : String(error),
            },
            'Failed to append a fallback operation log.',
          );
        }
      });
    },
  });
}

export const operationLogFallbackHttpMiddleware = createOperationLogFallback();
