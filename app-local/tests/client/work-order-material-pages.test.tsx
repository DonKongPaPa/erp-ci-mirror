import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { apiClientToken } from '@nocobase/app-client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveAppClientContributions } from '@nocobase/app-client/plugins';
import applicationRoutes from '../../client/routes.js';
import { buildRouteNavigation, routeKey } from '../../client/routing/route-navigation.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import { BUSINESS_GROUPS } from '../../client/lib/business-navigation.js';
import { today } from '../../client/pages/orders/model.js';
import { ACTION_ICONS } from '../../client/lib/action-icons.js';
import { expectActionIcon } from './action-icon-assert.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-020 复刻波 3 加片三（W3-2）：按工单领料单与退料单页面。
 * 真实 hook 与路由容器，HTTP 用夹具，数据一律编造。先红后绿：页面与路由实现之前这一份必须红。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-29T08:00:00.000Z';
const namespaces = {
  [packageMetadata.name]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};
const notFound = () => new Response(null, { status: 404 });

const ITEM = { id: 'item1', code: 'M-1', name: 'Sample steel sheet', spec: null, unitCode: 'KG' };
const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Sample main warehouse' };
const WORK_ORDER = {
  id: 'wo1',
  docNo: 'WO-20261129-0001',
  productId: 'p1',
  product: { id: 'p1', code: 'P-1', name: 'Sample product' },
  status: 'online',
  planQty: 5,
  demandDate: '2026-11-29',
  lockedBom: { bomId: 'b1', docNo: 'BOM-1', version: '1', effectiveFrom: '2026-11-01', effectiveTo: null },
};
const EXPLODE = {
  productId: 'p1',
  asOf: '2026-11-01',
  levels: 1,
  root: { bomId: 'b1', docNo: 'BOM-1', version: '1', productId: 'p1', isDefault: true, effectiveFrom: '2026-11-01', effectiveTo: null },
  nodes: [{ nodeId: 'n1', parentNodeId: null, bomId: 'b1', docNo: 'BOM-1', version: '1', itemId: 'item1', item: ITEM, qtyPerUnit: 10, lossRate: 0, effectiveQty: 10, depth: 1 }],
  totals: [{ itemId: 'item1', code: ITEM.code, name: ITEM.name, unitCode: 'KG', qty: 10, bomNodeId: 'n1' }],
  cycles: [],
};

type Raw = Record<string, unknown>;
const issue = (overrides: Raw = {}): Raw => ({
  id: 'issue1',
  docNo: 'LL-20261129-0001',
  workOrderId: 'wo1',
  issueDate: '2026-11-29',
  warehouseId: 'w1',
  status: 'draft',
  remark: 'Sample issue remark',
  createdAt: NOW,
  updatedAt: NOW,
  lines: [{
    id: 'il1', issueId: 'issue1', itemId: 'item1', item: ITEM,
    plannedQty: 10, qty: 6, bomNodeId: 'n1', warehouseId: 'w1', batchNo: 'B1',
    overIssued: false, note: null,
  }],
  ...overrides,
});
const returned = (overrides: Raw = {}): Raw => ({
  id: 'return1',
  docNo: 'TL-20261129-0001',
  workOrderId: 'wo1',
  returnDate: '2026-11-29',
  warehouseId: 'w1',
  status: 'draft',
  remark: 'Sample return remark',
  createdAt: NOW,
  updatedAt: NOW,
  lines: [{
    id: 'rl1', returnId: 'return1', issueLineId: 'il1', itemId: 'item1', item: ITEM,
    qty: 4, note: null,
  }],
  ...overrides,
});
const page = (...items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });

