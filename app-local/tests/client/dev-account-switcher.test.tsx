import {
  ClientApplicationContext,
  createAppClientConfig,
  type ClientApplication,
} from '@nocobase/app-client';
import { AppThemeProvider } from '../../client/theme/index.js';
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import {
  useContext,
  useMemo,
  type PropsWithChildren,
  type ReactElement,
} from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import developmentExtensions from '../../client/extensions/development-extensions.js';
import FeedbackPanel from '../../client/extensions/dev-feedback/panel.js';
import { UserMenu } from '../../client/layouts/components/user-menu.js';
import clientPlugins from '../../client/plugins.js';
import { renderAuthenticatedClient } from '../helpers/authenticated-client.js';

/**
 * R-037 开发环境专用的多用户快捷切换，头像菜单部分。
 *
 * 验收标准第 2 条的前半（关着时菜单里没有这一段）与第 1 条里「列出十一个演示账户与各自的角色」。
 * 测试应用按开发环境启动并打开开关，演示账户由服务端在启动时建出来；客户端配置用一个只覆盖
 * `config.public` 的包装传进去 —— `renderWithApp()` 不读页面里的公开配置，它总是给空对象。
 */

const SWITCH_ON = { devTools: { accountSwitcher: { enabled: true } } };
const SWITCH_OFF = { devTools: { accountSwitcher: { enabled: false } } };

/**
 * 只替换 `config.public`，其余仍走真实的客户端应用：会话、服务与 API 客户端都保持原样。
 * 公开配置是服务端发布给浏览器的那一份，测试里用这个包装扮演服务端已经发布过它。
 */
function PublicConfigOverride({
  values,
  children,
}: PropsWithChildren<{
  readonly values: Record<string, unknown>;
}>): ReactElement {
  const app = useContext(ClientApplicationContext);
  const overridden = useMemo(() => {
    if (!app) throw new Error('The application context is missing.');
    const config = createAppClientConfig({
      rawConfig: app.config.raw(),
      rawPublicConfig: { ...app.config.public.raw(), ...values },
    });
    return new Proxy(app, {
      get(target, property) {
        if (property === 'config') return config;
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) satisfies ClientApplication;
  }, [app, values]);
  return (
    <ClientApplicationContext.Provider value={overridden}>
      {children}
    </ClientApplicationContext.Provider>
  );
}

// jsdom has no media queries; the real account menu includes the theme provider.
// 整页刷新在 jsdom 里没有实现（会打一条 “Not implemented: navigation”），测试里手动刷新会话代替它。
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
  }));
});

async function openAccountMenu(
  label = 'Open account menu',
): Promise<void> {
  act(() => screen.getByRole('button', { name: label }).focus());
  await userEvent.keyboard('{Enter}');
}

const ROLE_ENTRIES = [
  ['演示 · 质量主管', 'Quality manager'],
  ['演示 · 质量员', 'Quality inspector'],
  ['演示 · 部门主管', 'Department manager'],
  ['演示 · 普通员工', 'Staff'],
  ['演示 · 仓管', 'Warehouse keeper'],
  ['演示 · 采购', 'Purchasing'],
  ['演示 · 销售', 'Sales'],
  ['演示 · 售后', 'After-sales'],
  ['演示 · 财务', 'Finance'],
  ['演示 · 计划', 'Planning'],
  ['演示 · 工艺', 'Craft'],
  ['演示 · 生产', 'Production'],
] as const;

