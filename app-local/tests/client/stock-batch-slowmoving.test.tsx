import { AuthenticationProvider, authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { apiClientToken } from '@nocobase/app-client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import BatchQueryPage from '../../client/pages/stock/batch-query.js';
import { endOfDay, startOfDay } from '../../client/pages/stock/format.js';
import SlowMovingPage from '../../client/pages/stock/slow-moving.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-INV-029 / RS-INV-030 的页面：六项筛选、档位筛选、列与「先生成再导出」。
 * 筛选项的 A/B 对照组由服务端测试负责；这里钉住页面把每个值原样发给端点。
 */
const T = 15_000;
const WAIT = { timeout: T };
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const blocked: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id: 'items' }, actions: ['view'] }],
};
const page = (...items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });
const notFound = () => new Response(null, { status: 404 });

const ITEM = {
  id: 'i1', code: 'M001', name: 'Sample Steel Sheet', spec: '1.5mm',
  itemType: 'material', categoryCode: 'CAT-A', unitCode: 'KG', status: 'active',
};
const OTHER = { ...ITEM, id: 'i2', code: 'M002', name: 'Sample Rod', categoryCode: 'CAT-B' };
const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Sample Main Warehouse', status: 'active' };
const OTHER_WAREHOUSE = { ...WAREHOUSE, id: 'w2', code: 'WH02', name: 'Sample Backup Warehouse' };
const CATEGORY = { id: 'c1', code: 'CAT-A', name: 'Raw material', status: 'active' };
const OTHER_CATEGORY = { id: 'c2', code: 'CAT-B', name: 'Finished goods', status: 'active' };

const BATCH_ROWS = [
  { itemId: ITEM.id, warehouseId: WAREHOUSE.id, batchNo: 'B-A', qty: 10 },
  { itemId: OTHER.id, warehouseId: OTHER_WAREHOUSE.id, batchNo: 'B-B', qty: 100 },
];
const SLOW_ROWS = [
  {
    itemId: ITEM.id, warehouseId: WAREHOUSE.id, batchNo: 'B-A', qty: 10,
    lastOutboundAt: '2026-10-19T08:00:00Z', idleDays: 45, agingTier: '30',
  },
  {
    itemId: OTHER.id, warehouseId: OTHER_WAREHOUSE.id, batchNo: 'B-B', qty: 100,
    lastOutboundAt: null, idleDays: null, agingTier: '180',
  },
];

let permissions: AuthorizationSnapshot;
let calls: ApiCall[];
const getSession = vi.fn(async () => ({ data: null }));
const handlers: Readonly<Record<string, (call: ApiCall) => unknown>> = {
  'GET items': () => page(ITEM, OTHER),
  'GET warehouses': () => page(WAREHOUSE, OTHER_WAREHOUSE),
  'GET item-categories': () => page(CATEGORY, OTHER_CATEGORY),
  'GET stock/batches': () => page(...BATCH_ROWS),
  'GET stock/slow-moving': () => page(...SLOW_ROWS),
};
const api = vi.fn((call: ApiCall) => {
  calls.push(call);
  return call.path === 'authorization/permissions'
    ? { data: permissions }
    : (handlers[`${call.method} ${call.path}`]?.(call) ?? notFound());
});

async function renderAt(route: string, element: ReactElement, grants = admin) {
  permissions = grants;
  calls = [];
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

const gets = (path: string) =>
  calls.filter((call) => call.method === 'GET' && call.path === path);
const openFilters = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT));
};

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  sessionStorage.clear();
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:report'), configurable: true, writable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(), configurable: true, writable: true,
  });
});

