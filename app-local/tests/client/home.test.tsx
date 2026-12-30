import { apiClientToken } from '@nocobase/app-client';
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
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ROLE_DEFAULTS, WIDGETS } from '../../client/pages/home/dashboard-config.js';
import enUS from '../../client/locales/en-US.js';
import { Dashboard } from '../../client/pages/home/dashboard.js';
import HomePage from '../../client/pages/home/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

const T = 15_000;
const WAIT = { timeout: T };
const granted: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'page', id: 'purchaseOrders' }, actions: ['access'] },
    { resource: { type: 'page', id: 'purchaseRequests' }, actions: ['access'] },
    {
      resource: { type: 'composite', id: 'salesOrders' },
      actions: ['ledgerView'],
    },
  ],
};
const restricted: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'page', id: 'purchaseOrders' }, actions: ['access'] },
  ],
};
const root: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
/** R-086 第三批复刻：库存状态入口要 page stock（部件显示条件）与 page items（入口条件）。 */
const stockReader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'page', id: 'stock' }, actions: ['access'] },
    { resource: { type: 'page', id: 'items' }, actions: ['access'] },
  ],
};

const calls: ApiCall[] = [];
let permissions: AuthorizationSnapshot;
/** 接口只回 data、没有 total：卡片必须按可见行数显示（R-审核 首页卡片）。 */
let approvalsRows: Readonly<Record<string, readonly { id: string }[]>> = {};

/**
 * 真实条数：给了就让回包带 `meta.total`，`data` 仍是端点默认的一页（最多 20 行）。
 * 不给时回包没有 `meta`，卡片回落到按 `data` 的行数显示。
 */
let approvalsTotals: Readonly<Record<string, number>> = {};

function fetchAnswers(call: ApiCall) {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path.startsWith('approvals/')) {
    const key = call.path.split('?')[0]!;
    const total = approvalsTotals[key];
    if (total === undefined) return { data: approvalsRows[key] ?? [] };
    return { data: (approvalsRows[key] ?? []).slice(0, 20), meta: { total } };
  }
  return new Response(null, { status: 404 });
}

function registerAuthorization(app: { container: { singleton: (...args: unknown[]) => unknown } }) {
  // The test application provides the API client; this test supplies the real authorization client with a fixture snapshot.
  app.container.singleton(
    authorizationClientToken,
    (resolver: { resolve: (token: unknown) => unknown }) =>
      new AuthorizationClient(resolver.resolve(apiClientToken) as never),
  );
}

async function renderDashboard(snapshot: AuthorizationSnapshot) {
  permissions = snapshot;
  calls.length = 0;
  return renderWithApp(<Dashboard roleKey='purchase' />, {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
    fetch: answerApi(fetchAnswers),
    services: registerAuthorization,
  });
}

async function renderHome(snapshot: AuthorizationSnapshot) {
  permissions = snapshot;
  calls.length = 0;
  return renderWithApp(<HomePage />, {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
    fetch: answerApi(fetchAnswers),
    services: registerAuthorization,
  });
}

function renderControlledDashboard(snapshot: AuthorizationSnapshot, ui: ReactNode) {
  permissions = snapshot;
  calls.length = 0;
  return renderWithApp(ui, {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
    fetch: answerApi(fetchAnswers),
    services: registerAuthorization,
  });
}

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  approvalsRows = {};
  approvalsTotals = {};
});

