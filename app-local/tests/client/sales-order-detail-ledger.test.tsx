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
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-022 第 5 条（RS-SAL-022 / RS-SAL-023）：销售订单详情六个台账页签与待办事项。
 *
 * 夹具按服务端口径模拟：带 salesOrderId 的列表请求只回那一张订单的单据；
 * 不带时两张订单的单据都回。于是「页签没带过滤参数」会让别家订单的行出现在表里，
 * 跨订单的排除断言就不是恒真的。数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-30T08:00:00.000Z';
const ORDER = {
  id: 'o1',
  orderNo: 'XS-20261128-0001',
  status: 'ordered',
  orderDate: '2026-11-28',
  remark: 'Sample remark',
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU001', name: 'Sample Customer', status: 'active' },
  lines: [
    { id: 'l1', itemId: 'i1', qty: 5, shippedQty: 5, remainingQty: 5, price: 24, taxRate: 13 },
  ],
};
const ITEM = {
  id: 'i1', code: 'M1', name: 'Sample Material', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active',
};

/** tab 键、端点、夹具行、本单/别单单号。顺序与 R-022.md:620 的九页签一致。 */
const LEDGER = [
  { tab: 'outbound', path: 'stock-docs', own: 'CK-O1-0001', foreign: 'CK-O2-0001' },
  { tab: 'invoice', path: 'sale-invoice-records', own: 'FP-O1-0001', foreign: 'FP-O2-0001' },
  { tab: 'income', path: 'income-records', own: 'SK-O1-0001', foreign: 'SK-O2-0001' },
  { tab: 'requestFunds', path: 'finance-requests', own: 'QK-O1-0001', foreign: 'QK-O2-0001' },
  { tab: 'expense', path: 'expenses', own: 'ZC-O1-0001', foreign: 'ZC-O2-0001' },
  { tab: 'return', path: 'sales-returns', own: 'XT-O1-0001', foreign: 'XT-O2-0001' },
] as const;
type SalesLedgerTab = (typeof LEDGER)[number]['tab'];

const rowOf = (tab: SalesLedgerTab, id: string, docNo: string, orderId: string) => ({
  id,
  docNo,
  date: '2026-11-30',
  docDate: '2026-11-30',
  createdAt: NOW,
  updatedAt: NOW,
  status: tab === 'outbound' || tab === 'return' ? 'draft' : 'confirmed',
  salesOrderId: orderId,
  customer: { id: 'c1', code: 'CU001', name: 'Sample Customer' },
  totalAmount: 88,
  warehouses: [{ id: 'w1', name: 'Main warehouse' }],
});

const REVIEW_OWN = {
  id: 'r1',
  salesOrderId: 'o1',
  status: 'submitted',
  reviewer: { userId: 'u1', name: 'Sample Planner' },
  reviewedAt: NOW,
  confirmedDeliveryDate: null,
  confirmedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  lines: [],
};
const REVIEW_FOREIGN = { ...REVIEW_OWN, id: 'r2', salesOrderId: 'o2', reviewer: { userId: 'u2', name: 'Other Planner' } };
const PERSONS = {
  items: [{ userId: 'u1', name: 'Sample Planner', departmentId: null, departmentName: null }],
  total: 1,
};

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
const allGrants: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    ...baseGrants.permissions,
    grant('inventory', ['stockView']),
    grant('saleInvoiceRecords', ['view']),
    grant('incomeRecords', ['view']),
    grant('financeRequests', ['view']),
    grant('expenses', ['view']),
    grant('salesReturns', ['view']),
    grant('orderReviews', ['view', 'create', 'confirm']),
    grant('bizOptions', ['view']),
  ],
};

