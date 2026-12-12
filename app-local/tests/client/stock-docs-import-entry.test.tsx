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
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import InboundOrderNewPage from '../../client/pages/inbound-orders/new.js';
import OutboundOrderNewPage from '../../client/pages/outbound-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-INV-006：新建单据表单的明细区给出导入入口。解析行端点把物料与仓库编码解析成 id，
 * 文件里的行直接填进当前表单；整单导入（一行一张草稿单）仍保留在同一个明细区。
 * 示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const at = '2026-11-27T10:30:00.000Z';
/** 仓管：有建单权限（inventory.stockWrite），但没有系统设置导入页的权限。 */
const keeper: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'inventory' },
      actions: ['stockView', 'stockWrite', 'warehouseView'],
    },
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};
/** 只读库存：没有写权限，表单本身都不给。 */
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'inventory' }, actions: ['stockView', 'warehouseView'] },
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};
/** 整单导入只在系统设置露出，服务端也只给 root。 */
const root: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const item = {
  id: 'i1',
  code: 'M001',
  name: 'Sample Sheet Metal',
  spec: '1.5mm',
  itemType: 'material',
  categoryCode: 'RAW',
  unitCode: 'KG',
  status: 'active',
  legacyCode: null,
  note: null,
  createdById: 'u1',
  createdAt: at,
  updatedAt: at,
};
const warehouse = {
  id: 'w1',
  code: 'WH01',
  name: 'Sample Warehouse',
  status: 'active',
  note: '',
  createdAt: at,
  updatedAt: at,
};
const pageOf = <T,>(items: readonly T[]) => ({
  items: [...items],
  total: items.length,
  page: 1,
  pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });
const lookups = (call: ApiCall): unknown => {
  if (call.method === 'GET' && call.path === 'items') return pageOf([item]);
  if (call.method === 'GET' && call.path === 'warehouses')
    return pageOf([warehouse]);
  return notFound();
};

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return (
    <span data-testid='location'>
      {location.pathname}
      {location.search}
    </span>
  );
}

async function renderAt(route: string, grants: AuthorizationSnapshot = keeper) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/inbound-orders'>
          <Route path='new' element={<InboundOrderNewPage />} />
        </Route>
        <Route path='/outbound-orders'>
          <Route path='new' element={<OutboundOrderNewPage />} />
        </Route>
        <Route path='/settings/imports' element={<p>Imports page</p>} />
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

/** 明细区是唯一的：先等到标题出现，再在它的 section 里找入口，避免断言空 DOM。 */
async function linesSection() {
  const heading = await screen.findByRole('heading', { name: 'Lines' }, WAIT);
  const section = heading.closest('section');
  expect(section).not.toBeNull();
  return section as HTMLElement;
}

const calls = (path: string): ApiCall[] =>
  api.mock.calls.map(([call]) => call).filter((call) => call.path === path);