describe('home workbench (R-086)', () => {
  it('opens on a workbench, not the framework introduction', async () => {
    await renderHome(root);
    expect(
      await screen.findByRole('button', { name: enUS.dashboard.adjust }, WAIT),
    ).toBeVisible();
    expect(
      screen.getByRole('heading', { name: enUS.dashboard.widgets.quickActions }),
    ).toBeVisible();
    expect(screen.queryByText(enUS.home.title)).not.toBeInTheDocument();
  });

  it('counts the rows in data when the approval endpoints return no total', async () => {
    const tasks = Array.from({ length: 3 }, (_, index) => ({ id: `t${index}` }));
    const mine = Array.from({ length: 5 }, (_, index) => ({ id: `m${index}` }));
    approvalsRows = { 'approvals/tasks': tasks, 'approvals/mine': mine };
    await renderHome(root);
    const tiles = await screen.findByTestId('my-tasks-tiles', {}, WAIT);
    const links = within(tiles).getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(within(links[0]).getByText('3')).toBeVisible();
    expect(within(links[1]).getByText('5')).toBeVisible();
    // 回包里没有 total 这个键，防的是「测试夹具带 total 把 bug 盖住」。
    expect(calls.filter((call) => call.path.startsWith('approvals/'))).toHaveLength(2);
  });

  /**
   * 待办超过一页（端点默认 20 行）时，卡片要显示真实条数，不是这一页的行数。
   * 端点回的 `meta.total` 是按权限裁剪、可见性过滤之后的总数。
   */
  it('shows the real totals from meta.total when the lists exceed one page', async () => {
    approvalsRows = {
      'approvals/mine': Array.from({ length: 20 }, (_, index) => ({ id: `m${index}` })),
      'approvals/tasks': Array.from({ length: 20 }, (_, index) => ({ id: `t${index}` })),
    };
    approvalsTotals = { 'approvals/mine': 21, 'approvals/tasks': 21 };
    await renderHome(root);
    const tiles = await screen.findByTestId('my-tasks-tiles', {}, WAIT);
    const links = within(tiles).getAllByRole('link');
    expect(within(links[0]).getByText('21')).toBeVisible();
    expect(within(links[1]).getByText('21')).toBeVisible();
    // 两个卡片都向端点要计数，不把整份明细拉回来。查询串由 API 客户端拆进 `query`。
    const asked = calls.filter((call) => call.path.startsWith('approvals/'));
    expect(asked).toHaveLength(2);
    for (const call of asked) {
      expect(call.path).toMatch(/^approvals\/(mine|tasks)$/u);
      expect(call.query?.countOnly).toBe('true');
    }
  });

  /**
   * 审计矩阵里 11 个演示账号的「我的申请 / 我的审批」列表条数。
   * 端点按权限裁剪后只回 data，卡片必须逐账号和列表同数，不能恒为 0。
   */
  it.each([
    ['quality_manager', 0, 0],
    ['quality_inspector', 0, 0],
    ['dept_manager', 0, 0],
    ['staff', 5, 5],
    ['warehouse', 0, 0],
    ['purchase', 0, 0],
    ['sales', 0, 0],
    ['finance', 0, 0],
    ['planning', 1, 0],
    ['craft', 0, 0],
    ['production', 0, 0],
  ] as const)('shows the list row counts for demo account %s', async (_role, mine, tasks) => {
    const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `${_role}-${index}` }));
    approvalsRows = {
      'approvals/mine': rows(mine),
      'approvals/tasks': rows(tasks),
    };
    await renderHome(root);
    const tiles = await screen.findByTestId('my-tasks-tiles', {}, WAIT);
    const links = within(tiles).getAllByRole('link');
    // 两个数字分别等于该账号打开两个列表时看到的条数。
    expect(within(links[0]).getByText(String(tasks))).toBeVisible();
    expect(within(links[1]).getByText(String(mine))).toBeVisible();
  });

  it('renders only quick actions the viewer is authorized to use', async () => {
    await renderDashboard(granted);
    expect(
      await screen.findByRole(
        'link',
        { name: enUS.dashboard.quick.newPurchaseOrder },
        WAIT,
      ),
    ).toBeVisible();
    expect(
      screen.getByRole('link', { name: enUS.dashboard.quick.newPurchaseRequest }),
    ).toBeVisible();
    expect(
      screen.queryByRole('link', { name: enUS.dashboard.quick.orderReview }),
    ).not.toBeInTheDocument();
    expect(calls.some((call) => call.path.includes('order-ledger'))).toBe(false);
  });

  it('RS-HOM-003：库存状态三个入口带 URL 筛选，没 page items 时不出现', async () => {
    const preference = {
      widgets: [{ id: 'inventoryShortcuts' as const, collapsed: false }],
    };
    const first = await renderControlledDashboard(
      stockReader,
      <Dashboard roleKey='warehouse' preference={preference} />,
    );
    expect(
      await screen.findByRole(
        'link',
        { name: enUS.dashboard.inventory.belowMin },
        WAIT,
      ),
    ).toHaveAttribute('href', '/items?stockStatus=belowMin');
    expect(
      screen.getByRole('link', { name: enUS.dashboard.inventory.aboveMax }),
    ).toHaveAttribute('href', '/items?stockStatus=aboveMax');
    expect(
      screen.getByRole('link', { name: enUS.dashboard.inventory.negative }),
    ).toHaveAttribute('href', '/items?stockStatus=negative');
    first.unmount();

    // 只有 page stock（部件显示条件过）但没有 page items：三个入口都不画。
    const noItems = await renderControlledDashboard(
      {
        unrestricted: false,
        permissions: [
          { resource: { type: 'page', id: 'stock' }, actions: ['access'] },
        ],
      },
      <Dashboard roleKey='warehouse' preference={preference} />,
    );
    expect(
      await screen.findByTestId('inventory-shortcuts-grid', {}, WAIT),
    ).toBeVisible();
    expect(
      screen.queryByRole('link', { name: enUS.dashboard.inventory.belowMin }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: enUS.dashboard.inventory.negative }),
    ).not.toBeInTheDocument();
    noItems.unmount();
  });

  it('drops preference entries the role does not allow and widgets whose condition is denied', async () => {
    await renderControlledDashboard(
      restricted,
      <Dashboard
        roleKey='purchase'
        preference={{
          widgets: [
            { id: 'inventoryShortcuts', collapsed: false },
            { id: 'deliveryReminders', collapsed: false },
            { id: 'quickActions', collapsed: false },
          ],
        }}
      />,
    );
    expect(
      await screen.findByText(enUS.dashboard.widgets.quickActions, {}, WAIT),
    ).toBeVisible();
    expect(
      screen.queryByText(enUS.dashboard.widgets.inventoryShortcuts),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-delivery-reminders')).not.toBeInTheDocument();
    await waitFor(
      () => {
        expect(calls.some((call) => call.path === 'home/delivery-reminders')).toBe(
          false,
        );
      },
      WAIT,
    );
  });

  it.each(['sales', 'planning'] as const)(
    'shows one delivery reminders widget for %s even when the preference repeats its id',
    async (role) => {
      expect(
        ROLE_DEFAULTS[role].filter((id) => id === 'deliveryReminders'),
      ).toHaveLength(1);
      await renderControlledDashboard(granted, (
        <Dashboard
          roleKey={role}
          preference={{
            widgets: [
              { id: 'deliveryReminders', collapsed: false },
              { id: 'deliveryReminders', collapsed: false },
            ],
          }}
        />
      ));
      const widget = await screen.findByTestId('home-delivery-reminders', {}, WAIT);
      expect(screen.getAllByTestId('home-delivery-reminders')).toHaveLength(1);
      expect(widget.querySelectorAll('h2')).toHaveLength(0);
      expect(
        screen.getAllByRole('heading', {
          name: enUS.dashboard.widgets.deliveryReminders,
        }),
      ).toHaveLength(1);
    },
  );

  it('adjusts the widget list and restores the role default', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    await renderControlledDashboard(
      root,
      <Dashboard roleKey='root' onChange={onChange} />,
    );
    await user.click(
      await screen.findByRole('button', { name: enUS.dashboard.adjust }, WAIT),
    );
    const panel = await screen.findByRole(
      'dialog',
      { name: enUS.dashboard.adjustTitle },
      WAIT,
    );
    expect(panel.querySelectorAll('input[type="checkbox"]')).toHaveLength(WIDGETS.length);

    await user.click(
      screen.getByRole('checkbox', { name: enUS.dashboard.widgets.myTasks }),
    );
    expect(onChange).toHaveBeenCalledWith({
      widgets: [
        { id: 'quickActions', collapsed: false },
        { id: 'financeStats', collapsed: false },
        { id: 'deliveryReminders', collapsed: false },
        { id: 'favoriteReports', collapsed: false },
        { id: 'inventoryShortcuts', collapsed: false },
        { id: 'reminderTabs', collapsed: false },
        { id: 'calendar', collapsed: false },
      ],
    });

    onChange.mockClear();
    await user.click(
      screen.getAllByRole('button', { name: enUS.dashboard.moveUp })[1],
    );
    expect(onChange).toHaveBeenCalled();

    onChange.mockClear();
    await user.click(screen.getByRole('button', { name: enUS.dashboard.reset }));
    expect(onChange).toHaveBeenCalledWith(undefined);
  });
});

