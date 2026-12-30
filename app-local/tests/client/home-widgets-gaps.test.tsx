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
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ApprovalMinePage from '../../client/pages/approvals/mine.js';
import { DeliveryReminders } from '../../client/pages/home/delivery-reminders.js';
import {
  FavoriteReportsWidget,
  InventoryShortcutsWidget,
  MyTasksWidget,
} from '../../client/pages/home/widgets.js';
import ItemsPage from '../../client/pages/items/index.js';
import ReportsPage from '../../client/pages/reports/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-HOM-002/003/004/008 四条首页口径的行为级回归：从入口真的点进目标页，
 * 并核目标页拿到对应参数。所有数据都是编造的，HTTP 之外沿用真实 hook 与路由。
 */
const T = 15_000;
const WAIT = { timeout: T };

const reportReader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{
    resource: { type: 'composite', id: 'reports' },
    actions: ['view', 'run', 'export', 'favorite'],
  }],
};
const stockReader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'page', id: 'stock' }, actions: ['access'] },
    { resource: { type: 'page', id: 'items' }, actions: ['access'] },
  ],
};
/** 点进物品列表后还要真读到数据：列表自己按 items.view 发请求。 */
const stockListReader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    ...stockReader.permissions,
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};
const approvalUser: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{
    resource: { type: 'composite', id: 'approval' },
    actions: ['submit', 'review'],
  }],
};
const purchaseOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'purchaseOrders' },
      actions: ['ledgerView', 'view'],
    },
    {
      resource: { type: 'page', id: 'purchaseOrders' },
      actions: ['access'],
    },
  ],
};

const FAVORITES = [
  {
    key: 'sales_tracking', titleKey: 'reporting.titles.sales_tracking',
    category: 'sales',
  },
  {
    key: 'purchase_detail', titleKey: 'reporting.titles.purchase_detail',
    category: 'purchase',
  },
] as const;
const REPORT_SCHEMA = {
  dimensions: ['date'],
  measures: ['shippedQty'],
  columns: [
    { key: 'date', labelKey: 'reporting.columns.date', type: 'text' },
    { key: 'shippedQty', labelKey: 'reporting.columns.shippedQty', type: 'number' },
  ],
};
const ITEM = {
  id: 'i-gap', code: 'M-GAP-0001', name: 'Sample sheet', spec: null,
  itemType: 'material', categoryCode: 'RAW', unitCode: 'KG', status: 'active',
  legacyCode: null, note: null, currentStock: 3, stockStatus: 'belowMin',
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
};
const REJECTED_REQUEST = {
  id: 'a-gap', status: 'rejected', currentRound: 1, workflowKey: 'leave',
  collectionName: 'leaveRequests', dataKey: 'L-GAP', docNo: 'QJ-GAP-0001',
  amount: null, applicantName: 'Sample person', lifecycleVersion: 3,
  createdAt: '2026-11-20T08:00:00.000Z', updatedAt: '2026-11-21T09:30:00.000Z',
};

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
const calls = (): ApiCall[] => api.mock.calls.map(([call]) => call);

function LocationProbe(): ReactElement {
  const { pathname, search } = useLocation();
  return <output data-testid='location'>{`${pathname}${search}`}</output>;
}

