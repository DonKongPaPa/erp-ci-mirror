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
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import SalesTargetEditPage from '../../client/pages/sales-targets/edit.js';
import SalesTargetNewPage from '../../client/pages/sales-targets/new.js';
import SalesTargetsPage from '../../client/pages/sales-targets/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

const T = 15_000;
const WAIT = { timeout: T };
const USER = 'sales-viewer';

interface Person {
  readonly userId: string;
  readonly name: string;
  readonly departmentId: string | null;
  readonly departmentName: string | null;
}

interface Target {
  readonly id: string;
  readonly userId: string;
  readonly period: 'month' | 'quarter';
  readonly periodKey: string;
  targetAmount?: number;
  readonly targetQty: number;
  readonly user: { readonly userId: string; readonly name: string | null } | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const people: readonly Person[] = [
  { userId: 'p1', name: 'Alice', departmentId: 'd1', departmentName: 'Sales' },
  { userId: 'p2', name: 'Bob', departmentId: 'd2', departmentName: 'East' },
  { userId: 'p3', name: 'Carol', departmentId: 'd1', departmentName: 'Sales' },
  { userId: USER, name: 'Me', departmentId: 'd1', departmentName: 'Sales' },
];

const target = (
  id: string,
  userId: string,
  period: 'month' | 'quarter',
  periodKey: string,
  targetAmount: number | undefined,
  targetQty = 0,
): Target => ({
  id,
  userId,
  period,
  periodKey,
  ...(targetAmount === undefined ? {} : { targetAmount }),
  targetQty,
  user: {
    userId,
    name: people.find((person) => person.userId === userId)?.name ?? null,
    departmentId: people.find((person) => person.userId === userId)?.departmentId ?? null,
    departmentName: people.find((person) => person.userId === userId)?.departmentName ?? null,
  },
  createdAt: '2026-01-02T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
});

let permissions: AuthorizationSnapshot;
let targets: Target[];
let created: SalesTargetInput[];
let patched: { readonly id: string; readonly json: unknown }[];
interface SalesTargetInput {
  readonly userId: string;
  readonly period: string;
  readonly periodKey: string;
  readonly targetAmount: number;
  readonly targetQty: number;
}

const notFound = () => new Response(null, { status: 404 });
const answer = (call: ApiCall): unknown => {
  if (call.method === 'GET' && call.path === 'sales-targets') {
    const page = Number(call.query?.page ?? 1);
    const pageSize = Number(call.query?.pageSize ?? 100);
    const userId = call.query?.userId;
    const scoped =
      userId === undefined
        ? targets
        : targets.filter((row) => row.userId === userId);
    return {
      items: scoped.slice((page - 1) * pageSize, page * pageSize),
      total: scoped.length,
      page,
      pageSize,
    };
  }
  if (call.method === 'GET' && call.path === 'person-options') {
    const q = String(call.query?.q ?? '').toLowerCase();
    const items =
      q === ''
        ? []
        : people.filter((person) => person.name.toLowerCase().includes(q));
    return { items, total: items.length, page: 1, pageSize: 20 };
  }
  if (call.method === 'GET' && call.path === 'department-options') {
    return {
      items: [
        { id: 'd1', name: 'Sales' },
        { id: 'd2', name: 'East' },
      ],
    };
  }
  if (call.method === 'POST' && call.path === 'sales-targets') {
    const input = call.json as SalesTargetInput;
    created.push(input);
    return target(
      `new-${created.length}`,
      input.userId,
      'month',
      input.periodKey,
      input.targetAmount,
      input.targetQty,
    );
  }
  if (call.method === 'PATCH' && call.path?.startsWith('sales-targets/')) {
    const id = call.path.slice('sales-targets/'.length);
    patched.push({ id, json: call.json });
    const found = targets.find((row) => row.id === id);
    if (found === undefined) return notFound();
    return { ...found, ...(call.json as Record<string, unknown>) };
  }
  return notFound();
};

const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({
  data: {
    user: { id: USER, name: 'Sales viewer', username: 'sales-viewer' },
    session: { id: 'session-1' },
  },
}));
const calls = (method: string) =>
  api.mock.calls.map(([call]) => call).filter((call) => call.method === method);