describe('财务首页快捷入口（r4 B1-F07 / B3-F09）', () => {
  const financePages: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      { resource: { type: 'page', id: 'receivableRecons' }, actions: ['access'] },
      { resource: { type: 'page', id: 'payableRecons' }, actions: ['access'] },
      { resource: { type: 'page', id: 'saleInvoiceRecords' }, actions: ['access'] },
      { resource: { type: 'page', id: 'expenses' }, actions: ['access'] },
      { resource: { type: 'page', id: 'financeRequests' }, actions: ['access'] },
    ],
  };
  const quickOnly = {
    widgets: [{ id: 'quickActions' as const, collapsed: false }],
  };

  it('B1-F07：对账入口指向应收对账单页面，不再指向请款页', async () => {
    await renderControlledDashboard(
      financePages,
      <Dashboard roleKey='finance' preference={quickOnly} />,
    );
    const link = await screen.findByRole(
      'link', { name: enUS.dashboard.quick.receivableRecons }, WAIT,
    );
    expect(link).toHaveAttribute('href', '/receivable-recons');
    const hrefs = screen.getAllByRole('link').map((entry) => entry.getAttribute('href'));
    expect(hrefs).not.toContain('/finance-requests');
  });

  it('B3-F09：开票记录、应收对账单、应付对账单三个入口都能直达', async () => {
    await renderControlledDashboard(
      financePages,
      <Dashboard roleKey='finance' preference={quickOnly} />,
    );
    expect(
      await screen.findByRole('link', { name: enUS.dashboard.quick.saleInvoiceRecords }, WAIT),
    ).toHaveAttribute('href', '/sale-invoice-records');
    expect(
      screen.getByRole('link', { name: enUS.dashboard.quick.receivableRecons }),
    ).toHaveAttribute('href', '/receivable-recons');
    expect(
      screen.getByRole('link', { name: enUS.dashboard.quick.payableRecons }),
    ).toHaveAttribute('href', '/payable-recons');
  });
});
