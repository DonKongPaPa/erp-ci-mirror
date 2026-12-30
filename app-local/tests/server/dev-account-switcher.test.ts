// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { authenticationToken } from '@nocobase/app-plugin-authentication/server';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { loggingToken } from '@nocobase/app-server/logging';
import type { Application } from '@nocobase/app-server/application';
import { i18nToken } from '@nocobase/app-server/i18n';
import type { DatabaseConnection } from '@nocobase/db';
import type { TestApp } from '@nocobase/app-testing/server';
import { describe, expect, test, vi } from 'vitest';

import { createAppTest, createTestApp } from '../helpers/test-app.js';
import { isDevelopmentNodeEnv } from '../../server/dev-tools/settings.js';
import {
  hashReturnCookie,
  returnTicketCookiePath,
  snapshotReturnTickets,
} from '../../server/providers/dev-account-switcher.js';
import DevAccountSwitcherProvider from '../../server/providers/dev-account-switcher.js';
import DevToolsGuardProvider from '../../server/providers/dev-tools-guard.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-037 开发环境专用的多用户快捷切换，服务端部分。
 *
 * 验收标准第 1–5 条。两个应用各自独立：开启的那个跑在开发环境（`NODE_ENV=development`），
 * 演示账户由 provider 在启动时建出来；关着的那个用默认配置，证明默认是关的、库里没有演示账户。
 * 「生产环境开不了」直接起一个生产环境的应用，断言启动失败并带上那句错。
 */

interface ApiErrorBody {
  error: {
    code: number;
    status: string;
    reason: string;
    domain: string;
    message: string;
  };
  data?: unknown;
}

interface Account {
  id: string;
  name: string;
  username: string;
  role: string;
}

const config = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};

const json = (body: unknown, method = 'POST', origin = 'http://localhost') => ({
  method,
  headers: { 'content-type': 'application/json', origin },
  body: JSON.stringify(body),
});

const cookieOf = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((header) => header.split(';')[0])
    .join('; ');

const expectedAccounts = [
  {
    username: 'demo.quality_manager',
    name: '演示 · 质量主管',
    role: 'quality_manager',
  },
  {
    username: 'demo.quality_inspector',
    name: '演示 · 质量员',
    role: 'quality_inspector',
  },
  {
    username: 'demo.dept_manager',
    name: '演示 · 部门主管',
    role: 'dept_manager',
  },
  { username: 'demo.staff', name: '演示 · 普通员工', role: 'staff' },
  { username: 'demo.warehouse', name: '演示 · 仓管', role: 'warehouse' },
  { username: 'demo.purchase', name: '演示 · 采购', role: 'purchase' },
  { username: 'demo.sales', name: '演示 · 销售', role: 'sales' },
  { username: 'demo.after_sales', name: '演示 · 售后', role: 'after_sales' },
  { username: 'demo.finance', name: '演示 · 财务', role: 'finance' },
  { username: 'demo.planning', name: '演示 · 计划', role: 'planning' },
  { username: 'demo.craft', name: '演示 · 工艺', role: 'craft' },
  { username: 'demo.production', name: '演示 · 生产', role: 'production' },
] as const;

interface AccountReader {
  fetch(path: string, init?: RequestInit): Promise<Response>;
}

const readAccounts = async (
  session: AccountReader,
): Promise<readonly Account[]> => {
  const response = await session.fetch('/dev-tools/accounts');
  expect(response.status).toBe(200);
  const body = (await response.json()) as { data: readonly Account[] };
  return body.data;
};

