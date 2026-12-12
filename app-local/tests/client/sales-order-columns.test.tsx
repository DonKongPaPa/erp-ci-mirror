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
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PurchaseOrdersPage from '../../client/pages/purchase-orders/index.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-SAL-019：销售订单列表的可配置显示列。偏好只写在本次会话（sessionStorage），
 * 刷新后保留；键带列表标识，关掉标签即失效。真实的应用 hook 与路由容器，只把 HTTP 换成夹具。
 */
const T = 15_000;
const WAIT = { timeout: T };
const KEY = 'nocobase:sales-orders:columns';
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
// 只有查看权的会话没有批量写权限：勾选列不出现，单号回到第一列。
const viewOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'salesOrders' }, actions: ['view'] },
    {
      resource: { type: 'page', id: 'salesOrders' },
      actions: [{ action: 'access' }],
    },
  ],
};
const copy = { dataTable: enUS.dataTable, orderDocs: enUS.orderDocs };

const order = {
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
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU-1', name: 'Sample customer', status: 'active' },
  itemSummary: [],
  latestDeliveryDate: null,
  projectCode: null,
  currencyCode: 'CNY',
};

const page = (...items: Record<string, unknown>[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(
  route: string,
  grants: AuthorizationSnapshot = manager,
) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/sales-orders' element={<SalesOrdersPage />} />
        <Route path='/purchase-orders' element={<PurchaseOrdersPage />} />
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

const renderSales = (grants: AuthorizationSnapshot = manager) =>
  renderAt('/sales-orders', grants);
const notFound = () => new Response(null, { status: 404 });

function answerLists() {
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'sales-orders') return page(order);
    if (call.method === 'GET' && call.path === 'sales-orders/summary')
      return { pageTotal: 0, allTotal: 0, count: 1 };
    if (call.method === 'GET') return page();
    return notFound();
  };
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  api.mockClear();
  getSession.mockClear();
  answerLists();
});
afterEach(() => vi.unstubAllGlobals());

describe('RS-SAL-019 销售订单列表显示列', () => {
  it('点「字段配置」勾选后列立刻隐藏，写入带列表标识的会话存储，刷新后仍隐藏', async () => {
    const user = userEvent.setup();
    await renderSales();
    // 先等到真实记录，避免拿骨架列做断言。
    await screen.findByText('XS-20261201-0001', {}, WAIT);
    const dateHeader = copy.orderDocs.fields.orderDate;
    expect(screen.getByRole('columnheader', { name: dateHeader })).toBeVisible();

    const button = await screen.findByRole(
      'button', { name: copy.dataTable.view }, WAIT,
    );
    await user.click(button);
    // 用的是共享的 DataTableViewOptions，不是页面自写的下拉。
    expect(await screen.findByText(
      copy.dataTable.toggleColumns, {}, WAIT,
    )).toBeVisible();
    await user.click(await screen.findByRole(
      'menuitemcheckbox', { name: dateHeader }, WAIT,
    ));
    await waitFor(() => {
      expect(screen.queryByRole('columnheader', { name: dateHeader })).toBeNull();
    }, WAIT);

    expect(JSON.parse(window.sessionStorage.getItem(KEY) ?? '[]')).toContain('orderDate');
    expect(window.localStorage.getItem(KEY)).toBeNull();

    // 刷新：同样的会话存储重新打开页面，隐藏列仍然不见。
    await renderSales();
    await screen.findByText('XS-20261201-0001', {}, WAIT);
    expect(screen.queryByRole('columnheader', { name: dateHeader })).toBeNull();
  });

  it('会话里已有的隐藏列在首次渲染就生效，单号与状态列不受影响', async () => {
    window.sessionStorage.setItem(KEY, JSON.stringify(['orderDate', 'remark']));
    await renderSales();
    await screen.findByText('XS-20261201-0001', {}, WAIT);

    expect(screen.queryByRole('columnheader', {
      name: copy.orderDocs.fields.orderDate,
    })).toBeNull();
    expect(screen.queryByRole('columnheader', {
      name: enUS.erp.fields.note,
    })).toBeNull();
    expect(screen.getByRole('columnheader', {
      name: copy.orderDocs.fields.orderNo,
    })).toBeVisible();
    expect(screen.getByRole('columnheader', {
      name: enUS.erp.fields.status,
    })).toBeVisible();
  });

  it('「字段配置」入口只出现在销售订单列表，采购列表没有', async () => {
    await renderAt('/purchase-orders');
    expect(screen.queryByRole('button', {
      name: copy.dataTable.view,
    })).toBeNull();
  });

  it('固定左侧的是实际第一列：有勾选列时固定勾选列，没有时固定单号列', async () => {
    await renderSales();
    await screen.findByText(order.orderNo, {}, WAIT);
    const select = await screen.findByRole('checkbox', {
      name: enUS.salesOrders.batch.selectAll,
    }, WAIT);
    expect(select.closest('th')).toHaveClass('sticky', 'left-0');
    expect(screen.getByRole('columnheader', {
      name: copy.orderDocs.fields.orderNo,
    })).not.toHaveClass('sticky');
  });

  it('没有勾选列时单号列才是第一列并固定左侧', async () => {
    await renderSales(viewOnly);
    await screen.findByText(order.orderNo, {}, WAIT);
    expect(screen.queryByRole('checkbox', {
      name: enUS.salesOrders.batch.selectAll,
    })).toBeNull();
    expect(screen.getByRole('columnheader', {
      name: copy.orderDocs.fields.orderNo,
    })).toHaveClass('sticky', 'left-0');
  });
});
