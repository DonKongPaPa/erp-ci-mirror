import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';
import {
  TestI18nProvider,
  createTestI18nRuntime,
} from '@nocobase/i18n/testing';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';

import { CommandPalette } from '../../client/components/command-palette.js';
import zhCN from '../../client/locales/zh-CN.js';

const runtime = await createTestI18nRuntime({
  application: { namespace: '@nocobase/app-template-default', resources: zhCN },
});

function pageRoute(
  id: string,
  path: string,
  title: string,
): AppClientRegisteredRoute {
  return {
    id,
    name: id,
    path,
    auth: 'required',
    navigation: { title },
    componentLoader: async () => ({ default: () => null }),
    packageName: 'test',
    source: 'application',
  };
}

const routes: AppClientRegisteredRoute[] = [
  pageRoute('purchaseOrders', '/purchase-orders', 'navigation.purchaseOrders'),
  pageRoute('salesOrders', '/sales-orders', 'navigation.salesOrders'),
  pageRoute('items', '/items', 'navigation.items'),
];

function LocationProbe() {
  const location = useLocation();
  return <output data-testid='location'>{location.pathname}</output>;
}

function setup() {
  render(
    <TestI18nProvider runtime={runtime}>
      <MemoryRouter initialEntries={['/']}>
        <LocationProbe />
        <CommandPalette routes={routes} />
      </MemoryRouter>
    </TestI18nProvider>,
  );
  return userEvent.setup();
}

describe('global command palette', () => {
  it('opens on Ctrl+K, filters page names and navigates on click', async () => {
    const user = setup();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByRole('dialog')).toBeVisible();

    await user.type(screen.getByRole('textbox', { name: '搜索页面' }), '采购');
    const purchase = await screen.findByRole('button', { name: '采购订单' });
    expect(screen.queryByRole('button', { name: '销售订单' })).toBeNull();

    await user.click(purchase);
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(
        '/purchase-orders',
      ),
    );
  });

  it('opens on Cmd+K and jumps to the first match with Enter', async () => {
    const user = setup();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(await screen.findByRole('dialog')).toBeVisible();

    await user.type(screen.getByRole('textbox', { name: '搜索页面' }), '物料');
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/items'),
    );
  });
});