describe('enabled in development', () => {
  // 一个 describe 里一个应用；两个应用在同一个文件里，所以用 test scope，测试之间互不影响。
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    server: { env: { NODE_ENV: 'development' } },
    config: { ...config, devTools: { accountSwitcher: { enabled: true } } },
  });

  test('lists one demo account per business role with only four fields', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);

    expect(
      accounts.map(({ username, name, role }) => ({ username, name, role })),
    ).toEqual(expectedAccounts);
    expect(new Set(accounts.map((account) => account.id)).size).toBe(
      expectedAccounts.length,
    );
    for (const account of accounts) {
      expect(Object.keys(account).sort()).toEqual([
        'id',
        'name',
        'role',
        'username',
      ]);
    }
    // 姓名、标识之外不放任何人员信息：R-028 的选择性暴露。
    expect(JSON.stringify(accounts)).not.toContain('@');
  });

  test('publishes the switch to the client where the tools are registered', async ({
    app,
  }) => {
    expect(app.config.get('devTools.accountSwitcher.enabled')).toBe(true);
    expect(app.config.publicValues?.()).toMatchObject({
      devTools: { accountSwitcher: { enabled: true } },
    });
  });

  test('R-026: every demo person account carries the staff baseline, exactly once', async ({
    connection,
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);
    const assignments = await connection.query
      .selectFrom('authorizationPermissionSetAssignments')
      .select(['subjectId', 'permissionSetKey'])
      .where('subjectType', '=', 'user')
      .where(
        'subjectId',
        'in',
        accounts.map((account) => account.id),
      )
      .execute();
    for (const account of accounts) {
      const sets = assignments
        .filter((row) => String(row.subjectId) === account.id)
        .map((row) => String(row.permissionSetKey))
        .sort();
      // 业务角色加上基线 staff；staff 恰好一条（重跑不重复指派）。
      expect(sets, `${account.username} 的权限集`).toEqual(
        [...new Set([account.role, 'staff'])].sort(),
      );
    }
  });

  test('switching ends the current session and signs in as the target', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    expect((await admin.fetch('/users')).status).toBe(200);
    const accounts = await readAccounts(admin);
    const staff = accounts.find((account) => account.username === 'demo.staff');
    const manager = accounts.find(
      (account) => account.username === 'demo.quality_manager',
    );
    expect(staff).toBeDefined();
    expect(manager).toBeDefined();

    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff!.id }),
    );
    expect(switched.status).toBe(200);
    const cookies = switched.headers.getSetCookie();
    expect(cookies.length).toBeGreaterThan(0);
    const body = (await switched.json()) as { data: Account };
    expect(body.data).toEqual(staff);
    expect(JSON.stringify(body)).not.toContain('@');

    // 旧凭据是真的失效了：认证端点与业务端点都回到 401，而不是还挂在原来的会话上。
    expect((await admin.fetch('/users/me/preferences')).status).toBe(401);
    expect((await admin.fetch('/quality/tickets')).status).toBe(401);

    // 新会话就是目标账户本人：身份是 staff，用户管理没有权限。
    const staffCookie = cookieOf(switched);
    expect(staffCookie).not.toBe('');
    const session = await testApp.request('/auth/get-session', {
      headers: { cookie: staffCookie },
    });
    const sessionBody = (await session.json()) as {
      user: { id: string; username: string };
    };
    expect(sessionBody.user.id).toBe(staff!.id);
    expect(sessionBody.user.username).toBe('demo.staff');
    expect(
      (
        await testApp.request('/users/me/preferences', {
          headers: { cookie: staffCookie },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await testApp.request('/users', {
          headers: { cookie: staffCookie },
        })
      ).status,
    ).toBe(403);

    // 演示账户之间可以直接再换；换到质量主管后，质量工单按那个角色的授权通过。
    expect(
      (
        await testApp.request('/quality/tickets', {
          headers: { cookie: staffCookie },
        })
      ).status,
    ).toBe(403);
    const toManager = await testApp.request('/dev-tools/switch-account', {
      method: 'POST',
      headers: {
        cookie: staffCookie,
        'content-type': 'application/json',
        origin: 'http://localhost',
      },
      body: JSON.stringify({ userId: manager!.id }),
    });
    expect(toManager.status).toBe(200);
    const managerCookie = cookieOf(toManager);
    expect(
      (
        await testApp.request('/quality/tickets', {
          headers: { cookie: managerCookie },
        })
      ).status,
    ).toBe(200);
  });

  test('refuses anonymous callers, a missing origin and a foreign target', async ({
    testApp,
  }) => {
    expect((await testApp.request('/dev-tools/accounts')).status).toBe(401);
    expect(
      (
        await testApp.request(
          '/dev-tools/switch-account',
          json({ userId: 'not-signed-in' }),
        )
      ).status,
    ).toBe(401);

    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);

    // 写操作缺 Origin：框架的来源校验在业务判断之前拒绝。
    const noOrigin = await admin.fetch('/dev-tools/switch-account', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: accounts[0]!.id }),
    });
    expect(noOrigin.status).toBe(403);
    expect(((await noOrigin.json()) as ApiErrorBody).error.reason).toBe(
      'INVALID_CSRF_ORIGIN',
    );

    const foreign = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: accounts[0]!.id }, 'POST', 'https://untrusted.example'),
    );
    expect(foreign.status).toBe(403);

    // 清单之外的人（这里是管理员自己）切不过去，响应里不带任何账户字段。
    const outside = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: admin.user.id }),
    );
    expect(outside.status).toBe(422);
    const errorBody = (await outside.json()) as ApiErrorBody;
    expect(errorBody.error.reason).toBe('DEMO_ACCOUNT_NOT_FOUND');
    expect(errorBody.data).toBeUndefined();
    expect(Object.keys(errorBody)).toEqual(['error']);
    expect(JSON.stringify(errorBody)).not.toContain(admin.user.email);

    // 被拒的切换不注销当前会话。
    expect((await admin.fetch('/users/me/preferences')).status).toBe(200);
  });

  test('switching to a demo account resets a stale interface language to the application default', async ({
    connection,
    testApp,
    app,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);
    const manager = accounts.find(
      (account) => account.username === 'demo.quality_manager',
    );
    expect(manager).toBeDefined();
    const now = new Date();
    await connection.query
      .insertInto('userPreferences')
      .values({
        id: 'r4-stale-locale',
        userId: manager!.id,
        key: 'i18n.locale',
        value: JSON.stringify('en-US'),
        createdAt: now,
        updatedAt: now,
      })
      .execute();
    const before = await connection.query
      .selectFrom('userPreferences')
      .select('value')
      .where('userId', '=', manager!.id)
      .where('key', '=', 'i18n.locale')
      .executeTakeFirst();
    expect(JSON.parse(String(before!.value))).toBe('en-US');

    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: manager!.id }),
    );
    expect(switched.status).toBe(200);
    const after = await connection.query
      .selectFrom('userPreferences')
      .select('value')
      .where('userId', '=', manager!.id)
      .where('key', '=', 'i18n.locale')
      .executeTakeFirst();
    expect(JSON.parse(String(after!.value))).toBe(
      app.container.resolve(i18nToken).getDefaultLocale(),
    );
  });

  // 注销失败就不签发：切换失败并说得出原因、留一条不带令牌的警告，旧会话不被换成新会话。
  test('a failed sign-out refuses the switch before a new session is signed', async ({
    testApp,
    app,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);
    const staff = accounts.find((account) => account.username === 'demo.staff');
    expect(staff).toBeDefined();

    const auth = app.container.resolve(authenticationToken);
    const realHandler = auth.handler.bind(auth);
    const failedSignOut = vi
      .spyOn(auth, 'handler')
      .mockImplementation((request, options) =>
        new URL(request.url).pathname.endsWith('/auth/sign-out')
          ? Promise.resolve(new Response('sign-out is down', { status: 503 }))
          : realHandler(request, options),
      );
    const warning = vi.spyOn(
      app.container.resolve(loggingToken).getLogger('app'),
      'warn',
    );
    try {
      const response = await admin.fetch(
        '/dev-tools/switch-account',
        json({ userId: staff!.id }),
      );
      expect(response.status).toBe(503);
      const body = (await response.json()) as ApiErrorBody;
      expect(body.error.reason).toBe('DEMO_ACCOUNT_SIGN_OUT_FAILED');
      expect(response.headers.getSetCookie()).toEqual([]);
      // 没有签发目标账户的会话：管理员自己的会话仍然可用。
      expect((await admin.fetch('/users/me/preferences')).status).toBe(200);

      const call = warning.mock.calls.find(
        ([bindings]) =>
          (bindings as { reason?: unknown } | undefined)?.reason ===
          'DEMO_ACCOUNT_SIGN_OUT_FAILED',
      );
      expect(call, '注销失败要留一条警告日志').toBeDefined();
      const bindings = call![0] as Record<string, unknown>;
      expect(bindings.callerId).toBe(admin.user.id);
      expect(bindings.targetUsername).toBe('demo.staff');
      expect(bindings.signOutFailure).toBe('http-503');
      const logged = JSON.stringify(warning.mock.calls);
      expect(logged, '日志不带会话 cookie').not.toContain(admin.cookie);
      expect(logged, '日志不带邮箱').not.toContain(admin.user.email);
    } finally {
      failedSignOut.mockRestore();
      warning.mockRestore();
    }
  });

  // 个人密钥不算「已登录」：两个切换接口只认用户会话，持密钥的请求被拒且不发新会话。
  test('a personal API key is refused by both switcher endpoints', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);
    const staff = accounts.find((account) => account.username === 'demo.staff');
    expect(staff).toBeDefined();

    const created = await admin.fetch(
      '/auth/api-key/create',
      json({ name: '切换测试用密钥' }),
    );
    expect(created.status).toBe(200);
    const secret = ((await created.json()) as { key: string }).key;
    expect(secret).toBeTruthy();
    const keyHeaders = {
      'content-type': 'application/json',
      origin: 'http://localhost',
      'x-api-key': secret,
    };

    const listed = await testApp.request('/dev-tools/accounts', {
      headers: keyHeaders,
    });
    expect(listed.status).toBe(403);
    expect(((await listed.json()) as ApiErrorBody).error.reason).toBe(
      'API_KEY_SESSION_FORBIDDEN',
    );

    const switched = await testApp.request('/dev-tools/switch-account', {
      method: 'POST',
      headers: keyHeaders,
      body: JSON.stringify({ userId: staff!.id }),
    });
    expect(switched.status).toBe(403);
    expect(((await switched.json()) as ApiErrorBody).error.reason).toBe(
      'API_KEY_SESSION_FORBIDDEN',
    );
    expect(switched.headers.getSetCookie()).toEqual([]);
  });

  // 「停用」的过滤：停用的演示账户不列出，也不能切过去。
  test('a disabled demo account is neither listed nor switchable', async ({
    testApp,
    connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);
    const staff = accounts.find((account) => account.username === 'demo.staff');
    expect(staff).toBeDefined();
    await markAccount(connection, staff!.id, { disabledAt: new Date() });

    expect((await readAccounts(admin)).map((a) => a.username)).not.toContain(
      'demo.staff',
    );
    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff!.id }),
    );
    expect(switched.status).toBe(422);
    expect(((await switched.json()) as ApiErrorBody).error.reason).toBe(
      'DEMO_ACCOUNT_NOT_FOUND',
    );
    expect((await admin.fetch('/users/me/preferences')).status).toBe(200);
  });

  // 「删除」的过滤：删除的演示账户不列出，也不能切过去。
  test('a deleted demo account is neither listed nor switchable', async ({
    testApp,
    connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);
    const staff = accounts.find((account) => account.username === 'demo.staff');
    expect(staff).toBeDefined();
    await markAccount(connection, staff!.id, { deletedAt: new Date() });

    expect((await readAccounts(admin)).map((a) => a.username)).not.toContain(
      'demo.staff',
    );
    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff!.id }),
    );
    expect(switched.status).toBe(422);
    expect(((await switched.json()) as ApiErrorBody).error.reason).toBe(
      'DEMO_ACCOUNT_NOT_FOUND',
    );
    expect((await admin.fetch('/users/me/preferences')).status).toBe(200);
  });

  // 不自动恢复：停用或删除过的演示账户重跑初始化后仍是停用/删除，也不会另建同名用户。
  test('startup leaves disabled or deleted demo accounts untouched', async ({
    testApp,
    app,
    connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);
    const staff = accounts.find((account) => account.username === 'demo.staff');
    const manager = accounts.find(
      (account) => account.username === 'demo.dept_manager',
    );
    expect(staff).toBeDefined();
    expect(manager).toBeDefined();
    await markAccount(connection, staff!.id, { deletedAt: new Date() });
    await markAccount(connection, manager!.id, { disabledAt: new Date() });

    // 再跑一次启动初始化，等价于重启时那一段；管理员的删除与停用要算数。
    await new DevAccountSwitcherProvider(app).boot();
    const rows = await connection.query
      .selectFrom('user')
      .select(['id', 'username', 'disabledAt', 'deletedAt'])
      .where('username', 'in', ['demo.staff', 'demo.dept_manager'])
      .execute();
    expect(rows, '没有另建同名用户').toHaveLength(2);
    const byUsername = new Map(rows.map((row) => [String(row.username), row]));
    expect(
      byUsername.get('demo.staff')?.deletedAt,
      '删除标记仍在',
    ).not.toBeNull();
    expect(
      byUsername.get('demo.dept_manager')?.disabledAt,
      '停用标记仍在',
    ).not.toBeNull();

    // 两个账户都不在可切换清单里。
    const listed = (await readAccounts(admin)).map((a) => a.username);
    expect(listed).not.toContain('demo.staff');
    expect(listed).not.toContain('demo.dept_manager');
  });
});

