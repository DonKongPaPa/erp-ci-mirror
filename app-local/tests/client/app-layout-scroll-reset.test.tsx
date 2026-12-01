import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';
import {
  answerApi,
  renderWithApp,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { Link, Route, Routes, useParams } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AppLayout } from '../../client/layouts/app-layout.js';
import {
  createAppSidebarPreferenceStore,
  SidebarPreferenceProvider,
} from '../../client/layouts/use-sidebar-preference.js';
import enUS from '../../client/locales/en-US.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** 点验：SPA 跳页后标题掉出视口，因为真正滚动的是布局层的内容容器。 */
const T = 15_000;
const WAIT = { timeout: T };

vi.mock('../../client/routing/route-navigation.js', async (original) => ({
  ...(await original<
    typeof import('../../client/routing/route-navigation.js')
  >()),
  useRouteNavigation: () => ({ items: [], denied: new Set(), loading: false }),
}));
vi.mock('../../client/layouts/components/app-sidebar.js', async (original) => ({
  ...(await original<
    typeof import('../../client/layouts/components/app-sidebar.js')
  >()),
  AppSidebar: () => null,
}));
vi.mock('../../client/layouts/components/header-actions.js', () => ({
  HeaderActions: () => null,
}));

const detail: AppClientRegisteredRoute = {
  id: 'detail',
  name: 'detail',
  packageName: 'test',
  source: 'application',
  auth: 'required',
  path: '/orders/:id',
  breadcrumb: { title: 'Detail' },
  componentLoader: async () => ({ default: () => null }),
};
const routes = [{
  ...detail,
  id: 'orders',
  name: 'orders',
  path: '/orders',
  breadcrumb: { title: 'Orders' },
  children: [detail],
}];

function OrderPage(): ReactElement {
  const { id } = useParams();
  return (
    <>
      <h1>Order #{id}</h1>
      <Link to='/orders/43'>Next order</Link>
      <Link to='/orders/42?tab=items'>Same order with query</Link>
    </>
  );
}

async function renderLayout(route = '/orders/42') {
  const sidebarPreference = createAppSidebarPreferenceStore('/test-app');
  await renderWithApp(
    <SidebarPreferenceProvider value={sidebarPreference}>
      <Routes>
        <Route element={<AppLayout routes={routes} />}>
          <Route path='/orders/:id' element={<OrderPage />} />
        </Route>
      </Routes>
    </SidebarPreferenceProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: {
        [packageMetadata.name]: enUS,
        test: { Orders: 'Orders', Detail: 'Detail' },
      },
      fetch: answerApi(() => ({ data: {} })),
    },
  );
  return screen.getByTestId('app-main-scroll');
}

beforeEach(() =>
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
);
afterEach(() => vi.unstubAllGlobals());

it('resets the scrolling page container when the SPA route changes', async () => {
  const scroller = await renderLayout();
  expect(await screen.findByRole('heading', { name: 'Order #42' }, WAIT)).toBeVisible();
  scroller.scrollTop = 254;
  expect(scroller.scrollTop).toBe(254);

  await userEvent.click(screen.getByRole('link', { name: 'Next order' }));
  expect(await screen.findByRole('heading', { name: 'Order #43' }, WAIT)).toBeVisible();
  await waitFor(() => expect(scroller.scrollTop).toBe(0), WAIT);
});

it('keeps scroll position when only the query changes', async () => {
  const scroller = await renderLayout();
  expect(await screen.findByRole('heading', { name: 'Order #42' }, WAIT)).toBeVisible();
  scroller.scrollTop = 180;

  await userEvent.click(screen.getByRole('link', { name: 'Same order with query' }));
  expect(await screen.findByRole('heading', { name: 'Order #42' }, WAIT)).toBeVisible();
  await waitFor(() => expect(scroller.scrollTop).toBe(180), WAIT);
});
