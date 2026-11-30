import { authenticationToken } from '@nocobase/app-plugin-authentication/server';
import {
  UserManagementError,
  userManagementServiceToken,
} from '@nocobase/app-plugin-users/server';
import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import { databaseManagerToken } from '@nocobase/db';
import { ServiceProvider } from '@nocobase/service-provider';
import { createHash, randomBytes } from 'node:crypto';

import { DEMO_ACCOUNTS, demoAccountEmail } from '../dev-tools/demo-accounts.js';
import { isDevAccountSwitcherEnabled } from '../dev-tools/settings.js';
import { STAFF_PERMISSION_SET } from './staff-baseline.js';

interface StartupLogger {
  warn(bindings: Record<string, unknown>, message: string): void;
}


/**
 * R-037 回程票（2026-11-30 加节）。一张票只认签发它的那个浏览器、只能用一次、只限四小时，
 * 且只能回到签发时那个人。服务端只留 Cookie 的 SHA-256，不留明文与口令。
 */
export const RETURN_TICKET_COOKIE = 'hs_dev_return';
export const RETURN_TICKET_TTL_SECONDS = 4 * 60 * 60;

interface ReturnTicket {
  readonly cookieHash: string;
  readonly userId: string;
  readonly displayName: string;
  readonly expiresAt: number;
  usedAt: number | undefined;
}

/** 一个应用实例一张表：生产里每进程一个应用，测试里按 app 隔离，票不互相串。 */
const ticketTables = new WeakMap<Application, Map<string, ReturnTicket>>();

function ticketTable(app: Application): Map<string, ReturnTicket> {
  let table = ticketTables.get(app);
  if (!table) {
    table = new Map<string, ReturnTicket>();
    ticketTables.set(app, table);
  }
  return table;
}

