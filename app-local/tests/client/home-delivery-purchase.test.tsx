import { apiClientToken } from '@nocobase/app-client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { Dashboard } from '../../client/pages/home/dashboard.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-086 复刻补齐（RS-HOM-008）：订单交付提醒覆盖采购订单。
 * 销售与采购各按自己的 ledgerView 授权；采购行回 supplier、链进采购订单详情，
 * 忽略键用 delivery:purchase:<id>，与销售互不串。
 */
const T = 15_000;
const WAIT = { timeout: T };
const both: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'salesOrders' }, actions: ['ledgerView', 'view'] },
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: ['ledgerView', 'view'] },
    { resource: { type: 'page', id: 'salesOrders' }, actions: ['access'] },
    { resource: { type: 'page', id: 'purchaseOrders' }, actions: ['access'] },
  ],
};
const purchaseOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: ['ledgerView', 'view'] },
    { resource: { type: 'page', id: 'purchaseOrders' }, actions: ['access'] },
  ],
};

let snapshot: AuthorizationSnapshot;
const calls: ApiCall[] = [];
const ignored = vi.fn();
const api = vi.fn((call: ApiCall) => {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: snapshot };
  if (call.path === 'home/delivery-reminders') {
    const kind = call.query?.kind;
    if (kind === 'purchase') {
      return {
        items: [{
          purchaseOrderId: 'p1', orderNo: 'CG-1', supplier: 'Sample Supplier',
          baselineDate: '2026-11-20', overdueDays: 8, scope: 'overdue',
        }],
        total: 1,
      };
    }
    return {
      items: [{
        salesOrderId: 's1', orderNo: 'XS-1', customer: { id: 'c1', code: 'CU1', name: 'Sample Customer' },
        baselineDate: '2026-11-20', overdueDays: 2, scope: 'overdue',
      }],
      total: 1,
    };
  }
  return new Response(null, { status: 404 });
});

async function renderReminders(ui: ReactElement): Promise<void> {
  calls.length = 0;
  ignored.mockClear();
  await renderWithApp(ui, {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
    fetch: answerApi(api),
    services: (app: { container: { singleton: (...args: unknown[]) => unknown } }) => {
      app.container.singleton(
        authorizationClientToken,
        (resolver: { resolve: (token: unknown) => unknown }) =>
          new AuthorizationClient(resolver.resolve(apiClientToken) as never),
      );
    },
  });
}

const page = (): ReactElement => (
  <Dashboard
    roleKey='sales'
    ignoredReminders={[]}
    onIgnoredRemindersChange={ignored}
    preference={{ widgets: [{ id: 'deliveryReminders', collapsed: false }] }}
  />
);

const reminders = (): ApiCall[] => calls.filter((call) => call.path === 'home/delivery-reminders');

beforeEach(() => {
  localStorage.clear();
  api.mockClear();
  calls.length = 0;
  snapshot = both;
});

describe('delivery reminders cover purchase orders (RS-HOM-008)', () => {
  it('switches to purchase, sends kind=purchase and links to the purchase order', async () => {
    await renderReminders(page());
    const block = await screen.findByTestId('home-delivery-reminders', {}, WAIT);
    await waitFor(() => expect(reminders()).toHaveLength(1), WAIT);
    expect(reminders()[0].query?.kind).toBe('sales');
    const user = userEvent.setup();
    await user.click(within(block).getByRole('button', { name: enUS.homeDelivery.kindPurchase }));
    await waitFor(() => expect(reminders().at(-1)?.query?.kind).toBe('purchase'), WAIT);
    const link = await within(block).findByRole('link', { name: `Open order CG-1` }, WAIT);
    expect(link).toHaveAttribute('href', '/purchase-orders/p1');
    expect(within(block).getByText('Sample Supplier')).toBeVisible();
  });

  it('writes a purchase-prefixed ignore key so sales rows are not affected', async () => {
    await renderReminders(page());
    const block = await screen.findByTestId('home-delivery-reminders', {}, WAIT);
    const user = userEvent.setup();
    await user.click(within(block).getByRole('button', { name: enUS.homeDelivery.kindPurchase }));
    const link = await within(block).findByRole('link', { name: `Open order CG-1` }, WAIT);
    expect(link).toBeVisible();
    await user.click(within(block).getByRole('button', { name: enUS.homeDelivery.ignore }));
    expect(ignored).toHaveBeenCalledWith(['delivery:purchase:p1']);
  });

  it('only shows the purchase tab and sends no sales request for a purchase-only user', async () => {
    snapshot = purchaseOnly;
    await renderReminders(page());
    const block = await screen.findByTestId('home-delivery-reminders', {}, WAIT);
    expect(within(block).queryByRole('button', { name: enUS.homeDelivery.kindSales })).toBeNull();
    await waitFor(() => expect(reminders()[0]?.query?.kind).toBe('purchase'), WAIT);
    expect(reminders().every((call) => call.query?.kind === 'purchase')).toBe(true);
  });
});
