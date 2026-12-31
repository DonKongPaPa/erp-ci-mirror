import { apiClientToken } from '@nocobase/app-client';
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

import zhCN from '../../client/locales/zh-CN.js';
import InternalProductionPage from '../../client/pages/internal-production/index.js';
import InternalProductionDetailPage from '../../client/pages/internal-production/detail.js';
import InternalProductionNewPage from '../../client/pages/internal-production/new.js';
import { InternalProductionClient } from '../../client/pages/internal-production/client.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-MFG-015：内部生产单客户端入口。列表与状态、详情里的下达 / 生产完成、
 * 其下工单的领料 / 退料 / 成品入库链接；端点与授权沿用 W3-3。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-12-01T08:00:00.000Z';

const grants = (actions: readonly string[]): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'internalProductionOrders' }, actions: [...actions] },
    { resource: { type: 'composite', id: 'workOrders' }, actions: ['view'] },
  ],
});
const full = grants(['view', 'issue', 'complete']);
const viewOnly = grants(['view']);
const extraGrant = (
  id: string,
  actions: readonly string[],
) => ({ resource: { type: 'composite' as const, id }, actions: [...actions] });
const withGrants = (
  actions: readonly string[],
  extras: readonly { readonly id: string; readonly actions: readonly string[] }[],
): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    extraGrant('internalProductionOrders', actions),
    extraGrant('workOrders', ['view']),
    ...extras.map((extra) => extraGrant(extra.id, extra.actions)),
  ],
});

const PAGE = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 100,
});
const notFound = () => new Response(null, { status: 404 });
const ORDER = {
  id: 'ipo1',
  docNo: 'SC-0001',
  demandDate: '2026-03-01',
  productionDepartmentId: 'dp1',
  productionUser: { userId: 'u1', name: '编造生产人' },
  salesOrderId: null,
  status: 'draft',
  remark: '编造备注',
  createdAt: AT,
  updatedAt: AT,
  lines: [
    { id: 'l1', orderId: 'ipo1', section: 'product', itemId: 'item1', bomId: null, plannedQty: 10, note: null },
    { id: 'l2', orderId: 'ipo1', section: 'material', itemId: 'item2', bomId: null, plannedQty: 20, note: '编造明细' },
  ],
};
const CHILD = {
  id: 'wo1',
  docNo: 'GD-0001',
  product: { code: 'P1', name: '编造成品' },
  planQty: 10,
  goodQty: 0,
  badQty: 0,
  status: 'online',
};
const TWO_PRODUCT_ORDER = {
  ...ORDER,
  id: 'ipo2',
  docNo: 'SC-0002',
  lines: [
    { id: 'l1', orderId: 'ipo2', section: 'product', itemId: 'item1', bomId: null, plannedQty: 10, note: null },
    { id: 'l3', orderId: 'ipo2', section: 'product', itemId: 'item3', bomId: null, plannedQty: 6, note: null },
  ],
};
const ROUTES = [
  { id: 'pr1', docNo: 'GY-0001', name: '编造工艺流程甲', productId: 'item1', active: true },
  { id: 'pr2', docNo: 'GY-0002', name: '编造工艺流程乙', productId: 'item3', active: true },
];
const STEPS: Readonly<Record<string, readonly unknown[]>> = {
  pr1: [
    { id: 's1', routeId: 'pr1', operationId: 'op1', stepNo: 1, note: null },
    { id: 's2', routeId: 'pr1', operationId: 'op2', stepNo: 2, note: null },
  ],
  pr2: [{ id: 's3', routeId: 'pr2', operationId: 'op3', stepNo: 1, note: null }],
};
const WARNING = '该成品没有选工艺流程，下达后工单 0 工序、不能上线';
const NO_OPTIONS_MESSAGE =
  '当前角色没有部门与人员选项的读取权限，无法在此新建内部生产单；请由计划岗建单。';

