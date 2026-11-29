import { apiClientToken } from '@nocobase/app-client';
import {
  resolveAppClientContributions,
  type AppClientRegisteredRoute,
} from '@nocobase/app-client/plugins';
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
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import ProductionBoardPage from '../../client/pages/production/board.js';
import ProductionStatsPage from '../../client/pages/production/stats.js';
import applicationRoutes from '../../client/routes.js';
import {
  buildRouteNavigation,
  routeKey,
} from '../../client/routing/route-navigation.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-091 页面片：只换掉 HTTP，权限与路由都是真的；数据一律编造。
 * 请求与响应形状照服务端 `server/routes/production-dashboard*.ts`。
 */
const T = 15_000;
const WAIT = { timeout: T };

const VIEW: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'productionDashboards' },
      actions: ['view'],
    },
  ],
};
const DENIED: AuthorizationSnapshot = { unrestricted: false, permissions: [] };

const DOC_NO = 'WO-0001';
const BOARD_ITEM = {
  workOrderId: 'wo1',
  docNo: DOC_NO,
  product: {
    id: 'i1',
    code: 'P-01',
    name: 'Sample product',
    spec: 'Spec A',
    unitCode: 'EA',
  },
  salesOrderNo: 'SO-0001',
  status: 'online',
  planQty: 100,
  goodQty: 60,
  badQty: 10,
  progressPct: 0.7,
  workCenterName: 'Sample work center',
};
const BOARD_SECOND = {
  ...BOARD_ITEM,
  workOrderId: 'wo2',
  docNo: 'WO-0002',
  salesOrderNo: null,
  status: 'issued',
  planQty: 50,
  goodQty: 40,
  badQty: 5,
  progressPct: 0.9,
  workCenterName: null,
};
const BOARD = {
  items: [BOARD_ITEM, BOARD_SECOND],
  total: 2,
  page: 1,
  pageSize: 20,
};
const STAT_ITEM = {
  key: 'wc1',
  label: 'Sample work center',
  outputQty: 120,
  goodQty: 100,
  badQty: 20,
  goodRate: 0.8333,
  hours: 12.5,
};
const STATS = { items: [STAT_ITEM], total: 1, page: 1, pageSize: 20 };

let permissions: AuthorizationSnapshot;
let calls: ApiCall[];
let boardResponse: unknown;
let statsResponse: unknown;

function answer(call: ApiCall): unknown {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'production/board' && call.method === 'GET')
    return boardResponse;
  if (call.path === 'production/stats' && call.method === 'GET')
    return statsResponse;
  return new Response(null, { status: 404 });
}

function services(app: {
  container: { singleton: (...args: unknown[]) => unknown };
}): void {
  app.container.singleton(
    authorizationClientToken,
    (resolver: { resolve: (token: unknown) => unknown }) =>
      new AuthorizationClient(resolver.resolve(apiClientToken) as never),
  );
}

