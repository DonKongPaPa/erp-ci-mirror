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
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ItemDetailPage from '../../client/pages/items/detail.js';
import ItemsPage from '../../client/pages/items/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-ITM-015：物品详情的四个开单入口。四个新建页当前不读 itemId，
 * 所以这里只断言「按钮在、跳转到对应新建页、地址栏带 itemId」，不断言预填。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.items;
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const itemOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id: 'items' }, actions: ['view'] }],
};
const item = {
  id: 'i1',
  code: 'M2611270001',
  name: 'Sample brass sheet',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
  legacyCode: null,
  englishName: null,
  stockMin: null,
  stockMax: null,
  barcode: null,
  brand: null,
  manufacturerModel: null,
  auxUnitCode: null,
  unitRatio: null,
  purchaseLeadDays: null,
  note: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const page = (...items: Record<string, unknown>[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : new Response(null, { status: 404 });
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderDetail(grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/items' element={<ItemsPage />}>
          <Route path=':itemId' element={<ItemDetailPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/items/i1',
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

const linkTo = (name: string): string =>
  (screen.getByRole('button', { name }) as HTMLAnchorElement).getAttribute('href') ?? '';

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items/i1': () => item,
    'GET units': () => page(),
    'GET item-categories': () => page(),
  };
});

describe('RS-ITM-015 物品详情直接开单入口', () => {
  it('四个开单按钮都在，跳到对应新建页并带上物品 id', async () => {
    await renderDetail(admin);
    expect((await screen.findAllByText(item.name, {}, WAIT)).length).toBeGreaterThan(0);

    expect(linkTo(L.orderActions.purchase)).toBe('/purchase-orders/new?itemId=i1');
    expect(linkTo(L.orderActions.sales)).toBe('/sales-orders/new?itemId=i1');
    expect(linkTo(L.orderActions.inbound)).toBe('/inbound-orders/new?itemId=i1');
    expect(linkTo(L.orderActions.outbound)).toBe('/outbound-orders/new?itemId=i1');
  });

  it('没有下游建单动作时不画对应入口，items.view 不受影响', async () => {
    await renderDetail(itemOnly);
    expect((await screen.findAllByText(item.name, {}, WAIT)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: L.orderActions.purchase })).toBeNull();
    expect(screen.queryByRole('button', { name: L.orderActions.sales })).toBeNull();
    expect(screen.queryByRole('button', { name: L.orderActions.inbound })).toBeNull();
    expect(screen.queryByRole('button', { name: L.orderActions.outbound })).toBeNull();
    expect(screen.getByText(L.orderActions.title)).toBeVisible();
  });
});
