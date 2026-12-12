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
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-022 复刻补齐（第三批）RS-SAL-016：销售订单列表行末「复制」。
 * 点击走服务端 POST /sales-orders/:id/copy 生成新草稿并进详情；
 * 没有 salesOrders.create 的会话看不到这个菜单项。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-12-02T08:00:00.000Z';

const order = (overrides: Record<string, unknown> = {}) => ({
  id: 'o9',
  orderNo: 'XS-20261202-0009',
  status: 'draft',
  orderDate: '2026-12-02',
  remark: '',
  submittedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU-1', name: 'Sample Customer', status: 'active' },
  salesPartyCode: null,
  salesParty: null,
  lines: [],
  ...overrides,
});
const copied = order({ id: 'o10', orderNo: 'XS-20261202-0010' });
const page = (...items: unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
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
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname}</span>;
}

async function renderAt(route: string) {
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/sales-orders' element={<SalesOrdersPage />}>
          <Route path=':salesOrderId' element={<SalesOrderDetailPage />} />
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

const postCopy = (): ApiCall[] =>
  api.mock.calls.map(([call]) => call)
    .filter((call) => call.method === 'POST' && call.path === 'sales-orders/o9/copy');

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  permissions = {
    unrestricted: false,
    permissions: [
      grant('salesOrders', ['view', 'create', 'update', 'cancel']),
      grant('items', ['view']),
      grant('customers', ['view']),
      grant('bizOptions', ['view']),
      grant('bizDict', ['view']),
    ],
  };
  handlers = {
    'GET sales-orders': () => page(order()),
    'GET sales-orders/o9': () => order(),
    'GET sales-orders/o10': () => copied,
    'POST sales-orders/o9/copy': () => copied,
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RS-SAL-016 列表复制', () => {
  it('销售订单行末有复制；点击调服务端端点生成新草稿并进详情', async () => {
    await renderAt('/sales-orders');
    await screen.findByText('XS-20261202-0009', {}, WAIT);
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Actions for XS-20261202-0009',
      }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Copy' }, WAIT),
    );

    await waitFor(() => expect(postCopy()).toHaveLength(1), WAIT);
    expect(postCopy()[0]?.json).toEqual({});
    await waitFor(() =>
      expect(screen.getByTestId('location'))
        .toHaveTextContent('/sales-orders/o10'), WAIT);
    expect(await screen.findByText('XS-20261202-0010', {}, WAIT)).toBeVisible();
  });

  it('没有 salesOrders.create 的会话看不到复制', async () => {
    permissions = {
      unrestricted: false,
      permissions: [
        grant('salesOrders', ['view', 'update', 'cancel']),
        grant('customers', ['view']),
        grant('bizDict', ['view']),
      ],
    };
    await renderAt('/sales-orders');
    await screen.findByText('XS-20261202-0009', {}, WAIT);
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Actions for XS-20261202-0009',
      }, WAIT),
    );
    // 菜单已经打开；「复制」这一项本身不在 DOM 里。
    expect(await screen.findByRole('menuitem', { name: 'Cancel order' }, WAIT))
      .toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Copy' })).toBeNull();
  });
});
