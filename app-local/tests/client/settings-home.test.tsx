import packageMetadata from '../../package.json' with { type: 'json' };
import { createAuthenticatedClientRenderer } from '../helpers/authenticated-client.js';
import { resolveAppClientContributions } from '@nocobase/app-client/plugins';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { expect, it } from 'vitest';
import { Breadcrumbs } from '../../client/components/breadcrumbs.js';
import SettingsHomePage from '../../client/pages/settings/settings-home.js';
import settingsRoutes from '../../client/pages/settings/routes.js';
import shellRoutes from '../../client/pages/settings/shell-routes.js';
import { RouteTreeProvider } from '../../client/routing/route-context.js';
import { useRouteNavigation } from '../../client/routing/route-navigation.js';

const T = 15_000;
const WAIT = { timeout: T };

const renderAuthenticatedClient = createAuthenticatedClientRenderer();

const { routes } = resolveAppClientContributions([
  {
    packageName: packageMetadata.name,
    source: 'application',
    routes: [shellRoutes, settingsRoutes],
  },
]);

function Shell({ children }: { children: ReactNode }) {
  const { denied, loading } = useRouteNavigation(routes);
  return (
    <RouteTreeProvider routes={routes} access={{ denied, loading }}>
      <Breadcrumbs denied={denied} />
      {children}
    </RouteTreeProvider>
  );
}

function Where() {
  return <output aria-label='Route'>{useLocation().pathname}</output>;
}

function mount(
  options: Parameters<typeof renderAuthenticatedClient>[1] = {},
  route = '/settings',
) {
  return renderAuthenticatedClient(
    <Shell>
      <Routes>
        <Route path='/settings' element={<SettingsHomePage />} />
        <Route path='*' element={<Where />} />
      </Routes>
    </Shell>,
    { route, ...options },
  );
}

it('groups the modules an administrator may open into categories of cards that open by keyboard', async () => {
  const user = userEvent.setup();
  await mount();
  const account = await screen.findByRole('region', {
    name: 'Accounts and permissions',
  });
  const cards = within(account).getAllByRole('link');
  expect(cards.map((card) => card.textContent)).toEqual([
    'UsersManage accounts, access and active sessions.',
    'DepartmentsMaintain the department tree, its members, the manager and the reporting line.',
    'EmployeesMaintain employee profiles, positions, job grades and reporting lines.',
    // #789：岗位与职级字典搬到独立子页后，账户与权限区多出这一张卡片。
    'Positions & gradesMaintain the position and job-grade dictionaries used by employee profiles.',
    'Permission managementSet what each role can open and do, and the data it can see.',
    'Application API keysIssue keys for service accounts used by external systems; a key acts as its service account, not as the person who issued it.',
  ]);
  expect(cards[0]).toHaveAttribute('href', '/main/settings/users');
  expect(cards[1]).toHaveAttribute('href', '/main/settings/departments');
  expect(cards[2]).toHaveAttribute('href', '/main/settings/employees');
  expect(cards[3]).toHaveAttribute('href', '/main/settings/employees/dictionaries');
  expect(cards[4]).toHaveAttribute('href', '/main/settings/roles');
  expect(cards[5]).toHaveAttribute('href', '/main/settings/api-keys');
  // 按可访问名断言需要的区都在；不再断言「恰好几个区」—— 新增设置分类不该制造假红。
  for (const name of [
    'Accounts and permissions',
    'Business configuration',
    'System',
  ] as const) {
    await screen.findByRole('region', { name }, WAIT);
  }
  // 真正的守门：当前角色可见的全部模块链接，跨区收集后逐条全等。
  const regions = screen.getAllByRole('region');
  expect(
    regions.flatMap((region) =>
      within(region).queryAllByRole('link').map((link) => link.getAttribute('href')),
    ),
  ).toEqual([
    '/main/settings/users',
    '/main/settings/departments',
    '/main/settings/employees',
    '/main/settings/employees/dictionaries',
    '/main/settings/roles',
    '/main/settings/api-keys',
    '/main/settings/sales-flow-stages',
    '/main/settings/reminder-days',
    '/main/settings/notification-rules',
    '/main/settings/precision',
    '/main/settings/doc-print-templates',
    '/main/settings/label-templates',
    '/main/settings/company-info',
    '/main/settings/download-center',
  ]);
  // #789：字典子页插在员工与角色之间，角色管理的下标从 3 变成 4。
  cards[4].focus();
  await user.keyboard('{Enter}');
  await waitFor(() =>
    expect(screen.getByRole('status', { name: 'Route' })).toHaveTextContent(
      '/settings/roles',
    ),
  );
});

it('shows a restricted viewer only what they may open, opening a tabbed module on its readable view', async () => {
  await mount({
    member: true,
    grants: [
      {
        resource: { type: 'settings', id: 'authorization.default-access' },
        actions: [{ action: 'read' }],
      },
    ],
  });
  await screen.findByRole('region', { name: 'Accounts and permissions' }, WAIT);
  // 守门是这个角色可见的全部模块清单，不是渲染了几个区壳 / 几张卡。
  expect(
    screen.getAllByRole('region').flatMap((region) =>
      within(region).queryAllByRole('link').map((link) => link.getAttribute('href')),
    ),
  ).toEqual(['/main/settings/default-access']);
});

it('explains when there is nothing to manage', async () => {
  await mount({ member: true, locale: 'zh-CN' });
  expect(await screen.findByText('暂时没有你可以管理的设置。')).toBeVisible();
  expect(screen.getByRole('heading', { name: '系统设置' })).toBeVisible();
});

it('links the System settings breadcrumb back to the home from a module view', async () => {
  await mount({}, '/settings/roles');
  const trail = await screen.findByRole('navigation', { name: 'Breadcrumb' });
  expect(
    await within(trail).findByRole('link', { name: 'System settings' }),
  ).toHaveAttribute('href', '/main/settings');
  expect(within(trail).getByText('Roles and permissions')).toBeVisible();
});
