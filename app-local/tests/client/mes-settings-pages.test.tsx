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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  createdAt: AT,
  updatedAt: AT,
};
const ROUTE_ROW = {
  id: 'pr1',
  docNo: 'GY-20261128-0001',
  name: 'Sample process route',
  productId: 'item1',
  active: true,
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
      await user.type(
        screen.getByRole('textbox', { name: L.fields.productId }),
        'item-9',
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

  it('hides the unit price column and never asks for prices without priceView', async () => {
    await renderAt('/mes/operation-prices', reader);
    expect(await screen.findByText('item1', {}, WAIT)).toBeVisible();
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
      screen.getByRole('spinbutton', { name: L.fields.unitPrice }),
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
});

describe('MES operations phone cards', () => {
  it('shows all ten columns with their localized names instead of a three-field card', async () => {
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
      for (const value of ['OP-01', '2', 'Yes', 'No', '3', 'Active'])
        expect(list).toHaveTextContent(value);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