const grant = (id: string, actions: string[]) => ({ resource: { type: 'composite', id }, actions });
const maker: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('productionIssues', ['view', 'create', 'update']),
    grant('materialReturns', ['view', 'create', 'update']),
    grant('workOrders', ['view']),
    grant('boms', ['explode']),
    grant('inventory', ['warehouseView']),
    grant('items', ['view']),
  ],
};
const keeper: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('productionIssues', ['void']), grant('materialReturns', ['void'])],
};
/** R-155 S3：仓管补 productionIssues.view 后进得了领料单页；过账动作仍是 post。 */
const store: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('productionIssues', ['view', 'post', 'void']),
    grant('materialReturns', ['view', 'post', 'void']),
    grant('workOrders', ['view', 'receiptView']),
  ],
};
/** R-155 S3：production 角色补 warehouseView 与 explode 后的实际授权（领料表单依赖）。 */
const productionRole: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('productionIssues', ['view', 'create', 'update']),
    grant('materialReturns', ['view', 'create', 'update']),
    grant('workOrders', ['view', 'operate']),
    grant('workReports', ['view', 'create', 'post']),
    grant('internalProductionOrders', ['view', 'create', 'update', 'issue']),
    grant('mesSettings', ['view']),
    grant('inventory', ['warehouseView']),
    grant('boms', ['explode']),
    grant('items', ['view']),
  ],
};
const nobody: AuthorizationSnapshot = { unrestricted: false, permissions: [] };

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET production-issues': () => page(issue()),
    'GET material-returns': () => page(returned()),
    'GET production-issues/issue1': () => issue(),
    'GET material-returns/return1': () => returned(),
    'GET warehouses': () => page(WAREHOUSE),
    'GET items': () => page(ITEM),
    'GET work-orders': (call) => page({
      ...WORK_ORDER,
      ...(call.query?.status === 'completed'
        ? { id: 'wo2', docNo: 'WO-20261129-0002' }
        : {}),
    }),
    'GET work-orders/wo1': () => WORK_ORDER,
    'GET boms/explode': () => EXPLODE,
  };
});

