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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import ApprovalDetailPage from '../../client/pages/approvals/detail.js';
import ApprovalMinePage from '../../client/pages/approvals/mine.js';
import ApprovalTasksPage from '../../client/pages/approvals/tasks.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-017 M5：三个审批页面的组件测试。真实页面、真实 hook 与路由容器，只把 HTTP 换成夹具。
 * 验的四件事：列表请求参数与地址栏状态、按钮两层显隐、时间线（含转交加签）、转交弹窗只显示姓名。
 * 所有人员与业务数据都是编造的。
 */
const T = 15_000;
const WAIT = { timeout: T };
const submitOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'approval' }, actions: ['submit'] },
  ],
};
const both: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'approval' },
      actions: ['submit', 'review'],
    },
  ],
};

const CREATED = '2026-11-20T08:00:00.000Z';
const UPDATED = '2026-11-21T09:30:00.000Z';

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const { pathname, search } = useLocation();
  return (
    <>
      <span data-testid='location'>{pathname}</span>
      <span data-testid='search'>{search}</span>
    </>
  );
}

async function renderAt(route: string, grants: AuthorizationSnapshot, resource = enUS) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/approvals/mine' element={<ApprovalMinePage />} />
        <Route path='/approvals/tasks' element={<ApprovalTasksPage />} />
        <Route path='/approvals/:id' element={<ApprovalDetailPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: resource },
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

const mineRow = {
  id: 'a1',
  status: 'approved',
  currentRound: 1,
  workflowKey: 'leave',
  collectionName: 'leaveRequests',
  dataKey: 'L-1',
  lifecycleVersion: 3,
  createdAt: CREATED,
  updatedAt: UPDATED,
};
const taskRow = {
  id: 't1',
  approvalId: '42b9c939-7a1c-4c2e-9d1f-2a3b4c5d6e7f',
  nodeKey: 'manager',
  status: 'pending',
  seq: 1,
  dueAt: null,
  collectionName: 'purchaseRequests',
  docNo: 'QG-20261130-0001',
};

function record(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    roundId: 'r1',
    nodeKey: 'manager',
    status: 'pending',
    seq: 1,
    origin: 'normal',
    assigneeName: '审批甲',
    comment: null,
    actedAt: null,
    prevRecordId: null,
    ...overrides,
  };
}

function detail(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    status: 'submitted',
    currentRound: 1,
    lifecycleVersion: 1,
    workflowKey: 'leave',
    collectionName: 'leaveRequests',
    dataKey: 'L-1',
    available: ['withdraw', 'abort'],
    rounds: [
      {
        id: 'r1',
        approvalId: 'a1',
        round: 1,
        status: 'processing',
        snapshot: { amount: 10, reason: '休息' },
        startedAt: CREATED,
        endedAt: null,
      },
    ],
    records: [record()],
    ...overrides,
  };
}

function callsTo(path: string): ApiCall[] {
  return api.mock.calls.map(([call]) => call).filter((call) => call.path === path);
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = (call) => {
    if (call.path === 'approvals/mine')
      return { data: [mineRow], meta: { page: 1, pageSize: 20, total: 1 } };
    if (call.path === 'approvals/tasks')
      return { data: [taskRow], meta: { page: 1, pageSize: 20, total: 1 } };
    if (call.path === 'approvals/a1') return { data: detail() };
    return new Response(null, { status: 404 });
  };
});

