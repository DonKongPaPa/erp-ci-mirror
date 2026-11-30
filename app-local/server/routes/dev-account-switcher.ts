import { requireSignInSession } from '@nocobase/app-plugin-api-keys/server';
import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication/server';
import {
  USER_LOCALE_PREFERENCE_KEY,
  userPreferencesServiceToken,
} from '@nocobase/app-plugin-users/server';
import type { Application } from '@nocobase/app-server/application';
import { i18nToken } from '@nocobase/app-server/i18n';
import { loggingToken } from '@nocobase/app-server/logging';
import { databaseManagerToken } from '@nocobase/db';
import {
  ApiError,
  apiErrorResponse,
  apiValidator,
  dataResponse,
  defineApiRoutes,
  describeRoute,
  getClientAddress,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { type Context, Hono } from 'hono';
import { z } from 'zod';

import { readDemoAccounts } from '../dev-tools/demo-accounts.js';
import { isDevAccountSwitcherEnabled } from '../dev-tools/settings.js';
import {
  clearReturnCookie,
  consumeUsableReturnTicket,
  issueReturnTicket,
  usableReturnTicket,
} from '../providers/dev-account-switcher.js';

/**
 * R-037 的两个开发工具接口。
 *
 * 只在「开关打开且是开发环境」时注册任何路由；其余时候这条路由贡献是空的，访问得到 404。
 * 这个条件与 provider 启动时用的是同一个函数（`isDevAccountSwitcherEnabled`），两处不会
 * 给出不同的答案。框架不在启动之后接受新的路由贡献，所以条件放在路由工厂里，而不是在
 * provider 里事后挂载。
 *
 * 两个接口都要求用户会话（`auth.required()` 之外再挡住个人密钥）；写操作照例校验来源
 * （`auth.required()` 对带 cookie 的写校验 Origin，缺了 403）。切换的本质是重新登录成目标账户：
 * 先注销当前会话，注销失败就在签发之前拒绝（旧会话留着会破坏验收第 5 条，且不能没有痕迹），
 * 成功后才用框架的 `signInUser` 给目标账户签发新会话，把 `Set-Cookie` 透传给客户端。
 */

const DevAccountSchema = z.object({
  id: z.string(),
  name: z.string(),
  username: z.string(),
  role: z.string(),
});

const SwitchAccountBody = z.object({ userId: z.string().min(1) });

/** 票的任何一种不合法都回同一个 410，不让人试探是哪一样不对。 */
function invalidReturnTicket(): ApiError {
  return new ApiError({
    status: 'FAILED_PRECONDITION',
    reason: 'RETURN_TICKET_INVALID',
    domain: 'devTools',
    message: 'The return ticket is missing, used, expired or invalid.',
    httpStatus: 410,
  });
}

/** 目标不在演示账户清单里。422 不在框架的标准状态表里，显式给 `httpStatus`。 */
function demoAccountNotFound(): ApiError {
  return new ApiError({
    status: 'FAILED_PRECONDITION',
    reason: 'DEMO_ACCOUNT_NOT_FOUND',
    domain: 'devTools',
    message: 'The target user is not one of the demo accounts.',
    httpStatus: 422,
  });
}

/**
 * 回程票在入口已被原子消费；注销或签发失败时不回滚，回包清掉 Cookie。
 * 浏览器不再拿着一张已作废的票重试 —— 用户要回原账户得重新输密码。
 */
function failedWithClearedCookie(
  app: Application,
  request: Request,
  error: ApiError,
): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  headers.append('set-cookie', clearReturnCookie(app, request));
  return new Response(JSON.stringify({ error: error.toPayload() }), {
    status: error.code,
    headers,
  });
}

/**
 * 注销旧会话失败：记一条警告就拒绝切换，绝不走到签发那一步。
 *
 * 日志只记谁在切、切到哪个演示账户、注销失败的原因（HTTP 状态或错误类型），不记请求头、
 * cookie 或令牌。响应是一个带 reason 的 503：这是下游认证端点没完成，不是调用方写错了。
 */