describe('RS-INV-029 批次查询页', () => {
  it('六项筛选都在，值原样进请求', async () => {
    const user = userEvent.setup();
    await renderAt('/batch-query', <BatchQueryPage />);
    expect(await screen.findByText('B-A', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('B-B', {}, WAIT)).toBeVisible();
    await openFilters(user);

    for (const label of Object.values(enUS.batchQuery.filters)) {
      expect(
        await screen.findByRole(
          label === enUS.batchQuery.filters.item || label === enUS.batchQuery.filters.warehouse
            ? 'combobox'
            : label === enUS.batchQuery.filters.qty ? 'spinbutton' : 'textbox',
          { name: label },
          WAIT,
        ),
      ).toBeInTheDocument();
    }

    await user.click(screen.getByRole('combobox', { name: enUS.batchQuery.filters.item }));
    await user.click(await screen.findByRole('option', { name: 'M001 Sample Steel Sheet' }, WAIT));
    await user.click(screen.getByRole('combobox', { name: enUS.batchQuery.filters.warehouse }));
    await user.click(await screen.findByRole('option', { name: WAREHOUSE.name }, WAIT));
    await user.type(screen.getByRole('textbox', { name: enUS.batchQuery.filters.batchNo }), 'B-A');
    fireEvent.change(screen.getByRole('textbox', { name: enUS.batchQuery.filters.from }), {
      target: { value: '2026-01-01' },
    });
    await waitFor(
      () => expect(gets('stock/batches').at(-1)?.query.from).toBe(startOfDay('2026-01-01')),
      WAIT,
    );
    fireEvent.change(screen.getByRole('textbox', { name: enUS.batchQuery.filters.to }), {
      target: { value: '2026-12-01' },
    });
    await waitFor(
      () => expect(gets('stock/batches').at(-1)?.query.to).toBe(endOfDay('2026-12-01')),
      WAIT,
    );
    await user.type(screen.getByRole('spinbutton', { name: enUS.batchQuery.filters.qty }), '10');

    await waitFor(
      () => expect(gets('stock/batches').at(-1)?.query).toMatchObject({
        itemId: ITEM.id,
        warehouseId: WAREHOUSE.id,
        batchNo: 'B-A',
        qty: '10',
      }),
      WAIT,
    );
    const query = gets('stock/batches').at(-1)?.query ?? {};
    expect(query.from).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(query.to).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
  });

  it('生成报表前不能导出，生成后可导出当前结果', async () => {
    const user = userEvent.setup();
    await renderAt('/batch-query', <BatchQueryPage />);
    expect(await screen.findByText('B-A', {}, WAIT)).toBeVisible();
    const exportButton = screen.getByRole('button', { name: enUS.batchQuery.export });
    expect(exportButton).toBeDisabled();

    await user.click(screen.getByRole('button', { name: enUS.batchQuery.generate }));

    await waitFor(() => expect(exportButton).toBeEnabled(), WAIT);
    await user.click(exportButton);
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled(), WAIT);
  });

  it('没有 stockView 不发请求', async () => {
    await renderAt('/batch-query', <BatchQueryPage />, blocked);
    expect(gets('stock/batches')).toEqual([]);
    expect(screen.queryByText('B-A')).not.toBeInTheDocument();
  });
});

describe('RS-INV-030 呆滞料查询页', () => {
  it('列含总库存、最近出库日期、呆滞天数，档位筛选原样进请求', async () => {
    const user = userEvent.setup();
    await renderAt('/slow-moving', <SlowMovingPage />);
    expect(await screen.findByText('B-A', {}, WAIT)).toBeVisible();
    for (const text of [enUS.slowMoving.columns.totalQty, enUS.slowMoving.columns.lastOutboundAt, enUS.slowMoving.columns.idleDays]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.getAllByText(enUS.slowMoving.neverOutbound).length).toBeGreaterThan(0);

    await openFilters(user);
    await user.click(screen.getByRole('combobox', { name: enUS.slowMoving.filters.agingTier }));
    await user.click(await screen.findByRole('option', { name: enUS.slowMoving.tierOptions['180'] }, WAIT));

    await waitFor(
      () => expect(gets('stock/slow-moving').at(-1)?.query).toMatchObject({ agingTier: '180' }),
      WAIT,
    );
  });

  it('生成报表前不能导出，生成后可导出', async () => {
    const user = userEvent.setup();
    await renderAt('/slow-moving', <SlowMovingPage />);
    expect(await screen.findByText('B-A', {}, WAIT)).toBeVisible();
    const exportButton = screen.getByRole('button', { name: enUS.slowMoving.export });
    expect(exportButton).toBeDisabled();

    await user.click(screen.getByRole('button', { name: enUS.slowMoving.generate }));

    await waitFor(() => expect(exportButton).toBeEnabled(), WAIT);
    await user.click(exportButton);
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled(), WAIT);
  });

  it('没有 stockView 不发请求', async () => {
    await renderAt('/slow-moving', <SlowMovingPage />, blocked);
    expect(gets('stock/slow-moving')).toEqual([]);
    expect(screen.queryByText('B-A')).not.toBeInTheDocument();
  });
});