async function renderAt(
  route: string,
  grants: AuthorizationSnapshot,
  locale = 'en-US',
  nestedIssues = false,
) {
  permissions = grants;
  function LocationProbe() {
    const location = useLocation();
    return <span data-testid='location'>{location.pathname}</span>;
  }
  const issueModule = await import('../../client/pages/production-issue-docs/index.js');
  const issueNewModule = await import('../../client/pages/production-issue-docs/new.js');
  const issueDetailModule = await import('../../client/pages/production-issue-docs/detail.js');
  const returnModule = await import('../../client/pages/material-return-docs/index.js');
  const returnNewModule = await import('../../client/pages/material-return-docs/new.js');
  const returnDetailModule = await import('../../client/pages/material-return-docs/detail.js');
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        {nestedIssues ? (
          // 与 routes.ts 一致：新建与详情是挂在领料单列表下的子路由，相对导航 '../' 回到列表。
          <Route path='/production-issue-docs' element={<issueModule.default />}>
            <Route path='new' element={<issueNewModule.default />} />
            <Route path=':issueId' element={<issueDetailModule.default />} />
          </Route>
        ) : (
          <>
            <Route path='/production-issue-docs' element={<issueModule.default />} />
            <Route path='/production-issue-docs/new' element={<issueNewModule.default />} />
            <Route path='/production-issue-docs/:issueId' element={<issueDetailModule.default />} />
          </>
        )}
        <Route path='/material-return-docs' element={<returnModule.default />} />
        <Route path='/material-return-docs/new' element={<returnNewModule.default />} />
        <Route path='/material-return-docs/:returnId' element={<returnDetailModule.default />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces,
      locale,
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

describe('R-020 工单领料 / 退料页面：控制台', () => {
  it('新建页数据回来后没有 Select 受控状态切换的控制台错误', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = userEvent.setup();
    try {
      for (const route of ['/production-issue-docs/new', '/material-return-docs/new']) {
        const page = await renderAt(route, maker);
        // 选到具体值才真正触发 undefined → 有值的切换；等选项出现确保数据已经回来。
        await user.click(await screen.findByRole(
          'combobox', { name: enUS.productionMaterials.fields.workOrder }, WAIT,
        ));
        await user.click(await screen.findByRole(
          'option', { name: /WO-20261129-0001/u }, WAIT,
        ));
        await user.click(await screen.findByRole(
          'combobox', { name: enUS.productionMaterials.fields.warehouse }, WAIT,
        ));
        await user.click(await screen.findByRole(
          'option', { name: /Sample main warehouse/u }, WAIT,
        ));
        await act(async () => { await Promise.resolve(); });
        page.unmount();
      }
      const uncontrolled = errors.mock.calls.filter((call) =>
        call.some((part) => String(part).toLowerCase().includes('uncontrolled')),
      );
      expect(uncontrolled).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });
});

describe('R-020 工单领料 / 退料页面：路由与入口', () => {
  it('两张单据登记在生产分组末尾，接在工单、看板与委外加工单之后', () => {
    const resolved = resolveAppClientContributions([
      { packageName: packageMetadata.name, source: 'application', routes: applicationRoutes },
    ]).routes;
    const find = (name: string) => {
      const walk = (nodes: readonly any[]): any => {
        for (const node of nodes) {
          if (node.name === name) return node;
          const nested = walk(node.children ?? []);
          if (nested) return nested;
        }
        return undefined;
      };
      return walk(resolved);
    };
    expect(find('productionIssueDocs')?.path).toBe('/production-issue-docs');
    expect(find('materialReturnDocs')?.path).toBe('/material-return-docs');
    const group = BUSINESS_GROUPS.find((entry) => entry.name === 'businessProduction');
    expect(group?.pages).toEqual([
      'mesWorkCenters', 'mesOperations', 'mesProcessRoutes', 'mesDefectItems',
      'mesReportRules', 'processDocChanges', 'mesOperationPrices', 'mesWorkTimes',
      'internalProductionOrders', 'workOrders', 'workReports',
      'productionBoard', 'productionStats', 'outsourcingOrders',
      'productionIssueDocs', 'materialReturnDocs', 'productUnits',
    ]);
    const denied = new Set<string>(
      resolved.filter((route: any) => route.componentLoader).map((route: any) => routeKey(route)),
    );
    const withNone = buildRouteNavigation(resolved, denied);
    expect(withNone.some((item) => item.route.name === 'productionIssueDocs')).toBe(false);
    expect(withNone.some((item) => item.route.name === 'materialReturnDocs')).toBe(false);
  });
});

describe('R-020 工单领料 / 退料页面：列表', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** jsdom 没有布局：按查询串回答断点，手机认 max-width。 */
  function viewport(width: number): void {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  }

  it('两张列表显示中文状态徽标与两位小数、右对齐的数量', async () => {
    const first = await renderAt('/production-issue-docs', maker, 'zh-CN');
    expect(await screen.findByText('LL-20261129-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByText('草稿')).toBeVisible();
    expect(screen.getByText('Sample issue remark')).toBeVisible();
    const qty = screen.getByText('6.00');
    expect(qty).toBeVisible();
    expect(qty.className).toContain('text-right');
    expect(screen.getByRole('button', { name: zhCN.productionMaterials.actions.newIssue })).toBeVisible();
    first.unmount();

    await renderAt('/material-return-docs', maker, 'zh-CN');
    expect(await screen.findByText('TL-20261129-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByText('4.00')).toBeVisible();
  });

  it('手机卡片：单号链接 + 状态 + 工单/日期/数量上卡', async () => {
    viewport(375);
    await renderAt('/production-issue-docs', maker, 'en-US');

    const title = await screen.findByRole(
      'link',
      { name: 'LL-20261129-0001' },
      WAIT,
    );
    // 手机宽不吃表格，吃卡片；先等到真实记录（不是骨架卡）再断言。
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const card = title.closest('[data-slot="record-card"]');
    expect(card).not.toBeNull();
    // 关键字段：工单号（options 异步到，等到文档号替换裸 id）、单据日期、数量合计。
    expect(
      await within(card!).findByText('WO-20261129-0001', {}, WAIT),
    ).toBeVisible();
    expect(
      within(card!).getByText(enUS.productionMaterials.columns.workOrder),
    ).toBeVisible();
    expect(
      within(card!).getByText(enUS.productionMaterials.fields.issueDate),
    ).toBeVisible();
    expect(within(card!).getByText('6.00')).toBeVisible();
    expect(
      within(card!).getByText(enUS.productionMaterials.status.draft),
    ).toBeVisible();
  });
});

describe('R-020 工单领料 / 退料页面：新建', () => {
  it('只列可领料工单，按 BOM 带出上限，提交体只含服务端接受的键', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST production-issues': (call) => {
        stored.body = call.json;
        return issue({ id: 'issue9', docNo: 'LL-20261129-0009' });
      },
    };
    await renderAt('/production-issue-docs/new', maker);
    await user.click(await screen.findByRole('combobox', { name: enUS.productionMaterials.fields.workOrder }, WAIT));
    await user.click(await screen.findByRole('option', { name: /WO-20261129-0001/u }, WAIT));
    await user.click(await screen.findByRole('combobox', { name: enUS.productionMaterials.fields.warehouse }, WAIT));
    await user.click(await screen.findByRole('option', { name: /Sample main warehouse/u }, WAIT));
    const qty = await screen.findByRole('textbox', { name: enUS.productionMaterials.fields.thisQty }, WAIT);
    fireEvent.change(qty, { target: { value: '4' } });
    await user.click(await screen.findByRole('button', { name: enUS.productionMaterials.actions.save }, WAIT));
    await waitFor(() => expect(stored.body).toBeDefined(), WAIT);
    expect(stored.body).toEqual({
      workOrderId: 'wo1',
      issueDate: today(),
      warehouseId: 'w1',
      remark: '',
      // R-155 S3：计划消耗量 = BOM 单耗 10 × 工单计划数 5 = 50。
      lines: [{ itemId: 'item1', plannedQty: 50, bomNodeId: 'n1', qty: 4, note: '' }],
    });
    // 只列 online / completed：两个请求都带 status，不会把 issued / closed 工单拉进来。
    const woCalls = api.mock.calls.filter((call) => call[0].path === 'work-orders');
    expect(woCalls.map((call) => String(call[0].query?.status ?? ''))).toEqual(['online', 'completed']);
  });

  it('R-155 S3：production 角色的领料表单能选仓库，计划消耗量按单耗 × 工单计划数带出', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST production-issues': (call) => {
        stored.body = call.json;
        return issue({ id: 'issue9', docNo: 'LL-20261129-0009' });
      },
    };
    await renderAt('/production-issue-docs/new', productionRole, 'zh-CN');
    await user.click(await screen.findByRole('combobox', { name: zhCN.productionMaterials.fields.workOrder }, WAIT));
    await user.click(await screen.findByRole('option', { name: /WO-20261129-0001/u }, WAIT));
    // 计划消耗量不是 0.00：单耗 10 × 工单计划数 5。
    expect(await screen.findByText('50.00', {}, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('combobox', { name: zhCN.productionMaterials.fields.warehouse }, WAIT));
    const option = await screen.findByRole('option', { name: /Sample main warehouse/u }, WAIT);
    expect(option).toBeVisible();
    await user.click(option);
    const qty = await screen.findByRole('textbox', { name: zhCN.productionMaterials.fields.thisQty }, WAIT);
    fireEvent.change(qty, { target: { value: '4' } });
    await user.click(await screen.findByRole('button', { name: zhCN.productionMaterials.actions.save }, WAIT));
    await waitFor(() => expect(stored.body).toBeDefined(), WAIT);
    expect(stored.body).toMatchObject({
      workOrderId: 'wo1',
      warehouseId: 'w1',
      lines: [{ itemId: 'item1', plannedQty: 50, qty: 4 }],
    });
  });

  it('R-155 S3：本次领料超过计划消耗量只标记超耗，不拦截提交（与服务端一致）', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST production-issues': (call) => {
        stored.body = call.json;
        return issue({ id: 'issue9', docNo: 'LL-20261129-0009' });
      },
    };
    await renderAt('/production-issue-docs/new', maker, 'zh-CN');
    await user.click(await screen.findByRole('combobox', { name: zhCN.productionMaterials.fields.workOrder }, WAIT));
    await user.click(await screen.findByRole('option', { name: /WO-20261129-0001/u }, WAIT));
    await user.click(await screen.findByRole('combobox', { name: zhCN.productionMaterials.fields.warehouse }, WAIT));
    await user.click(await screen.findByRole('option', { name: /Sample main warehouse/u }, WAIT));
    const qty = await screen.findByRole('textbox', { name: zhCN.productionMaterials.fields.thisQty }, WAIT);
    // 计划消耗量 50（单耗 10 × 计划数 5），领 51 即超耗。
    fireEvent.change(qty, { target: { value: '51' } });
    const hint = await screen.findByTestId('issue-over-item1', {}, WAIT);
    expect(hint).toBeVisible();
    expect(hint.getAttribute('role')).toBe('status');
    expect(hint.textContent).toContain(zhCN.productionMaterials.hints.overIssue);
    // 不拦提交：请求照发，超耗由服务端写 over_issued。
    await user.click(await screen.findByRole('button', { name: zhCN.productionMaterials.actions.save }, WAIT));
    await waitFor(() => expect(stored.body).toBeDefined(), WAIT);
    expect(stored.body).toMatchObject({
      workOrderId: 'wo1',
      warehouseId: 'w1',
      lines: [{ itemId: 'item1', plannedQty: 50, qty: 51 }],
    });
  });
});

