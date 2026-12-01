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
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ItemsPage from '../../client/pages/items/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 复刻补齐 第 1 条：当前库存列按库存读权限显隐，库存状况/展示状态两筛选写进 URL。
 * 示例数据全部编造；真实 hook 与路由容器，只把 HTTP 换成夹具。
 */
const T = 15_000;
const WAIT = { timeout: T };
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const itemViewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};

const fakeItem = {
  id: 'i1', code: 'M-TEST-0001', name: 'Sample sheet', spec: null,
  itemType: 'material', categoryCode: 'RAW', unitCode: 'KG', status: 'active',
  legacyCode: null, note: null, currentStock: 3, stockStatus: 'belowMin',
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
};
const page = { items: [fakeItem], total: 1, page: 1, pageSize: 20 };

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

/** 断言「地址栏」与页面是同一份状态：只改 URL 不改界面的缺陷会在这里露出来。 */
function LocationProbe() {
  const { search } = useLocation();
  return <output data-testid='location-search'>{search}</output>;
}

async function renderItems(grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/items'
          element={
            <>
              <ItemsPage />
              <LocationProbe />
            </>
          }
        />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/items',
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)));
      },
    },
  );
}

beforeEach(() => {
  api.mockClear();
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'items') return page;
    if (call.method === 'GET' && call.path === 'units') return { items: [], total: 0, page: 1, pageSize: 20 };
    if (call.method === 'GET' && call.path === 'item-categories') return { items: [], total: 0, page: 1, pageSize: 20 };
    return new Response(null, { status: 404 });
  };
});
afterEach(() => vi.unstubAllGlobals());

it('R-019 复刻补齐：有库存读权限时看到当前库存列，并能按库存状况筛选', async () => {
  const user = userEvent.setup();
  await renderItems(manager);
  // 先真的等到表格里有数据行，再断言列与筛选，避免「真空断言」。
  expect(await screen.findByText('Sample sheet', {}, WAIT)).toBeDefined();
  expect(screen.getByRole('columnheader', { name: 'Current stock' })).toBeDefined();
  expect(screen.getByText('3')).toBeDefined();

  await user.click(screen.getByRole('button', { name: /filter/i }));
  const combo = await screen.findByRole('combobox', { name: 'Stock status' }, WAIT);
  await user.click(combo);
  await user.click(await screen.findByRole('option', { name: 'Below minimum' }, WAIT));
  await waitFor(() => {
    const itemCall = api.mock.calls
      .map(([call]) => call as ApiCall)
      .find((call) => call.method === 'GET' && call.path === 'items' && call.query?.stockStatus === 'belowMin');
    expect(itemCall, '库存状况筛选应写进 GET 查询串').toBeDefined();
  }, WAIT);
  // 控件回显、地址栏与请求一致（缺陷 D1：只写地址栏，控件仍显示「全部」）。
  await waitFor(
    () => expect(combo).toHaveTextContent('Below minimum'),
    WAIT,
  );
  await waitFor(
    () =>
      expect(screen.getByTestId('location-search')).toHaveTextContent(
        'stockStatus=belowMin',
      ),
    WAIT,
  );
  // 展示状态与「含已停用」也走同一个键 → 响应式路径，一并钉住。
  const display = await screen.findByRole(
    'combobox',
    { name: 'Display status' },
    WAIT,
  );
  await user.click(display);
  await user.click(await screen.findByRole('option', { name: 'Hidden' }, WAIT));
  await waitFor(
    () =>
      expect(screen.getByTestId('location-search')).toHaveTextContent(
        'displayStatus=inactive',
      ),
    WAIT,
  );
  await waitFor(() => {
    const itemCall = api.mock.calls
      .map(([call]) => call as ApiCall)
      .find(
        (call) =>
          call.method === 'GET' &&
          call.path === 'items' &&
          call.query?.displayStatus === 'inactive',
      );
    expect(itemCall, '展示状态筛选应写进 GET 查询串').toBeDefined();
  }, WAIT);
});

it('R-019 复刻补齐：没有库存读权限时不显示当前库存列', async () => {
  await renderItems(itemViewer);
  expect(await screen.findByText('Sample sheet', {}, WAIT)).toBeDefined();
  expect(screen.queryByRole('columnheader', { name: 'Current stock' })).toBeNull();
});
