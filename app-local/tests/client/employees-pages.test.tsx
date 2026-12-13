import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import {
  resolveAppClientContributions,
  type AppClientRegisteredRoute,
} from '@nocobase/app-client/plugins';
import { apiClientToken } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import {
  buildSettingsCatalog,
  routeKey,
} from '../../client/routing/route-navigation.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import EmployeesPage from '../../client/pages/settings/employees/index.js';
import EmployeeDictionariesPage from '../../client/pages/settings/employees/dictionaries.js';
import { employeeColumns } from '../../client/pages/settings/employees/columns.js';
import { EMPLOYEES_PAGE_ID } from '../../client/pages/settings/employees/page-id.js';
import { createApplicationRoutes } from '../../client/routes.js';
import enUS from '../../client/locales/en-US.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-011 员工管理页。真实的应用 hook 与授权容器，只把 HTTP 换成夹具：
 * `useCan` 走真实的 `GET authorization/permissions`，页面按授权决定看到什么、发什么请求。
 */

type Answer = unknown;
const WAIT = { timeout: 15_000 };

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => Answer;
const api = vi.fn((call: ApiCall) => answer(call));

function employeeGrant(...actions: string[]): AuthorizationSnapshot {
  return {
    unrestricted: false,
    permissions: [
      { resource: { type: 'composite', id: 'employees' }, actions },
    ],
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
    loginEnabled: true,
    hiredOn: '2026-11-01',
    secondaryDepartmentNames: ['Quality'],
    reportsToName: 'Grace Hopper',
    leftOn: null,
    ...overrides,
  };
}

function changeRow(kind: string, from: string | null, to: string | null) {
  return {
    kind,
    fromValue: from,
    toValue: to,
    occurredOn: '2026-11-02',
    note: null,
    actorName: 'Root',
    createdAt: '2026-11-02T08:00:00.000Z',
  };
}

function errorResponse(status: number, reason: string, metadata?: Record<string, unknown>): Response {
  return Response.json(
    {
      error: {
        message: reason,
        reason,
        domain: 'employees',
        ...(metadata ? { metadata } : {}),
      },
    },
    { status },
  );
}

const getSession = vi.fn(async () => ({ data: null }));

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

/** 字典维护搬到了独立子页：这两条用同一套夹具渲染新页面，行为断言不变。 */
async function renderDictionariesAt(route = '/settings/employees/dictionaries') {
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/settings/employees/dictionaries' element={<EmployeeDictionariesPage />} />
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

function answerList(rows: readonly Record<string, unknown>[]) {
  answer = (call) => {
    if (call.path === 'authorization/permissions') return { data: permissions };
    if (call.path === 'employees' && call.method === 'GET')
      return { data: rows, meta: { page: 1, pageSize: 20, total: rows.length } };
    if (call.path === 'positions') return { data: [] };
    if (call.path === 'job-grades') return { data: [] };
    return new Response(null, { status: 404 });
  };
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  permissions = employeeGrant('view', 'manage');
  answerList([employeeRow()]);
});

afterEach(() => vi.unstubAllGlobals());

/** jsdom 没有布局：按查询串回答断点，桌面认 min-width，手机认 max-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

/** 行操作入口：先开这一行的菜单，再点菜单项；测试只关心「点了哪个动作」。 */
async function clickRowAction(label: string): Promise<void> {
  const trigger = await screen.findByRole('button', {
    name: 'Actions for Ada Lin',
    expanded: false,
  });
  await userEvent.click(trigger);
  await userEvent.click(await screen.findByRole('menuitem', { name: label }));
}

async function openDetails(): Promise<HTMLElement> {
  await clickRowAction(enUS.employees.details);
  return await screen.findByRole('dialog', { name: enUS.employees.detailTitle });
}