describe('account switcher in the avatar menu', () => {
  it('carries the development extensions entry in the client composition', () => {
    // 组合里以应用自己的包名登记的只有这一项：它是开发扩展唯一的入口，本身不含切换器的代码。
    const own = clientPlugins.plugins.filter(
      (plugin) => plugin.packageName === 'app-local',
    );
    expect(own).toHaveLength(1);
    expect(own[0]?.serviceProviders).toEqual(
      developmentExtensions().serviceProviders,
    );
    expect(own[0]?.serviceProviders).toHaveLength(1);
  });

  it('renders nothing when the server switch is off', async () => {
    await renderAuthenticatedClient(
      <PublicConfigOverride values={SWITCH_OFF}>
        <AppThemeProvider>
          <UserMenu />
        </AppThemeProvider>
      </PublicConfigOverride>,
      { plugins: [developmentExtensions()] },
    );
    await openAccountMenu();
    expect(
      await screen.findByRole('menuitem', { name: 'Sign out' }),
    ).toBeVisible();
    expect(screen.queryByText('Switch account')).toBeNull();
    expect(screen.queryByText('Development only')).toBeNull();
    expect(
      screen.queryByRole('menuitem', { name: 'Dispatch workbench' }),
    ).toBeNull();
  });

  it('shows the workbench entry to an administrator and opens it in a new tab', async () => {
    await renderAuthenticatedClient(
      <PublicConfigOverride values={SWITCH_ON}>
        <AppThemeProvider>
          <UserMenu />
        </AppThemeProvider>
      </PublicConfigOverride>,
      {
        plugins: [developmentExtensions()],
        env: { NODE_ENV: 'development' },
        config: { devTools: { accountSwitcher: { enabled: true } } },
      },
    );
    await openAccountMenu();
    const entry = await screen.findByRole(
      'menuitem',
      { name: 'Dispatch workbench' },
      { timeout: 15_000 },
    );
    expect(entry.querySelector('svg')).not.toBeNull();
    expect(entry).toHaveAttribute('target', '_blank');
    expect(entry).toHaveAttribute('rel', 'noopener noreferrer');
    expect(entry).toHaveAttribute(
      'href',
      expect.stringMatching(/\/api\/dev\/workbench$/u),
    );
  });

  it('lists the demo accounts with their roles and marks the current one after a switch', async () => {
    const switched: Response[] = [];
    const view = await renderAuthenticatedClient(
      <PublicConfigOverride values={SWITCH_ON}>
        <AppThemeProvider>
          <UserMenu />
        </AppThemeProvider>
      </PublicConfigOverride>,
      {
        plugins: [developmentExtensions()],
        env: { NODE_ENV: 'development' },
        config: { devTools: { accountSwitcher: { enabled: true } } },
        afterResponse(request, response) {
          if (request.url.endsWith('/dev-tools/switch-account')) {
            switched.push(response);
          }
        },
      },
    );
    const listed = (await (
      await view.session.fetch('/dev-tools/accounts')
    ).json()) as {
      data: readonly { id: string; name: string; username: string }[];
    };
    const staff = listed.data.find(
      (account) => account.username === 'demo.staff',
    );
    expect(staff).toBeDefined();

    await openAccountMenu();
    expect(await screen.findByText('Switch account')).toBeVisible();
    expect(screen.getByText('Development only')).toBeVisible();
    for (const [name, role] of ROLE_ENTRIES) {
      const item = await screen.findByRole('menuitem', {
        name: new RegExp(name, 'u'),
      });
      expect(item).toHaveTextContent(role);
      // 登录的是管理员，所有演示账户都不是当前账户。
      expect(within(item).queryByLabelText('Current account')).toBeNull();
    }

    fireEvent.click(screen.getByRole('menuitem', { name: /演示 · 普通员工/u }));
    await waitFor(() => expect(switched).toHaveLength(1));
    expect(switched[0]!.status).toBe(200);

    // 真机上这里会整页刷新；测试里手动刷新会话，效果相同：重新取身份与权限。
    await act(async () => {
      await view.identity().refresh();
    });
    expect(view.identity().session?.user.id).toBe(staff!.id);

    await openAccountMenu();
    const current = await screen.findByRole('menuitem', {
      name: /演示 · 普通员工/u,
    });
    expect(within(current).getByLabelText('Current account')).toBeVisible();
    // 除已切到的那个账户外，逐个验其余账户都没有「当前账户」标记。
    for (const [name] of ROLE_ENTRIES.filter(
      ([entry]) => entry !== '演示 · 普通员工',
    )) {
      const other = await screen.findByRole('menuitem', {
        name: new RegExp(name, 'u'),
      });
      expect(within(other).queryByLabelText('Current account')).toBeNull();
    }
    // R-044 验收 9：普通业务角色登录时头像菜单里没有「调度工作台」这个入口。
    await waitFor(
      () =>
        expect(
          screen.queryByRole('menuitem', { name: 'Dispatch workbench' }),
        ).toBeNull(),
      { timeout: 15_000 },
    );
  });
});

