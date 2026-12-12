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
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ItemsPage from '../../client/pages/items/index.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-SAL-015 / RS-ITM-004：两处列表都用共用组件 ListImportExport。
 * 只把 CSV 下载函数换成替身，toCsv 保持真实，才能断言导出的列与表格列一致。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.erp;
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const itemViewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id: 'items' }, actions: ['view'] }],
};
const nobody: AuthorizationSnapshot = { unrestricted: false, permissions: [] };

const csv = vi.hoisted(() => ({
  download: vi.fn<(filename: string, content: string) => void>(),
}));
vi.mock('../../client/components/erp/list-import-export-csv.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../client/components/erp/list-import-export-csv.js')
    >();
  return { ...actual, downloadCsv: csv.download };
});

const order = {
  id: 'so1',
  orderNo: 'XS-20261201-0001',
  orderDate: '2026-12-01',
  status: 'draft',
  remark: 'Sample remark',
  submittedAt: null,
  createdAt: '2026-12-01T02:00:00.000Z',
  updatedAt: '2026-12-01T02:00:00.000Z',
  sourceSystem: null,
  sourceKey: null,
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU-1', name: 'Sample customer', status: 'active' },
  itemSummary: [],
  latestDeliveryDate: null,
  projectCode: null,
  currencyCode: 'CNY',
};
const item = {
  id: 'i1',
  code: 'M2611270001',
  name: 'Sample item',
  spec: 'Sample spec',
  itemType: 'material',
  categoryCode: null,
  unitCode: 'PCS',
  status: 'active',
  legacyCode: null,
  note: null,
  description: null,
  imageFileIds: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const page = (...rows: Record<string, unknown>[]) => ({
  items: rows, total: rows.length, page: 1, pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });

let permissions: AuthorizationSnapshot;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
function answer(call: ApiCall): unknown {
  if (call.method === 'GET' && call.path === 'sales-orders') return page(order);
  if (call.method === 'GET' && call.path === 'sales-orders/summary')
    return { pageTotal: 0, allTotal: 0, count: 1 };
  if (call.method === 'GET' && call.path === 'items') return page(item);
  if (call.method === 'GET') return page();
  return notFound();
}
const getSession = vi.fn(async () => ({ data: null }));

function ImportProbe() {
  return <div data-testid='import-probe'>{useLocation().search}</div>;
}

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/sales-orders' element={<SalesOrdersPage />} />
        <Route path='/items' element={<ItemsPage />} />
        <Route path='/settings/imports' element={<ImportProbe />} />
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

/** CSV 首行是列标签；末尾有 CRLF，trimEnd 后按行拆开就是 1 行表头 + N 行数据。 */
function csvParts(content: string): { labels: string[]; rows: string[] } {
  const [labels, ...rows] = content.replace(/^\uFEFF/u, '').trimEnd().split('\r\n');
  return { labels: labels.split(','), rows };
}

/** 表格列的可访问名；sr-only 的行操作列不是数据列，导出不该带它。 */
function visibleHeaders(): string[] {
  return screen.getAllByRole('columnheader')
    .map((header) => header.textContent?.trim() ?? '')
    .filter((label) => label !== '' && label !== enUS.erp.fields.actions);
}

beforeEach(() => {
  csv.download.mockClear();
  api.mockClear();
  getSession.mockClear();
});

describe('RS-SAL-015 销售订单列表导出', () => {
  it('有导出按钮，点击产生 CSV；列与列表可见列一致，行数等于当前页已加载的行', async () => {
    const user = userEvent.setup();
    await renderAt('/sales-orders', manager);
    await screen.findByText('XS-20261201-0001', {}, WAIT);

    const exportButton = await screen.findByRole('button', { name: L.listExport }, WAIT);
    // 订单没有导入通道：这一页只有导出。
    expect(screen.queryByRole('button', { name: L.listImport })).toBeNull();
    await user.click(exportButton);

    await waitFor(() => expect(csv.download).toHaveBeenCalledTimes(1), WAIT);
    const [filename, content] = csv.download.mock.calls[0]!;
    expect(filename).toBe('salesOrders.csv');
    const { labels, rows } = csvParts(content);
    expect(labels).toEqual(visibleHeaders());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('XS-20261201-0001');
  });

  it('没有订单 view 权限时不画导出按钮', async () => {
    await renderAt('/sales-orders', nobody);
    // 等到列表区（骨架列）真的出现，再断言按钮不存在。
    await screen.findByRole('columnheader', { name: enUS.orderDocs.fields.orderNo }, WAIT);
    expect(screen.queryByRole('button', { name: L.listExport })).toBeNull();
  });
});

describe('RS-ITM-004 物品列表导入导出', () => {
  it('同时有导入与导出；导入跳到 kind=items，导出 CSV 列与列表可见列一致', async () => {
    const user = userEvent.setup();
    await renderAt('/items', manager);
    await screen.findByText('M2611270001', {}, WAIT);

    const exportButton = await screen.findByRole('button', { name: L.listExport }, WAIT);
    const importButton = await screen.findByRole('button', { name: L.listImport }, WAIT);
    await user.click(exportButton);
    await waitFor(() => expect(csv.download).toHaveBeenCalledTimes(1), WAIT);
    const [filename, content] = csv.download.mock.calls[0]!;
    expect(filename).toBe('items.csv');
    const { labels, rows } = csvParts(content);
    expect(labels).toEqual(visibleHeaders());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('M2611270001');

    await user.click(importButton);
    expect(await screen.findByTestId('import-probe', {}, WAIT)).toHaveTextContent('kind=items');
  });

  it('没有导入页权限时不画导入按钮，有物品 view 的人仍能导出', async () => {
    const user = userEvent.setup();
    await renderAt('/items', itemViewer);
    const exportButton = await screen.findByRole('button', { name: L.listExport }, WAIT);
    expect(screen.queryByRole('button', { name: L.listImport })).toBeNull();
    await user.click(exportButton);
    await waitFor(() => expect(csv.download).toHaveBeenCalledTimes(1), WAIT);
    expect(csvParts(csv.download.mock.calls[0]![1]).rows).toHaveLength(1);
  });
});
