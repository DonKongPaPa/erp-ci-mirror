import { apiClientToken } from '@nocobase/app-client';
import {
  AuthorizationClient,
  authorizationClientToken,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { WIDGET_PREFERENCES_VERSION } from '../../client/pages/home/dashboard-config.js';
import { Dashboard } from '../../client/pages/home/dashboard.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-HOM-006 日程提醒月历部件：数据源是已有的 GET /home/reminders
 * （销售 / 采购订单交期 + 待办到期），不新建表、不新增端点。
 * 用例全部用编造的日期与单号；月份标题按运行当天算，避免假时钟。
 */
const T = 15_000;
const WAIT = { timeout: T };

const pad = (value: number): string => String(value).padStart(2, '0');

const now = new Date();
const yearMonth = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const on15 = `${yearMonth}-15`;
const on20 = `${yearMonth}-20`;
const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
const monthCaption = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
}).format(now);

interface Row {
  readonly id: string;
  readonly label: string;
  readonly party: string | null;
  readonly date: string;
  readonly overdueDays: number;
  readonly href: string;
}

const row = (id: string, label: string, date: string): Row => ({
  id,
  label,
  party: null,
  date,
  overdueDays: 0,
  href: `/sales-orders/${id}`,
});

let deliveryRows: readonly Row[] = [];
let taskRows: readonly Row[] = [];
const calls: ApiCall[] = [];

function fetchAnswers(call: ApiCall) {
  calls.push(call);
  if (call.path === 'home/reminders') {
    if (call.query?.tab === 'tasks')
      return { items: taskRows, total: taskRows.length };
    if (call.query?.tab === 'delivery')
      return { items: deliveryRows, total: deliveryRows.length };
    return { items: [], total: 0 };
  }
  if (call.path.startsWith('approvals/')) return { data: [] };
  return new Response(null, { status: 404 });
}

async function renderHome(withTabs = false): Promise<void> {
  calls.length = 0;
  await renderWithApp(
    <Dashboard
      roleKey='staff'
      preference={{
        // 钉住当前版本：否则老偏好会把 financeStats / reminderTabs 一起补进来，
        // 那份 days=7 的提醒请求不是月历发的。
        version: WIDGET_PREFERENCES_VERSION,
        widgets: [
          { id: 'calendar', collapsed: false },
          ...(withTabs ? [{ id: 'reminderTabs', collapsed: false }] : []),
        ],
      }}
    />,
    {
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(fetchAnswers),
      services: (app: {
        container: { singleton: (...args: unknown[]) => unknown };
      }) => {
        app.container.singleton(
          authorizationClientToken,
          (resolver: { resolve: (token: unknown) => unknown }) =>
            new AuthorizationClient(resolver.resolve(apiClientToken) as never),
        );
      },
    },
  );
}

const calendarCalls = (): ApiCall[] =>
  calls.filter((call) => call.path === 'home/reminders');

/** 等某天的格子出现，再点它 —— 「格子在」不等于「事件已经装进来」。 */
async function dayButton(day: number): Promise<HTMLElement> {
  // react-day-picker 的 caption 有 aria-live 的过渡副本，按文本等它会抓到空壳；
  // 等真实日期格子出现才是稳定态。
  await waitFor(
    () =>
      expect(screen.getAllByTestId('home-calendar-day').length).toBeGreaterThan(
        0,
      ),
    WAIT,
  );
  const cell = (await screen.findAllByText(String(day), {}, WAIT)).find(
    (node) => node.closest('button')?.getAttribute('data-testid') === 'home-calendar-day',
  );
  expect(cell).toBeDefined();
  return cell!.closest('button') as HTMLElement;
}

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  deliveryRows = [];
  taskRows = [];
});

