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
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ApprovalTasksPage from '../../client/pages/approvals/tasks.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * SIMU-F09 复核：审批列表的 q 现在优先取顶层地址栏，不再只认页签作用域的 params。
 * 夹具把 params 固定成另一个 q，断言请求用的是地址栏的 q。
 */
vi.mock('../../client/hooks/use-list-location.js', async (original) => {
  const actual = await original<
    typeof import('../../client/hooks/use-list-location.js')
  >();
  return {
    ...actual,
    useListLocation: () => {
      const live = actual.useListLocation();
      return {
        ...live,
        params: new URLSearchParams('q=SCOPED&scope=pending'),
        active: true,
      };
    },
  };
});

const permissions: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'approval' },
      actions: ['submit', 'review'],
    },
  ],
};
const notFound = () => new Response(null, { status: 404 });
const api = vi.fn((call: ApiCall) => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.method !== 'GET') return notFound();
  if (call.path === 'approvals/tasks')
    return {
      data: [
        {
          id: 't1',
          approvalId: 'a1',
          nodeKey: 'TOP-Q',
          status: 'pending',
          seq: 1,
          dueAt: null,
        },
      ],
      meta: { total: 1 },
    };
  return notFound();
});
const getSession = vi.fn(async () => ({ data: null }));

describe('SIMU-F09 审批列表的 q 来源', () => {
  it('顶层地址栏的 q 优先于页签作用域 params 的 q', async () => {
    await renderWithApp(
      <AuthenticationProvider>
        <Routes>
          <Route path='/approvals/tasks' element={<ApprovalTasksPage />} />
        </Routes>
      </AuthenticationProvider>,
      {
        route: '/approvals/tasks?q=TOP',
        namespace: packageMetadata.name,
        namespaces: { [packageMetadata.name]: enUS },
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

    expect(
      await screen.findByText('TOP-Q', {}, { timeout: 15_000 }),
    ).toBeVisible();
    const call = api.mock.calls
      .map(([request]) => request)
      .find(
        (request) =>
          request.method === 'GET' && request.path === 'approvals/tasks',
      );
    expect(call?.query?.q).toBe('TOP');
    expect(call?.query?.q).not.toBe('SCOPED');
  });
});