describe('R-011 员工列表', () => {
  it('列出九列，没有邮箱一栏，默认只看在职', async () => {
    await renderAt();
    const noEmail = await screen.findByText('E000001');
    expect(noEmail).toBeInTheDocument();
    const table = screen.getByTestId('employee-list');
    expect(within(table).getByText('Ada Lin')).toBeInTheDocument();
    for (const header of [
      enUS.employees.columns.employeeNo,
      enUS.employees.columns.name,
      enUS.employees.columns.username,
      enUS.employees.columns.primaryDepartment,
      enUS.employees.columns.position,
      enUS.employees.columns.grade,
      enUS.employees.columns.status,
      enUS.employees.columns.login,
      enUS.employees.columns.hiredOn,
    ])
      expect(within(table).getByText(header)).toBeInTheDocument();
    expect(within(table).queryByText('Email')).toBeNull();
    expect(table).not.toHaveTextContent('@');
    expect(api.mock.calls.find(([call]) => call.path === 'employees')?.[0].query).toEqual(
      expect.objectContaining({ status: 'active' }),
    );
  });

  it('搜索发出 q 参数，切换含离职去掉 status 参数', async () => {
    await renderAt();
    await screen.findByText('E000001');
    await userEvent.type(screen.getByRole('searchbox', { name: enUS.employees.search }), 'Ada');
    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'employees', query: expect.objectContaining({ q: 'Ada' }) }),
      ),
    );
    await userEvent.click(screen.getByRole('radio', { name: enUS.employees.includeLeft }));
    await waitFor(() =>
      expect(api.mock.calls.filter(([call]) => call.path === 'employees').at(-1)?.[0].query).not.toHaveProperty('status'),
    );
  });

  it('无「查看员工」的人不显示任何列表请求与写按钮', async () => {
    permissions = employeeGrant();
    await renderAt();
    await screen.findByText(enUS.employees.noView);
    expect(screen.queryByRole('button', { name: enUS.employees.hire })).toBeNull();
    expect(api.mock.calls.map(([call]) => call.path)).not.toContain('employees');
  });

  it('RS-SET-002: 有导入页授权的人看到批量导入与模板下载；没有则不显示', async () => {
    permissions = {
      unrestricted: false,
      permissions: [
        { resource: { type: 'composite', id: 'employees' }, actions: ['view', 'manage'] },
        { resource: { type: 'page', id: 'imports' }, actions: ['access'] },
      ],
    };
    await renderAt();
    const importLink = await screen.findByRole(
      'button',
      { name: enUS.employees.batchImport },
      WAIT,
    );
    expect(importLink).toHaveAttribute('href', '/settings/imports?kind=staff');
    const template = screen.getByRole('button', { name: enUS.employees.downloadTemplate });
    expect(template).toHaveAttribute('download', 'staff.csv');
    expect(template.getAttribute('href') ?? '').toContain('import-samples/staff.csv');
  });

  it('RS-SET-002: 没有导入页授权的人看不到批量导入入口', async () => {
    permissions = employeeGrant('view', 'manage');
    await renderAt();
    await screen.findByText('E000001');
    expect(
      screen.queryByRole('button', { name: enUS.employees.batchImport }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: enUS.employees.downloadTemplate }),
    ).not.toBeInTheDocument();
  });

  it('没有页面授权的人看不到导航入口，页面 access 也判为拒绝', async () => {
    const built = resolveAppClientContributions([
      {
        packageName: '@nocobase/app-template-default',
        source: 'application',
        routes: createApplicationRoutes({}),
      },
    ]).routes;
    const flatten = (
      routes: readonly AppClientRegisteredRoute[],
    ): AppClientRegisteredRoute[] =>
      routes.flatMap((route) => [route, ...flatten(route.children ?? [])]);
    const entry = flatten(built).find((route) => route.name === 'settingsEmployees');
    expect(entry).toBeDefined();
    expect(entry?.authz).toEqual({
      resource: { type: 'page', id: EMPLOYEES_PAGE_ID },
      action: 'access',
    });
    const moduleNames = (denied: ReadonlySet<string>): string[] =>
      buildSettingsCatalog(built, denied).flatMap((category) =>
        category.modules.map((module) => module.route.name),
      );
    // 正向守卫：入口本来在导航里；负向：页面授权被拒时它真的消失。
    expect(moduleNames(new Set())).toContain('settingsEmployees');
    expect(moduleNames(new Set([routeKey(entry!)]))).not.toContain(
      'settingsEmployees',
    );

    // 直接访问：路由守卫查的是同一条页面 access 授权；快照里没有它时 useCan 必须判拒。
    const seen: boolean[] = [];
    const denied = { current: undefined as boolean | undefined };
    function PageAccessProbe(): ReactElement {
      const can = useCan({
        resource: { type: 'page', id: EMPLOYEES_PAGE_ID },
        action: 'access',
      }).can;
      seen.push(can);
      return <span>{can ? 'allowed' : 'denied'}</span>;
    }
    permissions = employeeGrant('view', 'manage');
    await renderWithApp(
      <AuthenticationProvider>
        <PageAccessProbe />
      </AuthenticationProvider>,
      {
        route: '/settings/employees',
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
    expect(await screen.findByText('denied')).toBeVisible();
    expect(seen.at(-1)).toBe(false);
    denied.current = seen.at(-1);
    expect(denied.current).toBe(false);
  });

  it('只有 view、没有 manage 时看不到写按钮，也不发任何写端点', async () => {
    permissions = employeeGrant('view');
    await renderAt();
    await screen.findByText('E000001');
    for (const name of [enUS.employees.hire, enUS.employees.link, enUS.employees.deactivate])
      expect(screen.queryByRole('button', { name })).toBeNull();
    // 写动作收进了行菜单：打开菜单后逐项确认它们真的不在，而不是把「按钮查不到」当成通过。
    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Ada Lin', expanded: false }),
    );
    expect(await screen.findByRole('menuitem', { name: enUS.employees.details })).toBeVisible();
    for (const name of [enUS.employees.transfer, enUS.employees.leave, enUS.employees.rehire])
      expect(screen.queryByRole('menuitem', { name })).toBeNull();
    const writes = api.mock.calls.filter(
      ([call]) => call.method !== 'GET',
    );
    expect(writes).toEqual([]);
  });
});

