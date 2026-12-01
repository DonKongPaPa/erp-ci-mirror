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
import type { ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import ReportsPage from '../../client/pages/reports/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 界面点验三处里的标题与搜索：报表清单、报表名都是编造的，取自服务端白名单的键形状。
 * 搜索按项目的模糊口径：切词、每词包含、多词同时满足。
 */
const T = 15_000;
const WAIT = { timeout: T };

const BRIEFS = [
  { key: 'purchase_summary_by_item', titleKey: 'reporting.titles.purchase_summary_by_item', category: 'purchase' },
  { key: 'purchase_price_trend', titleKey: 'reporting.titles.purchase_price_trend', category: 'purchase' },
  { key: 'sales_detail', titleKey: 'reporting.titles.sales_detail', category: 'sales' },
  { key: 'stock_movement_detail', titleKey: 'reporting.titles.stock_movement_detail', category: 'stock' },
] as const;

const SCHEMA = {
  dimensions: ['date'],
  measures: [],
  columns: [{ key: 'date', labelKey: 'reporting.columns.date', type: 'text' }],
};

const reader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id: 'reports' }, actions: ['view'] }],
};

let calls: ApiCall[];

function answer(call: ApiCall): unknown {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: reader };
  if (call.path === 'reports' && call.method === 'GET') {
    return { items: BRIEFS, total: BRIEFS.length, page: 1, pageSize: 100 };
  }
  if (call.path === 'reports/favorites' && call.method === 'GET') return { items: [] };
  const schema = /^reports\/([^/]+)\/schema$/u.exec(call.path);
  if (schema) {
    if (BRIEFS.some((brief) => brief.key === schema[1])) return SCHEMA;
    return new Response(null, { status: 404 });
  }
  if (call.path.endsWith('/run') && call.method === 'POST') {
    return { columns: SCHEMA.columns, items: [], total: 0, page: 1, pageSize: 20 };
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

async function renderPage(
  copy: typeof enUS | typeof zhCN,
  route = '/reports',
) {
  calls = [];
  return renderWithApp(
    <>
      <LocationProbe />
      <Routes>
        <Route path='/reports' element={<ReportsPage />} />
      </Routes>
    </>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: copy },
      fetch: answerApi(answer),
      services,
    },
  );
}

beforeEach(() => {
  calls = [];
});

describe('report center titles and name search (界面点验补修)', () => {
  it.each([
    ['en-US', enUS, 'Purchase summary by item'],
    ['zh-CN', zhCN, '采购汇总表（按物品）'],
  ] as const)(
    '%s renders the report title instead of the raw key',
    async (_locale, copy, title) => {
      await renderPage(copy);
      await userEvent.click(
        await screen.findByRole('button', { name: title }, WAIT),
      );
      // 表单装配完成才算真的打开了这张报表；只点按钮不做这一步会落在空窗口里。
      expect(await screen.findByTestId('filter-date', {}, WAIT)).toBeInTheDocument();
      // 左侧按钮与右侧卡片标题都必须是译文，不能漏出 reporting.titles. 前缀。
      expect((await screen.findAllByText(title, {}, WAIT)).length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText(/reporting\.titles\./u)).not.toBeInTheDocument();
    },
  );

  it('fuzzy-filters by report name, focuses on entry and keeps q in the URL', async () => {
    await renderPage(zhCN);
    const input = await screen.findByRole('searchbox', { name: '搜索报表名称' }, WAIT);
    expect(input).toHaveFocus();
    expect(
      await screen.findByRole('button', { name: '采购汇总表（按物品）' }, WAIT),
    ).toBeVisible();

    const user = userEvent.setup();
    await user.type(input, '采购 走势');

    // 两个词同时满足：走势表留下，汇总表被收窄掉。
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '采购汇总表（按物品）' })).not.toBeInTheDocument();
    }, WAIT);
    expect(
      await screen.findByRole('button', { name: '采购价格走势表' }, WAIT),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: '销售明细表' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('location-search')).toHaveTextContent('q=');
    }, WAIT);
    const search = new URLSearchParams(screen.getByTestId('location-search').textContent ?? '');
    expect(search.get('q')).toBe('采购 走势');
  });

  it('restores the name filter from q on a fresh entry', async () => {
    await renderPage(zhCN, '/reports?q=%E9%87%87%E8%B4%AD');
    expect(await screen.findByRole('button', { name: '采购价格走势表' }, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: '销售明细表' })).not.toBeInTheDocument();
    expect(await screen.findByRole('searchbox', { name: '搜索报表名称' }, WAIT)).toHaveValue('采购');
  });
});
