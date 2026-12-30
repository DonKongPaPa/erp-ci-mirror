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
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';

import enUS from '../../client/locales/en-US.js';
import PurchaseOrderDetailPage from '../../client/pages/purchase-orders/detail/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-PUR-023：采购详情的上游销售订单、待办事项与打印状态。
 * 夹具按服务端口径模拟：PATCH 与 mark-printed 真改内存里的那张单，再读取回，
 * 于是「选中后保存、再打开还在」不是恒真断言。数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-30T08:00:00.000Z';
const FIRST_UPSTREAM = 'XS-20261120-0001';
const PICKED_UPSTREAM = 'XS-20261128-0009';

const makeOrder = () => ({
  id: 'p1',
  orderNo: 'CG-20261128-0001',
  status: 'draft',
  orderDate: '2026-11-28',
  remark: 'Sample remark',
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  supplierId: 's1',
  supplier: { id: 's1', code: 'SU001', name: 'Sample Supplier', status: 'active' },
  upstreamSalesOrderId: 'so-1',
  upstreamSalesOrderNo: FIRST_UPSTREAM,
  printStatus: 'unprinted',
  lines: [
    { id: 'l1', itemId: 'i1', qty: 5, receivedQty: 0, remainingQty: 5, price: 24, taxRate: 13 },
  ],
});

const REVIEW_OWN = {
  id: 'r1',
  salesOrderId: 'p1',
  kind: 'purchase',
  status: 'submitted',
  reviewer: { userId: 'u1', name: 'Sample Buyer' },
  reviewedAt: NOW,
  confirmedDeliveryDate: null,
  confirmedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  lines: [],
};
const REVIEW_FOREIGN = {
  ...REVIEW_OWN, id: 'r2', salesOrderId: 'p2', reviewer: { userId: 'u2', name: 'Other Buyer' },
};
const PERSONS = {
  items: [{ userId: 'u1', name: 'Sample Buyer', departmentId: null, departmentName: null }],
  total: 1,
};
const SALES_OPTIONS = [{
  id: 'so-9',
  orderNo: PICKED_UPSTREAM,
  orderDate: '2026-11-28',
  itemSummary: [],
  lines: [],
}];

const pageOf = (items: readonly unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});
const baseGrants: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('purchaseOrders', ['view', 'viewPrice']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('salesOrders', ['purchaseOptions']),
  ],
};
const writeGrants: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    ...baseGrants.permissions,
    grant('purchaseOrders', ['update']),
    grant('orderReviews', ['view', 'create']),
    grant('bizOptions', ['view']),
  ],
};

let permissions: AuthorizationSnapshot;
let order: ReturnType<typeof makeOrder>;
let reviews: Record<string, unknown>[];
let createdReviews: { path: string; json: Record<string, unknown> }[];
let printedCalls: ApiCall[];
const originalApi = (call: ApiCall): unknown => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'purchase-orders/p1' && call.method === 'GET') return order;
  if (call.path === 'purchase-orders/p1' && call.method === 'PATCH') {
    const patch = call.json as Record<string, unknown>;
    if (patch.upstreamSalesOrderId === 'so-9') {
      order = { ...order, upstreamSalesOrderId: 'so-9', upstreamSalesOrderNo: PICKED_UPSTREAM };
    }
    return order;
  }
  if (call.path === 'purchase-orders/p1/mark-printed' && call.method === 'POST') {
    printedCalls.push(call);
    order = { ...order, printStatus: 'printed' };
    return order;
  }
  if (call.path === 'items') return pageOf([]);
  if (call.path.startsWith('warehouses')) return pageOf([]);
  if (call.path === 'person-options') return PERSONS;
  if (call.path.startsWith('sales-orders/purchase-options')) return pageOf(SALES_OPTIONS);
  if (call.path === 'order-reviews' && call.method === 'GET') {
    const filter = String(call.query?.salesOrderId ?? '');
    const kind = String(call.query?.kind ?? 'sales');
    return pageOf(reviews.filter((row) =>
      (filter === '' || row.salesOrderId === filter) && row.kind === kind,
    ));
  }
  if (call.path === 'order-reviews' && call.method === 'POST') {
    createdReviews.push({ path: call.path, json: { ...(call.json as Record<string, unknown>) } });
    const created = { ...REVIEW_OWN, id: 'r-new', ...(call.json as Record<string, unknown>) };
    reviews.push(created);
    return created;
  }
  return new Response(null, { status: 404 });
};
const api = vi.fn((call: ApiCall) => originalApi(call));
const getSession = vi.fn(async () => ({ data: null }));
const callsOf = (path: string): ApiCall[] =>
  api.mock.calls.map(([call]) => call).filter((call) => call.path === path);

async function renderDetail(snapshot: AuthorizationSnapshot) {
  permissions = snapshot;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/purchase-orders/:purchaseOrderId' element={<PurchaseOrderDetailPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/purchase-orders/p1',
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
  api.mockClear();
  getSession.mockClear();
  order = makeOrder();
  reviews = [REVIEW_OWN, REVIEW_FOREIGN];
  createdReviews = [];
  printedCalls = [];
});

