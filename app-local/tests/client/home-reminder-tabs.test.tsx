import { apiClientToken } from '@nocobase/app-client';
import {
  AuthorizationClient,
  authorizationClientToken,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_REMINDER_DAYS,
  REMINDER_TABS,
  WIDGET_PREFERENCES_VERSION,
} from '../../client/pages/home/dashboard-config.js';
import enUS from '../../client/locales/en-US.js';
import { Dashboard } from '../../client/pages/home/dashboard.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-086 复刻补齐（RS-HOM-007）：八个提醒页签。断言按「每个页签都能切、请求带的编号正确、
 * 空态有图标和下一步入口」写；拿掉页签、拿掉空态入口或改错查询参数都必须变红。
 */
const T = 15_000;
const WAIT = { timeout: T };
const calls: ApiCall[] = [];
let rows: readonly {
  id: string;
  label: string;
  party: string | null;
  date: string;
  overdueDays: number;
  href: string;
}[] = [];
let reminderDays: number | undefined;
/** 无数据源页签由响应标记驱动，前端文案不能靠空数组猜。 */
let noDataSourceTab: string | undefined;
let settings: Record<string, number> = {};

const api = vi.fn((call: ApiCall) => {
  calls.push(call);
  if (call.path === 'authorization/permissions') {
    return { data: { unrestricted: true, permissions: [] } };
  }
  if (call.path === 'settings/reminder-days') return settings;
  if (call.path === 'home/reminders') {
    const tab = String(call.query?.tab ?? '');
    const noDataSource = tab === noDataSourceTab;
    return {
      items: noDataSource ? [] : rows,
      total: noDataSource ? 0 : rows.length,
      noDataSource,
    };
  }
  return new Response(null, { status: 404 });
});

async function renderTabs(): Promise<void> {
  calls.length = 0;
  await renderWithApp(
    <Dashboard
      roleKey='staff'
      reminderDays={reminderDays}
      preference={{
        // 钉住版本：日程月历是新部件，别让它在这份只测提醒页签的偏好里补请求。
        version: WIDGET_PREFERENCES_VERSION,
        widgets: [{ id: 'reminderTabs', collapsed: false }],
      }}
    />,
    {
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app: { container: { singleton: (...args: unknown[]) => unknown } }) => {
        app.container.singleton(
          authorizationClientToken,
          (resolver: { resolve: (token: unknown) => unknown }) =>
            new AuthorizationClient(resolver.resolve(apiClientToken) as never),
        );
      },
    },
  );
}

const reminders = (): ApiCall[] => calls.filter((call) => call.path === 'home/reminders');

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  api.mockClear();
  rows = [];
  reminderDays = undefined;
  noDataSourceTab = undefined;
  settings = {};
});