describe('R-011 加片：不登录系统的员工', () => {
  it('列表的「登录」列显示可登录与不登录', async () => {
    answerList([
      employeeRow(),
      employeeRow({
        userId: 'u-2',
        employeeNo: 'E000002',
        name: 'Bo Chen',
        username: 'boc',
        loginEnabled: false,
      }),
    ]);
    await renderAt();
    const table = await screen.findByTestId('employee-list');
    expect(await within(table).findByText(enUS.employees.columns.login)).toBeVisible();
    expect(within(table).getByText(enUS.employees.loginEnabled)).toBeVisible();
    expect(within(table).getByText(enUS.employees.loginDisabled)).toBeVisible();
  });

  it('新建员工表单的「登录系统」开关默认开，关掉时给出说明', async () => {
    await renderAt();
    await screen.findByRole('button', { name: enUS.employees.hire });
    await userEvent.click(screen.getByRole('button', { name: enUS.employees.hire }));
    const dialog = await screen.findByRole('dialog', { name: enUS.employees.hireTitle });
    const toggle = await within(dialog).findByRole(
      'switch',
      { name: enUS.employees.form.loginEnabled },
      WAIT,
    );
    expect(toggle).toBeChecked();
    expect(
      within(dialog).queryByText(enUS.employees.form.loginDisabledHint),
    ).not.toBeInTheDocument();

    await userEvent.click(toggle);

    expect(toggle).not.toBeChecked();
    expect(
      await within(dialog).findByText(enUS.employees.form.loginDisabledHint),
    ).toBeVisible();
  });

  it('默认带登录的入职请求不带 loginEnabled；关掉开关只发 loginEnabled: false', async () => {
    const posts: ApiCall[] = [];
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'POST') {
        posts.push(call);
        return { data: employeeRow() };
      }
      if (call.path === 'employees' && call.method === 'GET')
        return { data: [employeeRow()], meta: { total: 1 } };
      if (call.path === 'positions') return { data: [] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByRole('button', { name: enUS.employees.hire });

    const fillHire = async (nameText: string) => {
      const dialog = await screen.findByRole('dialog', { name: enUS.employees.hireTitle });
      await userEvent.type(
        within(dialog).getByRole('textbox', { name: enUS.employees.form.name }),
        nameText,
      );
      fireEvent.change(within(dialog).getByLabelText(enUS.employees.form.hiredOn), {
        target: { value: '2026-12-13' },
      });
      return dialog;
    };

    await userEvent.click(screen.getByRole('button', { name: enUS.employees.hire }));
    await fillHire('Default Login');
    await userEvent.click(
      within(await screen.findByRole('dialog', { name: enUS.employees.hireTitle })).getByRole(
        'button',
        { name: enUS.employees.form.submit },
      ),
    );
    await waitFor(() => expect(posts).toHaveLength(1), WAIT);
    expect(posts[0]?.json).not.toHaveProperty('loginEnabled');
    await waitFor(
      () =>
        expect(
          screen.queryByRole('dialog', { name: enUS.employees.hireTitle }),
        ).not.toBeInTheDocument(),
      WAIT,
    );

    await userEvent.click(await screen.findByRole('button', { name: enUS.employees.hire }));
    const second = await fillHire('No Login');
    await userEvent.click(
      within(second).getByRole('switch', { name: enUS.employees.form.loginEnabled }),
    );
    await userEvent.click(
      within(second).getByRole('button', { name: enUS.employees.form.submit }),
    );
    await waitFor(() => expect(posts).toHaveLength(2), WAIT);
    expect(posts[1]?.json).toEqual(
      expect.objectContaining({ name: 'No Login', loginEnabled: false }),
    );
  });

  it('详情显示登录状态', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET')
        return { data: [employeeRow({ loginEnabled: false })], meta: { total: 1 } };
      if (call.path === 'employees/u-1' && call.method === 'GET')
        return { data: employeeRow({ loginEnabled: false }) };
      if (call.path === 'employees/u-1/changes') return { data: [] };
      if (call.path === 'positions') return { data: [] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByText('E000001');
    const dialog = await openDetails();
    expect(await within(dialog).findByText(enUS.employees.columns.login)).toBeVisible();
    expect(within(dialog).getByText(enUS.employees.loginDisabled)).toBeVisible();
  });
});

