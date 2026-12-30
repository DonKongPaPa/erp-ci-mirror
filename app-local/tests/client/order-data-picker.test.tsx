import { apiClientToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PurchaseOrderNewPage from '../../client/pages/purchase-orders/new.js';
import SalesOrderNewPage from '../../client/pages/sales-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/** R-120 ①: partner modal picker (supplier / customer) with server search and detail pane. */
const T = 15_000;
const WAIT = { timeout: T };
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });

const SELF = { userId: 'u-self', name: 'Demo Buyer' };
const SUPPLIER = { id: 'p1', code: 'SU-1', name: 'Sample Vendor', status: 'active' };
const CUSTOMER = { id: 'c1', code: 'CU-1', name: 'Sample Buyer Co.', status: 'active' };
const SUPPLIER_DETAIL = {
  id: SUPPLIER.id,
  code: SUPPLIER.code,
  name: SUPPLIER.name,
  status: 'active',
  entity: {
    phone: '010-1111',
    registeredAddress: 'Sample vendor road 1',
  },
  contacts: [
    { name: 'Vendor Contact', phone: '020-2222', isPrimary: true },
    { name: 'Other Contact', phone: '030-3333', isPrimary: false },
  ],
};
const CUSTOMER_DETAIL = {
  id: CUSTOMER.id,
  code: CUSTOMER.code,
  name: CUSTOMER.name,
  entity: {
    phone: '010-4444',
    registeredAddress: 'Sample customer road 2',
  },
  contacts: [{ name: 'Customer Contact', phone: '020-5555', isPrimary: true }],
  addresses: [
    { id: 'a1', address: 'Sample dock 1', isDefault: true, status: 'active' },
    { id: 'a2', address: 'Sample dock 2', isDefault: false, status: 'active' },
    { id: 'a3', address: 'Sample old dock', isDefault: false, status: 'inactive' },
  ],
};

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const writer = (kind: 'purchase' | 'sales'): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    grant(kind === 'purchase' ? 'purchaseOrders' : 'salesOrders', [
      'view',
      'create',
      'update',
    ]),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant(kind === 'purchase' ? 'suppliers' : 'customers', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
});

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({
  data: { user: { id: SELF.userId, name: SELF.name }, session: { id: 's-1' } },
}));

async function renderAt(route: string, snapshot: AuthorizationSnapshot) {
  permissions = snapshot;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/purchase-orders' element={<Outlet />}>
          <Route path='new' element={<PurchaseOrderNewPage />} />
        </Route>
        <Route path='/sales-orders' element={<Outlet />}>
          <Route path='new' element={<SalesOrderNewPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const calls = (method: string, path: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

const dialogDetail = (dialog: HTMLElement): HTMLElement =>
  dialog.querySelector('[data-slot="data-select-detail"]') as HTMLElement;

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items': () => page(),
    'GET items/options': () => page(),
    'GET suppliers/options': (call: ApiCall) => {
      const q = String(call.query?.q ?? '').toLowerCase();
      return page(
        ...(q === '' || SUPPLIER.name.toLowerCase().includes(q) ? [SUPPLIER] : []),
      );
    },
    'GET customers/options': (call: ApiCall) => {
      const q = String(call.query?.q ?? '').toLowerCase();
      return page(
        ...(q === '' || CUSTOMER.name.toLowerCase().includes(q) ? [CUSTOMER] : []),
      );
    },
    'GET suppliers/p1': () => SUPPLIER_DETAIL,
    'GET customers/c1': () => CUSTOMER_DETAIL,
    'GET warehouses': () => page(),
    'GET biz-dict/entries': () => page(),
    'GET person-options': () => page(),
  };
});

describe('R-120 ① 往来单位模态选择器', () => {
  it('供应商：服务端搜索、点名称选中并显示右栏详情、选定后回填并带出联系人', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-orders/new', writer('purchase'));

    const trigger = await screen.findByRole(
      'button',
      { name: enUS.purchaseOrders.partnerLabel },
      WAIT,
    );
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    for (const header of [
      enUS.erp.fields.code,
      enUS.erp.fields.name,
      enUS.erp.fields.status,
    ]) {
      expect(
        await within(dialog).findByRole('columnheader', { name: header }, WAIT),
      ).toBeVisible();
    }
    const search = within(dialog).getByRole('textbox', {
      name: enUS.erp.partyPick.search,
    });
    await waitFor(() => expect(search).toHaveFocus(), WAIT);
    await user.type(search, 'Vendor');
    await waitFor(
      () =>
        expect(
          calls('GET', 'suppliers/options').some((call) => call.query?.q === 'Vendor'),
        ).toBe(true),
      WAIT,
    );

    // 点名称即选中，不只有编码可点；右栏读 GET suppliers/:id。
    await user.click(await within(dialog).findByText(SUPPLIER.name, {}, WAIT));
    const detail = dialogDetail(dialog);
    await waitFor(
      () => expect(within(detail).getByText('Vendor Contact')).toBeVisible(),
      WAIT,
    );
    expect(within(detail).getByText('020-2222')).toBeVisible();
    expect(within(detail).getByText('Sample vendor road 1')).toBeVisible();
    expect(calls('GET', 'suppliers/p1').length).toBeGreaterThan(0);

    const pick = within(dialog).getByRole('button', {
      name: enUS.erp.partyPick.pick,
    });
    await waitFor(() => expect(pick).toBeEnabled(), WAIT);
    await user.click(pick);

    await waitFor(
      () =>
        expect(
          screen.getByRole('button', { name: enUS.purchaseOrders.partnerLabel }),
        ).toHaveTextContent(`${SUPPLIER.code} ${SUPPLIER.name}`),
      WAIT,
    );
    await waitFor(
      () =>
        expect(
          screen.getByLabelText(enUS.orderDocs.fields.contactName),
        ).toHaveValue('Vendor Contact'),
      WAIT,
    );
    expect(screen.getByLabelText(enUS.orderDocs.fields.contactPhone)).toHaveValue(
      '020-2222',
    );
  });

  it('客户：点状态格也能选中；右栏显示联系人与交货地址，选定后带出默认交货地址', async () => {
    const user = userEvent.setup();
    await renderAt('/sales-orders/new', writer('sales'));

    await user.click(
      await screen.findByRole(
        'button',
        { name: enUS.salesOrders.partnerLabel },
        WAIT,
      ),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await within(dialog).findByText(CUSTOMER.name, {}, WAIT);
    // 点非编码列（状态格）也应选中整行。
    await user.click(
      within(dialog).getByRole('cell', { name: enUS.erp.status.active }),
    );
    const detail = dialogDetail(dialog);
    await waitFor(
      () => expect(within(detail).getByText('Customer Contact')).toBeVisible(),
      WAIT,
    );
    expect(within(detail).getByText('020-5555')).toBeVisible();
    expect(within(detail).getByText('Sample customer road 2')).toBeVisible();
    expect(within(detail).getByText(/Sample dock 1/u)).toBeVisible();
    expect(within(detail).getByText('Sample dock 2')).toBeVisible();
    expect(within(detail).queryByText('Sample old dock')).toBeNull();
    expect(calls('GET', 'customers/c1').length).toBeGreaterThan(0);

    const pick = within(dialog).getByRole('button', {
      name: enUS.erp.partyPick.pick,
    });
    await waitFor(() => expect(pick).toBeEnabled(), WAIT);
    await user.click(pick);
    await waitFor(
      () =>
        expect(
          screen.getByLabelText(enUS.salesOrders.deliveryAddress as string),
        ).toHaveValue('Sample dock 1'),
      WAIT,
    );
  });
});
