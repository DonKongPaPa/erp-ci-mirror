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
import { resolveAppClientContributions } from '@nocobase/app-client/plugins';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import EmployeesPage from '../../client/pages/settings/employees/index.js';
import { pagePermissionTitles } from '../../client/pages/settings/page-permission-titles.js';
import { createApplicationRoutes } from '../../client/routes.js';
import enUS from '../../client/locales/en-US.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 用户反馈的三条：主表占满宽度、宽表在自己的容器里横向滚动、字典搬到独立子页。
 * 真实应用 hook 与授权容器，只把 HTTP 换成夹具。
 *
 * 「登记表要有这条」的断言不在这里：`tests/project/feature-registry.test.ts` 的
 * 「每条带页面授权的路由恰好一条页面行」已经覆盖它，而本测试在镜像里跑不到
 * `HANDOFF/tasks/feature-registry.json`（镜像不带 HANDOFF/）。
 */

let permissions: AuthorizationSnapshot;
const api = vi.fn((call: ApiCall): unknown => answer(call));
let answer: (call: ApiCall) => unknown;
const getSession = vi.fn(async () => ({ data: null }));

function employeeGrant(...actions: string[]): AuthorizationSnapshot {
  return {
    unrestricted: false,
    permissions: [{ resource: { type: 'composite', id: 'employees' }, actions }],
  };
}

function employeeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    userId: 'u-1',
    employeeNo: 'E000001',
    name: 'Ada Lin',
    username: 'adal',
    primaryDepartmentName: 'Assembly',
    positionName: 'Technician',
    gradeName: 'P3',
    status: 'active',
    hiredOn: '2026-11-01',
    ...overrides,
  };
}

/** jsdom 没有布局：桌面认 min-width，宽表才走表格分支而不是手机卡片。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

async function renderAt(route = '/settings/employees') {
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/settings/employees' element={<EmployeesPage />} />
      </Routes>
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  permissions = employeeGrant('view', 'manage');
  answer = (call) => {
    if (call.path === 'authorization/permissions') return { data: permissions };
    if (call.path === 'employees' && call.method === 'GET')
      return { data: [employeeRow()], meta: { page: 1, pageSize: 20, total: 1 } };
    if (call.path === 'positions') return { data: [] };
    if (call.path === 'job-grades') return { data: [] };
    return new Response(null, { status: 404 });
  };
  viewport(1280);
});

afterEach(() => vi.unstubAllGlobals());

describe('员工管理页布局重排', () => {
  it('宽表在自己的容器里横向滚动，不把页面撑宽', async () => {
    await renderAt();
    const list = await screen.findByTestId('employee-list');
    // 真的等到数据行铺出来，再对滚动容器下结论。
    await within(list).findByText('E000001');
    const scroller = list.querySelector('[data-slot="table-container"]');
    expect(scroller, '表格要有自己的横向滚动容器（前端规范第 12 条）').not.toBeNull();
    expect(scroller).toHaveClass('overflow-x-auto');
  });

  it('列值完整可读，不靠省略号挤在窄列里', async () => {
    await renderAt();
    const list = await screen.findByTestId('employee-list');
    const value = await within(list).findByText('E000001');
    const cell = value.closest('td');
    expect(cell, '列值落在表格单元格里而不是自造的 div').not.toBeNull();
    expect(value).not.toHaveClass('truncate');
  });

  it('字典搬离员工页，独立子页路由与登记齐全', async () => {
    await renderAt();
    await screen.findByText('E000001');
    // 先等到列表稳定，再断言「字典不在」；对着空容器断言不存在是真空的。
    expect(await screen.findByRole('searchbox', { name: enUS.employees.search })).toBeVisible();
    expect(screen.queryByRole('region', { name: enUS.employees.positions })).toBeNull();
    expect(screen.queryByRole('region', { name: enUS.employees.grades })).toBeNull();

    const built = resolveAppClientContributions([
      {
        packageName: '@nocobase/app-template-default',
        source: 'application',
        routes: createApplicationRoutes({}),
      },
    ]).routes;
    const flatten = (
      routes: readonly typeof built,
    ): typeof built => routes.flatMap((route) => [route, ...flatten(route.children ?? [])]);
    const route = flatten(built).find((item) => item.name === 'settingsEmployeeDictionaries');
    expect(route, '字典子页要登记为路由').toBeDefined();
    expect(route?.path).toBe('/settings/employees/dictionaries');
    expect(Object.hasOwn(pagePermissionTitles, 'settingsEmployeeDictionaries')).toBe(true);
  });
});
