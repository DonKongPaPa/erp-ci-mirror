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
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';
import SalesOrderNewPage from '../../client/pages/sales-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-022 复刻补齐（第三批）RS-SAL-003：销售订单新建页扫码录单。
 * 窄读端点 `items/lookup` 的授权与规则码由 tests/server/items-lookup.test.ts 守着；
 * 这里只验页面行为：命中加行、再扫同一码数量 +1、扫不到只提示不改单据，
 * 以及没有 items.view 的会话不画扫码框。真实应用 hook 与路由，HTTP 走夹具。
 */
const T = 15_000;
const WAIT = { timeout: T };
const MISS = 'No item matches this barcode or code.';
const ITEM = {
  id: 'i1', code: 'M2612110001', name: 'Sample Plate', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active',
};
const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Main warehouse', status: 'active' };
const PERSON = { userId: 'u1', name: 'Sample Seller', departmentId: null, departmentName: null };

const page = (...items: unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });
const rejected = (status: number, reason: string, message: string) =>
  Response.json(
    { error: { message: 'raw', reason, localizedMessage: { locale: 'en-US', message } } },
    { status },
  );
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});
const writer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view', 'create', 'update']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('customers', ['view']),
    grant('bizOptions', ['view']),
    grant('bizDict', ['view']),
  ],
};
const noItemsView: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: writer.permissions.filter((entry) =>
    entry.resource.id !== 'items'),
};

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(
  route: string,
  snapshot: AuthorizationSnapshot = writer,
) {
  permissions = snapshot;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/sales-orders' element={<SalesOrdersPage />}>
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
  api.mock.calls.map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);
const handlers = (call: ApiCall): unknown => {
  if (call.method === 'GET' && call.path === 'items') return page(ITEM);
  if (call.method === 'GET' && call.path === 'warehouses') return page(WAREHOUSE);
  if (call.method === 'GET' && call.path === 'person-options') return page(PERSON);
  if (call.method === 'GET' && call.path === 'biz-dict/entries') return page();
  return notFound();
};

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = handlers;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RS-SAL-003 扫码录单', () => {
  it('扫码命中加行，再扫同一码数量 +1，扫不到只提示不改单据', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'items/lookup') {
        return call.query?.code === 'B001'
          ? { item: ITEM }
          : rejected(404, 'ITEM_LOOKUP_NOT_FOUND', MISS);
      }
      return handlers(call);
    };
    await renderAt('/sales-orders/new');
    await screen.findByRole('heading', { name: 'New sales order' }, WAIT);

    const scan = await screen.findByRole(
      'textbox', { name: 'Scan item into order' }, WAIT,
    );
    await userEvent.type(scan, 'B001{Enter}');

    // 窄读按 code 精确查：请求真发出，且只带这一个 code。
    await waitFor(() => {
      const lookups = calls('GET', 'items/lookup');
      expect(lookups).toHaveLength(1);
      expect(lookups[0]?.query).toEqual({ code: 'B001' });
    }, WAIT);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Item, line 1' }).textContent)
        .toContain(ITEM.code), WAIT);
    expect(screen.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveValue('1');

    // 再扫同一个码：数量 +1，不新增第二行。
    await userEvent.type(scan, 'B001{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Quantity, line 1' }))
        .toHaveValue('2'), WAIT);
    expect(screen.queryByRole('button', { name: 'Item, line 2' })).toBeNull();

    // 扫不到：提示一句，单据不变。
    await userEvent.type(scan, 'NOPE{Enter}');
    expect(await screen.findByText(MISS, {}, WAIT)).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveValue('2');
    expect(screen.queryByRole('button', { name: 'Item, line 2' })).toBeNull();
  });

  it('没有 items.view 的会话不出现扫码框', async () => {
    answer = handlers;
    await renderAt('/sales-orders/new', noItemsView);
    await screen.findByRole('heading', { name: 'New sales order' }, WAIT);

    expect(
      screen.queryByRole('textbox', { name: 'Scan item into order' }),
    ).toBeNull();
  });
});