/**
 * R-075：老环境里 seed 执行过之后又追加了角色，开发库缺 warehouse。启动初始化要
 * 跳过挂不上的那一个账号，继续建其余账号，也不能留下没挂上角色的孤儿用户。
 */
describe('a missing application role is not fatal', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    server: { env: { NODE_ENV: 'development' } },
    config: { ...config, devTools: { accountSwitcher: { enabled: true } } },
  });

  test('skips only the account whose role is missing and warns how to fix it', async ({
    app,
    testApp,
    connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    // 先等启动初始化真的把演示账号建出来，再拆掉它们与一个后来加的角色。
    expect(await readAccounts(admin)).toHaveLength(expectedAccounts.length);
    await connection.query
      .deleteFrom('user')
      .where('username', 'like', 'demo.%')
      .execute();
    await app.container
      .resolve(authorizationToken)
      .permissionSets.delete('warehouse');

    const warning = vi.spyOn(
      app.container.resolve(loggingToken).getLogger('app'),
      'warn',
    );
    try {
      await expect(
        new DevAccountSwitcherProvider(app).boot(),
      ).resolves.toBeUndefined();

      const accounts = await readAccounts(admin);
      expect(accounts.map((account) => account.username).sort()).toEqual(
        expectedAccounts
          .filter((account) => account.username !== 'demo.warehouse')
          .map((account) => account.username)
          .sort(),
      );
      expect(
        await connection.query
          .selectFrom('user')
          .select('id')
          .where('username', '=', 'demo.warehouse')
          .execute(),
        '挂不上角色的账号不能留下用户行',
      ).toEqual([]);

      const call = warning.mock.calls.find(([bindings]) =>
        JSON.stringify(bindings).includes('demo.warehouse'),
      );
      expect(call, '缺角色要留一条警告日志').toBeDefined();
      const logged = JSON.stringify(warning.mock.calls);
      expect(logged).toContain('warehouse');
      expect(logged, '日志要写明补齐角色的命令').toContain(
        'pnpm nocobase db apply',
      );
    } finally {
      warning.mockRestore();
    }
  });
});

