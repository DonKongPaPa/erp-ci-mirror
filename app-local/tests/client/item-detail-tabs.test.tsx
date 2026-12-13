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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ItemDetailPage from '../../client/pages/items/detail.js';
import ItemsPage from '../../client/pages/items/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-019 复刻补齐 第 2 条：物品详情的往来记录 / 出入库流水 / BOM / 打印标签四个页签。
 * 真实 hook 与路由容器，只把 HTTP 换成夹具；数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.items;
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};
const purchase: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: ['view'] },
  ],
};
const purchaseWithPrice: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: ['view'] },
    {
      resource: { type: 'composite', id: 'purchaseOrders' },
      actions: ['viewPrice'],
    },
  ],
};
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

const RELATIONS = {
  purchases: [
    { orderNo: 'PO-1', orderDate: '2026-01-02', qty: 2, amount: 20 },
  ],
  sales: [{ orderNo: 'SO-1', orderDate: '2026-01-03', qty: 3, amount: 22.5 }],
  stockTransactions: [{
    docNo: 'SD-1', at: '2026-11-30T08:00:00.000Z', qtyDelta: 2, balanceAfter: 5,
  }],
  boms: [{ docNo: 'BOM-1', version: 'A', isDefault: true, dailyOutput: 100 }],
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

async function renderAt(route: string, grants: AuthorizationSnapshot) {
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

const gets = (path: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === 'GET' && call.path === path);

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items/i1': () => ITEM,
    'GET items/i1/relations': () => RELATIONS,
    'GET units': () => page(),
    'GET item-categories': () => page(),
    'GET label-templates': () => ({
      items: [{
        id: 't1', name: 'Sample label template', widthMm: 100, heightMm: 50,
        fields: ['itemCode', 'itemName'], fontSize: 'medium', isDefault: true,
        createdAt: '2026-12-13T00:00:00.000Z', updatedAt: '2026-12-13T00:00:00.000Z',
      }],
    }),
  };
});

describe('R-019 复刻补齐 第 2 条：物品详情页签', () => {
  it('往来记录、出入库流水与 BOM 三个页签按段显示摘要', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', admin);
    expect((await screen.findAllByText(ITEM.name, {}, WAIT)).length).toBeGreaterThan(0);

    await user.click(await screen.findByRole('tab', { name: L.tabs.relations }, WAIT));
    expect(await screen.findByText('PO-1', {}, WAIT)).toBeVisible();
    expect(screen.getByText('SO-1')).toBeVisible();
    await waitFor(() => expect(gets('items/i1/relations')).toHaveLength(1), WAIT);

    await user.click(screen.getByRole('tab', { name: L.tabs.stockTransactions }));
    expect(await screen.findByText('SD-1', {}, WAIT)).toBeVisible();
    expect(screen.getByText('5')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: L.tabs.boms }));
    expect(await screen.findByText('BOM-1', {}, WAIT)).toBeVisible();
    expect(screen.getByText(L.boms.yes)).toBeVisible();
    // 三个页签共用一次摘要请求，切页签不重复拉。
    expect(gets('items/i1/relations')).toHaveLength(1);
  });

  it('打印标签页签打开弹窗并拉模板（R019-07 真实入口）', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', admin);
    expect((await screen.findAllByText(ITEM.name, {}, WAIT)).length).toBeGreaterThan(0);
    await user.click(await screen.findByRole('tab', { name: L.tabs.printLabel }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.printLabel.button }, WAIT));
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(dialog).toBeVisible();
    // 预览按默认模板渲染物料编号，证明模板与预览都到了。
    expect(await within(dialog).findByText(ITEM.code, {}, WAIT)).toBeVisible();
    expect(gets('label-templates')).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: enUS.labelPrint.previewAndPrint }))
      .toBeVisible();
  });

  it('只有 items.view 时，出入库流水显示无权查看且不发摘要请求', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', viewer);
    expect((await screen.findAllByText(ITEM.name, {}, WAIT)).length).toBeGreaterThan(0);

    await user.click(await screen.findByRole('tab', { name: L.tabs.relations }, WAIT));
    expect((await screen.findAllByText(L.relations.noPermission, {}, WAIT)).length).toBe(2);
    expect(gets('items/i1/relations')).toHaveLength(0);

    await user.click(screen.getByRole('tab', { name: L.tabs.stockTransactions }));
    expect(await screen.findByText(L.relations.noPermission, {}, WAIT)).toBeVisible();
    expect(gets('items/i1/relations')).toHaveLength(0);
  });

  it('采购角色只看到采购记录，金额在无 viewPrice 时不显示', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', purchase);
    expect((await screen.findAllByText(ITEM.name, {}, WAIT)).length).toBeGreaterThan(0);

    await user.click(await screen.findByRole('tab', { name: L.tabs.relations }, WAIT));
    expect(await screen.findByText('PO-1', {}, WAIT)).toBeVisible();
    expect(screen.getByText(L.relations.purchases)).toBeVisible();
    expect(screen.getByText(L.relations.noPermission)).toBeVisible();
    // 有订单读、没有 viewPrice：金额不画出来（服务端此时也回 null）。
    expect(screen.queryByText(/20\.00/u)).toBeNull();
    expect(screen.queryByText(/CN¥/u)).toBeNull();
    expect(gets('items/i1/relations')).toHaveLength(1);

    await user.click(screen.getByRole('tab', { name: L.tabs.stockTransactions }));
    expect(await screen.findByText(L.relations.noPermission, {}, WAIT)).toBeVisible();
    expect(gets('items/i1/relations')).toHaveLength(1);
  });

  it('采购角色持有 viewPrice 时显示采购金额', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', purchaseWithPrice);
    expect((await screen.findAllByText(ITEM.name, {}, WAIT)).length).toBeGreaterThan(0);
    await user.click(await screen.findByRole('tab', { name: L.tabs.relations }, WAIT));
    expect(await screen.findByText('PO-1', {}, WAIT)).toBeVisible();
    expect(await screen.findByText(/20\.00/u, {}, WAIT)).toBeVisible();
    // 没有销售读：销售段仍是无权查看。
    expect(screen.getByText(L.relations.noPermission)).toBeVisible();
  });
});
