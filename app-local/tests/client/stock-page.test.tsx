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
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import StockPage from '../../client/pages/stock/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-020 库存查询（《基座ERP前端设计》3.3）：现存量、流水两个标签，只读。
 * 行里只有物料与仓库的标识，页面另取两个列表来对名字（设计第六节第 2 条）。示例数据一律编造。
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
/** 有仓库读、没有 inventory.stockView：现存量与流水都不该去取。 */
const noStockView: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [permission('inventory', ['warehouseView'])],
};
const notFound = () => new Response(null, { status: 404 });

const at = '2026-11-27T10:30:00.000Z';
const item = {
  id: 'i1',
  code: 'M001',
  name: 'Sample Sheet Metal',
  spec: '1.5mm',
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
const balance = {
  itemId: 'i1',
  warehouseId: 'w1',
  batchNo: 'B01',
  qty: 1234.5,
};
const transaction = {
  id: 't1',
  docId: 'd1',
  docLineId: 'l1',
  docNo: 'RK-20261127-0001',
  itemId: 'i1',
  warehouseId: 'w1',
  batchNo: 'B01',
  qtyDelta: 120,
  balanceAfter: 1234.5,
  at,
  byUserId: 'u1',
};
const pageOf = <T,>(items: readonly T[]) => ({
  items: [...items],
  total: items.length,
  page: 1,
  pageSize: 20,
});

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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

describe('R-020 库存查询', () => {
  it('lists on-hand quantities with item and warehouse names resolved', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock/balances')
        return pageOf([balance]);
      if (call.method === 'GET' && call.path === 'items')
        return pageOf([item]);
      if (call.method === 'GET' && call.path === 'warehouses')
        return pageOf([warehouse]);
      return notFound();
    };
    await renderAt('/stock', keeper);

    expect(await screen.findByText('Sample Sheet Metal', {}, WAIT)).toBeVisible();
    for (const text of ['M001', '1.5mm', 'KG', 'Sample Warehouse', 'B01']) {
      expect(await screen.findByText(text, {}, WAIT)).toBeVisible();
    }
    expect(await screen.findByText('1,234.5', {}, WAIT)).toBeVisible();
    expect(gets('stock/balances').map((call) => call.query)).toEqual([
      { page: '1', pageSize: '20' },
    ]);
    // 只取第一页的物料与仓库来对名字，不下钻每一行。
    expect(gets('items').map((call) => call.query)).toEqual([
      { page: '1', pageSize: '100' },
    ]);
    expect(gets('warehouses').map((call) => call.query)).toEqual([
      { page: '1', pageSize: '100' },
    ]);
    // 只读：页头没有主按钮，行尾没有操作。
    expect(
      screen.queryByRole('button', { name: /^Actions for/ }),
    ).not.toBeInTheDocument();
  });

  it('switches to the ledger and links each entry back to its document', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock/transactions')
        return pageOf([transaction]);
      if (call.method === 'GET' && call.path === 'items')
        return pageOf([item]);
      if (call.method === 'GET' && call.path === 'warehouses')
        return pageOf([warehouse]);
      return notFound();
    };
    await renderAt('/stock', keeper);
    await screen.findByRole('tab', { name: 'On hand' }, WAIT);

    await userEvent.click(screen.getByRole('tab', { name: 'Ledger' }));

    expect(
      await screen.findByRole('link', { name: 'RK-20261127-0001' }, WAIT),
    ).toHaveAttribute('href', '/inbound-orders/d1');
    expect(
      await screen.findByText('Inbound order', {}, WAIT),
    ).toBeInTheDocument();
    // 收入为正、发出留空，结存是过账后的数量。
    expect(await screen.findByText('+120', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('1,234.5', {}, WAIT)).toBeVisible();
    expect(gets('stock/transactions').map((call) => call.query)).toEqual([
      { page: '1', pageSize: '20' },
    ]);
    // 点页签后地址栏、选中态、数据三者一起变（缺陷 D1：只有地址栏变过）。
    await waitFor(
      () =>
        expect(screen.getByTestId('location-search')).toHaveTextContent(
          'view=ledger',
        ),
      WAIT,
    );
  });

  it('switches to the stock detail tab: request, selected tab and URL all follow', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock/detail')
        return pageOf([]);
      if (call.method === 'GET' && call.path === 'items')
        return pageOf([item]);
      if (call.method === 'GET' && call.path === 'warehouses')
        return pageOf([warehouse]);
      if (call.method === 'GET' && call.path === 'item-categories')
        return { items: [] };
      return notFound();
    };
    await renderAt('/stock', keeper);
    await screen.findByRole('tab', { name: 'On hand' }, WAIT);

    await userEvent.click(screen.getByRole('tab', { name: 'Stock detail' }));

    expect(
      await screen.findByRole(
        'tab',
        { name: 'Stock detail', selected: true },
        WAIT,
      ),
    ).toBeVisible();
    await waitFor(
      () =>
        expect(screen.getByTestId('location-search')).toHaveTextContent(
          'view=detail',
        ),
      WAIT,
    );
    await waitFor(
      () => expect(gets('stock/detail').length).toBeGreaterThan(0),
      WAIT,
    );
  });

  it('narrows the ledger by warehouse from the expanded filter row', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock/transactions')
        return pageOf([transaction]);
      if (call.method === 'GET' && call.path === 'warehouses')
        return pageOf([warehouse]);
      return notFound();
    };
    await renderAt('/stock', keeper);
    await screen.findByRole('tab', { name: 'Ledger' }, WAIT);
    await userEvent.click(screen.getByRole('tab', { name: 'Ledger' }));

    await userEvent.click(
      await screen.findByRole('button', { name: 'Filters' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Warehouse' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT),
    );

    await waitFor(() =>
      expect(gets('stock/transactions').at(-1)?.query).toEqual({
        warehouseId: 'w1',
        page: '1',
        pageSize: '20',
      }),
    );
  });

  it('someone without inventory.stockView sends no request and sees no quantities', async () => {
    const { app } = await renderAt('/stock', noStockView);
    await act(async () => {
      await app.container.resolve(authorizationClientToken).snapshot();
    });

    expect(gets('stock/balances')).toEqual([]);
    expect(gets('stock/transactions')).toEqual([]);
    expect(screen.queryByText('B01')).not.toBeInTheDocument();
  });
});

