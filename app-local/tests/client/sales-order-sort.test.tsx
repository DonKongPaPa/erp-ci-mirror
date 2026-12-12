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
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-SAL-019 ②：真实页面与 hook，只把 HTTP 换成夹具。列头可点、排序进地址栏、
 * 请求带服务端参数、刷新后保持；不可排的列没有排序入口。
 */
const T = 15_000;
const WAIT = { timeout: T };
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const amountHeader = enUS.salesOrders.fields.payableTotal;
const ascLabel = enUS.dataTable.sortAscending;

const order = {
  id: 'so-sort-1',
  orderNo: 'XS-20261202-0001',
  orderDate: '2026-12-02',
  status: 'draft',
  remark: 'Sort sample',
  submittedAt: null,
  createdAt: '2026-12-02T02:00:00.000Z',
  updatedAt: '2026-12-02T02:00:00.000Z',
  sourceSystem: null,
  sourceKey: null,
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU-1', name: 'Sample customer', status: 'active' },
  itemSummary: [],
  latestDeliveryDate: null,
  projectCode: null,
  currencyCode: 'CNY',
  taxIncludedTotal: 120,
  payableTotal: 100,
  paidAmount: 0,
  invoicedAmount: 0,
};

const page = (...items: Record<string, unknown>[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function UrlProbe() {
  const { search } = useLocation();
  return <output data-testid='url'>{search}</output>;
}

async function renderAt(route: string) {
  permissions = manager;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/sales-orders'
          element={(
            <>
              <SalesOrdersPage />
              <UrlProbe />
            </>
          )}
        />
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

const notFound = () => new Response(null, { status: 404 });

function answerLists() {
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'sales-orders') return page(order);
    if (call.method === 'GET' && call.path === 'sales-orders/summary')
      return { pageTotal: 100, allTotal: 100, count: 1 };
    if (call.method === 'GET') return page();
    return notFound();
  };
}

const orderCalls = (): readonly ApiCall[] =>
  api.mock.calls.map(([call]) => call)
    .filter((call) => call.method === 'GET' && call.path === 'sales-orders');

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  api.mockClear();
  getSession.mockClear();
  answerLists();
});
afterEach(() => vi.unstubAllGlobals());

describe('RS-SAL-019 ② 销售订单列表按金额排序', () => {
  it('点金额列头写入地址栏并让请求带排序参数，刷新后排序保持', async () => {
    const user = userEvent.setup();
    await renderAt('/sales-orders');
    // 先等到真实记录，不拿骨架列做断言。
    await screen.findByText('XS-20261202-0001', {}, WAIT);
    const header = screen.getByRole('columnheader', { name: amountHeader });
    const trigger = within(header).getByRole('button');
    // 未声明为可排的列没有排序入口。
    expect(within(screen.getByRole('columnheader', {
      name: enUS.erp.fields.note,
    })).queryByRole('button')).toBeNull();

    await user.click(trigger);
    await user.click(await screen.findByRole('menuitem', { name: ascLabel }, WAIT));
    await waitFor(() => {
      expect(screen.getByTestId('url')).toHaveTextContent('sort=payableTotal');
    }, WAIT);
    expect(screen.getByTestId('url')).toHaveTextContent('order=asc');
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    const calls = orderCalls();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.at(-1)?.query).toMatchObject({ sort: 'payableTotal', order: 'asc' });

    // 刷新：按当前地址重新打开页面，排序参数与请求都要保持。
    const search = screen.getByTestId('url').textContent ?? '';
    expect(search).toContain('sort=payableTotal');
    await renderAt(`/sales-orders${search}`);
    await screen.findAllByText('XS-20261202-0001', {}, WAIT);
    // 第二次渲染会叠加一个探针，取最后一个才是这次「刷新」的地址。
    const refreshedUrl = () => screen.getAllByTestId('url').at(-1)!;
    expect(refreshedUrl()).toHaveTextContent('sort=payableTotal');
    expect(refreshedUrl()).toHaveTextContent('order=asc');
    expect(orderCalls().at(-1)?.query).toMatchObject({
      sort: 'payableTotal', order: 'asc',
    });
  });
});