describe('off by default', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config,
  });

  test('keeps both endpoints and every demo account out', async ({
    testApp,
    app,
    connection,
  }) => {
    // R-073：非开发环境不登记开发工具的配置节 —— 开关读不到，也不发布到公开配置。
    // 「默认关着、开了就起不来」由生产常驻的启动守卫守（下面两条用例）。
    expect(app.config.get('devTools.accountSwitcher.enabled')).toBeUndefined();
    expect(app.config.publicValues?.() ?? {}).not.toHaveProperty('devTools');
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    expect((await admin.fetch('/dev-tools/accounts')).status).toBe(404);
    expect(
      (
        await admin.fetch(
          '/dev-tools/switch-account',
          json({ userId: admin.user.id }),
        )
      ).status,
    ).toBe(404);
    expect(
      await connection.query
        .selectFrom('user')
        .select('id')
        .where('username', 'like', 'demo.%')
        .execute(),
    ).toEqual([]);
  });
});

test('treats a missing environment as production', () => {
  expect(isDevelopmentNodeEnv(undefined)).toBe(false);
  expect(isDevelopmentNodeEnv('production')).toBe(false);
  expect(isDevelopmentNodeEnv('test')).toBe(false);
  expect(isDevelopmentNodeEnv('develop')).toBe(true);
  expect(isDevelopmentNodeEnv('development')).toBe(true);
});

