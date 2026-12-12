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
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import SalesOrderNewPage from '../../client/pages/sales-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-096 复刻补齐（第三批）RS-CUS-018（订单侧）：销售订单的交货地址旁
 * 「从客户地址选择」。真实的应用 hook 与路由容器，只把 HTTP 换成夹具；
 * 示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const ITEM = {
  id: 'i1', code: 'M2612110001', name: 'Sample Plate', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active',
};
const CUSTOMER = { id: 'c1', code: 'CU-1', name: 'Sample Customer', status: 'active' };
const page = (...items: unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});

/** 销售订单可以建；是否能看到客户的地址由 customers.view 决定。 */
const snapshot = (customerView: boolean): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view', 'create', 'update']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    ...(customerView ? [grant('customers', ['view'])] : []),
  ],
});

const customerDetail = (overrides: Record<string, unknown> = {}) => ({
  id: CUSTOMER.id,
  code: CUSTOMER.code,
  name: CUSTOMER.name,
  entity: {
    id: 'e1',
    name: CUSTOMER.name,
    entityType: 'company',
    unifiedCreditCode: null,
    registeredAddress: null,
    phone: null,
    email: null,
  },
  group: null,
  salesperson: null,
  note: null,
  contacts: [],
  addresses: [
    {
      id: 'a1', address: 'Sample Street 1', isDefault: true, status: 'active',
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'a2', address: 'Sample Street 2', isDefault: false, status: 'active',
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'a3', address: 'Old address', isDefault: false, status: 'inactive',
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    },
  ],
  files: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  alsoSupplier: false,
  ...overrides,
});

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderNew(grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/sales-orders' element={null} />
        <Route path='/sales-orders/new' element={<SalesOrderNewPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/sales-orders/new',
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

const calls = (path: string): ApiCall[] =>
  api.mock.calls.map(([call]) => call).filter((call) => call.path === path);

async function pickCustomer(): Promise<void> {
  await userEvent.click(await screen.findByRole('button', { name: 'Customer' }, WAIT));
  const dialog = await screen.findByRole('dialog', {}, WAIT);
  await userEvent.click(await within(dialog).findByText(CUSTOMER.name, {}, WAIT));
  await userEvent.click(
    within(dialog).getByRole('button', { name: enUS.erp.partyPick.pick }),
  );
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'items') return page(ITEM);
    if (call.method === 'GET' && call.path === 'customers/options') return page(CUSTOMER);
    if (call.method === 'GET' && call.path === 'customers/c1') return customerDetail();
    if (call.method === 'GET') return page();
    return notFound();
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RS-CUS-018 销售订单从客户地址选择', () => {
  it('lists only the active addresses and writes the picked one into the delivery address text', async () => {
    await renderNew(snapshot(true));
    await pickCustomer();

    const picker = await screen.findByRole(
      'combobox', { name: 'Pick from customer addresses' }, WAIT,
    );
    await userEvent.click(picker);
    expect(
      await screen.findByRole('option', { name: 'Sample Street 1（Default）' }, WAIT),
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Sample Street 2' })).toBeInTheDocument();
    // 停用的地址不进下拉。
    expect(screen.queryByRole('option', { name: 'Old address' })).toBeNull();

    await userEvent.click(screen.getByRole('option', { name: 'Sample Street 2' }));
    await waitFor(
      () =>
        expect(screen.getByRole('textbox', { name: 'Delivery address' }))
          .toHaveValue('Sample Street 2'),
      WAIT,
    );
    // 读的是这一个客户的详情端点，不是全量地址端点。
    expect(calls('customers/c1').length).toBeGreaterThan(0);
  });

  it('does not draw the picker or read the customer without customers.view', async () => {
    await renderNew(snapshot(false));
    // 先等表单画出来再断言不存在。
    expect(await screen.findByRole('button', { name: 'Warehouse' }, WAIT)).toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', { name: 'Pick from customer addresses' }),
    ).toBeNull();
    expect(calls('customers/c1')).toEqual([]);
  });
});
