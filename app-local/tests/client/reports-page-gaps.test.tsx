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
import type { ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ReportsPage from '../../client/pages/reports/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-RPT-002 / RS-RPT-003 的页面行为：
 * - 维度含物品 / 仓库的报表，选齐一个对象前不出数，「生成报表」置灰并说明还差什么；
 * - 筛选区可展开 / 收起，收起时留下时间与对象这类常用项；
 * - 「重置筛选」清空全部筛选与已出结果，回到打开报表时的初始状态，不自动重新生成。
 */
const T = 15_000;
const WAIT = { timeout: T };

const PURCHASE = {
  key: 'purchase_detail',
  titleKey: 'reporting.titles.purchase_detail',
  category: 'purchase',
};
const SALES = {
  key: 'sales_tracking',
  titleKey: 'reporting.titles.sales_tracking',
  category: 'sales',
};

const PURCHASE_SCHEMA = {
  dimensions: ['date', 'warehouse', 'item', 'itemCategory'],
  measures: ['qty'],
  columns: [
    {
      key: 'date', labelKey: 'reporting.columns.date', type: 'text',
      filter: { type: 'date', dateMode: 'day' },
    },
    {
      key: 'warehouse', labelKey: 'reporting.columns.warehouse', type: 'text',
      filter: { type: 'warehouse' },
    },
    {
      key: 'item', labelKey: 'reporting.columns.item', type: 'text',
      filter: { type: 'item' },
    },
    {
      key: 'itemCategory', labelKey: 'reporting.columns.itemCategory', type: 'text',
      filter: { type: 'itemCategory' },
    },
    { key: 'qty', labelKey: 'reporting.columns.qty', type: 'number' },
  ],
};
const SALES_SCHEMA = {
  dimensions: ['date', 'customer'],
  measures: ['qty'],
  columns: [
    {
      key: 'date', labelKey: 'reporting.columns.date', type: 'text',
      filter: { type: 'date', dateMode: 'day' },
    },
    {
      key: 'customer', labelKey: 'reporting.columns.customer', type: 'text',
      filter: { type: 'partner', kind: 'customer' },
    },
    { key: 'qty', labelKey: 'reporting.columns.qty', type: 'number' },
  ],
};
const RESULT = {
  columns: [
    { key: 'date', labelKey: 'reporting.columns.date', type: 'text' },
    { key: 'qty', labelKey: 'reporting.columns.qty', type: 'number' },
  ],
  items: [{ date: '2026-11-01', qty: 12 }],
  total: 1, page: 1, pageSize: 20,
};

const reader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{
    resource: { type: 'composite', id: 'reports' },
    actions: ['view', 'run', 'export', 'favorite'],
  }],
};

let calls: ApiCall[];

function answer(call: ApiCall): unknown {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: reader };
  if (call.path === 'reports' && call.method === 'GET') {
    return { items: [PURCHASE, SALES], total: 2, page: 1, pageSize: 100 };
  }
  if (call.path === 'reports/favorites' && call.method === 'GET') {
    return { items: [] };
  }
  if (call.path === `reports/${PURCHASE.key}/schema`) return PURCHASE_SCHEMA;
  if (call.path === `reports/${SALES.key}/schema`) return SALES_SCHEMA;
  if (call.path.endsWith('/run') && call.method === 'POST') return RESULT;
  if (call.path.endsWith('/export') && call.method === 'POST') {
    return new Response('date,qty\r\n2026-11-01,12\r\n', {
      status: 200, headers: { 'content-type': 'text/csv; charset=utf-8' },
    });
  }
  if (call.path.startsWith('warehouses')) {
    return { items: [{ id: 'w1', code: 'W001', name: '主仓' }], total: 1 };
  }
  if (call.path.startsWith('items/options')) {
    return {
      items: [{ id: 'i1', code: 'I001', name: '测试物料', spec: null, unitCode: 'PCS' }],
      total: 1,
    };
  }
  if (call.path.startsWith('item-categories')) {
    return { items: [{ id: 'c1', code: 'CAT1', name: '成品' }], total: 1 };
  }
  return new Response(null, { status: 404 });
}

function services(app: { container: { singleton: (...args: unknown[]) => unknown } }) {
  app.container.singleton(
    authorizationClientToken,
    (resolver: { resolve: (token: unknown) => unknown }) =>
      new AuthorizationClient(resolver.resolve(apiClientToken) as never),
  );
}

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <output data-testid='location-search'>{location.search}</output>;
}

async function renderPage() {
  calls = [];
  return renderWithApp(
    <>
      <LocationProbe />
      <Routes>
        <Route path='/reports' element={<ReportsPage />} />
      </Routes>
    </>,
    {
      route: '/reports',
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(answer),
      services,
    },
  );
}

async function openPurchase(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole('button', { name: 'Purchase detail' }, WAIT),
  );
  await screen.findByTestId('reports-required-hint', {}, WAIT);
}

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  option: string,
) {
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
  await user.keyboard('{Escape}');
}