describe('R-017 审批页面', () => {
  it('我的申请：按地址栏的页签、关键字、页码与排序发请求，并保留页签状态', async () => {
    await renderAt(
      '/approvals/mine?scope=completed&q=leaf&page=2&pageSize=10&sort=updatedAt&order=asc',
      submitOnly,
    );

    const link = await screen.findByTestId('approval-link', {}, WAIT);
    expect(link).toHaveTextContent('leave');
    expect(callsTo('approvals/mine')).toContainEqual(
      expect.objectContaining({
        method: 'GET',
        query: {
          scope: 'completed',
          q: 'leaf',
          page: '2',
          pageSize: '10',
          sortBy: 'updatedAt',
          sortDir: 'asc',
        },
      }),
    );
    // 链接把列表自己的查询串带到详情，返回时才不丢页签。
    expect(link).toHaveAttribute(
      'href',
      expect.stringContaining(
        '/approvals/a1?scope=completed&q=leaf&page=2&pageSize=10&sort=updatedAt&order=asc',
      ),
    );

    await userEvent.click(
      screen.getByRole('tab', { name: enUS.approvals.scope.all }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('search')).toHaveTextContent('scope=all'),
    );
    expect(screen.getByTestId('search')).not.toHaveTextContent('page=2');
  });

  it('我的审批：按 scope=pending 取数，切到已完成时页签写进地址栏', async () => {
    await renderAt('/approvals/tasks?scope=pending', both);

    // 节点列显示中文名，不把内部 key 直接给用户看。
    expect(await screen.findByTestId('task-link', {}, WAIT)).toHaveTextContent(
      'Manager review',
    );
    expect(screen.queryByText('manager')).not.toBeInTheDocument();
    expect(callsTo('approvals/tasks')).toContainEqual(
      expect.objectContaining({
        method: 'GET',
        query: { scope: 'pending', page: '1', pageSize: '20', sortBy: 'createdAt', sortDir: 'desc' },
      }),
    );

    await userEvent.click(
      screen.getByRole('tab', { name: enUS.approvals.scope.done }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('search')).toHaveTextContent('scope=done'),
    );
    await waitFor(() =>
      expect(callsTo('approvals/tasks')).toContainEqual(
        expect.objectContaining({ query: expect.objectContaining({ scope: 'done' }) }),
      ),
    );
  });

  it('未知节点 key 兜底成 key 本身，不给空白', async () => {
    answer = (call) =>
      call.path === 'approvals/tasks'
        ? {
            data: [{ ...taskRow, nodeKey: 'custom_step' }],
            meta: { page: 1, pageSize: 20, total: 1 },
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/tasks?scope=pending', both);
    expect(await screen.findByTestId('task-link', {}, WAIT)).toHaveTextContent(
      'custom_step',
    );
  });

  it('我的审批的节点列在中文下显示中文节点名，不露出内部 key', async () => {
    await renderAt('/approvals/tasks?scope=pending', both, zhCN);
    expect(await screen.findByTestId('task-link', {}, WAIT)).toHaveTextContent(
      '部门主管审批',
    );
    expect(screen.queryByText('manager')).not.toBeInTheDocument();
  });

  // SIMU-F11：申请单列显示服务端按单据类型解析出的单号，按单号找得到待办；
  // 裸 UUID 不再出现在列表里。SIMU-F17：单号本身也要能点开审批详情。
  it('我的审批的申请单列显示单号，不显示裸 UUID', async () => {
    await renderAt('/approvals/tasks?scope=pending', both);

    expect(await screen.findByTestId('task-link', {}, WAIT)).toHaveTextContent(
      'Manager review',
    );
    expect(screen.getByText('QG-20261130-0001')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('42b9c939');

    const docLink = await screen.findByTestId('task-doc-link', {}, WAIT);
    expect(docLink).toHaveTextContent('QG-20261130-0001');
    expect(docLink).toHaveAttribute(
      'href',
      expect.stringContaining(`/approvals/${taskRow.approvalId}`),
    );
    expect(docLink).toHaveAttribute('href', expect.stringContaining('task=t1'));
    expect(docLink).toHaveAttribute('href', expect.stringContaining('from=tasks'));
  });

  it('单号解析不了时回落「类型名 + 短 id」', async () => {
    answer = (call) =>
      call.path === 'approvals/tasks'
        ? {
            data: [{ ...taskRow, docNo: null }],
            meta: { page: 1, pageSize: 20, total: 1 },
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/tasks?scope=pending', both);

    expect(await screen.findByTestId('task-link', {}, WAIT)).toHaveTextContent(
      'Manager review',
    );
    expect(
      screen.getByText(
        `${enUS.navigation.purchaseRequests} ${taskRow.approvalId.slice(0, 8)}`,
      ),
    ).toBeInTheDocument();
  });

  it('按钮显隐第一层：没有 review 就没有审批操作，有 submit 才能撤回', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? { data: detail({ available: ['withdraw', 'abort', 'approve', 'reject', 'return', 'delegate', 'add-sign'] }) }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', submitOnly);
    expect(await screen.findByTestId('approval-detail', {}, WAIT)).toBeInTheDocument();

    expect(
      screen.getByRole('button', { name: enUS.approvals.actions.withdraw }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: enUS.approvals.actions.approve }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: enUS.approvals.actions.delegate }),
    ).not.toBeInTheDocument();
  });

  it('撤回要点原因对话框，原因透传给端点', async () => {
    const user = userEvent.setup();
    answer = (call) => {
      if (call.path === 'approvals/a1' && call.method === 'GET')
        return { data: detail({ available: ['withdraw', 'abort'] }) };
      if (call.path === 'approvals/a1/withdraw')
        return { data: detail({ status: 'draft', available: [] }) };
      return new Response(null, { status: 404 });
    };
    await renderAt('/approvals/a1', submitOnly);
    await user.click(
      await screen.findByRole(
        'button', { name: enUS.approvals.actions.withdraw }, WAIT,
      ),
    );
    const input = await screen.findByTestId('void-reason-input', {}, WAIT);
    const confirm = screen.getByTestId('void-reason-confirm');
    expect(confirm, '空原因时确认按钮禁用').toBeDisabled();
    await user.type(input, '审批录错，撤回重提');
    expect(confirm, '填了原因才能确认').toBeEnabled();
    await user.click(confirm);
    await waitFor(
      () => expect(callsTo('approvals/a1/withdraw')).toHaveLength(1),
      WAIT,
    );
    expect(callsTo('approvals/a1/withdraw')[0]?.json).toEqual({
      reason: '审批录错，撤回重提',
    });
  });

  it('按钮显隐第二层：审批按钮按 available 给，不再靠地址栏的任务 id', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? { data: detail({ available: ['approve', 'reject', 'return', 'delegate', 'add-sign'] }) }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both);
    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));

    for (const key of ['approve', 'reject', 'return', 'delegate', 'addSign'] as const)
      expect(
        within(panel).getByRole('button', { name: enUS.approvals.actions[key] }),
      ).toBeInTheDocument();
  });

  it('available 不含审批动作时，地址栏即便带着待处理任务 id 也不显示审批按钮', async () => {
    await renderAt('/approvals/a1?task=t1', both);
    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));

    for (const key of ['approve', 'reject', 'return', 'delegate', 'addSign'] as const)
      expect(
        within(panel).queryByRole('button', { name: enUS.approvals.actions[key] }),
      ).not.toBeInTheDocument();
  });

  it('详情时间线按轮分组，并显示转交与加签的行', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              rounds: [
                {
                  id: 'r1',
                  approvalId: 'a1',
                  round: 1,
                  status: 'withdrawn',
                  snapshot: { amount: 10, reason: '休息' },
                  startedAt: CREATED,
                  endedAt: UPDATED,
                },
                {
                  id: 'r2',
                  approvalId: 'a1',
                  round: 2,
                  status: 'processing',
                  snapshot: { amount: 20, reason: '再休息' },
                  startedAt: UPDATED,
                  endedAt: null,
                },
              ],
              records: [
                record({ id: 't0', roundId: 'r1', status: 'withdrawn' }),
                record({ id: 't2', roundId: 'r2', status: 'delegated', origin: 'delegated', assigneeName: '审批乙', comment: '转交给审批乙', prevRecordId: 't0' }),
                record({ id: 't3', roundId: 'r2', origin: 'added', assigneeName: '审批丙', prevRecordId: 't2' }),
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1?task=t2', both);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    const first = within(panel).getByTestId('approval-round-group-1');
    const second = within(panel).getByTestId('approval-round-group-2');
    expect(within(first).getAllByTestId('approval-record')).toHaveLength(1);
    expect(within(first).getByText('审批甲')).toBeInTheDocument();
    expect(within(second).getAllByTestId('approval-record')).toHaveLength(2);
    expect(
      await within(second).findByText(enUS.approvals.timeline.delegated, {}, WAIT),
    ).toBeInTheDocument();
    expect(within(second).getByText(enUS.approvals.timeline.added)).toBeInTheDocument();
    expect(within(second).getByText('审批乙')).toBeInTheDocument();
    expect(within(second).getByText('审批丙')).toBeInTheDocument();
    // 时间线同样显示中文节点名，不能露出裸的内部 key。
    expect(within(panel).getAllByText('Manager review')).toHaveLength(3);
    expect(within(panel).queryByText('manager')).not.toBeInTheDocument();
  });

  it('转交弹窗只显示姓名，并发出正确的请求体', async () => {
    answer = (call) => {
      if (call.path === 'approvals/a1')
        return { data: detail({ available: ['approve', 'reject', 'return', 'delegate', 'add-sign'] }) };
      if (call.path === 'approvals/tasks/t1/candidates')
        return {
          data: [{ id: 'u2', name: '王五', username: 'wangwu' }],
          meta: { page: 1, pageSize: 20, total: 1 },
        };
      if (call.path === 'approvals/tasks/t1/delegate') return { data: {} };
      return new Response(null, { status: 404 });
    };
    await renderAt('/approvals/a1?task=t1', both);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await userEvent.click(
      within(panel).getByRole('button', { name: enUS.approvals.actions.delegate }),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await userEvent.type(
      within(dialog).getByRole('searchbox', { name: enUS.approvals.candidates.search }),
      '王',
    );

    const search = await within(dialog).findByText('王五', {}, WAIT);
    expect(search).toBeInTheDocument();
    expect(within(dialog).queryByText('wangwu')).not.toBeInTheDocument();
    expect(callsTo('approvals/tasks/t1/candidates')).toContainEqual(
      expect.objectContaining({
        query: { type: 'delegate', q: '王', page: '1', pageSize: '20' },
      }),
    );

    await userEvent.click(search);
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: enUS.approvals.actions.comment }),
      '交给你',
    );
    await userEvent.click(
      within(dialog).getByRole('button', { name: enUS.approvals.actions.confirm }),
    );

    await waitFor(() =>
      expect(callsTo('approvals/tasks/t1/delegate')).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          json: { toUserId: 'u2', comment: '交给你' },
        }),
      ),
    );
  });

  // SIMU-F17 复核：明细优先取提交快照，审批端点回包带来源标记。
  it('没有请购单读权限的审批人也能在审批详情看到提交时的六列明细', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'purchaseRequests',
              dataKey: 'pr-1',
              documentLinesSource: 'snapshot',
              documentLines: [
                {
                  itemCode: 'M2611180001',
                  itemName: 'Sample Steel Sheet',
                  unitCode: 'KG',
                  qty: 10,
                  expectedPrice: 6,
                  expectedAmount: 60,
                },
              ],
              rounds: [
                {
                  id: 'r1',
                  approvalId: 'a1',
                  round: 1,
                  status: 'processing',
                  snapshot: { docNo: 'QG-20261127-0001' },
                  startedAt: CREATED,
                  endedAt: null,
                },
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    expect(
      within(panel).queryByRole('tab', {
        name: enUS.approvals.detail.snapshot,
      }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      within(panel).getByRole('tab', {
        name: enUS.purchaseRequests.approvalTab.title,
      }),
    );
    expect(await within(panel).findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
    expect(await within(panel).findByText('Sample Steel Sheet', {}, WAIT)).toBeVisible();
    expect(within(panel).getByText('M2611180001')).toBeInTheDocument();
    expect(within(panel).getByText('KG')).toBeInTheDocument();
    expect(within(panel).queryByText(enUS.approvals.detail.liveLinesHint)).not.toBeInTheDocument();
    expect(within(panel).getByText('10')).toBeInTheDocument();
    expect(within(panel).getByText('6.00')).toBeInTheDocument();
    expect(within(panel).getByText('60.00')).toBeInTheDocument();
    // 明细不走原单行端点，避免再依赖 purchaseRequests.view。
    expect(api.mock.calls.map(([call]) => call.path)).not.toContain(
      'purchase-requests/pr-1/lines',
    );
    expect(
      within(panel).getByRole('button', {
        name: enUS.purchaseRequests.actions.openRequest,
      }),
    ).toHaveAttribute('href', '/purchase-requests/pr-1');
  });

  // SIMU-F17 复核：旧审批没有快照行时端点回落原单并标 live，页面必须提示不是提交时内容。
  it('明细来自当前原单时显示来源提示', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'purchaseRequests',
              dataKey: 'pr-1',
              documentLinesSource: 'live',
              documentLines: [{
                itemCode: 'M2611180001',
                itemName: 'Sample Steel Sheet',
                unitCode: 'KG',
                qty: 7,
                expectedPrice: 2,
                expectedAmount: 14,
              }],
              rounds: [{
                id: 'r1', approvalId: 'a1', round: 1, status: 'processing',
                snapshot: { docNo: 'QG-OLD-0001' }, startedAt: CREATED, endedAt: null,
              }],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    await userEvent.click(
      within(panel).getByRole('tab', {
        name: enUS.purchaseRequests.approvalTab.title,
      }),
    );
    expect(
      await within(panel).findByText(enUS.approvals.detail.liveLinesHint, {}, WAIT),
    ).toBeVisible();
    expect(await within(panel).findByText('Sample Steel Sheet', {}, WAIT)).toBeVisible();
    expect(within(panel).getByText('7')).toBeInTheDocument();
  });

  it('请款 / 报销单的审批详情显示业务页签，通用键值快照不再出现', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'financeRequestDocs',
              dataKey: 'fr-1',
              rounds: [
                {
                  id: 'r1',
                  approvalId: 'a1',
                  round: 1,
                  status: 'processing',
                  snapshot: {
                    id: 'fr-1',
                    docType: 'payment_request',
                    docNo: 'QK-20261128-0001',
                    requestDate: '2026-11-28',
                    expenseTypeCode: 'TRAVEL',
                    expenseTypeLabel: 'Sample Travel',
                    amount: 50,
                    reason: 'Sample reason',
                    handler: { userId: 'u1', name: 'Sample Handler' },
                    projectCode: 'PJ01',
                    projectLabel: 'Sample Project',
                    files: [],
                    approvers: ['u2'],
                  },
                  startedAt: CREATED,
                  endedAt: null,
                },
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    expect(
      within(panel).queryByRole('tab', {
        name: enUS.approvals.detail.snapshot,
      }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      within(panel).getByRole('tab', {
        name: enUS.financeRequestDocs.approvalTab.title,
      }),
    );
    expect(await within(panel).findByText('QK-20261128-0001', {}, WAIT)).toBeVisible();
    expect(within(panel).getByText('Sample Travel')).toBeInTheDocument();
    expect(
      within(panel).getByRole('button', {
        name: enUS.financeRequestDocs.actions.openRequest,
      }),
    ).toHaveAttribute('href', '/finance-requests/fr-1');
  });

  it('通用快照的键先过词条映射，已知键显示中文而不是裸英文', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'leaveRequests',
              rounds: [
                {
                  id: 'r1',
                  approvalId: 'a1',
                  round: 1,
                  status: 'processing',
                  snapshot: {
                    docType: 'payment_request',
                    docNo: 'QK-20261130-0010',
                    requestDate: '2026-11-30',
                    amount: 50,
                    reason: '样例事由',
                    handler: { name: '样例经办人' },
                    projectCode: 'PJ01',
                    projectLabel: '样例项目',
                  },
                  startedAt: CREATED,
                  endedAt: null,
                },
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both, zhCN);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    const snapshot = await within(panel).findByTestId('approval-snapshot', {}, WAIT);
    for (const label of ['单据类型', '单据编号', '申请日期', '金额', '事由', '经办人', '项目编码', '项目']) {
      expect(within(snapshot).getByText(label), `${label} 用中文词条`).toBeInTheDocument();
    }
    for (const raw of ['docType', 'docNo', 'requestDate', 'amount', 'reason', 'handler', 'projectCode', 'projectLabel']) {
      expect(within(snapshot).queryByText(raw), `不显示裸英文键 ${raw}`).not.toBeInTheDocument();
    }
  });

  it('残缺业务快照的页签对缺字段显示破折号，不回退成裸英文键', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'financeRequestDocs',
              dataKey: 'fr-1',
              rounds: [
                {
                  id: 'r1',
                  approvalId: 'a1',
                  round: 1,
                  status: 'processing',
                  // 复刻开发库里旧演示数据：只有这三个键。
                  snapshot: { approvers: ['u2'], docNo: 'BX-20261130-0010', demoKey: '样例数据 R074/AT-FIN-01' },
                  startedAt: CREATED,
                  endedAt: null,
                },
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    // 先等到页签真的渲染出单号，再断言缺字段，避免空断言。
    expect(await within(panel).findByText('BX-20261130-0010', {}, WAIT)).toBeVisible();
    const tab = within(panel).getByTestId('approval-finance-request');
    expect(within(tab).getAllByText('—').length).toBeGreaterThanOrEqual(5);
    for (const raw of ['docType', 'amount', 'reason', 'handler', 'projectCode', 'projectLabel', 'requestDate']) {
      expect(within(tab).queryByText(raw), `不显示裸英文键 ${raw}`).not.toBeInTheDocument();
    }
  });
});


