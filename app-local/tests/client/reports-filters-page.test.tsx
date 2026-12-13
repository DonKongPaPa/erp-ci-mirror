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
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ReportsPage from '../../client/pages/reports/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** R-078 补节：按类型给控件、提交形状、清空回「全部」、导出提示。数据全编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const BRIEF = {
  key: 'sales_detail', titleKey: 'reporting.titles.sales_detail', category: 'sales',
};

const SCHEMA = {
  dimensions: [
    'date', 'dateRange', 'shipStatus', 'expenseType', 'customer',
    'item', 'salesperson', 'warehouse', 'itemCategory', 'project', 'invoiceNo',
  ],
  measures: ['qty'],
  columns: [
    { key: 'date', labelKey: 'reporting.columns.date', type: 'text', filter: { type: 'date', dateMode: 'day' } },
    { key: 'dateRange', labelKey: 'reporting.columns.dateRange', type: 'text', filter: { type: 'date', dateMode: 'range' } },
    {
      key: 'shipStatus', labelKey: 'reporting.columns.shipStatus', type: 'text',
      filter: {
        type: 'enum',
        options: [
          { value: 'shipped', label: 'reporting.filterOptions.shipped' },
          { value: 'partial', label: 'reporting.filterOptions.partial' },
          { value: 'none', label: 'reporting.filterOptions.none' },
        ],
      },
    },
    { key: 'expenseType', labelKey: 'reporting.columns.expenseType', type: 'text', filter: { type: 'dict', dictType: 'expense_type' } },
    { key: 'customer', labelKey: 'reporting.columns.customer', type: 'text', filter: { type: 'partner', kind: 'customer' } },
    { key: 'item', labelKey: 'reporting.columns.item', type: 'text', filter: { type: 'item' } },
    { key: 'salesperson', labelKey: 'reporting.columns.salesperson', type: 'text', filter: { type: 'user' } },
    { key: 'warehouse', labelKey: 'reporting.columns.warehouse', type: 'text', filter: { type: 'warehouse' } },
    { key: 'itemCategory', labelKey: 'reporting.columns.itemCategory', type: 'text', filter: { type: 'itemCategory' } },
    { key: 'project', labelKey: 'reporting.columns.project', type: 'text', filter: { type: 'project' } },
    { key: 'invoiceNo', labelKey: 'reporting.columns.invoiceNo', type: 'text', filter: { type: 'text' } },
    { key: 'qty', labelKey: 'reporting.columns.qty', type: 'number' },
  ],
};
const RESULT = {
  columns: [
    { key: 'date', labelKey: 'reporting.columns.date', type: 'text' },
    { key: 'qty', labelKey: 'reporting.columns.qty', type: 'number' },
  ],
  items: [{ date: '2026-11-27', qty: 1 }], total: 1, page: 1, pageSize: 20,
};

const reader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id: 'reports' }, actions: ['view', 'run', 'export', 'favorite'] }],
};

let calls: ApiCall[];
let exportFails: boolean;

function answer(call: ApiCall): unknown {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: reader };
  if (call.path === 'reports' && call.method === 'GET') return { items: [BRIEF], total: 1, page: 1, pageSize: 20 };
  if (call.path === 'reports/favorites' && call.method === 'GET') return { items: [] };
  if (call.path === `reports/${BRIEF.key}/schema`) return SCHEMA;
  if (call.path === `reports/${BRIEF.key}/run` && call.method === 'POST') return RESULT;
  if (call.path === `reports/${BRIEF.key}/export` && call.method === 'POST') {
    if (exportFails) return new Response('nope', { status: 500 });
    return new Response('date,qty\r\n2026-11-27,1\r\n', { status: 200 });
  }
  // R-096 第五片之一起，往来单位的窄选项按侧走 customers/options 与 suppliers/options（旧的 partners/options 已下线）。
  if (call.path.startsWith('customers/options') || call.path.startsWith('suppliers/options')) {
    return { items: [{ id: 'p1', code: 'C001', name: '交易对方' }], total: 1 };
  }
  // 物品下拉走窄读端点 items/options；选对象是 RS-RPT-002 的出数前提。
  if (call.path.startsWith('items/options') || call.path.startsWith('items?')) {
    return { items: [{ id: 'i1', code: 'I001', name: '测试物料', spec: null, unitCode: 'PCS' }], total: 1 };
  }
  if (call.path.startsWith('person-options')) return { items: [{ userId: 'u1', name: '张三', departmentId: null, departmentName: null }], total: 1 };
  if (call.path.startsWith('warehouses')) return { items: [{ id: 'w1', code: 'W001', name: '主仓' }], total: 1 };
  if (call.path.startsWith('item-categories')) return { items: [{ id: 'c1', code: 'CAT1', name: '成品' }], total: 1 };
  if (call.path.startsWith('biz-dict/entries')) return {
    items: [{ id: 'd1', dictType: 'expense_type', code: 'travel', name: '差旅费', rate: null, isDefault: false, sort: 0 }], total: 1,
  };
  if (call.path.startsWith('units')) return { items: [{ code: 'PCS', name: '个' }], total: 1 };
  return new Response(null, { status: 404 });
}