const grants: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'salesTargets' },
      actions: ['view', 'create', 'update', 'viewAll'],
    },
    {
      resource: { type: 'composite', id: 'salesOrders' },
      actions: ['viewPrice'],
    },
    {
      resource: { type: 'composite', id: 'bizOptions' },
      actions: ['view'],
    },
    { resource: { type: 'page', id: 'salesTargets' }, actions: ['access'] },
  ],
};

/** 销售本人范围：有建、改，但没有 viewAll；新建弹窗的人员固定为当前登录人。 */
const ownGrants: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'salesTargets' },
      actions: ['view', 'create', 'update'],
    },
    {
      resource: { type: 'composite', id: 'salesOrders' },
      actions: ['viewPrice'],
    },
    {
      resource: { type: 'composite', id: 'bizOptions' },
      actions: ['view'],
    },
    { resource: { type: 'page', id: 'salesTargets' }, actions: ['access'] },
  ],
};

const viewOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'salesTargets' },
      actions: ['view'],
    },
    {
      resource: { type: 'composite', id: 'salesOrders' },
      actions: ['viewPrice'],
    },
    {
      resource: { type: 'composite', id: 'bizOptions' },
      actions: ['view'],
    },
    { resource: { type: 'page', id: 'salesTargets' }, actions: ['access'] },
  ],
};

function LocationProbe() {
  const location = useLocation();
  return <output data-testid='location-search'>{location.search}</output>;
}

async function renderAt(route: string, snapshot: AuthorizationSnapshot) {
  permissions = snapshot;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/sales-targets' element={<SalesTargetsPage />}>
          <Route path='new' element={<SalesTargetNewPage />} />
          <Route path=':userId/:year/edit' element={<SalesTargetEditPage />} />
        </Route>
      </Routes>
      <LocationProbe />
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: { ...enUS } },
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
  created = [];
  patched = [];
  targets = [];
});