function signOutFailed(
  app: Application,
  context: Context<AuthEnv>,
  targetUsername: string,
  detail: string,
): ApiError {
  const caller = context.get('auth');
  app.container
    .resolve(loggingToken)
    .getLogger('app')
    .warn(
      {
        reason: 'DEMO_ACCOUNT_SIGN_OUT_FAILED',
        callerId: caller?.user?.id ?? 'unknown',
        targetUsername,
        signOutFailure: detail,
      },
      'Switching to a demo account failed because the previous session could not be signed out.',
    );
  return new ApiError({
    status: 'UNAVAILABLE',
    reason: 'DEMO_ACCOUNT_SIGN_OUT_FAILED',
    domain: 'devTools',
    message: `Could not end the current session before switching to "${targetUsername}".`,
  });
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    if (!isDevAccountSwitcherEnabled(app)) {
      // 关着、或环境不是开发：一条路由都不注册，访问得到应用的 404。
      return new Hono();
    }
    const router = new Hono<AuthEnv>();
    const auth = app.container.resolve(authenticationToken);
    const database = app.container.resolve(databaseManagerToken);

    // 只在这两个开发工具接口上收紧：个人密钥不算「已登录」，别处对密钥的态度不动。
    router.use('/dev-tools/accounts', auth.required(), requireSignInSession());
    router.use(
      '/dev-tools/switch-account',
      auth.required(),
      requireSignInSession(),
    );
    router.use(
      '/dev-tools/return-account',
      auth.required(),
      requireSignInSession(),
    );

    router.get(
      '/dev-tools/accounts',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'List the demo accounts a development build can switch to',
        operationId: 'listDevToolAccounts',
        responses: {
          '200': {
            description:
              'Demo accounts plus this browser’s usable return ticket, when present.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data', 'returnTo'],
                  properties: {
                    data: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['id', 'name', 'role', 'username'],
                        properties: {
                          id: { type: 'string' },
                          name: { type: 'string' },
                          role: { type: 'string' },
                          username: { type: 'string' },
                        },
                      },
                    },
                    returnTo: {
                      type: ['object', 'null'],
                      required: ['displayName'],
                      properties: { displayName: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
          '401': apiErrorResponse(401),
          '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        const accounts = await readDemoAccounts(database.connection());
        const usable = usableReturnTicket(app, context.req.raw);
        return context.json({
          data: accounts,
          returnTo: usable ? { displayName: usable.displayName } : null,
        });
      },
    );

    router.post(
      '/dev-tools/switch-account',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Switch the browser session to a demo account',
        description:
          'Development builds only. Ends the current session, then signs in as the target demo account.',
        operationId: 'switchDevToolAccount',
        responses: {
          '200': dataResponse(DevAccountSchema),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '422': {
            description:
              'The target is not one of the demo accounts (`DEMO_ACCOUNT_NOT_FOUND`).',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ApiErrorBody' },
              },
            },
          },
          '500': apiErrorResponse(500),
          '503': apiErrorResponse(503),
        },
      }),
      apiValidator('json', SwitchAccountBody),
      async (context) => {
        const { userId } = context.req.valid('json');
        const accounts = await readDemoAccounts(database.connection());
        const target = accounts.find((account) => account.id === userId);
        const caller = context.get('auth')?.user;
        const callerIsDemo = accounts.some(
          (account) => account.id === caller?.id,
        );
        if (!target) {
          throw demoAccountNotFound();
        }

        const clientAddress = getClientAddress(context);
        const request = context.req.raw;
        // 转发认证相关的头，但不带原请求的 Content-Length：下面两个请求都没有请求体。
        const headers = new Headers(request.headers);
        headers.delete('content-length');

        // `signInUser` 不会注销当前会话。注销失败就停在这里：继续签发会让旧的管理员
        // 会话一直有效、且没有任何痕迹，验收第 5 条在那条路径上就不成立了。
        const signOut = new URL('/api/auth/sign-out', request.url);
        let signOutResponse: Response;
        try {
          signOutResponse = await auth.handler(
            new Request(signOut, { method: 'POST', headers }),
            clientAddress === undefined ? {} : { clientAddress },
          );
        } catch (error) {
          throw signOutFailed(
            app,
            context,
            target.username,
            error instanceof Error ? error.name : 'unknown',
          );
        }
        if (!signOutResponse.ok) {
          throw signOutFailed(
            app,
            context,
            target.username,
            `http-${signOutResponse.status}`,
          );
        }

        // R-037：演示身份是点验用的固定账号。建号时没写语言偏好，早先一次语言切换
        // 又可能把 en-US 留在某个账号上（第四轮只有质量主管是英文），所以切过去之前
        // 按应用默认语言（zh-CN）写回。只碰演示账号的界面语言，不改任何业务授权。
        const preferences = app.container.resolve(userPreferencesServiceToken);
        await preferences.set(
          target.id,
          USER_LOCALE_PREFERENCE_KEY,
          app.container.resolve(i18nToken).getDefaultLocale(),
        );

        const signedIn = await auth.signInUser(
          target.id,
          new Request(request.url, { method: 'POST', headers }),
          clientAddress === undefined ? {} : { clientAddress },
        );
        if (!signedIn.ok) {
          throw new ApiError({
            status: 'INTERNAL',
            reason: 'DEMO_ACCOUNT_SIGN_IN_FAILED',
            domain: 'devTools',
            message: `Signing in as demo account "${target.username}" failed with ${signedIn.status}.`,
          });
        }

        const responseHeaders = new Headers({
          'content-type': 'application/json',
        });
        for (const cookie of signedIn.headers.getSetCookie()) {
          responseHeaders.append('set-cookie', cookie);
        }
        // 只有真实账户切走才签票；演示账户之间来回换不动原来的票，
        // 票跟着浏览器，回的仍是最早切走的那个人。
        if (!callerIsDemo && caller?.id) {
          responseHeaders.append(
            'set-cookie',
            issueReturnTicket(
              app,
              request,
              caller.id,
              caller.name ?? '',
            ),
          );
        }
        return new Response(JSON.stringify({ data: target }), {
          status: 200,
          headers: responseHeaders,
        });
      },
    );

    router.post(
      '/dev-tools/return-account',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Return this browser to the account that switched away',
        description:
          'Development builds only. No body: the return ticket is read from the hs_dev_return cookie.',
        operationId: 'returnDevToolAccount',
        responses: {
          '200': dataResponse(
            z.object({ id: z.string(), name: z.string() }),
          ),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '410': {
            description:
              'The ticket is missing, used, expired or does not match this browser (`RETURN_TICKET_INVALID`).',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ApiErrorBody' },
              },
            },
          },
          '500': apiErrorResponse(500),
          '503': apiErrorResponse(503),
        },
      }),
      async (context) => {
        const request = context.req.raw;
        // 验票与消费是一步：下面的两次 await 之前票已经作废，并发请求拿不到第二张。
        const ticket = consumeUsableReturnTicket(app, request);
        if (!ticket) throw invalidReturnTicket();

        const clientAddress = getClientAddress(context);
        const headers = new Headers(request.headers);
        headers.delete('content-length');
        const signOut = new URL('/api/auth/sign-out', request.url);
        let signOutResponse: Response;
        try {
          signOutResponse = await auth.handler(
            new Request(signOut, { method: 'POST', headers }),
            clientAddress === undefined ? {} : { clientAddress },
          );
        } catch (error) {
          return failedWithClearedCookie(
            app,
            request,
            signOutFailed(
              app,
              context,
              'return ticket',
              error instanceof Error ? error.name : 'unknown',
            ),
          );
        }
        if (!signOutResponse.ok) {
          return failedWithClearedCookie(
            app,
            request,
            signOutFailed(
              app,
              context,
              'return ticket',
              `http-${signOutResponse.status}`,
            ),
          );
        }

        const signedIn = await auth.signInUser(
          ticket.userId,
          new Request(request.url, { method: 'POST', headers }),
          clientAddress === undefined ? {} : { clientAddress },
        );
        if (!signedIn.ok) {
          return failedWithClearedCookie(
            app,
            request,
            new ApiError({
              status: 'INTERNAL',
              reason: 'RETURN_ACCOUNT_SIGN_IN_FAILED',
              domain: 'devTools',
              message: `Signing back in failed with ${signedIn.status}.`,
            }),
          );
        }

        // 票已在入口消费；签发失败也不回滚，回包在失败分支里清 Cookie。
        const responseHeaders = new Headers({
          'content-type': 'application/json',
        });
        for (const cookie of signedIn.headers.getSetCookie()) {
          responseHeaders.append('set-cookie', cookie);
        }
        responseHeaders.append('set-cookie', clearReturnCookie(app, request));
        return new Response(
          JSON.stringify({
            data: { id: ticket.userId, name: ticket.displayName },
          }),
          { status: 200, headers: responseHeaders },
        );
      },
    );

    return new Hono().route('/', router);
  },
);

export default apiRoutes;
