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
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_TIME_ZONE } from '../../client/config/app.js';
import enUS from '../../client/locales/en-US.js';
import MesDefectItemsEditPage from '../../client/pages/mes/defect-items/edit.js';
import MesDefectItemsNewPage from '../../client/pages/mes/defect-items/new.js';
import MesDefectItemsPage from '../../client/pages/mes/defect-items/index.js';
import MesOperationsEditPage from '../../client/pages/mes/operations/edit.js';
import MesOperationsNewPage from '../../client/pages/mes/operations/new.js';
import MesOperationsPage from '../../client/pages/mes/operations/index.js';
import MesOperationPricesNewPage from '../../client/pages/mes/operation-prices/new.js';
import MesOperationPricesPage from '../../client/pages/mes/operation-prices/index.js';
import MesProcessRoutesEditPage from '../../client/pages/mes/process-routes/edit.js';
import MesProcessRoutesNewPage from '../../client/pages/mes/process-routes/new.js';
import MesProcessRoutesPage from '../../client/pages/mes/process-routes/index.js';
import MesProcessRouteStepsPage from '../../client/pages/mes/process-routes/steps.js';
import MesReportRulesEditPage from '../../client/pages/mes/report-rules/edit.js';
import MesReportRulesPage from '../../client/pages/mes/report-rules/index.js';
import MesWorkCentersEditPage from '../../client/pages/mes/work-centers/edit.js';
import MesWorkCentersNewPage from '../../client/pages/mes/work-centers/new.js';
import MesWorkCentersPage from '../../client/pages/mes/work-centers/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/** R-023 W3-1 六个设置页：页面测试只换掉 HTTP，权限与路由都是真的；数据一律编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.mesSettings;
const AT = '2026-11-28T10:30:00.000Z';
/**
 * 新建时间的期望文本：与实现同一组 Intl 选项、同一固定时区独立算出。
 * 不拿 formatDateTime 的返回值当期望，也不跟测试机器的本地时区走。
 */
const formattedAt = (locale: string): string =>
  new Intl.DateTimeFormat(locale, {
    timeZone: APP_TIME_ZONE,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(AT));

const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const grant = (actions: readonly string[]): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'mesSettings' },
      actions: [...actions],
    },
  ],
});
const reader = grant(['view']);
const priceReader = grant(['priceView']);
const denied: AuthorizationSnapshot = { unrestricted: false, permissions: [] };

const PAGE = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });

const WORK_CENTER = {
  id: 'wc1',
  code: 'WC-01',
  name: 'Sample work center',
  managerUserId: 'u1',
  workerCount: 12,
  active: true,
  createdBy: { userId: 'u9', name: 'Sample creator' },
  createdAt: AT,
  updatedAt: AT,
};
const OPERATION = {
  id: 'op1',
  code: 'OP-01',
  name: 'Sample operation',
  defaultWorkCenterId: 'wc1',
  sortOrder: 2,
  unitHourlyCapacity: 2.5,
  equipmentRequired: true,
  handoverConfirm: false,
  inspectionFree: true,
  autoComplete: false,
  currentReportLimit: '3',
  previousReportLimit: '2',
  displayStatus: 'active',
  active: true,
  createdBy: { userId: 'u9', name: 'Sample creator' },
  createdAt: AT,
  updatedAt: AT,
};
const ROUTE_ROW = {
  id: 'pr1',
  docNo: 'GY-20261128-0001',
  name: 'Sample process route',
  productId: 'item1',
  active: true,
  createdBy: { userId: 'u9', name: 'Sample creator' },
  stepCount: 2,
  createdAt: AT,
  updatedAt: AT,
};
const DEFECT = {
  id: 'di1',
  code: 'BL-20261128-0001',
  name: 'Sample defect item',
  active: true,
  createdAt: AT,
};
const RULES = [
  { id: 'r1', code: 'scanReportLimit', value: 'unrestricted', updatedAt: AT },
  { id: 'r2', code: 'reportOrderLimit', value: 'none', updatedAt: AT },
  { id: 'r3', code: 'miniProgramPriceDisplay', value: 'hidden', updatedAt: AT },
  { id: 'r4', code: 'autoReport', value: 'no', updatedAt: AT },
];
const PRICE = {
  id: 'p1',
  itemId: 'item1',
  operationId: 'op1',
  item: {
    id: 'item1', code: 'M001', name: 'Sample material',
    spec: null, unitCode: 'KG',
  },
  operation: { id: 'op1', code: 'OP-01', name: 'Sample operation' },
  unitPrice: 12.34,
  note: 'Sample price note',
  updatedAt: AT,
};

