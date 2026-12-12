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
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes, useLocation } from 'react-router';

import enUS from '../../client/locales/en-US.js';
import ExpenseNewPage from '../../client/pages/expenses/new.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-SAL-021 销售订单详情「支出」下游动作：链接带客户与来源订单，
 * 新建页真消费这两个参数（订单填进首行、客户由订单窄读标签带出），且可改。
 * 开票 / 收款 / 退货三项不在本片范围，只做链接层的回归对照。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-30T08:00:00.000Z';
const ORDER_NO = 'XS-20261128-0001';
const OTHER_NO = 'XS-20261128-0002';
const CUSTOMER = { id: 'c1', code: 'CU001', name: 'Sample Customer', status: 'active' };
const OTHER_CUSTOMER = { id: 'c2', code: 'CU002', name: 'Other Customer', status: 'active' };

const saleOrder = (id: string, orderNo: string, customer: typeof CUSTOMER) => ({
  id,
  orderNo,
  orderDate: '2026-11-28',
  status: 'ordered',
  payableTotal: 120,
  receivedAmount: 0,
  invoicedAmount: 0,
  customer,
});
const pageOf = (items: readonly unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const allActions: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view', 'viewPrice']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('expenses', ['view', 'create']),
    grant('saleInvoiceRecords', ['create']),
    grant('incomeRecords', ['create']),
    grant('salesReturns', ['create']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};

let permissions: AuthorizationSnapshot;
let created: Record<string, unknown> | undefined;
const api = vi.fn((call: ApiCall): unknown => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'sales-orders/o1') return {
    id: 'o1',
    orderNo: ORDER_NO,
    status: 'ordered',
    orderDate: '2026-11-28',
    remark: '',
    submittedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    customerId: CUSTOMER.id,
    customer: CUSTOMER,
    payableTotal: 120,
    receivedAmount: 0,
    invoicedAmount: 0,
    lines: [],
  };
  if (call.path.startsWith('sales-orders/receivable'))
    return pageOf([
      saleOrder('o1', ORDER_NO, CUSTOMER),
      saleOrder('o2', OTHER_NO, OTHER_CUSTOMER),
    ]);
  if (call.path === 'items' || call.path.startsWith('warehouses'))
    return pageOf([]);
  if (call.path.startsWith('person-options')) return pageOf([]);
  if (call.path === 'biz-dict/entries') return pageOf([]);
  if (call.path.startsWith('expenses/supplier-options')) return pageOf([]);
  if (call.path === 'purchase-orders/payable') return pageOf([]);
  if (call.path.startsWith('payable-recons/options')) return pageOf([]);
  if (call.method === 'POST' && call.path === 'expenses') {
    created = { ...(call.json as Record<string, unknown>) };
    return {
      id: 'f1',
      docNo: 'EXP-TEST-1',
      expenseDate: '2026-11-30',
      status: 'draft',
      bindMode: 'sale_order',
      totalAmount: 50,
      remark: '',
      lines: [],
      files: [],
      createdAt: NOW,
      updatedAt: NOW,
    };
  }
  return new Response(null, { status: 404 });
});
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{`${location.pathname}${location.search}`}</span>;
}

async function renderAt(route: string) {
  permissions = allActions;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/sales-orders/:salesOrderId' element={<SalesOrderDetailPage />} />
        <Route path='/expenses/new' element={<ExpenseNewPage />} />
        <Route path='/expenses/:expenseId' element={<span>Saved</span>} />
        <Route path='/sale-invoice-records/new' element={<span>Invoice new</span>} />
        <Route path='/income-records/new' element={<span>Income new</span>} />
        <Route path='/sales-returns/new' element={<span>Return new</span>} />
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

beforeEach(() => {
  created = undefined;
  api.mockClear();
  getSession.mockClear();
});

describe('RS-SAL-021 支出预填客户与来源订单', () => {
  it('点支出进新建页，链接与落地 URL 都带 salesOrderId 和 customerId', async () => {
    await renderAt('/sales-orders/o1');
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    const link = await screen.findByRole(
      'button', { name: enUS.salesOrders.actions.expense }, WAIT,
    );
    expect(link).toHaveAttribute(
      'href', '/expenses/new?salesOrderId=o1&customerId=c1',
    );
    await userEvent.click(link);
    expect(await screen.findByTestId('location', {}, WAIT)).toHaveTextContent(
      '/expenses/new?salesOrderId=o1&customerId=c1',
    );
  });

  it('支出新建页消费参数：绑定方式为销售订单，首行带订单号并显示客户名', async () => {
    await renderAt('/expenses/new?salesOrderId=o1&customerId=c1');
    // findByRole 本身就是等待与断言：不额外对刚取到的节点做 toBeInTheDocument，
    // 异步 re-render 会把旧节点换掉，那样判的是节点身份而不是页面行为。
    await screen.findByRole('heading', { name: enUS.expenses.newTitle }, WAIT);
    const bindBox = await screen.findByRole(
      'combobox', { name: enUS.finance.bindMode }, WAIT,
    );
    await waitFor(() => expect(bindBox).toHaveTextContent(enUS.finance.bindSalesOrder), WAIT);
    const orderBox = await screen.findByRole(
      'combobox', { name: enUS.finance.bindSalesOrder }, WAIT,
    );
    // 选项异步取回后才换成「单号 · 客户名」：等到客户名出现，不是查一下就算。
    await waitFor(() => {
      expect(orderBox).toHaveTextContent(ORDER_NO);
      expect(orderBox).toHaveTextContent(CUSTOMER.name);
    }, WAIT);

    await userEvent.type(
      await screen.findByRole('textbox', { name: enUS.finance.expenseAmount }, WAIT),
      '50',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.finance.saveDraft }, WAIT),
    );
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      bindMode: 'sale_order',
      lines: [{ salesOrderId: 'o1', amount: 50 }],
    });
  });

  it('预填的订单不是锁定的：可以改成另一张销售订单', async () => {
    await renderAt('/expenses/new?salesOrderId=o1&customerId=c1');
    const orderBox = await screen.findByRole(
      'combobox', { name: enUS.finance.bindSalesOrder }, WAIT,
    );
    await waitFor(() => expect(orderBox).toHaveTextContent(CUSTOMER.name), WAIT);
    await userEvent.click(orderBox);
    await userEvent.click(
      await screen.findByRole('option', { name: `${OTHER_NO} · ${OTHER_CUSTOMER.name}` }, WAIT),
    );
    await waitFor(() => expect(orderBox).toHaveTextContent(OTHER_CUSTOMER.name), WAIT);
    await userEvent.type(
      await screen.findByRole('textbox', { name: enUS.finance.expenseAmount }, WAIT),
      '50',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.finance.saveDraft }, WAIT),
    );
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      bindMode: 'sale_order',
      lines: [{ salesOrderId: 'o2', amount: 50 }],
    });
  });

  it('回归：开票 / 收款 / 退货三项链接参数不变', async () => {
    await renderAt('/sales-orders/o1');
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    const expected: readonly [string, string][] = [
      [enUS.salesOrders.actions.invoice, '/sale-invoice-records/new?salesOrderId=o1&customerId=c1'],
      [enUS.salesOrders.actions.receive, '/income-records/new?salesOrderId=o1&customerId=c1'],
      [enUS.salesOrders.actions.returnDoc, '/sales-returns/new?sourceType=order&sourceId=o1'],
    ];
    for (const [name, href] of expected) {
      expect(await screen.findByRole('button', { name }, WAIT)).toHaveAttribute('href', href);
    }
  });
});
