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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, Link } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-022 复刻补齐第 4 条：销售订单列表的新列、六个筛选与页脚合计。
 * 真实的应用 hook 与路由容器，只把 HTTP 换成夹具；示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'salesOrders' }, actions: ['view'] },
    { resource: { type: 'page', id: 'salesOrders' }, actions: ['access'] },
  ],
};

const copy = { salesOrders: enUS.salesOrders };

const order = (overrides: Record<string, unknown> = {}) => ({
  id: 'so1',
  orderNo: 'XS-20261201-0001',
  orderDate: '2026-12-01',
  status: 'draft',
  remark: 'Sample remark',
  submittedAt: null,
  createdAt: '2026-12-01T02:00:00.000Z',
  updatedAt: '2026-12-01T02:00:00.000Z',
  sourceSystem: null,
  sourceKey: null,
  warehouseId: null,
  contactName: null,
  contactPhone: null,
  deliveryAddress: null,
  settlementCode: null,
  projectCode: null,
  handlerUserId: null,
  // handler 只在详情回；列表行的夹具照契约不带这个键（R-022 返工）。
  totalQty: 2,
  shippedQty: 10,
  returnedQty: 2,
  latestDeliveryDate: null,
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU-1', name: 'Sample customer', status: 'active' },
  customerOrderNo: null,
  quotationId: null,
  currencyCode: 'CNY',
  receiptStatus: 'none',
  invoiceStatus: 'none',
  taxIncludedTotal: 22.6,
  payableTotal: 22.6,
  paidAmount: 0,
  invoicedAmount: 0,
  discountAmount: 0,
  taxExcludedTotal: 20,
  taxTotal: 2.6,
  receivedAmount: 0,
  itemSummary: [
    { code: 'ITEM-1', name: 'Sample item', spec: null, unitCode: 'PCS' },
  ],
  ...overrides,
});