function services(app: { container: { singleton: (...args: unknown[]) => unknown } }) {
  app.container.singleton(
    authorizationClientToken,
    (resolver: { resolve: (token: unknown) => unknown }) =>
      new AuthorizationClient(resolver.resolve(apiClientToken) as never),
  );
}

async function renderPage() {
  calls = [];
  exportFails = false;
  return renderWithApp(
    <ReportsPage />,
    {
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(answer),
      services,
    },
  );
}

async function openReport(user: ReturnType<typeof userEvent.setup>) {
  const button = await screen.findByRole('button', { name: 'Sales detail' }, WAIT);
  await user.click(button);
  // RS-RPT-003：筛选区默认收起，先展开再操作控件。
  await user.click(await screen.findByRole('button', { name: 'Expand filters' }, WAIT));
  await waitFor(() => expect(screen.getByTestId('filter-date')).toBeInTheDocument(), WAIT);
}

async function choose(user: ReturnType<typeof userEvent.setup>, name: string, option: string) {
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
  // 多选选中后浮层仍开着；先关掉，下一次点击才是「打开」而不是「关闭」。
  await user.keyboard('{Escape}');
}

beforeEach(() => {
  calls = [];
  exportFails = false;
});

describe('report filters by type (R-078 补节)', () => {
  it('renders each filter type with its matching control', async () => {
    const user = userEvent.setup();
    await renderPage();
    await openReport(user);

    await waitFor(() => {
    // 日期筛选用的是应用级 DatePicker（#470）：可打字的文本框 + 日历按钮，不再是浏览器原生的日期输入。
    for (const id of ['filter-date', 'filter-dateRange-from', 'filter-dateRange-to']) {
      expect(screen.getByTestId(id)).toHaveAttribute('type', 'text');
      expect(screen.getByTestId(id)).toHaveAttribute('placeholder', 'YYYY-MM-DD');
    }
      expect(screen.getByRole('combobox', { name: 'shipStatus' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'expenseType' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'customer' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'item' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'salesperson' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'warehouse' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'itemCategory' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'project' })).toBeInTheDocument();
      expect(screen.getByTestId('filter-invoiceNo')).toBeInTheDocument();
    }, WAIT);
    // 每个下拉都有「全部」；枚举多选不止一项。
    await user.click(screen.getByRole('combobox', { name: 'shipStatus' }));
    expect(await screen.findByRole('option', { name: 'All' }, WAIT)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: enUS.reporting.filterOptions.shipped })).toBeInTheDocument();
  });

  it('R028-02: the person filter prompts first, then searches with q and submits the id', async () => {
    const user = userEvent.setup();
    await renderPage();
    await openReport(user);

    // 打开下拉不算输入：只显示提示，一条人员请求都不发。
    await user.click(
      await screen.findByRole('combobox', { name: 'salesperson' }, WAIT),
    );
    expect(
      await screen.findByText(enUS.erp.personSelect.searchPrompt, {}, WAIT),
    ).toBeVisible();
    expect(calls.filter((call) => call.path.startsWith('person-options'))).toHaveLength(0);

    await user.type(
      await screen.findByPlaceholderText(enUS.reports.filterSearch, {}, WAIT),
      '张',
    );
    await user.click(await screen.findByRole('option', { name: '张三' }, WAIT));
    await user.keyboard('{Escape}');
    // 选对象是出数前提；先选人员再选物料，证明两个筛选一起提交。
    await choose(user, 'item', 'I001 测试物料');
    await user.click(
      await screen.findByRole('button', { name: 'Generate report' }, WAIT),
    );

    const run = calls.find((call) => call.path.endsWith('/run'));
    expect(run?.json?.filters).toMatchObject({ salesperson: 'u1', item: 'i1' });
    const personCalls = calls.filter((call) =>
      call.path.startsWith('person-options'),
    );
    expect(personCalls.length).toBeGreaterThan(0);
    expect(
      personCalls.every((call) => String(call.query?.q ?? '') !== ''),
    ).toBe(true);
    expect(String(personCalls.at(-1)?.query?.q)).toContain('张');
  });

  it('submits the new filter shape: date, enum array, dict array and archive id', async () => {
    const user = userEvent.setup();
    await renderPage();
    await openReport(user);

    fireEvent.change(screen.getByTestId('filter-date'), { target: { value: '2026-11-27' } });
    fireEvent.change(screen.getByTestId('filter-dateRange-from'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByTestId('filter-dateRange-to'), { target: { value: '2026-11-30' } });
    await choose(user, 'shipStatus', enUS.reporting.filterOptions.shipped);
    await choose(user, 'shipStatus', enUS.reporting.filterOptions.partial);
    await choose(user, 'expenseType', '差旅费');
    await choose(user, 'customer', 'C001 交易对方');
    // RS-RPT-002：本 schema 含物品 / 仓库，先选一个对象才允许出数。
    await choose(user, 'item', 'I001 测试物料');

    await user.click(await screen.findByRole('button', { name: 'Generate report' }, WAIT));
    const run = calls.find((call) => call.path.endsWith('/run'));
    expect(run?.json).toMatchObject({
      filters: {
        date: '2026-11-27',
        dateRange: { from: '2026-11-01', to: '2026-11-30' },
        shipStatus: ['shipped', 'partial'],
        expenseType: ['travel'],
        customer: 'p1',
        item: 'i1',
      },
    });
  });

  it('clearing a filter returns it to 「全部」 and omits it from the request', async () => {
    const user = userEvent.setup();
    await renderPage();
    await openReport(user);

    await choose(user, 'customer', 'C001 交易对方');
    await user.click(screen.getByRole('button', { name: 'Clear filter' }));
    await choose(user, 'shipStatus', enUS.reporting.filterOptions.none);
    await user.click(screen.getByRole('combobox', { name: 'shipStatus' }));
    await user.click(await screen.findByRole('option', { name: 'All' }, WAIT));
    // 对象维度是出数闸门，保留一个；被清掉的 customer / shipStatus 不进请求。
    await choose(user, 'item', 'I001 测试物料');

    await user.click(await screen.findByRole('button', { name: 'Generate report' }, WAIT));
    const run = calls.find((call) => call.path.endsWith('/run'));
    expect(run?.json?.filters).toEqual({ item: 'i1' });
  });

  it('toasts on export success and on failure with an explanation', async () => {
    const createObjectURL = vi.fn(() => 'blob:report');
    const original = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      const user = userEvent.setup();
      const view = await renderPage();
      await openReport(user);
      // RS-RPT-002：导出同样属于出数，先选一个对象维度。
      await choose(user, 'item', 'I001 测试物料');

      await user.click(await screen.findByRole('button', { name: 'Export CSV' }, WAIT));
      expect(await screen.findByText(enUS.reports.exportSuccess, {}, WAIT)).toBeVisible();
      expect(view.toasts()).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'success' }),
      ]));

      exportFails = true;
      await user.click(await screen.findByRole('button', { name: 'Export CSV' }, WAIT));
      expect(await screen.findByText(enUS.reports.exportFailed, {}, WAIT)).toBeVisible();
      expect(view.toasts()).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'error' }),
      ]));
      expect(calls.filter((call) => call.path.endsWith('/export')).length).toBe(2);
    } finally {
      if (original === undefined) delete (URL as { createObjectURL?: unknown }).createObjectURL;
      else Object.defineProperty(URL, 'createObjectURL', original);
      click.mockRestore();
    }
  });
});