let permissions: AuthorizationSnapshot;
let rows: Readonly<Record<string, readonly unknown[]>>;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
let answer: (call: ApiCall) => unknown = notFound;
/** 写请求单独记一份，测试只挑自己要看的那个端点。 */
const calls = (): ApiCall[] => api.mock.calls.map(([call]) => call);

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/mes/work-centers' element={<MesWorkCentersPage />}>
          <Route path='new' element={<MesWorkCentersNewPage />} />
          <Route path=':entryId/edit' element={<MesWorkCentersEditPage />} />
        </Route>
        <Route path='/mes/operations' element={<MesOperationsPage />}>
          <Route path='new' element={<MesOperationsNewPage />} />
          <Route path=':entryId/edit' element={<MesOperationsEditPage />} />
        </Route>
        <Route path='/mes/process-routes' element={<MesProcessRoutesPage />}>
          <Route path='new' element={<MesProcessRoutesNewPage />} />
          <Route path=':entryId/edit' element={<MesProcessRoutesEditPage />} />
          <Route path=':routeId/steps' element={<MesProcessRouteStepsPage />} />
        </Route>
        <Route path='/mes/defect-items' element={<MesDefectItemsPage />}>
          <Route path='new' element={<MesDefectItemsNewPage />} />
          <Route path=':entryId/edit' element={<MesDefectItemsEditPage />} />
        </Route>
        <Route path='/mes/report-rules' element={<MesReportRulesPage />}>
          <Route path=':code/edit' element={<MesReportRulesEditPage />} />
        </Route>
        <Route
          path='/mes/operation-prices'
          element={<MesOperationPricesPage />}
        >
          <Route path='new' element={<MesOperationPricesNewPage />} />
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  rows = {
    'work-centers': [WORK_CENTER],
    'person-options': [{ userId: 'u1', name: 'Sample Manager', departmentId: null, departmentName: null }],
    'items/options': [{ id: 'item-9', code: 'P-0001', name: 'Sample product', spec: null, unit: 'piece' }],
    operations: [OPERATION],
    'process-routes': [ROUTE_ROW],
    'defect-items': [DEFECT],
    'report-rules': RULES,
    'operation-prices': [PRICE],
  };
  answer = (call) => {
    if (call.method === 'GET' && call.path in rows)
      return PAGE(...rows[call.path]!);
    if (call.method === 'GET' && call.path === 'process-routes/pr1/steps')
      return PAGE({
        id: 's1',
        routeId: 'pr1',
        operationId: 'op1',
        stepNo: 1,
        note: 'Sample step',
      });
    if (
      (call.method === 'POST' || call.method === 'PATCH') &&
      call.path in rows
    )
      return { ...(rows[call.path]![0] as object), ...call.json };
    return notFound();
  };
});

interface CrudCase {
  readonly title: string;
  readonly endpoint: string;
  readonly path: string;
  readonly name: string;
  readonly rowName: string;
  readonly newTitle: string;
  readonly copyKey:
    'workCenters' | 'operations' | 'processRoutes' | 'defectItems';
  readonly fill: (user: ReturnType<typeof userEvent.setup>) => Promise<void>;
  readonly body: Record<string, unknown>;
}