test('refuses to start when the switch is on outside development', async () => {
  let opened: TestApp | undefined;
  try {
    await expect(async () => {
      opened = await createTestApp({
        createServer: createStandaloneServer,
        server: { env: { NODE_ENV: 'production' } },
        config: {
          ...config,
          devTools: { accountSwitcher: { enabled: true } },
        },
      });
    }).rejects.toThrow('开发工具不能在生产环境开启');
  } finally {
    await opened?.close();
  }
});

// 启动门的行为（不是查源码文字）：生产配置写着开关时，守卫的 boot 真的拒绝启动；环境标记缺失按生产对待。
test('the guard refuses to boot outside development when the switch is configured on', async () => {
  for (const nodeEnv of ['production', 'test', undefined]) {
    const app = {
      nodeEnv,
      config: { get: () => ({ accountSwitcher: { enabled: true } }) },
    } as unknown as Application;
    await expect(new DevToolsGuardProvider(app).boot()).rejects.toThrow(
      '开发工具不能在生产环境开启',
    );
  }
});

test('the guard lets development, an off switch and a missing section boot', async () => {
  for (const [nodeEnv, section] of [
    ['development', { accountSwitcher: { enabled: true } }],
    ['production', { accountSwitcher: { enabled: false } }],
    ['production', {}],
    [undefined, undefined],
  ] as const) {
    const app = {
      nodeEnv,
      config: { get: () => section },
    } as unknown as Application;
    await expect(
      new DevToolsGuardProvider(app).boot(),
    ).resolves.toBeUndefined();
  }
});

/** 直接改库模拟停用与删除：这两条用户管理路径不属于本端点的验收范围。 */
async function markAccount(
  connection: DatabaseConnection,
  userId: string,
  values: { disabledAt?: Date; deletedAt?: Date },
): Promise<void> {
  await connection
    .repository<{ id: string }>('user')
    .updateMany({ filter: { id: userId }, values });
}


/**
 * R-037 回程票（2026-11-30 加节），服务端验收 1–7。
 * 票跟着浏览器走，所以这里显式构造 cookie 头：TestSession.fetch 总带签发时的那个会话 cookie，
 * 不会吸收切换与回程响应里新下的 Set-Cookie。
 */
