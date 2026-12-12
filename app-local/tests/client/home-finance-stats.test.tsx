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
import { beforeEach, describe, expect, it } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { Dashboard } from '../../client/pages/home/dashboard.js';
import { statsPeriodRange } from '../../client/pages/home/dashboard-config.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-086 复刻补齐（RS-HOM-001）：首页销售收入与采购支出统计卡。
 * 两张卡各按财务单据的读动作显隐（2026-12-02 裁决①：金额不叠订单价格动作）；
 * 金额来自 /home/finance-stats，时间档切换带着新的起止日期重新请求；
 * 两份读都没有时整块不渲染、不发请求；默认位置只给 root/finance，
 * 其他角色被配进仪表盘后同样可见（裁决③的确认用例）。
 */
const T = 15_000;
const WAIT = { timeout: T };

const composite = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
/** 财务读两份都有的会话（金额由服务端按价格动作裁剪，这里是渲染与请求口径）。 */
const financeReader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [composite('incomeRecords', ['view']), composite('expenses', ['view'])],
};
/** 只持收入读：看不到采购支出卡。 */
const incomeOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [composite('incomeRecords', ['view'])],
};
/** 两份都没有：整块不渲染。 */
const outsider: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [],
};

let permissions: AuthorizationSnapshot;
let statsBody: Record<string, unknown> | undefined;
const calls: ApiCall[] = [];

function fetchAnswers(call: ApiCall) {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'home/finance-stats') {
    return statsBody ?? { salesRevenue: 1234.5, purchaseExpense: 678.9, currency: 'CNY' };
  }
  if (call.path.startsWith('approvals/')) return { data: [] };
  return new Response(null, { status: 404 });
}

function registerAuthorization(app: { container: { singleton: (...args: unknown[]) => unknown } }) {
  app.container.singleton(
    authorizationClientToken,
    (resolver: { resolve: (token: unknown) => unknown }) =>
      new AuthorizationClient(resolver.resolve(apiClientToken) as never),
  );
}

async function renderDashboard(
  snapshot: AuthorizationSnapshot,
  options: {
    readonly roleKey?: string;
    readonly preference?: { readonly widgets: readonly { readonly id: 'financeStats'; readonly collapsed: boolean }[] };
  } = {},
) {
  permissions = snapshot;
  calls.length = 0;
  return renderWithApp(
    <Dashboard
      roleKey={options.roleKey ?? 'finance'}
      preference={options.preference}
    />,
    {
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(fetchAnswers),
      services: registerAuthorization,
    },
  );
}

const statCalls = (): ApiCall[] =>
  calls.filter((call) => call.path === 'home/finance-stats');

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  statsBody = undefined;
});

describe('home finance stats (RS-HOM-001)', () => {
  it('renders both cards with the amounts and requests the current month range', async () => {
    const range = statsPeriodRange('month', new Date());
    await renderDashboard(financeReader);

    const block = await screen.findByTestId('home-finance-stats', {}, WAIT);
    const sales = within(block).getByTestId('finance-stats-salesRevenue');
    expect(within(sales).getByText(enUS.dashboard.stats.salesRevenue)).toBeVisible();
    expect(await within(sales).findByText(/1,234\.50/u, {}, WAIT)).toBeVisible();
    const purchase = within(block).getByTestId('finance-stats-purchaseExpense');
    expect(within(purchase).getByText(enUS.dashboard.stats.purchaseExpense)).toBeVisible();
    expect(await within(purchase).findByText(/678\.90/u, {}, WAIT)).toBeVisible();

    const asked = statCalls();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.query).toEqual({ from: range.from, to: range.to });
  });

  it('switches the period and asks again with the new range', async () => {
    const user = userEvent.setup();
    const range = statsPeriodRange('lastMonth', new Date());
    await renderDashboard(financeReader);
    await screen.findByTestId('home-finance-stats', {}, WAIT);

    await user.click(
      within(
        screen.getByTestId('finance-stats-salesRevenue'),
      ).getByRole('button', { name: enUS.dashboard.stats.period.lastMonth }),
    );
    await waitFor(
      () => {
        const asked = statCalls();
        expect(asked.length).toBeGreaterThanOrEqual(2);
        expect(asked.at(-1)?.query).toEqual({ from: range.from, to: range.to });
      },
      WAIT,
    );
  });

  it('hides the expense card for a session holding only the income read', async () => {
    await renderDashboard(incomeOnly);
    const block = await screen.findByTestId('home-finance-stats', {}, WAIT);
    expect(
      within(block).getByTestId('finance-stats-salesRevenue'),
    ).toBeVisible();
    expect(
      within(block).queryByTestId('finance-stats-purchaseExpense'),
    ).not.toBeInTheDocument();
  });

  it('shows the card for another role once it is configured into that dashboard', async () => {
    // 裁决③确认：默认位置只给 root/finance，但显隐只由财务读动作控制 ——
    // 管理员把卡配进别的角色的仪表盘（账户偏好）后，同样要能看到。
    await renderDashboard(financeReader, {
      roleKey: 'sales',
      preference: { widgets: [{ id: 'financeStats', collapsed: false }] },
    });
    const block = await screen.findByTestId('home-finance-stats', {}, WAIT);
    expect(
      within(block).getByTestId('finance-stats-salesRevenue'),
    ).toBeVisible();
    expect(
      within(block).getByTestId('finance-stats-purchaseExpense'),
    ).toBeVisible();
    expect(statCalls()).toHaveLength(1);
  });

  it('renders nothing and asks nothing without either finance read', async () => {
    await renderDashboard(outsider);
    // 稳定态：授权回包已经到、工作台已按它渲染完（调整按钮 + 待办磁贴）。
    expect(
      await screen.findByRole('button', { name: enUS.dashboard.adjust }, WAIT),
    ).toBeVisible();
    await waitFor(
      () =>
        expect(
          calls.some((call) => call.path === 'authorization/permissions'),
        ).toBe(true),
      WAIT,
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      screen.queryByTestId('home-finance-stats'),
    ).not.toBeInTheDocument();
    expect(statCalls()).toHaveLength(0);
  });
});