const crudCases: readonly CrudCase[] = [
  {
    title: 'work centers',
    endpoint: 'work-centers',
    path: '/mes/work-centers',
    name: 'Sample work center',
    rowName: 'Sample work center',
    newTitle: L.workCenters.form.newTitle,
    copyKey: 'workCenters',
    fill: async (user) => {
      await user.type(
        await screen.findByRole('textbox', { name: L.fields.code }, WAIT),
        'WC-09',
      );
      await user.type(
        screen.getByRole('textbox', { name: L.fields.name }),
        'Sample new center',
      );
      await user.type(
        screen.getByRole('spinbutton', { name: L.fields.workerCount }),
        '8',
      );
    },
    body: { code: 'WC-09', name: 'Sample new center', workerCount: 8 },
  },
  {
    title: 'operations',
    endpoint: 'operations',
    path: '/mes/operations',
    name: 'Sample operation',
    rowName: 'Sample operation',
    newTitle: L.operations.form.newTitle,
    copyKey: 'operations',
    fill: async (user) => {
      await user.type(
        await screen.findByRole('textbox', { name: L.fields.code }, WAIT),
        'OP-09',
      );
      await user.type(
        screen.getByRole('textbox', { name: L.fields.name }),
        'Sample new operation',
      );
      await user.type(
        screen.getByRole('spinbutton', { name: L.fields.sortOrder }),
        '5',
      );
      await user.click(
        screen.getByRole('switch', { name: L.fields.equipmentRequired }),
      );
    },
    body: {
      code: 'OP-09',
      name: 'Sample new operation',
      sortOrder: 5,
      equipmentRequired: true,
    },
  },
  {
    title: 'process routes',
    endpoint: 'process-routes',
    path: '/mes/process-routes',
    name: 'Sample process route',
    rowName: 'Sample process route',
    newTitle: L.processRoutes.form.newTitle,
    copyKey: 'processRoutes',
    fill: async (user) => {
      await user.type(
        await screen.findByRole('textbox', { name: L.fields.name }, WAIT),
        'Sample new route',
      );
      await user.click(
        await screen.findByRole('combobox', { name: L.fields.productId }, WAIT),
      );
      await user.click(
        await screen.findByRole('option', { name: 'P-0001 Sample product piece' }, WAIT),
      );
    },
    body: { name: 'Sample new route', productId: 'item-9' },
  },
  {
    title: 'defect items',
    endpoint: 'defect-items',
    path: '/mes/defect-items',
    name: 'Sample defect item',
    rowName: 'Sample defect item',
    newTitle: L.defectItems.form.newTitle,
    copyKey: 'defectItems',
    fill: async (user) => {
      await user.type(
        await screen.findByRole('textbox', { name: L.fields.name }, WAIT),
        'Sample new defect',
      );
    },
    body: { name: 'Sample new defect' },
  },
];

describe.each(crudCases)('MES $title', (entry) => {
  it('lists rows, searches and pages through the real list endpoint', async () => {
    const user = userEvent.setup();
    await renderAt(entry.path, reader);
    expect(await screen.findByText(entry.rowName, {}, WAIT)).toBeVisible();
    const first = calls().find(
      (call) => call.method === 'GET' && call.path === entry.endpoint,
    );
    expect(first?.query).toMatchObject({ page: '1', pageSize: '20' });
    await user.type(
      screen.getByRole('searchbox', { name: L[entry.copyKey].search }),
      'sample',
    );
    await waitFor(
      () =>
        expect(
          calls().some(
            (call) =>
              call.path === entry.endpoint && call.query?.q === 'sample',
          ),
        ).toBe(true),
      WAIT,
    );
  });

  it('explains an empty list and only offers a new entry to a writer', async () => {
    rows = { ...rows, [entry.endpoint]: [] };
    await renderAt(entry.path, admin);
    await screen.findByRole('status', {}, WAIT);
    expect(screen.getByText(L[entry.copyKey].empty)).toBeVisible();
    const buttons = screen.getAllByRole('button', {
      name: L[entry.copyKey].actions.new,
    });
    expect(buttons).toHaveLength(2);
    expect(buttons[1]!.querySelector('svg')).not.toBeNull();
  });

  it('sends only the fields the create endpoint accepts', async () => {
    const user = userEvent.setup();
    await renderAt(`${entry.path}/new`, admin);
    await entry.fill(user);
    await user.click(
      await screen.findByRole('button', { name: 'Create' }, WAIT),
    );
    await waitFor(() => {
      const created = calls().find(
        (call) => call.method === 'POST' && call.path === entry.endpoint,
      );
      expect(created?.json).toEqual(entry.body);
    }, WAIT);
  });

  it('makes no list request and shows no entry without the view action', async () => {
    await renderAt(entry.path, denied);
    expect(await screen.findByRole('alert', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: L[entry.copyKey].actions.new }),
    ).toBeNull();
    expect(calls().some((call) => call.path === entry.endpoint)).toBe(false);
  });
});