beforeEach(() => {
  calls = [];
  window.localStorage.clear();
});

describe('report page interactions (RS-RPT-002 / RS-RPT-003)', () => {
  it('gates a report until one of its item / warehouse dimensions is chosen', async () => {
    const user = userEvent.setup();
    await renderPage();
    await openPurchase(user);

    const hint = await screen.findByTestId('reports-required-hint', {}, WAIT);
    expect(hint).toHaveTextContent(
      'Select at least one of warehouse or item before generating the report.',
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Generate report' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Generate and export' })).toBeDisabled();
    }, WAIT);

    // 置灰的按钮不派发点击；跑过一次生成请求就说明闸门没生效。
    await user.click(screen.getByRole('button', { name: 'Generate report' }));
    expect(calls.some((call) => call.path.endsWith('/run'))).toBe(false);

    // 「至少一个」：只选仓库也放行。
    await choose(user, 'warehouse', 'W001 主仓');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Generate report' })).toBeEnabled();
    }, WAIT);
    await waitFor(() => {
      expect(screen.queryByTestId('reports-required-hint')).not.toBeInTheDocument();
    }, WAIT);

    await user.click(screen.getByRole('button', { name: 'Generate report' }));
    await waitFor(() => {
      expect(calls.some((call) => call.path.endsWith('/run'))).toBe(true);
    }, WAIT);
    const run = calls.find((call) => call.path.endsWith('/run'));
    expect(run?.json).toMatchObject({ filters: { warehouse: 'w1' } });
  });

  it('does not gate reports without item / warehouse dimensions', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(
      await screen.findByRole('button', { name: 'Sales order tracking' }, WAIT),
    );
    const generate = await screen.findByRole('button', { name: 'Generate report' }, WAIT);
    await waitFor(() => {
      expect(screen.queryByTestId('reports-required-hint')).not.toBeInTheDocument();
    }, WAIT);
    expect(generate).toBeEnabled();
    await user.click(generate);
    await waitFor(() => {
      expect(calls.some((call) => call.path === `reports/${SALES.key}/run`)).toBe(true);
    }, WAIT);
  });

  it('collapses to the common dimensions and expands back to all filters', async () => {
    const user = userEvent.setup();
    await renderPage();
    await openPurchase(user);

    // 打开报表时筛选区是收起的：留下时间与对象这类常用项。
    await waitFor(() => {
      expect(screen.getByTestId('filter-date')).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'item' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'warehouse' })).toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: 'itemCategory' })).not.toBeInTheDocument();
    }, WAIT);

    await user.click(screen.getByRole('button', { name: 'Expand filters' }));
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'itemCategory' })).toBeInTheDocument();
    }, WAIT);
    expect(screen.getByRole('button', { name: 'Collapse filters' }))
      .toHaveAttribute('aria-expanded', 'true');

    await user.click(screen.getByRole('button', { name: 'Collapse filters' }));
    await waitFor(() => {
      expect(screen.queryByRole('combobox', { name: 'itemCategory' })).not.toBeInTheDocument();
    }, WAIT);
    expect(await screen.findByRole('combobox', { name: 'item' }, WAIT)).toBeInTheDocument();
  });

  it('resets all filters and the generated result without regenerating', async () => {
    const user = userEvent.setup();
    await renderPage();
    await openPurchase(user);

    await choose(user, 'warehouse', 'W001 主仓');
    await user.click(screen.getByTestId('measure-qty'));
    await user.click(screen.getByRole('button', { name: 'Generate report' }));
    expect(await screen.findByText('12.00', {}, WAIT)).toBeVisible();
    await waitFor(() => {
      expect(screen.getByTestId('location-search')).toHaveTextContent('cfg=');
    }, WAIT);

    // 生成后再改筛选：结果仍是上一次的，等用户明确生成或重置。
    fireEvent.change(screen.getByTestId('filter-date'), { target: { value: '2026-12-01' } });

    await user.click(screen.getByRole('button', { name: 'Reset filters' }));
    await waitFor(() => {
      expect(screen.getByTestId('filter-date')).toHaveValue('');
    }, WAIT);
    expect(screen.getByRole('combobox', { name: 'warehouse' })).toHaveTextContent('All');
    expect(screen.getByTestId('measure-qty')).toBeChecked();
    // 已出结果与地址栏里的筛选配置都回到打开报表时的状态。
    expect(screen.queryByText('12.00')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('location-search')).not.toHaveTextContent('cfg=');
    }, WAIT);
    // 重置不自动重新生成：只有前面那一次 run。
    expect(calls.filter((call) => call.path.endsWith('/run'))).toHaveLength(1);
    // 初始状态的对象维度没选，生成闸门重新生效。
    expect(screen.getByRole('button', { name: 'Generate report' })).toBeDisabled();
    expect(screen.getByTestId('reports-required-hint')).toBeVisible();
  });
});
