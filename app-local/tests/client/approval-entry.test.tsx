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
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { ApprovalButton } from '../../client/components/approval-button.js';
import { TooltipProvider } from '../../client/components/ui/tooltip.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-086 第三批复刻（RS-HOM-012）：头部审批入口按 `approval.review` 显隐，
 * 待处理数用现有 `myTasks` 计数端点（countOnly）；计数拿不到只显示入口。
 */
const T = 15_000;
const WAIT = { timeout: T };
const reviewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'approval' }, actions: ['review'] },
  ],
};
const noReview: AuthorizationSnapshot = { unrestricted: false, permissions: [] };

let permissions: AuthorizationSnapshot;
let total = 3;
const calls: ApiCall[] = [];
const api = vi.fn((call: ApiCall) => {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'approvals/tasks') return { data: [], meta: { total } };
  return new Response(null, { status: 404 });
});

async function renderEntry(snapshot: AuthorizationSnapshot) {
  permissions = snapshot;
  calls.length = 0;
  return renderWithApp(
    <AuthenticationProvider>
      <TooltipProvider>
        <ApprovalButton />
      </TooltipProvider>
    </AuthenticationProvider>,
    {
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, {
          getSession: async () => ({
            data: { user: { id: 'u-approval' }, session: { id: 's-approval' } },
          }),
        });
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

beforeEach(() => {
  total = 3;
  calls.length = 0;
  api.mockClear();
});

it('shows the approval entry with the pending count from myTasks', async () => {
  await renderEntry(reviewer);
  const link = await screen.findByRole(
    'link',
    { name: enUS.dashboard.approvalPending.replace('{{count}}', '3') },
    WAIT,
  );
  expect(link).toHaveAttribute('href', '/approvals/tasks');
  expect(await screen.findByTestId('approval-entry-badge')).toHaveTextContent('3');
  const countCall = calls.find((call) => call.path === 'approvals/tasks');
  expect(countCall?.query?.countOnly).toBe('true');
});

it('hides the entry without approval.review and makes no approvals request', async () => {
  await renderEntry(noReview);
  await waitFor(
    () =>
      expect(
        calls.some((call) => call.path === 'authorization/permissions'),
      ).toBe(true),
    WAIT,
  );
  expect(screen.queryByTestId('approval-entry-button')).not.toBeInTheDocument();
  expect(calls.some((call) => call.path === 'approvals/tasks')).toBe(false);
});

it('shows the entry without a badge when nothing waits', async () => {
  total = 0;
  await renderEntry(reviewer);
  expect(
    await screen.findByRole('link', { name: enUS.dashboard.approvalEntry }, WAIT),
  ).toHaveAttribute('href', '/approvals/tasks');
  expect(screen.queryByTestId('approval-entry-badge')).not.toBeInTheDocument();
});
