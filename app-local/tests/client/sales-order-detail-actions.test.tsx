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
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';

import enUS from '../../client/locales/en-US.js';
import ExpenseNewPage from '../../client/pages/expenses/new.js';
import FinanceRequestNewPage from '../../client/pages/finance-requests/new.js';
import IncomeRecordNewPage from '../../client/pages/income-records/new.js';
import SaleInvoiceNewPage from '../../client/pages/sale-invoice-records/new.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import SalesReturnsNewPage from '../../client/pages/sales-returns/new.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-SAL-021 销售订单详情下游动作：开票 / 收款 / 支出 / 请款 / 退货。
 * 设计 R-022 第 5 条明确不实现第六项「采购」，也不做这三页签对应的生产 / 采购追踪。
 * 按钮按各自的建单动作显隐，点击跳到既有新建页并带订单参数；开票落库回链该订单。
 * 真实应用 hook 与路由，只把 HTTP 换成夹具；数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-30T08:00:00.000Z';
const ORDER_NO = 'XS-20261128-0001';
const CUSTOMER = { id: 'c1', code: 'CU001', name: 'Sample Customer', status: 'active' };
const ITEM = {
  id: 'i1', code: 'M1', name: 'Sample Material', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active',
};

const orderOf = (overrides: Record<string, unknown> = {}) => ({
  id: 'o1',
  orderNo: ORDER_NO,
  status: 'ordered',
  orderDate: '2026-11-28',
  remark: 'Sample remark',
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  customerId: CUSTOMER.id,
  customer: CUSTOMER,
  payableTotal: 120,
  receivedAmount: 0,
  invoicedAmount: 0,
  lines: [{
    id: 'l1', itemId: ITEM.id, qty: 5, shippedQty: 5, remainingQty: 5,
    price: 24, taxRate: 13,
  }],
  ...overrides,
});

const pageOf = (items: readonly unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const baseGrants: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view', 'viewPrice']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
  ],
};
/** 五个下游建单动作全开的会话；客户窄读用于新建页把客户 id 显示成名字。 */
const allActions: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    ...baseGrants.permissions,
    grant('saleInvoiceRecords', ['view', 'create']),
    grant('incomeRecords', ['view', 'create']),
    grant('expenses', ['view', 'create']),
    grant('financeRequests', ['view', 'create']),
    grant('salesReturns', ['view', 'create']),
    grant('receivableRecons', ['view']),
    grant('bizOptions', ['view']),
    grant('bizDict', ['view']),
  ],
};

let permissions: AuthorizationSnapshot;
let createdDocs: { path: string; body: Record<string, unknown> }[];
/** 默认夹具；个别用例可以临时换掉某个端点的回包，其余仍走这里。 */
const originalApi = (call: ApiCall): unknown => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'sales-orders/o1') return orderOf();
  if (call.path === 'items') return pageOf([ITEM]);
  if (call.path.startsWith('warehouses')) return pageOf([]);
  if (call.path === 'person-options') return pageOf([]);
  if (call.path === 'biz-dict/entries') {
    if (call.query?.dictType === 'income_type')
      return pageOf([{
        id: 'dict-it-01', dictType: 'income_type', code: 'IT-01', name: 'Sample income type',
        rate: null, isDefault: true, sort: 0,
      }]);
    return pageOf([]);
  }
  if (call.path.startsWith('reconciliation/partners')) return pageOf([CUSTOMER]);
  if (call.path === 'sales-returns/order-options') {
    return pageOf([{
      id: 'o1',
      orderNo: ORDER_NO,
      orderDate: '2026-11-28',
      warehouseId: 'w1',
      updatedAt: NOW,
      lines: [{
        sourceLineId: 'l1',
        itemId: ITEM.id,
        itemCode: ITEM.code,
        itemName: ITEM.name,
        unitCode: ITEM.unitCode,
        warehouseId: 'w1',
        batchNo: '',
        qty: 5,
        remainQty: 5,
        doneQty: 5,
        returnedQty: 0,
      }],
    }]);
  }
  if (call.method === 'POST' && (call.path === 'sale-invoice-records' || call.path === 'income-records')) {
    createdDocs.push({ path: call.path, body: { ...(call.json as Record<string, unknown>) } });
    return {
      id: 'd1', docNo: 'FP-20261201-0001', date: '2026-12-01', status: 'draft',
      customer: CUSTOMER, totalAmount: 88, remark: '', createdAt: NOW, updatedAt: NOW,
      lines: [],
    };
  }
  return new Response(null, { status: 404 });
};
const api = vi.fn((call: ApiCall) => originalApi(call));
const getSession = vi.fn(async () => ({ data: null }));