describe('R-155 S3：领料单保存后离开守卫', () => {
  it('保存成功后清除未保存状态：慢请求下直接离开新建页，不弹放弃确认', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'POST production-issues': async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return issue({ id: 'issue9', docNo: 'LL-20261129-0009' });
      },
    };
    await renderAt('/production-issue-docs/new', maker, 'zh-CN', true);
    await user.click(await screen.findByRole('combobox', { name: zhCN.productionMaterials.fields.workOrder }, WAIT));
    await user.click(await screen.findByRole('option', { name: /WO-20261129-0001/u }, WAIT));
    await user.click(await screen.findByRole('combobox', { name: zhCN.productionMaterials.fields.warehouse }, WAIT));
    await user.click(await screen.findByRole('option', { name: /Sample main warehouse/u }, WAIT));
    const qty = await screen.findByRole('textbox', { name: zhCN.productionMaterials.fields.thisQty }, WAIT);
    fireEvent.change(qty, { target: { value: '4' } });
    await user.click(await screen.findByRole('button', { name: zhCN.productionMaterials.actions.save }, WAIT));

    // 保存成功必须真的离开新建页回到列表；若还弹「放弃确认」，导航会被挡住，这里会超时。
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent(/^\/production-issue-docs\/?$/u),
      WAIT,
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('未保存时离开新建页仍弹出放弃确认并拦住导航', async () => {
    const user = userEvent.setup();
    await renderAt('/production-issue-docs/new', maker, 'zh-CN', true);
    await user.click(await screen.findByRole('combobox', { name: zhCN.productionMaterials.fields.workOrder }, WAIT));
    await user.click(await screen.findByRole('option', { name: /WO-20261129-0001/u }, WAIT));
    await user.click(await screen.findByRole('button', { name: zhCN.actions.cancel }, WAIT));

    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(
      await within(dialog).findByText(zhCN.settings.discardTitle, {}, WAIT),
    ).toBeVisible();
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/production-issue-docs\/new$/u);
  });
});

