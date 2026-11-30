import { realtimeClientToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import packageMetadata from '../../package.json' with { type: 'json' };
import locales from '../../client/locales/index.js';
import { TooltipProvider } from '../../client/components/ui/tooltip';
import InboxPage from '../../client/pages/inbox.tsx';

/** The wire format the server stores: template key + params, with a sender-locale render as fallback. */
const envelope = (
  key: string,
  params: Record<string, string>,
  text: string,
): string => `i18n1:${JSON.stringify({ key, params, text })}`;

const params = {
  workflowKey: 'finance_request',
  docType: 'payment_request',
  docNo: 'QK-20261130-0001',
  applicantName: 'Synthetic applicant',
};

const messages = [
  {
    id: 'm-i18n',
    deliveryId: 'd-i18n',
    notificationId: 'n-i18n',
    title: envelope(
      'approvalNotifications.submit.title',
      params,
      '请款申请待审批',
    ),
    body: envelope(
      'approvalNotifications.submit.body',
      params,
      'Synthetic applicant 提交的 请款单 QK-20261130-0001 等待你处理。',
    ),
    createdAt: '2026-11-30T08:00:00.000Z',
  },
];

const api = vi.fn(({ path }: ApiCall) => {
  if (path === 'notificationInApp/unreadCount') return { data: { count: 1 } };
  if (path === 'notificationInApp/messages')
    return { data: messages, meta: {} };
  return new Response(null, { status: 404 });
});

function renderInbox(locale: 'zh-CN' | 'en-US') {
  return renderWithApp(
    <AuthenticationProvider>
      <TooltipProvider>
        <InboxPage />
      </TooltipProvider>
    </AuthenticationProvider>,
    {
      route: '/inbox',
      locale,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: locales },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, {
          getSession: async () => ({
            data: { user: { id: 'user-1' }, session: { id: 'session-1' } },
          }),
        });
        const realtime = app.container.resolve(realtimeClientToken);
        vi.spyOn(realtime, 'watch').mockReturnValue({ close: vi.fn() });
        vi.spyOn(realtime, 'subscribe').mockReturnValue(vi.fn());
        vi.spyOn(realtime, 'onOpen').mockReturnValue(vi.fn());
      },
    },
  );
}

it('收件箱在中文界面把模板键渲染成中文标题与带单号摘要', async () => {
  await renderInbox('zh-CN');
  expect(
    await screen.findByRole('heading', { name: /请款申请待审批/u }),
  ).toBeInTheDocument();
  const summary = await screen.findByText(/请款单 QK-20261130-0001/u);
  expect(summary).toBeInTheDocument();
  expect(document.body.textContent).not.toContain('finance_request');
  expect(document.body.textContent).not.toContain('i18n1:');
});

it('收件箱在英文界面把同一条通知渲染成英文标题与带单号摘要', async () => {
  await renderInbox('en-US');
  expect(
    await screen.findByRole('heading', { name: /Payment request submitted for approval/u }),
  ).toBeInTheDocument();
  const summary = await screen.findByText(/Payment request QK-20261130-0001/u);
  expect(summary).toBeInTheDocument();
  expect(document.body.textContent).not.toContain('finance_request');
  expect(document.body.textContent).not.toContain('请款单');
});
