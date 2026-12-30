import { apiClientToken } from '@nocobase/app-client';
import { authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import OperationLogsPage from '../../client/pages/settings/operation-logs.js';

/** R-079 全局查询页：表格、秒级时间、可搜索的筛选与详情。假接口逐键照 operation-logs-schemas.ts。 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-28T08:00:00.000Z';
const OLD = '2026-11-27T08:00:00.000Z';
const NOW_SECONDS = '2026-11-28 16:00:00';

interface Log {
  readonly id: string;
  readonly at: string;
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly docType: string;
  readonly docId: string | null;
  readonly docNo: string | null;
  readonly action: string;
  readonly changeSummary: unknown;
  readonly reason: string | null;
  readonly requestId: string;
}

const log = (id: string, at: string, overrides: Partial<Log> = {}): Log => ({
  id,
  at,
  actor: { actorId: 'u1', actorName: 'Sample Operator' },
  docType: 'purchaseOrders',
  docId: 'o1',
  docNo: `PO-${id}`,
  action: 'submit',
  changeSummary: null,
  reason: null,
  requestId: `req-${id}`,
  ...overrides,
});

const pageOf = (
  items: readonly Log[],
  total: number,
  pageNumber = 1,
  pageSize = 20,
) => ({ items, total, page: pageNumber, pageSize });

const namespace = '@nocobase/operation-logs-pages-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};
const options = { namespace, namespaces };

let forcedStatus: number | undefined;
let optionsStatus: number | undefined;
let optionsResponse: { docTypes: string[]; actions: string[] };
let firstPage: ReturnType<typeof pageOf>;
let secondPage: ReturnType<typeof pageOf>;
let permissions: AuthorizationSnapshot;

const api = vi.fn((call: ApiCall) => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'operation-logs/options') {
    if (optionsStatus !== undefined)
      return new Response(null, { status: optionsStatus });
    return optionsResponse;
  }
  if (call.path === 'operation-logs/query') {
    if (forcedStatus !== undefined)
      return new Response(null, { status: forcedStatus });
    return call.query?.page === '2' ? secondPage : firstPage;
  }
  if (call.path.startsWith('operation-logs/doc/')) {
    return firstPage;
  }
  if (call.path === 'person-options') {
    const q = String(call.query?.q ?? '').toLowerCase();
    const userId = String(call.query?.userId ?? '');
    const matches =
      (q !== '' && 'sample operator'.includes(q)) || userId === 'u1';
    const items = matches
      ? [
          {
            userId: 'u1',
            name: 'Sample Operator',
            departmentId: null,
            departmentName: null,
          },
        ]
      : [];
    return { items, total: items.length };
  }
  return new Response(null, { status: 404 });
});
const getSession = vi.fn(async () => ({ data: null }));

const base: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'operationLogs' },
      actions: ['query'],
    },
    {
      resource: { type: 'composite', id: 'bizOptions' },
      actions: ['view'],
    },
  ],
};

function callsOf(pathPart: string): ApiCall[] {
  return api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.path.includes(pathPart));
}

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <output data-testid='location-search'>{location.search}</output>;
}

function locationParams(): URLSearchParams {
  return new URLSearchParams(
    screen.getByTestId('location-search')?.textContent ?? '',
  );
}

function stubPhoneViewport(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width: 767px'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }));
}

/** 宽视口：卡片形态只由容器宽度决定（模拟放大 150% 时 960×600 的容器变窄）。 */
function stubWideViewport(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }));
}

/** jsdom 没有布局：给每个被观察的容器报同一个内容盒宽度。 */
function stubContainerWidth(width: number): void {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element): void {
        this.callback(
          [
            {
              target,
              contentRect: { width },
            } as unknown as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver,
        );
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );
}