describe('R-011 详情与变动记录', () => {
  it('详情回兼职部门、上级姓名、离职日期与变动记录，不回邮箱', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET') return { data: [employeeRow()], meta: { total: 1 } };
      if (call.path === 'employees/u-1' && call.method === 'GET') return { data: employeeRow() };
      if (call.path === 'employees/u-1/changes')
        return {
          data: [
            changeRow('hired', null, 'E000001'),
            changeRow('position', 'Technician', 'Technician II'),
          ],
        };
      if (call.path === 'positions') return { data: [] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByText('E000001');
    const dialog = await openDetails();
    expect(await within(dialog).findByText('Quality')).toBeVisible();
    expect(await within(dialog).findByText('Grace Hopper')).toBeVisible();
    expect(await within(dialog).findByText('Technician II')).toBeVisible();
    expect(dialog).not.toHaveTextContent('@');
  });

  it('变动记录里岗位显示标题，拿不到标题时退回代码', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET') return { data: [employeeRow()], meta: { total: 1 } };
      if (call.path === 'employees/u-1') return { data: employeeRow() };
      if (call.path === 'employees/u-1/changes')
        return {
          data: [
            changeRow('position', null, 'PC11AQE52R'),
            changeRow('position', 'OLDCODE', 'NEWCODE'),
          ],
        };
      if (call.path === 'positions')
        return { data: [{ id: 'PC11AQE52R', title: 'Senior Technician', active: true, sortOrder: 1 }] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByText('E000001');
    const dialog = await openDetails();
    const history = await within(dialog).findByRole('region', { name: enUS.employees.changes });
    expect(await within(history).findByText('Senior Technician')).toBeVisible();
    expect(within(history).queryByText('PC11AQE52R')).toBeNull();
    expect(await within(history).findByText('OLDCODE')).toBeVisible();
    expect(await within(history).findByText('NEWCODE')).toBeVisible();
  });
});

