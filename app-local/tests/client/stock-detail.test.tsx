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
import { act, screen, waitFor } from '@testing-library/react';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import StockPage from '../../client/pages/stock/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-020 复刻补齐第二批：`/stock` 的第三个标签「库存明细查询」。
 * 行里自带物品摘要与仓库名；按关键词、仓库、类目筛选写进地址栏；1280 以下各仓库收进展开行，1280 起各仓库单独成列。
 * 示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const permission = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const keeper: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    permission('inventory', ['stockView', 'warehouseView']),
    permission('items', ['view']),
  ],
};
const noStockView: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [permission('inventory', ['warehouseView']), permission('items', ['view'])],
};
const notFound = () => new Response(null, { status: 404 });

const at = '2026-11-27T10:30:00.000Z';
const warehouse = {
  id: 'w1', code: 'WH01', name: 'Sample Warehouse', status: 'active', note: '', createdAt: at, updatedAt: at,
};
const secondWarehouse = { ...warehouse, id: 'w2', code: 'WH02', name: 'Second Warehouse' };
const category = { id: 'c1', code: 'RAW', name: 'Raw material', parentId: null, sort: 0, status: 'active', createdAt: at, updatedAt: at };
const item = {
  id: 'i1', code: 'M001', name: 'Sample Sheet Metal', spec: '1.5mm',
  unitCode: 'KG', barcode: null, categoryCode: 'RAW',
};
const row = {
  item,
  qty: 42,
  salesOccupiedQty: 10,
  productionOccupiedQty: 0,
  availableQty: 32,
  purchaseInTransitQty: 25,
  productionQty: 0,
  projectedAvailableQty: 57,
  basePurchasePrice: 12.5,
  baseSalesPrice: 20,
  referenceAmount: 525,
  byWarehouse: [
    { warehouse: { id: 'w1', name: 'Sample Warehouse' }, qty: 30 },
    { warehouse: { id: 'w2', name: 'Second Warehouse' }, qty: 12 },
  ],
};
const shortRow = {
  item: { ...item, id: 'i2', code: 'M002', name: 'Short Item' },
  qty: 3,
  salesOccupiedQty: 10,
  productionOccupiedQty: 0,
  availableQty: -7,
  purchaseInTransitQty: 0,
  productionQty: 0,
  projectedAvailableQty: -7,
  byWarehouse: [{ warehouse: { id: 'w1', name: 'Sample Warehouse' }, qty: 3 }],
};
const pageOf = <T,>(items: readonly T[]) => ({ items: [...items], total: items.length, page: 1, pageSize: 20 });

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

/** 地址栏的探针：筛选要写进 URL，从路由里读出来断言。 */
function LocationProbe(): null {
  const location = useLocation();
  return <output data-testid='location'>{location.search}</output> as never;
}

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/stock'
          element={
            <>
              <StockPage />
              <LocationProbe />
            </>
          }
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

/** 假想的视口宽度：宽屏用 1847，窄屏用 1280（各仓库单独成列的下限之外）。 */
const VIEWPORT = { wide: 1847, narrow: 1279 } as const;

/** jsdom 没有 matchMedia；给一份按查询串里的像素值与假想视口宽度如实回答的替身。 */
function stubMatchMedia(viewport: number): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => {
      const min = /min-width:\s*(\d+)px/u.exec(query);
      const max = /max-width:\s*(\d+)px/u.exec(query);
      const matches = min !== null
        ? viewport >= Number(min[1])
        : max !== null
          ? viewport <= Number(max[1])
          : false;
      return { matches, addEventListener: () => {}, removeEventListener: () => {} };
    },
  });
}

const commonAnswer = (call: ApiCall): unknown => {
  if (call.method !== 'GET') return notFound();
  if (call.path === 'warehouses') return pageOf([warehouse, secondWarehouse]);
  if (call.path === 'item-categories') return pageOf([category]);
  if (call.path === 'items') return pageOf([{ ...item, itemType: 'material', status: 'active', legacyCode: null, note: null, createdById: 'u1', createdAt: at, updatedAt: at }]);
  return notFound();
};