let permissions: AuthorizationSnapshot;
let reviews: Record<string, unknown>[];
let createdReviews: { path: string; json: Record<string, unknown> }[];
const originalApi = (call: ApiCall): unknown => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'sales-orders/o1') return ORDER;
  if (call.path === 'items') return pageOf([ITEM]);
  if (call.path.startsWith('warehouses')) return pageOf([]);
  if (call.path === 'person-options') return PERSONS;
  if (call.path === 'order-reviews' && call.method === 'GET') {
    const filter = String(call.query?.salesOrderId ?? '');
    return pageOf(reviews.filter((row) => filter === '' || row.salesOrderId === filter));
  }
  if (call.path === 'order-reviews' && call.method === 'POST') {
    createdReviews.push({ path: call.path, json: { ...(call.json as Record<string, unknown>) } });
    const created = { ...REVIEW_OWN, id: 'r-new', ...(call.json as Record<string, unknown>) };
    reviews.push(created);
    return created;
  }
  if (call.path.startsWith('order-reviews/') && call.method === 'POST') {
    createdReviews.push({ path: call.path, json: { ...(call.json as Record<string, unknown>) } });
    const id = call.path.slice('order-reviews/'.length).split('/')[0];
    const old = reviews.find((row) => row.id === id);
    const next = { ...REVIEW_OWN, ...old, ...(call.json as Record<string, unknown>) };
    reviews = reviews.map((row) => (row.id === id ? next : row));
    return next;
  }
  if (call.method === 'GET') {
    const entry = LEDGER.find((one) => one.path === call.path);
    if (entry !== undefined) {
      const rows = [
        rowOf(entry.tab, `${entry.tab}-1`, entry.own, 'o1'),
        rowOf(entry.tab, `${entry.tab}-2`, entry.foreign, 'o2'),
      ];
      const filter = String(call.query?.salesOrderId ?? '');
      return pageOf(filter === '' ? rows : rows.filter((row) => row.salesOrderId === filter));
    }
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

beforeEach(() => {
  api.mockReset();
  api.mockImplementation((call: ApiCall) => originalApi(call));
  getSession.mockClear();
  reviews = [REVIEW_OWN, REVIEW_FOREIGN];
  createdReviews = [];
});

describe('RS-SAL-022 销售订单详情六个台账页签', () => {
  it('九个页签都在，三个明确不实现的页签名找不到', async () => {
    await renderDetail(allGrants);
    // 先真的等到详情装配出来，再数页签。
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    const tabs = await screen.findAllByRole('tab', {}, WAIT);
    expect(tabs).toHaveLength(9);
    for (const entry of LEDGER) {
      expect(screen.getByRole('tab', { name: enUS.salesOrders.ledger[entry.tab] })).toBeInTheDocument();
    }
    expect(screen.getByRole('tab', { name: enUS.orderReviews.tab })).toBeInTheDocument();
    expect(screen.getByTestId('sales-todo-tab-trigger')).toBeInTheDocument();

    // R-022.md:622：反向断言三页签不存在；中英两个名字都不出现才不是语言假阴性。
    for (const name of [
      '生产记录', 'Production records',
      '产品采购记录', 'Product purchase records',
      '材料采购追踪', 'Material purchase tracking',
    ]) {
      expect(screen.queryByRole('tab', { name })).toBeNull();
      expect(screen.queryByText(name)).toBeNull();
    }
  });

  it('依次点六个页签：各自带 salesOrderId 取数，只列本单单据，别家的不出现', async () => {
    await renderDetail(allGrants);
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();

    for (const entry of LEDGER) {
      const name = enUS.salesOrders.ledger[entry.tab];
      await userEvent.click(await screen.findByRole('tab', { name }, WAIT));
      // 先等到这张面板的单号真的画出来，再断言「别家的不存在」。
      expect(await screen.findByText(entry.own, {}, WAIT)).toBeVisible();
      const panel = screen.getByTestId(`sales-ledger-panel-${entry.tab}`);
      const table = within(panel).getByRole('table');
      expect(within(table).getByText(entry.own)).toBeVisible();
      expect(within(table).queryByText(entry.foreign)).toBeNull();
      const request = callsOf(entry.path).at(-1);
      expect(request, `点「${name}」应当请求 ${entry.path}`).toBeDefined();
      expect(request?.query?.salesOrderId).toBe('o1');
      // 一行数据 + 表头行；夹具回包多带一行别家订单时这条会红。
      expect(within(table).getAllByRole('row')).toHaveLength(2);
    }
  });

  it('收款台账把退款显示为负数并带「退款」标识', async () => {
    api.mockImplementation((call: ApiCall) => {
      if (call.method === 'GET' && call.path === 'income-records') {
        const row = {
          ...rowOf('income', 'income-refund', 'SK-R-0001', 'o1'),
          isRefund: true,
          totalAmount: 200,
        };
        return pageOf([row]);
      }
      return originalApi(call);
    });
    await renderDetail(allGrants);
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('tab', {
      name: enUS.salesOrders.ledger.income,
    }, WAIT));
    const panel = await screen.findByTestId('sales-ledger-panel-income', {}, WAIT);
    expect(await within(panel).findByText('SK-R-0001', {}, WAIT)).toBeVisible();
    expect(within(panel).getByText(enUS.reconciliation.refund)).toBeVisible();
    expect(within(panel).getByText('-¥200.00')).toBeVisible();
  });

  it('没有对应读动作的会话看不到那五个页签，也不发那条请求', async () => {
    await renderDetail({
      unrestricted: false,
      permissions: [
        ...baseGrants.permissions,
        grant('inventory', ['stockView']),
      ],
    });
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: enUS.salesOrders.ledger.outbound }, WAIT)).toBeInTheDocument();
    for (const entry of LEDGER.slice(1)) {
      expect(screen.queryByRole('tab', { name: enUS.salesOrders.ledger[entry.tab] })).toBeNull();
      expect(callsOf(entry.path)).toHaveLength(0);
    }
  });
});

