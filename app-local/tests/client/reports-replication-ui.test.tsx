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
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';

import enUS from '../../client/locales/en-US.js';
import ReportsPage from '../../client/pages/reports/index.js';
import { readUrlConfig } from '../../client/pages/reports/config.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** 图表组件只验切换与传参，画布交给 echarts 自己；聚合口径在 chart.test.ts 里钉。 */
vi.mock('#components/erp/report-chart', () => ({
  default: ({ option }: { readonly option: { series: readonly unknown[] } }) => (
    <div data-testid='reports-chart' data-series={option.series.length} />
  ),
}));

const T = 15_000;
const WAIT = { timeout: T };
const BRIEF = {
  key: 'sales_tracking', titleKey: 'reporting.titles.sales_tracking', category: 'sales',
};
const SCHEMA = {
  dimensions: ['date', 'customer'],
  measures: ['shippedQty'],
  columns: [
    { key: 'date', labelKey: 'reporting.columns.date', type: 'text', filter: { type: 'date', dateMode: 'day' } },
    { key: 'customer', labelKey: 'reporting.columns.customer', type: 'text', filter: { type: 'partner', kind: 'customer' } },
    { key: 'shippedQty', labelKey: 'reporting.columns.shippedQty', type: 'number' },
  ],
};
const RESULT = {
  columns: SCHEMA.columns,
  items: [
    { date: '2026-11-01', customer: '甲客户', shippedQty: 12 },
    { date: '2026-12-02', customer: '乙客户', shippedQty: 8 },
  ],
  total: 2, page: 1, pageSize: 20,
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
    return { items: [BRIEF], total: 1, page: 1, pageSize: 100 };
  }
  if (call.path === 'reports/favorites' && call.method === 'GET') return { items: [] };
  if (call.path === `reports/${BRIEF.key}/schema`) return SCHEMA;
  if (call.path === `reports/${BRIEF.key}/run` && call.method === 'POST') return RESULT;
  if (call.path === `reports/${BRIEF.key}/export` && call.method === 'POST') {
    return new Response('date,shippedQty\r\n2026-11-01,12\r\n', {
      status: 200, headers: { 'content-type': 'text/csv; charset=utf-8' },
    });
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

async function renderPage(route = `/reports?key=${BRIEF.key}`) {
  calls = [];
  return renderWithApp(
    <Routes>
      <Route path='/reports' element={<ReportsPage />} />
      <Route path='/stock' element={<p>库存查询页</p>} />
    </Routes>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(answer),
      services,
    },
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

describe('报表中心复刻补齐', () => {
  it('RS-RPT-004：生成并导出一次发出 run 与 export 两个请求', async () => {
    await renderPage();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Generate and export' }, WAIT),
    );
    await waitFor(() => {
      expect(calls.some((call) => call.path === `reports/${BRIEF.key}/export`)).toBe(true);
    }, WAIT);
    expect(calls.some((call) => call.path === `reports/${BRIEF.key}/run`)).toBe(true);
  });

  it('RS-RPT-004：筛选配置保存后可从 localStorage 应用回来', async () => {
    await renderPage();
    const user = userEvent.setup();
    await screen.findByTestId('filter-date', {}, WAIT);
    await user.clear(screen.getByTestId('filter-date'));
    await user.type(screen.getByTestId('filter-date'), '2026-11-01');
    await user.type(screen.getByTestId('filter-config-name'), '月度');
    await user.click(screen.getByRole('button', { name: 'Save filter configuration' }));

    expect(
      JSON.parse(window.localStorage.getItem(`reports:filter-config:${BRIEF.key}`) ?? '{}'),
    ).toHaveProperty('月度.filters.date', '2026-11-01');

    await user.clear(screen.getByTestId('filter-date'));
    await user.click(await screen.findByRole('button', { name: 'Apply filter configuration：月度' }, WAIT));
    await waitFor(() => {
      expect((screen.getByTestId('filter-date') as HTMLInputElement).value).toBe('2026-11-01');
    }, WAIT);
  });

  it('RS-RPT-002：生成把当前筛选提交给服务端，重开报表只恢复白名单内的键', async () => {
    await renderPage();
    const user = userEvent.setup();
    await screen.findByTestId('filter-date', {}, WAIT);
    await user.type(screen.getByTestId('filter-date'), '2026-11-01');
    await user.click(screen.getByRole('button', { name: 'Generate report' }));
    await waitFor(() => {
      expect(calls.some((call) => call.path === `reports/${BRIEF.key}/run`)).toBe(true);
    }, WAIT);
    const runCall = calls.find((call) => call.path === `reports/${BRIEF.key}/run`);
    expect((runCall?.json as { filters?: Record<string, unknown> })?.filters?.date)
      .toBe('2026-11-01');

    // URL 还原只认服务端 schema 白名单：多塞的键与度量必须被丢掉。
    const restored = readUrlConfig(new URLSearchParams({
      cfg: JSON.stringify({
        filters: { date: '2026-12-01', price: '9' }, dimensions: ['date', 'bogus'],
        measures: ['shippedQty', 'nope'],
      }),
    }), SCHEMA);
    expect(restored).toEqual({
      filters: { date: '2026-12-01' }, dimensions: ['date'], measures: ['shippedQty'],
    });
  });

  it('RS-RPT-002：带 cfg 的 URL 打开报表只恢复白名单内的键', async () => {
    const cfg = {
      filters: { date: '2026-12-01', price: '9' }, dimensions: ['date', 'bogus'],
      measures: ['shippedQty', 'nope'],
    };
    await renderPage(`/reports?key=${BRIEF.key}&cfg=${encodeURIComponent(JSON.stringify(cfg))}`);
    await waitFor(() => {
      expect(screen.getByTestId('filter-date')).toBeInTheDocument();
    }, WAIT);
    expect((screen.getByTestId('filter-date') as HTMLInputElement).value).toBe('2026-12-01');
    expect(screen.queryByTestId('filter-price')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dimension-bogus')).not.toBeInTheDocument();
    const autoRunCall = calls.find((call) => call.path === `reports/${BRIEF.key}/run`);
    expect(autoRunCall).toBeUndefined();
  });

  it('RS-RPT-006：切到图表视图按月聚合，切回表格还在', async () => {
    await renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Generate report' }, WAIT));
    await screen.findByTestId('reports-result', {}, WAIT);
    await user.click(screen.getByRole('button', { name: 'Chart' }));
    const chart = await screen.findByTestId('reports-chart', {}, WAIT);
    expect(chart.getAttribute('data-series')).toBe('1');
    // Select 是 shadcn 触发器 + option 列表，不是原生 <select>：先点触发器再点选项。
    await user.click(screen.getByTestId('chart-granularity'));
    await user.click(await screen.findByRole('option', { name: 'Month' }, WAIT));
    expect(await screen.findByTestId('reports-chart', {}, WAIT)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Table' }));
    await waitFor(() => {
      expect(screen.queryByTestId('reports-chart')).not.toBeInTheDocument();
    }, WAIT);
  });

  it('RS-RPT-026：报表中心给库存查询页留入口，不重复定义查询报表', async () => {
    await renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Stock query' }, WAIT));
    expect(await screen.findByText('库存查询页', {}, WAIT)).toBeVisible();
    expect(calls.some((call) => call.path.startsWith('reports/stock'))).toBe(false);
  });
});
