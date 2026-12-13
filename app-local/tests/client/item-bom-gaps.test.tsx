import { apiClientToken } from '@nocobase/app-client';
import {
  resolveAppClientContributions,
  type AppClientRegisteredRoute,
} from '@nocobase/app-client/plugins';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ItemDetailPage from '../../client/pages/items/detail.js';
import ItemsPage from '../../client/pages/items/index.js';
import { createApplicationRoutes } from '../../client/routes.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-ITM-013 / 006 / 026 的逐子项行为断言。真实 hook、真实路由容器，只把 HTTP 换成夹具；
 * 数据全部编造。等待一律带 15s 超时，反向断言前先等到稳定态，避免空断言。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.items;

const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const stockReader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
    { resource: { type: 'composite', id: 'inventory' }, actions: ['stockView'] },
  ],
};
const itemOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};

/** 当前库存就是这个数：服务端 currentStock 是 stockBalances.qty 的汇总，夹具直接钉住它。 */
const BALANCE = 7;
const ITEM = {
  id: 'i1',
  code: 'M-STOCK-0001',
  name: 'Sample brass sheet',
  spec: 'Sample 2.0mm',
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
  legacyCode: null,
  englishName: null,
  stockMin: null,
  stockMax: null,
  barcode: null,
  brand: null,
  manufacturerModel: null,
  auxUnitCode: null,
  unitRatio: null,
  purchaseLeadDays: null,
  note: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const page = { items: [ITEM], total: 1, page: 1, pageSize: 20 };

let permissions: AuthorizationSnapshot;
let calls: ApiCall[];
const getSession = vi.fn(async () => ({ data: null }));

/** 夹具模仿服务端裁列：没有库存读动作时详情响应不带 currentStock 键。 */
const hasStockView = (): boolean =>
  permissions.unrestricted ||
  permissions.permissions.some(
    (grant) =>
      grant.resource.type === 'composite' &&
      grant.resource.id === 'inventory' &&
      grant.actions.includes('stockView'),
  );

const answer = (call: ApiCall): unknown => {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'items' && call.method === 'GET') return page;
  if (call.path === 'items/i1' && call.method === 'GET') {
    return hasStockView()
      ? { ...ITEM, currentStock: BALANCE, stockStatus: 'normal' }
      : ITEM;
  }
  if (call.path === 'items/i1/copy' && call.method === 'POST') {
    return { ...ITEM, id: 'i2', code: 'M-STOCK-0002' };
  }
  if (call.path === 'units' || call.path === 'item-categories') {
    return { items: [], total: 0, page: 1, pageSize: 20 };
  }
  // R019-07：打印标签弹窗拉模板；这里给一张编造的模板。
  if (call.path === 'label-templates' && call.method === 'GET') {
    return {
      items: [{
        id: 't1', name: 'Sample 100 × 50', widthMm: 100, heightMm: 50,
        fields: ['itemCode', 'itemName'], fontSize: 'medium', isDefault: true,
        createdAt: '2026-12-13T00:00:00.000Z', updatedAt: '2026-12-13T00:00:00.000Z',
      }],
    };
  }
  return new Response(null, { status: 404 });
};

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/items' element={<ItemsPage />}>
          <Route path=':itemId' element={<ItemDetailPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi((call: ApiCall) =>
        call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
      ),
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

/** 先等到详情抽屉真的渲染出来，再做任何「不存在」的断言。 */
async function openDetail(grants: AuthorizationSnapshot, route = '/items/i1') {
  await renderAt(route, grants);
  expect((await screen.findAllByText(ITEM.name, {}, WAIT)).length).toBeGreaterThan(0);
}

beforeEach(() => {
  calls = [];
  getSession.mockClear();
});

describe('RS-ITM-013 物品详情基本信息页签的总库存', () => {
  it('①有基本信息页签；②显示总库存；③值与库存余额一致', async () => {
    await openDetail(stockReader);

    expect(
      await screen.findByRole('tab', { name: enUS.erp.detail.basic }, WAIT),
    ).toBeVisible();
    // 详情页与背后的列表都有「当前库存」字样，先限定到详情字段区再取，避免撞列表表头。
    const fields = await waitFor(() => {
      const element = document.querySelector('[data-slot="detail-fields"]');
      expect(element).not.toBeNull();
      return element as HTMLElement;
    }, WAIT);
    const label = within(fields).getByText(L.columns.currentStock);
    // dt 与 dd 同一个父节点，取值只能来自服务端给的余额，不是兜底 0。
    const row = label.parentElement;
    expect(row).not.toBeNull();
    expect(within(row!).getByText(String(BALANCE))).toBeVisible();
  });

  it('没有库存读动作时服务端不回余额键，页面也不画总库存这一行', async () => {
    await renderAt('/items/i1', itemOnly);

    // 先等到详情抽屉的页签真的出现，再断言「不存在」，才不是真空断言。
    expect(
      await screen.findByRole('tab', { name: enUS.erp.detail.basic }, WAIT),
    ).toBeVisible();
    expect(screen.queryByText(L.columns.currentStock)).toBeNull();
    expect(
      calls.some((call) => call.path === 'items/i1' && call.method === 'GET'),
    ).toBe(true);
  });
});

describe('RS-ITM-006 行末菜单', () => {
  it('①有复制与查看库存；③没有删除；点复制真的发请求', async () => {
    const user = userEvent.setup();
    await renderAt('/items', admin);
    await screen.findByText(ITEM.code, {}, WAIT);
    await user.click(
      await screen.findByRole('button', { name: `Actions for ${ITEM.name}` }, WAIT),
    );
    // 先把 ⋮ 菜单真的等到展开，再断言菜单项，避免「门没开所以看不见」的假绿。
    const menu = await screen.findByRole('menu', {}, WAIT);

    expect(within(menu).getByRole('menuitem', { name: L.actions.copy })).toBeVisible();
    expect(within(menu).getByRole('menuitem', { name: L.actions.viewStock }))
      .toHaveAttribute('href', '/stock?itemId=i1');
    expect(within(menu).queryByRole('menuitem', { name: /delete|remove/i }))
      .toBeNull();

    await user.click(within(menu).getByRole('menuitem', { name: L.actions.copy }));
    await waitFor(() => {
      expect(
        calls.some((call) => call.path === 'items/i1/copy' && call.method === 'POST'),
      ).toBe(true);
    }, WAIT);
  });
});

describe('RS-ITM-026 标签打印的反向断言', () => {
  const app = '@nocobase/app-template-default';
  const routes = resolveAppClientContributions([
    { packageName: app, source: 'application', routes: createApplicationRoutes({}) },
  ]).routes;
  interface RouteNode {
    readonly name: string;
    readonly path: string;
  }
  function flatten(
    nodes: readonly AppClientRegisteredRoute[],
    collected: RouteNode[] = [],
  ): RouteNode[] {
    for (const node of nodes) {
      collected.push({ name: node.name ?? '', path: node.path ?? '' });
      if (node.children) flatten(node.children, collected);
    }
    return collected;
  }
  const nodes = flatten(routes);

  it('①有标签模板页与打印视图（先钉住真实业务页证明解析在工作）', () => {
    expect(nodes.map((node) => node.path)).toContain('/items');
    expect(nodes.map((node) => node.path)).toContain('/boms');
    const paths = nodes.map((node) => node.path);
    expect(paths).toContain('/label-print/:itemId');
    expect(paths).toContain('/settings/label-templates');
    const names = nodes.map((node) => node.name);
    expect(names).toContain('labelPrintView');
    expect(names).toContain('labelTemplates');
  });

  it('②打印标签是真实入口：打开弹窗并拉模板，不是占位说明', async () => {
    const user = userEvent.setup();
    await openDetail(admin);
    await user.click(await screen.findByRole('tab', { name: L.tabs.printLabel }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: L.printLabel.button }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(within(dialog).getByText(enUS.labelPrint.title)).toBeVisible();
    expect(calls.some((call) =>
      call.path === 'label-templates' && call.method === 'GET')).toBe(true);
    expect(within(dialog).getByRole('button', { name: enUS.labelPrint.previewAndPrint }))
      .toBeVisible();
  });

  it('③没有引入本机打印服务依赖', () => {
    const deps = {
      ...packageMetadata.dependencies,
      ...packageMetadata.devDependencies,
    };
    expect(
      Object.keys(deps).filter((name) =>
        /(escpos|cups|printer|print-server|local-print)/iu.test(name),
      ),
    ).toEqual([]);
  });
});