/** 真路由容器 + 真页面/部件；只有 HTTP 由夹具回答。 */
async function renderAt(
  routes: ReactElement,
  route: string,
  snapshot: AuthorizationSnapshot,
) {
  permissions = snapshot;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      {routes}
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

const notFound = (): Response => new Response(null, { status: 404 });

beforeEach(() => {
  localStorage.clear();
  api.mockClear();
});

describe('home widgets gaps (RS-HOM-002/003/004/008)', () => {
  it('HOM-004②：常用报表区列出 favorites 端点回的两张报表', async () => {
    answer = (call) =>
      call.path === 'reports/favorites' && call.method === 'GET'
        ? { items: FAVORITES }
        : notFound();
    await renderAt(
      <Routes>
        <Route path='/main' element={<FavoriteReportsWidget />} />
      </Routes>,
      '/main',
      reportReader,
    );
    // 先等到列表真的挂上 DOM，再断言条数与空态不在（testing 篇的等待规则）。
    const list = await screen.findByTestId('favorite-reports-list', {}, WAIT);
    const links = within(list).getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(
      within(list).getByRole('link', { name: enUS.reporting.titles.sales_tracking }),
    ).toHaveAttribute('href', '/reports?key=sales_tracking');
    expect(
      within(list).getByRole('link', { name: enUS.reporting.titles.purchase_detail }),
    ).toHaveAttribute('href', '/reports?key=purchase_detail');
    expect(screen.queryByTestId('favorite-reports-empty')).not.toBeInTheDocument();
    expect(calls().filter((call) => call.path === 'reports/favorites')).toHaveLength(1);
  });

  it('HOM-004③：点常用报表真的进报表中心并打开对应那张', async () => {
    answer = (call) => {
      if (call.path === 'reports/favorites') return { items: FAVORITES };
      if (call.path === 'reports' && call.method === 'GET') {
        return { items: [...FAVORITES], total: 2, page: 1, pageSize: 20 };
      }
      if (call.path === 'reports/purchase_detail/schema') return REPORT_SCHEMA;
      return notFound();
    };
    await renderAt(
      <Routes>
        <Route path='/main' element={<FavoriteReportsWidget />} />
        <Route path='/reports' element={<ReportsPage />} />
      </Routes>,
      '/main',
      reportReader,
    );
    const list = await screen.findByTestId('favorite-reports-list', {}, WAIT);
    await userEvent.setup().click(
      within(list).getByRole('link', { name: enUS.reporting.titles.purchase_detail }),
    );
    expect(await screen.findByTestId('location', {}, WAIT))
      .toHaveTextContent('/reports?key=purchase_detail');
    // 报表页按这个 key 取 schema，表单真的装配出来（不是只换了地址栏）。
    expect(await screen.findByTestId('dimension-date', {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('measure-shippedQty')).toBeVisible();
    expect(calls().some((call) => call.path === 'reports/purchase_detail/schema')).toBe(true);
  });

  it('HOM-004 回归：没有常用时保留引导空态', async () => {
    answer = (call) =>
      call.path === 'reports/favorites' && call.method === 'GET'
        ? { items: [] }
        : notFound();
    await renderAt(
      <Routes>
        <Route path='/main' element={<FavoriteReportsWidget />} />
      </Routes>,
      '/main',
      reportReader,
    );
    // 等空态出现再查列表不存在，否则查的是还没装配的那一帧。
    const empty = await screen.findByTestId('favorite-reports-empty', {}, WAIT);
    expect(empty).toBeVisible();
    expect(screen.queryByTestId('favorite-reports-list')).not.toBeInTheDocument();
    // 入口在授权落定后才挂上，等它真的出现再核 href。
    expect(
      await within(empty).findByRole('button', {
        name: enUS.dashboard.reports.open,
      }, WAIT),
    ).toHaveAttribute('href', '/reports');
  });

  it('HOM-003①②：三个库存状态入口各自带 stockStatus 跳转', async () => {
    answer = () => notFound();
    await renderAt(
      <Routes>
        <Route path='/main' element={<InventoryShortcutsWidget />} />
      </Routes>,
      '/main',
      stockReader,
    );
    expect(await screen.findByTestId('inventory-shortcuts-grid', {}, WAIT)).toBeVisible();
    expect(screen.getByRole('link', { name: enUS.dashboard.inventory.belowMin }))
      .toHaveAttribute('href', '/items?stockStatus=belowMin');
    expect(screen.getByRole('link', { name: enUS.dashboard.inventory.aboveMax }))
      .toHaveAttribute('href', '/items?stockStatus=aboveMax');
    expect(screen.getByRole('link', { name: enUS.dashboard.inventory.negative }))
      .toHaveAttribute('href', '/items?stockStatus=negative');
  });

  it('HOM-003③：点入口进物品列表，列表按该状态筛', async () => {
    answer = (call) => {
      if (call.path === 'items' && call.method === 'GET') {
        return { items: [ITEM], total: 1, page: 1, pageSize: 20 };
      }
      if (call.path === 'units' || call.path === 'item-categories') {
        return { items: [], total: 0, page: 1, pageSize: 20 };
      }
      return notFound();
    };
    await renderAt(
      <Routes>
        <Route path='/main' element={<InventoryShortcutsWidget />} />
        <Route path='/items' element={<ItemsPage />} />
      </Routes>,
      '/main',
      stockListReader,
    );
    const grid = await screen.findByTestId('inventory-shortcuts-grid', {}, WAIT);
    await userEvent.setup().click(
      within(grid).getByRole('link', { name: enUS.dashboard.inventory.belowMin }),
    );
    expect(await screen.findByTestId('location', {}, WAIT))
      .toHaveTextContent('/items?stockStatus=belowMin');
    await waitFor(
      () => expect(
        calls().some((call) =>
          call.method === 'GET' && call.path === 'items' &&
          call.query?.stockStatus === 'belowMin'),
      ).toBe(true),
      WAIT,
    );
    expect(await screen.findByText('Sample sheet', {}, WAIT)).toBeVisible();
  });

  it('HOM-002①③：两块磁贴计数正确且能进审批页', async () => {
    answer = (call) => {
      if (call.path === 'approvals/mine' && call.query?.countOnly === 'true') {
        return { data: [], meta: { total: 7 } };
      }
      if (call.path === 'approvals/tasks' && call.query?.countOnly === 'true') {
        return { data: [], meta: { total: 3 } };
      }
      if (call.path === 'approvals/mine') {
        return { data: [], meta: { total: 0, page: 1, pageSize: 20 } };
      }
      return notFound();
    };
    await renderAt(
      <Routes>
        <Route path='/main' element={<MyTasksWidget />} />
        <Route path='/approvals/mine' element={<ApprovalMinePage />} />
      </Routes>,
      '/main',
      approvalUser,
    );
    const tiles = await screen.findByTestId('my-tasks-tiles', {}, WAIT);
    const links = within(tiles).getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(within(links[0]).getByText('3')).toBeVisible();
    expect(within(links[1]).getByText('7')).toBeVisible();
    expect(links[0]).toHaveAttribute('href', '/approvals/tasks');
    expect(links[1]).toHaveAttribute('href', '/approvals/mine');
    await userEvent.setup().click(links[1]);
    expect(await screen.findByTestId('location', {}, WAIT))
      .toHaveTextContent('/approvals/mine');
  });

  it('HOM-002②：我的申请的已完成范围里能看到被驳回的单据', async () => {
    answer = (call) => {
      if (call.path === 'approvals/mine' && call.query?.countOnly === 'true') {
        return { data: [], meta: { total: 1 } };
      }
      if (call.path === 'approvals/tasks' && call.query?.countOnly === 'true') {
        return { data: [], meta: { total: 0 } };
      }
      if (call.path === 'approvals/mine') {
        return {
          data: call.query?.scope === 'completed' ? [REJECTED_REQUEST] : [],
          meta: { total: call.query?.scope === 'completed' ? 1 : 0, page: 1, pageSize: 20 },
        };
      }
      return notFound();
    };
    await renderAt(
      <Routes>
        <Route path='/main' element={<MyTasksWidget />} />
        <Route path='/approvals/mine' element={<ApprovalMinePage />} />
      </Routes>,
      '/main',
      approvalUser,
    );
    const tiles = await screen.findByTestId('my-tasks-tiles', {}, WAIT);
    // 磁贴的可访问名是「标签 + 计数」，按位置取「我的申请」那一块。
    await userEvent.setup().click(within(tiles).getAllByRole('link')[1]);
    expect(await screen.findByTestId('location', {}, WAIT))
      .toHaveTextContent('/approvals/mine');
    // 被驳回记录落在 completed，切过去才看得见。
    await userEvent.setup().click(
      await screen.findByRole('tab', { name: enUS.approvals.scope.completed }, WAIT),
    );
    const link = await screen.findByTestId('approval-link', {}, WAIT);
    expect(link).toHaveTextContent(REJECTED_REQUEST.docNo);
    // 状态在同一行的状态列，不在单据链接内部。
    const row = link.closest('tr') ?? link.closest('[role="row"]');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText(enUS.approvals.status.rejected))
      .toBeVisible();
  });

  it('HOM-008①②③：采购订单进提醒，天数取设置值，超期与即将到期分组', async () => {
    answer = (call) => {
      if (call.path === 'settings/reminder-days' && call.method === 'GET') {
        // 采购读 purchaseDelivery=5：非快捷钮 7/14/30，也非兜底 2。
        return { salesDelivery: 2, purchaseDelivery: 5 };
      }
      if (call.path === 'home/delivery-reminders') {
        const upcoming = call.query?.scope === 'upcoming';
        return {
          items: [{
            purchaseOrderId: upcoming ? 'p2' : 'p1',
            orderNo: upcoming ? 'CG-GAP-2' : 'CG-GAP-1',
            supplier: 'Sample supplier',
            baselineDate: '2026-11-20',
            overdueDays: upcoming ? -4 : 3,
            scope: upcoming ? 'upcoming' : 'overdue',
          }],
          total: 1,
        };
      }
      return notFound();
    };
    await renderAt(
      <Routes>
        <Route path='/main' element={<DeliveryReminders />} />
      </Routes>,
      '/main',
      purchaseOnly,
    );
    const block = await screen.findByTestId('home-delivery-reminders', {}, WAIT);
    await waitFor(
      () => expect(
        calls().some((call) =>
          call.path === 'home/delivery-reminders' &&
          call.query?.kind === 'purchase' &&
          call.query?.scope === 'overdue' &&
          call.query?.days === '5'),
      ).toBe(true),
      WAIT,
    );
    const overdue = await within(block).findByRole(
      'link', { name: `Open order CG-GAP-1` }, WAIT,
    );
    expect(overdue).toHaveAttribute('href', '/purchase-orders/p1');
    expect(within(block).getByText('Sample supplier')).toBeVisible();
    expect(
      within(block).getByRole('button', { name: enUS.homeDelivery.scopeOverdue }),
    ).toHaveAttribute('aria-pressed', 'true');

    await userEvent.setup().click(
      within(block).getByRole('button', { name: enUS.homeDelivery.scopeUpcoming }),
    );
    await waitFor(
      () => expect(
        calls().some((call) =>
          call.path === 'home/delivery-reminders' &&
          call.query?.kind === 'purchase' &&
          call.query?.scope === 'upcoming' &&
          call.query?.days === '5'),
      ).toBe(true),
      WAIT,
    );
    expect(
      await within(block).findByRole('link', { name: `Open order CG-GAP-2` }, WAIT),
    ).toHaveAttribute('href', '/purchase-orders/p2');
    expect(
      within(block).getByRole('button', { name: enUS.homeDelivery.scopeUpcoming }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('HOM-008②：销售与采购各读自己的天数，切换 kind 后新天数生效', async () => {
    answer = (call) => {
      if (call.path === 'settings/reminder-days' && call.method === 'GET') {
        // 对照组：两组值必须不同。销售 2 与兜底相同，采购 5 才能验出按 kind 取组。
        return { salesDelivery: 2, purchaseDelivery: 5 };
      }
      if (call.path === 'home/delivery-reminders') return { items: [], total: 0 };
      return notFound();
    };
    const bothKinds: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [{
        resource: { type: 'composite', id: 'salesOrders' },
        actions: ['ledgerView'],
      }, {
        resource: { type: 'composite', id: 'purchaseOrders' },
        actions: ['ledgerView'],
      }],
    };
    const lastReminder = (): ApiCall | undefined =>
      calls().filter((call) => call.path === 'home/delivery-reminders').at(-1);

    await renderAt(
      <Routes>
        <Route path='/main' element={<DeliveryReminders />} />
      </Routes>,
      '/main',
      bothKinds,
    );
    const block = await screen.findByTestId('home-delivery-reminders', {}, WAIT);
    await waitFor(() => {
      expect(lastReminder()?.query?.kind).toBe('sales');
      expect(lastReminder()?.query?.days).toBe('2');
    }, WAIT);

    const user = userEvent.setup();
    await user.click(
      within(block).getByRole('button', { name: enUS.homeDelivery.kindPurchase }),
    );
    await waitFor(() => {
      expect(lastReminder()?.query?.kind).toBe('purchase');
      expect(lastReminder()?.query?.days).toBe('5');
    }, WAIT);

    // 切回销售必须重新取回销售那组，不能沿用采购的 5。
    await user.click(
      within(block).getByRole('button', { name: enUS.homeDelivery.kindSales }),
    );
    await waitFor(() => {
      expect(lastReminder()?.query?.kind).toBe('sales');
      expect(lastReminder()?.query?.days).toBe('2');
    }, WAIT);
  });
});