let answer: (call: ApiCall) => unknown;
let permissions: AuthorizationSnapshot;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, grantsForSession: AuthorizationSnapshot) {
  permissions = grantsForSession;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/internal-production-orders' element={<InternalProductionPage />}>
          <Route path='new' element={<InternalProductionNewPage />} />
          <Route path=':orderId' element={<InternalProductionDetailPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      locale: 'zh-CN',
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: zhCN },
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  permissions = full;
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'internal-production-orders') {
      return PAGE(ORDER);
    }
    if (call.method === 'GET' && call.path === 'internal-production-orders/ipo1') {
      return ORDER;
    }
    if (call.method === 'GET' && call.path === 'work-orders') {
      return { items: [CHILD], total: 1, page: 1, pageSize: 100 };
    }
    if (call.method === 'GET' && call.path === 'items') {
      return PAGE(
        { id: 'item1', code: 'P1', name: '编造成品' },
        { id: 'item2', code: 'M1', name: '编造原料' },
        { id: 'item3', code: 'P3', name: '编造二号成品' },
      );
    }
    if (call.method === 'GET' && call.path === 'items/options') {
      return PAGE(
        { id: 'item1', code: 'P1', name: '编造成品', spec: null, unit: '件' },
        { id: 'item3', code: 'P3', name: '编造二号成品', spec: null, unit: '件' },
      );
    }
    if (call.method === 'GET' && call.path === 'department-options') {
      return { items: [{ id: 'dp1', name: '编造生产部门' }] };
    }
    if (call.method === 'GET' && call.path === 'person-options') {
      return {
        items: [{
          userId: 'u1',
          name: '编造生产人',
          departmentId: 'dp1',
          departmentName: '编造生产部门',
        }],
      };
    }
    if (call.method === 'GET' && call.path === 'sales-orders') {
      return PAGE({ id: 'so1', orderNo: 'SO-0001' });
    }
    if (call.method === 'GET' && call.path === 'process-routes') {
      if (call.query?.active !== 'active') {
        return Response.json(
          { error: { reason: 'INVALID_ARGUMENT', message: 'Invalid active filter' } },
          { status: 400 },
        );
      }
      return PAGE(...ROUTES);
    }
    if (call.method === 'GET' && call.path.startsWith('process-routes/') && call.path.endsWith('/steps')) {
      const routeId = call.path.split('/')[1] ?? '';
      return PAGE(...(STEPS[routeId] ?? []));
    }
    return notFound();
  };
});

describe('RS-MFG-015 内部生产单', () => {
  it('列表显示单号、生产人与草稿状态', async () => {
    await renderAt('/internal-production-orders', viewOnly);
    expect(await screen.findByText('SC-0001', {}, WAIT)).toBeInTheDocument();
    expect(screen.getByText('编造生产人')).toBeInTheDocument();
    expect(screen.getByText('草稿')).toBeInTheDocument();
  });

  it('详情显示明细与其下工单，草稿只出现下达', async () => {
    await renderAt('/internal-production-orders/ipo1', full);
    expect((await screen.findAllByText('P1 编造成品', {}, WAIT)).length).toBeGreaterThan(0);
    expect(await screen.findByText('M1 编造原料', {}, WAIT)).toBeInTheDocument();
    expect(await screen.findByText('GD-0001', {}, WAIT)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下达' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '生产完成' })).not.toBeInTheDocument();

    // 其下工单在菜单里给出领料 / 退料 / 成品入库三个入口，并带出 workOrderId。
    await userEvent.click(screen.getByRole('button', { name: 'GD-0001 的操作' }));
    const issue = await screen.findByRole('menuitem', { name: '领料出库' }, WAIT);
    expect(issue.getAttribute('href')).toBe(
      '/production-issue-docs/new?workOrderId=wo1',
    );
    expect(
      (await screen.findByRole('menuitem', { name: '退料入库' }, WAIT))
        .getAttribute('href'),
    ).toBe('/material-return-docs/new?workOrderId=wo1');
    expect(
      (await screen.findByRole('menuitem', { name: '成品入库' }, WAIT))
        .getAttribute('href'),
    ).toBe('/inbound-orders/new?reason=production_receipt&workOrderId=wo1');
  });

  it('下达调用 issue 端点并提示生成的工单数', async () => {
    const issued = { ...ORDER, status: 'issued' };
    let afterIssue = false;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'internal-production-orders/ipo1/issue') {
        afterIssue = true;
        return { workOrderIds: ['wo1', 'wo2'] };
      }
      if (call.method === 'GET' && call.path === 'internal-production-orders/ipo1') {
        return afterIssue ? issued : ORDER;
      }
      if (call.method === 'GET' && call.path === 'internal-production-orders') {
        return PAGE(afterIssue ? issued : ORDER);
      }
      if (call.method === 'GET' && call.path === 'work-orders') {
        return { items: [CHILD], total: 1, page: 1, pageSize: 100 };
      }
      if (call.method === 'GET' && call.path === 'items') return PAGE();
      return notFound();
    };
    await renderAt('/internal-production-orders/ipo1', full);
    await userEvent.click(await screen.findByRole('button', { name: '下达' }, WAIT));
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    await userEvent.click(within(dialog).getByRole('button', { name: '下达' }));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) => call.method === 'POST' && call.path === 'internal-production-orders/ipo1/issue',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(await screen.findByText(/已下达并生成 2 张工单/u, {}, WAIT)).toBeInTheDocument();
  });

  it('还有未完成工单时生产完成回 422，页面显示规则提示', async () => {
    const issued = { ...ORDER, status: 'issued' };
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'internal-production-orders/ipo1/complete') {
        return Response.json(
          { error: { reason: 'INTERNAL_ORDER_NOT_COMPLETED', message: 'internal-not-completed' } },
          { status: 422 },
        );
      }
      if (call.method === 'GET' && call.path === 'internal-production-orders/ipo1') {
        return issued;
      }
      if (call.method === 'GET' && call.path === 'internal-production-orders') {
        return PAGE(issued);
      }
      if (call.method === 'GET' && call.path === 'work-orders') {
        return { items: [CHILD], total: 1, page: 1, pageSize: 100 };
      }
      if (call.method === 'GET' && call.path === 'items') return PAGE();
      return notFound();
    };
    await renderAt('/internal-production-orders/ipo1', full);
    await userEvent.click(await screen.findByRole('button', { name: '生产完成' }, WAIT));
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    await userEvent.click(within(dialog).getByRole('button', { name: '生产完成' }));
    expect(
      await screen.findByText('内部生产单下还有未完成的工单', {}, WAIT),
    ).toBeInTheDocument();
  });
});

