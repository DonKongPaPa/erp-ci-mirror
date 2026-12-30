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
import ApprovalDocumentPreviewPage from '../../client/pages/approvals/document-preview.js';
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
        <Route path='/approvals/:id' element={<ApprovalDetailPage />}>
          {/* 与真实路由树同形：预览抽屉是详情的子路由，详情页保持挂载。 */}
          <Route path='preview' element={<ApprovalDocumentPreviewPage />} />
        </Route>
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
  // 我的申请也走窄字段：单号给「申请单」列，金额与申请人给「事项 / 申请人」列。
  docNo: 'QJ-20261120-0001',
  amount: null,
  applicantName: '样例申请人',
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
  // 「事项」列的窄字段：finance_request 快照才带金额；没有时服务端回 null。
  amount: null,
  applicantName: null,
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
    // 「流程」列换成「事项」：显示工作流译文与类型 + 单号，不显示裸英文键。
    expect(link).toHaveTextContent(enUS.approvals.workflow.leave);
    expect(link).toHaveTextContent(mineRow.docNo);
    expect(link.textContent).not.toContain('leaveRequests');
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

  // 用户两次点名：中文用户首批界面必须是中文，列表要一眼看到「谁申请了什么审批」。
  it('我的申请在中文下：事项列是中文流程名与类型 · 金额，表头按事项/申请人/状态/轮次/更新时间', async () => {
    answer = (call) =>
      call.path === 'approvals/mine'
        ? {
            data: [{
              ...mineRow,
              workflowKey: 'finance_request',
              collectionName: 'financeRequestDocs',
              docNo: 'QK-20261202-0001',
              amount: 420,
              applicantName: '样例申请人',
            }],
            meta: { page: 1, pageSize: 20, total: 1 },
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/mine?scope=active', submitOnly, zhCN);

    // 先等到行真的出现，再断言它里面的文字，避免空断言。
    const link = await screen.findByTestId('approval-link', {}, WAIT);
    expect(within(link).getByText('请款审批')).toBeVisible();
    expect(link).toHaveTextContent('QK-20261202-0001');
    // 类型名复用导航词条，金额走全站货币格式化（两位小数、带 ¥ 前缀），不另写一套文案。
    expect(
      await screen.findByText(`${zhCN.navigation.financeRequests} · ¥420.00`, {}, WAIT),
    ).toBeVisible();
    expect(await screen.findByText('样例申请人', {}, WAIT)).toBeVisible();

    const headers = screen.getAllByRole('columnheader').map((cell) => cell.textContent);
    expect(headers).toEqual(['事项', '申请人', '状态', '轮次', '更新时间']);
    // 不把原始英文键或英文 collection 名端给用户。
    for (const raw of ['finance_request', 'financeRequestDocs', 'workflowKey', 'collectionName']) {
      expect(document.body.textContent).not.toContain(raw);
    }
  });

  it('未知工作流 key 兜底成 key 本身，事项列不空白', async () => {
    answer = (call) =>
      call.path === 'approvals/mine'
        ? {
            data: [{ ...mineRow, workflowKey: 'custom_flow', collectionName: 'unknownDocs' }],
            meta: { page: 1, pageSize: 20, total: 1 },
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/mine?scope=active', submitOnly);
    expect(await screen.findByTestId('approval-link', {}, WAIT)).toHaveTextContent('custom_flow');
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

  // 用户第四次反馈：审批人第一眼要看「这是什么单、多少钱、谁提的」。
  // 「事项」（类型 + 金额）与「申请人」两列排在节点之前；金额被服务端裁掉或快照
  // 没有时显示空，不编 0。
  it('我的审批的「事项」「申请人」列排在节点之前，金额没有时不编 0', async () => {
    answer = (call) =>
      call.path === 'approvals/tasks'
        ? {
            data: [
              { ...taskRow, amount: 420, applicantName: '样例申请人' },
              { ...taskRow, id: 't2', docNo: 'QG-20261130-0002', amount: null, applicantName: null },
            ],
            meta: { page: 1, pageSize: 20, total: 2 },
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/tasks?scope=pending', both);

    // 先等到行真的出现（getByText 默认全串匹配，事项单元格是「类型 · 金额」整串）。
    expect(
      await screen.findByText('Purchase requests · ¥420.00', {}, WAIT),
    ).toBeInTheDocument();
    const headers = screen
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    const itemIndex = headers.indexOf(enUS.approvals.fields.item);
    const applicantIndex = headers.indexOf(enUS.approvals.fields.applicant);
    const nodeIndex = headers.indexOf(enUS.approvals.fields.nodeKey);
    expect(itemIndex, '事项表头存在').toBeGreaterThanOrEqual(0);
    expect(applicantIndex, '申请人表头存在').toBeGreaterThanOrEqual(0);
    expect(itemIndex).toBeLessThan(nodeIndex);
    expect(applicantIndex).toBeLessThan(nodeIndex);
    // 金额走全站货币格式化（¥ 前缀）；没有金额的行不编 0。
    expect(screen.getByText('Purchase requests · ¥420.00')).toBeInTheDocument();
    expect(screen.getByText('样例申请人')).toBeInTheDocument();
    expect(screen.queryByText('0.00')).not.toBeInTheDocument();
  });

  // 规则 42/43：手机上渲染卡片，事项在申请单链接下方、节点与申请人随后。
  it('我的审批的手机卡片把事项放在第一屏内容里', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      answer = (call) =>
        call.path === 'approvals/tasks'
          ? {
              data: [{ ...taskRow, amount: 420, applicantName: '样例申请人' }],
              meta: { page: 1, pageSize: 20, total: 1 },
            }
          : new Response(null, { status: 404 });
      await renderAt('/approvals/tasks?scope=pending', both);

      const card = await screen.findByTestId('task-card', {}, WAIT);
      expect(within(card).getByText('QG-20261130-0001')).toBeInTheDocument();
      expect(within(card).getByText('Purchase requests · ¥420.00')).toBeInTheDocument();
      expect(
        within(card).getByText(
          `${enUS.approvals.node.manager} · 样例申请人`,
        ),
      ).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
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

  // 用户第四次反馈：时间轴换 shadcn 系 Timeline 组件。断言组件的结构标记：
  // 换回手写的 <ol class="border-l"> 时这里红，不是只看文字。
  it('时间线用 ui/timeline 组件的圆点与连接线渲染', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              records: [
                record({ id: 't0' }),
                record({ id: 't1', status: 'approved', actedAt: UPDATED, comment: '同意' }),
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    const timeline = within(panel).getByTestId('approval-timeline');
    expect(
      timeline.querySelectorAll('[data-slot="timeline-icon"]'),
    ).toHaveLength(2);
    expect(
      timeline.querySelector('[data-slot="timeline-connector"]'),
    ).not.toBeNull();
    expect(timeline.querySelector('ol.border-l')).toBeNull();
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
    expect(within(panel).getByText('¥6.00')).toBeInTheDocument();
    expect(within(panel).getByText('¥60.00')).toBeInTheDocument();
    // 明细不走原单行端点，避免再依赖 purchaseRequests.view。
    expect(api.mock.calls.map(([call]) => call.path)).not.toContain(
      'purchase-requests/pr-1/lines',
    );
    // 「打开单据」在卡片右下角，打开的是预览抽屉（子路由），不再整页跳走。
    expect(
      within(panel).getByRole('button', {
        name: enUS.purchaseRequests.actions.openRequest,
      }),
    ).toHaveAttribute('href', expect.stringContaining('/approvals/a1/preview'));
  });

  it('请购单审批详情显示快照里的需求日期；快照为空时显示未填', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'purchaseRequests',
              dataKey: 'pr-1',
              rounds: [{
                id: 'r1', approvalId: 'a1', round: 1, status: 'processing',
                snapshot: {
                  docNo: 'QG-20261222-0001',
                  requestDate: '2026-12-22',
                  requiredDate: '2026-12-29',
                },
                startedAt: CREATED, endedAt: null,
              }],
            }),
          }
        : new Response(null, { status: 404 });
    const view = await renderAt('/approvals/a1', both);
    let panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    await userEvent.click(
      within(panel).getByRole('tab', {
        name: enUS.purchaseRequests.approvalTab.title,
      }),
    );
    expect(
      await within(panel).findByText(enUS.purchaseRequests.fields.requiredDate, {}, WAIT),
    ).toBeVisible();
    expect(within(panel).getByText('2026-12-29')).toBeVisible();
    view.unmount();

    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'purchaseRequests',
              dataKey: 'pr-2',
              rounds: [{
                id: 'r1', approvalId: 'a1', round: 1, status: 'processing',
                snapshot: {
                  docNo: 'QG-20261222-0002',
                  requestDate: '2026-12-22',
                  requiredDate: null,
                },
                startedAt: CREATED, endedAt: null,
              }],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both);
    panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    await userEvent.click(
      within(panel).getByRole('tab', {
        name: enUS.purchaseRequests.approvalTab.title,
      }),
    );
    expect(
      await within(panel).findByText(enUS.purchaseRequests.fields.requiredDate, {}, WAIT),
    ).toBeVisible();
    expect(within(panel).getByText(enUS.purchaseRequests.notFilled)).toBeVisible();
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

  // 用户第四次反馈：审批打开单据是为了查验数据。「打开单据」打开预览抽屉（子路由
  // 浮层）而不是整页跳走；抽屉里是当前单据的只读渲染，页脚右侧才是真正的「前往单据」。
  const financeGrants: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      {
        resource: { type: 'composite', id: 'approval' },
        actions: ['submit', 'review'],
      },
      {
        resource: { type: 'composite', id: 'financeRequests' },
        actions: ['view'],
      },
    ],
  };
  const financeRequest = {
    id: 'fr-1',
    docType: 'payment_request',
    docNo: 'QK-20261128-0001',
    requestDate: '2026-11-28',
    status: 'approving',
    expenseTypeCode: 'TRAVEL',
    expenseTypeLabel: 'Sample Travel',
    amount: 420,
    reason: 'Sample reason',
    handler: { userId: 'u1', name: 'Sample Handler' },
    projectCode: 'PJ01',
    projectLabel: 'Sample Project',
    approvalId: 'a1',
    expenseRecordId: null,
    createdAt: CREATED,
    updatedAt: UPDATED,
    files: [],
  };
  it('请款 / 报销单的审批详情显示业务页签，通用键值快照不再出现', async () => {
    answer = (call) => {
      if (call.path === 'approvals/a1')
        return {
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
        };
      if (call.path === 'finance-requests/fr-1') return financeRequest;
      return new Response(null, { status: 404 });
    };
    await renderAt('/approvals/a1', financeGrants);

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

    // 「打开单据」打开预览抽屉；抽屉里是当前单据的只读渲染与页脚右侧的「前往单据」，
    // 审批详情页还在文档里 —— 预览不丢上下文。
    await userEvent.click(
      within(panel).getByRole('button', {
        name: enUS.financeRequestDocs.actions.openRequest,
      }),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(
      await within(dialog).findByText('QK-20261128-0001', {}, WAIT),
    ).toBeVisible();
    expect(within(dialog).getByText('Sample Handler')).toBeInTheDocument();
    // 没有附件时「单据附件」标题下要给一行只读说明，不能只剩空标题。
    expect(
      await within(dialog).findByText(enUS.erp.docFiles.empty, {}, WAIT),
    ).toBeVisible();
    expect(
      within(dialog).getByRole('button', { name: enUS.approvals.preview.goToDocument }),
    ).toHaveAttribute('href', '/finance-requests/fr-1');
    expect(screen.getByTestId('approval-detail')).toBeInTheDocument();
  });

  it('请购单的审批预览抽屉没有附件时也不是空标题', async () => {
    const purchaseView: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        { resource: { type: 'composite', id: 'approval' }, actions: ['submit', 'review'] },
        { resource: { type: 'composite', id: 'purchaseRequests' }, actions: ['view'] },
      ],
    };
    const purchaseRequest = {
      id: 'pr-1',
      docNo: 'QG-20261202-0001',
      requestDate: '2026-12-02',
      status: 'approving',
      department: { id: 'd1', name: 'Sample Dept' },
      requester: { userId: 'u1', name: 'Sample Requester' },
      projectCode: 'PJ01',
      projectLabel: 'Sample Project',
      customText1: null,
      customText2: null,
      description: 'Sample description',
      approvalId: 'a1',
      convertedOrderId: null,
      totalQty: 2,
      estimatedTotal: 12,
      createdAt: CREATED,
      updatedAt: UPDATED,
      lines: [],
      files: [],
    };
    answer = (call) => {
      if (call.path === 'approvals/a1')
        return {
          data: detail({
            collectionName: 'purchaseRequests',
            dataKey: 'pr-1',
            rounds: [{
              id: 'r1', approvalId: 'a1', round: 1, status: 'processing',
              snapshot: { docNo: 'QG-20261202-0001' }, startedAt: CREATED, endedAt: null,
            }],
          }),
        };
      if (call.path === 'purchase-requests/pr-1') return purchaseRequest;
      return new Response(null, { status: 404 });
    };
    await renderAt('/approvals/a1/preview', purchaseView);

    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(
      await within(dialog).findByText(enUS.erp.docFiles.title, {}, WAIT),
    ).toBeVisible();
    expect(
      await within(dialog).findByText(enUS.erp.docFiles.empty, {}, WAIT),
    ).toBeVisible();
  });

  it('手机审批详情：请购单明细卡片显示数量、预计单价、预计金额并带列名', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      answer = (call) =>
        call.path === 'approvals/a1'
          ? {
              data: detail({
                collectionName: 'purchaseRequests',
                dataKey: 'pr-1',
                documentLinesSource: 'snapshot',
                documentLines: [{
                  itemCode: 'M2611180001',
                  itemName: 'Sample Steel Sheet',
                  unitCode: 'KG',
                  qty: 10,
                  expectedPrice: 6,
                  expectedAmount: 60,
                }],
                rounds: [{
                  id: 'r1', approvalId: 'a1', round: 1, status: 'processing',
                  snapshot: { docNo: 'QG-20261127-0001' },
                  startedAt: CREATED, endedAt: null,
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
      const item = await within(panel).findByText('Sample Steel Sheet', {}, WAIT);
      expect(within(panel).queryByRole('table')).not.toBeInTheDocument();
      const card = item.closest('article');
      expect(card, '手机视口应当渲染明细卡片').not.toBeNull();
      for (const label of [
        enUS.purchaseRequests.fields.qty,
        enUS.purchaseRequests.fields.expectedPrice,
        enUS.purchaseRequests.fields.expectedAmount,
      ]) {
        expect(within(card!).getByText(label)).toBeVisible();
      }
      expect(within(card!).getByText('10')).toBeVisible();
      expect(within(card!).getByText('¥6.00')).toBeVisible();
      expect(within(card!).getByText('¥60.00')).toBeVisible();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('手机审批详情：预计单价 / 预计金额为空时仍带列名（与表单卡同一省略规则）', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      answer = (call) =>
        call.path === 'approvals/a1'
          ? {
              data: detail({
                collectionName: 'purchaseRequests',
                dataKey: 'pr-1',
                documentLinesSource: 'snapshot',
                documentLines: [{
                  itemCode: 'M2611180001',
                  itemName: 'Sample Steel Sheet',
                  unitCode: 'KG',
                  qty: 10,
                  expectedPrice: null,
                  expectedAmount: null,
                }],
                rounds: [{
                  id: 'r1', approvalId: 'a1', round: 1, status: 'processing',
                  snapshot: { docNo: 'QG-20261127-0001' },
                  startedAt: CREATED, endedAt: null,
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
      const item = await within(panel).findByText('Sample Steel Sheet', {}, WAIT);
      const card = item.closest('article');
      expect(card).not.toBeNull();
      for (const label of [
        enUS.purchaseRequests.fields.qty,
        enUS.purchaseRequests.fields.expectedPrice,
        enUS.purchaseRequests.fields.expectedAmount,
      ]) {
        expect(within(card!).getByText(label)).toBeVisible();
      }
      expect(
        within(card!).getByText(enUS.purchaseRequests.fields.qty).parentElement,
      ).toHaveTextContent('10');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('原单 404：提示不在查看范围内请以审批内容为准，并收掉前往单据', async () => {
    const purchaseView: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        { resource: { type: 'composite', id: 'approval' }, actions: ['submit', 'review'] },
        { resource: { type: 'composite', id: 'purchaseRequests' }, actions: ['view'] },
      ],
    };
    answer = (call) => {
      if (call.path === 'approvals/a1')
        return {
          data: detail({
            collectionName: 'purchaseRequests',
            dataKey: 'pr-1',
            rounds: [{
              id: 'r1', approvalId: 'a1', round: 1, status: 'processing',
              snapshot: { docNo: 'QG-20261202-0001' }, startedAt: CREATED, endedAt: null,
            }],
          }),
        };
      if (call.path === 'purchase-requests/pr-1')
        return Response.json(
          {
            error: {
              reason: 'PURCHASE_REQUEST_NOT_FOUND',
              message: 'The requested record was not found.',
              localizedMessage: {
                locale: 'zh-CN',
                message: '这张请购单不存在。',
              },
            },
          },
          { status: 404 },
        );
      return new Response(null, { status: 404 });
    };
    await renderAt('/approvals/a1/preview', purchaseView, zhCN);

    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(
      await within(dialog).findByText(
        '原单不在你的查看范围内，请以这里的审批内容为准',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(within(dialog).queryByText('这张请购单不存在。')).not.toBeInTheDocument();
    expect(
      within(dialog).queryByText(zhCN.approvals.preview.goToDocument),
    ).not.toBeInTheDocument();
  });

  it('预览链接带来源参数；关闭预览后来源参数还在，返回落在审批待办', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'purchaseRequests',
              dataKey: 'pr-1',
              documentLines: [],
              rounds: [
                {
                  id: 'r1',
                  approvalId: 'a1',
                  round: 1,
                  status: 'processing',
                  snapshot: { docNo: 'QG-20261226-0002' },
                  startedAt: CREATED,
                  endedAt: null,
                },
              ],
            }),
          }
        : new Response(null, { status: 404 });
    const view = await renderAt('/approvals/a1?from=tasks&task=t1', both);
    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    await userEvent.click(
      within(panel).getByRole('tab', {
        name: enUS.purchaseRequests.approvalTab.title,
      }),
    );
    const preview = await within(panel).findByRole(
      'button',
      { name: enUS.purchaseRequests.actions.openRequest },
      WAIT,
    );
    expect(preview).toHaveAttribute(
      'href',
      expect.stringContaining('/approvals/a1/preview?from=tasks&task=t1'),
    );

    await userEvent.click(preview);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(screen.getByTestId('search')).toHaveTextContent('from=tasks');
    expect(screen.getByTestId('search')).toHaveTextContent('task=t1');

    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Close' }),
    );
    await waitFor(
      () => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(screen.getByTestId('location')).toHaveTextContent('/approvals/a1');
    expect(screen.getByTestId('search')).toHaveTextContent(
      '?from=tasks&task=t1',
    );
    expect(
      screen.getByRole('button', { name: enUS.approvals.detail.back }),
    ).toHaveAttribute('href', '/approvals/tasks');
    expect(view.getByTestId('approval-detail')).toBeInTheDocument();
  });

  it('请款审批的预览链接同样带出来源参数', async () => {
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
                    docNo: 'QK-20261128-0001',
                    expenseTypeCode: 'TRAVEL',
                    amount: 420,
                    reason: 'Sample reason',
                    handler: { name: 'Sample Handler' },
                  },
                  startedAt: CREATED,
                  endedAt: null,
                },
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1?from=tasks&task=t1', both);
    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    await userEvent.click(
      within(panel).getByRole('tab', {
        name: enUS.financeRequestDocs.approvalTab.title,
      }),
    );
    expect(
      await within(panel).findByRole(
        'button',
        { name: enUS.financeRequestDocs.actions.openRequest },
        WAIT,
      ),
    ).toHaveAttribute(
      'href',
      expect.stringContaining('/approvals/a1/preview?from=tasks&task=t1'),
    );
  });

  it('通过确认框写明批准后不可撤销', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              available: ['approve'],
              records: [record({ id: 't1', status: 'pending' })],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1?task=t1', both, zhCN);
    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    await userEvent.click(
      within(panel).getByRole('button', { name: zhCN.approvals.actions.approve }),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(within(dialog).getByText(zhCN.approvals.dialog.approve)).toHaveTextContent(
      '批准后不可撤销',
    );
  });

  it('已批准的审批详情显示批准后不可撤销的说明，且不出现撤回或反审核入口', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({ status: 'approved', available: [] }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both, zhCN);
    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    expect(
      await within(panel).findByText(zhCN.approvals.detail.approvedNotice, {}, WAIT),
    ).toBeVisible();
    expect(within(panel).getByText(zhCN.approvals.detail.approvedNotice)).toHaveTextContent(
      '批准后不可撤销',
    );
    expect(
      within(panel).queryByRole('button', { name: zhCN.approvals.actions.withdraw }),
    ).not.toBeInTheDocument();
    expect(
      within(panel).queryByRole('button', { name: zhCN.approvals.actions.abort }),
    ).not.toBeInTheDocument();
  });

  it('批准成功的 toast 写清结果，不再只说已保存', async () => {
    answer = (call) => {
      if (call.path === 'approvals/a1')
        return {
          data: detail({
            available: ['approve'],
            records: [record({ id: 't1', status: 'pending' })],
          }),
        };
      if (call.path === 'approvals/tasks/t1/approve')
        return { data: { id: 'a1', status: 'approved', currentRound: 1, lifecycleVersion: 2 } };
      return new Response(null, { status: 404 });
    };
    const view = await renderAt('/approvals/a1?task=t1', both, zhCN);
    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    await userEvent.click(
      within(panel).getByRole('button', { name: zhCN.approvals.actions.approve }),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await userEvent.click(
      within(dialog).getByRole('button', { name: zhCN.approvals.actions.confirm }),
    );
    await waitFor(
      () => expect(callsTo('approvals/tasks/t1/approve')).toHaveLength(1),
      WAIT,
    );
    await waitFor(
      () =>
        expect(view.toasts().map((toast) => toast.title)).toContain(
          zhCN.approvals.actions.approveSaved,
        ),
      WAIT,
    );
    expect(view.toasts().map((toast) => toast.title)).not.toContain(
      zhCN.approvals.actions.saved,
    );
  });

  it('请购单审批页签不显示空的「项目 / 自定义1 / 自定义2」占位字段', async () => {
    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'purchaseRequests',
              dataKey: 'pr-1',
              rounds: [
                {
                  id: 'r1',
                  approvalId: 'a1',
                  round: 1,
                  status: 'processing',
                  snapshot: {
                    docNo: 'QG-20261226-0001',
                    requestDate: '2026-12-26',
                    requiredDate: '2026-12-31',
                    projectLabel: '',
                    customText1: '',
                    customText2: '',
                  },
                  startedAt: CREATED,
                  endedAt: null,
                },
              ],
            }),
          }
        : new Response(null, { status: 404 });
    const view = await renderAt('/approvals/a1', both);
    let panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    await userEvent.click(
      within(panel).getByRole('tab', {
        name: enUS.purchaseRequests.approvalTab.title,
      }),
    );
    expect(await within(panel).findByText('QG-20261226-0001', {}, WAIT)).toBeVisible();
    for (const label of [
      enUS.purchaseRequests.fields.project,
      enUS.purchaseRequests.fields.customText1,
      enUS.purchaseRequests.fields.customText2,
    ]) {
      expect(within(panel).queryByText(label)).not.toBeInTheDocument();
    }
    view.unmount();

    answer = (call) =>
      call.path === 'approvals/a1'
        ? {
            data: detail({
              collectionName: 'purchaseRequests',
              dataKey: 'pr-2',
              rounds: [
                {
                  id: 'r1',
                  approvalId: 'a1',
                  round: 1,
                  status: 'processing',
                  snapshot: {
                    docNo: 'QG-20261226-0002',
                    projectLabel: 'Sample Project',
                    customText1: 'Sample one',
                    customText2: 'Sample two',
                  },
                  startedAt: CREATED,
                  endedAt: null,
                },
              ],
            }),
          }
        : new Response(null, { status: 404 });
    await renderAt('/approvals/a1', both);
    panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    await userEvent.click(
      within(panel).getByRole('tab', {
        name: enUS.purchaseRequests.approvalTab.title,
      }),
    );
    expect(await within(panel).findByText('QG-20261226-0002', {}, WAIT)).toBeVisible();
    for (const label of [
      enUS.purchaseRequests.fields.project,
      enUS.purchaseRequests.fields.customText1,
      enUS.purchaseRequests.fields.customText2,
    ]) {
      expect(within(panel).getByText(label)).toBeVisible();
    }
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

  it('更正审批详情显示原因与每行改前改后，字段用中文标签且读已有更正详情端点', async () => {
    answer = (call) => {
      if (call.path === 'approvals/a1') {
        return {
          data: detail({
            workflowKey: 'document_correction',
            collectionName: 'documentCorrections',
            dataKey: 'c1',
            rounds: [
              {
                id: 'r1',
                approvalId: 'a1',
                round: 1,
                status: 'processing',
                snapshot: {
                  approvers: ['u2'],
                  docType: 'salesOrders',
                  docId: 'so-1',
                  reason: '客户来电更正联系电话',
                },
                startedAt: CREATED,
                endedAt: null,
              },
            ],
          }),
        };
      }
      if (call.path === 'document-corrections/c1') {
        return {
          data: {
            id: 'c1',
            docType: 'salesOrders',
            docId: 'so-1',
            docNo: 'XS-1',
            reason: '客户来电更正联系电话',
            details: {
              changed: [
                { field: 'contactPhone', before: '000-1111', after: '000-2222' },
                { field: 'remark', before: '旧备注', after: '新备注' },
              ],
            },
            status: 'requested',
            approvalId: 'a1',
            approvalStatus: 'submitted',
            requestedByUserId: 'u1',
            requestId: 'req-1',
            createdAt: CREATED,
            decidedAt: null,
            appliedAt: null,
          },
        };
      }
      return new Response(null, { status: 404 });
    };
    await renderAt('/approvals/a1', both, zhCN);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'), WAIT);
    const details = await within(panel).findByTestId(
      'approval-correction-details',
      {},
      WAIT,
    );
    expect(
      await within(details).findByText(zhCN.documentCorrections.fields.reason, {}, WAIT),
    ).toBeVisible();
    expect(within(details).getAllByText('客户来电更正联系电话')).toHaveLength(1);
    expect(within(details).getByText(zhCN.documentCorrections.fieldLabels.contactPhone)).toBeVisible();
    expect(within(details).getByText(/000-1111.*000-2222/u)).toBeVisible();
    expect(within(details).getByText(zhCN.documentCorrections.fieldLabels.remark)).toBeVisible();
    expect(within(details).queryByText(/contactPhone/u)).not.toBeInTheDocument();
    expect(callsTo('document-corrections/c1')).toHaveLength(1);
  });

  it('更正审批详情不渲染原始快照：不出现 salesOrders 原始键、UUID 与内部编号', async () => {
    const internalUser = '404534113337345';
    const documentUuid = '21c6b560-1baf-4d03-b6ba-29d2621dd5da';
    answer = (call) => {
      if (call.path === 'approvals/a1') {
        return {
          data: detail({
            workflowKey: 'document_correction',
            collectionName: 'documentCorrections',
            dataKey: 'c1',
            rounds: [
              {
                id: 'r1',
                approvalId: 'a1',
                round: 1,
                status: 'processing',
                snapshot: {
                  approvers: [internalUser],
                  docType: 'salesOrders',
                  docId: documentUuid,
                  reason: '客户来电更正联系电话',
                },
                startedAt: CREATED,
                endedAt: null,
              },
            ],
          }),
        };
      }
      if (call.path === 'document-corrections/c1') {
        return {
          data: {
            id: 'c1',
            docType: 'salesOrders',
            docId: documentUuid,
            docNo: 'XS-1',
            reason: '客户来电更正联系电话',
            details: {
              changed: [
                { field: 'contactPhone', before: '000-1111', after: '000-2222' },
              ],
            },
            status: 'requested',
            approvalId: 'a1',
            approvalStatus: 'submitted',
            requestedByUserId: 'u1',
            requestId: 'req-1',
            createdAt: CREATED,
            decidedAt: null,
            appliedAt: null,
          },
        };
      }
      return new Response(null, { status: 404 });
    };
    await renderAt('/approvals/a1', both, zhCN);

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'), WAIT);
    const details = await within(panel).findByTestId(
      'approval-correction-details',
      {},
      WAIT,
    );
    expect(within(details).getByText('客户来电更正联系电话')).toBeVisible();
    expect(within(details).getByText(zhCN.documentCorrections.fieldLabels.contactPhone)).toBeVisible();
    expect(within(details).getByText(/000-1111.*000-2222/u)).toBeVisible();
    const pageText = document.body.textContent ?? '';
    expect(pageText).not.toContain('salesOrders');
    expect(pageText).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu,
    );
    expect(pageText).not.toContain(internalUser);
    expect(within(panel).queryByText(zhCN.approvals.snapshot.docType)).not.toBeInTheDocument();
    expect(within(panel).queryByText(zhCN.approvals.snapshot.approvers)).not.toBeInTheDocument();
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


it('审批详情读不到时显示不在查看范围内的中文提示，不端出英文原句', async () => {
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
    await screen.findByText(zhCN.approvals.detail.outOfScope, {}, WAIT),
  ).toBeVisible();
  expect(screen.getByText(zhCN.approvals.detail.outOfScope)).toHaveTextContent(
    '不在你的查看范围内',
  );
  expect(screen.queryByText(/不存在/)).not.toBeInTheDocument();
  expect(document.body.textContent).not.toContain('The requested record was not found.');
});

it('从请购单详情打开审批单打不开时返回原单，不落我的申请', async () => {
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
  await renderAt(
    '/approvals/missing?from=purchaseRequests&fromId=pr-1',
    submitOnly,
    zhCN,
  );
  expect(
    await screen.findByText(zhCN.approvals.detail.outOfScope, {}, WAIT),
  ).toBeVisible();
  const back = screen.getByRole('button', { name: zhCN.approvals.detail.back });
  expect(back).toHaveAttribute('href', '/purchase-requests/pr-1');
  expect(back.getAttribute('href')).not.toBe('/approvals/mine');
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

/** R028-02：指派弹窗里的人员下拉也是「先输入、再搜索」，不再一打开就拉名单。 */
describe('R028-02 审批指派的人员搜索', () => {
  it('prompts before typing, searches with q and submits the chosen person', async () => {
    answer = (call) => {
      if (call.path === 'approvals/a1') {
        return { data: detail({ available: ['assign'] }) };
      }
      if (call.path === 'person-options') {
        return {
          items: [
            { userId: 'u-9', name: '审批丁', departmentId: null, departmentName: null },
          ],
          total: 1,
          page: 1,
          pageSize: 20,
        };
      }
      if (call.path === 'approvals/a1/assign') return { data: {} };
      return new Response(null, { status: 404 });
    };
    await renderAt('/approvals/a1', {
      unrestricted: false,
      permissions: [
        { resource: { type: 'composite', id: 'approval' }, actions: ['assign'] },
      ],
    });

    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'), WAIT);
    await userEvent.click(
      await within(panel).findByRole(
        'button',
        { name: enUS.approvals.actions.assign },
        WAIT,
      ),
    );

    const dialog = await screen.findByRole('dialog', {}, WAIT);
    // 打开下拉不算输入：只显示提示，一条人员请求都不发。浮层挂在 body 上，不在对话框节点里。
    await userEvent.click(
      within(dialog).getByRole('combobox', {
        name: enUS.approvals.assign.personLabel,
      }),
    );
    expect(
      await screen.findByText(enUS.approvals.assign.searchLabel, {}, WAIT),
    ).toBeVisible();
    expect(callsTo('person-options')).toHaveLength(0);

    await userEvent.type(
      await screen.findByPlaceholderText(
        enUS.approvals.assign.searchLabel,
        {},
        WAIT,
      ),
      '审批丁',
    );
    await userEvent.click(
      await screen.findByRole('option', { name: '审批丁' }, WAIT),
    );
    const personCalls = callsTo('person-options');
    expect(personCalls.length).toBeGreaterThan(0);
    expect(
      personCalls.every((call) => String(call.query?.q ?? '') !== ''),
    ).toBe(true);

    await userEvent.type(
      within(dialog).getByRole('textbox', {
        name: enUS.approvals.assign.reasonLabel,
      }),
      '临时接管',
    );
    const confirm = await within(dialog).findByTestId(
      'approval-assign-confirm',
      {},
      WAIT,
    );
    await waitFor(() => expect(confirm).toBeEnabled(), WAIT);
    await userEvent.click(confirm);
    await waitFor(
      () => expect(callsTo('approvals/a1/assign')).toHaveLength(1),
      WAIT,
    );
    expect(callsTo('approvals/a1/assign')[0]!.json).toEqual({
      toUserId: 'u-9',
      reason: '临时接管',
    });
  });
});