/** SIMU-F01：现存量搜索框改了 URL 的 q，但列表没有按新 q 再取一次。 */
const answerBalances = (call: ApiCall): unknown => {
  if (call.method !== 'GET') return notFound();
  if (call.path === 'stock/balances')
    return pageOf(call.query?.q ? [] : [balance]);
  if (call.path === 'items') return pageOf([item]);
  if (call.path === 'warehouses') return pageOf([warehouse]);
  return notFound();
};

describe('SIMU-F01 现存量搜索刷新', () => {
  it('typing applies q after the debounce and refetches the list', async () => {
    answer = answerBalances;
    await renderAt('/stock', keeper);
    expect(await screen.findByText('M001', {}, WAIT)).toBeVisible();
    expect(gets('stock/balances').map((call) => call.query)).toEqual([
      { page: '1', pageSize: '20' },
    ]);

    await userEvent.type(
      screen.getByRole('searchbox', { name: enUS.stock.searchLabel }),
      'B02',
    );

    await waitFor(
      () =>
        expect(gets('stock/balances').at(-1)?.query).toEqual({
          q: 'B02',
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
    await waitFor(() =>
      expect(screen.queryByText('M001')).not.toBeInTheDocument(),
    );
  });

  it('clearing the box restores the full list', async () => {
    answer = answerBalances;
    await renderAt('/stock?q=B02', keeper);
    expect(
      await screen.findByText('No results', {}, WAIT),
    ).toBeVisible();
    expect(gets('stock/balances').at(-1)?.query).toMatchObject({ q: 'B02' });
    const box = screen.getByRole('searchbox', { name: enUS.stock.searchLabel });
    expect(box).toHaveValue('B02');

    await userEvent.clear(box);

    await waitFor(
      () =>
        expect(gets('stock/balances').at(-1)?.query).toEqual({
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
    expect(await screen.findByText('M001', {}, WAIT)).toBeVisible();
  });

  it('reads q from the URL on a direct open', async () => {
    answer = answerBalances;
    await renderAt('/stock?q=B02', keeper);

    expect(
      await screen.findByText('No results', {}, WAIT),
    ).toBeVisible();
    expect(gets('stock/balances').map((call) => call.query)).toEqual([
      { q: 'B02', page: '1', pageSize: '20' },
    ]);
  });

  it('does not search in the middle of an IME composition', async () => {
    answer = answerBalances;
    await renderAt('/stock', keeper);
    await screen.findByText('M001', {}, WAIT);
    const box = screen.getByRole('searchbox', { name: enUS.stock.searchLabel });

    fireEvent.compositionStart(box);
    fireEvent.change(box, { target: { value: 'B02' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(
      gets('stock/balances').some((call) => call.query?.q === 'B02'),
    ).toBe(false);

    fireEvent.compositionEnd(box);
    await waitFor(
      () =>
        expect(gets('stock/balances').at(-1)?.query).toEqual({
          q: 'B02',
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
  });
});

describe('r9 片 B：库存查询手机卡的数量列都带列名', () => {
  it('现存量与流水的数量、结存都带列名', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      answer = (call) => {
        if (call.method === 'GET' && call.path === 'stock/balances')
          return pageOf([balance]);
        if (call.method === 'GET' && call.path === 'stock/transactions')
          return pageOf([transaction]);
        if (call.method === 'GET' && call.path === 'items')
          return pageOf([item]);
        if (call.method === 'GET' && call.path === 'warehouses')
          return pageOf([warehouse]);
        return notFound();
      };
      const balancesView = await renderAt('/stock', keeper);
      expect(await screen.findByText('1,234.5', {}, WAIT)).toBeVisible();
      await waitFor(
        () => expect(
          document.querySelector('[data-slot="data-table-card-body"]'),
        ).not.toBeNull(),
        WAIT,
      );
      const balanceCard = document.querySelector(
        '[data-slot="data-table-card-body"]',
      ) as HTMLElement;
      expect(
        within(balanceCard).getByText(enUS.stock.columns.qty).parentElement,
      ).toHaveTextContent('1,234.5');
      balancesView.unmount();

      const ledgerView = await renderAt('/stock?view=ledger', keeper);
      expect(await screen.findByText('RK-20261127-0001', {}, WAIT)).toBeVisible();
      await waitFor(
        () => expect(
          document.querySelector('[data-slot="data-table-card-body"]'),
        ).not.toBeNull(),
        WAIT,
      );
      const ledgerCard = document.querySelector(
        '[data-slot="data-table-card-body"]',
      ) as HTMLElement;
      expect(
        within(ledgerCard).getByText(enUS.stock.columns.balance).parentElement,
      ).toHaveTextContent('1,234.5');
      ledgerView.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