const callsOf = (path: string): ApiCall[] =>
  api.mock.calls.map(([call]) => call).filter((call) => call.path === path);

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/sales-orders/:salesOrderId'
          element={<SalesOrderDetailPage />}
        />
        <Route path='/sale-invoice-records/new' element={<SaleInvoiceNewPage />} />
        <Route path='/income-records/new' element={<IncomeRecordNewPage />} />
        <Route path='/expenses/new' element={<ExpenseNewPage />} />
        <Route path='/finance-requests/new' element={<FinanceRequestNewPage />} />
        <Route path='/sales-returns/new' element={<SalesReturnsNewPage />} />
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

const DETAIL_ACTIONS: readonly { name: string; href: string }[] = [
  {
    name: enUS.salesOrders.actions.invoice,
    href: '/sale-invoice-records/new?salesOrderId=o1&customerId=c1',
  },
  {
    name: enUS.salesOrders.actions.receive,
    href: '/income-records/new?salesOrderId=o1&customerId=c1',
  },
  // 支出的行已经有 sales_order_id 列：链接带订单与客户进新建页预填。
  {
    name: enUS.salesOrders.actions.expense,
    href: '/expenses/new?salesOrderId=o1&customerId=c1',
  },
  // 请款单自身没有来源订单列（设计门未裁决）：链接仍不带空参数。
  {
    name: enUS.salesOrders.actions.requestFunds,
    href: '/finance-requests/new',
  },
  {
    name: enUS.salesOrders.actions.returnDoc,
    href: '/sales-returns/new?sourceType=order&sourceId=o1',
  },
];

beforeEach(() => {
  api.mockClear();
  api.mockImplementation((call: ApiCall) => originalApi(call));
  getSession.mockClear();
  createdDocs = [];
});

