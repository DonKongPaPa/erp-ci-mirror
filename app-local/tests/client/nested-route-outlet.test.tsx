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
import {
  resolveAppClientContributions,
  type AppClientRegisteredRoute,
} from '@nocobase/app-client/plugins';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import QuotationDetailPage from '../../client/pages/quotations/detail/index.js';
import QuotationEditPage from '../../client/pages/quotations/edit.js';
import QuotationsPage from '../../client/pages/quotations/index.js';
import applicationRoutes from '../../client/routes.js';
import { renderRouteTree } from '../../client/routing/route-tree.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 真实嵌套路由下的子页：父页面要渲染 `<Outlet />`（react-router 的 Route 树只经父元素的
 * Outlet 渲染子元素），子路由才出得来；子页呈现成 child-page 还是普通页面由路由配置决定。
 * 报价单按 `client/routes.ts` 的同一层法挂路由；更正申请直接取应用注册的
 * `documentCorrections` 子树原样渲染。都从页面自己的入口点进子页 —— 之前报价单编辑页
 * 只测了直接挂子页，父页面没有 Outlet 的那条路一直没被走到。数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-28T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });

const CUSTOMER = { id: 'c1', code: 'C001', name: 'Sample Customer' };
const WAREHOUSE = { id: 'w1', code: 'W01', name: 'Sample Warehouse', status: 'active' };
const PERSON = {
  userId: 'u1',
  name: 'Sample Salesperson',
  departmentId: null,
  departmentName: null,
};
const ITEM = {
  id: 'i1',
  code: 'M2611280001',
  name: 'Sample Steel Sheet',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
};
const ITEM_SUMMARY = {
  id: ITEM.id,
  code: ITEM.code,
  name: ITEM.name,
  spec: ITEM.spec,
  unitCode: ITEM.unitCode,
};
const PROJECT = {
  id: 'pj1',
  dictType: 'project',
  code: 'PJ01',
  name: 'Sample Project',
  rate: null,
  isDefault: false,
  sort: 1,
};
const SETTLEMENT = { ...PROJECT, id: 's1', dictType: 'settlement', code: 'S1', name: 'Sample Settlement' };
const TAX_RATE = { ...PROJECT, id: 't1', dictType: 'tax_rate', code: 'TR-13', name: '13%', rate: 13 };
const L = enUS.quotations;

type Raw = Record<string, unknown>;
const QUOTATION: Raw = {
  id: 'r1',
  docNo: 'QT-20261128-0001',
  quoteDate: '2026-11-28',
  validUntil: '2026-12-28',
  status: 'draft',
  expired: false,
  warehouse: WAREHOUSE,
  customer: CUSTOMER,
  contactName: 'Sample Contact',
  contactPhone: '123456',
  deliveryAddress: 'Sample Address',
  projectCode: 'PJ01',
  projectLabel: PROJECT.name,
  settlementCode: 'S1',
  settlementLabel: SETTLEMENT.name,
  customerOrderNo: 'CO-1',
  handler: { userId: PERSON.userId, name: PERSON.name },
  discountAmount: 12,
  totalQty: 10,
  taxIncludedTotal: 2260,
  taxExcludedTotal: 2000,
  taxTotal: 260,
  payableTotal: 2248,
  convertedOrderId: null,
  createdAt: NOW,
  updatedAt: NOW,
  lines: [
    {
      id: 'l1',
      quotationId: 'r1',
      itemId: ITEM.id,
      qty: 10,
      price: 226,
      deliveryDate: '2026-12-01',
      taxRate: 13,
      taxExcludedPrice: 200,
      taxExcludedAmount: 2000,
      taxAmount: 260,
      taxIncludedAmount: 2260,
      note: null,
      item: ITEM_SUMMARY,
    },
  ],
  files: [],
};
const quotationListRow = (() => {
  const { lines: _lines, files: _files, ...rest } = QUOTATION;
  return rest;
})();

const CORRECTION = {
  id: 'c1',
  docType: 'purchaseOrders',
  docId: 'o1',
  docNo: 'PO-1',
  reason: '数量填错，按审批通过的数量更正',
  details: [{ field: 'remark', before: 'OldText', after: 'NewText' }],
  status: 'approved',
  approvalId: 'a1',
  requestedByUserId: 'u1',
  requestId: 'req-1',
  createdAt: NOW,
  decidedAt: NOW,
  applicant: { userId: 'u1', name: 'Sample Applicant' },
};
const CORRECTION_REQUESTED = { ...CORRECTION, id: 'c2', status: 'requested', approvalId: null };

const grant = (id: string, actions: string[]) => ({ resource: { type: 'composite', id }, actions });
/** 销售：报价单六个动作全有。 */
const seller: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('quotations', ['view', 'create', 'update', 'confirm', 'convert', 'void']),
    grant('items', ['view']),
    grant('customers', ['view']),
    grant('inventory', ['warehouseView']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};