describe('R-011 详情里的兼职部门', () => {
  it('多个兼职部门按界面语言连接，英文界面不出现顿号', async () => {
    const departments = ['Quality', 'Assembly'];
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET')
        return { data: [employeeRow({ secondaryDepartmentNames: departments })], meta: { total: 1 } };
      if (call.path === 'employees/u-1' && call.method === 'GET')
        return { data: employeeRow({ secondaryDepartmentNames: departments }) };
      if (call.path === 'employees/u-1/changes') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByText('E000001');
    const dialog = await openDetails();
    expect(await within(dialog).findByText('Quality and Assembly')).toBeVisible();
    expect(dialog).not.toHaveTextContent('、');
  });
});

describe('R-011 入职与被拒', () => {
  it('桌面入职对话框：焦点落在第一个必填文本框', async () => {
    viewport(1024);
    await renderAt();
    await screen.findByRole('button', { name: enUS.employees.hire });
    await userEvent.click(screen.getByRole('button', { name: enUS.employees.hire }));
    const dialog = await screen.findByRole('dialog', { name: enUS.employees.hireTitle });
    const name = await within(dialog).findByRole('textbox', { name: enUS.employees.form.name }, WAIT);
    await waitFor(
      () => expect(name, '桌面要标出被自动聚焦的首个必填文本框').toHaveAttribute('data-autofocus'),
      WAIT,
    );
    await waitFor(() => expect(document.activeElement).toBe(name), WAIT);
  });

  it('手机入职对话框：不自动聚焦，避免键盘挡住正文', async () => {
    viewport(375);
    await renderAt();
    await screen.findByRole('button', { name: enUS.employees.hire });
    await userEvent.click(screen.getByRole('button', { name: enUS.employees.hire }));
    const dialog = await screen.findByRole('dialog', { name: enUS.employees.hireTitle });
    const name = await within(dialog).findByRole('textbox', { name: enUS.employees.form.name }, WAIT);
    await waitFor(() => expect(dialog).toBeVisible(), WAIT);
    // jsdom 里 Radix 自己也会聚焦首个可聚焦项；区分「我们的自动聚焦」只看标记。
    expect(name, '手机不标自动聚焦').not.toHaveAttribute('data-autofocus');
  });

  it('调岗对话框以岗位单选按钮组开头，没有文本框就不聚焦', async () => {
    viewport(1024);
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET')
        return { data: [employeeRow()], meta: { total: 1 } };
      if (call.path === 'positions')
        return { data: [{ id: 'p1', title: 'Technician', active: true }] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByText('E000001');
    await clickRowAction(enUS.employees.transfer);
    const dialog = await screen.findByRole('dialog', { name: enUS.employees.transferTitle });
    const group = await within(dialog).findByRole('group', { name: enUS.employees.columns.position }, WAIT);
    expect(within(group).getAllByRole('button').length).toBeGreaterThan(0);
    expect(dialog.querySelector('input')).toBeNull();
  });

  it('入职成功发出 POST 并刷新列表', async () => {
    let post: ApiCall | undefined;
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'POST') {
        post = call;
        return { data: employeeRow({ employeeNo: 'E000002', name: 'New Hire' }) };
      }
      if (call.path === 'employees' && call.method === 'GET')
        return { data: [employeeRow({ employeeNo: 'E000002', name: 'New Hire' })], meta: { total: 1 } };
      if (call.path === 'positions') return { data: [] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByRole('button', { name: enUS.employees.hire });
    await userEvent.click(screen.getByRole('button', { name: enUS.employees.hire }));
    const dialog = await screen.findByRole('dialog', { name: enUS.employees.hireTitle });
    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.employees.form.name }), 'New Hire');
    fireEvent.change(within(dialog).getByLabelText(enUS.employees.form.hiredOn), { target: { value: '2026-11-20' } });
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.employees.form.submit }));

    await waitFor(() => expect(post).toBeDefined(), { timeout: 15_000 });
    expect(post?.json).toEqual(
      expect.objectContaining({ name: 'New Hire', hiredOn: '2026-11-20' }),
    );
    expect(await screen.findByText('New Hire')).toBeInTheDocument();
  });

  it('409 PROFILE_EXISTS 映射成看得懂的一句话', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET') return { data: [employeeRow()], meta: { total: 1 } };
      if (call.path === 'employees' && call.method === 'POST') return errorResponse(409, 'PROFILE_EXISTS');
      if (call.path === 'positions') return { data: [] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByText('E000001');
    await userEvent.click(screen.getByRole('button', { name: enUS.employees.hire }));
    const dialog = await screen.findByRole('dialog', { name: enUS.employees.hireTitle });
    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.employees.form.name }), 'Dup');
    fireEvent.change(within(dialog).getByLabelText(enUS.employees.form.hiredOn), { target: { value: '2026-11-20' } });
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.employees.form.submit }));

    expect(await screen.findByText(enUS.employees.errors.profileExists)).toBeVisible();
  });
});

