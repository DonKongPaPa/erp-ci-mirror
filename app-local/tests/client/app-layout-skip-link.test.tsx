import { renderWithApp } from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

beforeEach(() =>
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
);
afterEach(() => vi.unstubAllGlobals());

async function renderLayout(page: ReactElement): Promise<void> {
  const sidebarPreference = createAppSidebarPreferenceStore('/test-app');
  await renderWithApp(
    <SidebarPreferenceProvider value={sidebarPreference}>
      <Routes>
        <Route element={<AppLayout routes={[]} />}>
          <Route path='/' element={page} />
        </Route>
      </Routes>
    </SidebarPreferenceProvider>,
    {
      route: '/',
      namespace: packageMetadata.name,
      namespaces: {
        [packageMetadata.name]: enUS,
        test: { Orders: 'Orders' },
      },
    },
  );
}

it('puts the skip link first in the tab order and moves focus to main on Enter', async () => {
  const user = userEvent.setup();
  await renderLayout(<h1>Detail page</h1>);

  await user.tab();
  const skip = await screen.findByRole('link', {
    name: 'Skip to main content',
  });
  expect(document.activeElement).toBe(skip);

  await user.keyboard('{Enter}');
  const main = await screen.findByRole('main');
  expect(main).toHaveAttribute('id', 'app-main');
  expect(main).toHaveAttribute('tabindex', '-1');
  await waitFor(() => expect(document.activeElement).toBe(main));
});
