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
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import zhCN from '../../client/locales/zh-CN.js';
import ApprovalDetailPage from '../../client/pages/approvals/detail.js';
import OutboundOrderDetailPage from '../../client/pages/outbound-orders/detail.js';
import OutboundOrdersPage from '../../client/pages/outbound-orders/index.js';
import OutboundOrderNewPage from '../../client/pages/outbound-orders/new.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-119 第二片：手工其他出库的「提交审批」、审批中状态与去审批入口、被拦提示、
 * 管理员/系统来源显隐，以及审批详情里的出库单页签。真组件与路由，HTTP 用夹具。
 */
const T = 15_000;
const WAIT = { timeout: T };
const permission = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const keeper: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    permission('inventory', [
      'stockView',
      'stockWrite',
      'stockPost',
      'stockVoid',
      'warehouseView',
    ]),
    permission('items', ['view']),
    permission('approval', ['submit', 'review']),
  ],
};
const at = '2026-11-27T10:30:00.000Z';
const item = {
  id: 'i1',
  code: 'M001',
  name: 'Sample Sheet Metal',
  spec: '1.5mm',
  itemType: 'material',
  categoryCode: 'RAW',
  unitCode: 'KG',
  status: 'active',
  legacyCode: null,
  note: null,
  createdById: 'u1',
  createdAt: at,
  updatedAt: at,
};
const warehouse = {
  id: 'w1',
  code: 'WH01',
  name: 'Sample Warehouse',
  status: 'active',
  note: '',
  createdAt: at,
  updatedAt: at,
};
const line = (overrides: Record<string, unknown> = {}) => ({
  id: 'l1',
  docId: 'd1',
  itemId: 'i1',
  warehouseId: 'w1',
  batchNo: '',
  qty: 10,
  ...overrides,
});
const outDoc = (overrides: Record<string, unknown> = {}) => ({
  id: 'd1',
  docNo: 'CK-20261127-0001',
  docType: 'out',
  reason: 'other_out',
  status: 'draft',
  remark: '',
  sourceType: null,
  sourceId: null,
  createdById: 'u1',
  postedAt: null,
  postedById: null,
  createdAt: at,
  updatedAt: at,
  lines: [line()],
  ...overrides,
});
const pageOf = <T2,>(items: readonly T2[]) => ({
  items: [...items],
  total: items.length,
  page: 1,
  pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });
const lookups = (call: ApiCall): unknown => {
  if (call.method === 'GET' && call.path === 'items') return pageOf([item]);
  if (call.method === 'GET' && call.path === 'warehouses')
    return pageOf([warehouse]);
  if (call.method === 'GET' && call.path === 'stock/balances')
    return {
      items: [{ itemId: 'i1', warehouseId: 'w1', batchNo: '', qty: 100 }],
      total: 1,
      page: 1,
      pageSize: 100,
    };
  if (call.method === 'GET' && call.path === 'stock-docs')
    return pageOf([]);
  return notFound();
};
const rejected = (status: number, reason: string, message: string) =>
  Response.json(
    {
      error: {
        message: 'raw',
        reason,
        localizedMessage: { locale: 'zh-CN', message },
      },
    },
    { status },
  );

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return (
    <span data-testid='location'>
      {`${location.pathname}${location.search}`}
    </span>
  );
}

async function renderAt(route: string, grants: AuthorizationSnapshot = keeper) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/outbound-orders' element={<OutboundOrdersPage />}>
          <Route path='new' element={<OutboundOrderNewPage />} />
          <Route path=':docId' element={<OutboundOrderDetailPage />} />
        </Route>
        <Route path='/approvals/:id' element={<ApprovalDetailPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: zhCN },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const calls = (method: string, path: string) =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

async function fillLine() {
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole('combobox', { name: '物料，第 1 行' }, WAIT),
  );
  await user.click(
    await screen.findByRole('option', { name: /M001 Sample Sheet Metal/u }, WAIT),
  );
  await user.click(
    await screen.findByRole('combobox', { name: '仓库，第 1 行' }, WAIT),
  );
  await user.click(
    await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT),
  );
  await user.type(
    await screen.findByRole('textbox', { name: '数量，第 1 行' }, WAIT),
    '10',
  );
  return user;
}

beforeEach(() => {
  sessionStorage.clear();
  api.mockClear();
  getSession.mockClear();
  answer = lookups;
});

