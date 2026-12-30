import { apiClientToken } from '@nocobase/app-client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { WIDGET_PREFERENCES_VERSION } from '../../client/pages/home/dashboard-config.js';
import { Dashboard } from '../../client/pages/home/dashboard.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * D-217：首页提醒的「打开列表」按权限给出路。
 * 有销售订单查看权去订单列表；仓管（出库单查看权）去出库单列表（待发货的）；
 * 两个都没有就不出链接，提醒行只留编号与文字。
 */
const T = 15_000;
const WAIT = { timeout: T };

const warehouse: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'page', id: 'outboundOrders' }, actions: ['access'] },
    { resource: { type: 'composite', id: 'inventory' }, actions: ['stockView'] },
    { resource: { type: 'composite', id: 'salesOrders' }, actions: ['ship'] },
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: ['receive'] },
  ],
};
const sales: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'page', id: 'salesOrders' }, actions: ['access'] },
    { resource: { type: 'composite', id: 'salesOrders' }, actions: ['view', 'ledgerView'] },
  ],
};
const staff: AuthorizationSnapshot = { unrestricted: false, permissions: [] };
const purchaseLedgerOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: ['ledgerView'] },
  ],
};

interface HomeRow {
  readonly id: string;
  readonly label: string;
  readonly party: string | null;
  readonly date: string;
  readonly overdueDays: number;
  readonly href: string;
}

const calls: ApiCall[] = [];
let snapshot: AuthorizationSnapshot = warehouse;
let deliveryRows: readonly HomeRow[] = [];

const api = vi.fn((call: ApiCall) => {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: snapshot };
  if (call.path === 'settings/reminder-days') return {};
  if (call.path === 'home/reminders') {
    if (call.query?.tab === 'delivery') {
      return { items: deliveryRows, total: deliveryRows.length };
    }
    return { items: [], total: 0 };
  }
  return new Response(null, { status: 404 });
});

async function renderHome(): Promise<void> {
  calls.length = 0;
  await renderWithApp(
    <Dashboard
      roleKey='staff'
      preference={{
        version: WIDGET_PREFERENCES_VERSION,
        widgets: [{ id: 'reminderTabs', collapsed: false }],
      }}
    />,
    {
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app: {
        container: { singleton: (...args: unknown[]) => unknown };
      }) => {
        app.container.singleton(
          authorizationClientToken,
          (resolver: { resolve: (token: unknown) => unknown }) =>
            new AuthorizationClient(resolver.resolve(apiClientToken) as never),
        );
      },
    },
  );
}

async function entryOf(tab: 'delivery' | 'returns'): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: enUS.dashboard.reminderTabs.tab[tab] }));
  await waitFor(() => {
    const last = calls.filter((call) => call.path === 'home/reminders').at(-1);
    expect(last?.query?.tab).toBe(tab);
  }, WAIT);
  const panel = await screen.findByRole('tabpanel', {}, WAIT);
  await within(panel).findByText(
    enUS.dashboard.reminderTabs.empty[tab],
    {},
    WAIT,
  );
  return within(panel).getByRole('button', { name: enUS.dashboard.reminderTabs.open });
}

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  api.mockClear();
  snapshot = warehouse;
  deliveryRows = [];
});

describe('D-217 home reminder links by permission', () => {
  it('仓管的「打开列表」指向出库单列表，带上待发货筛选', async () => {
    await renderHome();
    const panel = await screen.findByRole('tabpanel', {}, WAIT);
    await within(panel).findByText(enUS.dashboard.reminderTabs.empty.delivery, {}, WAIT);
    const deliveryEntry = await entryOf('delivery');
    expect(deliveryEntry).toHaveAttribute('href', expect.stringContaining('/outbound-orders'));
    expect(deliveryEntry.getAttribute('href')).not.toContain('/sales-orders');
    expect(deliveryEntry.getAttribute('href')).toContain('status=draft');
    expect(deliveryEntry.getAttribute('href')).toContain('reason=sales_issue');

    const returnsEntry = await entryOf('returns');
    expect(returnsEntry).toHaveAttribute('href', expect.stringContaining('/outbound-orders'));
    expect(returnsEntry.getAttribute('href')).not.toContain('/purchase-orders');
    expect(returnsEntry.getAttribute('href')).toContain('status=draft');
  });

  it('销售的「打开列表」指向订单列表', async () => {
    snapshot = sales;
    await renderHome();
    const deliveryEntry = await entryOf('delivery');
    expect(deliveryEntry).toHaveAttribute('href', '/sales-orders');
    const returnsEntry = await entryOf('returns');
    expect(returnsEntry).toHaveAttribute('href', '/sales-orders');
  });

  it('两个权限都没有时不出链接，只显示文字', async () => {
    snapshot = staff;
    await renderHome();
    await waitFor(
      () => expect(calls.some((call) => call.path === 'authorization/permissions')).toBe(true),
      WAIT,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: enUS.dashboard.reminderTabs.tab.delivery }));
    const panel = await screen.findByRole('tabpanel', {}, WAIT);
    await within(panel).findByText(enUS.dashboard.reminderTabs.empty.delivery, {}, WAIT);
    expect(
      within(panel).queryByRole('button', { name: enUS.dashboard.reminderTabs.open }),
    ).not.toBeInTheDocument();
    expect(
      within(panel).queryByRole('link', { name: enUS.dashboard.reminderTabs.open }),
    ).not.toBeInTheDocument();
    expect(within(panel).getByText(enUS.dashboard.reminderTabs.emptyNext)).toBeVisible();

    await user.click(screen.getByRole('tab', { name: enUS.dashboard.reminderTabs.tab.returns }));
    const returnsPanel = await screen.findByRole('tabpanel', {}, WAIT);
    await within(returnsPanel).findByText(
      enUS.dashboard.reminderTabs.empty.returns, {}, WAIT,
    );
    expect(
      within(returnsPanel).queryByRole('button', { name: enUS.dashboard.reminderTabs.open }),
    ).not.toBeInTheDocument();
  });

  it('看得见提醒行但没有订单查看权时只显示编号与文字，不出死链', async () => {
    snapshot = purchaseLedgerOnly;
    deliveryRows = [{
      id: 'p1', label: 'CG-ROW-1', party: 'Sample supplier', date: '2026-12-01',
      overdueDays: 2, href: '/purchase-orders/p1',
    }];
    await renderHome();
    const panel = await screen.findByRole('tabpanel', {}, WAIT);
    expect(await within(panel).findByText('CG-ROW-1', {}, WAIT)).toBeVisible();
    expect(within(panel).getByText('Sample supplier')).toBeVisible();
    expect(
      within(panel).queryByRole('link', { name: 'Open order CG-ROW-1' }),
    ).not.toBeInTheDocument();
  });

  it('有采购订单查看权时提醒行仍是可打开的链接', async () => {
    snapshot = {
      unrestricted: false,
      permissions: [
        { resource: { type: 'page', id: 'purchaseOrders' }, actions: ['access'] },
        { resource: { type: 'composite', id: 'purchaseOrders' }, actions: ['view', 'ledgerView'] },
      ],
    };
    deliveryRows = [{
      id: 'p1', label: 'CG-ROW-2', party: 'Sample supplier', date: '2026-12-01',
      overdueDays: 2, href: '/purchase-orders/p1',
    }];
    await renderHome();
    const panel = await screen.findByRole('tabpanel', {}, WAIT);
    const link = await within(panel).findByRole(
      'link', { name: 'Open order CG-ROW-2' }, WAIT,
    );
    expect(link).toHaveAttribute('href', '/purchase-orders/p1');
  });
});
