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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import DownloadCenterPage from '../../client/pages/settings/download-center/index.js';
import NotificationRulesPage from '../../client/pages/settings/notification-rules/index.js';
import ReminderDaysPage from '../../client/pages/settings/reminder-days/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** RS-SET-025/026/030 的设置页：真实应用 hook + 路由，HTTP 换成夹具；数据全部编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
const notFound = () => new Response(null, { status: 404 });

function renderAt(route: string, element: ReactNode) {
  permissions = manager;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes><Route path={route} element={element} /></Routes>
    </AuthenticationProvider>,
    {
      route,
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

const calls = (path: string) =>
  api.mock.calls.map(([call]) => call).filter((call) => call.path === path);

describe('RS-SET-026 reminder settings page', () => {
  it('renders the five legacy defaults and PATCHes the edited value', async () => {
    api.mockClear();
    answer = (call) => {
      if (call.path === 'settings/reminder-days' && call.method === 'GET') {
        return { salesDelivery: 2, purchaseDelivery: 2, productionDelivery: 2, workOrder: 0, operation: 0 };
      }
      if (call.path === 'settings/reminder-days' && call.method === 'PATCH') {
        return { ...(call.json as object) };
      }
      return notFound();
    };
    renderAt('/reminder-days', <ReminderDaysPage />);
    const sales = await screen.findByRole('spinbutton', { name: enUS.reminderDays.salesDelivery }, WAIT);
    await waitFor(() => expect((sales as HTMLInputElement).value).toBe('2'), WAIT);
    expect((screen.getByRole('spinbutton', { name: enUS.reminderDays.operation }) as HTMLInputElement).value).toBe('0');
    // 三组新接上的天数要在设置页标注口径待确认，不能让用户以为口径已定。
    expect(screen.getByRole('note')).toHaveTextContent(enUS.reminderDays.pendingConfirmation);

    const user = userEvent.setup();
    await user.clear(sales);
    await user.type(sales, '5');
    await user.click(screen.getByRole('button', { name: enUS.reminderDays.save }));
    await waitFor(() => {
      const patch = calls('settings/reminder-days').find((call) => call.method === 'PATCH');
      expect(patch?.json).toMatchObject({ salesDelivery: 5, purchaseDelivery: 2, operation: 0 });
    }, WAIT);
  });
});

describe('RS-SET-025 notification rules page', () => {
  it('lists the three recipient kinds and creates a rule with the chosen recipient', async () => {
    api.mockClear();
    const rules = [
      { id: 'r1', docType: 'financeRequestDocs', trigger: 'submit', recipient: { type: 'approver' }, active: true },
      { id: 'r2', docType: 'purchaseRequests', trigger: 'approve', recipient: { type: 'role', key: 'finance' }, active: true },
      { id: 'r3', docType: 'documentCorrections', trigger: 'reject', recipient: { type: 'user', userId: 'u1' }, recipientName: 'Sample Person', active: true },
    ];
    answer = (call) => {
      if (call.path === 'authorization/permissionSets') {
        return { data: [{ key: 'finance', title: 'Finance' }] };
      }
      if (call.path === 'settings/notification-rules' && call.method === 'GET') {
        return { items: rules };
      }
      if (call.path === 'settings/notification-rules' && call.method === 'POST') {
        return { ...(call.json as object), id: 'r4', active: true };
      }
      if (call.path === 'settings/notification-rules/r1' && call.method === 'PATCH') {
        return { ...rules[0], active: false };
      }
      return notFound();
    };
    renderAt('/notification-rules', <NotificationRulesPage />);
    expect(await screen.findByText(enUS.notificationRules.docType.financeRequestDocs, {}, WAIT)).toBeVisible();
    expect(screen.getAllByText(enUS.notificationRules.recipient.approver).length).toBeGreaterThan(0);
    // 角色显示权限集标题，人员显示服务端补的当前姓名。
    expect(screen.getByText('Role: Finance')).toBeVisible();
    expect(screen.getByText('Person: Sample Person')).toBeVisible();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: enUS.notificationRules.create }));
    await waitFor(() => {
      const post = calls('settings/notification-rules').find((call) => call.method === 'POST');
      // 默认审批人：请求里不出现 recipient，保留旧口径。
      expect(post?.json).toEqual({ docType: 'financeRequestDocs', trigger: 'submit' });
    }, WAIT);

    // 改成指定角色后新建：请求带 recipient，新规则按角色显示。
    await user.click(screen.getByRole('combobox', { name: enUS.notificationRules.recipientLabel }));
    await user.click(await screen.findByRole('option', { name: enUS.notificationRules.recipient.role }, WAIT));
    await user.click(screen.getByRole('combobox', { name: enUS.notificationRules.roleLabel }));
    await user.click(await screen.findByRole('option', { name: 'Finance' }, WAIT));
    await user.click(screen.getByRole('button', { name: enUS.notificationRules.create }));
    await waitFor(() => {
      const posts = calls('settings/notification-rules').filter((call) => call.method === 'POST');
      expect(posts.at(-1)?.json).toEqual({
        docType: 'financeRequestDocs',
        trigger: 'submit',
        recipient: { type: 'role', key: 'finance' },
      });
    }, WAIT);

    await user.click(screen.getAllByRole('button', { name: enUS.notificationRules.deactivate })[0]!);
    await waitFor(() => {
      const patch = calls('settings/notification-rules/r1').find((call) => call.method === 'PATCH');
      expect(patch?.json).toEqual({ active: false });
    }, WAIT);
  });

  it('shows a person picker when the recipient is one person', async () => {
    api.mockClear();
    answer = (call) => {
      if (call.path === 'authorization/permissionSets') return { data: [] };
      if (call.path === 'settings/notification-rules') return { items: [] };
      if (call.path === 'person-options') {
        const q = String(call.query?.q ?? '').toLowerCase();
        const items = q === ''
          ? []
          : [{ userId: 'u1', name: 'Sample Person', departmentId: null, departmentName: null }];
        return { items, total: items.length, page: 1, pageSize: 20 };
      }
      return notFound();
    };
    renderAt('/notification-rules', <NotificationRulesPage />);
    expect(await screen.findByText(enUS.notificationRules.empty, {}, WAIT)).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole('combobox', { name: enUS.notificationRules.recipientLabel }));
    await user.click(await screen.findByRole('option', { name: enUS.notificationRules.recipient.user }, WAIT));
    const combo = await screen.findByRole(
      'combobox',
      { name: enUS.notificationRules.personLabel },
      WAIT,
    );
    // 未选人时不能提交。
    expect(screen.getByRole('button', { name: enUS.notificationRules.create })).toBeDisabled();
    // 服务端搜索：打开下拉不发请求，输入后才带 q 取人。
    const personCalls = (): { query?: Record<string, unknown> }[] =>
      api.mock.calls
        .map(([call]) => call as { path: string; query?: Record<string, unknown> })
        .filter((call) => call.path === 'person-options');
    await user.click(combo);
    expect(personCalls()).toHaveLength(0);
    await user.type(
      await screen.findByPlaceholderText(enUS.notificationRules.personSearch, {}, WAIT),
      'Sample',
    );
    await waitFor(() => expect(personCalls().at(-1)?.query?.q).toBe('Sample'), WAIT);
    await user.click(await screen.findByRole('option', { name: 'Sample Person' }, WAIT));
  });
});

