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
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import ItemDetailPage from '../../client/pages/items/detail.js';
import ItemsPage from '../../client/pages/items/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-ITM-014：物品详情的供应商报价页签只留空态，真正的页签由采购流水线做。
 * 真实 hook 与路由容器，只把 HTTP 换成夹具；数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const notFound = () => new Response(null, { status: 404 });
const page = (...items: Record<string, unknown>[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const ITEM = {
  id: 'i1',
  code: 'M2611270001',
  name: 'Sample brass sheet',
  spec: 'Sample 2.0mm',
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

const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};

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

async function renderAt(
  route: string,
  grants: AuthorizationSnapshot,
  messages: typeof enUS = enUS,
) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/items' element={<ItemsPage />}>
          <Route path=':itemId' element={<ItemDetailPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: messages },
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items/i1': () => ITEM,
    'GET items/i1/relations': () => ({
      purchases: [], sales: [], stockTransactions: [], boms: [],
    }),
    'GET units': () => page(),
    'GET item-categories': () => page(),
  };
});

describe('RS-ITM-014：物品详情的供应商报价空态页签', () => {
  it('供应商报价页签显示空态说明，且不拉任何报价数据', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', admin);
    expect((await screen.findAllByText(ITEM.name, {}, WAIT)).length).toBeGreaterThan(0);

    const tab = await screen.findByRole('tab', { name: 'Supplier quotations' }, WAIT);
    expect(tab).toBeVisible();
    await user.click(tab);
    expect(
      await screen.findByText(
        'Supplier quotations are maintained in the purchasing module and are not shown here.',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(
      api.mock.calls.some(([call]) => String(call.path).includes('supplier-quotation')),
    ).toBe(false);
  });

  it('只有 items.view 的会话也能看到该空态页签，显隐与其它页签一致', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', viewer);
    expect((await screen.findAllByText(ITEM.name, {}, WAIT)).length).toBeGreaterThan(0);

    await user.click(await screen.findByRole('tab', { name: 'Supplier quotations' }, WAIT));
    expect(
      await screen.findByText(
        'Supplier quotations are maintained in the purchasing module and are not shown here.',
        {},
        WAIT,
      ),
    ).toBeVisible();
  });

  it('中文界面上的空态文案是中文，不上原始键名', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', admin, zhCN);
    expect((await screen.findAllByText(ITEM.name, {}, WAIT)).length).toBeGreaterThan(0);

    await user.click(await screen.findByRole('tab', { name: '供应商报价' }, WAIT));
    expect(
      await screen.findByText('供应商报价由采购模块维护，此处暂不展示。', {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByText(/supplierQuotations/u)).toBeNull();
  });
});
