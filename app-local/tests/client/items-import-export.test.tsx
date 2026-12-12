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
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ItemsPage from '../../client/pages/items/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/** RS-ITM-004①②：列表有导入与导出按钮；导出用共用组件的当前页 CSV，不再走 items/export。 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.items;
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id: 'items' }, actions: ['view'] }],
};
const page = (...items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });
const item = {
  id: 'i1',
  code: 'M2611270001',
  name: 'Sample item',
  itemType: 'material',
  unitCode: 'PCS',
  status: 'active',
};
const notFound = () => new Response(null, { status: 404 });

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

async function renderList(grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/items' element={<ItemsPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/items',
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

const callsOf = (method: string, path: string): ApiCall[] =>
  api.mock.calls.map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:items'), configurable: true, writable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(), configurable: true, writable: true,
  });
  handlers = {
    'GET items': () => page(item),
    'GET units': () => page(),
    'GET item-categories': () => page(),
    'GET items/export': () => '\uFEFFcode,name\r\nM1,样例物料\r\n',
  };
});

describe('RS-ITM-004 物品列表导入导出按钮', () => {
  it('导出按钮在当前页生成 CSV，导入按钮指向导入工具', async () => {
    const user = userEvent.setup();
    await renderList(admin);
    const exportButton = await screen.findByRole('button', { name: L.actions.export }, WAIT);
    expect(await screen.findByRole('button', { name: L.actions.import }, WAIT))
      .toBeEnabled();
    await user.click(exportButton);
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(1), WAIT);
    // 共用组件在浏览器端拼当前页的行，不再请求服务端的全量导出端点。
    expect(callsOf('GET', 'items/export')).toHaveLength(0);
  });

  it('没有导入页权限时不画导入入口，有物品读的人仍能导出', async () => {
    const user = userEvent.setup();
    await renderList(viewer);
    const exportButton = await screen.findByRole('button', { name: L.actions.export }, WAIT);
    expect(screen.queryByRole('button', { name: L.actions.import })).toBeNull();
    await user.click(exportButton);
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(1), WAIT);
    expect(callsOf('GET', 'items/export')).toHaveLength(0);
  });
});