async function openDetailTab(): Promise<void> {
  await userEvent.click(await screen.findByRole('tab', { name: 'Stock detail' }, WAIT));
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

afterEach(() => {
  delete (window as unknown as { matchMedia?: unknown }).matchMedia;
});

describe('R-020 库存明细查询', () => {
  it('is the third tab and lists quantities, prices and per-warehouse stock with names', async () => {
    stubMatchMedia(VIEWPORT.narrow);
    answer = (call) => call.path === 'stock/detail' ? pageOf([row]) : commonAnswer(call);
    await renderAt('/stock', keeper);
    await openDetailTab();

    expect(await screen.findByText('Sample Sheet Metal', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('M001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('Reference amount', {}, WAIT)).toBeVisible();
    for (const [header, value] of [
      ['On hand', '42'], ['Sales occupied', '10'], ['Available', '32'],
      ['Purchase in transit', '25'], ['Projected available', '57'], ['Reference amount', '¥525.00'],
    ] as const) {
      expect(await screen.findByRole('columnheader', { name: header }, WAIT)).toBeVisible();
      expect(await screen.findByText(value, {}, WAIT)).toBeVisible();
    }
    expect(screen.getByText('Reference amount').closest('span')?.getAttribute('title')).toBe(
      enUS.stock.referenceAmountNote,
    );
    // 1280 以下：各仓库收进展开行，默认收起；按钮展开后仓名与数量出现在展开行里。
    expect(await screen.findByRole('columnheader', { name: 'Warehouses' }, WAIT)).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: 'Second Warehouse' })).not.toBeInTheDocument();
    expect(screen.queryByText('Second Warehouse')).not.toBeInTheDocument();
    const expander = screen.getByRole('button', { name: 'Warehouses M001' });
    expect(expander).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(expander);
    expect(await screen.findByText('Second Warehouse')).toBeVisible();
    expect(screen.getByText('Sample Warehouse')).toBeVisible();
    expect(screen.getByText('12')).toBeVisible();
    expect(screen.getByText('30')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Warehouses M001' })).toHaveAttribute('aria-expanded', 'true');
    expect(gets('stock/detail').map((call) => call.query)).toEqual([{ page: '1', pageSize: '20' }]);
    // 只读：行尾没有操作。
    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
  });

  it('hides the three price columns when the session has no price action, and marks a shortage in red', async () => {
    const { referenceAmount: _r, basePurchasePrice: _p, baseSalesPrice: _s, ...unpriced } = row;
    answer = (call) => call.path === 'stock/detail' ? pageOf([unpriced, shortRow]) : commonAnswer(call);
    await renderAt('/stock', keeper);
    await openDetailTab();

    expect(await screen.findByText('Short Item', {}, WAIT)).toBeVisible();
    for (const header of ['Reference amount', 'Base purchase price', 'Base sales price']) {
      expect(screen.queryByRole('columnheader', { name: header })).not.toBeInTheDocument();
    }
    // 可用与预计可用都是 −7：两处都标红。
    const shortages = screen.getAllByText('-7').map((node) => node.closest('span'));
    expect(shortages).toHaveLength(2);
    for (const shortage of shortages) expect(shortage).toHaveClass('text-destructive');
    expect(screen.getByText('32').closest('span')).not.toHaveClass('text-destructive');
  });

  it('from 1280 each warehouse is its own column', async () => {
    stubMatchMedia(VIEWPORT.wide);
    answer = (call) => call.path === 'stock/detail' ? pageOf([row]) : commonAnswer(call);
    await renderAt('/stock', keeper);
    await openDetailTab();

    expect(await screen.findByRole('columnheader', { name: 'Second Warehouse' }, WAIT)).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Sample Warehouse' })).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: 'Warehouses' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Warehouses / })).not.toBeInTheDocument();
  });

  it('writes search and filters to the address bar and sends them to the endpoint', async () => {
    answer = (call) => call.path === 'stock/detail' ? pageOf([row]) : commonAnswer(call);
    await renderAt('/stock', keeper);
    await openDetailTab();
    await screen.findByText('M001', {}, WAIT);

    await userEvent.type(
      screen.getByRole('searchbox', { name: enUS.stock.detailSearchLabel }),
      'M001',
    );
    await waitFor(() =>
      expect(gets('stock/detail').at(-1)?.query).toEqual({ q: 'M001', page: '1', pageSize: '20' }), WAIT,
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Warehouse' }, WAIT));
    await userEvent.click(await screen.findByRole('option', { name: 'Second Warehouse' }, WAIT));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Category' }, WAIT));
    await userEvent.click(await screen.findByRole('option', { name: 'RAW Raw material' }, WAIT));

    await waitFor(() =>
      expect(gets('stock/detail').at(-1)?.query).toEqual({
        q: 'M001', categoryId: 'c1', warehouseId: 'w2', page: '1', pageSize: '20',
      }), WAIT,
    );
    await waitFor(() => {
      const search = new URLSearchParams(screen.getByTestId('location').textContent ?? '');
      expect(Object.fromEntries(search)).toEqual({ view: 'detail', q: 'M001', categoryId: 'c1', warehouseId: 'w2' });
    }, WAIT);
  });

  it('reopens on the detail tab with its filters from a direct link', async () => {
    answer = (call) => call.path === 'stock/detail' ? pageOf([row]) : commonAnswer(call);
    await renderAt('/stock?view=detail&warehouseId=w2&q=M001', keeper);

    expect(await screen.findByText('M001', {}, WAIT)).toBeVisible();
    expect(gets('stock/detail').map((call) => call.query)).toEqual([
      { q: 'M001', warehouseId: 'w2', page: '1', pageSize: '20' },
    ]);
    expect(screen.getByRole('tab', { name: 'Stock detail' }).getAttribute('aria-selected')).toBe('true');
    // 现存量与流水在库存明细这个标签下不发请求。
    expect(gets('stock/balances')).toEqual([]);
    expect(gets('stock/transactions')).toEqual([]);
  });

  it('someone without inventory.stockView sends no request and sees no quantities', async () => {
    stubMatchMedia(VIEWPORT.wide);
    answer = (call) => call.path === 'stock/detail' ? pageOf([row]) : commonAnswer(call);
    const { app } = await renderAt('/stock?view=detail', noStockView);
    await act(async () => {
      await app.container.resolve(authorizationClientToken).snapshot();
    });

    expect(gets('stock/detail')).toEqual([]);
    expect(screen.queryByText('M001')).not.toBeInTheDocument();
  });
});
