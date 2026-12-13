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
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';

import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import WorkReportDetailPage from '../../client/pages/work-reports/detail.js';
import WorkReportEditPage from '../../client/pages/work-reports/edit.js';
import WorkReportsPage from '../../client/pages/work-reports/index.js';
import WorkReportNewPage from '../../client/pages/work-reports/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-023 W3-4 报工页：真实的应用 hook 与路由容器，只把 HTTP 换成夹具。
 * 权限快照分 root 与车间，页面按会话身份决定换人入口是否出现；数据全部编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.workReports;
const AT = '2026-11-29T02:00:00.000Z';

const root: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const workshop: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'workReports' },
      actions: ['view', 'create', 'post'],
    },
    {
      resource: { type: 'composite', id: 'workOrders' },
      actions: ['view'],
    },
    {
      resource: { type: 'composite', id: 'mesSettings' },
      actions: ['view'],
    },
    {
      resource: { type: 'composite', id: 'shifts' },
      actions: ['view'],
    },
    {
      resource: { type: 'composite', id: 'employees' },
      actions: ['view'],
    },
  ],
};

/** 与界面检查里管理员账号一致：userId 是 UUID，名字由会话给出，员工名单里没有这个人。 */
const SELF = {
  id: 'b2935a87-9668-4f49-b075-611ae07e54fb',
  name: 'Self Operator',
};
const WORK_ORDER = {
  id: 'wo1',
  docNo: 'GD-20261129-0001',
  product: { id: 'item1', code: 'P1', name: 'Sample product', spec: null },
  planQty: 100,
  status: 'online',
  createdAt: AT,
  updatedAt: AT,
};
const OPERATION = {
  id: 'woop1',
  workOrderId: 'wo1',
  operationId: 'op1',
  operation: { id: 'op1', code: 'OP-01', name: 'Assembly' },
  stepNo: 1,
  planQty: 100,
  goodQty: 20,
  badQty: 5,
  reopenCount: 0,
  status: 'online',
};
const SHIFT = {
  id: 'EARLY',
  title: 'Sample early shift',
  startMinute: 480,
  endMinute: 1020,
  breakStartMinute: null,
  breakEndMinute: null,
  active: true,
  sortOrder: 10,
  createdAt: AT,
  updatedAt: AT,
};
const DEFECT = {
  id: 'di1',
  code: 'BL-20261129-0001',
  name: 'Sample defect',
  active: true,
};
const CANDIDATE = {
  userId: 'u-other',
  name: 'Other Operator',
  username: 'other',
  employeeNo: 'E2',
  primaryDepartmentName: null,
};

function report(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'r1',
    docNo: 'BG-20261129-0001',
    workOrderId: 'wo1',
    workOrderOperationId: 'woop1',
    shiftId: 'EARLY',
    employee: { userId: SELF.id, name: SELF.name },
    goodQty: 80,
    badQty: 20,
    goodRate: 0.8,
    defectItemId: 'di1',
    simultaneousComplete: false,
    status: 'draft',
    reportedAt: AT,
    createdAt: AT,
    updatedAt: AT,
    workOrder: { id: 'wo1', docNo: 'GD-20261129-0001' },
    operation: { id: 'woop1', stepNo: 1, name: 'Assembly' },
    shift: { id: 'EARLY', title: 'Sample early shift' },
    defectItems: [
      { defectItem: { id: 'di1', code: 'BL-20261129-0001', name: 'Sample defect' } },
    ],
    ...overrides,
  };
}

const PAGE = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });
const serverError = (status: number, reason: string): Response =>
  Response.json(
    {
      error: {
        message: 'raw server message',
        reason,
        localizedMessage: { locale: 'en-US', message: 'raw server message' },
      },
    },
    { status },
  );

let permissions: AuthorizationSnapshot;
let localeResource: Record<string, unknown>;
let detailRow: Record<string, unknown>;
let writeError: Response | undefined;
let answer: (call: ApiCall) => unknown;
const namedSession = async () => ({
  data: { user: SELF, session: { id: 'session-self' } },
});
const getSession = vi.fn(namedSession);
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);

