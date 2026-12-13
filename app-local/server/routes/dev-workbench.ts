import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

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
  defineApiRoutes,
  describeRoute,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { type Context, Hono } from 'hono';

import { isDevAccountSwitcherEnabled } from '../dev-tools/settings.js';

/**
 * R-044 加片：调度工作台的只读端点。
 *
 * 沿用开发工具的开关：关着、或不是开发环境就一条路由都不注册（404）。开着时先认会话、再判管理员、
 * 最后才执行生成脚本 —— 401 / 403 的响应体里没有任何页面内容。
 *
 * 每次请求都重新跑 `scripts/dev/workbench.mjs`，手机上看到的是此刻的数据；脚本路径从本文件的位置算出，
 * 不接受任何入参，也不提供读别的文件的途径。生成是进程内串行的：后来的请求等前一个跑完。
 *
 * 这个模块只由 `server/dev-tools/register.ts` 动态引入，部署产物里没有它（R-073）。
 */

const execFileAsync = promisify(execFile);

/** 仓库根、脚本与页面输出都从服务端文件的位置算出，不读请求。 */
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SCRIPT_PATH = fileURLToPath(
  new URL('../../../scripts/dev/workbench.mjs', import.meta.url),
);
const OUTPUT_PATH = fileURLToPath(
  new URL('../../../.local/workbench/index.html', import.meta.url),
);

const GENERATE_TIMEOUT_MS = 120_000;

const PAGE_HEADERS = new Headers({
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
});

/**
 * 同一时刻只跑一个生成进程。上一个失败不影响下一个：队列本身永远落回已解决状态，
 * 每个请求自己的结果（成功或失败）由它自己的 Promise 带回。
 */
let generationQueue: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const next = generationQueue.then(task, task);
  generationQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * 子进程只拿运行脚本需要的东西：找不到可执行文件（PATH）、gh 的配置（HOME）、
 * 格式化用的语言与时区，以及脚本自己的 WORKBENCH_* 开关。应用配置与密钥不进子进程。
 */
const CHILD_ENV_KEYS = ['PATH', 'HOME', 'LANG', 'TZ'] as const;

export function workbenchChildEnv(
  source: NodeJS.ProcessEnv,
  options: { readonly appBase?: string; readonly appMode?: boolean },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of CHILD_ENV_KEYS) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(source)) {
    if (
      key.startsWith('WORKBENCH_') &&
      key !== 'WORKBENCH_APP_BASE' &&
      key !== 'WORKBENCH_IN_APP' &&
      value !== undefined
    ) {
      env[key] = value;
    }
  }
  if (options.appBase) env.WORKBENCH_APP_BASE = options.appBase;
  if (options.appMode) env.WORKBENCH_IN_APP = '1';
  return env;
}

/**
 * 浏览器这次实际访问的地址 + 应用前缀。请求 URL 带的是它真正访问的 origin（反向代理
 * 保留 Host 时就是演示域名）；只有服务端看到的是回环地址、而配置里又有公开地址时才退回配置。
 * 不从 X-Forwarded-* 之类的请求头里取。
 */
function appBaseFor(context: Context<AuthEnv>, app: Application): string {
  const request = new URL(context.req.url);
  const configured = app.config.get<string>('app.publicOrigin');
  const loopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(
    request.hostname,
  );
  const origin = loopback && configured ? configured : request.origin;
  const basePath = app.publicBasePath.replace(/\/+$/u, '');
  return `${origin.replace(/\/+$/u, '')}${basePath}`;
}

async function generateWorkbench(
  context: Context<AuthEnv>,
  app: Application,
): Promise<string> {
  await execFileAsync(process.execPath, [SCRIPT_PATH], {
    cwd: REPO_ROOT,
    env: workbenchChildEnv(process.env, {
      appBase: appBaseFor(context, app),
      appMode: true,
    }),
    timeout: GENERATE_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  return readFile(OUTPUT_PATH, 'utf8');
}

function adminOnly(): ApiError {
  return new ApiError({
    status: 'PERMISSION_DENIED',
    reason: 'DEV_TOOLS_ADMIN_ONLY',
    domain: 'devTools',
    message: 'The workbench is available to administrators only.',
  });
}

/** 「管理员」是不受限权限集的指派人，不认死键名（与看板、导入工具同一判定）。 */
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

export function createWorkbenchRoutes(): AppApiRouteContribution<Application> {
  return defineApiRoutes((app) => {
    if (!isDevAccountSwitcherEnabled(app)) return new Hono();
    const router = new Hono<AuthEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);

    router.use('/dev/workbench', auth.required(), requireSignInSession());
    router.get(
      '/dev/workbench',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Render the dispatch workbench page',
        description:
          'Development builds only, administrators only. Runs scripts/dev/workbench.mjs on every request and returns the generated page; never accepts input or writes anything else.',
        operationId: 'getDevWorkbench',
        responses: {
          '200': {
            description: 'The workbench page as HTML',
            content: { 'text/html': { schema: { type: 'string' } } },
          },
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await requireAdmin(context, authz);
        let html: string;
        try {
          html = await oneAtATime(() => generateWorkbench(context, app));
        } catch {
          throw new ApiError({
            status: 'INTERNAL',
            reason: 'DEV_WORKBENCH_FAILED',
            domain: 'devTools',
            message: 'The workbench page could not be generated.',
          });
        }
        return new Response(html, { status: 200, headers: PAGE_HEADERS });
      },
    );

    return new Hono().route('/', router);
  });
}

export const apiRoutes = createWorkbenchRoutes();

export default apiRoutes;