describe('R-011 调岗、离职、复聘', () => {
  it('调岗发出 PATCH，带岗位 id', async () => {
    let patch: ApiCall | undefined;
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET') return { data: [employeeRow()], meta: { total: 1 } };
      if (call.path === 'employees/u-1' && call.method === 'PATCH') {
        patch = call;
        return { data: employeeRow({ positionName: 'Technician II' }) };
      }
      if (call.path === 'positions')
        return { data: [{ id: 'p2', title: 'Technician II', active: true, sortOrder: 2 }] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByText('E000001');
    await clickRowAction(enUS.employees.transfer);
    const dialog = await screen.findByRole('dialog', { name: enUS.employees.transferTitle });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Technician II' }));
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.employees.form.save }));

    await waitFor(() => expect(patch).toBeDefined(), { timeout: 15_000 });
    expect(patch?.json).toEqual({ positionId: 'p2' });
  });

  it('调岗对话框只列在用岗位，停用岗位不出现在选项里', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET') return { data: [employeeRow()], meta: { total: 1 } };
      if (call.path === 'positions')
        return { data: [
          { id: 'p-active', title: 'Active Position', active: true, sortOrder: 1 },
          { id: 'p-closed', title: 'Closed Position', active: false, sortOrder: 2 },
        ] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByText('E000001');
    await clickRowAction(enUS.employees.transfer);
    const dialog = await screen.findByRole('dialog', { name: enUS.employees.transferTitle });
    const group = await within(dialog).findByRole('group', { name: enUS.employees.columns.position });
    // 真的等到在用岗位按钮出现再断言「停用岗位不在」，避免对着空容器下结论。
    expect(await within(group).findByRole('button', { name: 'Active Position' })).toBeVisible();
    expect(within(group).queryByRole('button', { name: 'Closed Position' })).toBeNull();
  });

  it('离职被多条理由拦住时分行显示', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET') return { data: [employeeRow()], meta: { total: 1 } };
      if (call.path === 'employees/u-1/leave')
        return errorResponse(409, 'OFFBOARD_REJECTED', { reason: '先更换部门负责人；先改派在职下属' });
      if (call.path === 'positions') return { data: [] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByText('E000001');
    await clickRowAction(enUS.employees.leave);
    const dialog = await screen.findByRole('dialog', { name: enUS.employees.leaveTitle });
    fireEvent.change(within(dialog).getByLabelText(enUS.employees.form.leftOn), { target: { value: '2026-11-25' } });
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.employees.form.confirm }));

    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(within(alert).getByText('先更换部门负责人')).toBeVisible());
    expect(within(alert).getByText('先改派在职下属')).toBeVisible();
  });

  it('复聘发出 POST 并保留工号', async () => {
    let post: ApiCall | undefined;
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET')
        return { data: [employeeRow({ status: 'left', leftOn: '2026-11-20' })], meta: { total: 1 } };
      if (call.path === 'employees/u-1/rehire') {
        post = call;
        return { data: employeeRow() };
      }
      if (call.path === 'positions') return { data: [] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    await screen.findByText('E000001');
    await clickRowAction(enUS.employees.rehire);
    const dialog = await screen.findByRole('dialog', { name: enUS.employees.rehireTitle });
    fireEvent.change(within(dialog).getByLabelText(enUS.employees.form.hiredOn), { target: { value: '2026-11-26' } });
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.employees.form.confirm }));

    await waitFor(() => expect(post).toBeDefined(), { timeout: 15_000 });
    expect(post?.json).toEqual(expect.objectContaining({ hiredOn: '2026-11-26' }));
  });
});

