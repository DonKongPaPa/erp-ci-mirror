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
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { StockDocDetailPage } from '../../client/pages/stock-docs/detail.js';
import { STOCK_KINDS } from '../../client/pages/stock-docs/kind.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 库存明细页只对得出已读到的物料与仓库名字；目录超上限或查不到时，
 * 必须显示「未知物料/未知仓库」，不能把内部标识打到界面上。示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const UNKNOWN_ITEM_ID = '00000000-0000-4000-8000-000000000001';
const UNKNOWN_WAREHOUSE_ID = '00000000-0000-4000-8000-000000000002';
const at = '2026-11-27T10:30:00.000Z';
const keeper: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'inventory' },
      actions: ['stockView', 'warehouseView'],
    },
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};
const doc = {
  id: 'd1',
  docNo: 'RK-20261127-0001',
  docType: 'in',
  reason: 'other_in',
  status: 'draft',
  remark: '',
  sourceType: null,
  sourceId: null,
  createdById: 'u1',
  postedAt: null,
  postedById: null,
  createdAt: at,
  updatedAt: at,
  lines: [
    {
      id: 'l1',
      docId: 'd1',
      itemId: UNKNOWN_ITEM_ID,
      warehouseId: UNKNOWN_WAREHOUSE_ID,
      batchNo: 'B01',
      qty: 12,
    },
  ],
};
const item = {
  id: 'i1',
  code: 'M001',
  name: 'Sample Sheet Metal',
  spec: '1.5mm',
  itemType: 'material',
  categoryCode: 'RAW',
  unitCode: 'KG',
  status: 'active',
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
const pageOf = <T,>(rows: readonly T[], total: number) => ({
  items: [...rows],
  total,
  page: 1,
  pageSize: 100,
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

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname}</span>;
}

async function renderDetail(): Promise<{ readonly container: HTMLElement }> {
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route
          path='/inbound-orders/:docId'
          element={<StockDocDetailPage def={STOCK_KINDS.in} />}
        />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/inbound-orders/d1',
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
  ).then(async (view) => {
    // 前置条件：路由真的落在明细页，下面的「查不到」断言才有意义。
    expect(await screen.findByTestId('location', {}, WAIT)).toHaveTextContent(
      '/inbound-orders/d1',
    );
    return view;
  });
}

beforeEach(() => {
  sessionStorage.clear();
  permissions = keeper;
  api.mockClear();
  getSession.mockClear();
  // 物料目录 5000 条触顶、仓库目录只有一条：两处 id 都对不出名字。
  answer = (call: ApiCall): unknown => {
    if (call.method === 'GET' && call.path === 'stock-docs/d1') return doc;
    if (call.method === 'GET' && call.path === 'items')
      return pageOf([item], 5000);
    if (call.method === 'GET' && call.path === 'warehouses')
      return pageOf([warehouse], 1);
    return notFound();
  };
});

describe('库存明细页的标识回退', () => {
  it('物料查不到时显示「未知物料」，并且不出现物料 UUID', async () => {
    const view = await renderDetail();

    expect(
      await screen.findByText(enUS.stock.unknownItem, {}, WAIT),
    ).toBeVisible();
    // 只断言「未知物料」会假绿：实现仍同时打印 id 时那条断言照样过。
    expect(view.container.textContent).not.toContain(UNKNOWN_ITEM_ID);
  });

  it('仓库查不到时显示「未知仓库」，并且不出现仓库 UUID', async () => {
    const view = await renderDetail();

    expect(
      await screen.findByText(enUS.stock.unknownWarehouse, {}, WAIT),
    ).toBeVisible();
    expect(view.container.textContent).not.toContain(UNKNOWN_WAREHOUSE_ID);
  });

  it('目录被截断时在明细表格上方挂出提示', async () => {
    await renderDetail();

    expect(
      await screen.findByText(enUS.stock.lookupTruncated.items, {}, WAIT),
    ).toBeVisible();
  });
});