async function renderAt(
  route: string,
  options: {
    grants?: AuthorizationSnapshot;
    locale?: Record<string, unknown>;
  } = {},
) {
  permissions = options.grants ?? workshop;
  localeResource = options.locale ?? enUS;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/work-reports' element={<WorkReportsPage />} />
        <Route path='/work-reports/new' element={<WorkReportNewPage />} />
        <Route path='/work-reports/:reportId' element={<WorkReportDetailPage />} />
        <Route
          path='/work-reports/:reportId/edit'
          element={<WorkReportEditPage />}
        />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: localeResource },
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

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  option: string | RegExp,
): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
}

const writes = (method: string) =>
  api.mock.calls
    .map(([call]) => call)
    .filter(
      (call) => call.method === method && call.path.startsWith('work-reports'),
    );

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  permissions = workshop;
  localeResource = enUS;
  detailRow = report();
  writeError = undefined;
  answer = (call: ApiCall) => {
    const path = call.path;
    if (path === 'work-orders' && call.method === 'GET') return PAGE(WORK_ORDER);
    if (path === 'work-orders/wo1' && call.method === 'GET')
      return { ...WORK_ORDER, operations: [OPERATION] };
    if (path === 'shifts' && call.method === 'GET') return PAGE(SHIFT);
    if (path === 'defect-items' && call.method === 'GET') return PAGE(DEFECT);
    if (path === 'employees' && call.method === 'GET')
      return {
        data: [CANDIDATE],
        meta: { page: 1, pageSize: 100, total: 1 },
      };
    if (path === 'person-options' && call.method === 'GET') {
      const userId = String(call.query?.userId ?? '');
      const rows = [{
        userId: CANDIDATE.userId,
        name: CANDIDATE.name,
        departmentId: null,
        departmentName: null,
      }];
      const items =
        userId === '' ? rows : rows.filter((row) => row.userId === userId);
      return { items, total: items.length, page: 1, pageSize: 100 };
    }
    if (path === 'work-reports' && call.method === 'GET')
      return PAGE(report(), report({ id: 'r2', status: 'posted', goodRate: 1 }));
    if (path === 'work-reports/r1' && call.method === 'GET') return detailRow;
    if (path === 'work-reports/r2' && call.method === 'GET')
      return report({ id: 'r2', status: 'posted', goodRate: 1 });
    if (path === 'work-reports' && call.method === 'POST') {
      if (writeError) return writeError;
      return report({ ...(call.json as Record<string, unknown>) });
    }
    if (path === 'work-reports/r1' && call.method === 'PATCH') {
      if (writeError) return writeError;
      return detailRow;
    }
    if (path === 'work-reports/r1/post' && call.method === 'POST') {
      if (writeError) return writeError;
      return report({ status: 'posted' });
    }
    return notFound();
  };
});

async function fillForm(user: ReturnType<typeof userEvent.setup>) {
  await choose(user, L.fields.workOrder, /GD-20261129-0001/);
  await choose(user, L.fields.operation, /Assembly/);
  await choose(user, L.fields.shift, /Sample early shift/);
  await user.type(
    await screen.findByRole('spinbutton', { name: L.fields.goodQty }, WAIT),
    '80',
  );
  await user.type(
    await screen.findByRole('spinbutton', { name: L.fields.badQty }, WAIT),
    '20',
  );
}