describe('home schedule calendar (RS-HOM-006)', () => {
  it('renders a month grid from the existing reminders endpoint', async () => {
    deliveryRows = [row('o1', 'SO-1', on15)];
    await renderHome();

    await waitFor(
      () => expect(document.body.textContent).toContain(monthCaption),
      WAIT,
    );
    await waitFor(
      () =>
        expect(screen.getAllByTestId('home-calendar-day')).toHaveLength(
          daysInMonth,
        ),
      WAIT,
    );
    // 数据源钉值：交期与待办两份都用 99 天窗口，才盖得住整月。
    await waitFor(
      () =>
        expect(
          ['delivery', 'tasks'].every((tab) =>
            calendarCalls().some((call) => call.query?.tab === tab),
          ),
        ).toBe(true),
      WAIT,
    );
    for (const call of calendarCalls()) expect(call.query?.days).toBe('99');
  });

  it('marks the days that carry events', async () => {
    deliveryRows = [row('o1', 'SO-1', on15), row('o2', 'SO-2', on15)];
    taskRows = [row('t1', 'TASK-1', on20)];
    await renderHome();

    await waitFor(
      () =>
        expect(screen.getAllByTestId('home-calendar-day-count')).toHaveLength(2),
      WAIT,
    );
    const cell15 = await dayButton(15);
    const cell20 = await dayButton(20);
    const cell10 = await dayButton(10);
    await waitFor(
      () =>
        expect(
          within(cell15).getByTestId('home-calendar-day-count'),
        ).toHaveTextContent('2'),
      WAIT,
    );
    await waitFor(
      () =>
        expect(
          within(cell20).getByTestId('home-calendar-day-count'),
        ).toHaveTextContent('1'),
      WAIT,
    );
    await waitFor(
      () =>
        expect(
          within(cell10).queryByTestId('home-calendar-day-count'),
        ).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('lists the events of the day that was clicked', async () => {
    deliveryRows = [row('o1', 'SO-1', on15), row('o2', 'SO-2', on15)];
    taskRows = [row('t1', 'TASK-1', on20)];
    await renderHome();
    const user = userEvent.setup();

    await waitFor(
      () =>
        expect(screen.getAllByTestId('home-calendar-day-count')).toHaveLength(2),
      WAIT,
    );
    await user.click(await dayButton(15));
    const detail = await screen.findByTestId('home-calendar-day-detail', {}, WAIT);
    expect(await within(detail).findByText('SO-1', {}, WAIT)).toBeVisible();
    expect(await within(detail).findByText('SO-2', {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(within(detail).queryByText('TASK-1')).not.toBeInTheDocument(),
      WAIT,
    );

    await user.click(await dayButton(20));
    expect(await within(detail).findByText('TASK-1', {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(within(detail).queryByText('SO-1')).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('shows an empty state for a month with no events', async () => {
    await renderHome();

    const empty = await screen.findByTestId('home-calendar-empty', {}, WAIT);
    expect(within(empty).getByText(enUS.dashboard.calendar.emptyMonth)).toBeVisible();
    // 请求真的发出过；不是没装配就直接画空态。
    await waitFor(
      () =>
        expect(
          ['delivery', 'tasks'].every((tab) =>
            calendarCalls().some((call) => call.query?.tab === tab),
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryAllByTestId('home-calendar-day-count')).toHaveLength(0);
  });

  it('keeps the eight reminder tabs working beside the calendar', async () => {
    deliveryRows = [row('o1', 'SO-1', on15)];
    await renderHome(true);

    const tablist = await screen.findByRole('tablist', {}, WAIT);
    expect(within(tablist).getAllByRole('tab')).toHaveLength(8);
    const user = userEvent.setup();
    await user.click(
      within(tablist).getByRole('tab', {
        name: enUS.dashboard.reminderTabs.tab.workOrders,
      }),
    );
    await waitFor(
      () =>
        expect(
          calendarCalls().some((call) => call.query?.tab === 'workOrders'),
        ).toBe(true),
      WAIT,
    );
    await waitFor(
      () => expect(document.body.textContent).toContain(monthCaption),
      WAIT,
    );
  });
});