describe('home eight reminder tabs (RS-HOM-007)', () => {
  it('renders all eight tabs from the fixed list', async () => {
    await renderTabs();
    const tablist = await screen.findByRole('tablist', {}, WAIT);
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(
      REMINDER_TABS.map((id) => enUS.dashboard.reminderTabs.tab[id]),
    );
    await waitFor(() => expect(reminders()).toHaveLength(1), WAIT);
    expect(reminders()[0].query).toMatchObject({
      tab: 'delivery',
      days: String(DEFAULT_REMINDER_DAYS),
    });
  });

  it('switches tabs and sends the selected tab id with the days', async () => {
    rows = [{
      id: 'r1', label: 'WO-1', party: null, date: '2026-12-01',
      overdueDays: 3, href: '/work-orders/r1',
    }];
    await renderTabs();
    await screen.findByRole('tablist', {}, WAIT);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: enUS.dashboard.reminderTabs.tab.workOrders }));
    await waitFor(() => expect(reminders().at(-1)?.query?.tab).toBe('workOrders'), WAIT);
    const panel = await screen.findByRole('tabpanel', {}, WAIT);
    const link = await within(panel).findByRole('link', { name: `Open order WO-1` }, WAIT);
    expect(link).toHaveAttribute('href', '/work-orders/r1');
    expect(within(panel).getByText(enUS.homeDelivery.overdueDays.replace('{{days}}', '3'))).toBeVisible();
  });

  it('uses the global reminder-days preference as the default days', async () => {
    reminderDays = 30;
    await renderTabs();
    await waitFor(() => expect(reminders()[0]?.query?.days).toBe('30'), WAIT);
  });

  it('shows an explained empty state with an icon and an entry, not a bare grey line', async () => {
    await renderTabs();
    const panel = await screen.findByRole('tabpanel', {}, WAIT);
    const empty = await within(panel).findByText(
      enUS.dashboard.reminderTabs.empty.delivery, {}, WAIT,
    );
    expect(empty).toBeVisible();
    expect(within(panel).getByText(enUS.dashboard.reminderTabs.emptyNext)).toBeVisible();
    // 项目里 Button 以 nativeButton={false} 渲染成链接时仍保留 button 角色（照 home-layout.test.tsx）。
    const entry = within(panel).getByRole('button', { name: enUS.dashboard.reminderTabs.open });
    expect(entry).toHaveAttribute('href', '/sales-orders');
    expect(entry.querySelector('svg')).not.toBeNull();
  });

  it('treats an empty response as a no-data state, not a stuck loading state', async () => {
    // 空数组是服务端明确回的「这个页签没有数据」，不是请求失败。
    await renderTabs();
    const panel = await screen.findByRole('tabpanel', {}, WAIT);
    expect(within(panel).queryByText('status.loading')).toBeNull();
    expect(reminders()).toHaveLength(1);
  });

  it('shows the no-data-source explanation for a marked tab, not the empty-list text', async () => {
    noDataSourceTab = 'expiring';
    await renderTabs();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: enUS.dashboard.reminderTabs.tab.expiring }));
    await waitFor(() => expect(reminders().at(-1)?.query?.tab).toBe('expiring'), WAIT);
    const panel = await screen.findByRole('tabpanel', {}, WAIT);
    expect(
      await within(panel).findByText(enUS.dashboard.reminderTabs.noDataSource, {}, WAIT),
    ).toBeVisible();
    expect(within(panel).queryByText(enUS.dashboard.reminderTabs.empty.expiring)).toBeNull();
    expect(
      within(panel).getByText(enUS.dashboard.reminderTabs.noDataSourceHint),
    ).toBeVisible();
  });

  it('shows operation reminder rows linking to the parent work order', async () => {
    rows = [{
      id: 'op-1', label: 'WO-1 · 车削', party: null, date: '2026-12-01',
      overdueDays: 2, href: '/work-orders/wo-1',
    }];
    await renderTabs();
    await screen.findByRole('tablist', {}, WAIT);
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: enUS.dashboard.reminderTabs.tab.operations }));
    await waitFor(() => expect(reminders().at(-1)?.query?.tab).toBe('operations'), WAIT);
    const panel = await screen.findByRole('tabpanel', {}, WAIT);
    const link = await within(panel).findByRole(
      'link', { name: 'Open order WO-1 · 车削' }, WAIT,
    );
    expect(link).toHaveAttribute('href', '/work-orders/wo-1');
    expect(within(panel).getByText(enUS.homeDelivery.overdueDays.replace('{{days}}', '2'))).toBeVisible();
  });

  it('reads the three reminder-day groups from settings, not a hardcoded default', async () => {
    // 用非默认值：设置 5/6/3 与页面快捷钮 7/14/30、兜底 7 都可区分。
    settings = { productionDelivery: 5, workOrder: 6, operation: 3 };
    await renderTabs();
    const user = userEvent.setup();
    for (const [tab, days] of [
      ['production', '5'], ['workOrders', '6'], ['operations', '3'],
    ] as const) {
      await user.click(screen.getByRole('tab', { name: enUS.dashboard.reminderTabs.tab[tab] }));
      await waitFor(
        () => expect(reminders().at(-1)?.query).toMatchObject({ tab, days }),
        WAIT,
      );
    }
  });
});
