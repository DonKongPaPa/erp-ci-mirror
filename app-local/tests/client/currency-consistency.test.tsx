import { apiClientToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AmountField } from '../../client/components/erp/amount-field.js';
import enUS from '../../client/locales/en-US.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';
import {
  formatAmount as formatOrderAmount,
  formatNumber,
} from '../../client/pages/orders/model.js';
import { formatCell } from '../../client/pages/reports/model.js';
import { formatAmount as formatStockAmount } from '../../client/pages/stock/format.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 全站金额一致性：钱带 ¥，数量/百分比不带 ¥，同一张表里不出现两种写法。
 * 真实的应用 hook 与路由容器，只把 HTTP 换成夹具；示例数据一律编造。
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
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const priced: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'salesOrders' }, actions: ['view', 'viewPrice'] },
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
    { resource: { type: 'composite', id: 'inventory' }, actions: ['warehouseView'] },
  ],
};

const listOrder = {
  id: 'so1',
  orderNo: 'XS-20261201-0001',
  orderDate: '2026-12-01',
  status: 'draft',
  remark: '',
  submittedAt: null,
  createdAt: '2026-12-01T02:00:00.000Z',
  updatedAt: '2026-12-01T02:00:00.000Z',
  warehouseId: null,
  projectCode: null,
  settlementCode: null,
  handlerUserId: null,
  totalQty: 2,
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU-1', name: 'Sample customer', status: 'active' },
  currencyCode: 'CNY',
  taxIncludedTotal: 22.6,
  payableTotal: 22.6,
  paidAmount: 0,
  receivedAmount: 12.34,
  invoicedAmount: 0,
  itemSummary: [],
};

const NOW = '2026-11-30T08:00:00.000Z';
const detailOrder = {
  id: 'o1',
  orderNo: 'XS-20261128-0001',
  status: 'ordered',
  orderDate: '2026-11-28',
  remark: '',
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU001', name: 'Sample Customer', status: 'active' },
  totalQty: 5,
  taxIncludedTotal: 1358.02,
  taxExcludedTotal: 1200,
  taxTotal: 158.02,
  payableTotal: 1358.02,
  lines: [
    { id: 'l1', itemId: 'i1', qty: 5, shippedQty: 0, remainingQty: 5, price: 24, taxRate: 13 },
  ],
};
const item = {
  id: 'i1',
  code: 'M1',
  name: 'Sample Material',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'PCS',
  status: 'active',
};

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/sales-orders' element={<SalesOrdersPage />} />
        <Route path='/sales-orders/:salesOrderId' element={<SalesOrderDetailPage />} />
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

/** 表头与单元格同序：按表头的可访问名取这一行的那一格。 */
function cellByHeader(row: HTMLElement, header: string): HTMLElement {
  const index = screen.getAllByRole('columnheader').findIndex(
    (one) => one.textContent?.trim() === header,
  );
  expect(index, `找不到表头「${header}」`).toBeGreaterThanOrEqual(0);
  const cell = within(row).getAllByRole('cell')[index];
  expect(cell, `找不到「${header}」这一格`).toBeDefined();
  return cell!;
}

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

describe('全站金额货币符号', () => {
  it('金额格式化器带 ¥，数量/百分比的格式化器不带', () => {
    expect(formatOrderAmount(1234.5, 'en-US')).toBe('¥1,234.50');
    expect(formatStockAmount(12.5, 'en-US')).toBe('¥12.50');
    expect(formatNumber(2, 'en-US')).toBe('2');
    expect(formatNumber(2, 'en-US')).not.toContain('¥');
  });

  it('金额输入框带 ¥ 提示，但输入值本身不带符号', () => {
    render(
      <AmountField
        id='amount'
        label='Amount'
        value='1234.5'
        onChange={() => undefined}
      />,
    );
    expect(screen.getByText('¥')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Amount' })).toHaveValue(
      '1,234.50',
    );
  });

  it('报表金额列带 ¥，数量/百分比/天数不带', () => {
    expect(formatCell(1234.5, 'number', 'en-US', true)).toBe('¥1,234.50');
    expect(formatCell(1234.5, 'number', 'en-US', false)).toBe('1,234.50');
    expect(formatCell(13, 'number', 'en-US', false)).toBe('13.00');
    expect(formatCell(8, 'number', 'en-US', false)).not.toContain('¥');
    expect(formatCell(null, 'number', 'en-US', true)).toBe('—');
  });

  it('订单列表的金额单元格与页脚合计都带 ¥，数量不带', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(listOrder);
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: 20, allTotal: 30, count: 1 };
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders', manager);
    expect(await screen.findByText('XS-20261201-0001', {}, WAIT)).toBeInTheDocument();

    const row = screen.getByRole('row', { name: /XS-20261201-0001/u });
    // 同一张表的四个金额列写法必须一致：没有一列漏掉 ¥。
    expect(within(row).getAllByText(/¥/u).length).toBeGreaterThanOrEqual(4);
    for (const header of [
      enUS.salesOrders.fields.taxIncludedTotal,
      enUS.salesOrders.fields.payableTotal,
      enUS.salesOrders.paidLabel,
      enUS.salesOrders.fields.invoicedAmount,
    ]) {
      expect(cellByHeader(row, header)).toHaveTextContent(/¥/u);
    }
    // 数量不能跟着带 ¥。
    expect(cellByHeader(row, enUS.orderDocs.fields.totalQty)).toHaveTextContent('2');
    expect(cellByHeader(row, enUS.orderDocs.fields.totalQty)).not.toHaveTextContent(/¥/u);

    const totals = screen.getByTestId('sales-order-totals');
    await waitForTotals(totals);
  });

  it('订单详情的金额与单价带 ¥，数量与税率不带', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'sales-orders/o1') return detailOrder;
      if (call.path === 'items') return page(item);
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders/o1', priced);
    expect(await screen.findByText('XS-20261128-0001', {}, WAIT)).toBeInTheDocument();

    // 合计已被 ¥ 词条包住：修完也不能变成 ¥¥。
    expect((await screen.findAllByText('¥1,358.02', {}, WAIT)).length)
      .toBeGreaterThanOrEqual(1);
    const line = screen.getByRole('row', { name: /M1/u });
    expect(cellByHeader(line, enUS.orderDocs.fields.price)).toHaveTextContent('¥24.00');
    expect(cellByHeader(line, enUS.orderDocs.fields.qty)).not.toHaveTextContent(/¥/u);
    expect(cellByHeader(line, enUS.orderDocs.fields.taxRate)).not.toHaveTextContent(/¥/u);
  });
});

async function waitForTotals(totals: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(within(totals).getByText('This page: ¥20.00')).toBeVisible();
    expect(within(totals).getByText('All matching orders: ¥30.00')).toBeVisible();
  }, WAIT);
}