describe('RS-PUR-023 ① 上游销售订单', () => {
  it('详情显示上游销售订单；选中保存后该值落库，重新打开还在', async () => {
    const first = await renderDetail(writeGrants);
    expect(await screen.findByText(order.orderNo, {}, WAIT)).toBeInTheDocument();
    expect(screen.getByText(enUS.orderDocs.fields.upstreamSalesOrder)).toBeInTheDocument();
    expect(screen.getByText(FIRST_UPSTREAM)).toBeInTheDocument();

    await userEvent.click(await screen.findByRole('button', {
      name: enUS.purchaseOrders.upstream.pick,
    }, WAIT));
    await screen.findByTestId('purchase-upstream-picker', {}, WAIT);
    // 共享选择器的对话框内容 portal 到 body：先点左表的单号选中，再点「选择」。
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await userEvent.click(await within(dialog).findByText(PICKED_UPSTREAM, {}, WAIT));
    const pick = await within(dialog).findByRole(
      'button',
      { name: enUS.erp.partyPick.pick },
      WAIT,
    );
    await waitFor(() => expect(pick).toBeEnabled(), WAIT);
    await userEvent.click(pick);

    await waitFor(() => expect(callsOf('purchase-orders/p1').some(
      (call) => call.method === 'PATCH',
    )).toBe(true), WAIT);
    const patch = callsOf('purchase-orders/p1').find((call) => call.method === 'PATCH');
    expect(patch?.json).toMatchObject({ upstreamSalesOrderId: 'so-9' });
    expect(await screen.findByText(PICKED_UPSTREAM, {}, WAIT)).toBeInTheDocument();

    first.unmount();
    await renderDetail(writeGrants);
    expect(await screen.findByText(PICKED_UPSTREAM, {}, WAIT)).toBeInTheDocument();
  });

  it('没有写权限的人只读：看不到选择按钮，字段值仍显示', async () => {
    await renderDetail(baseGrants);
    expect(await screen.findByText(FIRST_UPSTREAM, {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: enUS.purchaseOrders.upstream.pick })).toBeNull();
    expect(callsOf('purchase-orders/p1').some((call) => call.method === 'PATCH')).toBe(false);
  });
});

describe('RS-PUR-023 ② 待办事项', () => {
  it('详情有 todo 页签，可添加一条待办并按采购单据回读', async () => {
    await renderDetail(writeGrants);
    expect(await screen.findByText(order.orderNo, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(await screen.findByTestId('purchase-todo-tab-trigger', {}, WAIT));
    const panel = await screen.findByTestId('sales-todo-panel', {}, WAIT);
    expect(await within(panel).findByText('Sample Buyer', {}, WAIT)).toBeVisible();
    expect(within(panel).queryByText('Other Buyer')).toBeNull();
    const request = callsOf('order-reviews').at(-1);
    expect(request?.query).toMatchObject({
      salesOrderId: 'p1', kind: 'purchase', mine: 'true', status: 'pending',
    });

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: enUS.salesOrders.todo.add }, WAIT));
    const dialog = await screen.findByTestId('sales-todo-create-dialog', {}, WAIT);
    await user.click(within(dialog).getByRole('combobox', { name: enUS.orderReviews.reviewer }));
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sample',
    );
    await user.click(await screen.findByRole('option', { name: 'Sample Buyer' }, WAIT));
    for (const factor of ['man', 'machine', 'material', 'method', 'environment'] as const) {
      await user.type(
        within(dialog).getByRole('textbox', { name: enUS.orderReviews.factor[factor] }),
        `Conclusion ${factor}`,
      );
    }
    await user.click(within(dialog).getByRole('button', { name: enUS.salesOrders.todo.submit }));

    await waitFor(() => expect(callsOf('order-reviews').some(
      (call) => call.method === 'POST',
    )).toBe(true), WAIT);
    const created = createdReviews.find((call) => call.path === 'order-reviews');
    expect(created?.json).toMatchObject({
      salesOrderId: 'p1', kind: 'purchase', reviewerUserId: 'u1',
    });
    expect(created?.json.lines).toHaveLength(5);
  });
});

describe('RS-PUR-023 ③ 打印状态', () => {
  it('详情表尾显示未打印；设为已打印后刷新仍在', async () => {
    const first = await renderDetail(writeGrants);
    expect(await screen.findByText(order.orderNo, {}, WAIT)).toBeInTheDocument();
    expect(screen.getByTestId('purchase-print-status')).toHaveTextContent(
      enUS.purchaseOrders.printStatus.unprinted,
    );

    await userEvent.click(await screen.findByRole('button', {
      name: enUS.purchaseOrders.printStatus.markPrinted,
    }, WAIT));
    await waitFor(() => expect(printedCalls).toHaveLength(1), WAIT);
    await waitFor(() => expect(screen.getByTestId('purchase-print-status')).toHaveTextContent(
      enUS.purchaseOrders.printStatus.printed,
    ), WAIT);

    first.unmount();
    await renderDetail(writeGrants);
    expect(await screen.findByTestId('purchase-print-status', {}, WAIT)).toHaveTextContent(
      enUS.purchaseOrders.printStatus.printed,
    );
  });
});