// jsdom 的 FormData 与 Request 序列化不兼容；夹具只按 method/path 记录，body 不进 Request。
beforeEach(() => {
  const NativeRequest = globalThis.Request;
  vi.stubGlobal('Request', class extends NativeRequest {
    public constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(input, init?.body instanceof FormData ? { ...init, body: undefined } : init);
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  sessionStorage.clear();
  api.mockClear();
  getSession.mockClear();
  answer = lookups;
});

describe('RS-INV-006 单据表单导入入口', () => {
  it('① 入库单新建表单的明细区有导入明细入口', async () => {
    await renderAt('/inbound-orders/new');
    const section = await linesSection();
    expect(
      await within(section).findByRole(
        'button',
        { name: 'Import lines from file' },
        WAIT,
      ),
    ).toBeInTheDocument();
  });

  it('① 出库单新建表单的明细区也有导入明细入口', async () => {
    await renderAt('/outbound-orders/new');
    const section = await linesSection();
    expect(
      await within(section).findByRole(
        'button',
        { name: 'Import lines from file' },
        WAIT,
      ),
    ).toBeInTheDocument();
  });

  it('① 仓管有建单权限就能看到行导入；整单导入仍只给 root', async () => {
    await renderAt('/inbound-orders/new', keeper);
    const section = await linesSection();
    expect(await screen.findByText('1 line(s)', {}, WAIT)).toBeInTheDocument();
    expect(
      within(section).getByRole('button', { name: 'Import lines from file' }),
    ).toBeInTheDocument();
    expect(
      within(section).getByRole('link', { name: 'Download template' }),
    ).toBeInTheDocument();
    // 整单导入会跳到 root-only 的设置页，业务角色不该看到这个入口。
    expect(
      within(section).queryByRole('button', { name: 'Import whole documents' }),
    ).not.toBeInTheDocument();
  });

  it('① 只读库存看不到行导入：表单本身就不给写', async () => {
    await renderAt('/inbound-orders/new', viewer);
    expect(await screen.findByText(enUS.erp.form.noWrite, {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Import lines from file' }),
    ).not.toBeInTheDocument();
  });

  it('② 明细模板可下载，整单导入入口仍在且带上 stockDocs 种类', async () => {
    await renderAt('/inbound-orders/new', root);
    const section = await linesSection();
    const template = await within(section).findByRole('link', {
      name: 'Download template',
    }, WAIT);
    expect(template).toHaveAttribute('download', 'stockDocLines.csv');
    expect(template.getAttribute('href') ?? '').toContain('import-samples/stockDocLines.csv');

    const wholeDoc = await within(section).findByRole(
      'button',
      { name: 'Import whole documents' },
      WAIT,
    );
    await waitFor(() => expect(wholeDoc).toBeEnabled(), WAIT);
    await userEvent.click(wholeDoc);

    await waitFor(
      () =>
        expect(screen.getByTestId('location').textContent).toBe(
          '/settings/imports?kind=stockDocs',
        ),
      WAIT,
    );
    expect(await screen.findByText('Imports page', {}, WAIT)).toBeVisible();
  });

  it('③ 从文件导入明细：解析行带出物料与仓库 id，不在已加载列表里也显示名称', async () => {
    await renderAt('/inbound-orders/new');
    const section = await linesSection();
    // 预览里回来的物料与仓库都不在 GET 列表里，用来证明页面把解析结果并进了显示。
    answer = (call: ApiCall) => {
      if (call.method === 'POST' && call.path === 'imports/stockDocLines/parse') return {
        token: 'tok-1',
        rowCount: 1,
        headers: ['itemCode', 'warehouseCode', 'qty', 'batchNo', 'taxRate', 'note'],
        issues: [],
        preview: {
          rows: [{
            row: 2,
            values: {
              itemCode: 'M-20261204-0009',
              warehouseCode: 'IMP-WH',
              qty: '3',
              batchNo: 'B-IMP',
              taxRate: '13',
              note: '导入备注',
            },
            ids: { itemId: 'i9', warehouseId: 'w9' },
            issues: [],
          }],
          items: [{
            id: 'i9', code: 'M-20261204-0009', name: 'Imported Bracket',
            spec: null, itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active',
          }],
          warehouses: [{ id: 'w9', code: 'IMP-WH', name: 'Imported Warehouse', status: 'active' }],
        },
      };
      return lookups(call);
    };

    // 先等到导入按钮真的渲染完（权限查询是异步的），再取同一次渲染里的文件输入。
    const importButton = await within(section).findByRole(
      'button',
      { name: 'Import lines from file' },
      WAIT,
    );
    await waitFor(() => expect(importButton).toBeEnabled(), WAIT);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input, '明细区要有隐藏的文件输入').not.toBeNull();
    const file = new File(['itemCode,warehouseCode,qty\r\nM-20261204-0009,IMP-WH,3\r\n'], 'lines.csv', {
      type: 'text/csv',
    });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(
      () => expect(calls('imports/stockDocLines/parse').length).toBe(1),
      WAIT,
    );
    expect(calls('imports/stockDocLines/parse')[0]?.query?.preview).toBe('true');
    // 原来那一行空明细被替换/保留都不影响行数断言：导入后是 1 行有内容的明细。
    await waitFor(() => expect(screen.getByText('1 line(s)')).toBeVisible(), WAIT);
    const item = await within(section).findByRole('combobox', { name: 'Item, line 1' }, WAIT);
    expect(item).toHaveTextContent('M-20261204-0009');
    expect(item).toHaveTextContent('Imported Bracket');
    const warehouse = await within(section).findByRole(
      'combobox',
      { name: 'Warehouse, line 1' },
      WAIT,
    );
    expect(warehouse).toHaveTextContent('Imported Warehouse');
    expect(screen.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveValue('3');
    expect(screen.getByRole('textbox', { name: 'Batch, line 1' })).toHaveValue('B-IMP');
    expect(screen.getByRole('textbox', { name: 'Line note, line 1' })).toHaveValue('导入备注');
  });

  it('③ 回归：手工加行、删行仍然改变明细行数', async () => {
    await renderAt('/inbound-orders/new');
    const section = await linesSection();
    expect(await screen.findByText('1 line(s)', {}, WAIT)).toBeInTheDocument();

    const add = await within(section).findByRole(
      'button',
      { name: 'Add line' },
      WAIT,
    );
    await waitFor(() => expect(add).toBeEnabled(), WAIT);
    await userEvent.click(add);
    await waitFor(() => expect(screen.getByText('2 line(s)')).toBeVisible(), WAIT);
    expect(
      await within(section).findByRole('combobox', { name: 'Item, line 2' }, WAIT),
    ).toBeInTheDocument();

    const remove = await within(section).findByRole(
      'button',
      { name: 'Remove line 1' },
      WAIT,
    );
    await waitFor(() => expect(remove).toBeEnabled(), WAIT);
    await userEvent.click(remove);
    await waitFor(() => expect(screen.getByText('1 line(s)')).toBeVisible(), WAIT);
    expect(
      within(section).queryByRole('combobox', { name: 'Item, line 2' }),
    ).not.toBeInTheDocument();
  });
});