describe('R-020 工单领料 / 退料页面：权限与状态', () => {
  it('没有动作的会话不渲染新建入口，也不渲染作废', async () => {
    await renderAt('/production-issue-docs', nobody, 'zh-CN');
    expect(await screen.findByText(zhCN.productionMaterials.notices.noPermission, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: zhCN.productionMaterials.actions.newIssue })).not.toBeInTheDocument();
    expect(screen.queryByText('Sample issue remark')).not.toBeInTheDocument();
  });

  it('有作废动作的会话只在草稿详情显示作废，已过账不显示', async () => {
    const first = await renderAt('/production-issue-docs/issue1', keeper, 'zh-CN');
    expect(await screen.findByText('LL-20261129-0001', {}, WAIT)).toBeVisible();
    const voidButton = await screen.findByTestId('issue-detail-void', {}, WAIT);
    expect(voidButton).toBeVisible();
    expectActionIcon(voidButton, ACTION_ICONS.void, '领料单详情作废');
    first.unmount();

    handlers = { ...handlers, 'GET production-issues/issue1': () => issue({ status: 'posted' }) };
    await renderAt('/production-issue-docs/issue1', keeper, 'zh-CN');
    expect(await screen.findByText('LL-20261129-0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('已过账', {}, WAIT)).toBeVisible();
    expect(screen.queryByTestId('issue-detail-void')).not.toBeInTheDocument();
    // 没有 post 动作的会话看不到过账按钮。
    expect(screen.queryByTestId('issue-detail-post')).not.toBeInTheDocument();
  });

  it('R-155 S3：仓管能进领料单列表与详情，草稿可过账且过账后状态变为已过账', async () => {
    const user = userEvent.setup();
    const first = await renderAt('/production-issue-docs', store, 'zh-CN');
    expect(await screen.findByText('LL-20261129-0001', {}, WAIT)).toBeVisible();
    // 仓管没有 create：新建入口不渲染，但列表照常可读。
    expect(screen.queryByRole('button', { name: zhCN.productionMaterials.actions.newIssue })).not.toBeInTheDocument();
    first.unmount();

    const posted: Raw = {};
    handlers = {
      ...handlers,
      'POST production-issues/issue1/post': (call) => {
        posted.body = call.json ?? true;
        return issue({ status: 'posted' });
      },
    };
    await renderAt('/production-issue-docs/issue1', store, 'zh-CN');
    expect(await screen.findByText('LL-20261129-0001', {}, WAIT)).toBeVisible();
    const postButton = await screen.findByTestId('issue-detail-post', {}, WAIT);
    expect(postButton).toBeVisible();
    expectActionIcon(postButton, ACTION_ICONS.post, '领料单详情过账');
    // 过账接口返回已过账后，页面重读详情并换成已过账状态，按钮消失。
    handlers = { ...handlers, 'GET production-issues/issue1': () => issue({ status: 'posted' }) };
    await user.click(postButton);
    await waitFor(() => expect(posted.body).toBeDefined(), WAIT);
    expect(await screen.findByText(zhCN.productionMaterials.status.posted, {}, WAIT)).toBeVisible();
    expect(screen.queryByTestId('issue-detail-post')).not.toBeInTheDocument();
  });
});