describe('RS-SET-030 download center page', () => {
  it('lists export traces read from the existing report endpoint', async () => {
    api.mockClear();
    answer = (call) => {
      if (call.path === 'reports/export-traces') {
        return {
          items: [{
            id: 't1', userId: 'u1', reportKey: 'sales-summary', at: '2026-12-01T10:00:00.000Z',
            format: 'csv', filtersHash: 'h', rowCount: 12,
            user: { userId: 'u1', name: 'Sample User' },
          }],
          total: 1,
        };
      }
      return notFound();
    };
    renderAt('/download-center', <DownloadCenterPage />);
    // 现有导出只返回流、不落文件：页面必须先说清，再给回报表中心重新导出的入口。
    expect(await screen.findByText(enUS.downloadCenter.note, {}, WAIT)).toBeVisible();
    const table = await screen.findByRole('table', {}, WAIT);
    const row = await within(table).findByRole('row', { name: /sales-summary/, }, WAIT);
    expect(within(row).getByText('Sample User')).toBeVisible();
    expect(within(row).getByText('12')).toBeVisible();
    expect(within(row).getByRole('link', { name: enUS.downloadCenter.reexport }))
      .toHaveAttribute('href', '/reports?key=sales-summary');
    expect(calls('reports/export-traces')).toHaveLength(1);
  });
});