describe('MES settings specifics', () => {
  it('shows the default work center by name, not its id, in the operations list', async () => {
    await renderAt('/mes/operations', reader);
    // 等到真正的行出现，而不是骨架，才能断言列里有名称。
    expect(await screen.findByText(OPERATION.name, {}, WAIT)).toBeVisible();
    expect(
      await screen.findByRole(
        'columnheader',
        { name: L.fields.defaultWorkCenter },
        WAIT,
      ),
    ).toBeVisible();
    expect(await screen.findByText(WORK_CENTER.name, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(OPERATION.defaultWorkCenterId)).toBeNull();
  });

  it('shows the six operation switches as editable controls and keeps their raw values', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/operations/op1/edit', admin);
    for (const key of [
      'equipmentRequired',
      'handoverConfirm',
      'inspectionFree',
      'autoComplete',
    ] as const)
      expect(
        await screen.findByRole('switch', { name: L.fields[key] }, WAIT),
      ).toBeVisible();
    for (const key of ['currentReportLimit', 'previousReportLimit'] as const)
      expect(screen.getByRole('textbox', { name: L.fields[key] })).toHaveValue(
        String(OPERATION[key]),
      );
    await user.clear(
      screen.getByRole('textbox', { name: L.fields.currentReportLimit }),
    );
    await user.type(
      screen.getByRole('textbox', { name: L.fields.currentReportLimit }),
      '7',
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const patch = calls().find(
        (call) => call.method === 'PATCH' && call.path === 'operations/op1',
      );
      expect(patch?.json).toMatchObject({ currentReportLimit: '7' });
      expect(patch?.json).not.toHaveProperty('code');
      expect(patch?.json).not.toHaveProperty('docNo');
    }, WAIT);
  });

  it('turns MES_SETTING_IN_USE into a readable in-use message', async () => {
    const baseAnswer = answer;
    answer = (call) => {
      if (call.method === 'PATCH' && call.path === 'operations/op1')
        return new Response(
          JSON.stringify({
            error: { reason: 'MES_SETTING_IN_USE', message: 'in use' },
          }),
          { status: 422 },
        );
      return baseAnswer(call);
    };
    const user = userEvent.setup();
    await renderAt('/mes/operations/op1/edit', admin);
    const name = await screen.findByRole(
      'textbox',
      { name: L.fields.name },
      WAIT,
    );
    await user.clear(name);
    await user.type(name, 'Renamed operation');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert', {}, WAIT)).toHaveTextContent(
      L.errors.inUse,
    );
  });

  it('maintains process route steps in step order through the steps endpoint', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/process-routes/pr1/steps', admin);
    expect(
      await screen.findByDisplayValue('Sample step', {}, WAIT),
    ).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: L.steps.actions.add }, WAIT),
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const saved = calls().find(
        (call) =>
          call.method === 'PATCH' && call.path === 'process-routes/pr1/steps',
      );
      expect(saved?.json).toEqual({
        steps: [
          { operationId: 'op1', stepNo: 1, note: 'Sample step' },
          { operationId: '', stepNo: 2, note: '' },
        ],
      });
    }, WAIT);
  });

  it('lists the four report rules and patches a value by code', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/report-rules', admin);
    expect(await screen.findByText('autoReport', {}, WAIT)).toBeVisible();
    expect(screen.getByText(L.reportRules.values.no)).toBeVisible();
    const actionsFor = (name: string) =>
      enUS.erp.fields.actionsFor.replace('{{name}}', name);
    await user.click(
      screen.getByRole('button', { name: actionsFor('autoReport') }),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: 'Edit' }, WAIT),
    );
    await user.click(
      await screen.findByRole('combobox', { name: L.fields.value }, WAIT),
    );
    await user.click(
      await screen.findByRole(
        'option',
        { name: L.reportRules.values.yes },
        WAIT,
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const patch = calls().find(
        (call) =>
          call.method === 'PATCH' && call.path === 'report-rules/autoReport',
      );
      expect(patch?.json).toEqual({ value: 'yes' });
    }, WAIT);
  });

  it('列表显示新建人与新建时间（工作中心 / 工序 / 工艺流程）', async () => {
    await renderAt('/mes/work-centers', reader);
    expect(await screen.findByText('Sample creator', {}, WAIT)).toBeVisible();
    expect(
      screen.getAllByRole('columnheader', { name: L.fields.createdAt }).length,
    ).toBeGreaterThan(0);
  });

  it('RS-MFG-007：不良品项列表显示新建时间，与其它设置页同一列与格式', async () => {
    await renderAt('/mes/defect-items', reader);
    expect(
      await screen.findByRole('columnheader', { name: L.fields.createdAt }, WAIT),
    ).toBeVisible();
    // 与全站其它列表一致：固定时区的本地时间（带年份），不是服务端原串。
    expect(await screen.findByText(formattedAt('en-US'), {}, WAIT)).toBeVisible();
  });

  it('RS-MFG-007：不良品项的窄屏卡片带新建时间，不挤坏布局', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      await renderAt('/mes/defect-items', reader);
      await screen.findByText(DEFECT.name, {}, WAIT);
      const list = screen.getByRole('list');
      expect(within(list).getAllByRole('listitem')).toHaveLength(1);
      expect(list).toHaveTextContent(L.fields.createdAt);
      expect(list).toHaveTextContent(formattedAt('en-US'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('工艺流程列表显示工序数量', async () => {
    await renderAt('/mes/process-routes', reader);
    expect(
      await screen.findByRole('columnheader', { name: L.fields.stepCount }, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByRole('columnheader', { name: L.fields.createdBy }, WAIT),
    ).toBeVisible();
    expect(await screen.findByText('2', {}, WAIT)).toBeVisible();
  });

  it('hides the unit price column and never asks for prices without priceView', async () => {
    await renderAt('/mes/operation-prices', reader);
    // RS-MFG-009：列表显示物料与工序的编号和名称，不画裸标识。
    expect(await screen.findByText('M001 Sample material', {}, WAIT)).toBeVisible();
    expect(screen.getByText('OP-01 Sample operation')).toBeVisible();
    expect(screen.queryByText('item1')).toBeNull();
    expect(
      screen.queryByRole('columnheader', { name: L.fields.unitPrice }),
    ).toBeNull();
    expect(calls().some((call) => call.query?.includePrice !== undefined)).toBe(
      false,
    );
  });

  it('shows the unit price column and sends includePrice only with priceView', async () => {
    await renderAt('/mes/operation-prices', priceReader);
    expect(
      await screen.findByRole(
        'columnheader',
        { name: L.fields.unitPrice },
        WAIT,
      ),
    ).toBeVisible();
    // 工价是钱：列表带货币符号，输入框也带（输入值本身仍不带）。
    expect(await screen.findByText('¥12.34', {}, WAIT)).toBeVisible();
    // 慢机器上表头先出现、取数的 effect 后跑：等请求发出来再断言（2026-11-29 笔记本闸门红过）。
    await waitFor(() => {
      expect(
        calls().find((call) => call.path === 'operation-prices')?.query
          ?.includePrice,
      ).toBe('true');
    }, WAIT);
  });

  it('sends the item and operation pair when a price is created', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/operation-prices/new', admin);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.itemId }, WAIT),
      'item-9',
    );
    await user.type(
      screen.getByRole('textbox', { name: L.fields.operationId }),
      'op-9',
    );
    await user.type(
      screen.getByRole('textbox', { name: L.fields.unitPrice }),
      '15.6',
    );
    await user.type(
      screen.getByRole('textbox', { name: L.fields.note }),
      'Sample note',
    );
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      const call = calls().find(
        (item) => item.method === 'POST' && item.path === 'operation-prices',
      );
      expect(call?.json).toEqual({
        itemId: 'item-9',
        operationId: 'op-9',
        unitPrice: 15.6,
        note: 'Sample note',
      });
    }, WAIT);
  });

  it('formats the unit price with thousands separators through the shared amount field', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/operation-prices/new', admin);
    const price = await screen.findByRole('textbox', { name: L.fields.unitPrice }, WAIT);
    expect(price).toHaveAttribute('inputmode', 'decimal');
    // 金额框带货币符号提示，但输入值仍不带符号。
    expect(screen.getByText('¥')).toBeVisible();
    await user.type(price, '1234.5');
    fireEvent.blur(price);
    expect(price).toHaveValue('1,234.50');
  });

  it('blocks a negative unit price in the form with a localized message', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/operation-prices/new', admin);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.itemId }, WAIT),
      'item-neg',
    );
    await user.type(
      screen.getByRole('textbox', { name: L.fields.operationId }),
      'op-neg',
    );
    await user.type(
      screen.getByRole('textbox', { name: L.fields.unitPrice }),
      '-1',
    );
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(
      await screen.findByText(L.errors.priceInvalid, {}, WAIT),
    ).toBeVisible();
    expect(
      calls().some((item) => item.method === 'POST' && item.path === 'operation-prices'),
    ).toBe(false);
  });
});

