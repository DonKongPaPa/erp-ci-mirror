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
import { planningPermissionSet } from '../../database/main/seeds/202611280003_seed_order_review_grants.js';
import { planningPageGrants } from '../../database/main/seeds/202611280015_seed_order_review_page_grants.js';
import { planningReviewGrants } from '../../database/main/seeds/202611280044_seed_planning_review_grants.js';
import { planningStockBalanceViewGrant } from '../../database/main/seeds/202612230001_seed_planning_stock_balance_view_grants.js';

/** R-064 评审页签：显隐按会话实际动作，提交体按设计逐键钉住。全部数据编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-28T08:00:00.000Z';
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
    { id: 'l1', itemId: 'i1', qty: 2, price: 3, shippedQty: 0, remainingQty: 2 },
  ],
};
const ITEM = {
  id: 'i1', code: 'M1', name: 'Sample Material', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'KG', status: 'active',
};
const REVIEW = {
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
const CONFIRMED = {
  ...REVIEW,
  id: 'r0',
  status: 'confirmed',
  confirmedDeliveryDate: '2026-12-20',
};
const PERSONS = {
  items: [{ userId: 'u1', name: 'Sample Planner', departmentId: null, departmentName: null }],
  total: 1,
};

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const base: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
  ],
};
const planner: AuthorizationSnapshot = {
  ...base,
  permissions: [
    ...base.permissions,
    grant('orderReviews', ['view', 'create', 'update', 'submit', 'confirm', 'void']),
    grant('bizOptions', ['view']),
  ],
};
const sales: AuthorizationSnapshot = {
  ...base,
  permissions: [...base.permissions, grant('orderReviews', ['view'])],
};
/**
 * R-077 P-4：计划身份的真实授权快照，逐条取自种子（003 的评审六动作与台账窄读、
 * 015 的页面与选人、本片新增的 salesOrders.view），不是手搓的「有 view」夹具。
 * 少掉本片那条授权，订单详情加载不出来，这条测试就会红。
 */
const realPlanning: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    ...planningPermissionSet.grants,
    ...planningPageGrants,
    ...planningReviewGrants,
    planningStockBalanceViewGrant,
  ].map((entry) => ({
    resource: entry.resource,
    actions: entry.actions.map((action) => action.action),
  })),
};

let permissions: AuthorizationSnapshot;
let reviews: readonly Record<string, unknown>[];
let detailOrder: Record<string, unknown>;
const api = vi.fn((call: ApiCall) => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'sales-orders/o1') return detailOrder;
  if (call.path === 'items') {
    return { items: [ITEM], total: 1, page: 1, pageSize: 100 };
  }
  if (call.path === 'warehouses') {
    return { items: [], total: 0, page: 1, pageSize: 100 };
  }
  if (call.path === 'person-options') return PERSONS;
  if (call.path === 'order-reviews' && call.method === 'GET') {
    return { items: reviews, total: reviews.length, page: 1, pageSize: 100 };
  }
  if (call.path.startsWith('order-reviews/')) {
    if (call.method === 'POST') {
      return { ...REVIEW, ...((call.json ?? {}) as Record<string, unknown>) };
    }
    return reviews.find((row) => `order-reviews/${row.id}` === call.path) ?? null;
  }
  if (call.path === 'order-reviews' && call.method === 'POST') {
    return { ...REVIEW, ...(call.json as Record<string, unknown>) };
  }
  return new Response(null, { status: 404 });
});
const getSession = vi.fn(async () => ({ data: null }));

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

const calls = (method: string, path: string): ApiCall[] =>
  api.mock.calls.map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