async function renderBoard(
  snapshot: AuthorizationSnapshot,
  route = '/production/board',
): Promise<void> {
  permissions = snapshot;
  calls = [];
  await renderWithApp(
    <Routes>
      <Route path='/production/board' element={<ProductionBoardPage />} />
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

async function renderStats(
  snapshot: AuthorizationSnapshot,
  route = '/production/stats',
  locale = 'en-US',
): Promise<void> {
  permissions = snapshot;
  calls = [];
  await renderWithApp(
    <Routes>
      <Route path='/production/stats' element={<ProductionStatsPage />} />
    </Routes>,
    {
      route,
      locale,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: locale === 'zh-CN' ? zhCN : enUS },
      fetch: answerApi(answer),
      services,
    },
  );
}

const MES_PAGES = [
  'mesWorkCenters',
  'mesOperations',
  'mesProcessRoutes',
  'mesDefectItems',
  'mesReportRules',
  'mesOperationPrices',
] as const;

const routes = resolveAppClientContributions([
  {
    packageName: '@nocobase/app-template-default',
    source: 'application',
    routes: applicationRoutes,
  },
]).routes;

function productionChildren(allowed: readonly string[]): readonly string[] {
  const allow = new Set<string>(allowed);
  const denied = new Set<string>();
  const visit = (nodes: readonly AppClientRegisteredRoute[]): void => {
    for (const route of nodes) {
      if (
        route.componentLoader &&
        route.authz !== 'skip' &&
        route.authz !== 'unrestricted' &&
        !allow.has(route.authz.resource.id)
      )
        denied.add(routeKey(route));
      visit(route.children ?? []);
    }
  };
  visit(routes);
  const menu = buildRouteNavigation(routes, denied);
  const group = menu.find((item) => item.route.name === 'businessProduction');
  return (group?.children ?? []).map((child) => String(child.route.name));
}

beforeEach(() => {
  boardResponse = BOARD;
  statsResponse = STATS;
});

describe('工单进度板（R-091 页面片）', () => {
  it('按 URL 的筛选条件发请求，并用列表行汇总统计磁贴', async () => {
    await renderBoard(
      VIEW,
      '/production/board?status=online&workCenterId=wc1&salesOrderId=so1&from=2026-11-01&to=2026-11-30',
    );

    expect(await screen.findByText(DOC_NO, {}, WAIT)).toBeVisible();
    const call = calls.find((item) => item.path === 'production/board');
    expect(call?.method).toBe('GET');
    expect(call?.query).toMatchObject({
      status: 'online',
      workCenterId: 'wc1',
      salesOrderId: 'so1',
      from: '2026-11-01',
      to: '2026-11-30',
      page: '1',
      pageSize: '20',
    });
    expect(
      within(screen.getByRole('table')).getByText('In production'),
    ).toBeVisible();

    const tiles = screen.getByTestId('board-totals');
    expect(within(tiles).getByTestId('board-total-plan')).toHaveTextContent(
      '150',
    );
    expect(within(tiles).getByTestId('board-total-good')).toHaveTextContent(
      '100',
    );
    expect(within(tiles).getByTestId('board-total-bad')).toHaveTextContent(
      '15',
    );
    expect(within(tiles).getByTestId('board-total-orders')).toHaveTextContent(
      '2',
    );
    expect(within(tiles).getByTestId('board-total-scope')).toHaveTextContent(
      'Current page',
    );
  });

  it('服务端给了 totals 时磁贴用服务端的全量口径，不用本页行', async () => {
    boardResponse = {
      ...BOARD,
      totals: { planQty: 999, goodQty: 888, badQty: 777, orders: 666 },
    };
    await renderBoard(VIEW);

    expect(await screen.findByText(DOC_NO, {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('board-total-plan')).toHaveTextContent('999');
    expect(screen.getByTestId('board-total-orders')).toHaveTextContent('666');
    expect(screen.getByTestId('board-total-scope')).toHaveTextContent(
      'All work orders',
    );
  });

  it('没有只读动作的会话不发请求，也不渲染数据', async () => {
    await renderBoard(DENIED);

    expect(await screen.findByRole('alert', {}, WAIT)).toBeVisible();
    expect(calls.some((item) => item.path === 'production/board')).toBe(false);
    expect(screen.queryByText(DOC_NO)).not.toBeInTheDocument();
  });
});

describe('生产统计看板（R-091 页面片）', () => {
  it('缺维度时给引导，不发请求', async () => {
    await renderStats(VIEW, '/production/stats?from=2026-11-01&to=2026-11-30');

    expect(
      await screen.findByText(/Choose a dimension/i, {}, WAIT),
    ).toBeVisible();
    expect(calls.some((item) => item.path === 'production/stats')).toBe(false);
  });

  it('缺日期时给引导，不发请求', async () => {
    await renderStats(VIEW, '/production/stats?dimension=workCenter');

    expect(
      await screen.findByText(/Choose a date range/i, {}, WAIT),
    ).toBeVisible();
    expect(calls.some((item) => item.path === 'production/stats')).toBe(false);
  });

  it('切换维度按新维度发请求，良品率与工时按约定格式显示', async () => {
    await renderStats(VIEW, '/production/stats?from=2026-11-01&to=2026-11-30');

    const user = userEvent.setup();
    const dimension = await screen.findByRole(
      'combobox',
      { name: 'Dimension' },
      WAIT,
    );
    await user.click(dimension);
    await user.click(
      await screen.findByRole('option', { name: 'Work center' }, WAIT),
    );

    expect(
      await screen.findByText('Sample work center', {}, WAIT),
    ).toBeVisible();
    const call = calls
      .filter((item) => item.path === 'production/stats')
      .at(-1);
    expect(call?.query).toMatchObject({
      dimension: 'workCenter',
      from: '2026-11-01',
      to: '2026-11-30',
      page: '1',
      pageSize: '20',
    });

    const row = (
      await screen.findByText('Sample work center', {}, WAIT)
    ).closest('tr');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('120')).toBeVisible();
    expect(within(row as HTMLElement).getByText('83.3%')).toBeVisible();
    expect(within(row as HTMLElement).getByText('12.50')).toBeVisible();
  });

  it.each([
    [
      'PROD_DASH_DIMENSION_INVALID',
      '统计维度不合法，请在「工作中心 / 工序 / 班次 / 成品」中重新选择。',
    ],
    [
      'PROD_DASH_RANGE_INVALID',
      '日期范围不合法，请同时填写开始与结束日期，且开始不能晚于结束。',
    ],
    ['PROD_DASH_PAGE_INVALID', '页码不合法，请在 1 到 100 之间重新选择。'],
    ['PROD_DASH_FORBIDDEN', '没有生产统计看板的访问权限，请联系管理员授权。'],
  ])('规则码 %s 映射成中文引导', async (reason, hint) => {
    statsResponse = Response.json(
      { error: { reason, message: 'raw server message' } },
      { status: reason === 'PROD_DASH_FORBIDDEN' ? 403 : 400 },
    );
    await renderStats(
      VIEW,
      '/production/stats?dimension=workCenter&from=2026-11-01&to=2026-11-30',
      'zh-CN',
    );

    expect(await screen.findByText(hint, {}, WAIT)).toBeVisible();
    expect(screen.queryByText('raw server message')).not.toBeInTheDocument();
  });

  it('没有只读动作的会话不发请求', async () => {
    await renderStats(
      DENIED,
      '/production/stats?dimension=workCenter&from=2026-11-01&to=2026-11-30',
    );

    expect(await screen.findByRole('alert', {}, WAIT)).toBeVisible();
    expect(calls.some((item) => item.path === 'production/stats')).toBe(false);
  });
});

describe('生产分组入口（R-091 页面片）', () => {
  it('两个看板排在工单与报工之后', () => {
    expect(productionChildren(['mesSettings', 'productionDashboards', 'workOrders', 'workReports'])).toEqual(
      [...MES_PAGES, 'workOrders', 'workReports', 'productionBoard', 'productionStats'],
    );
  });

  it('没有 productionDashboards.view 的会话看不到两个入口', () => {
    const names = productionChildren(['mesSettings']);
    expect(names).toEqual([...MES_PAGES]);
    expect(names).not.toContain('productionBoard');
    expect(names).not.toContain('productionStats');
  });
});