describe('R-011 字典', () => {
  it('停用岗位后这一行还在，带停用标记，不是删除', async () => {
    let patch: ApiCall | undefined;
    let active = true;
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET') return { data: [employeeRow()], meta: { total: 1 } };
      if (call.path === 'positions' && call.method === 'GET')
        return { data: [{ id: 'p1', title: 'Technician', active, sortOrder: 1 }] };
      if (call.path === 'positions/p1' && call.method === 'PATCH') {
        patch = call;
        active = false;
        return { data: { id: 'p1', title: 'Technician', active: false, sortOrder: 1 } };
      }
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderDictionariesAt();
    const dictionary = await screen.findByRole('region', { name: enUS.employees.positions });
    await within(dictionary).findByText('Technician');
    await userEvent.click(within(dictionary).getByRole('button', { name: enUS.employees.deactivate }));

    await waitFor(() => expect(patch).toBeDefined(), { timeout: 15_000 });
    expect(patch?.json).toEqual({ active: false });
    expect(within(dictionary).getByText('Technician')).toBeInTheDocument();
    expect(within(dictionary).getByText(enUS.employees.inactive)).toBeInTheDocument();
  });

  it('停用还有在职员工的岗位被 409 挡住，原因可读', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET') return { data: [employeeRow()], meta: { total: 1 } };
      if (call.path === 'positions' && call.method === 'GET')
        return { data: [{ id: 'p1', title: 'Technician', active: true, sortOrder: 1 }] };
      if (call.path === 'positions/p1' && call.method === 'PATCH') return errorResponse(409, 'POSITION_IN_USE');
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderDictionariesAt();
    const dictionary = await screen.findByRole('region', { name: enUS.employees.positions });
    await within(dictionary).findByText('Technician');
    await userEvent.click(within(dictionary).getByRole('button', { name: enUS.employees.deactivate }));

    expect(await screen.findByText(enUS.employees.errors.positionInUse)).toBeVisible();
  });

  it('独立子页两个页签分别打开岗位与职级字典', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'positions')
        return { data: [{ id: 'p1', title: 'Technician', active: true, sortOrder: 1 }] };
      if (call.path === 'job-grades')
        return { data: [{ id: 'g1', title: 'P3', active: true, rank: 3 }] };
      return new Response(null, { status: 404 });
    };
    await renderDictionariesAt();
    expect(await screen.findByRole('region', { name: enUS.employees.positions })).toBeVisible();
    expect(screen.queryByRole('region', { name: enUS.employees.grades })).toBeNull();

    await userEvent.click(screen.getByRole('tab', { name: enUS.employees.grades }));
    expect(await screen.findByRole('region', { name: enUS.employees.grades })).toBeVisible();
    expect(within(screen.getByRole('region', { name: enUS.employees.grades })).getByText('P3')).toBeVisible();
    expect(screen.queryByRole('region', { name: enUS.employees.positions })).toBeNull();
  });
});