it('审批详情读不到时显示中文提示，不端出英文原句', async () => {
  answer = (call) =>
    call.path === 'approvals/missing'
      ? Response.json(
          {
            error: {
              reason: 'APPROVAL_NOT_FOUND',
              message: 'The requested record was not found.',
            },
          },
          { status: 404 },
        )
      : new Response(null, { status: 404 });
  await renderAt('/approvals/missing', submitOnly, zhCN);
  expect(
    await screen.findByText('这条记录不存在，请刷新后重试。', {}, WAIT),
  ).toBeVisible();
  expect(document.body.textContent).not.toContain('The requested record was not found.');
});

describe('R-079 审批详情的操作记录页签（D-102）', () => {
  const oplogPath = 'operation-logs/doc/approval/a1';
  const logPage = () => ({
    items: [
      {
        id: 'log-1',
        at: CREATED,
        actor: { actorId: 'u1', actorName: 'Sample Applicant' },
        docType: 'approval',
        docId: 'a1',
        docNo: null,
        action: 'submit',
        changeSummary: null,
        reason: null,
        requestId: 'req-1',
      },
    ],
    total: 1,
    page: 1,
    pageSize: 20,
  });

  it('申请人可读时显示操作记录页签，并只经审批专用端点取数', async () => {
    answer = (call) => {
      if (call.path === 'approvals/a1') return { data: detail() };
      if (call.path === oplogPath) return logPage();
      return new Response(null, { status: 404 });
    };
    await renderAt('/approvals/a1', submitOnly);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'), WAIT);
    const tab = await within(panel).findByRole('tab', { name: enUS.operationLog.tab }, WAIT);
    expect(tab).toBeVisible();
    await userEvent.click(tab);
    expect(
      await within(panel).findByText('Sample Applicant', {}, WAIT),
    ).toBeVisible();
    // 提交产生的行显示「提交」，不再把 submit 动作渲染成「新建」。
    expect(
      within(panel).getAllByText(enUS.operationLog.actions.submit).length,
    ).toBeGreaterThan(0);

    // 页签显隐判定与表体都只走审批专用端点，不另造权限接口。
    const calls = callsTo(oplogPath);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0].query).toMatchObject({ page: '1', pageSize: '1' });
    expect(calls.some((call) => call.query?.pageSize === '20')).toBe(true);
  });

  it('操作记录端点回 404 时不显示页签', async () => {
    answer = (call) => {
      if (call.path === 'approvals/a1') return { data: detail() };
      if (call.path === oplogPath)
        return Response.json(
          {
            error: {
              reason: 'OPLOG_NOT_FOUND',
              message: 'That document does not exist.',
            },
          },
          { status: 404 },
        );
      return new Response(null, { status: 404 });
    };
    await renderAt('/approvals/a1', submitOnly);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'), WAIT);
    // 先等到稳定骨架与探针请求真的发出，再断言页签不存在（不做真空断言）。
    expect(
      await within(panel).findByText(enUS.approvals.detail.timeline, {}, WAIT),
    ).toBeVisible();
    await waitFor(() => expect(callsTo(oplogPath)).toHaveLength(1), WAIT);
    expect(
      within(panel).queryByRole('tab', { name: enUS.operationLog.tab }),
    ).not.toBeInTheDocument();
    expect(callsTo(oplogPath)[0].query).toMatchObject({ page: '1', pageSize: '1' });
  });
});