describe('MES operations phone cards', () => {
  it('shows all eleven columns with their localized names instead of a three-field card', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      await renderAt('/mes/operations', reader);
      // Wait for the real record, not the skeleton card, before reading labels.
      await screen.findByText(OPERATION.name, {}, WAIT);
      const list = screen.getByRole('list');
      expect(within(list).getAllByRole('listitem')).toHaveLength(1);
      const labels = [
        L.fields.code,
        L.fields.name,
        L.fields.defaultWorkCenter,
        L.fields.sortOrder,
        L.fields.equipmentRequired,
        L.fields.handoverConfirm,
        L.fields.inspectionFree,
        L.fields.autoComplete,
        L.fields.currentReportLimit,
        L.fields.previousReportLimit,
        enUS.erp.fields.status,
      ];
      for (const label of labels) expect(list).toHaveTextContent(label);
      for (const value of [
        'OP-01',
        WORK_CENTER.name,
        '2',
        'Yes',
        'No',
        '3',
        'Active',
      ])
        expect(list).toHaveTextContent(value);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('MES 设置的档案下拉与显示状态开关', () => {
  it('编辑工作中心时负责人显示姓名，且没有发出不带 q 的选人请求', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'work-centers')
        return PAGE({ ...WORK_CENTER, managerName: 'Sample Manager' });
      return notFound();
    };
    await renderAt('/mes/work-centers/wc1/edit', admin);
    const manager = await screen.findByRole(
      'combobox',
      { name: L.fields.manager },
      WAIT,
    );
    await waitFor(() => expect(manager).toHaveTextContent('Sample Manager'), WAIT);
    expect(manager).not.toHaveTextContent('u1');
    // 回显只来自读端点的 managerName：一条选人请求都不该发，更不该发不带 q 的枚举。
    expect(
      calls().filter((call) => call.path === 'person-options'),
    ).toHaveLength(0);
  });

  it('工作中心列表的负责人列显示姓名，不出现裸标识', async () => {
    // 15 位数字形标识：labelOrDash 只隐藏 UUID，旧写法会把它原样画出来。
    const numericId = '531018760021505';
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'work-centers')
        return PAGE({
          ...WORK_CENTER,
          managerUserId: numericId,
          managerName: 'Sample Manager',
        });
      return notFound();
    };
    await renderAt('/mes/work-centers', reader);
    expect(await screen.findByText('Sample Manager', {}, WAIT)).toBeVisible();
    expect(screen.queryByText(numericId)).not.toBeInTheDocument();
  });

  it('清空工作中心负责人后保存提交 managerUserId: null', async () => {
    const user = userEvent.setup();
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'work-centers')
        return PAGE({ ...WORK_CENTER, managerName: 'Sample Manager' });
      if (call.method === 'PATCH' && call.path === 'work-centers/wc1')
        return {
          ...WORK_CENTER,
          managerUserId: null,
          managerName: null,
          ...call.json,
        };
      return notFound();
    };
    await renderAt('/mes/work-centers/wc1/edit', admin);
    const manager = await screen.findByRole(
      'combobox',
      { name: L.fields.manager },
      WAIT,
    );
    await waitFor(() => expect(manager).toHaveTextContent('Sample Manager'), WAIT);
    await user.click(
      screen.getByRole('button', { name: enUS.erp.archiveSelect.clear }),
    );
    await user.click(
      await screen.findByRole(
        'button',
        { name: enUS.erp.actions.save },
        WAIT,
      ),
    );
    await waitFor(() => {
      const patched = calls().find(
        (call) => call.method === 'PATCH' && call.path === 'work-centers/wc1',
      );
      expect(patched?.json).toMatchObject({ managerUserId: null });
    }, WAIT);
  });

  it('班组长下拉选中后提交的是人员标识', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/work-centers/new', admin);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.code }, WAIT),
      'WC-10',
    );
    await user.type(screen.getByRole('textbox', { name: L.fields.name }), 'Team center');
    await user.click(await screen.findByRole('combobox', { name: L.fields.manager }, WAIT));
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sample',
    );
    await user.click(await screen.findByRole('option', { name: 'Sample Manager' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Create' }, WAIT));
    await waitFor(() => {
      const created = calls().find(
        (call) => call.method === 'POST' && call.path === 'work-centers',
      );
      expect(created?.json).toMatchObject({ managerUserId: 'u1' });
    }, WAIT);
  });

  it('默认工作中心下拉选中后提交的是工作中心标识', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/operations/new', admin);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.code }, WAIT),
      'OP-10',
    );
    await user.type(screen.getByRole('textbox', { name: L.fields.name }), 'Team operation');
    await user.click(
      await screen.findByRole('combobox', { name: L.fields.defaultWorkCenter }, WAIT),
    );
    await user.click(await screen.findByRole('option', { name: 'WC-01 Sample work center' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Create' }, WAIT));
    await waitFor(() => {
      const created = calls().find(
        (call) => call.method === 'POST' && call.path === 'operations',
      );
      expect(created?.json).toMatchObject({ defaultWorkCenterId: 'wc1' });
    }, WAIT);
  });

  it('显示状态是开关：默认有效，关掉后提交 inactive', async () => {
    const user = userEvent.setup();
    await renderAt('/mes/operations/new', admin);
    const toggle = await screen.findByRole('switch', { name: L.fields.displayStatus }, WAIT);
    expect(toggle).toBeChecked();
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.code }, WAIT),
      'OP-11',
    );
    await user.type(screen.getByRole('textbox', { name: L.fields.name }), 'Hidden operation');
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    await user.click(await screen.findByRole('button', { name: 'Create' }, WAIT));
    await waitFor(() => {
      const created = calls().find(
        (call) => call.method === 'POST' && call.path === 'operations',
      );
      expect(created?.json).toMatchObject({ displayStatus: 'inactive' });
    }, WAIT);
  });
});
