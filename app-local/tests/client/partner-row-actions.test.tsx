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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import CustomerDetailPage from '../../client/pages/customers/detail.js';
import CustomersPage from '../../client/pages/customers/index.js';
import CustomerNewPage from '../../client/pages/customers/new.js';
import SupplierDetailPage from '../../client/pages/suppliers/detail.js';
import SuppliersPage from '../../client/pages/suppliers/index.js';
import SupplierNewPage from '../../client/pages/suppliers/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-PUR-007 / RS-CUS-013 / RS-PUR-012：行末状态动作与绑定账号的历史记录字段。
 * 真实的应用 hook 与路由容器，只把 HTTP 换成夹具；示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const grant = (id: string, actions: string[]): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id }, actions }],
});
const supplierViewer = grant('suppliers', ['view']);
const supplierEditor = grant('suppliers', ['view', 'update']);
const customerEditor = grant('customers', ['view', 'create', 'update']);
const notFound = () => new Response(null, { status: 404 });

const supplierRow = (overrides: Record<string, unknown> = {}) => ({
  id: 's1',
  code: 'SU-20261101-0001',
  name: 'Sample Supplier Co.',
  phone: '0000',
  email: null,
  group: 'Group A',
  buyer: null,
  primaryContact: { name: 'Sample Contact Person', phone: '0000', title: 'Seller' },
  status: 'active',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});
const supplierPage = (...items: ReturnType<typeof supplierRow>[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

const customerDetail = (overrides: Record<string, unknown> = {}) => ({
  id: 'c1',
  code: 'CU-20261101-0001',
  name: 'Sample Buyer Co.',
  entity: {
    id: 'e1',
    name: 'Sample Buyer Co.',
    entityType: 'company',
    unifiedCreditCode: null,
    registeredAddress: null,
    phone: null,
    email: null,
  },
  group: null,
  salesperson: null,
  note: null,
  files: [],
  contacts: [],
  addresses: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});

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
    <>
      <span data-testid='location-pathname'>{location.pathname}</span>
      <span data-testid='location-search'>{location.search}</span>
    </>
  );
}

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/suppliers' element={<SuppliersPage />}>
          <Route path='new' element={<SupplierNewPage />} />
          <Route path=':supplierId' element={<SupplierDetailPage />} />
        </Route>
        <Route path='/customers' element={<CustomersPage />}>
          <Route path='new' element={<CustomerNewPage />} />
          <Route path=':customerId' element={<CustomerDetailPage />} />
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

const patchesToSuppliers = () =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === 'PATCH' && call.path === 'suppliers/s1');

async function liveDialog(textboxName: string): Promise<HTMLElement> {
  const field = await screen.findByRole('textbox', { name: textboxName }, WAIT);
  return field.closest<HTMLElement>('[role="dialog"]')!;
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

afterEach(() => vi.unstubAllGlobals());

describe('RS-PUR-007 供应商行末状态动作', () => {
  it('有 suppliers.update 时菜单含设为隐藏与推荐；点击只写对应的键，列表状态标记随之变化', async () => {
    const flags = { hiddenFromMall: false, isRecommended: false };
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'suppliers')
        return supplierPage(supplierRow({ ...flags }));
      if (call.method === 'PATCH' && call.path === 'suppliers/s1') {
        Object.assign(flags, call.json);
        return supplierRow({ ...flags });
      }
      return notFound();
    };
    await renderAt('/suppliers', supplierEditor);
    // 先等到真实行，不拿骨架或加载占位冒充列表。
    expect(await screen.findByText('Sample Supplier Co.', {}, WAIT)).toBeVisible();

    const trigger = screen.getByRole('button', { name: 'Actions for Sample Supplier Co.' });
    await userEvent.click(trigger);
    const hide = await screen.findByRole('menuitem', { name: 'Hide from mall' }, WAIT);
    expect(await screen.findByRole('menuitem', { name: 'Recommend' }, WAIT)).toBeVisible();

    await userEvent.click(hide);
    await waitFor(
      () => expect(patchesToSuppliers().map((call) => call.json)).toEqual([
        { hiddenFromMall: true },
      ]),
      WAIT,
    );
    expect(flags.hiddenFromMall).toBe(true);
    expect(flags.isRecommended).toBe(false);
    // 隐藏徽标只在回读列表之后出现；等待它，而不是点完就同步断言。
    expect(await screen.findByText('Hidden', {}, WAIT)).toBeVisible();

    await userEvent.click(
      await screen.findByRole('button', { name: 'Actions for Sample Supplier Co.' }, WAIT),
    );
    const recommend = await screen.findByRole('menuitem', { name: 'Recommend' }, WAIT);
    await userEvent.click(recommend);
    await waitFor(() => expect(patchesToSuppliers()).toHaveLength(2), WAIT);
    expect(patchesToSuppliers()[1]?.json).toEqual({ isRecommended: true });
    expect(await screen.findByText('Recommended', {}, WAIT)).toBeVisible();
  }, 30_000);

  it('没有 suppliers.update 时连行末菜单触发器都不出现', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'suppliers'
        ? supplierPage(supplierRow())
        : notFound();
    await renderAt('/suppliers', supplierViewer);
    expect(await screen.findByText('Sample Supplier Co.', {}, WAIT)).toBeVisible();
    // 断言入口本身，不断言展开后的菜单项 —— 门失效时菜单根本不会展开。
    expect(
      screen.queryByRole('button', { name: 'Actions for Sample Supplier Co.' }),
    ).toBeNull();
  });
});

describe('RS-PUR-012（部分）供应商列表绑定账号列', () => {
  it('列表有绑定账号列并显示所记录的账号标识', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'suppliers'
        ? supplierPage(supplierRow({ legacyAccount: 'BZ-SUP-4477' }))
        : notFound();
    await renderAt('/suppliers', supplierViewer);
    expect(await screen.findByText('Sample Supplier Co.', {}, WAIT)).toBeVisible();
    expect(
      screen.getByRole('columnheader', { name: 'Bound account' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('BZ-SUP-4477', {}, WAIT)).toBeVisible();
  });
});

describe('RS-CUS-013 客户绑定账号字段', () => {
  it('新建表单可录入绑定账号，提交时带上录入值', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'customers') {
        created = call.json;
        return customerDetail({ id: 'c9' });
      }
      if (call.method === 'GET' && call.path === 'customers/c9')
        return customerDetail({ id: 'c9', legacyAccount: 'BZ-CUS-9911' });
      return notFound();
    };
    await renderAt('/customers/new', customerEditor);
    const dialog = await liveDialog('Name');
    const account = await within(dialog).findByRole(
      'textbox', { name: 'Bound account' }, WAIT,
    );
    await userEvent.type(account, 'BZ-CUS-9911');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Sample New Buyer');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ legacyAccount: 'BZ-CUS-9911' });
  }, 30_000);

  it('详情显示所录的绑定账号值', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers/c1'
        ? customerDetail({ legacyAccount: 'BZ-CUS-9911' })
        : notFound();
    await renderAt('/customers/c1', customerEditor);
    const drawer = await screen.findByRole('dialog', { name: /Sample Buyer Co\./ }, WAIT);
    expect(await within(drawer).findByText('Bound account', {}, WAIT)).toBeVisible();
    expect(within(drawer).getByText('BZ-CUS-9911')).toBeVisible();
  }, 30_000);
});
