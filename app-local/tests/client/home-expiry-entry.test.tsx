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
  REMINDER_TABS,
  WIDGET_PREFERENCES_VERSION,
  type ReminderTab,
} from '../../client/pages/home/dashboard-config.js';
import enUS from '../../client/locales/en-US.js';
import { Dashboard } from '../../client/pages/home/dashboard.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-HOM-013：首页「临期 / 到期」两个提醒入口要进批次查询页，不是物品列表。
 * 批次查询页现有筛选是出库日期区间、列里也没有剩余天数，所以本片只管跳转目标；
 * 筛选与列属于另一张片的契约，这里不替它加断言。
 */
const T = 15_000;
const WAIT = { timeout: T };
const calls: ApiCall[] = [];

const api = vi.fn((call: ApiCall) => {
  calls.push(call);
  if (call.path === 'authorization/permissions') {
    return { data: { unrestricted: true, permissions: [] } };
  }
  if (call.path === 'home/reminders') {
    const tab = String(call.query?.tab ?? '');
    return {
      items: [], total: 0,
      // 服务端对没有数据源的页签显式打标记，入口测试照真实回包来。
      noDataSource: tab === 'expiring' || tab === 'expired',
    };
  }
  return new Response(null, { status: 404 });
});

const reminders = (): ApiCall[] => calls.filter((call) => call.path === 'home/reminders');

async function renderTabs(): Promise<void> {
  calls.length = 0;
  await renderWithApp(
    <Dashboard
      roleKey='staff'
      preference={{
        // 钉住版本：新加的日程月历不会被塞进这份只测提醒页签的偏好里。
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

/** 切页签后等到该页签自己的空态真的出现，避免读到上一个页签残留的入口。 */
async function openEmptyEntry(tab: ReminderTab): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: enUS.dashboard.reminderTabs.tab[tab] }));
  await waitFor(() => expect(reminders().at(-1)?.query?.tab).toBe(tab), WAIT);
  const panel = await screen.findByRole('tabpanel', {}, WAIT);
  const noDataSource = tab === 'expiring' || tab === 'expired';
  await within(panel).findByText(
    noDataSource
      ? enUS.dashboard.reminderTabs.noDataSource
      : enUS.dashboard.reminderTabs.empty[tab],
    {}, WAIT,
  );
  return within(panel).getByRole('button', { name: enUS.dashboard.reminderTabs.open });
}

const OTHER_ENTRIES: readonly (readonly [ReminderTab, string])[] = [
  ['delivery', '/sales-orders'],
  ['tasks', '/approvals/tasks'],
  ['production', '/work-orders'],
  ['workOrders', '/work-orders'],
  ['operations', '/work-reports'],
  ['returns', '/purchase-orders'],
];

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  api.mockClear();
});

describe('home expiry entry routing (RS-HOM-013)', () => {
  it('sends the expiring entry to the batch query page, not the item list', async () => {
    await renderTabs();
    const entry = await openEmptyEntry('expiring');
    expect(entry).toHaveAttribute('href', '/batch-query');
    expect(entry).not.toHaveAttribute('href', '/items');
  });

  it('sends the expired entry to the batch query page, not the item list', async () => {
    await renderTabs();
    const entry = await openEmptyEntry('expired');
    expect(entry).toHaveAttribute('href', '/batch-query');
    expect(entry).not.toHaveAttribute('href', '/items');
  });

  it('keeps the other six tab entries pointing at their existing pages', async () => {
    expect(OTHER_ENTRIES.map(([tab]) => tab)).toEqual(
      REMINDER_TABS.filter((tab) => tab !== 'expiring' && tab !== 'expired'),
    );
    await renderTabs();
    for (const [tab, href] of OTHER_ENTRIES) {
      const entry = await openEmptyEntry(tab);
      expect(entry).toHaveAttribute('href', href);
    }
  });
});