const page = (...items: Record<string, unknown>[]) => ({
  items,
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

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/sales-orders' element={<SalesOrdersPage />}>
          <Route path='new' element={<ChildPage />} />
          <Route path=':id' element={<ChildPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: { ...enUS, ...copy } },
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

/** 子路由占位：列表被新建页或详情页盖住时用它验证合计的暂停与返回重取。 */
function ChildPage() {
  return (
    <div data-testid='child-page'>
      <Link to='/sales-orders'>Back to list</Link>
    </div>
  );
}

const calls = (method: string) =>
  api.mock.calls.map(([call]) => call).filter((call) => call.method === method);
const summaryCalls = () =>
  calls('GET').filter((call) => call.path === 'sales-orders/summary');
const notFound = () => new Response(null, { status: 404 });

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

/** jsdom 没有布局：按查询串回答断点，手机认 max-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

describe('R-022 第 4 条：销售订单列表复刻列与合计', () => {
  it('renders the customer, amounts, currency and the page / all totals for a priced session', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(order());
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: 20, allTotal: 30, count: 1 };
      if (call.method === 'GET')
        return page();
      return notFound();
    };
    await renderAt('/sales-orders', manager);

    expect(await screen.findByText('XS-20261201-0001', {}, WAIT)).toBeInTheDocument();
    expect(screen.getByText('Sample customer')).toBeInTheDocument();
    expect(screen.getByText('CU-1')).toBeInTheDocument();
    // 七个新列里有六个是表头；物品概况是既有的列。
    for (const header of [
      copy.salesOrders.fields.customer,
      copy.salesOrders.fields.taxIncludedTotal,
      copy.salesOrders.fields.payableTotal,
      copy.salesOrders.paidLabel,
      copy.salesOrders.fields.invoicedAmount,
      copy.salesOrders.fields.currencyCode,
      enUS.orderDocs.fields.shippedQty,
      enUS.orderDocs.fields.returnedQty,
      enUS.orderDocs.fields.netShippedQty,
    ]) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    }
    const progressRow = screen.getByRole('row', { name: /XS-20261201-0001/u });
    for (const [header, value] of [
      [enUS.orderDocs.fields.shippedQty, '10'],
      [enUS.orderDocs.fields.returnedQty, '2'],
      [enUS.orderDocs.fields.netShippedQty, '8'],
    ] as const) {
      expect(cellByHeader(progressRow, header)).toHaveTextContent(value);
    }
    expect(screen.getByText('CNY')).toBeInTheDocument();
    // 两个合计用不同的假数：pageTotal 20 与 allTotal 30 接错位置也要红。
    await waitFor(() => {
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥20.00')).toBeVisible();
      expect(within(totals).getByText('All matching orders: ¥30.00')).toBeVisible();
    }, WAIT);
    const summary = calls('GET').find((call) => call.path === 'sales-orders/summary');
    expect(summary).toBeDefined();
  });

  it('已收款列读销售侧回写的 receivedAmount，不是采购侧的 paidAmount', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') {
        return page(order({
          paidAmount: 3,
          receivedAmount: 88.5,
          invoicedAmount: 0,
        }));
      }
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders', manager);
    expect(await screen.findByText('XS-20261201-0001', {}, WAIT)).toBeInTheDocument();
    // 表头用详情页同一个词条（salesOrders.paidLabel）。
    expect(screen.getByRole('columnheader', {
      name: copy.salesOrders.paidLabel,
    })).toBeVisible();
    expect(screen.queryByRole('columnheader', {
      name: copy.salesOrders.fields.paidAmount,
    })).not.toBeInTheDocument();
    const row = screen.getByRole('row', { name: /XS-20261201-0001/u });
    const cell = cellByHeader(row, copy.salesOrders.paidLabel);
    expect(cell).toHaveTextContent('¥88.50');
    expect(cell).not.toHaveTextContent('¥3.00');
  });

  it('hides every money column and the totals line from a session without viewPrice', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(order({
        taxIncludedTotal: undefined,
        payableTotal: undefined,
        paidAmount: undefined,
        receivedAmount: undefined,
        invoicedAmount: undefined,
      }));
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders', viewOnly);
    expect(await screen.findByText('XS-20261201-0001', {}, WAIT)).toBeInTheDocument();
    expect(screen.getByText('Sample customer')).toBeInTheDocument();
    expect(screen.getByText('CNY')).toBeInTheDocument();
    for (const header of [
      copy.salesOrders.fields.taxIncludedTotal,
      copy.salesOrders.fields.payableTotal,
      copy.salesOrders.paidLabel,
      copy.salesOrders.fields.invoicedAmount,
    ]) {
      expect(screen.queryByRole('columnheader', { name: header })).not.toBeInTheDocument();
    }
    expect(screen.queryByTestId('sales-order-totals')).not.toBeInTheDocument();
    expect(calls('GET').some((call) => call.path === 'sales-orders/summary')).toBe(false);
  });

  it('restores stacked filters from the URL and sends the same filters to list and summary', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(order());
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: 22.6, allTotal: 22.6, count: 1 };
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt(
      '/sales-orders?receiptStatus=done&invoiceStatus=partial&itemId=i1&currencyCode=CNY&settlementCode=SET&handlerUserId=u1',
      manager,
    );
    await screen.findByText('XS-20261201-0001', {}, WAIT);
    const listCall = calls('GET').find((call) => call.path === 'sales-orders');
    expect(listCall?.query).toMatchObject({
      receiptStatus: 'done',
      invoiceStatus: 'partial',
      itemId: 'i1',
      currencyCode: 'CNY',
      settlementCode: 'SET',
      handlerUserId: 'u1',
      page: '1',
    });
    const summaryCall = calls('GET').find((call) => call.path === 'sales-orders/summary');
    expect(summaryCall?.query).toMatchObject({
      receiptStatus: 'done',
      invoiceStatus: 'partial',
      itemId: 'i1',
      currencyCode: 'CNY',
      settlementCode: 'SET',
      handlerUserId: 'u1',
    });
    // 有筛选生效时筛选面板默认展开，当前值看得见。
    expect(screen.getByRole('combobox', {
      name: copy.salesOrders.filters.receiptStatus,
    })).toHaveTextContent(copy.salesOrders.receiptStatus.done);
  });

  it('applies a filter from the panel to the URL and resets the page', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(order());
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: 22.6, allTotal: 22.6, count: 1 };
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders?page=2', manager);
    await screen.findByText('XS-20261201-0001', {}, WAIT);
    await userEvent.click(
      await screen.findByRole('button', { name: /filter/i }, WAIT),
    );
    const receipt = await screen.findByRole('combobox', {
      name: copy.salesOrders.filters.receiptStatus,
    }, WAIT);
    await userEvent.click(receipt);
    await userEvent.click(
      await screen.findByRole('option', {
        name: copy.salesOrders.receiptStatus.done,
      }, WAIT),
    );
    await waitFor(() => {
      const last = calls('GET')
        .filter((call) => call.path === 'sales-orders')
        .at(-1);
      expect(last?.query).toMatchObject({ receiptStatus: 'done', page: '1' });
    }, WAIT);
  });

  it('restores the salesperson name from the URL without enumerating people', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(order());
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: 22.6, allTotal: 22.6, count: 1 };
      if (call.method === 'GET' && call.path === 'person-options')
        return {
          items: [{
            userId: 'u1',
            name: 'Sample Handler',
            departmentId: null,
            departmentName: null,
          }],
          total: 1,
          page: 1,
          pageSize: 20,
        };
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders?handlerUserId=u1', manager);
    await screen.findByText('XS-20261201-0001', {}, WAIT);
    const picker = await screen.findByRole(
      'combobox',
      { name: copy.salesOrders.filters.handler },
      WAIT,
    );
    await waitFor(() => expect(picker).toHaveTextContent('Sample Handler'), WAIT);
    expect(picker).not.toHaveTextContent('u1');
    // 回显用显式 userId 取一次；不带 q、也不带 userId 的枚举一条都不能有。
    const personCalls = calls('GET').filter(
      (call) => call.path === 'person-options',
    );
    expect(personCalls.length).toBeGreaterThan(0);
    // D1：回显请求的 pageSize 必须与端点上限一致（20），不能落回默认的 100。
    expect(
      personCalls.every((call) => call.query.pageSize === '20'),
    ).toBe(true);
    expect(
      personCalls.every((call) => String(call.query?.userId ?? '') !== ''),
    ).toBe(true);
    expect(personCalls.every((call) => String(call.query?.q ?? '') === '')).toBe(
      true,
    );
  });

  it('手机卡片：单号 + 状态 + 客户与优惠后金额，其余列不上卡', async () => {
    viewport(375);
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders')
        return page(order());
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders', manager);

    // 先等到真实记录（不是骨架卡），再做卡片断言。
    const title = await screen.findByRole(
      'link',
      { name: 'XS-20261201-0001' },
      WAIT,
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const card = title.closest('li')!;
    expect(title).toHaveAttribute('href', '/sales-orders/so1');
    expect(within(card).getByText('Draft')).toBeVisible();
    expect(within(card).getByText('Customer')).toBeVisible();
    expect(within(card).getByText('Sample customer')).toBeVisible();
    expect(within(card).getByText('Post-discount total')).toBeVisible();
    expect(within(card).getByText('¥22.60')).toBeVisible();
    expect(within(card).getByText('Shipping progress')).toBeVisible();
    expect(within(card).getByText('Shipped 10')).toBeVisible();
    expect(within(card).getByText('Returned 2')).toBeVisible();
    expect(within(card).getByText('Net shipped 8')).toBeVisible();
    expect(within(card).getAllByRole('term')).toHaveLength(3);
    expect(within(card).getByRole('button', {
      name: 'Actions for XS-20261201-0001',
    })).toBeVisible();
    // 规则 43：不重复所有列 —— 单据日期、物料、备注、币种与优惠前金额留在表格与详情。
    for (const hidden of [
      'Order date',
      '2026-12-01',
      'Items',
      'Sample item',
      'Sample remark',
      'Currency',
      'CNY',
      'Pre-discount total',
    ]) {
      expect(within(card).queryByText(hidden)).toBeNull();
    }
  });

  it('页脚合计：列表被盖住时暂停，回到列表后重取', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(order());
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: 40, allTotal: 40, count: 1 };
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders/new', manager);

    expect(await screen.findByTestId('child-page', {}, WAIT)).toBeInTheDocument();
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(([call]) => call.path === 'authorization/permissions'),
        ).toBe(true),
      WAIT,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      summaryCalls(),
      '被新建页盖住时不再取页脚合计',
    ).toHaveLength(0);

    await userEvent.click(screen.getByRole('link', { name: 'Back to list' }));
    await waitFor(() => {
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥40.00')).toBeVisible();
    }, WAIT);
    expect(summaryCalls().length).toBeGreaterThan(0);
  });

  it('页脚合计：新建返回列表后重取并更新', async () => {
    let total = 20;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(order());
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: total, allTotal: total, count: 1 };
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders', manager);
    await screen.findByText('XS-20261201-0001', {}, WAIT);
    await waitFor(() => {
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥20.00')).toBeVisible();
    }, WAIT);
    const before = summaryCalls().length;
    expect(before).toBeGreaterThan(0);

    total = 40;
    await userEvent.click(
      await screen.findByRole('button', { name: copy.salesOrders.newTitle }, WAIT),
    );
    expect(await screen.findByTestId('child-page', {}, WAIT)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Back to list' }));
    await waitFor(() => {
      expect(summaryCalls().length).toBeGreaterThan(before);
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥40.00')).toBeVisible();
    }, WAIT);
  });

  it('页脚合计：行内取消后与列表一起重取', async () => {
    let total = 20;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(order());
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: total, allTotal: total, count: 1 };
      if (call.method === 'POST' && call.path === 'sales-orders/so1/cancel')
        return order({ status: 'cancelled' });
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders', manager);
    await screen.findByText('XS-20261201-0001', {}, WAIT);
    await waitFor(() => {
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥20.00')).toBeVisible();
    }, WAIT);
    const before = summaryCalls().length;

    total = 40;
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Actions for XS-20261201-0001',
      }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Cancel order' }, WAIT),
    );
    const confirm = await screen.findByRole('alertdialog', {}, WAIT);
    await userEvent.click(
      within(confirm).getByRole('button', { name: 'Cancel order' }),
    );
    await waitFor(() => {
      expect(summaryCalls().length).toBeGreaterThan(before);
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥40.00')).toBeVisible();
    }, WAIT);
  });

  it('页脚合计：行内复制后与列表一起重取，返回列表时更新', async () => {
    let total = 20;
    const copied = order({ id: 'o10', orderNo: 'XS-20261201-0010' });
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(order());
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: total, allTotal: total, count: 1 };
      if (call.method === 'POST' && call.path === 'sales-orders/so1/copy')
        return copied;
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders', manager);
    await screen.findByText('XS-20261201-0001', {}, WAIT);
    await waitFor(() => {
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥20.00')).toBeVisible();
    }, WAIT);
    const before = summaryCalls().length;

    total = 40;
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Actions for XS-20261201-0001',
      }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Copy' }, WAIT),
    );
    expect(await screen.findByTestId('child-page', {}, WAIT)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Back to list' }));
    await waitFor(() => {
      expect(summaryCalls().length).toBeGreaterThan(before);
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥40.00')).toBeVisible();
    }, WAIT);
  });

  it('D-215：页脚合计排除已取消并标注「不含已取消」，取消后少一单、金额随之减少', async () => {
    let cancelled = false;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') {
        return page(order());
      }
      if (call.method === 'GET' && call.path === 'sales-orders/summary') {
        return cancelled
          ? { pageTotal: 20, allTotal: 20, count: 1 }
          : { pageTotal: 30, allTotal: 30, count: 2 };
      }
      if (call.method === 'POST' && call.path === 'sales-orders/so1/cancel') {
        cancelled = true;
        return order({ status: 'cancelled' });
      }
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders', manager);
    await screen.findByText('XS-20261201-0001', {}, WAIT);
    await waitFor(() => {
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥30.00')).toBeVisible();
      expect(within(totals).getByText('All matching orders: ¥30.00')).toBeVisible();
      expect(within(totals).getByText('2 orders')).toBeVisible();
      expect(within(totals).getByText(copy.salesOrders.footer.exceptCancelled)).toBeVisible();
    }, WAIT);

    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Actions for XS-20261201-0001',
      }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Cancel order' }, WAIT),
    );
    const confirm = await screen.findByRole('alertdialog', {}, WAIT);
    await userEvent.click(
      within(confirm).getByRole('button', { name: 'Cancel order' }),
    );
    await waitFor(() => {
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥20.00')).toBeVisible();
      expect(within(totals).getByText('All matching orders: ¥20.00')).toBeVisible();
      expect(within(totals).getByText('1 orders')).toBeVisible();
      expect(within(totals).getByText(copy.salesOrders.footer.exceptCancelled)).toBeVisible();
    }, WAIT);
  });
});

/** RS-SAL-004：销售方筛选从字典取值，与其它筛选一起进列表与合计的查询串。 */
describe('RS-SAL-004 sales party filter', () => {
  const SALES_PARTY = { code: 'SP-01', name: 'Sample Seller', status: 'active' };

  it('restores the sales party filter from the URL and narrows the list by it', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders') return page(order());
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: 22.6, allTotal: 22.6, count: 1 };
      if (call.method === 'GET' && call.path === 'biz-dict/entries')
        return { items: [SALES_PARTY], total: 1, page: 1, pageSize: 100 };
      if (call.method === 'GET') return page();
      return notFound();
    };
    await renderAt('/sales-orders?salesPartyCode=SP-01', manager);
    await screen.findByText('XS-20261201-0001', {}, WAIT);

    const listCall = calls('GET').find((call) => call.path === 'sales-orders');
    expect(listCall?.query).toMatchObject({ salesPartyCode: 'SP-01' });
    expect(
      calls('GET').find((call) => call.path === 'sales-orders/summary')?.query,
    ).toMatchObject({ salesPartyCode: 'SP-01' });

    // 有筛选生效时面板自动展开：销售方下拉的当前值与字典选项都在。
    const trigger = await screen.findByRole(
      'combobox',
      { name: copy.salesOrders.filters.salesParty },
      WAIT,
    );
    expect(trigger).toHaveTextContent(SALES_PARTY.name);
    await userEvent.click(trigger);
    await userEvent.click(
      await screen.findByRole('option', { name: 'All' }, WAIT),
    );
    await waitFor(
      () =>
        expect(
          calls('GET').filter((call) => call.path === 'sales-orders').at(-1)?.query,
        ).not.toHaveProperty('salesPartyCode'),
      WAIT,
    );
  });
});