// 客户端 DEV 门的行为：vitest 里 import.meta.env.DEV 为真（开发态），入口登记的提供者会把切换器那一段
// 登记给头像菜单 —— 上面「列出全部十一个演示账户」那条用例走的就是这条路（R-073）。生产构建把 DEV 换成常量假，
// 提供者的 start() 直接返回、不引入切换器；那一半单测里跑不出来，由产物自检断言。
// R-082 起这个入口还声明路由（需求池看板、R-083 待确认事项、R-087 测试反馈）：只允许开发区的、只许管理员的，条数钉死 ——
// 再加一条要同步改这里；「生产构建里整段被摇掉」由 dev-tools-not-in-prod 与产物自检断言。
describe('提交反馈入口在头像菜单里', () => {
  it('开发扩展登记后，菜单里有带图标的「提交反馈」，点了弹出反馈表单', async () => {
    await renderAuthenticatedClient(
      <PublicConfigOverride values={SWITCH_ON}>
        <AppThemeProvider>
          <>
            <UserMenu />
            <FeedbackPanel />
          </>
        </AppThemeProvider>
      </PublicConfigOverride>,
      { plugins: [developmentExtensions()] },
    );
    await openAccountMenu();
    const entry = await screen.findByRole(
      'menuitem',
      { name: 'Send feedback' },
      { timeout: 15_000 },
    );
    expect(entry.querySelector('svg')).not.toBeNull();
    await userEvent.click(entry);
    expect(
      await screen.findByTestId('dev-feedback-panel', {}, { timeout: 15_000 }),
    ).toBeInTheDocument();
  });

  it('没有开发扩展登记时，菜单里没有「提交反馈」', async () => {
    await renderAuthenticatedClient(
      <AppThemeProvider>
        <UserMenu />
      </AppThemeProvider>,
    );
    await openAccountMenu();
    expect(
      await screen.findByRole('menuitem', { name: 'Sign out' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('menuitem', { name: 'Send feedback' }),
    ).toBeNull();
  });
});

it('the development extensions entry contributes exactly one provider and only dev-only admin routes', () => {
  const registration = developmentExtensions();
  expect(registration.packageName).toBe('app-local');
  expect(registration.serviceProviders).toHaveLength(1);
  expect(registration.reactProviders).toEqual([]);
  const contributions = registration.routes ?? [];
  for (const contribution of contributions) {
    expect(contribution.parent).toBe('app');
  }
  const routes = contributions.flatMap((contribution) => contribution.routes ?? []);
  expect(routes).toHaveLength(6);
  expect(routes.map((route) => route.path)).toEqual([
    '/dev/requirements-board',
    '/dev/confirmations',
    '/dev/acceptance',
    '/dev/feedback',
    '/dev/design-samples/list',
    '/dev/design-samples/price-compare',
  ]);
  for (const route of routes) {
    expect(route.path).toMatch(/^\/dev\//u);
    expect(route.authz).toBe('unrestricted');
  }
});


/**
 * R-037 回程票的头像菜单部分（2026-11-30 加节）。真应用、真会话、真签票：
 * 先在服务端由管理员切走拿到票，浏览器带着票读 accounts（回包带 returnTo），
 * 菜单出现「切回」，点一下走真端点回到原账户。
 */
describe('return ticket in the avatar menu', () => {
  it('shows 切回 <姓名> after a real switch and returns to the original account', async () => {
    const switched: Response[] = [];
    const returned: Response[] = [];
    const accountsBodies: Record<string, unknown>[] = [];
    let ticketCookie = '';
    let adminName = '';
    let returnCookies = '';

    const view = await renderAuthenticatedClient(
      <PublicConfigOverride values={SWITCH_ON}>
        <AppThemeProvider>
          <UserMenu />
        </AppThemeProvider>
      </PublicConfigOverride>,
      {
        plugins: [developmentExtensions()],
        env: { NODE_ENV: 'development' },
        config: { devTools: { accountSwitcher: { enabled: true } } },
        locale: 'zh-CN',
        async prepare(server, session) {
          adminName = session.user.name;
          const listed = await server.request('/dev-tools/accounts', {
            headers: { cookie: session.cookie },
          });
          expect(listed.status).toBe(200);
          const accounts = ((await listed.json()) as {
            data: readonly { id: string; username: string }[];
          }).data;
          const staff = accounts.find(
            (account) => account.username === 'demo.staff',
          );
          expect(staff).toBeDefined();
          const switchedResponse = await server.request(
            '/dev-tools/switch-account',
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                origin: 'http://localhost',
                cookie: session.cookie,
              },
              body: JSON.stringify({ userId: staff!.id }),
            },
          );
          expect(switchedResponse.status).toBe(200);
          const header = switchedResponse.headers
            .getSetCookie()
            .find((value) => value.startsWith('hs_dev_return='));
          expect(header).toBeDefined();
          ticketCookie = header!.split(';')[0]!;
          switched.push(switchedResponse);

          // 切换注销了原来的管理员会话；浏览器要拿一张仍然有效的管理员票重新登录。
          const fresh = await signIn(server, DEFAULT_ADMIN_CREDENTIALS);
          (session as { cookie: string }).cookie = fresh.cookie;
        },
        beforeRequest(request) {
          const current = request.headers.get('cookie') ?? '';
          request.headers.set('cookie', `${current}; ${ticketCookie}`);
        },
        async afterResponse(request, response) {
          if (request.url.endsWith('/dev-tools/accounts')) {
            accountsBodies.push(
              (await response.clone().json()) as Record<string, unknown>,
            );
          }
          if (request.url.endsWith('/dev-tools/return-account')) {
            returned.push(response);
            returnCookies = request.headers.get('cookie') ?? '';
          }
        },
      },
    );
    expect(switched).toHaveLength(1);

    // 菜单打开时切换器那段才挂载，随后才会去读带 returnTo 的 accounts。
    await openAccountMenu('打开账户菜单');
    await waitFor(() => expect(accountsBodies.length).toBeGreaterThan(0));
    expect(accountsBodies[0]!.returnTo).toEqual({
      displayName: adminName,
    });
    const back = await screen.findByRole(
      'menuitem',
      { name: `切回 ${adminName}` },
      { timeout: 15_000 },
    );
    expect(back).toBeVisible();
    await userEvent.click(back);
    await waitFor(() => expect(returned).toHaveLength(1));
    expect(returned[0]!.status).toBe(200);
    expect(returnCookies, '回程票 Cookie 必须随请求送到服务端').toContain(
      'hs_dev_return=',
    );

    const cookie = returned[0]!
      .headers.getSetCookie()
      .map((header) => header.split(';')[0])
      .join('; ');
    const session = await view.server.request('/auth/get-session', {
      headers: { cookie },
    });
    expect(session.status).toBe(200);
    expect(((await session.json()) as { user: { id: string } }).user.id).toBe(
      view.session.user.id,
    );
  }, 90_000);

  it('renders no return entry when this browser has no ticket', async () => {
    await renderAuthenticatedClient(
      <PublicConfigOverride values={SWITCH_ON}>
        <AppThemeProvider>
          <UserMenu />
        </AppThemeProvider>
      </PublicConfigOverride>,
      {
        plugins: [developmentExtensions()],
        env: { NODE_ENV: 'development' },
        config: { devTools: { accountSwitcher: { enabled: true } } },
      },
    );
    await openAccountMenu();
    expect(await screen.findByText('Switch account')).toBeVisible();
    await screen.findByRole('menuitem', { name: 'Sign out' });
    expect(screen.queryByText(/Return to/u)).toBeNull();
  });
});
