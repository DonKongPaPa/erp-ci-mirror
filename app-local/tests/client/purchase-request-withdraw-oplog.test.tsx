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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ApprovalDetailPage from '../../client/pages/approvals/detail.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 本片 ⑥：审批人打开审批详情，操作记录页签里能看到撤回原因与修改后的前后值。
 * 真实页面 + 真实取数 hook，只把 HTTP 换成夹具；数据与人员全是编造的。
 */
const WAIT = { timeout: 15_000 };
const grants: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'approval' }, actions: ['submit'] },
  ],
};
const AT = '2026-12-01T08:00:00.000Z';

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const { pathname } = useLocation();
  return <span data-testid='location'>{pathname}</span>;
}

async function renderDetail() {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/approvals/:id' element={<ApprovalDetailPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/approvals/a1',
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

const detail = () => ({
  id: 'a1',
  status: 'submitted',
  currentRound: 2,
  lifecycleVersion: 1,
  workflowKey: 'purchase_request',
  collectionName: 'leaveRequests',
  dataKey: 'R-1',
  available: [],
  rounds: [],
  records: [],
});

const log = (overrides: Record<string, unknown>) => ({
  id: 'log',
  at: AT,
  actor: { actorId: 'u1', actorName: 'Sample Applicant' },
  docType: 'approval',
  docId: 'a1',
  docNo: null,
  action: 'update',
  changeSummary: null,
  reason: null,
  requestId: 'req-1',
  ...overrides,
});

const page = () => ({
  items: [
    log({
      id: 'withdraw',
      action: 'withdraw',
      reason: 'Wrong department, refilling',
      changeSummary: { changed: [{ field: 'status', before: 'submitted', after: 'draft' }] },
      at: '2026-12-01T08:00:00.000Z',
    }),
    log({
      id: 'edit',
      changeSummary: {
        changed: [
          { field: 'deptName', before: 'Production', after: 'Purchasing' },
          { field: 'requesterUserId', before: 'u1', after: 'u2' },
        ],
      },
      at: '2026-12-01T08:05:00.000Z',
    }),
    log({
      id: 'resubmit',
      changeSummary: { changed: [{ field: 'status', before: 'draft', after: 'submitted' }] },
      at: '2026-12-01T08:10:00.000Z',
    }),
  ],
  total: 3,
  page: 1,
  pageSize: 20,
});

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = (call) => {
    if (call.path === 'approvals/a1') return { data: detail() };
    if (call.path.startsWith('operation-logs/doc/approval/a1')) return page();
    return new Response(null, { status: 404 });
  };
});

describe('本片 ⑥ 审批详情里的撤回重填记录', () => {
  it('操作记录页签显示撤回原因与修改后的前后值', async () => {
    await renderDetail();
    const panel = await screen.findByTestId('approval-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'), WAIT);
    const tab = await within(panel).findByRole('tab', { name: enUS.operationLog.tab }, WAIT);
    await userEvent.click(tab);

    // 先等到折叠行真的渲染出来，再断言它的内容（不做真空断言）。
    expect(
      await within(panel).findByText('Wrong department, refilling', {}, WAIT),
    ).toBeVisible();
    expect(within(panel).getAllByText(enUS.operationLog.actions.withdraw).length)
      .toBeGreaterThan(0);
    expect(panel.textContent).toContain('Production → Purchasing');
    expect(panel.textContent).toContain('u1 → u2');
    expect(panel.textContent).not.toContain(enUS.operationLog.changed);
  });
});