describe('sales order review tab (R-064)', () => {
  beforeEach(() => {
    api.mockClear();
    detailOrder = ORDER;
    reviews = [REVIEW];
  });

  it('hides the tab from a session without orderReviews.view', async () => {
    await renderDetail(base);
    await screen.findByText(ORDER.orderNo, {}, WAIT);
    expect(screen.queryByTestId('order-review-tab-trigger')).not.toBeInTheDocument();
    expect(calls('GET', 'order-reviews')).toHaveLength(0);
  });

  it('shows the tab and sends all five factors plus the reviewer in create body', async () => {
    await renderDetail(planner);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    await screen.findByTestId('order-review-tab', {}, WAIT);
    await user.click(screen.getByRole('button', { name: enUS.orderReviews.new }));
    const dialog = await screen.findByTestId('order-review-create-dialog', {}, WAIT);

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
    await user.click(within(dialog).getByRole('button', { name: enUS.orderReviews.create }));

    await waitFor(() => expect(calls('POST', 'order-reviews')).toHaveLength(1), WAIT);
    expect(calls('POST', 'order-reviews')[0].json).toEqual({
      salesOrderId: 'o1',
      reviewerUserId: 'u1',
      lines: [
        { factor: 'man', conclusion: 'Conclusion man' },
        { factor: 'machine', conclusion: 'Conclusion machine' },
        { factor: 'material', conclusion: 'Conclusion material' },
        { factor: 'method', conclusion: 'Conclusion method' },
        { factor: 'environment', conclusion: 'Conclusion environment' },
      ],
    });
  });

  it('sends only the confirmed delivery date on confirm', async () => {
    await renderDetail(planner);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    await user.click(await screen.findByRole('button', { name: enUS.orderReviews.confirm }, WAIT));
    const dialog = await screen.findByTestId('order-review-confirm-dialog', {}, WAIT);
    await user.type(
      within(dialog).getByLabelText(enUS.orderReviews.confirmedDeliveryDate),
      '2026-12-01',
    );
    await user.click(within(dialog).getByRole('button', { name: enUS.orderReviews.confirmAction }));

    await waitFor(
      () => expect(calls('POST', 'order-reviews/r1/confirm')).toHaveLength(1),
      WAIT,
    );
    expect(calls('POST', 'order-reviews/r1/confirm')[0].json).toEqual({
      confirmedDeliveryDate: '2026-12-01',
    });
  });

  it('warns that re-review voids the current confirmed review', async () => {
    reviews = [CONFIRMED, REVIEW];
    await renderDetail(planner);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    await user.click(await screen.findByRole('button', { name: enUS.orderReviews.reReview }, WAIT));
    expect(
      await screen.findByTestId('order-review-re-review-warning', {}, WAIT),
    ).toHaveTextContent(enUS.orderReviews.reReviewWarning);
  });

  it('shows the returned delivery date to a sales reader with no write actions', async () => {
    reviews = [{ ...CONFIRMED, lines: REVIEW.lines }];
    await renderDetail(sales);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    const detail = await screen.findByTestId('order-review-detail', {}, WAIT);
    await waitFor(() => expect(detail).toHaveTextContent('2026-12-20'), WAIT);
    expect(screen.queryByRole('button', { name: enUS.orderReviews.new })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: enUS.orderReviews.confirm })).not.toBeInTheDocument();
  });

  it('A2-F01: 评审面板按订单行显示够用 / 缺 N 个单位 / —，全部仓库写明', async () => {
    detailOrder = {
      ...ORDER,
      lines: [
        {
          id: 'l1', itemId: 'i1', qty: 3, shippedQty: 0, remainingQty: 3,
          stockSatisfaction: { status: 'sufficient', shortageQty: 0, scope: 'all' },
        },
        {
          id: 'l2', itemId: 'i2', qty: 5, shippedQty: 0, remainingQty: 5,
          stockSatisfaction: { status: 'shortage', shortageQty: 2, scope: 'all' },
        },
        {
          id: 'l3', itemId: 'i3', qty: 1, shippedQty: 0, remainingQty: 1,
          stockSatisfaction: { status: 'untracked', shortageQty: null, scope: 'all' },
        },
      ],
    };
    await renderDetail(planner);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    const section = await screen.findByTestId('order-review-material-lines', {}, WAIT);
    expect(
      within(section).getByRole('columnheader', {
        name: enUS.orderDocs.fields.stockSatisfactionAllWarehouses,
      }),
    ).toBeVisible();
    expect(within(section).getByText(enUS.orderDocs.stock.sufficient)).toBeVisible();
    expect(
      within(section).getByText(
        enUS.orderDocs.stock.shortage.replace('{{qty}}', '2'),
      ),
    ).toBeVisible();
    const cells = within(section).getAllByTestId('stock-satisfaction');
    expect(cells.map((cell) => cell.getAttribute('data-status'))).toEqual([
      'sufficient', 'shortage', 'untracked',
    ]);
    expect(cells[2]).toHaveTextContent('—');
  });


  it('A2-F01: 同一物料多行时在库存满足情况后显示合并计算提示', async () => {
    detailOrder = {
      ...ORDER,
      lines: [
        {
          id: 'l1', itemId: 'i1', qty: 6, shippedQty: 0, remainingQty: 6,
          stockSatisfaction: { status: 'shortage', shortageQty: 2, scope: 'all' },
        },
        {
          id: 'l2', itemId: 'i1', qty: 4, shippedQty: 0, remainingQty: 4,
          stockSatisfaction: { status: 'shortage', shortageQty: 2, scope: 'all' },
        },
      ],
    };
    await renderDetail(planner);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    const section = await screen.findByTestId('order-review-material-lines', {}, WAIT);
    const hints = within(section).getAllByTestId('stock-same-item-hint');
    expect(hints).toHaveLength(2);
    for (const hint of hints) {
      expect(hint).toHaveTextContent(
        enUS.orderDocs.stock.sameItemMerged.replace('{{count}}', '2'),
      );
    }
  });

  it('A2-F01: 单行物料不显示合并计算提示', async () => {
    await renderDetail(planner);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    const section = await screen.findByTestId('order-review-material-lines', {}, WAIT);
    expect(within(section).queryByTestId('stock-same-item-hint')).toBeNull();
  });

  it('R022-02: 评审面板按权限显示现存量列，服务类行画 —', async () => {
    detailOrder = {
      ...ORDER,
      lines: [
        {
          id: 'l1', itemId: 'i1', qty: 3, shippedQty: 0, remainingQty: 3,
          stockSatisfaction: { status: 'sufficient', shortageQty: 0, scope: 'all' },
          onHandQty: 12.5,
        },
        {
          id: 'l2', itemId: 'i2', qty: 5, shippedQty: 0, remainingQty: 5,
          stockSatisfaction: { status: 'untracked', shortageQty: null, scope: 'all' },
        },
      ],
    };
    const withBalanceView: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...planner.permissions.filter(
          (entry) => !(entry.resource.type === 'composite' && entry.resource.id === 'inventory'),
        ),
        grant('inventory', ['warehouseView', 'balanceView']),
      ],
    };
    await renderDetail(withBalanceView);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    const section = await screen.findByTestId('order-review-material-lines', {}, WAIT);
    expect(await within(section).findByRole(
      'columnheader',
      { name: enUS.orderDocs.fields.onHandQty },
      WAIT,
    )).toBeVisible();
    expect(within(section).getAllByTestId('on-hand-qty').map((cell) => cell.textContent))
      .toEqual(['12.5']);
    const headers = within(section).getAllByRole('columnheader');
    const onHandIndex = headers.findIndex(
      (header) => header.textContent === enUS.orderDocs.fields.onHandQty,
    );
    expect(onHandIndex).toBeGreaterThanOrEqual(0);
    const rows = within(section).getAllByRole('row');
    const serviceRow = rows.find(
      (row) => within(row).queryByTestId('stock-satisfaction')?.getAttribute('data-status') === 'untracked',
    );
    expect(serviceRow, '第二条是服务类行').toBeDefined();
    expect(within(serviceRow!).getAllByRole('cell')[onHandIndex]).toHaveTextContent('—');
  });

  it('R022-02: 没有 inventory.balanceView 时评审面板不渲染现存量列', async () => {
    await renderDetail(sales);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    const section = await screen.findByTestId('order-review-material-lines', {}, WAIT);
    expect(within(section).queryByRole(
      'columnheader',
      { name: enUS.orderDocs.fields.onHandQty },
    )).toBeNull();
    expect(within(section).queryByTestId('on-hand-qty')).toBeNull();
  });

  it('R-077 P-4: a real planning session opens sales order detail and reaches the review tab', async () => {
    await renderDetail(realPlanning);
    // 先真的等到详情装配出来：没有 salesOrders.view 时订单号根本不会出现。
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    expect(await screen.findByTestId('order-review-tab', {}, WAIT)).toBeInTheDocument();
    // 没有 viewPrice 的会话不渲染单价、金额列。
    expect(
      screen.queryByRole('columnheader', { name: enUS.orderDocs.fields.price }),
    ).not.toBeInTheDocument();
  });

  it('G02: 评审面板手机卡保留数量、库存满足情况与现存量，并带列名', async () => {
    detailOrder = {
      ...ORDER,
      lines: [{
        id: 'l1', itemId: 'i1', qty: 10, shippedQty: 0, remainingQty: 10,
        stockSatisfaction: { status: 'shortage', shortageQty: 10, scope: 'warehouse' },
        onHandQty: 0,
      }],
    };
    const withBalanceView: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...planner.permissions.filter(
          (entry) => !(entry.resource.type === 'composite' && entry.resource.id === 'inventory'),
        ),
        grant('inventory', ['warehouseView', 'balanceView']),
      ],
    };
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await renderDetail(withBalanceView);
      const user = userEvent.setup();
      await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
      const section = await screen.findByTestId('order-review-material-lines', {}, WAIT);
      await waitFor(
        () => expect(
          section.querySelector('[data-slot="data-table-card-body"]'),
        ).not.toBeNull(),
        WAIT,
      );
      const card = section.querySelector(
        '[data-slot="data-table-card-body"]',
      ) as HTMLElement;
      const pairs = [
        [enUS.orderDocs.fields.qty, '10'],
        [
          enUS.orderDocs.fields.stockSatisfactionCard,
          enUS.orderDocs.stock.shortage.replace('{{qty}}', '10'),
        ],
        [enUS.orderDocs.fields.onHandQty, '0'],
      ] as const;
      for (const [label, value] of pairs) {
        const term = await within(card).findByText(label, {}, WAIT);
        expect(term.parentElement).toHaveTextContent(value);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('G02: 评审面板手机卡全部仓库时用全仓短标签', async () => {
    detailOrder = {
      ...ORDER,
      lines: [{
        id: 'l1', itemId: 'i1', qty: 10, shippedQty: 0, remainingQty: 10,
        stockSatisfaction: { status: 'shortage', shortageQty: 10, scope: 'all' },
      }],
    };
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await renderDetail(planner);
      const user = userEvent.setup();
      await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
      const section = await screen.findByTestId('order-review-material-lines', {}, WAIT);
      await waitFor(
        () => expect(
          section.querySelector('[data-slot="data-table-card-body"]'),
        ).not.toBeNull(),
        WAIT,
      );
      const card = section.querySelector(
        '[data-slot="data-table-card-body"]',
      ) as HTMLElement;
      const term = await within(card).findByText(
        enUS.orderDocs.fields.stockSatisfactionAllWarehousesCard, {}, WAIT,
      );
      expect(term.parentElement).toHaveTextContent(
        enUS.orderDocs.stock.shortage.replace('{{qty}}', '10'),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('G02: 评审面板桌面表仍显示物料、数量、库存满足情况与现存量列', async () => {
    detailOrder = {
      ...ORDER,
      lines: [{
        id: 'l1', itemId: 'i1', qty: 10, shippedQty: 0, remainingQty: 10,
        stockSatisfaction: { status: 'shortage', shortageQty: 10, scope: 'warehouse' },
        onHandQty: 0,
      }],
    };
    const withBalanceView: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...planner.permissions.filter(
          (entry) => !(entry.resource.type === 'composite' && entry.resource.id === 'inventory'),
        ),
        grant('inventory', ['warehouseView', 'balanceView']),
      ],
    };
    await renderDetail(withBalanceView);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    const section = await screen.findByTestId('order-review-material-lines', {}, WAIT);
    for (const name of [
      enUS.orderDocs.fields.item,
      enUS.orderDocs.fields.qty,
      enUS.orderDocs.fields.stockSatisfaction,
      enUS.orderDocs.fields.onHandQty,
    ]) {
      expect(await within(section).findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
    // 计划没有 viewPrice：评审面板不画单价 / 金额列。
    for (const name of [
      enUS.orderDocs.fields.price,
      enUS.orderDocs.fields.taxExcludedPrice,
      enUS.orderDocs.fields.taxExcludedAmount,
      enUS.orderDocs.fields.taxAmount,
      enUS.orderDocs.fields.taxIncludedAmount,
    ]) {
      expect(within(section).queryByRole('columnheader', { name })).toBeNull();
    }
  });
});