/** 版式返工：PageContainer + PageHeader、限宽、动作层级、单据字段复用 DetailFields。 */
describe('审批详情页头与单据版式', () => {
  const allGrants: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      {
        resource: { type: 'composite', id: 'approval' },
        actions: ['submit', 'review', 'assign'],
      },
    ],
  };

  async function ready() {
    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'), WAIT);
    return panel;
  }

  function headerActions(panel: HTMLElement): HTMLElement {
    const actions = panel.querySelector('[data-slot="page-header-actions"]');
    if (!actions) throw new Error('PageHeader actions not found');
    return actions as HTMLElement;
  }

  it('整页是限宽的 PageContainer，页头有标题与轮次说明', async () => {
    answer = (call) =>
      call.path === 'approvals/a1' ? { data: detail() } : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', submitOnly);

    const panel = await ready();
    expect(panel.tagName).toBe('SECTION');
    expect(panel).toHaveClass('w-full', 'space-y-4', 'p-4', 'max-w-4xl');
    const header = panel.querySelector('header') as HTMLElement | null;
    expect(header).not.toBeNull();
    if (!header) throw new Error('PageHeader not found');
    expect(
      await within(header).findByRole('heading', {
        level: 1,
        name: enUS.approvals.detail.title,
      }, WAIT),
    ).toBeVisible();
    expect(
      await within(header).findByText(
        enUS.approvals.detail.round.replace('{{round}}', '1'),
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(headerActions(panel)).toBeVisible();
  });

  it('页级操作收进 PageHeader：通过是主操作，其余次要，终止破坏性且排最后', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              available: [
                'approve',
                'reject',
                'return',
                'delegate',
                'add-sign',
                'submit',
                'withdraw',
                'abort',
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', allGrants);

    const panel = await ready();
    const actions = headerActions(panel);
    const buttons = Array.from(actions.querySelectorAll('button, a'));
    expect(buttons.map((button) => button.textContent)).toEqual([
      enUS.approvals.detail.back,
      enUS.approvals.actions.approve,
      enUS.approvals.actions.reject,
      enUS.approvals.actions.return,
      enUS.approvals.actions.delegate,
      enUS.approvals.actions.addSign,
      enUS.approvals.actions.resubmit,
      enUS.approvals.actions.withdraw,
      enUS.approvals.actions.assign,
      enUS.approvals.actions.abort,
    ]);

    expect(
      await within(actions).findByRole('button', { name: enUS.approvals.actions.approve }, WAIT),
    ).toHaveClass('bg-primary');
    for (const key of ['reject', 'return', 'delegate', 'addSign', 'resubmit', 'withdraw', 'assign'] as const)
      expect(
        await within(actions).findByRole('button', { name: enUS.approvals.actions[key] }, WAIT),
      ).toHaveClass('border-border');
    expect(
      await within(actions).findByRole('button', { name: enUS.approvals.detail.back }, WAIT),
    ).toHaveClass('border-border');
    expect(
      await within(actions).findByRole('button', { name: enUS.approvals.actions.abort }, WAIT),
    ).toHaveClass('text-destructive');
    for (const key of ['approve', 'reject', 'withdraw', 'abort'] as const)
      expect(
        (await within(panel).findByRole('button', { name: enUS.approvals.actions[key] }, WAIT)).closest(
          '[data-slot="page-header-actions"]',
        ),
      ).not.toBeNull();
  });

  it('通用快照用 DetailFields 的 stack 版式，缺值画破折号', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              rounds: [
                {
                  id: 'r1',
                  approvalId: 'a1',
                  round: 1,
                  status: 'processing',
                  snapshot: { docNo: 'X-1', reason: '' },
                  startedAt: CREATED,
                  endedAt: null,
                },
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', submitOnly);

    const panel = await ready();
    const snapshot = await within(panel).findByTestId('approval-snapshot', {}, WAIT);
    const fields = snapshot.querySelector('[data-slot="detail-fields"]');
    expect(fields).not.toBeNull();
    expect(fields).toHaveClass('xl:grid-cols-5');
    expect(within(snapshot).getByText('X-1')).toBeVisible();
    expect(within(snapshot).getByText('—')).toBeVisible();
  });

  it('请款审批页签的表头复用 DetailFields，缺值画破折号', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'financeRequestDocs',
              dataKey: 'fr-1',
              rounds: [
                {
                  id: 'r1',
                  approvalId: 'a1',
                  round: 1,
                  status: 'processing',
                  snapshot: { docNo: 'QK-1', amount: 50 },
                  startedAt: CREATED,
                  endedAt: null,
                },
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both);

    const panel = await ready();
    await userEvent.click(
      within(panel).getByRole('tab', { name: enUS.financeRequestDocs.approvalTab.title }),
    );
    const content = await within(panel).findByTestId('approval-finance-request', {}, WAIT);
    expect(content.querySelector('[data-slot="detail-fields"]')).not.toBeNull();
    expect(within(content).getByText('QK-1')).toBeVisible();
    expect(within(content).getAllByText('—').length).toBeGreaterThan(0);
  });
});
