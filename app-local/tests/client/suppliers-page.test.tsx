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
import type { SuppliersClient } from '../../client/pages/suppliers/client.js';
import type { ContactRow, SupplierFormValues } from '../../client/pages/suppliers/model.js';
import { emptySupplierForm } from '../../client/pages/suppliers/model.js';
import { emptySavedRows, saveRows } from '../../client/pages/suppliers/save-rows.js';
import SupplierDetailPage from '../../client/pages/suppliers/detail.js';
import SuppliersPage from '../../client/pages/suppliers/index.js';
import SupplierNewPage from '../../client/pages/suppliers/new.js';
import SupplierEditPage from '../../client/pages/suppliers/edit.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-096 第四片供应商页。真实的应用 hook 与路由容器，只把 HTTP 换成夹具；示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const grant = (id: string, actions: string[]): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id }, actions }],
});
const supplierGrant = (...actions: string[]) => grant('suppliers', actions);
const purchase = supplierGrant('view', 'create', 'update');
const purchaseViewer = supplierGrant('view');
const nobody: AuthorizationSnapshot = { unrestricted: false, permissions: [] };
const withOrders: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'suppliers' }, actions: ['view'] },
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: ['view'] },
  ],
};
const withLogs: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'suppliers' }, actions: ['view'] },
    { resource: { type: 'composite', id: 'operationLogs' }, actions: ['query'] },
  ],
};
const notFound = () => new Response(null, { status: 404 });

const detail = (overrides: Record<string, unknown> = {}) => ({
  id: 's1',
  code: 'SU-20261101-0001',
  name: 'Sample Supplier Co.',
  entity: {
    id: 'e1',
    name: 'Sample Supplier Co.',
    entityType: 'company',
    unifiedCreditCode: null,
    registeredAddress: null,
    phone: null,
    email: null,
  },
  group: null,
  buyer: null,
  payeeAccountNo: null,
  payeeBankName: null,
  payeeBankCode: null,
  note: null,
  status: 'active',
  legalPerson: null,
  customFields: null,
  files: [],
  contacts: [
    {
      id: 'ct1',
      name: 'Sample Contact Person',
      title: 'Seller',
      phone: '0000',
      email: null,
      isPrimary: true,
    },
  ],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 's1',
  code: 'SU-20261101-0001',
  name: 'Sample Supplier Co.',
  phone: '0000',
  email: null,
  group: 'Group A',
  buyer: { userId: 'buyer1', name: 'Sample Buyer' },
  primaryContact: { name: 'Sample Contact Person', phone: '0000', title: 'Seller' },
  status: 'active',
  relatedOrderCount: 7,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});