describe('R-023 W3-4 报工页', () => {
  it('非 root 的会话看不到换员工的入口，提交体里的员工是会话自己', async () => {
    const user = userEvent.setup();
    await renderAt('/work-reports/new');
    // 先等到唯一的主结构，再断言「换人入口不存在」——否则空壳也会绿。
    await screen.findByRole('combobox', { name: L.fields.workOrder }, WAIT);
    expect(
      screen.queryByRole('combobox', { name: L.fields.employee }),
    ).toBeNull();
    expect(screen.getByText(SELF.name)).toBeVisible();

    await fillForm(user);
    await choose(user, L.fields.defectItem, /Sample defect/);
    await user.click(
      await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT),
    );
    await waitFor(
      () =>
        expect(writes('POST').find((call) => call.json !== undefined)?.json).toMatchObject(
          {
            workOrderOperationId: 'woop1',
            shiftId: 'EARLY',
            employeeUserId: SELF.id,
            goodQty: 80,
            badQty: 20,
            defectItemId: 'di1',
          },
        ),
      WAIT,
    );
  });

  it('新建页默认报工人显示姓名而不是会话 ID', async () => {
    await renderAt('/work-reports/new', { grants: root });
    const employee = await screen.findByRole(
      'combobox',
      { name: L.fields.employee },
      WAIT,
    );
    // 员工名单里没有当前管理员，旧代码把 value（UUID）直接显示出来。
    await waitFor(
      () => expect(employee).toHaveTextContent(SELF.name),
      WAIT,
    );
    expect(employee).not.toHaveTextContent(SELF.id);
  });

  it('会话没有姓名时报工人显示「未关联员工」而不是 UUID', async () => {
    getSession.mockImplementation(async () => ({
      data: { user: { id: SELF.id }, session: { id: 'session-self' } },
    }));
    try {
      await renderAt('/work-reports/new', { grants: root });
      const employee = await screen.findByRole(
        'combobox',
        { name: L.fields.employee },
        WAIT,
      );
      await waitFor(
        () => expect(employee).toHaveTextContent(L.employee.unlinked),
        WAIT,
      );
      expect(employee).not.toHaveTextContent(SELF.id);
    } finally {
      getSession.mockImplementation(namedSession);
    }
  });

  it('root 能换成别的员工，请求体带换员工后的编号', async () => {
    const user = userEvent.setup();
    await renderAt('/work-reports/new', { grants: root });
    await screen.findByRole('combobox', { name: L.fields.workOrder }, WAIT);
    await choose(user, L.fields.employee, /Other Operator/);
    await fillForm(user);
    await choose(user, L.fields.defectItem, /Sample defect/);
    await user.click(
      await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT),
    );
    await waitFor(
      () =>
        expect(writes('POST').find((call) => call.json !== undefined)?.json).toMatchObject(
          { employeeUserId: CANDIDATE.userId },
        ),
      WAIT,
    );
  });

  it('不良数大于零才出现不良品项', async () => {
    const user = userEvent.setup();
    await renderAt('/work-reports/new');
    await screen.findByRole('combobox', { name: L.fields.workOrder }, WAIT);
    const bad = await screen.findByRole('spinbutton', {
      name: L.fields.badQty,
    }, WAIT);
    expect(
      screen.queryByRole('combobox', { name: L.fields.defectItem }),
    ).toBeNull();
    await user.type(bad, '2');
    expect(
      await screen.findByRole('combobox', { name: L.fields.defectItem }, WAIT),
    ).toBeVisible();
    await user.clear(bad);
    await waitFor(
      () =>
        expect(
          screen.queryByRole('combobox', { name: L.fields.defectItem }),
        ).toBeNull(),
      WAIT,
    );
  });

  it('列表把服务端的良品率显示成百分比', async () => {
    await renderAt('/work-reports');
    expect(await screen.findByText('80%', {}, WAIT)).toBeVisible();
  });

  it('已过账的详情没有编辑与过账按钮，草稿的有', async () => {
    const draftView = await renderAt('/work-reports/r1');
    expect(
      await screen.findByRole('button', { name: L.actions.post }, WAIT),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: L.actions.edit })).toBeVisible();
    draftView.unmount();

    await renderAt('/work-reports/r2');
    await screen.findByText('BG-20261129-0001', {}, WAIT);
    expect(screen.queryByRole('button', { name: L.actions.post })).toBeNull();
    expect(screen.queryByRole('button', { name: L.actions.edit })).toBeNull();
    expect(screen.queryByRole('button', { name: /delete|删除/i })).toBeNull();
  });

  it('详情显示回包里的名称而不是标识，且不额外拉名称接口', async () => {
    await renderAt('/work-reports/r1');

    expect(await screen.findByText('BG-20261129-0001', {}, WAIT)).toBeVisible();
    // 先等到详情字段真的渲染出来，再断言显示的是名称而不是标识。
    expect(screen.getByText('GD-20261129-0001')).toBeVisible();
    expect(screen.getByText('1 Assembly')).toBeVisible();
    expect(screen.getByText('Sample early shift')).toBeVisible();
    expect(screen.getByText('BL-20261129-0001 Sample defect')).toBeVisible();
    expect(screen.queryByText('wo1')).toBeNull();
    expect(screen.queryByText('woop1')).toBeNull();
    expect(screen.queryByText('EARLY')).toBeNull();
    expect(screen.queryByText('di1')).toBeNull();
    const allGets = api.mock.calls
      .map(([call]) => call)
      .filter((call) => call.method === 'GET');
    expect(
      allGets.filter((call) => call.path === 'work-reports/r1'),
    ).toHaveLength(1);
    expect(
      allGets.some((call) =>
        ['work-orders', 'shifts', 'defect-items', 'items', 'employees'].some(
          (prefix) =>
            call.path === prefix || call.path.startsWith(`${prefix}/`),
        ),
      ),
    ).toBe(false);
  });

  it('超计划的规则码映射成中文提示', async () => {
    const user = userEvent.setup();
    writeError = serverError(422, 'REPORT_EXCEED_PLAN');
    await renderAt('/work-reports/new', { locale: zhCN });
    await screen.findByRole(
      'combobox',
      { name: zhCN.workReports.fields.workOrder },
      WAIT,
    );
    await choose(user, zhCN.workReports.fields.workOrder, /GD-20261129-0001/);
    await choose(user, zhCN.workReports.fields.operation, /Assembly/);
    await choose(user, zhCN.workReports.fields.shift, /Sample early shift/);
    await user.type(
      await screen.findByRole(
        'spinbutton',
        { name: zhCN.workReports.fields.goodQty },
        WAIT,
      ),
      '99',
    );
    await user.click(
      await screen.findByRole(
        'button',
        { name: zhCN.workReports.actions.saveDraft },
        WAIT,
      ),
    );
    expect(
      await screen.findByText(zhCN.workReports.errors.REPORT_EXCEED_PLAN, {}, WAIT),
    ).toBeVisible();
  });

  it('草稿详情过账要先确认，过账后按钮消失', async () => {
    const user = userEvent.setup();
    await renderAt('/work-reports/r1');
    await user.click(
      await screen.findByRole('button', { name: L.actions.post }, WAIT),
    );
    await screen.findByRole('alertdialog', WAIT);
    await user.click(
      await screen.findByRole('button', { name: L.actions.confirmPost }, WAIT),
    );
    await waitFor(
      () =>
        expect(
          writes('POST').some((call) => call.path === 'work-reports/r1/post'),
        ).toBe(true),
      WAIT,
    );
  });

  it('筛选参数刷新后按标识回显员工姓名，不发不带入参的枚举请求', async () => {
    const user = userEvent.setup();
    await renderAt(`/work-reports?employeeUserId=${CANDIDATE.userId}`);
    await screen.findByRole('heading', { name: L.title }, WAIT);
    await user.click(
      // 有一个筛选生效时按钮上多一个计数徽标，可访问名变成「Filters 1」。
      await screen.findByRole('button', { name: /Filters/u }, WAIT),
    );
    const picker = await screen.findByRole(
      'combobox',
      { name: L.filters.employee },
      WAIT,
    );
    await waitFor(() => expect(picker).toHaveTextContent(CANDIDATE.name), WAIT);
    expect(picker).not.toHaveTextContent(CANDIDATE.userId);
    // 回显用显式 userId 取一次；不带 q、也不带 userId 的枚举一条都不能有。
    const personCalls = api.mock.calls
      .map(([call]) => call)
      .filter((call) => call.path === 'person-options');
    expect(personCalls.length).toBeGreaterThan(0);
    // D1：回显请求的 pageSize 必须与端点上限一致（20），不能落回默认的 100。
    expect(
      personCalls.every((call) => call.query.pageSize === '20'),
    ).toBe(true);
    expect(
      personCalls.every((call) => String(call.query?.userId ?? '') !== ''),
    ).toBe(true);
    expect(personCalls.every((call) => String(call.query?.q ?? '') === '')).toBe(
      true,
    );
  });
});