describe('RS-SAL-023 待办事项', () => {
  it('只列本订单待处理的评审，按 mine=true&status=pending 取数', async () => {
    await renderDetail(allGrants);
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(await screen.findByTestId('sales-todo-tab-trigger', {}, WAIT));
    expect(await screen.findByTestId('sales-todo-panel', {}, WAIT)).toBeInTheDocument();
    const panel = screen.getByTestId('sales-todo-panel');
    expect(await within(panel).findByText('Sample Planner', {}, WAIT)).toBeVisible();
    expect(within(panel).queryByText('Other Planner')).toBeNull();
    const request = callsOf('order-reviews').at(-1);
    expect(request?.query).toMatchObject({ salesOrderId: 'o1', mine: 'true', status: 'pending' });
  });

  it('可添加待办：建单端点带回当前订单，五项评审与评审人一并提交', async () => {
    await renderDetail(allGrants);
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(await screen.findByTestId('sales-todo-tab-trigger', {}, WAIT));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: enUS.salesOrders.todo.add }, WAIT));
    const dialog = await screen.findByTestId('sales-todo-create-dialog', {}, WAIT);
    await user.click(within(dialog).getByRole('combobox', { name: enUS.orderReviews.reviewer }));
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sample',
    );
    await user.click(await screen.findByRole('option', { name: 'Sample Planner' }, WAIT));
    for (const factor of ['man', 'machine', 'material', 'method', 'environment'] as const) {
      await user.type(
        within(dialog).getByRole('textbox', { name: enUS.orderReviews.factor[factor] }),
        `Conclusion ${factor}`,
      );
    }
    await user.click(within(dialog).getByRole('button', { name: enUS.salesOrders.todo.submit }));

    await waitFor(() => expect(callsOf('order-reviews').some((call) => call.method === 'POST')).toBe(true), WAIT);
    const created = createdReviews.find((call) => call.path === 'order-reviews');
    expect(created?.json).toMatchObject({ salesOrderId: 'o1', reviewerUserId: 'u1' });
    expect(created?.json.lines).toHaveLength(5);
  });

  it('填完成日期后该行显示日期：走既有确认端点，提交体只有日期', async () => {
    await renderDetail(allGrants);
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(await screen.findByTestId('sales-todo-tab-trigger', {}, WAIT));
    const panel = await screen.findByTestId('sales-todo-panel', {}, WAIT);
    const user = userEvent.setup();
    await user.type(
      await within(panel).findByLabelText(enUS.salesOrders.todo.date, {}, WAIT),
      '2026-12-01',
    );
    await user.click(await within(panel).findByRole(
      'button', { name: enUS.salesOrders.todo.saveDate }, WAIT,
    ));
    await waitFor(() => expect(callsOf('order-reviews/r1/confirm')).toHaveLength(1), WAIT);
    expect(callsOf('order-reviews/r1/confirm')[0]?.json).toEqual({ confirmedDeliveryDate: '2026-12-01' });
    await waitFor(() => expect(within(panel).getByText('2026-12-01')).toBeVisible(), WAIT);
  });

  it('没有评审读动作的会话看到空态，而不是 403 页面，也不发评审请求', async () => {
    await renderDetail(baseGrants);
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(await screen.findByTestId('sales-todo-tab-trigger', {}, WAIT));
    const panel = await screen.findByTestId('sales-todo-panel', {}, WAIT);
    expect(within(panel).getByText(enUS.salesOrders.todo.empty)).toBeVisible();
    expect(screen.queryByText(enUS.erp.errors.denied)).toBeNull();
    expect(callsOf('order-reviews')).toHaveLength(0);
  });
});