describe('RS-SAL-037 员工目标管理页', () => {
  it('renders the two-level header and derives quarters and the year from monthly targets', async () => {
    targets = [
      target('a-1', 'p1', 'month', '2026-01', 100, 5),
      target('a-2', 'p1', 'month', '2026-02', 200, 7),
      target('a-3', 'p1', 'quarter', '2026-1', 999, 0),
      target('b-1', 'p2', 'quarter', '2026-2', 500, 0),
      target('old', 'p3', 'month', '2025-12', 10, 1),
    ];
    await renderAt('/sales-targets', grants);

    const table = await screen.findByRole('table', {}, WAIT);
    for (const header of [
      'Department',
      'Employee',
      'Annual',
      'Q1',
      'Q2',
      'Q3',
      'Q4',
      'Month 1',
      'Month 12',
    ]) {
      expect(
        within(table).getByRole('columnheader', { name: header }),
      ).toBeVisible();
    }
    expect(await screen.findByText('Alice', {}, WAIT)).toBeVisible();
    // 有月度行时季度由三个月求和，不采用同期间的季度目标行。
    expect(within(table).getByText('300.00')).toBeVisible();
    // Bob 没有月度行，回落到季度目标；全年也是这个季度值。
    expect(within(table).getByText('500.00')).toBeVisible();
    expect(within(table).queryByText('999.00')).not.toBeInTheDocument();
    // 默认显示最新年度（2026），2025 的行不出现。
    expect(within(table).queryByText('Carol')).not.toBeInTheDocument();
  });

  it('filters by metric, department and employee, and writes them to the URL', async () => {
    targets = [
      target('a-1', 'p1', 'month', '2026-01', 100, 5),
      target('a-2', 'p1', 'month', '2026-02', 200, 7),
      target('b-1', 'p2', 'quarter', '2026-2', 500, 0),
    ];
    const user = userEvent.setup();
    await renderAt('/sales-targets', grants);
    await screen.findByText('Alice', {}, WAIT);

    await user.click(screen.getByRole('combobox', { name: 'Measure' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Quantity' }, WAIT));
    expect(await screen.findByText('5', {}, WAIT)).toBeVisible();
    await waitFor(() =>
      expect(screen.getByTestId('location-search').textContent).toContain(
        'metric=qty',
      ),
    );

    await user.click(screen.getByRole('combobox', { name: 'Department' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'East' }, WAIT));
    await waitFor(
      () => expect(screen.queryByText('Alice')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(screen.getByText('Bob')).toBeVisible();
    await waitFor(() =>
      expect(screen.getByTestId('location-search').textContent).toContain(
        'departmentId=d2',
      ),
    );

    await user.click(screen.getByRole('combobox', { name: 'Employee' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bob' }, WAIT));
    await waitFor(() =>
      expect(screen.getByTestId('location-search').textContent).toContain(
        'userId=p2',
      ),
    );

    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(
      within(chips).getByRole('button', { name: 'Remove filter: Quantity' }),
    ).toBeVisible();
    expect(
      within(chips).getByRole('button', { name: 'Remove filter: East' }),
    ).toBeVisible();
    expect(
      within(chips).getByRole('button', { name: 'Remove filter: Bob' }),
    ).toBeVisible();
    await user.click(
      within(chips).getByRole('button', { name: 'Remove filter: East' }),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId('location-search').textContent,
      ).not.toContain('departmentId=d2'),
    );
  });

  it('shows edit only on the current user rows when the viewer has no viewAll', async () => {
    targets = [
      target('me-1', USER, 'month', '2026-01', 100),
      target('bob-1', 'p2', 'month', '2026-01', 200),
    ];
    await renderAt('/sales-targets', ownGrants);
    expect(await screen.findByText('Me', {}, WAIT)).toBeVisible();
    expect(screen.getByText('Bob')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Actions for Me' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Actions for Bob' }),
    ).not.toBeInTheDocument();
  });

  it('exports the filtered rows with the same columns as the table', async () => {
    let blob: Blob | undefined;
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((value) => {
      blob = value as Blob;
      return 'blob:sales-targets-export';
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    try {
      targets = [
        target('me-1', USER, 'month', '2026-01', 100),
        target('bob-1', 'p2', 'month', '2026-01', 200),
      ];
      const user = userEvent.setup();
      await renderAt('/sales-targets', ownGrants);
      await screen.findByText('Me', {}, WAIT);
      await user.click(screen.getByRole('combobox', { name: 'Department' }, WAIT));
      await user.click(await screen.findByRole('option', { name: 'Sales' }, WAIT));
      await waitFor(
        () => expect(screen.queryByText('Bob')).not.toBeInTheDocument(),
        WAIT,
      );
      await user.click(screen.getByRole('button', { name: 'Export CSV' }));
      await waitFor(() => expect(objectUrl).toHaveBeenCalled(), WAIT);
      expect(blob).toBeDefined();
      const csv = (await blob!.text()).replace(/^\uFEFF/u, '').trim();
      const [header, firstRow] = csv.split(/\r?\n/u);
      expect(header).toBe(
        [
          'Department', 'Employee', 'Annual', 'Q1', 'Q2', 'Q3', 'Q4',
          ...Array.from({ length: 12 }, (_, index) => `Month ${index + 1}`),
        ].join(','),
      );
      expect(firstRow).toContain('Me');
      expect(firstRow).toContain('100.00');
      expect(firstRow).not.toContain('Bob');
      expect(click).toHaveBeenCalled();
    } finally {
      objectUrl.mockRestore();
      click.mockRestore();
    }
  });

  it('hides the new-target button from a viewer without create', async () => {
    targets = [];
    await renderAt('/sales-targets', viewOnly);
    await waitFor(
      () => expect(screen.getByText('No targets yet.')).toBeInTheDocument(),
      WAIT,
    );
    expect(screen.queryByRole('button', { name: 'New target' })).not.toBeInTheDocument();
  });
});

describe('RS-SAL-037 编辑业绩目标', () => {
  it('loads the twelve months and saves the changed month through PATCH', async () => {
    targets = Array.from({ length: 12 }, (_, index) => {
      const month = String(index + 1).padStart(2, '0');
      return target(`u-${index + 1}`, USER, 'month', `2026-${month}`, 10);
    });
    const user = userEvent.setup();
    await renderAt(`/sales-targets/${USER}/2026/edit`, ownGrants);

    const january = await screen.findByLabelText('Month 1', {}, WAIT);
    expect(january).toHaveValue('10.00');
    fireEvent.focus(january);
    fireEvent.change(january, { target: { value: '25' } });
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patched).toHaveLength(12), WAIT);
    expect(patched[0]).toMatchObject({
      id: 'u-1',
      json: { targetAmount: 25 },
    });
    // 只 PATCH 当前指标列，另一列保持原值。
    expect(patched[0]?.json).not.toHaveProperty('targetQty');
    expect(created).toHaveLength(0);
  });
});

describe('RS-SAL-038 新建业绩目标弹窗', () => {
  const fillAnnual = (): void => {
    const annual = screen.getByLabelText('Annual target');
    fireEvent.focus(annual);
    fireEvent.change(annual, { target: { value: '1000' } });
    expect(annual).toHaveValue('1000');
  };

  it('multi-selects assessees and distributes the annual target over 12 months', async () => {
    targets = [];
    const user = userEvent.setup();
    await renderAt('/sales-targets/new', grants);

    const picker = await screen.findByRole('combobox', { name: 'Assessees' }, WAIT);
    await user.click(picker);
    const input = await screen.findByPlaceholderText(
      enUS.erp.archiveSelect.search,
      {},
      WAIT,
    );
    await user.type(input, 'Alice');
    await user.click(await screen.findByRole('option', { name: 'Alice · Sales' }, WAIT));
    await user.clear(input);
    await user.type(input, 'Bob');
    await user.click(await screen.findByRole('option', { name: 'Bob · East' }, WAIT));
    await user.keyboard('{Escape}');

    fillAnnual();
    await user.click(screen.getByRole('button', { name: 'Distribute evenly' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Month 1')).toHaveValue('83.33');
      expect(screen.getByLabelText('Month 12')).toHaveValue('83.37');
    }, WAIT);

    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(created).toHaveLength(24), WAIT);

    const year = new Date().getFullYear();
    const firstUser = created.filter((row) => row.userId === 'p1');
    expect(firstUser.map((row) => row.periodKey)).toEqual([
      `${year}-01`, `${year}-02`, `${year}-03`, `${year}-04`, `${year}-05`, `${year}-06`,
      `${year}-07`, `${year}-08`, `${year}-09`, `${year}-10`, `${year}-11`, `${year}-12`,
    ]);
    expect(firstUser[0]).toMatchObject({
      period: 'month',
      targetAmount: 83.33,
      targetQty: 0,
    });
    expect(firstUser[11]).toMatchObject({ targetAmount: 83.37 });
    const total = firstUser.reduce((sum, row) => sum + row.targetAmount, 0);
    expect(Math.round(total * 100) / 100).toBe(1000);
  });

  it('refuses before POST when a selected employee already has a target that year', async () => {
    const year = new Date().getFullYear();
    targets = [target('exists', 'p1', 'month', `${year}-01`, 10)];
    const user = userEvent.setup();
    await renderAt('/sales-targets/new', grants);

    await user.click(await screen.findByRole('combobox', { name: 'Assessees' }, WAIT));
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Alice',
    );
    await user.click(await screen.findByRole('option', { name: 'Alice · Sales' }, WAIT));
    await user.keyboard('{Escape}');
    fillAnnual();
    await user.click(screen.getByRole('button', { name: 'Distribute evenly' }));
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(
      await screen.findByText(
        'The selected employees already have monthly targets in that year; choose another employee or year.',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(calls('POST')).toHaveLength(0);
  });

  it('locks the assessee to the current user when the viewer has no viewAll', async () => {
    targets = [];
    const user = userEvent.setup();
    await renderAt('/sales-targets/new', ownGrants);

    expect(await screen.findByText('Sales viewer', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('combobox', { name: 'Assessees' }),
    ).not.toBeInTheDocument();
    fillAnnual();
    await user.click(screen.getByRole('button', { name: 'Distribute evenly' }));
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(created).toHaveLength(12), WAIT);
    expect(created.every((row) => row.userId === USER)).toBe(true);
  });
});