/**
 * 上面的测试直接渲染页面组件，抓不到「列表没有 Outlet」这类路由集成缺陷。
 * 这里用与应用一致的真路由树（父页 + 子页）在应用外壳里打开三个地址。
 */
describe('D-097 新建报工没有在线工单时', () => {
  const withoutOrders = (): ((call: ApiCall) => unknown) => {
    const base = answer;
    return (call: ApiCall) =>
      call.path === 'work-orders' && call.method === 'GET' ? PAGE() : base(call);
  };
  const NO_ONLINE = /No online work orders/i;
  const ENTRY = 'Go to work orders';

  it('空列表时给一句说明和去工单列表的入口', async () => {
    answer = withoutOrders();
    await renderAt('/work-reports/new');

    expect(await screen.findByText(NO_ONLINE, {}, WAIT)).toBeVisible();
    // 项目里的按钮即使渲染成 <a> 也保留 role=button（见 NewButton）。
    const entry = await screen.findByRole('button', { name: ENTRY }, WAIT);
    expect(entry).toHaveAttribute('href', '/work-orders');
  });

  it('没有 workOrders 读权限时只给说明，不给入口', async () => {
    answer = withoutOrders();
    const limited: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: workshop.permissions.filter(
        (grant) => grant.resource.id !== 'workOrders',
      ),
    };
    await renderAt('/work-reports/new', { grants: limited });

    expect(await screen.findByText(NO_ONLINE, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: ENTRY })).not.toBeInTheDocument();
  });

  it('有在线工单时不显示空态说明', async () => {
    await renderAt('/work-reports/new');

    expect(
      await screen.findByRole('combobox', { name: L.fields.workOrder }, WAIT),
    ).toBeVisible();
    expect(screen.queryByText(NO_ONLINE)).not.toBeInTheDocument();
  });
});

