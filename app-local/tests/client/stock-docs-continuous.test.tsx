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
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import InboundOrdersPage from '../../client/pages/inbound-orders/index.js';
import InboundOrderDetailPage from '../../client/pages/inbound-orders/detail.js';
import InboundOrderNewPage from '../../client/pages/inbound-orders/new.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-071 条目 7：出入库单新建页的「连续新建」默认勾选，保存后留在同类新单表单，
 * 保留仓库与经办人；取消勾选后保存进入该单详情。
 */
const T = 15_000;
const WAIT = { timeout: T };
const permission = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const keeper: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    permission('inventory', [
      'stockView',
      'stockWrite',
      'stockPost',
      'stockVoid',
      'warehouseView',
    ]),
    permission('items', ['view']),
  ],
};
const notFound = () => new Response(null, { status: 404 });
const at = '2026-11-27T10:30:00.000Z';
const item = {
  id: 'i1', code: 'M001', name: 'Sample Sheet Metal', spec: '1.5mm',
  itemType: 'material', categoryCode: 'RAW', unitCode: 'KG', status: 'active',
  legacyCode: null, note: null, createdById: 'u1', createdAt: at, updatedAt: at,
};
const warehouse = {
  id: 'w1', code: 'WH01', name: 'Sample Warehouse', status: 'active',
  note: '', createdAt: at, updatedAt: at,
};
const created = {
  id: 'd9',
  docNo: 'RK-20261127-0009',
  docType: 'in',
  reason: 'other_in',
  status: 'draft',
  remark: '',
  sourceType: null,
  sourceId: null,
  createdById: 'u1',
  postedAt: null,
  postedById: null,
  createdAt: at,
  updatedAt: at,
  lines: [{ id: 'l1', docId: 'd9', itemId: 'i1', warehouseId: 'w1', batchNo: '', qty: 12.5 }],
  files: [],
};
const pageOf = <T2,>(items: readonly T2[]) => ({
  items: [...items], total: items.length, page: 1, pageSize: 20,
});
const lookups = (call: ApiCall): unknown => {
  if (call.method === 'GET' && call.path === 'items') return pageOf([item]);
  if (call.method === 'GET' && call.path === 'warehouses') return pageOf([warehouse]);
  return notFound();
};

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname}</span>;
}

async function renderAt(route: string) {
  permissions = keeper;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/inbound-orders' element={<InboundOrdersPage />}>
          <Route path='new' element={<InboundOrderNewPage />} />
          <Route path=':docId' element={<InboundOrderDetailPage />} />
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
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const calls = (method: string, path: string) =>
  api.mock.calls.map(([call]) => call).filter((call) => call.method === method && call.path === path);

async function fillLine() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('combobox', { name: 'Item, line 1' }, WAIT));
  await user.click(await screen.findByRole('option', { name: 'M001 Sample Sheet Metal' }, WAIT));
  await user.click(await screen.findByRole('combobox', { name: 'Warehouse, line 1' }, WAIT));
  await user.click(await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT));
  await user.type(
    await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    '12.5',
  );
  return user;
}

beforeEach(() => {
  sessionStorage.clear();
  api.mockClear();
  getSession.mockClear();
  answer = lookups;
});

describe('R-071 条目 7：连续新建', () => {
  it('默认勾选：保存后留在新建页，保留仓库，换一张干净的表单', async () => {
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'stock-docs') return created;
      return lookups(call);
    };
    await renderAt('/inbound-orders/new');
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    const continuous = await screen.findByRole(
      'checkbox', { name: 'Create another after saving' }, WAIT,
    );
    expect(continuous).toBeChecked();

    const user = await fillLine();
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(calls('POST', 'stock-docs')).toHaveLength(1), WAIT);
    expect(calls('POST', 'stock-docs')[0]?.json).toMatchObject({
      docType: 'in',
      reason: 'other_in',
      lines: [{ itemId: 'i1', warehouseId: 'w1', qty: 12.5 }],
    });
    // 不跳详情，留在新建页。
    expect(screen.getByTestId('location')).toHaveTextContent('/inbound-orders/new');
    // 仓库保留，物料与数量清空。
    await waitFor(() => {
      expect(
        screen.getByRole('combobox', { name: 'Warehouse, line 1' }).textContent,
      ).toContain('Sample Warehouse');
      expect(
        screen.getByRole('combobox', { name: 'Item, line 1' }).textContent,
      ).not.toContain('M001');
      expect(
        screen.getByRole('textbox', { name: 'Quantity, line 1' }),
      ).toHaveValue('');
    }, WAIT);
    expect(screen.getByRole('checkbox', { name: 'Create another after saving' })).toBeChecked();
  });

  it('取消勾选：保存后进入该单详情', async () => {
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'stock-docs') return created;
      if (call.method === 'GET' && call.path === 'stock-docs/d9') return created;
      return lookups(call);
    };
    await renderAt('/inbound-orders/new');
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('checkbox', { name: 'Create another after saving' }, WAIT),
    );
    await fillLine();
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/inbound-orders/d9'),
      WAIT,
    );
  });
});