const page = (...items: ReturnType<typeof row>[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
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
          <Route path=':supplierId' element={<SupplierDetailPage />}>
            <Route path='edit' element={<SupplierEditPage />} />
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
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const posts = () =>
  api.mock.calls.map(([call]) => call).filter((call) => call.method === 'POST');
const listGets = () =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === 'GET' && call.path === 'suppliers');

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

/** jsdom 没有布局：按查询串回答断点，桌面认 min-width，手机认 max-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

describe('R-096 第四片 供应商页', () => {
  it('桌面新建：焦点落在第一个必填文本框', async () => {
    viewport(1024);
    await renderAt('/suppliers/new', purchase);
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    expect(name, '桌面要标出被自动聚焦的首个必填文本框').toHaveAttribute('data-autofocus');
    await waitFor(() => expect(document.activeElement).toBe(name), WAIT);
  });

  it('手机新建：不自动聚焦，避免键盘挡住正文', async () => {
    viewport(375);
    await renderAt('/suppliers/new', purchase);
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    await waitFor(() => expect(screen.getByRole('dialog')).toBeVisible(), WAIT);
    // jsdom 里 Radix 自己也会聚焦首个可聚焦项；区分「我们的自动聚焦」只看标记。
    expect(name, '手机不标自动聚焦').not.toHaveAttribute('data-autofocus');
  });

  it('lists the designed columns and the related-orders link with purchaseOrders.view', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'suppliers' ? page(row()) : notFound();
    await renderAt('/suppliers', withOrders);

    expect(await screen.findByText('Sample Supplier Co.', {}, WAIT)).toBeVisible();
    // 列：编号、名称、联系人、供应商分组、联系电话、电子邮箱、职务、采购员、状态、关联订单。
    for (const header of [
      'Code', 'Name', 'Contact', 'Supplier group', 'Phone', 'Email',
      'Title', 'Buyer', 'Status', 'Related orders',
    ])
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Related orders (7)' }),
    ).toHaveAttribute('href', '/purchase-orders?supplierId=s1');
  });

  it('renders no related-orders button and no count without purchaseOrders.view', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'suppliers' ? page(row()) : notFound();
    await renderAt('/suppliers', purchaseViewer);

    expect(await screen.findByText('Sample Supplier Co.', {}, WAIT)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull(), WAIT);
    expect(screen.queryByText('Related orders')).toBeNull();
    expect(screen.queryByText(/\b7\b/)).toBeNull();
  });

  it('does not request the supplier list without suppliers.view', async () => {
    await renderAt('/suppliers', nobody);

    // 先等到列表进入无权状态，再断言请求没发出去（不拿同步查询冒充等待）。
    expect(await screen.findByText('Access denied', {}, WAIT)).toBeVisible();
    expect(listGets()).toHaveLength(0);
  });

  it('采购员下拉先输入再搜索：输入前不发请求，请求带 q', async () => {
    answer = (call) => {
      if (call.path === 'person-options') {
        const q = String(call.query?.q ?? '').toLowerCase();
        const items = q === ''
          ? []
          : [{ userId: 'u-buyer', name: 'Sam Buyer', departmentId: null, departmentName: null }];
        return { items, total: items.length, page: 1, pageSize: 20 };
      }
      return notFound();
    };
    const grants: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [...purchase.permissions, ...grant('bizOptions', ['view']).permissions],
    };
    await renderAt('/suppliers/new', grants);
    const dialog = await liveDialog('Name');
    const combo = await within(dialog).findByRole('combobox', { name: 'Buyer' });
    const personCalls = (): { query?: Record<string, unknown> }[] =>
      api.mock.calls
        .map(([call]) => call as { path: string; query?: Record<string, unknown> })
        .filter((call) => call.path === 'person-options');
    await userEvent.click(combo);
    expect(personCalls()).toHaveLength(0);
    await userEvent.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sam',
    );
    await waitFor(() => expect(personCalls().at(-1)?.query?.q).toBe('Sam'), WAIT);
    await userEvent.click(await screen.findByRole('option', { name: 'Sam Buyer' }, WAIT));
  });

  it('adds and removes contact rows in the form', async () => {
    await renderAt('/suppliers/new', purchase);
    const dialog = await liveDialog('Name');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    expect(await within(dialog).findByRole('textbox', { name: 'Name 1' }, WAIT)).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    expect(await within(dialog).findByRole('textbox', { name: 'Name 2' }, WAIT)).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove contact 2' }));
    await waitFor(
      () => expect(within(dialog).queryByRole('textbox', { name: 'Name 2' })).toBeNull(),
      WAIT,
    );
  });

  it('P0 联系人小表：桌面是带列头的表格，姓名列带必填星号，社媒类型与账号相邻成列', async () => {
    viewport(1440);
    await renderAt('/suppliers/new', purchase);
    const dialog = await liveDialog('Name');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    const table = await within(dialog).findByRole('table', {}, WAIT);
    expect(
      within(table).getAllByRole('columnheader').map((cell) => cell.textContent),
    ).toEqual([
      'Primary contact',
      'Name*',
      'Phone',
      'Email',
      'Social media type',
      'Social media account',
      'Department',
      'Title',
      'Decision role',
      'Actions',
    ]);
    const socialType = within(table).getByRole('combobox', { name: 'Social media type 1' });
    const socialAccount = within(table).getByRole('textbox', {
      name: 'Social media account 1',
    });
    expect(socialType.closest('td')!.nextElementSibling).toBe(socialAccount.closest('td'));
  });

  it('P0 联系人小表：窄屏退化为卡片，每个字段前有可见标签', async () => {
    viewport(375);
    await renderAt('/suppliers/new', purchase);
    const dialog = await liveDialog('Name');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    const card = await within(dialog).findByRole('group', { name: 'Contact 1' }, WAIT);
    expect(within(dialog).queryByRole('table')).toBeNull();
    for (const label of [
      'Primary contact', 'Name', 'Phone', 'Email',
      'Social media type', 'Social media account', 'Department', 'Title', 'Decision role',
    ])
      expect(within(card).getByText(label)).toBeVisible();
    expect(within(card).getByRole('textbox', { name: 'Name 1' })).toBeVisible();
  });

  it('P0 联系人姓名必填：空白行提交时该格标红并留在表单', async () => {
    viewport(1440);
    await renderAt('/suppliers/new', purchase);
    const dialog = await liveDialog('Name');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Name' }), 'Sample New Supplier',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    const name = await within(dialog).findByRole('textbox', { name: 'Name 1' }, WAIT);
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'), WAIT);
    expect(name.closest('td')).toHaveTextContent('Required.');
    expect(posts()).toHaveLength(0);
  });

  it('P0 空字典：下拉显示暂无可选值并禁止展开，旁边是去分类管理添加的链接', async () => {
    viewport(1440);
    answer = (call) =>
      call.method === 'GET' && call.path.startsWith('biz-dict')
        ? { items: [], total: 0, page: 1, pageSize: 100 }
        : notFound();
    await renderAt('/suppliers/new', purchase);
    const dialog = await liveDialog('Name');
    const group = await within(dialog).findByRole(
      'combobox', { name: 'Supplier group' }, WAIT,
    );
    await waitFor(() => expect(group).toBeDisabled(), WAIT);
    expect(group).toHaveTextContent('No values yet');
    const holder = group.closest<HTMLElement>('[data-dict-type]')!;
    expect(within(holder).getByRole('link', { name: 'Add in the business dictionary' }))
      .toHaveAttribute('href', '/biz-dict?dictType=supplier_group');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    const social = await within(dialog).findByRole(
      'combobox', { name: 'Social media type 1' }, WAIT,
    );
    await waitFor(() => expect(social).toBeDisabled(), WAIT);
    expect(social).toHaveTextContent('No values yet');
  });

  it('P0 联系人各字段随新建提交', async () => {
    viewport(1440);
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'suppliers')
        return detail({ id: 's9', contacts: [] });
      if (call.method === 'POST' && call.path === 'suppliers/s9/contacts')
        return {
          id: 'ct9', name: 'Contact Person', title: 'Seller', phone: '0000',
          email: 'seller@example.test', isPrimary: true,
          socialMediaType: 'IM', socialAccount: 'supplier-account',
          department: 'Sales', decisionRole: 'DECIDER',
        };
      if (call.method === 'GET' && call.path === 'suppliers/s9')
        return detail({ id: 's9', contacts: [] });
      if (call.method === 'GET' && call.path.startsWith('biz-dict'))
        return {
          items: [
            { code: 'IM', name: 'IM', status: 'active' },
            { code: 'DECIDER', name: 'Decider', status: 'active' },
          ],
          total: 2, page: 1, pageSize: 100,
        };
      return notFound();
    };
    await renderAt('/suppliers/new', purchase);
    const dialog = await liveDialog('Name');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Name' }), 'Sample New Supplier',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    await userEvent.type(
      await within(dialog).findByRole('textbox', { name: 'Name 1' }, WAIT), 'Contact Person',
    );
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Title 1' }), 'Seller');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Phone 1' }), '0000');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Email 1' }), 'seller@example.test',
    );
    await userEvent.click(
      within(dialog).getByRole('combobox', { name: 'Social media type 1' }),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'IM' }, WAIT));
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Social media account 1' }), 'supplier-account',
    );
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Department 1' }), 'Sales',
    );
    await userEvent.click(
      within(dialog).getByRole('combobox', { name: 'Decision role 1' }),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'Decider' }, WAIT));
    await userEvent.click(
      within(dialog).getByRole('checkbox', { name: 'Set as primary contact 1' }),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));

    await waitFor(
      () => expect(posts().some((call) => call.path === 'suppliers/s9/contacts')).toBe(true),
      WAIT,
    );
    expect(posts().find((call) => call.path === 'suppliers/s9/contacts')?.json).toEqual({
      name: 'Contact Person',
      title: 'Seller',
      phone: '0000',
      email: 'seller@example.test',
      isPrimary: true,
      socialMediaType: 'IM',
      socialAccount: 'supplier-account',
      department: 'Sales',
      decisionRole: 'DECIDER',
    });
  });

  it('P0 编辑联系人：清空姓名保存被拦，该格标红', async () => {
    viewport(1440);
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'suppliers/s1') return detail();
      if (call.method === 'GET' && call.path.startsWith('biz-dict'))
        return {
          items: [{ code: 'IM', name: 'IM', status: 'active' }],
          total: 1, page: 1, pageSize: 100,
        };
      return notFound();
    };
    await renderAt('/suppliers/s1/edit', purchase);
    const name = await screen.findByRole('textbox', { name: 'Name 1' }, WAIT);
    const dialog = name.closest<HTMLElement>('[role="dialog"]')!;
    await userEvent.clear(name);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'), WAIT);
    expect(name.closest('td')).toHaveTextContent('Required.');
    expect(
      api.mock.calls
        .map(([call]) => call)
        .filter((call) => call.method === 'PATCH'),
    ).toEqual([]);
  });

  it('P0 联系人各字段保存后回读：编辑表单逐列回填，保存发送全部列', async () => {
    viewport(1440);
    const contacts = [{
      id: 'ct1',
      name: 'Sample Contact Person',
      title: 'Seller',
      phone: '0000',
      email: 'seller@example.test',
      isPrimary: true,
      socialMediaType: 'IM',
      socialAccount: 'supplier-account',
      department: 'Sales',
      decisionRole: 'DECIDER',
    }];
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'suppliers/s1')
        return detail({ contacts });
      if (call.method === 'PATCH' && call.path === 'suppliers/s1')
        return detail({ contacts });
      if (call.method === 'PATCH' && call.path === 'suppliers/s1/contacts/ct1')
        return contacts[0];
      if (call.method === 'GET' && call.path.startsWith('biz-dict'))
        return {
          items: [
            { code: 'IM', name: 'IM', status: 'active' },
            { code: 'DECIDER', name: 'Decider', status: 'active' },
          ],
          total: 2, page: 1, pageSize: 100,
        };
      return notFound();
    };
    await renderAt('/suppliers/s1/edit', purchase);
    const name = await screen.findByRole('textbox', { name: 'Name 1' }, WAIT);
    const dialog = name.closest<HTMLElement>('[role="dialog"]')!;
    expect(name).toHaveValue('Sample Contact Person');
    expect(within(dialog).getByRole('textbox', { name: 'Phone 1' })).toHaveValue('0000');
    expect(within(dialog).getByRole('textbox', { name: 'Email 1' })).toHaveValue(
      'seller@example.test',
    );
    expect(within(dialog).getByRole('textbox', { name: 'Department 1' })).toHaveValue('Sales');
    expect(
      within(dialog).getByRole('combobox', { name: 'Social media type 1' }),
    ).toHaveTextContent('IM');
    expect(
      within(dialog).getByRole('combobox', { name: 'Decision role 1' }),
    ).toHaveTextContent('Decider');
    expect(
      within(dialog).getByRole('textbox', { name: 'Social media account 1' }),
    ).toHaveValue('supplier-account');
    expect(
      within(dialog).getByRole('checkbox', { name: 'Set as primary contact 1' }),
    ).toBeChecked();

    await userEvent.clear(within(dialog).getByRole('textbox', { name: 'Department 1' }));
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Department 1' }), 'Procurement',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const patches = api.mock.calls
        .map(([call]) => call)
        .filter(
          (call) => call.method === 'PATCH' && call.path === 'suppliers/s1/contacts/ct1',
        );
      expect(patches.map((call) => call.json)).toEqual([{
        name: 'Sample Contact Person',
        title: 'Seller',
        phone: '0000',
        email: 'seller@example.test',
        isPrimary: true,
        socialMediaType: 'IM',
        socialAccount: 'supplier-account',
        department: 'Procurement',
        decisionRole: 'DECIDER',
      }]);
    }, WAIT);
  });

  it('creates the profile then each row, and stays on the page naming rows that failed', async () => {
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'suppliers')
        return detail({ id: 's9' });
      if (call.method === 'POST' && call.path === 'suppliers/s9/contacts') {
        if (String((call.json as { name?: string })?.name) === 'Second Person')
          return Response.json(
            {
              error: {
                message: 'bad contact',
                reason: 'SUPPLIER_CONTACT_INVALID',
                localizedMessage: { locale: 'en-US', message: 'Bad contact' },
              },
            },
            { status: 422 },
          );
        return { id: 'ct9', name: 'First Person', isPrimary: true, title: null, phone: null, email: null };
      }
      return notFound();
    };
    const view = await renderAt('/suppliers/new', purchase);
    const dialog = await liveDialog('Name');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Sample New Supplier');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    await userEvent.type(await within(dialog).findByRole('textbox', { name: 'Name 1' }, WAIT), 'First Person');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    await userEvent.type(await within(dialog).findByRole('textbox', { name: 'Name 2' }, WAIT), 'Second Person');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));

    expect(
      await screen.findByText(/these rows were not saved: Contacts 2/, {}, WAIT),
    ).toBeVisible();
    expect(view.toasts()).toEqual([]);
    expect(posts().map((call) => call.path)).toEqual([
      'suppliers',
      'suppliers/s9/contacts',
      'suppliers/s9/contacts',
    ]);
    expect(posts()[0]?.json).toMatchObject({ name: 'Sample New Supplier' });
    // 留在编辑页，创建的档案没有重复建。
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(posts().filter((call) => call.path === 'suppliers')).toHaveLength(1);
  });

  it('opens the new supplier detail after a successful create', async () => {
    const created = detail({ id: 's9', name: 'Sample New Supplier' });
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'suppliers') return created;
      if (call.method === 'GET' && call.path === 'suppliers/s9') return created;
      return notFound();
    };
    await renderAt('/suppliers/new', purchase);
    const dialog = await liveDialog('Name');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Sample New Supplier');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));

    // 全部行存上后落在新供应商的详情页（successTo 在对话框关掉之后走）。
    await waitFor(
      () =>
        expect(screen.getByTestId('location-pathname')).toHaveTextContent(
          /^\/suppliers\/s9$/u,
        ),
      WAIT,
    );
    expect(
      await screen.findByRole('dialog', { name: /Sample New Supplier/u }, WAIT),
    ).toBeVisible();
  });

  it('shows the shared-entity warning from the same-side flag without calling the old adapter', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'suppliers/s1'
        ? detail({ alsoCustomer: true })
        : notFound();
    await renderAt('/suppliers/s1/edit', purchase);
    expect(
      await screen.findByText(/Its name will change on the customer side too/, {}, WAIT),
    ).toBeVisible();
    expect(api.mock.calls.map(([call]) => call.path).filter((path) => path.startsWith('partners/')))
      .toEqual([]);
  });

  it('shows the detail with contacts, orders and operation log', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'suppliers/s1') return detail();
      if (call.path.startsWith('operation-logs/doc/suppliers/s1'))
        return { items: [], total: 0, page: 1, pageSize: 20 };
      return notFound();
    };
    await renderAt('/suppliers/s1', withLogs);
    const drawer = await screen.findByRole('dialog', { name: /Sample Supplier Co\./ }, WAIT);
    expect(await within(drawer).findByText('Sample Contact Person', {}, WAIT)).toBeVisible();
    expect(within(drawer).getByText('Operation log')).toBeVisible();
    expect(within(drawer).queryByText('Related orders')).toBeNull();
  });

  it('hides the operation log section without operationLogs.query', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'suppliers/s1' ? detail() : notFound();
    await renderAt('/suppliers/s1', purchaseViewer);
    const drawer = await screen.findByRole('dialog', { name: /Sample Supplier Co\./ }, WAIT);
    await waitFor(() => expect(within(drawer).queryByRole('status')).toBeNull(), WAIT);
    expect(within(drawer).queryByText('Operation log')).toBeNull();
  });

  it('R-015 第三批: 表单出现法人姓名与自定义区；保存把法人、每组名称值与附件 id 发全', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'suppliers') {
        created = call.json;
        return detail({ id: 's9' });
      }
      if (call.method === 'GET' && call.path === 'suppliers/s9') return detail({ id: 's9' });
      return notFound();
    };
    viewport(1024);
    await renderAt('/suppliers/new', purchase);
    const dialog = await liveDialog('Name');

    // 法人姓名与「自定义」区都在表单上；附件区跟着自定义区（共用一条上传口）。
    const legalPerson = await within(dialog).findByRole('textbox', { name: 'Legal person' }, WAIT);
    await userEvent.type(legalPerson, 'Sample Legal Person');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add field' }));
    await userEvent.type(
      await within(dialog).findByRole('textbox', { name: 'Field name 1' }, WAIT),
      'Tax rate',
    );
    await userEvent.type(
      await within(dialog).findByRole('textbox', { name: 'Field value 1' }, WAIT),
      '13%',
    );
    expect(await within(dialog).findByText('Supplier attachments', {}, WAIT)).toBeVisible();

    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Sample Replica Supplier');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    // 请求体的键逐个断言：法人姓名、自定义字段整组、附件 id（空组发 null 清掉旧值）。
    expect(created).toMatchObject({
      legalPerson: 'Sample Legal Person',
      customFields: [{ name: 'Tax rate', value: '13%' }],
      fileIds: [],
    });
  }, 30_000);

  it('R-015 第三批: 详情逐组显示自定义字段与附件；无 expenses.create 不画付款', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'suppliers/s1'
        ? detail({
            legalPerson: 'Sample Legal Person',
            customFields: [{ name: 'Tax rate', value: '13%' }],
            files: [{ id: 'f1', name: 'supplier.pdf', contentType: 'application/pdf', size: 21 }],
          })
        : notFound();
    await renderAt('/suppliers/s1', purchaseViewer);
    const drawer = await screen.findByRole('dialog', { name: /Sample Supplier Co\./ }, WAIT);
    // 法人与每组「名称 → 值」都在详情上。
    expect(await within(drawer).findByText('Sample Legal Person', {}, WAIT)).toBeVisible();
    expect(within(drawer).getByText('Tax rate')).toBeVisible();
    expect(within(drawer).getByText('13%')).toBeVisible();
    expect(within(drawer).getByText('supplier.pdf')).toBeVisible();
    // 采购只有 suppliers.view：没有 expenses.create，付款按钮不画。
    expect(within(drawer).queryByTestId('supplier-pay-button')).toBeNull();
  }, 30_000);

  it('R-015 第三批: 有 expenses.create 才有付款；点了带着 supplierId 进支出新建页', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'suppliers/s1' ? detail() : notFound();
    const withPay: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        { resource: { type: 'composite', id: 'suppliers' }, actions: ['view'] },
        { resource: { type: 'composite', id: 'expenses' }, actions: ['create'] },
      ],
    };
    await renderAt('/suppliers/s1', withPay);
    const drawer = await screen.findByRole('dialog', { name: /Sample Supplier Co\./ }, WAIT);
    const pay = await within(drawer).findByTestId('supplier-pay-button', {}, WAIT);
    expect(pay).toHaveTextContent('Pay');
    await userEvent.click(pay);
    await waitFor(() => {
      expect(screen.getByTestId('location-pathname')).toHaveTextContent('/expenses/new');
      expect(screen.getByTestId('location-search')).toHaveTextContent('supplierId=s1');
    }, WAIT);
  }, 30_000);

  it('R-015 第三批: 列表筛选面板出现展示状态与自定义字段，写入 URL 与取数', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'suppliers' ? page(row()) : notFound();
    await renderAt('/suppliers', purchaseViewer);
    expect(await screen.findByText('Sample Supplier Co.', {}, WAIT)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: /^Filters/ }));

    const panel = document.querySelector<HTMLElement>(
      '[data-slot="data-table-filter-panel"]',
    )!;
    for (const label of ['Display status', 'Custom field name', 'Custom field value'])
      expect(await within(panel).findByText(label, {}, WAIT)).toBeVisible();

    await userEvent.click(screen.getByRole('combobox', { name: 'Display status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Deactivated' }, WAIT));
    await waitFor(
      () => expect(screen.getByTestId('location-search')).toHaveTextContent('displayStatus=inactive'),
      WAIT,
    );
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Custom field name' }),
      'Tax rate',
    );
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Custom field value' }),
      '13%',
    );
    await waitFor(() => {
      const search = screen.getByTestId('location-search');
      expect(search).toHaveTextContent('customFieldName=Tax+rate');
      expect(search).toHaveTextContent('customFieldValue=13%25');
    }, WAIT);
    const last = listGets().at(-1);
    expect(last?.query).toMatchObject({
      displayStatus: 'inactive',
      customFieldName: 'Tax rate',
      customFieldValue: '13%',
    });
  }, 30_000);
});

describe('RS-PUR-005 供应商列表导入导出', () => {
  const importGrants: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      { resource: { type: 'composite', id: 'suppliers' }, actions: ['view'] },
      { resource: { type: 'page', id: 'imports' }, actions: ['access'] },
    ],
  };

  beforeEach(() => {
    answer = (call: ApiCall) =>
      call.path === 'suppliers' ? page(row()) : notFound();
  });

  it('列表露出导入与导出按钮，导出生成含样例行的 CSV', async () => {
    const created = vi.fn(() => 'blob:csv');
    Object.defineProperty(URL, 'createObjectURL', { value: created, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true });
    await renderAt('/suppliers', importGrants);
    await screen.findByText('Sample Supplier Co.', {}, WAIT);

    const importButton = screen.getByRole('button', { name: 'Import' });
    const exportButton = screen.getByRole('button', { name: 'Export' });
    await userEvent.click(exportButton);

    await waitFor(() => expect(created).toHaveBeenCalledTimes(1), WAIT);
    const blob = created.mock.calls[0]?.[0] as Blob;
    expect(blob).toBeInstanceOf(Blob);
    const text = await blob.text();
    expect(text).toContain('SU-20261101-0001');
    expect(text).toContain('Sample Supplier Co.');
    expect(text).toContain('Group A');

    await userEvent.click(importButton);
    await waitFor(
      () => expect(screen.getByTestId('location-search')).toHaveTextContent('kind=partners'),
      WAIT,
    );
  });

  it('没有导入页授权的会话看不到导入按钮，但导出仍在', async () => {
    await renderAt('/suppliers', purchaseViewer);
    await screen.findByText('Sample Supplier Co.', {}, WAIT);
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* P0：编辑时移除已有联系人，保存后按缺失行发 DELETE。                          */
/* -------------------------------------------------------------------------- */

describe('P0 删除已保存的供应商联系人', () => {
  it('已有行先二次确认；保存后调 DELETE，关掉对话框后详情回读不再有该行', async () => {
    let contacts = detail().contacts as Array<Record<string, unknown>>;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'suppliers/s1')
        return detail({ contacts });
      if (call.method === 'PATCH' && call.path === 'suppliers/s1')
        return detail({ contacts });
      if (call.method === 'DELETE' && call.path === 'suppliers/s1/contacts/ct1') {
        contacts = [];
        return new Response(null, { status: 204 });
      }
      return notFound();
    };
    await renderAt('/suppliers/s1/edit', purchase);
    const removeContact = await screen.findByRole(
      'button', { name: 'Remove contact 1' }, WAIT,
    );
    const dialog = removeContact.closest<HTMLElement>('[role="dialog"]')!;
    expect(within(dialog).getByRole('textbox', { name: 'Name 1' })).toHaveValue(
      'Sample Contact Person',
    );

    await userEvent.click(removeContact);
    const confirm = await screen.findByRole('alertdialog', {}, WAIT);
    expect(
      within(confirm).getByText('Remove contact "Sample Contact Person"?'),
    ).toBeVisible();
    await userEvent.click(within(confirm).getByRole('button', { name: 'Remove contact' }));
    await waitFor(
      () => expect(within(dialog).queryByRole('textbox', { name: 'Name 1' })).toBeNull(),
      WAIT,
    );

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const deletes = api.mock.calls
        .map(([call]) => call)
        .filter((call) => call.method === 'DELETE');
      expect(deletes.map((call) => call.path)).toEqual(['suppliers/s1/contacts/ct1']);
    }, WAIT);

    // 对话框关掉后详情重新取数：被删的联系人不再出现。
    await waitFor(
      () => expect(screen.queryByRole('dialog', { name: 'Edit supplier' })).toBeNull(),
      WAIT,
    );
    const drawer = await screen.findByRole('dialog', { name: /Sample Supplier Co\./ }, WAIT);
    await waitFor(
      () => expect(within(drawer).queryByText('Sample Contact Person')).toBeNull(),
      WAIT,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 前端审查 #23：供应商联系人 saveRows 与客户同构，同样要并发且失败顺序不乱。     */
/* -------------------------------------------------------------------------- */

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}

const rowT = (key: string): string => key === 'suppliers.contacts' ? 'Contacts' : key;

const contactRow = (key: string, name: string): ContactRow => ({
  key, name, title: '', phone: '', email: '', isPrimary: false,
  socialMediaType: '', socialAccount: '', department: '', decisionRole: '',
});

const fakeClient = (addContact: (id: string, input: { name: string }) => Promise<unknown>) =>
  ({ addContact, updateContact: vi.fn() }) as unknown as SuppliersClient;

describe('前端审查 #23 供应商小表 saveRows 并发', () => {
  it('并发：第一个联系人请求挂起时第二个已经发出（串行版本此时只发了一个）', async () => {
    const first = deferred<unknown>();
    const addContact = vi.fn((_id: string, input: { name: string }) =>
      input.name === 'First Person' ? first.promise : Promise.resolve({ id: 'ct2' }),
    );
    const values: SupplierFormValues = {
      ...emptySupplierForm(),
      contacts: [contactRow('k1', 'First Person'), contactRow('k2', 'Second Person')],
    };
    const running = saveRows(fakeClient(addContact), 's1', values, emptySavedRows(), rowT);
    expect(addContact).toHaveBeenCalledTimes(2);
    first.resolve({ id: 'ct1' });
    expect(await running).toEqual([]);
  });

  it('失败顺序按原顺序：第 3 行先失败、第 1 行后失败，failed 仍是 [Contacts 1, Contacts 3]', async () => {
    const gates = [deferred<void>(), deferred<void>(), deferred<void>()];
    const addContact = vi.fn((_id: string, input: { name: string }) => {
      const index = input.name === 'First Person' ? 0 : input.name === 'Second Person' ? 1 : 2;
      return gates[index].promise.then(() => {
        if (index !== 1) throw new Error('rejected row');
        return { id: `ct${index + 1}` };
      });
    });
    const values: SupplierFormValues = {
      ...emptySupplierForm(),
      contacts: [
        contactRow('k1', 'First Person'),
        contactRow('k2', 'Second Person'),
        contactRow('k3', 'Third Person'),
      ],
    };
    const running = saveRows(fakeClient(addContact), 's1', values, emptySavedRows(), rowT);
    gates[2].resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    gates[0].resolve();
    gates[1].resolve();
    expect(await running).toEqual(['Contacts 1', 'Contacts 3']);
  });
});