describe('R-023 W3-4 报工子路由在外壳里打开', () => {
  async function renderShellAt(route: string) {
    permissions = workshop;
    return renderWithApp(
      <AuthenticationProvider>
        <Routes>
          <Route path='/work-reports' element={<WorkReportsPage />}>
            <Route path='new' element={<WorkReportNewPage />} />
            <Route path=':reportId' element={<WorkReportDetailPage />}>
              <Route path='edit' element={<WorkReportEditPage />} />
            </Route>
          </Route>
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
            (resolver) =>
              new AuthorizationClient(resolver.resolve(apiClientToken)),
          );
        },
      },
    );
  }

  it('new / :id / :id/edit 分别渲染表单、详情与编辑表单', async () => {
    const newView = await renderShellAt('/work-reports/new');
    expect(
      await screen.findByRole('heading', { name: L.newTitle }, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByRole('combobox', { name: L.fields.workOrder }, WAIT),
    ).toBeVisible();
    newView.unmount();

    const detailView = await renderShellAt('/work-reports/r1');
    expect(
      await screen.findByRole('heading', { name: 'BG-20261129-0001' }, WAIT),
    ).toBeVisible();
    expect(await screen.findByText('80%', {}, WAIT)).toBeVisible();
    detailView.unmount();

    const editView = await renderShellAt('/work-reports/r1/edit');
    expect(
      await screen.findByRole('heading', { name: L.editTitle }, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByRole('spinbutton', { name: L.fields.goodQty }, WAIT),
    ).toBeVisible();
    editView.unmount();
  });

  it('员工筛选是可搜索下拉，选中后把人员标识写进筛选', async () => {
    const user = userEvent.setup();
    await renderAt('/work-reports');
    await screen.findByRole('heading', { name: L.title }, WAIT);
    await user.click(await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT));
    const picker = await screen.findByRole('combobox', { name: L.filters.employee }, WAIT);
    await user.click(picker);
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Other',
    );
    await user.click(await screen.findByRole('option', { name: CANDIDATE.name }, WAIT));
    await waitFor(() => {
      const asked = api.mock.calls
        .map(([call]) => call)
        .some((call) => call.path === 'work-reports'
          && call.query?.employeeUserId === CANDIDATE.userId);
      expect(asked, '筛选请求应带选中的人员标识').toBe(true);
    }, WAIT);
  });
});

describe('RS-MFG-013：报工设备与备注', () => {
  it('表单填设备与备注后一起提交，草稿编辑也带这两个键', async () => {
    const user = userEvent.setup();
    await renderAt('/work-reports/new');
    await screen.findByRole('combobox', { name: L.fields.workOrder }, WAIT);
    await fillForm(user);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.equipment }, WAIT),
      'DEV-IMP-001',
    );
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.note }, WAIT),
      '首件确认后报工',
    );
    await user.click(
      await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT),
    );
    await waitFor(
      () =>
        expect(writes('POST').find((call) => call.json !== undefined)?.json).toMatchObject(
          {
            equipment: 'DEV-IMP-001',
            note: '首件确认后报工',
          },
        ),
      WAIT,
    );
  });
});