describe('R-155 S5 内部生产单新建页与下达带工艺流程', () => {
  it('列表按 create 权限显示新建按钮，链接指向新建子路由', async () => {
    await renderAt('/internal-production-orders', withGrants(['view', 'create'], []));
    expect(await screen.findByText('SC-0001', {}, WAIT)).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: '新建内部生产单' }, WAIT),
    ).toHaveAttribute('href', '/internal-production-orders/new');
  });

  it('没有 create 权限时不显示新建按钮', async () => {
    await renderAt('/internal-production-orders', viewOnly);
    await screen.findByText('SC-0001', {}, WAIT);
    expect(screen.queryByRole('button', { name: '新建内部生产单' })).toBeNull();
  });

  it('有 bizOptions 与 salesOrders 权限时填表提交，请求体逐键对齐服务端 schema，保存后回到列表并可见', async () => {
    const user = userEvent.setup();
    const writes: ApiCall[] = [];
    let created = false;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'internal-production-orders') {
        writes.push(call);
        created = true;
        return { ...ORDER, id: 'ipo9', docNo: 'SC-0009' };
      }
      if (call.method === 'GET' && call.path === 'internal-production-orders') {
        return created
          ? PAGE({ ...ORDER, id: 'ipo9', docNo: 'SC-0009' }, ORDER)
          : PAGE(ORDER);
      }
      if (call.method === 'GET' && call.path === 'internal-production-orders/ipo1') return ORDER;
      if (call.method === 'GET' && call.path === 'department-options') {
        return { items: [{ id: 'dp1', name: '编造生产部门' }] };
      }
      if (call.method === 'GET' && call.path === 'person-options') {
        return {
          items: [{
            userId: 'u1',
            name: '编造生产人',
            departmentId: 'dp1',
            departmentName: '编造生产部门',
          }],
        };
      }
      if (call.method === 'GET' && call.path === 'sales-orders') {
        return PAGE({ id: 'so1', orderNo: 'SO-0001' });
      }
      if (call.method === 'GET' && call.path === 'items/options') {
        return PAGE({
          id: 'item1',
          code: 'P1',
          name: '编造成品',
          spec: null,
          unit: '件',
        });
      }
      if (call.method === 'GET' && call.path === 'items') {
        return PAGE({ id: 'item1', code: 'P1', name: '编造成品' });
      }
      return notFound();
    };
    await renderAt(
      '/internal-production-orders/new',
      withGrants(['view', 'create'], [
        { id: 'bizOptions', actions: ['view'] },
        { id: 'salesOrders', actions: ['view'] },
        { id: 'items', actions: ['view'] },
      ]),
    );

    const department = await screen.findByRole('combobox', { name: '生产部门' }, WAIT);
    await user.click(department);
    await user.click(await screen.findByRole('option', { name: '编造生产部门' }, WAIT));

    const person = await screen.findByRole('combobox', { name: '生产人' }, WAIT);
    await user.click(person);
    await user.type(
      await screen.findByPlaceholderText(zhCN.erp.archiveSelect.search, {}, WAIT),
      '编造',
    );
    await user.click(await screen.findByRole('option', { name: /编造生产人/u }, WAIT));

    const salesOrder = await screen.findByRole('combobox', { name: '销售订单' }, WAIT);
    await user.click(salesOrder);
    await user.click(await screen.findByRole('option', { name: 'SO-0001' }, WAIT));

    const item = await screen.findByRole('combobox', { name: '物品' }, WAIT);
    await user.click(item);
    await user.click(await screen.findByRole('option', { name: /P1 编造成品/u }, WAIT));

    const qty = await screen.findByRole('textbox', { name: '计划数量' }, WAIT);
    await user.type(qty, '12');
    const remark = await screen.findByRole('textbox', { name: '备注' }, WAIT);
    await user.type(remark, '编造新建备注');

    const save = await screen.findByRole('button', { name: '保存' }, WAIT);
    await user.click(save);
    await waitFor(() => expect(writes).toHaveLength(1), WAIT);
    expect(writes[0]!.json).toEqual({
      productionDepartmentId: 'dp1',
      productionUserId: 'u1',
      salesOrderId: 'so1',
      remark: '编造新建备注',
      lines: [{ section: 'product', itemId: 'item1', plannedQty: 12 }],
    });
    expect(
      await screen.findByText('已新建内部生产单', {}, WAIT),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('SC-0009', {}, WAIT),
    ).toBeInTheDocument();
  });

  it('无 bizOptions.view（production）时不渲染部门与人员下拉，显示明确说明并禁用提交', async () => {
    await renderAt(
      '/internal-production-orders/new',
      withGrants(['view', 'create'], [{ id: 'items', actions: ['view'] }]),
    );
    const message = await screen.findByText(NO_OPTIONS_MESSAGE, {}, WAIT);
    expect(message).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('combobox', { name: '生产部门' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: '生产人' })).toBeNull();
    const save = await screen.findByRole('button', { name: '保存' }, WAIT);
    await waitFor(() => expect(save).toBeDisabled(), WAIT);
    const paths = api.mock.calls.map(([call]) => call.path);
    expect(paths).not.toContain('department-options');
    expect(paths).not.toContain('person-options');
    expect(paths).not.toContain('sales-orders');
  });

  it('无 salesOrders.view 时不渲染销售订单字段，也不请求销售订单', async () => {
    await renderAt(
      '/internal-production-orders/new',
      withGrants(['view', 'create'], [
        { id: 'bizOptions', actions: ['view'] },
        { id: 'items', actions: ['view'] },
      ]),
    );
    expect(
      await screen.findByRole('combobox', { name: '生产部门' }, WAIT),
    ).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '销售订单' })).toBeNull();
    expect(screen.queryByText('销售订单')).toBeNull();
    expect(api.mock.calls.some(([call]) => call.path === 'sales-orders')).toBe(false);
  });

  it('下达弹窗按成品行选工艺流程，生成 routesByItemId 提交体', async () => {
    const user = userEvent.setup();
    let issuedBody: unknown;
    let afterIssue = false;
    answer = (call) => {
      if (
        call.method === 'POST' &&
        call.path === 'internal-production-orders/ipo2/issue'
      ) {
        issuedBody = call.json;
        afterIssue = true;
        return { workOrderIds: ['wo1', 'wo2'] };
      }
      if (call.method === 'GET' && call.path === 'internal-production-orders/ipo2') {
        return afterIssue ? { ...TWO_PRODUCT_ORDER, status: 'issued' } : TWO_PRODUCT_ORDER;
      }
      if (call.method === 'GET' && call.path === 'internal-production-orders') {
        return PAGE(afterIssue ? { ...TWO_PRODUCT_ORDER, status: 'issued' } : TWO_PRODUCT_ORDER);
      }
      if (call.method === 'GET' && call.path === 'work-orders') {
        return { items: [CHILD], total: 1, page: 1, pageSize: 100 };
      }
      if (call.method === 'GET' && call.path === 'items') {
        return PAGE(
          { id: 'item1', code: 'P1', name: '编造成品' },
          { id: 'item3', code: 'P3', name: '编造二号成品' },
        );
      }
      if (call.method === 'GET' && call.path === 'process-routes') {
        return PAGE(...ROUTES);
      }
      if (call.method === 'GET' && call.path === 'process-routes/pr1/steps') {
        return PAGE(...STEPS.pr1);
      }
      if (call.method === 'GET' && call.path === 'process-routes/pr2/steps') {
        return PAGE(...STEPS.pr2);
      }
      return notFound();
    };
    await renderAt('/internal-production-orders/ipo2', full);
    await user.click(await screen.findByRole('button', { name: '下达' }, WAIT));
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    const selects = await within(dialog).findAllByRole(
      'combobox',
      { name: '工艺流程' },
      WAIT,
    );
    expect(selects).toHaveLength(2);
    expect(within(dialog).getAllByText(WARNING)).toHaveLength(2);

    await user.click(selects[0]!);
    await user.click(await screen.findByRole('option', { name: /GY-0001/u }, WAIT));
    await user.click(selects[1]!);
    await user.click(await screen.findByRole('option', { name: /GY-0002/u }, WAIT));
    await waitFor(
      () => expect(within(dialog).queryAllByText(WARNING)).toHaveLength(0),
      WAIT,
    );

    const confirm = within(dialog).getByRole('button', { name: '下达' });
    await waitFor(() => expect(confirm).toBeEnabled(), WAIT);
    await user.click(confirm);
    await waitFor(() => expect(issuedBody).toBeDefined(), WAIT);
    expect(issuedBody).toEqual({
      routesByItemId: {
        item1: {
          processRouteId: 'pr1',
          operations: [
            { operationId: 'op1', planQty: 10 },
            { operationId: 'op2', planQty: 10 },
          ],
        },
        item3: {
          processRouteId: 'pr2',
          operations: [{ operationId: 'op3', planQty: 6 }],
        },
      },
    });
  });

  it('该成品没有匹配流程时给警告，留空下达保持无 body 的旧调用', async () => {
    const user = userEvent.setup();
    let issueCall: ApiCall | undefined;
    let afterIssue = false;
    answer = (call) => {
      if (
        call.method === 'POST' &&
        call.path === 'internal-production-orders/ipo1/issue'
      ) {
        issueCall = call;
        afterIssue = true;
        return { workOrderIds: ['wo1'] };
      }
      if (call.method === 'GET' && call.path === 'internal-production-orders/ipo1') {
        return afterIssue ? { ...ORDER, status: 'issued' } : ORDER;
      }
      if (call.method === 'GET' && call.path === 'internal-production-orders') {
        return PAGE(afterIssue ? { ...ORDER, status: 'issued' } : ORDER);
      }
      if (call.method === 'GET' && call.path === 'work-orders') {
        return { items: [CHILD], total: 1, page: 1, pageSize: 100 };
      }
      if (call.method === 'GET' && call.path === 'items') {
        return PAGE({ id: 'item1', code: 'P1', name: '编造成品' });
      }
      if (call.method === 'GET' && call.path === 'process-routes') {
        return PAGE();
      }
      return notFound();
    };
    await renderAt('/internal-production-orders/ipo1', full);
    await user.click(await screen.findByRole('button', { name: '下达' }, WAIT));
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(await within(dialog).findByText(WARNING, {}, WAIT)).toBeInTheDocument();
    const confirm = within(dialog).getByRole('button', { name: '下达' });
    await waitFor(() => expect(confirm).toBeEnabled(), WAIT);
    await user.click(confirm);
    await waitFor(() => expect(issueCall).toBeDefined(), WAIT);
    expect(issueCall!.json ?? {}).not.toHaveProperty('routesByItemId');
  });

  it('草稿提示写明选工艺流程与 0 工序不能上线', async () => {
    await renderAt('/internal-production-orders/ipo1', full);
    expect(
      await screen.findByText(/不选则工单 0 工序、不能上线/u, {}, WAIT),
    ).toBeInTheDocument();
  });
});

describe('InternalProductionClient 的建单与改单方法', () => {
  it('update 走 PATCH 并带请求体；create 走 POST 并带请求体', async () => {
    const request = vi.fn(async (options: unknown) => options);
    const client = new InternalProductionClient({ request } as never);
    await client.update('ipo1', { remark: '改过的备注' });
    expect(request).toHaveBeenNthCalledWith(1, {
      path: 'internal-production-orders/ipo1',
      method: 'PATCH',
      json: { remark: '改过的备注' },
    });
    await client.create({
      productionDepartmentId: 'dp1',
      productionUserId: 'u1',
      lines: [{ section: 'product', itemId: 'item1', plannedQty: 5 }],
    });
    expect(request).toHaveBeenNthCalledWith(2, {
      path: 'internal-production-orders',
      method: 'POST',
      json: {
        productionDepartmentId: 'dp1',
        productionUserId: 'u1',
        lines: [{ section: 'product', itemId: 'item1', plannedQty: 5 }],
      },
    });
  });
});
