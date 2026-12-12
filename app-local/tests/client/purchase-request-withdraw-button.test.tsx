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
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PurchaseRequestDetailPage from '../../client/pages/purchase-requests/detail.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 本片前端：请购单详情的撤回入口，只有申请人在审批中看得到；撤回带原因，
 * 成功后重新读成草稿；操作记录里能看到带原因的撤回行。数据与人员全是编造的。
 */
const WAIT = { timeout: 15_000 };
const NOW = '2026-11-27T08:00:00.000Z';
const L = enUS.purchaseRequests;
const REASON = 'Wrong department, refilling';

const writer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'purchaseRequests' },
      actions: ['view', 'update', 'submit', 'void'],
    },
  ],
};

const rawRequest = (status: string) => ({
  id: 'r1',
  docNo: 'QG-20261127-0001',
  requestDate: '2026-11-27',
  status,
  department: { id: 'd1', name: 'Sample Planning Dept' },
  requester: { userId: 'u1', name: 'Sample Requester' },
  projectCode: null,
  projectLabel: null,
  customText1: null,
  customText2: null,
  description: 'Sample description',
  approvalId: 'a1',
  convertedOrderId: null,
  totalQty: 1,
  estimatedTotal: 5,
  createdAt: NOW,
  updatedAt: NOW,
  lines: [],
  files: [],
});

const withdrawLog = {
  id: 'log1',
  at: NOW,
  actor: { actorId: 'u1', actorName: 'Sample Requester' },
  docType: 'purchaseRequests',
  docId: 'r1',
  docNo: 'QG-20261127-0001',
  action: 'withdraw',
  changeSummary: { changed: [{ field: 'status', before: 'approving', after: 'draft' }] },
  reason: REASON,
  requestId: 'req-1',
};

let permissions: AuthorizationSnapshot;
let currentUserId: string;
let recordStatus: string;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const getSession = vi.fn(async () => ({
  data: { user: { id: currentUserId, name: 'Sample User' }, session: { id: 's1' } },
}));
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : handlers[`${call.method} ${call.path}`]?.(call) ?? new Response(null, { status: 404 }),
);

async function renderDetail() {
  permissions = writer;
  handlers = {
    'GET purchase-requests/r1': () => rawRequest(recordStatus),
    'GET operation-logs/doc/purchaseRequests/r1': () => ({
      items: recordStatus === 'approving' ? [] : [withdrawLog],
      total: recordStatus === 'approving' ? 0 : 1,
      page: 1,
      pageSize: 20,
    }),
    'POST purchase-requests/r1/withdraw': (call) => {
      const body = call.json as { reason?: string };
      expect(body?.reason).toBe(REASON);
      recordStatus = 'draft';
      return rawRequest('draft');
    },
  };
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/purchase-requests/:purchaseRequestId'
          element={<PurchaseRequestDetailPage />}
        />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/purchase-requests/r1',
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

async function waitForDetail(expectedStatus: string): Promise<void> {
  expect(await screen.findByText('QG-20261127-0001', {}, WAIT)).toBeVisible();
  expect(await screen.findByText(L.status[expectedStatus as 'approving' | 'draft'], {}, WAIT))
    .toBeVisible();
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  currentUserId = 'u1';
  recordStatus = 'approving';
});

describe('本片前端：请购单详情的撤回入口', () => {
  it('⑨ 审批中且是申请人时看到撤回按钮；非申请人看不到', async () => {
    const first = await renderDetail();
    await waitForDetail('approving');
    expect(
      await screen.findByRole('button', { name: L.actions.withdraw }, WAIT),
    ).toBeVisible();

    // 换成别人的会话重新进同一张单：按钮必须消失（后端 403 之外的前端体验层）。
    first.unmount();
    currentUserId = 'u2';
    await renderDetail();
    await waitForDetail('approving');
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: L.actions.withdraw }),
      ).not.toBeInTheDocument();
    }, WAIT);
  });

  it('⑨ 非审批中的单据不显示撤回按钮', async () => {
    recordStatus = 'draft';
    await renderDetail();
    await waitForDetail('draft');
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: L.actions.withdraw }),
      ).not.toBeInTheDocument();
    }, WAIT);
  });

  it('⑩ 点撤回、填原因后回到草稿并能编辑；⑩b 操作记录看到带原因的撤回行', async () => {
    const user = userEvent.setup();
    await renderDetail();
    await waitForDetail('approving');
    await user.click(screen.getByRole('button', { name: L.actions.withdraw }));

    const input = await screen.findByRole(
      'textbox',
      { name: enUS.withdrawReason.reasonLabel },
      WAIT,
    );
    await user.type(input, REASON);
    await user.click(await screen.findByTestId('void-reason-confirm', {}, WAIT));

    await waitFor(() => expect(recordStatus).toBe('draft'), WAIT);
    const calls = api.mock.calls.map(([call]) => call)
      .filter((call) => call.method === 'POST' && call.path === 'purchase-requests/r1/withdraw');
    expect(calls).toHaveLength(1);
    // 重新读之后改为草稿：状态条不能再是「审批期间不能修改」。
    await waitFor(() => expect(screen.getByText(L.statusBar.draft)).toBeVisible(), WAIT);
    await waitFor(() => {
      const edit =
        screen.queryByRole('link', { name: L.actions.edit }) ??
        screen.queryByRole('button', { name: L.actions.edit });
      expect(edit, '撤回后应重新出现编辑入口').toBeInTheDocument();
    }, WAIT);
    // 页面本来就有这张单的操作记录区，撤回行连同原因一起出现。
    expect(await screen.findByText(REASON, {}, WAIT)).toBeVisible();
  });
});
