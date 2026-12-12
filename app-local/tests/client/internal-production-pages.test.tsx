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
      );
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