/** 更正申请：发起、查看、审批三个动作。 */
const correctionReviewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('documentCorrections', ['request', 'view', 'review'])],
};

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

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname}</span>;
}

async function renderWithRoutes(
  route: string,
  grants: AuthorizationSnapshot,
  routes: ReactElement,
) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      {routes}
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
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

function quotationRoutes(): ReactElement {
  return (
    <Routes>
      <Route path='/quotations' element={<QuotationsPage />}>
        <Route path=':quotationId' element={<QuotationDetailPage />}>
          <Route path='edit' element={<QuotationEditPage />} />
        </Route>
      </Route>
    </Routes>
  );
}

/** 应用注册的完整路由（含呈现方式声明）；更正详情这一条从它原样取，不在这里手抄一份。 */
const applicationRouteTree = resolveAppClientContributions([
  {
    packageName: packageMetadata.name,
    source: 'application',
    routes: applicationRoutes,
  },
]).routes;

function registeredRoute(name: string): AppClientRegisteredRoute {
  const find = (
    routes: readonly AppClientRegisteredRoute[],
  ): AppClientRegisteredRoute | undefined => {
    for (const route of routes) {
      if (route.name === name) return route;
      const found = find(route.children ?? []);
      if (found) return found;
    }
    return undefined;
  };
  const route = find(applicationRouteTree);
  if (!route) throw new Error(`路由配置里没有 ${name}`);
  return route;
}

function correctionRoutes(): ReactElement {
  // 原样走 ClientRoute：列表的 Outlet 与详情的 `presentation` 都由路由配置决定。
  return <Routes>{renderRouteTree([registeredRoute('documentCorrections')])}</Routes>;
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items': () => page(ITEM),
    'GET items/options': () => page({ ...ITEM, unit: 'KG' }),
    'GET customers/options': () => page(CUSTOMER),
    'GET warehouses': () => page(WAREHOUSE),
    'GET biz-dict/entries': () => page(PROJECT, SETTLEMENT, TAX_RATE),
    'GET person-options': () => page(PERSON),
    'GET quotations': () => page(quotationListRow),
    'GET quotations/r1': () => QUOTATION,
    'GET document-corrections': () => ({
      items: [CORRECTION_REQUESTED],
      total: 1,
      page: 1,
      pageSize: 20,
    }),
    'GET document-corrections/c2': () => ({ data: { ...CORRECTION, approvalStatus: 'processing' } }),
  };
});

describe('真实嵌套路由的子页出口', () => {
  it('报价单详情点「编辑」后，编辑子页渲染标题与保存按钮', async () => {
    const user = userEvent.setup();
    await renderWithRoutes('/quotations/r1', seller, quotationRoutes());
    expect(await screen.findByText('QT-20261128-0001', {}, WAIT)).toBeVisible();

    // 详情加载完才画动作区；「编辑」在详情里是按钮样式的链接（既有测试同口径）。
    await screen.findByTestId('quotation-payable-total', {}, WAIT);
    const edit =
      screen.queryByRole('button', { name: L.actions.edit }) ??
      screen.queryByRole('link', { name: L.actions.edit });
    expect(edit, '详情应当画出「编辑」入口').not.toBeNull();
    await user.click(edit!);

    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/quotations/r1/edit'),
      WAIT,
    );
    expect(await screen.findByText(L.editTitle, {}, WAIT)).toBeVisible();
    expect(
      await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT),
    ).toBeVisible();
  });

  it('更正申请列表点单号后，详情子页渲染原因与审批摘要', async () => {
    const user = userEvent.setup();
    await renderWithRoutes('/document-corrections', correctionReviewer, correctionRoutes());
    const link = await screen.findByTestId('correction-link', {}, WAIT);
    expect(link).toHaveTextContent('PO-1');

    await user.click(link);

    await waitFor(
      () =>
        expect(screen.getByTestId('location')).toHaveTextContent(
          `/document-corrections/${CORRECTION_REQUESTED.id}`,
        ),
      WAIT,
    );
    const panel = await screen.findByTestId('correction-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'), WAIT);
    expect(within(panel).getByText(CORRECTION.reason)).toBeVisible();
    expect(within(panel).getByTestId('correction-approval-id')).toHaveTextContent('a1');
    expect(within(panel).getByText('processing')).toBeVisible();

    // 详情是盖住列表的 child-page，不是列表下面接着画一段：它有自己的层，
    // 列表的内容被标成 inert（滚不到、聚焦不到），返回时列表原样留下。
    const layer = panel.closest('[data-slot="route-child-page"]');
    expect(layer, '更正详情应当是盖住列表的子页（child-page）').not.toBeNull();
    expect(layer!.previousElementSibling, '列表内容应被这一层盖住').toHaveAttribute(
      'inert',
    );
  });
});