async function renderGlobal(
  locale: 'en-US' | 'zh-CN' = 'en-US',
  route = '/settings/operation-logs',
) {
  permissions = base;
  return renderWithApp(
    <>
      <LocationProbe />
      <OperationLogsPage />
    </>,
    {
      ...options,
      locale,
      route,
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

async function lastQueryCall(): Promise<ApiCall> {
  await waitFor(() => expect(callsOf('operation-logs/query').length).toBeGreaterThan(0), WAIT);
  return callsOf('operation-logs/query').at(-1)!;
}

describe('global operation log query page (R-079)', () => {
  beforeEach(() => {
    api.mockClear();
    forcedStatus = undefined;
    optionsStatus = undefined;
    optionsResponse = {
      docTypes: ['purchaseOrders', 'salesOrders', 'workOrders'],
      actions: ['submit', 'void'],
    };
    firstPage = pageOf(
      [
        log('g1', NOW, {
          reason: 'BecauseText',
          changeSummary: {
            changed: [
              { field: 'remark', before: 'BeforeText', after: 'AfterText' },
            ],
          },
        }),
      ],
      21,
    );
    secondPage = pageOf([log('g2', OLD)], 21, 2);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders the global page as a table with column headers and time to the second, never a timeline', async () => {
    await renderGlobal();
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();

    expect(screen.getByRole('table')).toBeVisible();
    const headers = screen
      .getAllByRole('columnheader')
      .map((header) => header.textContent ?? '');
    for (const label of [
      'Time',
      'Actor',
      'Document type',
      'Document no.',
      'Action',
      'Reason and changes',
    ]) {
      expect(
        headers.some((text) => text.includes(label)),
        `表头应有 ${label}`,
      ).toBe(true);
    }

    expect(screen.getByText(NOW_SECONDS)).toBeVisible();
    const actorCell = screen.getByText('Sample Operator');
    expect(actorCell).toBeVisible();
    expect(actorCell).toHaveClass('truncate', 'whitespace-nowrap');
    expect(actorCell).toHaveAttribute('title', 'Sample Operator');
    expect(screen.queryByText(/u1/u)).toBeNull();
    expect(screen.getByText('Purchase order')).toBeVisible();
    expect(screen.getByText('PO-g1')).toBeVisible();
    expect(screen.getByText('Submitted')).toBeVisible();
    const summaryCell = screen.getByText(/BecauseText.*BeforeText.*AfterText/u);
    expect(summaryCell).toBeVisible();
    // 第 6 列按 frontend.md 第 17 条单行 truncate，悬停 title 显示全文（完整内容在详情抽屉）。
    expect(summaryCell).toHaveClass('truncate', 'whitespace-nowrap');
    expect(summaryCell).not.toHaveClass('line-clamp-2');
    expect(summaryCell).toHaveAttribute(
      'title',
      'BecauseText · Remark: BeforeText → AfterText',
    );

    // 每个数据单元格都单行不折行（truncate + whitespace-nowrap），全文在 title 里。
    const bodyCells = Array.from(
      screen.getByRole('table').querySelectorAll('tbody tr td'),
    );
    expect(bodyCells.length).toBe(6);
    for (const cell of bodyCells) {
      const clipped = cell.querySelector('.truncate.whitespace-nowrap');
      expect(clipped, `单元格 ${cell.textContent ?? ''} 应单行截断`).not.toBeNull();
      expect(clipped).toHaveAttribute('title');
    }
    expect(screen.getByTitle('Purchase order')).toBeVisible();
    expect(screen.getByTitle('PO-g1')).toBeVisible();
    expect(screen.getByTitle('Submitted')).toBeVisible();
    expect(screen.getByTitle(NOW_SECONDS)).toBeVisible();
    // 单据类型与动作两列用小号 Badge（data-size=sm），单元格高度不超过一行文字。
    expect(
      screen.getByTitle('Purchase order').closest('[data-size="sm"]'),
      '单据类型用 StatusBadge size=sm',
    ).not.toBeNull();
    expect(
      screen.getByTitle('Submitted').closest('[data-size="sm"]'),
      '动作用 StatusBadge size=sm',
    ).not.toBeNull();

    // 全局页是表格，不是时间线。
    expect(document.querySelector('[data-slot="timeline-icon"]')).toBeNull();
    expect(document.querySelector('[data-slot="operation-log-item"]')).toBeNull();

    const query = await lastQueryCall();
    expect(query.query).toMatchObject({ page: '1', pageSize: '20', order: 'desc' });
    expect(query.query.from).toBeTruthy();
    expect(query.query.to).toBeTruthy();
    expect(callsOf('operation-logs/options')).toHaveLength(1);
  });

  it('translates customer confirmation change labels and method values in Chinese', async () => {
    firstPage = pageOf([
      log('c1', NOW, {
        actor: { actorId: '404573292331012', actorName: 'Sample Sales' },
        docType: 'salesOrders',
        docNo: 'XS-20261222-0001',
        action: 'registerCustomerConfirm',
        changeSummary: {
          changed: [
            { field: 'customerConfirmMethod', before: 'phone', after: 'email' },
            {
              field: 'customerConfirmedAt',
              before: null,
              after: '2026-12-22T02:00:00.000Z',
            },
            { field: 'customerConfirmNote', before: null, after: '电话确认' },
            { field: 'customerConfirmFiles', before: [], after: ['回签.pdf'] },
          ],
        },
      }),
    ], 1);
    await renderGlobal('zh-CN');
    expect(await screen.findByText('XS-20261222-0001', {}, WAIT)).toBeVisible();
    const cell = screen.getByText(/客户确认方式: 电话 → 邮件/u);
    expect(cell.textContent).toContain('客户确认时间');
    expect(cell.textContent).toContain('客户确认说明');
    expect(cell.textContent).toContain('客户确认凭据');
    expect(cell.textContent).not.toMatch(/customerConfirm|phone|email/u);
    expect(screen.getByText('Sample Sales')).toBeVisible();
    expect(screen.queryByText(/404573292331012/u)).toBeNull();
    expect(screen.queryByText(/Sample Sales ·/u)).toBeNull();
  });

  it('translates customer confirmation change labels and method values in English', async () => {
    firstPage = pageOf([
      log('c1', NOW, {
        actor: { actorId: '404573292331012', actorName: 'Sample Sales' },
        docType: 'salesOrders',
        docNo: 'XS-20261222-0001',
        action: 'registerCustomerConfirm',
        changeSummary: {
          changed: [
            { field: 'customerConfirmMethod', before: 'phone', after: 'email' },
            {
              field: 'customerConfirmedAt',
              before: null,
              after: '2026-12-22T02:00:00.000Z',
            },
            { field: 'customerConfirmNote', before: null, after: '电话确认' },
            { field: 'customerConfirmFiles', before: [], after: ['回签.pdf'] },
          ],
        },
      }),
    ], 1);
    await renderGlobal('en-US');
    expect(await screen.findByText('XS-20261222-0001', {}, WAIT)).toBeVisible();
    const cell = screen.getByText(/Customer confirmation method: Phone → Email/u);
    expect(cell.textContent).toContain('Customer confirmation time');
    expect(cell.textContent).toContain('Customer confirmation note');
    expect(cell.textContent).toContain('Customer confirmation evidence');
    expect(cell.textContent).not.toMatch(/customerConfirm|phone|email/u);
    expect(screen.getByText('Sample Sales')).toBeVisible();
    expect(screen.queryByText(/404573292331012/u)).toBeNull();
    expect(screen.queryByText(/Sample Sales ·/u)).toBeNull();
  });

  it('shows correction action and field labels in Chinese on the global page and detail drawer', async () => {
    firstPage = pageOf(
      [
        log('g-fix', NOW, {
          docType: 'salesOrders',
          docNo: 'XS-20261222-0005',
          action: 'correct',
          reason: '客户来电更正联系电话',
          changeSummary: {
            changed: [
              {
                field: 'contactPhone',
                before: '000-1111',
                after: '000-2222',
              },
            ],
          },
        }),
      ],
      1,
    );
    const user = userEvent.setup();
    await renderGlobal('zh-CN');
    expect(
      await screen.findByText('XS-20261222-0005', {}, WAIT),
    ).toBeVisible();

    const row = screen.getByText('XS-20261222-0005').closest('tr');
    expect(row).not.toBeNull();
    expect(within(row!).getByText(zhCN.operationLog.actions.correct)).toBeVisible();
    const summary = within(row!).getByTitle(
      '客户来电更正联系电话 · 联系电话: 000-1111 → 000-2222',
    );
    expect(summary).toBeVisible();
    expect(row!.textContent).not.toContain('contactPhone');
    expect(row!.textContent).not.toContain('correct');

    await user.click(screen.getByText('XS-20261222-0005'));
    const dialog = await screen.findByRole(
      'dialog',
      { name: zhCN.operationLog.details.title },
      WAIT,
    );
    expect(within(dialog).getByText(zhCN.operationLog.actions.correct)).toBeVisible();
    expect(
      within(dialog).getByText(zhCN.documentCorrections.fieldLabels.contactPhone),
    ).toBeVisible();
    expect(within(dialog).getByText(/000-1111.*000-2222/u)).toBeVisible();
    expect(dialog.textContent).not.toContain('contactPhone');
    expect(dialog.textContent).not.toContain('correct');
  });

  it('defaults the time range to the last 7 days and writes it into the URL', async () => {
    await renderGlobal();
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();
    const query = await lastQueryCall();
    await waitFor(() => {
      const params = locationParams();
      expect(params.get('from')).toBe(query.query.from);
      expect(params.get('to')).toBe(query.query.to);
    }, WAIT);

    const params = locationParams();
    const from = params.get('from') ?? '';
    const to = params.get('to') ?? '';
    expect(from).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/u);
    expect(to).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/u);
    expect(Date.parse(to) - Date.parse(from)).toBe(7 * 24 * 60 * 60 * 1000);
    expect(Math.abs(Date.parse(to) - Date.now())).toBeLessThan(5 * 60 * 1000);
    expect(params.get('time')).toBeNull();
  });

  it('selects a date on the calendar and time to the second, offers presets, and clears to unlimited', async () => {
    const user = userEvent.setup();
    await renderGlobal(
      'en-US',
      '/settings/operation-logs?from=2026-12-20T10%3A11%3A12%2B08%3A00&to=2026-12-20T12%3A00%3A00%2B08%3A00',
    );
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();
    await lastQueryCall();

    const trigger = await screen.findByRole('button', { name: 'Time range' }, WAIT);
    expect(trigger).toHaveTextContent('2026-12-20 10:11:12');
    await user.click(trigger);
    const panel = await screen.findByTestId('date-time-range-popover', {}, WAIT);
    for (const preset of [
      'Last 15 minutes',
      'Last hour',
      'Today',
      'Last 24 hours',
      'Last 7 days',
    ]) {
      expect(within(panel).getByRole('button', { name: preset })).toBeVisible();
    }

    // 日历弹层选日期（保留原有时间）。
    expect(within(panel).getByRole('button', { name: 'Start Date' })).toBeVisible();
    const day = panel.querySelector('button[data-day="12/21/2026"]');
    expect(day, '日历应显示 2026-12-21').not.toBeNull();
    await user.click(day!);
    await waitFor(
      () => expect(locationParams().get('from')).toBe('2026-12-21T10:11:12+08:00'),
      WAIT,
    );

    // 时、分、秒三个输入：改到 34 秒。
    const secondInput = within(panel).getByLabelText('Start Second');
    await user.clear(secondInput);
    await user.type(secondInput, '34');
    await waitFor(
      () => expect(locationParams().get('from')).toBe('2026-12-21T10:11:34+08:00'),
      WAIT,
    );
    const afterSecond = await lastQueryCall();
    expect(afterSecond.query.from).toBe('2026-12-21T10:11:34+08:00');

    // 快捷段：今天（Asia/Shanghai 自然日）。
    await user.click(within(panel).getByRole('button', { name: 'Today' }));
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    await waitFor(
      () =>
        expect(locationParams().get('from')).toBe(`${today}T00:00:00+08:00`),
      WAIT,
    );
    expect(locationParams().get('to')).toBe(`${today}T23:59:59+08:00`);

    // 快捷段：近 15 分钟。
    await user.click(trigger);
    const panelAgain = await screen.findByTestId('date-time-range-popover', {}, WAIT);
    await user.click(within(panelAgain).getByRole('button', { name: 'Last 15 minutes' }));
    await waitFor(
      () => {
        const from = locationParams().get('from') ?? '';
        const to = locationParams().get('to') ?? '';
        expect(Date.parse(to) - Date.parse(from)).toBe(15 * 60 * 1000);
      },
      WAIT,
    );

    // 清除为不限时间。
    await user.click(trigger);
    const clearPanel = await screen.findByTestId('date-time-range-popover', {}, WAIT);
    await user.click(within(clearPanel).getByRole('button', { name: 'Clear' }));
    await waitFor(() => {
      const params = locationParams();
      expect(params.get('from')).toBeNull();
      expect(params.get('to')).toBeNull();
      expect(params.get('time')).toBe('all');
    }, WAIT);
    const cleared = await lastQueryCall();
    expect(cleared.query.from).toBeUndefined();
    expect(cleared.query.to).toBeUndefined();
    expect(trigger).toHaveTextContent('Select time range');
  });

  it('uses typeable doc type and action search selects fed by the options endpoint, with chips', async () => {
    const user = userEvent.setup();
    await renderGlobal(
      'en-US',
      '/settings/operation-logs?from=2026-11-28T00%3A00%3A00%2B08%3A00&to=2026-11-28T23%3A59%3A59%2B08%3A00',
    );
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(callsOf('operation-logs/options')).toHaveLength(1),
      WAIT,
    );

    // 选项来自 options 端点：只出现端点给的三个单据类型与两个动作，不出现旧页面写死的 Item / Created。
    const docCombo = screen.getByRole('combobox', {
      name: enUS.operationLog.fields.docType,
    });
    await user.click(docCombo);
    const docSearch = await screen.findByPlaceholderText('Search document types', {}, WAIT);
    expect(await screen.findByRole('option', { name: 'Purchase order' }, WAIT)).toBeVisible();
    expect(screen.getByRole('option', { name: 'Sales order' })).toBeVisible();
    expect(screen.getByRole('option', { name: 'Work order' })).toBeVisible();
    expect(screen.queryByRole('option', { name: 'Item' })).toBeNull();

    await user.type(docSearch, 'sales');
    await waitFor(
      () => expect(screen.queryByRole('option', { name: 'Purchase order' })).toBeNull(),
      WAIT,
    );
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(
      () => expect(locationParams().get('docType')).toBe('salesOrders'),
      WAIT,
    );
    const afterDoc = await lastQueryCall();
    expect(afterDoc.query.docType).toBe('salesOrders');
    expect(docCombo).toHaveTextContent('Sales order');
    expect(
      await screen.findByRole('button', { name: 'Remove filter: Sales order' }, WAIT),
    ).toBeVisible();

    // 动作同样可打字、键盘上下选、回车选中。
    const actionCombo = screen.getByRole('combobox', {
      name: enUS.operationLog.fields.action,
    });
    await user.click(actionCombo);
    const actionSearch = await screen.findByPlaceholderText('Search actions', {}, WAIT);
    expect(await screen.findByRole('option', { name: 'Submitted' }, WAIT)).toBeVisible();
    expect(screen.getByRole('option', { name: 'Voided' })).toBeVisible();
    expect(screen.queryByRole('option', { name: 'Created' })).toBeNull();
    await user.type(actionSearch, 'i');
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{Enter}');
    await waitFor(
      () => expect(locationParams().get('action')).toBe('submit'),
      WAIT,
    );
    expect((await lastQueryCall()).query.action).toBe('submit');
    expect(
      await screen.findByRole('button', { name: 'Remove filter: Submitted' }, WAIT),
    ).toBeVisible();

    // 单个 chip 移除。
    await user.click(screen.getByRole('button', { name: 'Remove filter: Sales order' }));
    await waitFor(
      () => expect(locationParams().get('docType')).toBeNull(),
      WAIT,
    );
    expect(screen.queryByRole('button', { name: 'Remove filter: Sales order' })).toBeNull();

    // 搜索框清空按钮。
    await user.click(
      screen.getByRole('button', { name: 'Clear action' }),
    );
    await waitFor(
      () => expect(locationParams().get('action')).toBeNull(),
      WAIT,
    );

    // 一键清空：所有条件与时间范围都清掉，变成不限时间。
    const docComboAgain = screen.getByRole('combobox', {
      name: enUS.operationLog.fields.docType,
    });
    await user.click(docComboAgain);
    await user.type(
      await screen.findByPlaceholderText('Search document types', {}, WAIT),
      'work',
    );
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(locationParams().get('docType')).toBe('workOrders'), WAIT);
    expect(
      await screen.findByRole('button', { name: 'Remove filter: Work order' }, WAIT),
    ).toBeVisible();

    const chips = screen.getByTestId('active-filter-chips');
    await user.click(within(chips).getByRole('button', { name: 'Clear' }));
    await waitFor(() => {
      const params = locationParams();
      expect(params.get('docType')).toBeNull();
      expect(params.get('action')).toBeNull();
      expect(params.get('from')).toBeNull();
      expect(params.get('to')).toBeNull();
      expect(params.get('time')).toBe('all');
    }, WAIT);
    const cleared = await lastQueryCall();
    expect(cleared.query.docType).toBeUndefined();
    expect(cleared.query.action).toBeUndefined();
    expect(cleared.query.from).toBeUndefined();
    expect(cleared.query.to).toBeUndefined();
  });

  it('searches by keyword after a debounce, writes q into the URL, and clears it', async () => {
    const user = userEvent.setup();
    await renderGlobal(
      'en-US',
      '/settings/operation-logs?from=2026-11-28T00%3A00%3A00%2B08%3A00&to=2026-11-28T23%3A59%3A59%2B08%3A00',
    );
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();
    await lastQueryCall();

    const search = await screen.findByRole(
      'searchbox',
      { name: 'Search document no., reason or actor' },
      WAIT,
    );
    await user.type(search, 'PO-42');
    await waitFor(
      () => {
        const params = locationParams();
        expect(params.get('q')).toBe('PO-42');
      },
      WAIT,
    );
    const callsWithQ = callsOf('operation-logs/query').filter(
      (call) => call.query?.q !== undefined,
    );
    expect(callsWithQ).toHaveLength(1);
    expect(callsWithQ[0].query.q).toBe('PO-42');
    expect(callsOf('operation-logs/query').at(-1)!.query.q).toBe('PO-42');

    await user.clear(search);
    await waitFor(
      () => {
        expect(locationParams().get('q')).toBeNull();
        expect(callsOf('operation-logs/query').at(-1)!.query.q).toBeUndefined();
      },
      WAIT,
    );
  });

  it('restores filters, page, page size and sorting from the URL and writes changes back', async () => {
    const user = userEvent.setup();
    firstPage = pageOf(
      [log('page1', OLD, { docType: 'salesOrders', action: 'void' })],
      120,
      1,
      50,
    );
    secondPage = pageOf(
      [log('page2', OLD, { docType: 'salesOrders', action: 'void' })],
      120,
      2,
      50,
    );
    await renderGlobal(
      'en-US',
      '/settings/operation-logs?actorId=u1&docType=salesOrders&action=void&q=PO&from=2026-12-01T00%3A00%3A00%2B08%3A00&to=2026-12-02T00%3A00%3A00%2B08%3A00&page=2&pageSize=50&sort=at&order=asc',
    );
    expect(await screen.findByText('PO-page2', {}, WAIT)).toBeVisible();

    const first = await lastQueryCall();
    expect(first.query).toMatchObject({
      actorId: 'u1',
      docType: 'salesOrders',
      action: 'void',
      q: 'PO',
      from: '2026-12-01T00:00:00+08:00',
      to: '2026-12-02T00:00:00+08:00',
      page: '2',
      pageSize: '50',
      order: 'asc',
    });

    await waitFor(
      () =>
        expect(
          screen.getByRole('combobox', { name: enUS.operationLog.fields.docType }),
        ).toHaveTextContent('Sales order'),
      WAIT,
    );
    expect(
      screen.getByRole('combobox', { name: enUS.operationLog.fields.action }),
    ).toHaveTextContent('Voided');
    expect(
      screen.getByRole('searchbox', {
        name: 'Search document no., reason or actor',
      }),
    ).toHaveValue('PO');
    const timeTrigger = await screen.findByRole('button', { name: 'Time range' }, WAIT);
    expect(timeTrigger).toHaveTextContent('2026-12-01 00:00:00');
    expect(timeTrigger).toHaveTextContent('2026-12-02 00:00:00');
    const timeHeader = await waitFor(() => {
      const headers = screen.getAllByRole('columnheader');
      expect(headers.length).toBeGreaterThan(0);
      return headers[0];
    }, WAIT);
    expect(timeHeader).toHaveAttribute('aria-sort', 'ascending');

    // 排序写回 URL 与请求。
    await user.click(within(timeHeader).getByRole('button'));
    await user.click(await screen.findByRole('menuitem', { name: 'Desc' }, WAIT));
    await waitFor(() => {
      const params = locationParams();
      expect(params.get('order')).toBe('desc');
      expect(callsOf('operation-logs/query').at(-1)!.query.order).toBe('desc');
    }, WAIT);

    // 改排序回到第一页；再翻页：页码写回 URL 与请求。
    await waitFor(() => expect(locationParams().get('page')).toBeNull(), WAIT);
    const nextPage = screen.getByRole('button', { name: 'Go to next page' });
    await waitFor(() => expect(nextPage).toBeEnabled(), WAIT);
    await user.click(nextPage);
    await waitFor(
      () => expect(locationParams().get('page')).toBe('2'),
      WAIT,
    );
    expect(callsOf('operation-logs/query').at(-1)!.query.page).toBe('2');
  });

  it('localizes reconciliation change fields and keeps raw keys out of the visible summary', async () => {
    firstPage = pageOf(
      [
        log('g-recon', NOW, {
          docType: 'receivableRecons',
          action: 'append-return',
          changeSummary: {
            changed: [
              { field: 'reconDate', before: '2026-11-27', after: '2026-11-28' },
              { field: 'expectedPayDate', before: null, after: '2026-12-10' },
              { field: 'periodAmount', before: 1000, after: 800 },
              { field: 'projectCode', before: 'P1', after: 'P2' },
              { field: 'remark', before: 'old', after: 'new' },
              { field: 'status', before: 'draft', after: 'confirmed' },
            ],
          },
        }),
      ],
      1,
    );
    await renderGlobal('zh-CN');
    const summary = await screen.findByText(/对账日期.*预计付款日期.*本期对账金额.*项目编码.*备注.*状态/u, {}, WAIT);
    const title = summary.getAttribute('title') ?? '';
    expect(title).toContain('对账日期: 2026-11-27 → 2026-11-28');
    expect(title).toContain('预计付款日期: — → 2026-12-10');
    expect(title).toContain('本期对账金额: 1000 → 800');
    expect(title).toContain('项目编码: P1 → P2');
    expect(title).toContain('备注: old → new');
    expect(title).toContain('状态: 草稿 → 已确认');
    expect(title).not.toContain('periodAmount');
    expect(title).not.toContain('reconDate');
    expect(enUS.operationLog.changeFields.periodAmount).toBe('Current period amount');
    expect(enUS.operationLog.changeFields.reconDate).toBe('Reconciliation date');
    expect(enUS.operationLog.changeFields.expectedPayDate).toBe('Expected payment date');
    expect(enUS.operationLog.changeFields.status).toBe('Status');
  });

  it('shows null/undefined as an em dash and hides fields that are empty on both sides', async () => {
    firstPage = pageOf(
      [
        log('g-blank', NOW, {
          docType: 'purchaseOrders',
          action: 'update',
          changeSummary: {
            changed: [
              { field: 'supplierId', before: null, after: null },
              { field: 'warehouseId', before: null, after: null },
              { field: 'lineCount', before: null, after: 0 },
              { field: 'upstreamSalesOrderId', before: null, after: 'SO-20261222-0001' },
              { field: 'estimatedTotal', before: null, after: 100 },
              { field: 'deptName', before: '采购部', after: '生产部' },
              { field: 'purchaseRequestId', before: null, after: 'QG-20261222-0001' },
            ],
          },
        }),
      ],
      1,
    );
    await renderGlobal('zh-CN');
    const summary = await screen.findByText(/明细行数: — → 0/u, {}, WAIT);
    const title = summary.getAttribute('title') ?? summary.textContent ?? '';
    expect(title).toContain('明细行数: — → 0');
    expect(title).toContain('上游销售订单: — → SO-20261222-0001');
    expect(title).toContain('预计采购总金额: — → 100');
    expect(title).toContain('请购部门: 采购部 → 生产部');
    expect(title).toContain('来源请购单: — → QG-20261222-0001');
    expect(title).not.toContain('供应商');
    expect(title).not.toContain('仓库');
    expect(title).not.toContain('null');
    expect(title).not.toContain('undefined');
    expect(title).not.toContain('lineCount');
    expect(title).not.toContain('upstreamSalesOrderId');
    expect(title).not.toContain('estimatedTotal');
    expect(title).not.toContain('deptName');
    expect(title).not.toContain('purchaseRequestId');
  });

  it('opens the detail drawer by click and by keyboard, showing the full record', async () => {
    const user = userEvent.setup();
    await renderGlobal();
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();

    await user.click(screen.getByText('PO-g1'));
    const dialog = await screen.findByRole('dialog', { name: 'Operation record details' }, WAIT);
    expect(dialog).toBeVisible();
    const sheet = document.querySelector('[data-slot="sheet-content"]');
    expect(sheet).toHaveAttribute('data-side', 'right');
    expect(within(dialog).getByText(NOW_SECONDS)).toBeVisible();
    expect(within(dialog).getByText('Sample Operator')).toBeVisible();
    expect(within(dialog).queryByText('u1')).toBeNull();
    expect(within(dialog).getByText('Purchase order')).toBeVisible();
    expect(within(dialog).getByText('PO-g1')).toBeVisible();
    expect(within(dialog).getByText('Submitted')).toBeVisible();
    expect(within(dialog).getByText('BecauseText')).toBeVisible();
    expect(within(dialog).getByText(/Remark/u)).toBeVisible();
    expect(within(dialog).getByText(/BeforeText.*AfterText/u)).toBeVisible();
    expect(within(dialog).getByText('req-g1')).toBeVisible();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);

    // 键盘可达：时间列的按钮回车、空格都能打开详情。
    const openButton = await screen.findByRole(
      'button',
      { name: `View operation record ${NOW_SECONDS}` },
      WAIT,
    );
    openButton.focus();
    await user.keyboard('{Enter}');
    expect(
      await screen.findByRole('dialog', { name: 'Operation record details' }, WAIT),
    ).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    openButton.focus();
    await user.keyboard(' ');
    expect(
      await screen.findByRole('dialog', { name: 'Operation record details' }, WAIT),
    ).toBeVisible();
  });

  it('renders high-density two-column cards on a phone, with filters in a panel and a bottom detail sheet', async () => {
    stubPhoneViewport();
    const user = userEvent.setup();
    await renderGlobal();
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();

    expect(screen.queryByRole('table')).toBeNull();
    const cards = document.querySelectorAll('[data-slot="data-table-card"]');
    expect(cards.length).toBeGreaterThan(0);
    const card = cards[0];
    const fields = card.querySelector('[data-slot="operation-log-card-fields"]');
    expect(fields).not.toBeNull();
    expect(fields).toHaveClass('grid-cols-2');
    const text = card.textContent ?? '';
    for (const label of [
      'Time',
      'Actor',
      'Document type',
      'Document no.',
      'Action',
      'Reason and changes',
    ]) {
      expect(text, `卡片应有字段标签 ${label}`).toContain(label);
    }
    expect(text).toContain(NOW_SECONDS);
    expect(text).toContain('Sample Operator');
    expect(text).not.toContain('u1');
    expect(text).toContain('PO-g1');

    // 筛选收进一个面板（手机上只有图标按钮）。
    expect(
      screen.getByRole('button', { name: /Filters/u }),
    ).toBeVisible();

    await user.click(screen.getByText('PO-g1'));
    const dialog = await screen.findByRole('dialog', { name: 'Operation record details' }, WAIT);
    expect(dialog).toBeVisible();
    expect(document.querySelector('[data-slot="sheet-content"]')).toHaveAttribute(
      'data-side',
      'bottom',
    );
  });

  it('opens the detail as a bottom sheet when cards are shown because the container is narrow', async () => {
    stubWideViewport();
    stubContainerWidth(700);
    const user = userEvent.setup();
    await renderGlobal();
    await waitFor(
      () =>
        expect(
          document.querySelectorAll('[data-slot="data-table-card"]').length,
        ).toBeGreaterThan(0),
      WAIT,
    );
    expect(screen.queryByRole('table')).toBeNull();

    // 筛选面板与详情的窄屏判断一致：容器窄时筛选也是底部弹层。
    await user.click(screen.getByRole('button', { name: /Filters/u }));
    const filterSheet = await screen.findByTestId('filter-sheet', {}, WAIT);
    expect(filterSheet).toHaveAttribute('data-side', 'bottom');
    await user.keyboard('{Escape}');
    await waitFor(
      () => expect(screen.queryByTestId('filter-sheet')).toBeNull(),
      WAIT,
    );

    await user.click(screen.getByText('PO-g1'));
    const dialog = await screen.findByRole(
      'dialog',
      { name: 'Operation record details' },
      WAIT,
    );
    expect(dialog).toBeVisible();
    expect(document.querySelector('[data-slot="sheet-content"]')).toHaveAttribute(
      'data-side',
      'bottom',
    );
  });

  it('keeps actor filter working with only actor id and name exposed', async () => {
    const user = userEvent.setup();
    await renderGlobal();
    await screen.findByText('PO-g1', {}, WAIT);
    await user.click(
      await screen.findByRole(
        'combobox',
        { name: enUS.operationLog.fields.actor },
        WAIT,
      ),
    );
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sample',
    );
    await user.click(
      await screen.findByRole('option', { name: 'Sample Operator' }, WAIT),
    );
    await waitFor(
      () =>
        expect(
          callsOf('operation-logs/query').some(
            (call) => call.query.actorId === 'u1',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryByText(/@/u)).toBeNull();
  });

  it.each([403, 404])(
    'shows only one explanation on %i and never any record content',
    async (status) => {
      forcedStatus = status;
      await renderGlobal();
      const expected =
        status === 403
          ? enUS.operationLog.forbidden
          : enUS.operationLog.notFound;
      expect(await screen.findByText(expected, {}, WAIT)).toBeVisible();
      expect(screen.queryByText('PO-g1')).toBeNull();
      expect(screen.queryByText('Sample Operator')).toBeNull();
      expect(screen.queryByText('BecauseText')).toBeNull();
      expect(screen.queryByRole('table')).toBeNull();
    },
  );
});