describe('R-011 稳定性', () => {
  it('加载态给出加载指示与表头，数据到达后铺出行', async () => {
    const gate = Promise.withResolvers<unknown>();
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET') return gate.promise;
      if (call.path === 'positions') return { data: [] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    const list = await screen.findByTestId('employee-list');
    // 真的等到加载指示出现，再对表头下结论；对着空容器断言等于没测。
    await waitFor(() => expect(list.querySelector('[data-slot="loading"]')).not.toBeNull());
    expect(within(list).getAllByRole('columnheader')).toHaveLength(10);

    await act(async () => gate.resolve({ data: [employeeRow()], meta: { total: 1 } }));

    const cell = await within(list).findByText('Ada Lin');
    expect(cell).toBeVisible();
    expect(list.querySelector('[data-slot="loading"]'), '数据到了就收掉加载指示').toBeNull();
  });

  it('加载态与数据态共用同一张表，列顺序不跳', async () => {
    const gate = Promise.withResolvers<unknown>();
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'employees' && call.method === 'GET') return gate.promise;
      if (call.path === 'positions') return { data: [] };
      if (call.path === 'job-grades') return { data: [] };
      return new Response(null, { status: 404 });
    };
    await renderAt();
    const list = await screen.findByTestId('employee-list');
    await waitFor(() => expect(list.querySelector('[data-slot="loading"]')).not.toBeNull());
    const table = list.querySelector('table');
    expect(table, '加载时就把标准表格挂上，不换容器').not.toBeNull();
    const before = within(list).getAllByRole('columnheader').map((node) => node.textContent);

    await act(async () => gate.resolve({ data: [employeeRow()], meta: { total: 1 } }));

    await within(list).findByText('Ada Lin');
    expect(within(list).getAllByRole('columnheader').map((node) => node.textContent)).toEqual(before);
    expect(list.querySelector('table')).toBe(table);
  });

  it('列定义是模块级的稳定引用，不随渲染新建', () => {
    const seen: unknown[] = [];
    const view = renderHook(() => {
      seen.push(employeeColumns());
      return null;
    });
    view.rerender();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0]);
    expect(seen[0]!.map((column) => column.id)).not.toContain('email');
  });

  it('每个数据单元格与表头按顺序一一对应，列值完整可读', async () => {
    await renderAt();
    await screen.findByText('E000001');
    const table = screen.getByTestId('employee-list');
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map((node) => node.textContent)).toEqual([
      enUS.employees.columns.employeeNo,
      enUS.employees.columns.name,
      enUS.employees.columns.username,
      enUS.employees.columns.primaryDepartment,
      enUS.employees.columns.position,
      enUS.employees.columns.grade,
      enUS.employees.columns.status,
      enUS.employees.columns.login,
      enUS.employees.columns.hiredOn,
      enUS.employees.actions,
    ]);
    const row = within(table).getAllByRole('row')[1]!;
    const cells = within(row).getAllByRole('cell');
    expect(cells).toHaveLength(headers.length);
    const expected = [
      'E000001', 'Ada Lin', 'adal', 'Assembly', 'Technician', 'P3',
      enUS.employees.active, enUS.employees.loginEnabled, '2026-11-01',
    ];
    expect(cells.slice(0, -1).map((node) => node.textContent)).toEqual(expected);
    cells.slice(0, -1).forEach((cell, index) => {
      const value = cell.firstElementChild as HTMLElement;
      expect(value, `第 ${index + 1} 列不截断成省略号`).not.toHaveClass('truncate');
      expect(value, `第 ${index + 1} 列完整值挂在 title`).toHaveAttribute('title', expected[index]);
    });
  });

  it('末列是行操作，宽表靠自己的容器横向滚动而不是压缩列', async () => {
    await renderAt();
    await screen.findByText('E000001');
    const table = screen.getByTestId('employee-list');
    const scroller = table.querySelector('[data-slot="table-container"]');
    expect(scroller, '宽表在自己的容器里滚动，不给页面加横向滚动条').toHaveClass('overflow-x-auto');
    const row = within(table).getAllByRole('row')[1]!;
    const cells = within(row).getAllByRole('cell');
    const actions = cells.at(-1)!;
    expect(within(actions).getByTestId('employee-actions')).toBeVisible();
    expect(within(actions).getByRole('button', { name: 'Actions for Ada Lin' })).toBeVisible();
  });
});