describe('RS-SAL-021 销售订单详情下游动作', () => {
  it('动作栏出现五个按钮，各自链接到预填新建页；采购动作、导出与短信不出现', async () => {
    await renderAt('/sales-orders/o1', allActions);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    for (const action of DETAIL_ACTIONS) {
      const link = await screen.findByRole('button', { name: action.name }, WAIT);
      expect(link).toHaveAttribute('href', action.href);
    }
    // 设计 R-022:622 明确不做的第六项「采购」与采购侧的复制 / 检验；
    // 采购侧 R-021 已裁决不做的导出 / 短信，在这里同样不出现。
    expect(screen.queryByRole('button', { name: enUS.purchaseOrders.actions.copy })).toBeNull();
    expect(screen.queryByRole('button', { name: enUS.purchaseOrders.actions.inspect })).toBeNull();
    expect(screen.queryByText(/Export|导出/u)).toBeNull();
    expect(screen.queryByText(/SMS|短信/u)).toBeNull();
  });

  it('点开票进开票新建页，带出该订单与客户，保存后单据回链该订单', async () => {
    await renderAt('/sales-orders/o1', allActions);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.salesOrders.actions.invoice }, WAIT),
    );
    // 上游单据是只读输入框，预填后直接显示订单号。
    expect(await screen.findByDisplayValue(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    const customerBox = await screen.findByRole(
      'combobox', { name: enUS.reconciliation.customer }, WAIT,
    );
    await waitFor(() => expect(customerBox).toHaveTextContent(CUSTOMER.name), WAIT);
    await userEvent.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.invoiceAmount }, WAIT),
      '88',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.reconciliation.saveDraft }, WAIT),
    );
    await waitFor(() => expect(createdDocs).toHaveLength(1), WAIT);
    expect(createdDocs[0]?.path).toBe('sale-invoice-records');
    expect(createdDocs[0]?.body).toMatchObject({
      customerId: CUSTOMER.id,
      lines: [{ salesOrderId: 'o1', amount: 88 }],
    });
  });

  it('点收款进收款新建页，同样带出订单与客户并回链', async () => {
    await renderAt('/sales-orders/o1', allActions);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.salesOrders.actions.receive }, WAIT),
    );
    expect(await screen.findByDisplayValue(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    const customerBox = await screen.findByRole(
      'combobox', { name: enUS.reconciliation.customer }, WAIT,
    );
    await waitFor(() => expect(customerBox).toHaveTextContent(CUSTOMER.name), WAIT);
    // #1056 起收入类型是必填项：保存前按表单选择类型，既有断言不变。
    await userEvent.click(
      await screen.findByRole('combobox', { name: enUS.reconciliation.incomeType }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Sample income type' }, WAIT),
    );
    await userEvent.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.incomeAmount }, WAIT),
      '88',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.reconciliation.saveDraft }, WAIT),
    );
    await waitFor(() => expect(createdDocs).toHaveLength(1), WAIT);
    expect(createdDocs[0]?.path).toBe('income-records');
    expect(createdDocs[0]?.body).toMatchObject({
      incomeTypeCode: 'IT-01',
      customerId: CUSTOMER.id,
      lines: [{ salesOrderId: 'o1', amount: 88 }],
    });
  });

  it('从订单详情进收款新建页能打开，收入类型留空只在提交时提示必填', async () => {
    await renderAt('/sales-orders/o1', allActions);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.salesOrders.actions.receive }, WAIT),
    );
    const amount = await screen.findByRole(
      'textbox', { name: enUS.reconciliation.incomeAmount }, WAIT,
    );
    // 打开页面不拦：表单已渲染、不提前报收入类型必填。
    expect(amount).toBeVisible();
    expect(
      screen.queryByText(enUS.reconciliation.errors.incomeTypeRequired),
    ).not.toBeInTheDocument();
    await userEvent.type(amount, '88');
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.reconciliation.saveDraft }, WAIT),
    );
    // 留空提交时才提示必填，且不发建单请求。
    expect(
      await screen.findByText(enUS.reconciliation.errors.incomeTypeRequired, {}, WAIT),
    ).toBeVisible();
    expect(createdDocs).toHaveLength(0);
  });

  it('点退货进销售退货新建页，按来源订单带出单号与明细', async () => {
    await renderAt('/sales-orders/o1', allActions);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.salesOrders.actions.returnDoc }, WAIT),
    );
    // 来源栏是文字：预填后直接显示订单号；已发数量快照与尚可退数量各画一次。
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    expect(await screen.findAllByText('5', {}, WAIT)).toHaveLength(2);
    expect(screen.queryByDisplayValue('5')).toBeNull();
  });

  it('没有对应建单动作的会话看不到五个下游按钮', async () => {
    await renderAt('/sales-orders/o1', baseGrants);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    for (const action of DETAIL_ACTIONS) {
      expect(screen.queryByRole('button', { name: action.name })).toBeNull();
    }
    expect(callsOf('sale-invoice-records')).toHaveLength(0);
  });

  it('只开开票与收款建单动作时，支出 / 请款 / 退货三个按钮不出现', async () => {
    await renderAt('/sales-orders/o1', {
      unrestricted: false,
      permissions: [
        ...baseGrants.permissions,
        grant('saleInvoiceRecords', ['create']),
        grant('incomeRecords', ['create']),
      ],
    });
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    // 对照组：两个已授权按钮确实出现，下面的「不存在」才不是恒真。
    expect(
      await screen.findByRole('button', { name: enUS.salesOrders.actions.invoice }, WAIT),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: enUS.salesOrders.actions.receive }, WAIT),
    ).toBeInTheDocument();
    for (const name of [
      enUS.salesOrders.actions.expense,
      enUS.salesOrders.actions.requestFunds,
      enUS.salesOrders.actions.returnDoc,
    ]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});
