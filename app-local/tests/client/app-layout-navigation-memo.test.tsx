import { apiClientToken } from '@nocobase/app-client';
import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
} from '@nocobase/app-plugin-authorization/client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AppLayout } from '../../client/layouts/app-layout.js';
import {
  createAppSidebarPreferenceStore,
  SidebarPreferenceProvider,
} from '../../client/layouts/use-sidebar-preference.js';
import enUS from '../../client/locales/en-US.js';
import packageMetadata from '../../package.json' with { type: 'json' };

const T = 15_000;
const WAIT = { timeout: T };

/**
 * `buildRouteNavigation` 每次都会调用一次 `transformNavigation`（两者一一对应）。直接 spy 模块导出的
 * `buildRouteNavigation` 拦不到模块内部的调用，所以在这里包住它的下游，数的是同一件事。
 */
const transforms = vi.hoisted(() => vi.fn());
vi.mock('../../client/lib/navigation-transform.js', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('../../client/lib/navigation-transform.js')
  >();
  return {
    ...actual,
    transformNavigation: (
      ...args: Parameters<typeof actual.transformNavigation>
    ) => {
      transforms(...args);
      return actual.transformNavigation(...args);
    },
  };
});
vi.mock('../../client/layouts/components/app-sidebar.js', async (original) => ({
  ...(await original<
    typeof import('../../client/layouts/components/app-sidebar.js')
  >()),
  AppSidebar: () => null,
}));
vi.mock('../../client/layouts/components/header-actions.js', () => ({
  HeaderActions: () => null,
}));

const page = (name: string, path: string): AppClientRegisteredRoute => ({
  name,
  id: name,
  path,
  auth: 'required',
  packageName: 'test',
  source: 'application',
  navigation: { title: name },
  componentLoader: async () => ({ default: () => null }),
});
const routes: readonly AppClientRegisteredRoute[] = [
  page('Home', '/'),
  {
    ...page('Orders', '/orders'),
    children: [page('Detail', '/orders/:id')],
  },
];
const getSession = vi.fn(async () => ({ data: null }));
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: { unrestricted: true, permissions: [] } }
    : new Response(null, { status: 404 }),
);

beforeEach(() => {
  transforms.mockClear();
  api.mockClear();
  getSession.mockClear();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => vi.unstubAllGlobals());

it('builds the navigation tree once across unrelated re-renders', async () => {
  const sidebarPreference = createAppSidebarPreferenceStore('/test-app');
  // 每次返回新的元素：rerender 传同一个元素对象时 React 会直接跳过，测不到任何渲染开销。
  const tree = (): ReactElement => (
    <SidebarPreferenceProvider value={sidebarPreference}>
      <Routes>
        <Route element={<AppLayout routes={routes} />}>
          <Route path='/orders/:id' element={<h1>Order #42</h1>} />
        </Route>
      </Routes>
    </SidebarPreferenceProvider>
  );
  const view = await renderWithApp(
    <AuthenticationProvider>{tree()}</AuthenticationProvider>,
    {
      route: '/orders/42',
      namespace: packageMetadata.name,
      namespaces: {
        // AppLayout 现在还挂着命令面板：它在默认命名空间里翻译导航标题，strict 模式下缺词条会报错。
        '@nocobase/i18n': { Home: 'Home', Orders: 'Orders', Detail: 'Detail' },
        [packageMetadata.name]: enUS,
        test: { Home: 'Home', Orders: 'Orders', Detail: 'Detail' },
      },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
  // 等到权限装配落定：不等待就把「第一次渲染」和「授权结果到达后的重渲染」混成一次。
  expect(
    await screen.findByRole('heading', { name: 'Order #42' }, WAIT),
  ).toBeVisible();
  await waitFor(() => expect(transforms).toHaveBeenCalled(), WAIT);
  const initial = transforms.mock.calls.length;
  expect(initial).toBe(1);

  // 两次与导航无关的父级重渲染：routes / pathname / denied 都没变。
  view.rerender(<AuthenticationProvider>{tree()}</AuthenticationProvider>);
  view.rerender(<AuthenticationProvider>{tree()}</AuthenticationProvider>);

  expect(transforms).toHaveBeenCalledTimes(initial);
});
