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
import { screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-022 补记：销售订单详情按 已发 / 退货 / 净发 / 未发 四个列名显示三个数与未发。
 * 夹具数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-12-22T08:00:00.000Z';
const ORDER = {
  id: 'o1',
  orderNo: 'XS-20261222-0001',
  status: 'shipped',
  orderDate: '2026-12-01',
  remark: '',
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU001', name: 'Sample Customer', status: 'active' },
  shippedQty: 10,
  returnedQty: 2,
  lines: [
    {
      id: 'l1',
      itemId: 'i1',
      qty: 10,
      shippedQty: 10,
      returnedQty: 2,
      remainingQty: 0,
      price: 24,
      taxRate: 13,
    },
  ],
};
const ITEM = {
  id: 'i1', code: 'M1', name: 'Sample Material', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active',
};
const pageOf = (items: readonly unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };

let permissions: AuthorizationSnapshot;
const api = vi.fn((call: ApiCall) => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'sales-orders/o1') return ORDER;
  if (call.path === 'items') return pageOf([ITEM]);
  if (call.path.startsWith('warehouses')) return pageOf([]);
  if (call.method === 'GET') return pageOf([]);
  return new Response(null, { status: 404 });
});
const getSession = vi.fn(async () => ({ data: null }));

async function renderDetail(): Promise<void> {
  await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/sales-orders/:salesOrderId' element={<SalesOrderDetailPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/sales-orders/o1',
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

function cellByHeader(row: HTMLElement, header: string): HTMLElement {
  const index = screen.getAllByRole('columnheader').findIndex(
    (one) => one.textContent?.trim() === header,
  );
  expect(index, `找不到表头「${header}」`).toBeGreaterThanOrEqual(0);
  return within(row).getAllByRole('cell')[index]!;
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  permissions = manager;
});

afterEach(() => vi.unstubAllGlobals());

describe('R-022 补记：销售订单详情三个数', () => {
  it('已发 10、退货 2、净发 8、未发 0 以带列名的列显示', async () => {
    await renderDetail();
    expect(await screen.findByText('XS-20261222-0001', {}, WAIT)).toBeVisible();

    const fields = enUS.orderDocs.fields;
    for (const header of [
      fields.shippedQty,
      fields.returnedQty,
      fields.netShippedQty,
      fields.unshippedQty,
    ]) {
      expect(screen.getByRole('columnheader', { name: header })).toBeVisible();
    }
    const row = await waitFor(() => {
      const found = screen.getAllByRole('row').find((candidate) =>
        candidate.textContent?.includes(ITEM.name));
      expect(found, '明细行应包含测试物料').toBeDefined();
      return found as HTMLElement;
    }, WAIT);
    expect(cellByHeader(row, fields.shippedQty)).toHaveTextContent('10');
    expect(cellByHeader(row, fields.returnedQty)).toHaveTextContent('2');
    expect(cellByHeader(row, fields.netShippedQty)).toHaveTextContent('8');
    expect(cellByHeader(row, fields.unshippedQty)).toHaveTextContent('0');
  });

  it('手机卡片上三个数与列名都在（列标记 card keep）', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await renderDetail();
    expect(await screen.findByText('XS-20261222-0001', {}, WAIT)).toBeVisible();
    const heading = await screen.findByRole('heading', {
      name: enUS.orderDocs.fields.lines,
    }, WAIT);
    const section = heading.closest('section')!;
    expect(within(section).getByText(enUS.orderDocs.fields.shippedQty)).toBeVisible();
    expect(within(section).getByText(enUS.orderDocs.fields.returnedQty)).toBeVisible();
    expect(within(section).getByText(enUS.orderDocs.fields.netShippedQty)).toBeVisible();
    expect(within(section).getByText(enUS.orderDocs.fields.unshippedQty)).toBeVisible();
    expect(section.textContent).toMatch(/Shipped\s*10\s*Returned\s*2\s*Net shipped\s*8\s*Not shipped\s*0/u);
  });
});