describe('R-119 第二片：其他出库审批页面', () => {
  it('新建出库单有「提交审批」：保存后立即提交并落到详情', async () => {
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'stock-docs')
        return outDoc({ id: 'd9', docNo: 'CK-20261127-0009' });
      if (
        call.method === 'POST' &&
        call.path === 'stock-docs/d9/submit-approval'
      )
        return outDoc({
          id: 'd9',
          docNo: 'CK-20261127-0009',
          approvalId: 'apr-1',
          approvalStatus: 'submitted',
        });
      if (call.method === 'GET' && call.path === 'stock-docs/d9')
        return outDoc({
          id: 'd9',
          docNo: 'CK-20261127-0009',
          approvalId: 'apr-1',
          approvalStatus: 'submitted',
        });
      return lookups(call);
    };
    const view = await renderAt('/outbound-orders/new');
    await screen.findByRole('heading', { name: '新建出库单' }, WAIT);
    const submit = await screen.findByRole('button', { name: '提交审批' }, WAIT);
    await fillLine();
    await userEvent.click(submit);

    await waitFor(
      () => expect(calls('POST', 'stock-docs')).toHaveLength(1),
      WAIT,
    );
    expect(calls('POST', 'stock-docs')[0]?.json).toMatchObject({
      docType: 'out',
      reason: 'other_out',
      lines: [{ itemId: 'i1', warehouseId: 'w1', qty: 10 }],
    });
    await waitFor(
      () => expect(calls('POST', 'stock-docs/d9/submit-approval')).toHaveLength(1),
      WAIT,
    );
    expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: '已提交审批' }),
    ]);
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/outbound-orders/d9'),
      WAIT,
    );
  });

  it('入库单新建页没有「提交审批」', async () => {
    answer = lookups;
    const InboundNewPage = (
      await import('../../client/pages/inbound-orders/new.js')
    ).default;
    permissions = keeper;
    renderWithApp(
      <AuthenticationProvider>
        <Routes>
          <Route path='/inbound-orders/new' element={<InboundNewPage />} />
        </Routes>
      </AuthenticationProvider>,
      {
        route: '/inbound-orders/new',
        namespace: packageMetadata.name,
        namespaces: { [packageMetadata.name]: zhCN },
        fetch: answerApi(api),
        services: (app) => {
          app.container.instance(authenticationClientToken, { getSession });
          app.container.singleton(
            authorizationClientToken,
            (resolver) =>
              new AuthorizationClient(resolver.resolve(apiClientToken)),
          );
        },
      },
    );
    await screen.findByRole('heading', { name: '新建入库单' }, WAIT);
    expect(
      screen.queryByRole('button', { name: '提交审批' }),
    ).not.toBeInTheDocument();
  });

  it('详情：未提交显示先提交审批；点提交后显示审批中与审批人的「去审批」入口', async () => {
    let submitted = false;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc(
          submitted
            ? { approvalId: 'apr-1', approvalStatus: 'submitted' }
            : {},
        );
      if (
        call.method === 'POST' &&
        call.path === 'stock-docs/d1/submit-approval'
      ) {
        submitted = true;
        return outDoc({ approvalId: 'apr-1', approvalStatus: 'submitted' });
      }
      return lookups(call);
    };
    const view = await renderAt('/outbound-orders/d1');
    expect(
      await screen.findByText('手工新建的其他出库要先提交审批才能过账。', {}, WAIT),
    ).toBeVisible();
    const submit = await screen.findByRole('button', { name: '提交审批' }, WAIT);
    expect(await screen.findByRole('button', { name: '编辑' }, WAIT)).toBeInTheDocument();
    await userEvent.click(submit);

    await waitFor(
      () => expect(calls('POST', 'stock-docs/d1/submit-approval')).toHaveLength(1),
      WAIT,
    );
    expect(
      await screen.findByText('审批中，等待审批人处理。', {}, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByRole('link', { name: '去审批' }, WAIT),
    ).toHaveAttribute('href', '/approvals/apr-1');
    expect(
      screen.queryByRole('button', { name: '提交审批' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '编辑' }),
    ).not.toBeInTheDocument();
    expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: '已提交审批' }),
    ]);
  });

  it('R-146：详情「提交审批」同步连点两次只发一次 POST，第二击已置忙', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({});
      if (
        call.method === 'POST' &&
        call.path === 'stock-docs/d1/submit-approval'
      )
        return gate.then(() =>
          outDoc({ approvalId: 'apr-1', approvalStatus: 'submitted' }),
        );
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1');
    await screen.findByText('手工新建的其他出库要先提交审批才能过账。', {}, WAIT);
    const submit = await screen.findByRole('button', { name: '提交审批' }, WAIT);
    await act(async () => {
      submit.click();
      expect(
        submit.disabled || submit.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      submit.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      calls('POST', 'stock-docs/d1/submit-approval'),
    ).toHaveLength(1);
    await act(async () => {
      release();
    });
    await waitFor(
      () => expect(
        calls('POST', 'stock-docs/d1/submit-approval'),
      ).toHaveLength(1),
      WAIT,
    );
  });

  it('审批中点过账被拦：确认框里显示服务端中文提示「审批还没通过」', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ approvalId: 'apr-1', approvalStatus: 'processing' });
      if (call.method === 'POST' && call.path === 'stock-docs/d1/post')
        return rejected(422, 'STOCK_APPROVAL_NOT_APPROVED', '审批还没通过');
      return lookups(call);
    };
    const view = await renderAt('/outbound-orders/d1');
    await screen.findByText('审批中，等待审批人处理。', {}, WAIT);
    const post = await screen.findByRole('button', { name: '过账' }, WAIT);
    await waitFor(() => expect(post).toBeEnabled(), WAIT);
    await userEvent.click(post);
    const confirm = await screen.findByRole(
      'alertdialog',
      { name: /过账出库单“CK-20261127-0001”/u },
      WAIT,
    );
    await userEvent.click(
      await within(confirm).findByRole('button', { name: '过账' }, WAIT),
    );
    expect(
      await within(confirm).findByText('审批还没通过', {}, WAIT),
    ).toBeVisible();
    expect(view.toasts()).toEqual([]);
  });

  it('被驳回的详情显示驳回提示，可编辑并可重新提交', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ approvalId: 'apr-1', approvalStatus: 'rejected' });
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1');
    expect(
      await screen.findByText('审批被驳回，请修改后重新提交。', {}, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByRole('button', { name: '编辑' }, WAIT),
    ).toHaveAttribute('href', '/outbound-orders/d1/edit');
    expect(
      await screen.findByRole('button', { name: '提交审批' }, WAIT),
    ).toBeEnabled();
  });

  it('已通过的详情显示通过状态，只能过账，不能再提交或编辑', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ approvalId: 'apr-1', approvalStatus: 'approved' });
      if (call.method === 'POST' && call.path === 'stock-docs/d1/post')
        return outDoc({
          approvalId: 'apr-1',
          approvalStatus: 'approved',
          status: 'posted',
          postedAt: at,
        });
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1');
    expect(
      await screen.findByText('审批已通过，可以过账。', {}, WAIT),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: '提交审批' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '编辑' }),
    ).not.toBeInTheDocument();
    const post = await screen.findByRole('button', { name: '过账' }, WAIT);
    await waitFor(() => expect(post).toBeEnabled(), WAIT);
    await userEvent.click(post);
    const confirm = await screen.findByRole(
      'alertdialog',
      { name: /过账出库单“CK-20261127-0001”/u },
      WAIT,
    );
    await userEvent.click(
      await within(confirm).findByRole('button', { name: '过账' }, WAIT),
    );
    await waitFor(
      () => expect(calls('POST', 'stock-docs/d1/post')).toHaveLength(1),
      WAIT,
    );
  });

  it('系统生成的其他出库没有「提交审批」，也不显示要先提交审批的提示', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ stocktakingId: 'st-1' });
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1');
    expect(
      await screen.findByText('这是一张草稿，过账后库存才会减少。', {}, WAIT),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: '提交审批' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('手工新建的其他出库要先提交审批才能过账。'),
    ).not.toBeInTheDocument();
  });

  it('审批详情按 stockDocs 显示中文出库单页签（快照的仓库、制单人与明细）', async () => {
    const detail = {
      id: 'apr-1',
      status: 'submitted',
      currentRound: 1,
      lifecycleVersion: 1,
      workflowKey: 'stock_doc_other_out',
      collectionName: 'stockDocs',
      dataKey: 'd1',
      available: [],
      rounds: [
        {
          id: 'r1',
          approvalId: 'apr-1',
          round: 1,
          status: 'processing',
          snapshot: {
            approvers: ['u2'],
            docNo: 'CK-20261127-0001',
            docDate: '2026-11-27',
            reason: 'other_out',
            warehouseId: 'w1',
            warehouses: [{ id: 'w1', name: 'Sample Warehouse' }],
            createdByName: 'Sample Keeper',
            remark: '样例其他出库',
            lines: [
              {
                itemCode: 'M001',
                itemName: 'Sample Sheet Metal',
                unitCode: 'KG',
                qty: 10,
                batchNo: 'B1',
              },
            ],
          },
          startedAt: at,
          endedAt: null,
        },
      ],
      records: [],
    };
    answer = (call) => {
      if (call.path === 'approvals/apr-1') return { data: detail };
      if (call.path.startsWith('approvals/tasks'))
        return { data: [], meta: { page: 1, pageSize: 20, total: 0 } };
      return notFound();
    };
    await renderAt('/approvals/apr-1');
    const panel = await screen.findByTestId('approval-stock-doc', {}, WAIT);
    expect(
      await screen.findByRole(
        'tab',
        { name: zhCN.stockDocs.approvalTab.title },
        WAIT,
      ),
    ).toBeVisible();
    expect(within(panel).getByText('CK-20261127-0001')).toBeVisible();
    expect(within(panel).getByText('其他出库')).toBeVisible();
    expect(within(panel).getByText('Sample Warehouse')).toBeVisible();
    expect(within(panel).getByText('Sample Keeper')).toBeVisible();
    expect(within(panel).getByText('M001')).toBeVisible();
    expect(within(panel).getByText('Sample Sheet Metal')).toBeVisible();
    expect(within(panel).getByText('B1')).toBeVisible();
    expect(within(panel).queryByText('other_out')).not.toBeInTheDocument();
    expect(within(panel).queryByText('itemCode')).not.toBeInTheDocument();
  });
});