export function hashReturnCookie(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function readReturnCookie(request: Request): string | undefined {
  const header = request.headers.get('cookie');
  if (!header) return undefined;
  for (const pair of header.split(';')) {
    const separator = pair.indexOf('=');
    if (separator < 0) continue;
    if (pair.slice(0, separator).trim() === RETURN_TICKET_COOKIE) {
      return pair.slice(separator + 1).trim();
    }
  }
  return undefined;
}

function isSecureRequest(request: Request): boolean {
  if (new URL(request.url).protocol === 'https:') return true;
  // 转发到本机时外层是 https：代理带上 x-forwarded-proto，按它判定。
  const forwarded = request.headers.get('x-forwarded-proto');
  return forwarded?.split(',')[0]?.trim().toLowerCase() === 'https';
}

/**
 * Cookie 的 Path = 请求地址里 `/api/dev-tools` 之前的前缀 + `/api/dev-tools`，不写死。
 * 直连时前缀来自请求地址；经转发到本机时框架把 base path 剥掉，这时用应用自己发布的
 * `publicBasePath` 补回来 —— 否则浏览器请求的是 `/main/api/dev-tools/*`，却拿不到
 * Path 为 `/api/dev-tools` 的票。
 */
export function returnTicketCookiePath(
  pathname: string,
  publicBasePath: string,
): string {
  const marker = '/api/dev-tools';
  const at = pathname.indexOf(marker);
  const prefix = at > 0 ? pathname.slice(0, at) : publicBasePath;
  return `${prefix.replace(/\/+$/u, '')}${marker}`;
}

function serializeReturnCookie(
  app: Application,
  request: Request,
  value: string,
  maxAge: number,
): string {
  const parts = [
    `${RETURN_TICKET_COOKIE}=${value}`,
    `Max-Age=${maxAge}`,
    `Path=${returnTicketCookiePath(
      new URL(request.url).pathname,
      app.publicBasePath,
    )}`,
    'HttpOnly',
    'SameSite=Strict',
  ];
  if (isSecureRequest(request)) parts.push('Secure');
  return parts.join('; ');
}

/** 真实账户切走时签票；同浏览器上一张票先作废，已过期的票顺手清掉。 */
export function issueReturnTicket(
  app: Application,
  request: Request,
  userId: string,
  displayName: string,
): string {
  const table = ticketTable(app);
  const now = Date.now();
  const previous = readReturnCookie(request);
  if (previous !== undefined) {
    const old = table.get(hashReturnCookie(previous));
    if (old && old.usedAt === undefined) old.usedAt = now;
  }
  for (const [hash, ticket] of table) {
    if (ticket.expiresAt <= now) table.delete(hash);
  }

  const value = randomBytes(16).toString('base64url');
  const hash = hashReturnCookie(value);
  table.set(hash, {
    cookieHash: hash,
    userId,
    displayName,
    expiresAt: now + RETURN_TICKET_TTL_SECONDS * 1000,
    usedAt: undefined,
  });
  return serializeReturnCookie(app, request, value, RETURN_TICKET_TTL_SECONDS);
}

export interface UsableReturnTicket {
  readonly userId: string;
  readonly displayName: string;
}

/** 票存在、未用、未过期、哈希对得上才可用；任何一样不满足都回 undefined。 */
export function usableReturnTicket(
  app: Application,
  request: Request,
): UsableReturnTicket | undefined {
  const value = readReturnCookie(request);
  if (!value) return undefined;
  const ticket = ticketTable(app).get(hashReturnCookie(value));
  if (!ticket || ticket.usedAt !== undefined || ticket.expiresAt <= Date.now()) {
    return undefined;
  }
  return { userId: ticket.userId, displayName: ticket.displayName };
}

/**
 * 验票与消费一步完成：同一个同步段里查表、判未用未过期、立刻置 usedAt，之后才有 await。
 * Node 单线程保证同票并发只有一个请求拿到它；后续注销或签发失败也不会把票放回可用。
 */
export function consumeUsableReturnTicket(
  app: Application,
  request: Request,
): UsableReturnTicket | undefined {
  const value = readReturnCookie(request);
  if (!value) return undefined;
  const ticket = ticketTable(app).get(hashReturnCookie(value));
  if (!ticket || ticket.usedAt !== undefined || ticket.expiresAt <= Date.now()) {
    return undefined;
  }
  ticket.usedAt = Date.now();
  return { userId: ticket.userId, displayName: ticket.displayName };
}

export function clearReturnCookie(app: Application, request: Request): string {
  return serializeReturnCookie(app, request, '', 0);
}

/** 排障与测试用：只回拷贝；表里没有 Cookie 明文与口令。 */
export function snapshotReturnTickets(
  app: Application,
): readonly ReturnTicket[] {
  return [...ticketTable(app).values()].map((ticket) => ({ ...ticket }));
}

/**
 * R-037 开发工具的启动逻辑：建出演示账户。
 *
 * 只在开发环境被登记（`server/dev-tools/register.ts`），关着的时候什么都不做、不建账户。
 * 「配置开着但环境不是开发就起不来」那条约束在生产常驻的启动守卫里
 * （`server/providers/dev-tools-guard.ts`）：那个文件不能引用这一个。两个接口由路由贡献按同一个
 * 条件挂载（`server/routes/dev-account-switcher.ts`），框架不在启动之后接受新的路由贡献。
 */
export default class DevAccountSwitcherProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.dev-account-switcher';

  public override async boot(): Promise<void> {
    if (!isDevAccountSwitcherEnabled(this.app)) return;
    await this.ensureDemoAccounts();
  }

  /**
   * 按用户名查重，已存在就跳过；只建还没有的账户。
   * 查重不过滤停用与删除：按设计「管理员的删除要算数」，重启不自动恢复、也不另建同名用户。
   * 密码是启动时生成的长随机串，不记录、不输出：这些账户不能靠密码登录，只能靠切换进入。
   */
  private async ensureDemoAccounts(): Promise<void> {
    // 没有认证与用户插件就没有会话可签发、没有账户可建。宁可起不来，也不悄悄少挂一半。
    if (
      !this.app.container.has(authenticationToken) ||
      !this.app.container.has(userManagementServiceToken)
    ) {
      throw new Error(
        '开发工具不能启用：authentication 与 users 插件必须都在组合里。',
      );
    }
    const database = this.app.container.resolve(databaseManagerToken);
    const users = this.app.container.resolve(userManagementServiceToken);
    const connection = database.connection();
    const logger: StartupLogger = this.app.container.has(loggingToken)
      ? this.app.container.resolve(loggingToken).getLogger('app')
      : { warn: (bindings, message) => console.warn(message, bindings) };

    for (const account of DEMO_ACCOUNTS) {
      const existing = await connection.query
        .selectFrom('user')
        .select('id')
        .where('username', '=', account.username)
        .executeTakeFirst();
      if (existing) {
        continue;
      }
      try {
        await users.create({
          name: account.name,
          username: account.username,
          email: demoAccountEmail(account.username),
          password: randomBytes(32).toString('base64url'),
          // R-026：演示账户里的「人」都带基线角色 staff。users.create 在建完之后按这份
          // 清单整体替换直接角色，所以不能只靠建人初始化器；显式写进来。重跑时账户已
          // 存在就跳过，不会重复指派。
          roleScopes: {
            app: [...new Set([account.role, STAFF_PERMISSION_SET])],
          },
        });
      } catch (error) {
        // R-075：执行过的 seed 没重跑，老环境可能缺后来加的角色。users.create 在
        // 建号事务里抛这个错，事务回滚，不会留下没挂上角色的孤儿账号。跳过这一个，
        // 继续建后面的；别的错误照旧抛出，不让启动失败掩盖真正的问题。
        if (
          error instanceof UserManagementError &&
          error.code === 'INVALID_ROLE_SCOPE_VALUE'
        ) {
          logger.warn(
            {
              reason: 'DEMO_ACCOUNT_ROLE_MISSING',
              username: account.username,
              role: account.role,
            },
            `演示账号 ${account.username} 的角色 ${account.role} 不存在，已跳过；先 \`pnpm nocobase db apply\` 把缺的角色补上，再重启应用。`,
          );
          continue;
        }
        throw error;
      }
    }
  }
}