describe('return ticket', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    server: { env: { NODE_ENV: 'development' } },
    config: { ...config, devTools: { accountSwitcher: { enabled: true } } },
  });

  const COOKIE = 'hs_dev_return';

  interface RequestApp {
    request(path: string, init?: RequestInit): Promise<Response>;
  }

  const pairsOf = (response: Response): readonly string[] =>
    response.headers.getSetCookie().map((header) => header.split(';')[0] ?? '');

  const ticketOf = (response: Response): string | undefined =>
    pairsOf(response).find((pair) => pair.startsWith(`${COOKIE}=`));

  const withoutTicket = (response: Response): string =>
    pairsOf(response)
      .filter((pair) => !pair.startsWith(`${COOKIE}=`))
      .join('; ');

  const allCookies = (response: Response): string => pairsOf(response).join('; ');

  const as = (
    app: RequestApp,
    path: string,
    cookie: string,
    init: RequestInit = {},
  ) =>
    app.request(path, {
      ...init,
      headers: { cookie, origin: 'http://localhost', ...(init.headers ?? {}) },
    });

  const switchAs = (app: RequestApp, cookie: string, userId: string) =>
    as(app, '/dev-tools/switch-account', cookie, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId }),
    });

  const returnAs = (app: RequestApp, cookie: string) =>
    as(app, '/dev-tools/return-account', cookie, { method: 'POST' });

  const accountsAs = async (app: RequestApp, cookie: string) => {
    const response = await as(app, '/dev-tools/accounts', cookie);
    expect(response.status).toBe(200);
    return (await response.json()) as {
      data: readonly Account[];
      returnTo: { displayName: string } | null;
    };
  };

  const findAccount = (
    accounts: readonly Account[],
    username: string,
  ): Account => {
    const account = accounts.find((entry) => entry.username === username);
    expect(account).toBeDefined();
    return account!;
  };

  // 验收 1：真实账户切到演示账户，菜单读得到回程目标，点一下就回到原账户，全程不输密码。
  test('round-trips from a real account through a demo account without a password', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const staff = findAccount(await readAccounts(admin), 'demo.staff');

    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff.id }),
    );
    expect(switched.status).toBe(200);
    expect(ticketOf(switched)).toBeDefined();
    const demoCookie = allCookies(switched);

    const listed = await accountsAs(testApp, demoCookie);
    expect(listed.returnTo).toEqual({ displayName: admin.user.name });

    const returned = await returnAs(testApp, demoCookie);
    expect(returned.status).toBe(200);
    const session = await testApp.request('/auth/get-session', {
      headers: { cookie: allCookies(returned) },
    });
    expect(session.status).toBe(200);
    const body = (await session.json()) as { user: { id: string } };
    expect(body.user.id).toBe(admin.user.id);
  });

  // 验收 2：一次性。第二次持同一张票、以一个仍然有效的会话发过来，只能得 410。
  test('a ticket cannot be spent twice', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const staff = findAccount(await readAccounts(admin), 'demo.staff');
    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff.id }),
    );
    const oldTicket = ticketOf(switched)!;
    expect((await returnAs(testApp, allCookies(switched))).status).toBe(200);

    const stillSignedIn = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const reused = await returnAs(
      testApp,
      `${stillSignedIn.cookie}; ${oldTicket}`,
    );
    expect(reused.status).toBe(410);
    expect(((await reused.json()) as ApiErrorBody).error.reason).toBe(
      'RETURN_TICKET_INVALID',
    );
  });

  // 验收 3：只认这个浏览器。复制演示会话、不带票，回程被拒。
  test('a demo session copied to another browser context cannot return', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const staff = findAccount(await readAccounts(admin), 'demo.staff');
    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff.id }),
    );
    const copied = withoutTicket(switched);
    expect(copied).not.toContain(COOKIE);

    const rejected = await returnAs(testApp, copied);
    expect(rejected.status).toBe(410);
    expect(((await rejected.json()) as ApiErrorBody).error.reason).toBe(
      'RETURN_TICKET_INVALID',
    );
  });

  // 验收 4：过期。把时钟拨过四小时，票即作废（finally 里恢复真实时钟）。
  test('a ticket past its expiry is refused', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const staff = findAccount(await readAccounts(admin), 'demo.staff');
    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff.id }),
    );
    const demoCookie = allCookies(switched);

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 5 * 60 * 60 * 1000);
      const expired = await returnAs(testApp, demoCookie);
      expect(expired.status).toBe(410);
      expect(((await expired.json()) as ApiErrorBody).error.reason).toBe(
        'RETURN_TICKET_INVALID',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  // 验收 5：演示账户之间来回换之后，票仍指向最早那个真实账户，且内存里没有别的 userId。
  test('demo-to-demo switches keep the ticket bound to the original account', async ({
    testApp,
    app,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);
    const staff = findAccount(accounts, 'demo.staff');
    const manager = findAccount(accounts, 'demo.quality_manager');

    const first = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff.id }),
    );
    const firstTicket = ticketOf(first)!;
    const second = await switchAs(testApp, withoutTicket(first), manager.id);
    expect(second.status).toBe(200);
    expect(ticketOf(second), '演示账户切换不动原来的票').toBeUndefined();

    const demoCookie = `${allCookies(second)}; ${firstTicket}`;
    expect((await accountsAs(testApp, demoCookie)).returnTo).toEqual({
      displayName: admin.user.name,
    });
    const returned = await returnAs(testApp, demoCookie);
    expect(returned.status).toBe(200);
    const session = await testApp.request('/auth/get-session', {
      headers: { cookie: allCookies(returned) },
    });
    expect(
      ((await session.json()) as { user: { id: string } }).user.id,
    ).toBe(admin.user.id);

    const tickets = snapshotReturnTickets(app);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]!.userId).toBe(admin.user.id);
  });

  // 验收 6：真实账户再次切走时，旧票作废、新票可用。
  test('switching away again invalidates the previous ticket', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const accounts = await readAccounts(admin);
    const staff = findAccount(accounts, 'demo.staff');
    const manager = findAccount(accounts, 'demo.quality_manager');
    const first = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff.id }),
    );
    const oldTicket = ticketOf(first)!;

    const again = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const second = await switchAs(
      testApp,
      `${again.cookie}; ${oldTicket}`,
      manager.id,
    );
    expect(second.status).toBe(200);
    const newTicket = ticketOf(second)!;
    expect(newTicket).not.toBe(oldTicket);

    const stale = await returnAs(
      testApp,
      `${withoutTicket(second)}; ${oldTicket}`,
    );
    expect(stale.status).toBe(410);
    expect(((await stale.json()) as ApiErrorBody).error.reason).toBe(
      'RETURN_TICKET_INVALID',
    );
    expect((await returnAs(testApp, allCookies(second))).status).toBe(200);
  });

  // 验收 7：Cookie 各标志逐项断言；内存表只有哈希与元数据，没有明文、没有密码。
  test('cookie flags are exact and the in-memory table keeps no secret', async ({
    testApp,
    app,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const staff = findAccount(await readAccounts(admin), 'demo.staff');
    const init = json({ userId: staff.id });
    const switched = await admin.fetch('/dev-tools/switch-account', {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        'x-forwarded-proto': 'https',
      },
    });
    expect(switched.status).toBe(200);
    const header = switched.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${COOKIE}=`));
    expect(header).toBeDefined();
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Strict');
    expect(header).toContain(`Path=${app.publicBasePath}/api/dev-tools`);
    expect(header).toMatch(/Max-Age=14400(?:;|$)/u);
    expect(header).toContain('Secure');

    // 普通 http 请求不带 Secure：标志按请求判定，不是写死的。
    const plainAdmin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const plainStaff = findAccount(
      await readAccounts(plainAdmin),
      'demo.staff',
    );
    const plain = await plainAdmin.fetch(
      '/dev-tools/switch-account',
      json({ userId: plainStaff.id }),
    );
    const plainHeader = plain.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${COOKIE}=`))!;
    expect(plainHeader).not.toContain('Secure');

    const value = ticketOf(switched)!.slice(`${COOKIE}=`.length);
    const tickets = snapshotReturnTickets(app);
    expect(tickets).toHaveLength(2);
    const row = tickets[0]!;
    expect(Object.keys(row).sort()).toEqual([
      'cookieHash',
      'displayName',
      'expiresAt',
      'usedAt',
      'userId',
    ]);
    expect(row.cookieHash).toBe(hashReturnCookie(value));
    expect(row.cookieHash).not.toBe(value);
    expect(row.userId).toBe(admin.user.id);
    expect(row.displayName).toBe(admin.user.name);
    expect(row.usedAt).toBeUndefined();
    expect(row.expiresAt - Date.now()).toBeGreaterThan(3 * 60 * 60 * 1000);
    expect(row.expiresAt - Date.now()).toBeLessThanOrEqual(4 * 60 * 60 * 1000);
    const dump = JSON.stringify(tickets);
    expect(dump).not.toContain(value);
    expect(dump).not.toContain(DEFAULT_ADMIN_CREDENTIALS.password);
  });


  // 真浏览器走查的回归：转发时框架把 base path 从请求地址里剥掉，Cookie 的 Path 仍要带它。
  test('cookie path keeps the public base path when a proxy strips it', async ({
    testApp,
    app,
  }) => {
    expect(app.publicBasePath).toBe('/main');
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const staff = findAccount(await readAccounts(admin), 'demo.staff');

    // 浏览器请求 /main/api/dev-tools/...，应用收到的是剥掉 /main 的 /api/dev-tools/...。
    const switched = await app.fetch(
      new Request('http://localhost/api/dev-tools/switch-account', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost',
          cookie: admin.cookie,
        },
        body: JSON.stringify({ userId: staff.id }),
      }),
    );
    expect(switched.status).toBe(200);
    const header = switched.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${COOKIE}=`));
    expect(header).toBeDefined();
    expect(header).toContain('Path=/main/api/dev-tools');
  });

  test('cookie path is derived from the request address plus the app base path', () => {
    expect(
      returnTicketCookiePath('/main/api/dev-tools/return-account', '/main'),
    ).toBe('/main/api/dev-tools');
    expect(returnTicketCookiePath('/api/dev-tools/return-account', '')).toBe(
      '/api/dev-tools',
    );
    expect(
      returnTicketCookiePath(
        '/erp/main/api/dev-tools/return-account',
        '/erp/main',
      ),
    ).toBe('/erp/main/api/dev-tools');
    // 代理剥掉前缀时，用应用发布的前缀补回来。
    expect(returnTicketCookiePath('/api/dev-tools/return-account', '/main')).toBe(
      '/main/api/dev-tools',
    );
  });

  // 复核 B1：验票与置 usedAt 必须是一步；十路并发下也只能有一个成功。
  test('ten concurrent returns with the same ticket yield exactly one success', async ({
    testApp,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const staff = findAccount(await readAccounts(admin), 'demo.staff');
    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff.id }),
    );
    expect(switched.status).toBe(200);
    const demoCookie = allCookies(switched);

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => returnAs(testApp, demoCookie)),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([
      200,
      ...Array.from({ length: 9 }, () => 410),
    ]);
    const rejected = responses.find((response) => response.status === 410)!;
    expect(((await rejected.json()) as ApiErrorBody).error.reason).toBe(
      'RETURN_TICKET_INVALID',
    );
  });

  // 复核 B2：签发失败时票必须作废并清 Cookie，不能留一张重试永远 401 的票。
  test('a failed sign-in burns the ticket and clears the cookie', async ({
    testApp,
    app,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const staff = findAccount(await readAccounts(admin), 'demo.staff');
    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff.id }),
    );
    expect(switched.status).toBe(200);
    const demoCookie = allCookies(switched);
    const oldTicket = ticketOf(switched)!;

    const auth = app.container.resolve(authenticationToken);
    const failed = vi
      .spyOn(auth, 'signInUser')
      .mockResolvedValue(new Response('sign-in is down', { status: 500 }));
    try {
      const response = await returnAs(testApp, demoCookie);
      expect(response.status).toBe(500);
      const clearing = response.headers
        .getSetCookie()
        .find((header) => header.startsWith(`${COOKIE}=`));
      expect(clearing).toBeDefined();
      expect(clearing).toContain('Max-Age=0');
      const tickets = snapshotReturnTickets(app);
      expect(tickets).toHaveLength(1);
      expect(tickets[0]!.usedAt).toBeTypeOf('number');
    } finally {
      failed.mockRestore();
    }

    // 注销已成功，旧会话没了；用新签发的会话再拿旧票试，必须是 410。
    const again = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const retry = await returnAs(testApp, `${again.cookie}; ${oldTicket}`);
    expect(retry.status).toBe(410);
  });

  // 复核 B3：写端点的来源校验必须有测试守着。
  test('refuses a foreign Origin on the return endpoint', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const staff = findAccount(await readAccounts(admin), 'demo.staff');
    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff.id }),
    );
    const demoCookie = allCookies(switched);

    const foreign = await as(testApp, '/dev-tools/return-account', demoCookie, {
      method: 'POST',
      headers: { origin: 'https://untrusted.example' },
    });
    expect(foreign.status).toBe(403);
    expect(((await foreign.json()) as ApiErrorBody).error.reason).toBe(
      'INVALID_CSRF_ORIGIN',
    );
    // 被来源校验挡住的请求不能把票用掉。
    expect((await returnAs(testApp, demoCookie)).status).toBe(200);
  });

  test('refuses a missing Origin on the return endpoint', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const staff = findAccount(await readAccounts(admin), 'demo.staff');
    const switched = await admin.fetch(
      '/dev-tools/switch-account',
      json({ userId: staff.id }),
    );
    const demoCookie = allCookies(switched);

    const missing = await testApp.request('/dev-tools/return-account', {
      method: 'POST',
      headers: { cookie: demoCookie },
    });
    expect(missing.status).toBe(403);
    expect(((await missing.json()) as ApiErrorBody).error.reason).toBe(
      'INVALID_CSRF_ORIGIN',
    );
    expect((await returnAs(testApp, demoCookie)).status).toBe(200);
  });
});
