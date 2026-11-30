import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { apiClientToken } from '@nocobase/app-client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import StockPage from '../../client/pages/stock/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * SIMU-F01：现存量页带「现存量 / 流水」两个页签时，useListLocation 给列表的 params 是页签作用域里的旧值，
 * 搜索框却把 q 写进了顶层地址栏。列表必须从顶层 URL 读 q，否则输入 / 粘贴 / 回车都不会改请求路径。
 */
vi.mock('../../client/hooks/use-list-location.js', async (original) => {
  const actual = await original<
    typeof import('../../client/hooks/use-list-location.js')
  >();
  return {
    ...actual,
    // 只把 params 固定成进入页签时的旧值；q / setSearch / clearSearch 仍走真钩子，
    // 这样「提交后立刻取数」和「清空」都经过共享状态，而不是夹具里的空操作。
    useListLocation: () => {
      const live = actual.useListLocation();
      return { ...live, params: new URLSearchParams(''), active: true };
    },
  };
});

const T = 15_000;
const WAIT = { timeout: T };
const keeper: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'inventory' },
      actions: ['stockView', 'warehouseView'],
    },
    {
      resource: { type: 'composite', id: 'items' },
      actions: ['view'],
    },
  ],
};
const at = '2026-11-27T10:30:00.000Z';
const balance = {
  itemId: 'i1',
  warehouseId: 'w1',
  batchNo: 'B2611-07',
  qty: 3,
};
const item = {
  id: 'i1',
  code: 'M001',
  name: 'Sample Item',
  spec: null,
  itemType: 'material',
  categoryCode: 'RAW',
  unitCode: 'KG',
  status: 'active',
  legacyCode: null,
  note: null,
  createdById: 'u1',
  createdAt: at,
  updatedAt: at,
};
const warehouse = {
  id: 'w1',
  code: 'WH01',
  name: 'Sample Warehouse',
  status: 'active',
  note: '',
  createdAt: at,
  updatedAt: at,
};
const pageOf = <T,>(items: readonly T[]) => ({
  items: [...items],
  total: items.length,
  page: 1,
  pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string) {
  permissions = keeper;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/stock' element={<StockPage />} />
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
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const gets = (path: string) =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === 'GET' && call.path === path);

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = (call) => {
    if (call.method !== 'GET') return notFound();
    if (call.path === 'stock/balances')
      return pageOf(call.query?.q ? [balance] : [balance, balance]);
    if (call.path === 'items') return pageOf([item]);
    if (call.path === 'warehouses') return pageOf([warehouse]);
    return notFound();
  };
});

describe('SIMU-F01 页签作用域下按 q 取数', () => {
  it('逐字键入后从顶层 URL 读 q 发请求，清空后回全量', async () => {
    await renderAt('/stock');
    expect(await screen.findAllByText('M001', {}, WAIT)).toHaveLength(2);

    await userEvent.type(
      screen.getByRole('searchbox', { name: enUS.stock.searchLabel }),
      'B2611',
    );

    await waitFor(
      () =>
        expect(gets('stock/balances').at(-1)?.query).toEqual({
          q: 'B2611',
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
    await waitFor(() =>
      expect(screen.getAllByText('M001')).toHaveLength(1),
    );

    await userEvent.clear(
      screen.getByRole('searchbox', { name: enUS.stock.searchLabel }),
    );
    await waitFor(
      () =>
        expect(gets('stock/balances').at(-1)?.query).toEqual({
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
    await waitFor(() => expect(screen.getAllByText('M001')).toHaveLength(2));
  });

  it('带 q 直接打开时按参数取数', async () => {
    await renderAt('/stock?q=B2611');
    expect(await screen.findByText('M001', {}, WAIT)).toBeVisible();

    expect(gets('stock/balances')[0]?.query).toEqual({
      q: 'B2611',
      page: '1',
      pageSize: '20',
    });
  });
});
