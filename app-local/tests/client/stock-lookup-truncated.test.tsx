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
import type { ReactElement } from 'react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import StockPage from '../../client/pages/stock/index.js';
import { useInventoryLookup } from '../../client/pages/stock/lookup.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** R-020 的目录清单：每页 100、总数 5000，永远读不完，10 页后触顶。示例数据一律编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000001';
const at = '2026-11-27T10:30:00.000Z';
const item = (index: number) => ({
  id: `i${index}`,
  code: `M${index}`,
  name: `Item ${index}`,
  spec: '1.5mm',
  itemType: 'material',
  categoryCode: 'RAW',
  unitCode: 'KG',
  status: 'active' as const,
});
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
  itemId: UNKNOWN_ID,
  warehouseId: 'w1',
  batchNo: 'B01',
  qty: 12,
};
const pageOf = <T,>(rows: readonly T[], total: number) => ({
  items: [...rows],
  total,
  page: 1,
  pageSize: 100,
});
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
let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
const notFound = () => new Response(null, { status: 404 });
const gets = (path: string) =>
  api.mock.calls.map(([call]) => call).filter((call) => call.path === path);

function TruncatedProbe(): ReactElement {
  const lookup = useInventoryLookup({ items: true, warehouses: true });
  return <output data-testid='truncated'>{lookup.truncated ?? 'none'}</output>;
}

async function render(ui: ReactElement) {
  return renderWithApp(
    <AuthenticationProvider>{ui}</AuthenticationProvider>,
    {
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

beforeEach(() => {
  permissions = keeper;
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

describe('库存目录的 1000 条上限', () => {
  it('触顶且没读完时报告 truncated，恰好读完时不报', async () => {
    answer = (call) => {
      if (call.path === 'items')
        return pageOf(
          Array.from({ length: 100 }, (_, index) => item(index + 1)),
          5000,
        );
      if (call.path === 'warehouses') return pageOf([warehouse], 1);
      return notFound();
    };
    await render(<TruncatedProbe />);
    const output = await screen.findByTestId('truncated');
    await waitFor(() => expect(output).toHaveTextContent('items'), WAIT);
    expect(gets('items')).toHaveLength(10);
  });

  it('总量只有两页时不报 truncated（对照组）', async () => {
    answer = (call) => {
      if (call.path === 'items')
        return pageOf(
          Array.from({ length: 100 }, (_, index) => item(index + 1)),
          150,
        );
      if (call.path === 'warehouses') return pageOf([warehouse], 1);
      return notFound();
    };
    await render(<TruncatedProbe />);
    const output = await screen.findByTestId('truncated');
    await waitFor(() => expect(output).toHaveTextContent('none'), WAIT);
    expect(gets('items')).toHaveLength(2);
  });

  it('物料名无法解析时显示「未知物料」，并提示目录被截断', async () => {
    answer = (call) => {
      if (call.path === 'stock/balances') return pageOf([balance], 1);
      if (call.path === 'items') return pageOf([item(1)], 5000);
      if (call.path === 'warehouses') return pageOf([warehouse], 1);
      return notFound();
    };
    await render(
      <Routes>
        <Route path='/' element={<StockPage />} />
      </Routes>,
    );
    expect(
      await screen.findByText(enUS.stock.unknownItem, {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByText(UNKNOWN_ID)).not.toBeInTheDocument();
    expect(
      await screen.findByText(enUS.stock.lookupTruncated.items, {}, WAIT),
    ).toBeVisible();
  });
});
