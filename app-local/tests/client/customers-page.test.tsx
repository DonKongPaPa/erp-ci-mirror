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
import type { CustomersClient } from '../../client/pages/customers/client.js';
import type { ContactRow, CustomerFormValues } from '../../client/pages/customers/model.js';
import { emptyCustomerForm } from '../../client/pages/customers/model.js';
import { emptySavedRows, saveRows } from '../../client/pages/customers/save-rows.js';
import { formatDateTime } from '../../client/pages/stock/format.js';
import CustomerDetailPage from '../../client/pages/customers/detail.js';
import CustomersPage from '../../client/pages/customers/index.js';
import CustomerNewPage from '../../client/pages/customers/new.js';
import CustomerEditPage from '../../client/pages/customers/edit.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-096 第三片客户页。真实的应用 hook 与路由容器，只把 HTTP 换成夹具；示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const grant = (id: string, actions: string[]): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [{ resource: { type: 'composite', id }, actions }],
});
const customerGrant = (...actions: string[]) => grant('customers', actions);
const contactGrant = (...actions: string[]) => grant('customerContactRecords', actions);
const sales = customerGrant('view', 'create', 'update');
const salesWithContactCreate: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    ...sales.permissions,
    ...contactGrant('view', 'create').permissions,
  ],
};
const salesViewer = customerGrant('view');
const nobody: AuthorizationSnapshot = { unrestricted: false, permissions: [] };
const withOrders: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'customers' }, actions: ['view'] },
    { resource: { type: 'composite', id: 'salesOrders' }, actions: ['view'] },
  ],
};
const withLogs: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'customers' }, actions: ['view'] },
    { resource: { type: 'composite', id: 'operationLogs' }, actions: ['query'] },
  ],
};
const notFound = () => new Response(null, { status: 404 });

const detail = (overrides: Record<string, unknown> = {}) => ({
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
  files: [{
    id: 'f1', name: '客户附件.pdf', contentType: 'application/pdf', size: 128,
  }],
  contacts: [
    {
      id: 'ct1',
      name: 'Sample Contact Person',
      title: 'Buyer',
      phone: '0000',
      email: null,
      isPrimary: true,
    },
  ],
  addresses: [
    {
      id: 'ad1',
      address: 'Sample Street 1',
      isDefault: true,
      status: 'active',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'c1',
  code: 'CU-20261101-0001',
  name: 'Sample Buyer Co.',
  phone: null,
  email: null,
  group: null,
  salesperson: null,
  primaryContact: { name: 'Sample Contact Person', phone: '0000', title: 'Buyer' },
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
        <Route path='/customers' element={<CustomersPage />}>
          <Route path='new' element={<CustomerNewPage />} />
          <Route path=':customerId' element={<CustomerDetailPage />}>
            <Route path='edit' element={<CustomerEditPage />} />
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
    .filter((call) => call.method === 'GET' && call.path === 'customers');

async function pickTradeType(dialog: HTMLElement): Promise<void> {
  await userEvent.click(within(dialog).getByRole('combobox', { name: 'Trade type' }));
  await userEvent.click(await screen.findByRole('option', { name: 'Domestic trade' }, WAIT));
}

async function liveDialog(textboxName: string): Promise<HTMLElement> {
  const field = await screen.findByRole('textbox', { name: textboxName }, WAIT);
  return field.closest<HTMLElement>('[role="dialog"]')!;
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  // 复刻补齐第 1 条：客户表单会读 8 类字典，默认给一份在用的贸易类型选项。
  answer = (call) =>
    call.method === 'GET' && call.path.startsWith('biz-dict')
      ? {
          items: [{ code: 'DOMESTIC', name: 'Domestic trade', status: 'active' }],
          total: 1, page: 1, pageSize: 100,
        }
      : notFound();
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

describe('R-096 第三片 客户页', () => {
  it('桌面新建：焦点落在第一个必填文本框', async () => {
    viewport(1024);
    await renderAt('/customers/new', sales);
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    expect(name, '桌面要标出被自动聚焦的首个必填文本框').toHaveAttribute('data-autofocus');
    await waitFor(() => expect(document.activeElement).toBe(name), WAIT);
  });

  it('销售员下拉先输入再搜索：输入前不发请求，请求带 q', async () => {
    viewport(1440);
    answer = (call) => {
      if (call.path === 'person-options') {
        const q = String(call.query?.q ?? '').toLowerCase();
        const items = q === ''
          ? []
          : [{ userId: 'u-seller', name: 'Sam Seller', departmentId: null, departmentName: null }];
        return { items, total: items.length, page: 1, pageSize: 20 };
      }
      return notFound();
    };
    const grants: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [...sales.permissions, ...grant('bizOptions', ['view']).permissions],
    };
    await renderAt('/customers/new', grants);
    const dialog = await liveDialog('Name');
    const combo = await within(dialog).findByRole('combobox', {
      name: 'Salesperson',
    });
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
    await userEvent.click(await screen.findByRole('option', { name: 'Sam Seller' }, WAIT));
  });

  it('客户列表的销售员筛选先输入再搜索，请求带 q', async () => {
    answer = (call) => {
      if (call.path === 'customers') {
        return { items: [row()], total: 1, page: 1, pageSize: 20 };
      }
      if (call.path === 'person-options') {
        const q = String(call.query?.q ?? '').toLowerCase();
        const items = q === ''
          ? []
          : [{ userId: 'u-seller', name: 'Sam Seller', departmentId: null, departmentName: null }];
        return { items, total: items.length, page: 1, pageSize: 20 };
      }
      return notFound();
    };
    await renderAt('/customers', sales);
    await screen.findByText('Sample Buyer Co.', {}, WAIT);
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT),
    );
    const combo = await screen.findByRole('combobox', { name: 'Salesperson' }, WAIT);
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
  });

  it('手机新建：不自动聚焦，避免键盘挡住正文', async () => {
    viewport(375);
    await renderAt('/customers/new', sales);
    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    await waitFor(() => expect(screen.getByRole('dialog')).toBeVisible(), WAIT);
    // jsdom 里 Radix 自己也会聚焦首个可聚焦项；区分「我们的自动聚焦」只看标记。
    expect(name, '手机不标自动聚焦').not.toHaveAttribute('data-autofocus');
  });

  it('复刻补齐第 1 条：新建表单六区按序显示，名称/联系人必填被拦，贸易类型可空，联系人小表有社媒/部门/决策角色', async () => {
    viewport(1440);
    answer = (call) => {
      if (call.method === 'GET' && call.path.startsWith('biz-dict'))
        return {
          items: [{ code: 'DOMESTIC', name: 'Domestic trade', status: 'active' }],
          total: 1, page: 1, pageSize: 100,
        };
      return notFound();
    };
    await renderAt('/customers/new', sales);
    const dialog = await liveDialog('Name');
    // 六区齐全且顺序固定：基本信息 / 分类信息 / 内贸属性 / 跟进信息 / 收货信息 / 其他信息。
    for (const section of ['Basic information', 'Classification', 'Domestic attributes',
      'Follow-up', "This customer's delivery addresses", 'Other information'])
      expect(await within(dialog).findByText(section, {}, WAIT)).toBeVisible();
    const regions = within(dialog).getAllByRole('region')
      .map((region) => region.getAttribute('aria-label'));
    expect(regions.slice(0, 6)).toEqual([
      'Basic information', 'Classification', 'Domestic attributes',
      'Follow-up', "This customer's delivery addresses", 'Other information',
    ]);
    // 第 4 条：客户附件复用通用附件区，出现在「其他信息」里。
    expect(await within(dialog).findByText('Customer attachments', {}, WAIT)).toBeVisible();
    // 销售员在「跟进信息」里，不是无标题的一格。
    const followUp = within(dialog).getByRole('region', { name: 'Follow-up' });
    expect(within(followUp).getByText('Salesperson')).toBeVisible();
    for (const label of ['Trade type', 'Alias', 'Company website', 'Customer source',
      'Customer level', 'Company size', 'Customer tags', 'Legal representative',
      'Follow-up status'])
      expect(await within(dialog).findByText(label, {}, WAIT)).toBeVisible();

    // 客户名称留空时提交被拦，不发建客户请求。
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(
      () => expect(within(dialog).getAllByText(/Required/).length).toBeGreaterThan(0),
      WAIT,
    );
    expect(posts()).toHaveLength(0);

    // 名称填了、联系人姓名留空时提交也被拦，仍不发请求。
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Sample New Buyer');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(await within(dialog).findByText(/Every contact row needs a name/, {}, WAIT))
      .toBeVisible();
    expect(posts()).toHaveLength(0);

    // 联系人小表的 8 列：既有五列 + 社媒类型 / 账号 / 部门 / 决策角色。
    for (const name of ['Name 1', 'Title 1', 'Phone 1', 'Email 1',
      'Social media type 1', 'Social media account 1', 'Department 1', 'Decision role 1'])
      expect(await within(dialog).findByLabelText(name, WAIT)).toBeInTheDocument();

    // 去掉空白联系人后，贸易类型留空也能提交：空着表示未填。
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove contact 1' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(posts()).toHaveLength(1), WAIT);
    expect(posts()[0]?.json).toMatchObject({ name: 'Sample New Buyer', tradeType: null });

    // 自定义字段可加行、可删行；两个输入框各带列头/标签。
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add field' }));
    expect(await within(dialog).findByLabelText('Field name 1', WAIT)).toBeInTheDocument();
    expect(within(dialog).getByText('Field name')).toBeVisible();
    expect(within(dialog).getByText('Value')).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove field 1' }));
    await waitFor(
      () => expect(within(dialog).queryByLabelText('Field name 1')).toBeNull(), WAIT,
    );
  });

  it('P0 联系人小表：桌面是带列头的表格，姓名列带必填星号，社媒类型与账号相邻成列', async () => {
    viewport(1440);
    await renderAt('/customers/new', sales);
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
    // 社媒类型与账号并排：两个控件在相邻的两格里。
    const socialType = within(table).getByRole('combobox', { name: 'Social media type 1' });
    const socialAccount = within(table).getByRole('textbox', {
      name: 'Social media account 1',
    });
    expect(socialType.closest('td')!.nextElementSibling).toBe(socialAccount.closest('td'));
  });

  it('P0 联系人小表：窄屏退化为卡片，每个字段前有可见标签', async () => {
    viewport(375);
    await renderAt('/customers/new', sales);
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
    expect(within(card).getByRole('combobox', { name: 'Social media type 1' })).toBeVisible();
    expect(within(card).getByRole('textbox', { name: 'Social media account 1' })).toBeVisible();
  });

  it('P0 联系人姓名必填：空白行提交时该格标红并留在表单', async () => {
    viewport(1440);
    await renderAt('/customers/new', sales);
    const dialog = await liveDialog('Name');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Sample New Buyer');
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
    await renderAt('/customers/new', sales);
    const dialog = await liveDialog('Name');
    const trade = await within(dialog).findByRole('combobox', { name: 'Trade type' }, WAIT);
    await waitFor(() => expect(trade).toBeDisabled(), WAIT);
    expect(trade).toHaveTextContent('No values yet');
    const holder = trade.closest<HTMLElement>('[data-dict-type]')!;
    expect(within(holder).getByRole('link', { name: 'Add in the business dictionary' }))
      .toHaveAttribute('href', '/biz-dict?dictType=trade_type');
    // 联系人行的社媒类型同样是空字典态，不是能点开的死下拉。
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
      if (call.method === 'POST' && call.path === 'customers')
        return detail({ id: 'c9', contacts: [] });
      if (call.method === 'POST' && call.path === 'customers/c9/contacts')
        return {
          id: 'ct9', name: 'Contact Person', title: 'Buyer', phone: '0000',
          email: 'buyer@example.test', isPrimary: true,
          socialMediaType: 'IM', socialAccount: 'sample-account',
          department: 'Sales', decisionRole: 'DECIDER',
        };
      if (call.method === 'GET' && call.path === 'customers/c9')
        return detail({ id: 'c9', contacts: [] });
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
    await renderAt('/customers/new', sales);
    const dialog = await liveDialog('Name');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Sample New Buyer');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact' }));
    await userEvent.type(
      await within(dialog).findByRole('textbox', { name: 'Name 1' }, WAIT), 'Contact Person',
    );
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Title 1' }), 'Buyer');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Phone 1' }), '0000');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Email 1' }), 'buyer@example.test',
    );
    await userEvent.click(
      within(dialog).getByRole('combobox', { name: 'Social media type 1' }),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'IM' }, WAIT));
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Social media account 1' }), 'sample-account',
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
      () => expect(posts().some((call) => call.path === 'customers/c9/contacts')).toBe(true),
      WAIT,
    );
    expect(posts().find((call) => call.path === 'customers/c9/contacts')?.json).toEqual({
      name: 'Contact Person',
      title: 'Buyer',
      phone: '0000',
      email: 'buyer@example.test',
      isPrimary: true,
      socialMediaType: 'IM',
      socialAccount: 'sample-account',
      department: 'Sales',
      decisionRole: 'DECIDER',
    });
  });

  it('P0 编辑联系人：清空姓名保存被拦，该格标红', async () => {
    viewport(1440);
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers/c1') return detail();
      if (call.method === 'GET' && call.path.startsWith('biz-dict'))
        return {
          items: [{ code: 'IM', name: 'IM', status: 'active' }],
          total: 1, page: 1, pageSize: 100,
        };
      return notFound();
    };
    await renderAt('/customers/c1/edit', sales);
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
      title: 'Buyer',
      phone: '0000',
      email: 'buyer@example.test',
      isPrimary: true,
      socialMediaType: 'IM',
      socialAccount: 'sample-account',
      department: 'Sales',
      decisionRole: 'DECIDER',
    }];
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers/c1')
        return detail({ contacts });
      if (call.method === 'PATCH' && call.path === 'customers/c1')
        return detail({ contacts });
      if (call.method === 'PATCH' && call.path === 'customers/c1/contacts/ct1')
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
    await renderAt('/customers/c1/edit', sales);
    const name = await screen.findByRole('textbox', { name: 'Name 1' }, WAIT);
    const dialog = name.closest<HTMLElement>('[role="dialog"]')!;
    expect(name).toHaveValue('Sample Contact Person');
    expect(within(dialog).getByRole('textbox', { name: 'Phone 1' })).toHaveValue('0000');
    expect(within(dialog).getByRole('textbox', { name: 'Email 1' })).toHaveValue(
      'buyer@example.test',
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
    ).toHaveValue('sample-account');
    expect(
      within(dialog).getByRole('checkbox', { name: 'Set as primary contact 1' }),
    ).toBeChecked();

    // 改一个字段再保存：更新路径也带上全部列，不静默丢掉社媒与决策角色。
    await userEvent.clear(within(dialog).getByRole('textbox', { name: 'Department 1' }));
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Department 1' }), 'Procurement',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const patches = api.mock.calls
        .map(([call]) => call)
        .filter(
          (call) => call.method === 'PATCH' && call.path === 'customers/c1/contacts/ct1',
        );
      expect(patches.map((call) => call.json)).toEqual([{
        name: 'Sample Contact Person',
        title: 'Buyer',
        phone: '0000',
        email: 'buyer@example.test',
        isPrimary: true,
        socialMediaType: 'IM',
        socialAccount: 'sample-account',
        department: 'Procurement',
        decisionRole: 'DECIDER',
      }]);
    }, WAIT);
  });

  it('lists the designed columns and hides type and status', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers' ? page(row()) : notFound();
    await renderAt('/customers', withOrders);

    expect(await screen.findByText('Sample Buyer Co.', {}, WAIT)).toBeVisible();
    // 列：编号、名称、主要联系人、销售员、客户分组、关联订单；没有类型与状态。
    for (const header of ['Code', 'Name', 'Primary contact / phone / title', 'Salesperson', 'Customer group', 'Related orders'])
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Type' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Status' })).toBeNull();
    // 有 salesOrders.view 时按钮带订单数，数字来自回包。
    expect(
      screen.getByRole('link', { name: 'Related orders (7)' }),
    ).toHaveAttribute('href', '/sales-orders?customerId=c1');
  });

  it('renders no related-orders button and no count without salesOrders.view', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers' ? page(row()) : notFound();
    await renderAt('/customers', salesViewer);

    expect(await screen.findByText('Sample Buyer Co.', {}, WAIT)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull(), WAIT);
    expect(screen.queryByText('Related orders')).toBeNull();
    expect(screen.queryByText(/\b7\b/)).toBeNull();
  });

  it('does not request the customer list without customers.view', async () => {
    await renderAt('/customers', nobody);

    // 先等到列表进入无权状态，再断言请求没发出去（不拿同步查询冒充等待）。
    expect(await screen.findByText('Access denied', {}, WAIT)).toBeVisible();
    expect(listGets()).toHaveLength(0);
  });

  it('adds and removes contact rows in the form', async () => {
    await renderAt('/customers/new', sales);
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

  it('creates the profile then each row, and stays on the page naming rows that failed', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path.startsWith('biz-dict'))
        return { items: [{ code: 'DOMESTIC', name: 'Domestic trade', status: 'active' }], total: 1, page: 1, pageSize: 100 };
      if (call.method === 'POST' && call.path === 'customers')
        return detail({ id: 'c9' });
      if (call.method === 'POST' && call.path === 'customers/c9/contacts') {
        if (String((call.json as { name?: string })?.name) === 'Second Person')
          return Response.json(
            {
              error: {
                message: 'bad contact',
                reason: 'CUSTOMER_CONTACT_INVALID',
                localizedMessage: { locale: 'en-US', message: 'Bad contact' },
              },
            },
            { status: 422 },
          );
        return { id: 'ct9', name: 'First Person', isPrimary: true, title: null, phone: null, email: null };
      }
      return notFound();
    };
    const view = await renderAt('/customers/new', sales);
    const dialog = await liveDialog('Name');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Sample New Buyer');
    await pickTradeType(dialog);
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
      'customers',
      'customers/c9/contacts',
      'customers/c9/contacts',
    ]);
    expect(posts()[0]?.json).toMatchObject({ name: 'Sample New Buyer' });
    // 留在新建页，创建的档案没有重复建；地址栏也没变。
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(posts().filter((call) => call.path === 'customers')).toHaveLength(1);
    expect(screen.getByTestId('location-pathname')).toHaveTextContent(
      /^\/customers\/new$/,
    );
  });

  it('lands on the new customer detail after every row is saved', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path.startsWith('biz-dict'))
        return { items: [{ code: 'DOMESTIC', name: 'Domestic trade', status: 'active' }], total: 1, page: 1, pageSize: 100 };
      if (call.method === 'POST' && call.path === 'customers')
        return detail({ id: 'c9', name: 'Sample New Buyer' });
      if (call.method === 'GET' && call.path === 'customers/c9')
        return detail({ id: 'c9', name: 'Sample New Buyer' });
      return notFound();
    };
    await renderAt('/customers/new', sales);
    const dialog = await liveDialog('Name');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Name' }),
      'Sample New Buyer',
    );
    await pickTradeType(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));

    // 全部行存上后落在新客户的详情页：地址栏是 /customers/c9，不是列表；详情里看得到回包内容。
    await waitFor(
      () =>
        expect(screen.getByTestId('location-pathname')).toHaveTextContent(
          /^\/customers\/c9$/,
        ),
      WAIT,
    );
    expect(
      await screen.findByText('Sample Contact Person', {}, WAIT),
    ).toBeVisible();
  });

  it('shows the shared-entity warning from the same-side flag without calling the old adapter', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers/c1'
        ? detail({ alsoSupplier: true })
        : notFound();
    await renderAt('/customers/c1/edit', sales);
    expect(
      await screen.findByText(/Its name will change on the supplier side too/, {}, WAIT),
    ).toBeVisible();
    // 警告等到之后才断言旧端点没有被调用；不能拿同步 query 当等待。
    expect(api.mock.calls.map(([call]) => call.path).filter((path) => path.startsWith('partners/')))
      .toEqual([]);
  });

  it('shows the detail with contacts, addresses, orders and operation log', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers/c1') return detail();
      if (call.path.startsWith('operation-logs/doc/customers/c1'))
        return { items: [], total: 0, page: 1, pageSize: 20 };
      return notFound();
    };
    await renderAt('/customers/c1', withLogs);
    const drawer = await screen.findByRole('dialog', { name: /Sample Buyer Co\./ }, WAIT);
    expect(await within(drawer).findByText('Sample Contact Person', {}, WAIT)).toBeVisible();
    // 交货地址在「详细信息」分区与地址小表里各出现一次。
    expect(within(drawer).getAllByText('Sample Street 1').length).toBeGreaterThan(0);
    expect(within(drawer).getByText('Operation log')).toBeVisible();
    expect(within(drawer).getByText('Customer attachments')).toBeVisible();
    const fileLink = within(drawer).getByText('客户附件.pdf').closest('a');
    expect(fileLink).toHaveAttribute('href', expect.stringContaining('/api/doc-files/f1/content'));
    expect(fileLink).toHaveAttribute('download', '客户附件.pdf');
    expect(within(drawer).queryByText('Related orders')).toBeNull();
  });

  it('hides the operation log section without operationLogs.query', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers/c1' ? detail() : notFound();
    await renderAt('/customers/c1', salesViewer);
    const drawer = await screen.findByRole('dialog', { name: /Sample Buyer Co\./ }, WAIT);
    await waitFor(() => expect(within(drawer).queryByRole('status')).toBeNull(), WAIT);
    expect(within(drawer).queryByText('Operation log')).toBeNull();
  });

  it('RS-CUS-008: 行末菜单有「新增联系记录」，点开表单后提交走联系记录端点并刷新最近联系时间', async () => {
    viewport(1440);
    let lastContactAt = '2026-12-01T02:00:00.000Z';
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers')
        return page(row({ lastContactAt }));
      // 弹层复用 #642 的页签表单：读它的联系记录列表与方式字典。
      if (call.method === 'GET' && call.path.startsWith('customers/c1/contact-records'))
        return { items: [], total: 0, page: 1, pageSize: 20 };
      if (call.method === 'GET' && call.path.startsWith('biz-dict/entries'))
        return { items: [{ code: 'CALL', name: 'Phone call', status: 'active' }], total: 1, page: 1, pageSize: 100 };
      if (call.method === 'POST' && call.path === 'customers/c1/contact-records') {
        lastContactAt = '2026-12-02T03:00:00.000Z';
        return { id: 'cr1', content: String((call.json as { content?: string })?.content ?? '') };
      }
      return notFound();
    };
    await renderAt('/customers', salesWithContactCreate);
    expect(await screen.findByText('Sample Buyer Co.', {}, WAIT)).toBeVisible();
    const nameRow = () => screen.getByText('Sample Buyer Co.').closest('tr')!;
    const before = nameRow().textContent;
    expect(before).toContain('2026');

    // ① 行末菜单出现「新增联系记录」。
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Sample Buyer Co.' }));
    const addRecord = await screen.findByRole('menuitem', { name: 'Add contact record' }, WAIT);
    expect(addRecord).toBeVisible();

    // ② 点击打开联系记录表单（复用 #642 的页签表单组件）。
    await userEvent.click(addRecord);
    const dialog = await screen.findByRole('dialog', { name: 'Add contact record' }, WAIT);
    const content = await within(dialog).findByRole('textbox', { name: 'Content' }, WAIT);
    await userEvent.type(content, 'Called the buyer');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add contact record' }));

    // ③ 提交走的是 #642 的联系记录写端点，保存后该客户名下有记录。
    await waitFor(() => {
      expect(posts().some((call) => call.path === 'customers/c1/contact-records')).toBe(true);
    }, WAIT);
    expect(posts().find((call) => call.path === 'customers/c1/contact-records')?.json)
      .toMatchObject({ content: 'Called the buyer' });

    // 列表已有「联系记录」列：保存后回读一次，最近联系时间刷新。
    await waitFor(() => expect(listGets().length).toBeGreaterThan(1), WAIT);
    await waitFor(() => expect(nameRow().textContent).not.toBe(before), WAIT);
  });

  it('RS-CUS-008: 没有联系记录写动作时行末菜单不出现该项', async () => {
    viewport(1440);
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers' ? page(row()) : notFound();
    await renderAt('/customers', sales);
    expect(await screen.findByText('Sample Buyer Co.', {}, WAIT)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Sample Buyer Co.' }));
    // 先等到菜单真的打开（Edit 出现），再断言那一项不存在，不拿同步 query 冒充等待。
    expect(await screen.findByRole('menuitem', { name: 'Edit' }, WAIT)).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Add contact record' })).toBeNull();
  });

  it('手机卡片：记录链接 + 状态 + 最多三项关键字段，其余列不上卡', async () => {
    viewport(375);
    const customer = row({
      name: 'Sample Buyer Co.',
      code: 'CU-20261101-0001',
      followUpStatus: 'Following',
      group: 'Key accounts',
      lastContactAt: '2026-11-30T09:00:00.000Z',
      salesperson: { userId: 'u9', name: 'Sam Seller' },
      primaryContact: { name: 'Sample Contact Person', phone: '0000', title: 'Buyer' },
      source: 'Referral',
      level: 'A',
    });
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers'
        ? page(customer)
        : notFound();
    await renderAt('/customers', sales);

    // 先等到真实记录（不是骨架卡），再做卡片断言。
    const title = await screen.findByRole(
      'link',
      { name: 'Sample Buyer Co.' },
      WAIT,
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const card = title.closest('li')!;
    // 首行是记录链接与状态；随后是关键字段，最多三项。
    expect(title).toHaveAttribute('href', '/customers/c1');
    expect(within(card).getByText('Following')).toBeVisible();
    expect(within(card).getByText('CU-20261101-0001')).toBeVisible();
    expect(within(card).getByText('Key accounts')).toBeVisible();
    expect(
      within(card).getByText(
        formatDateTime('2026-11-30T09:00:00.000Z', 'en-US'),
      ),
    ).toBeVisible();
    expect(within(card).getAllByRole('term')).toHaveLength(3);
    expect(within(card).getByRole('button', {
      name: 'Actions for Sample Buyer Co.',
    })).toBeVisible();
    // 规则 43：不重复所有列 —— 销售员、主要联系人、来源、等级与关联订单留在表格与详情。
    for (const hidden of [
      'Salesperson',
      'Sam Seller',
      'Primary contact / phone / title',
      'Sample Contact Person',
      'Source',
      'Referral',
      'Level',
      'Related orders',
    ]) {
      expect(within(card).queryByText(hidden)).toBeNull();
    }
  });
});

describe('R-028 售后窄读（customers.viewContacts）', () => {
  const afterSales = customerGrant('viewContacts');
  const narrowRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'c1',
    code: 'CU-20261101-0001',
    name: 'Sample Buyer Co.',
    contacts: [
      {
        name: 'Sample Contact Person',
        title: 'Buyer',
        phone: '0000',
        email: 'buyer@example.test',
      },
    ],
    addresses: [{ address: 'Sample Street 1' }],
    ...overrides,
  });
  const narrowPage = (...items: ReturnType<typeof narrowRow>[]) => ({
    items,
    total: items.length,
    page: 1,
    pageSize: 20,
  });

  it('列表只渲染编码/名称/联系人/地址，不出现被裁列、筛选、字典请求与新建/行末入口', async () => {
    viewport(1440);
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers'
        ? narrowPage(narrowRow())
        : notFound();
    await renderAt('/customers', afterSales);
    expect(await screen.findByText('Sample Buyer Co.', {}, WAIT)).toBeVisible();
    for (const visible of [
      'CU-20261101-0001', 'Sample Contact Person', 'Buyer', '0000',
      'buyer@example.test', 'Sample Street 1',
    ]) expect(screen.getByText(visible)).toBeVisible();
    for (const header of ['Code', 'Name', 'Contacts', 'Delivery addresses'])
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    for (const header of [
      'Salesperson', 'Customer group', 'Source', 'Level', 'Follow-up status',
      'Contact record', 'Related orders',
    ]) expect(screen.queryByRole('columnheader', { name: header })).toBeNull();
    expect(screen.queryByRole('link', { name: 'New customer' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
    expect(
      api.mock.calls.map(([call]) => call.path).filter((path) => path.startsWith('biz-dict')),
    ).toEqual([]);
  });

  it('详情只渲染名称/编码/联系人/地址，没有编辑、添加联系人、附件与往来页签', async () => {
    viewport(1440);
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers/c1'
        ? narrowRow({ name: 'Sample Buyer Co.', code: 'CU-20261101-0001' })
        : notFound();
    await renderAt('/customers/c1', afterSales);
    const drawer = await screen.findByRole('dialog', { name: /Sample Buyer Co\./ }, WAIT);
    expect(await within(drawer).findByText('Sample Contact Person', {}, WAIT)).toBeVisible();
    for (const visible of ['Buyer', '0000', 'buyer@example.test', 'Sample Street 1'])
      expect(within(drawer).getByText(visible)).toBeVisible();
    expect(within(drawer).getByText('Contacts')).toBeVisible();
    expect(within(drawer).getByText('Delivery addresses')).toBeVisible();
    expect(within(drawer).queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Add contact' })).toBeNull();
    expect(within(drawer).queryByText('Customer profile')).toBeNull();
    expect(within(drawer).queryByText('Entity information')).toBeNull();
    expect(within(drawer).queryByText('Customer attachments')).toBeNull();
    expect(within(drawer).queryByRole('tab')).toBeNull();
    expect(within(drawer).queryByText('Salesperson')).toBeNull();
    expect(within(drawer).queryByText('Customer group')).toBeNull();
    expect(within(drawer).queryByText('Follow-up status')).toBeNull();
  });
});

/** RS-CUS-022：详情「详细信息」分区按旧系统顺序显示，新建人只显示姓名。 */
describe('RS-CUS-022 详情详细信息分区', () => {
  it('shows website, company address, legal person, bound account, credit code, delivery address, note, creator and modified time in order', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers/c1')
        return detail({
          website: 'https://example.test',
          legalPerson: 'Sample Legal Person',
          // RS-CUS-013：绑定账号是历史记录字段，详情跟在法人后面。
          legacyAccount: 'BZ-CUS-9911',
          note: 'Sample note',
          entity: {
            id: 'e1',
            name: 'Sample Buyer Co.',
            entityType: 'company',
            unifiedCreditCode: 'CREDIT-1',
            registeredAddress: 'Sample HQ address',
            phone: null,
            email: null,
          },
          createdBy: { userId: 'u1', name: 'Sample Creator' },
        });
      return notFound();
    };
    await renderAt('/customers/c1', salesViewer);
    const drawer = await screen.findByRole('dialog', { name: /Sample Buyer Co\./ }, WAIT);
    const section = (await within(drawer).findByRole(
      'heading', { name: 'Details' }, WAIT,
    )).closest('section')!;
    expect(
      within(section).getAllByRole('term').map((term) => term.textContent),
    ).toEqual([
      'Company website',
      'Company address',
      'Legal representative',
      'Bound account',
      'Credit code',
      'Delivery addresses',
      'Note',
      'Created by',
      'Last modified',
    ]);
    expect(within(section).getByText('https://example.test')).toBeVisible();
    expect(within(section).getByText('Sample HQ address')).toBeVisible();
    expect(within(section).getByText('Sample Legal Person')).toBeVisible();
    expect(within(section).getByText('BZ-CUS-9911')).toBeVisible();
    expect(within(section).getByText('CREDIT-1')).toBeVisible();
    expect(within(section).getByText('Sample Street 1')).toBeVisible();
    expect(within(section).getByText('Sample Creator')).toBeVisible();
    // 新建人只显示姓名：标识、邮箱、手机号都不出现。
    expect(within(section).queryByText('u1')).toBeNull();
    expect(within(section).queryByText(/@/u)).toBeNull();
  });
});

/** RS-CUS-030：联系人小表上方的「添加联系人」入口。 */
describe('RS-CUS-030 添加联系人入口', () => {
  it('opens the form, saves through the existing contacts endpoint and refreshes the list', async () => {
    let contacts = detail().contacts;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers/c1')
        return detail({ contacts });
      if (call.method === 'POST' && call.path === 'customers/c1/contacts') {
        const body = call.json as { name: string; title?: string | null };
        const created = {
          id: 'ct2',
          name: body.name,
          title: body.title ?? null,
          phone: null,
          email: null,
          isPrimary: true,
        };
        contacts = [...contacts, created];
        return created;
      }
      return notFound();
    };
    await renderAt('/customers/c1', sales);
    const drawer = await screen.findByRole('dialog', { name: /Sample Buyer Co\./ }, WAIT);
    await userEvent.click(
      await within(drawer).findByRole('button', { name: 'Add contact' }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Add contact' }, WAIT);
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: /Name/u }),
      'Sample Second Contact',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

    await waitFor(
      () =>
        expect(
          api.mock.calls.map(([call]) => call).filter(
            (call) => call.method === 'POST' && call.path === 'customers/c1/contacts',
          ),
        ).toHaveLength(1),
      WAIT,
    );
    // 保存后回读详情，联系人小表立即多一行。
    expect(
      await within(drawer).findByText('Sample Second Contact', {}, WAIT),
    ).toBeVisible();
  });

  it('hides the button from a session without customers.update', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers/c1' ? detail() : notFound();
    await renderAt('/customers/c1', salesViewer);
    const drawer = await screen.findByRole('dialog', { name: /Sample Buyer Co\./ }, WAIT);
    expect(await within(drawer).findByText('Sample Contact Person', {}, WAIT)).toBeVisible();
    expect(within(drawer).queryByRole('button', { name: 'Add contact' })).toBeNull();
  });
});

/** RS-CUS-018：客户表单的地址行可勾「默认」，保存时把 isDefault 发给地址端点。 */
describe('RS-CUS-018 地址默认勾选', () => {
  it('sends isDefault when the address row is marked as default', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers/c1')
        return detail({
          addresses: [{
            id: 'ad1',
            address: 'Sample Street 1',
            isDefault: false,
            status: 'active',
            createdAt: '2026-11-01T00:00:00.000Z',
            updatedAt: '2026-11-01T00:00:00.000Z',
          }],
        });
      if (call.method === 'PATCH' && call.path === 'customers/c1') return detail();
      if (call.method === 'PATCH' && call.path === 'customers/c1/contacts/ct1')
        return {
          id: 'ct1', name: 'Sample Contact Person', title: 'Buyer', phone: '0000',
          email: null, isPrimary: true,
        };
      if (call.method === 'PATCH' && call.path === 'customers/c1/addresses/ad1')
        return {
          id: 'ad1', address: 'Sample Street 1', isDefault: true, status: 'active',
          createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
        };
      if (call.method === 'GET') return { items: [], total: 0, page: 1, pageSize: 100 };
      return notFound();
    };
    await renderAt('/customers/c1/edit', sales);
    // 编辑对话框在表单读到前是一句「加载中」：等勾选框真的出现，再从它所在的对话框里操作。
    const checkbox = await screen.findByRole(
      'checkbox', { name: 'Set as default' }, WAIT,
    );
    const dialog = checkbox.closest<HTMLElement>('[role="dialog"]')!;
    expect(checkbox).not.toBeChecked();
    await userEvent.click(checkbox);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(
      () =>
        expect(
          api.mock.calls.map(([call]) => call).filter(
            (call) =>
              call.method === 'PATCH' && call.path === 'customers/c1/addresses/ad1',
          ).map((call) => call.json),
        ).toEqual([{ address: 'Sample Street 1', isDefault: true }]),
      WAIT,
    );
  });
});

/** P0：编辑时移除已有联系人 / 地址，保存后按缺失行发 DELETE。 */
describe('P0 删除已保存的联系人与地址', () => {
  it('已有行先二次确认；保存后调 DELETE，关掉对话框后详情回读不再有该行', async () => {
    let contacts = detail().contacts as Array<Record<string, unknown>>;
    let addresses = detail().addresses as Array<Record<string, unknown>>;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers/c1')
        return detail({ contacts, addresses });
      if (call.method === 'PATCH' && call.path === 'customers/c1')
        return detail({ contacts, addresses });
      if (call.method === 'DELETE' && call.path === 'customers/c1/contacts/ct1') {
        contacts = [];
        return new Response(null, { status: 204 });
      }
      if (call.method === 'DELETE' && call.path === 'customers/c1/addresses/ad1') {
        addresses = [];
        return new Response(null, { status: 204 });
      }
      if (call.method === 'GET' && call.path.startsWith('biz-dict'))
        return { items: [], total: 0, page: 1, pageSize: 100 };
      return notFound();
    };
    await renderAt('/customers/c1/edit', sales);
    const removeContact = await screen.findByRole(
      'button', { name: 'Remove contact 1' }, WAIT,
    );
    const dialog = removeContact.closest<HTMLElement>('[role="dialog"]')!;
    expect(within(dialog).getByRole('textbox', { name: 'Name 1' })).toHaveValue(
      'Sample Contact Person',
    );

    // 未确认前行还在；确认之后才从表单里移走（保存时才删服务端）。
    await userEvent.click(removeContact);
    const contactConfirm = await screen.findByRole('alertdialog', {}, WAIT);
    expect(
      within(contactConfirm).getByText('Remove contact "Sample Contact Person"?'),
    ).toBeVisible();
    await userEvent.click(
      within(contactConfirm).getByRole('button', { name: 'Remove contact' }),
    );
    await waitFor(
      () => expect(within(dialog).queryByRole('textbox', { name: 'Name 1' })).toBeNull(),
      WAIT,
    );

    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove address 1' }));
    const addressConfirm = await screen.findByRole('alertdialog', {}, WAIT);
    expect(
      within(addressConfirm).getByText('Remove delivery address "Sample Street 1"?'),
    ).toBeVisible();
    await userEvent.click(
      within(addressConfirm).getByRole('button', { name: 'Remove address' }),
    );
    await waitFor(
      () => expect(within(dialog).queryByRole('textbox', { name: 'Address 1' })).toBeNull(),
      WAIT,
    );

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      const deletes = api.mock.calls
        .map(([call]) => call)
        .filter((call) => call.method === 'DELETE');
      expect(deletes.map((call) => call.path).sort()).toEqual([
        'customers/c1/addresses/ad1',
        'customers/c1/contacts/ct1',
      ]);
    }, WAIT);

    // 对话框关掉后详情重新取数：被删的联系人与地址都不再出现。
    await waitFor(
      () => expect(screen.queryByRole('dialog', { name: 'Edit customer' })).toBeNull(),
      WAIT,
    );
    const drawer = await screen.findByRole('dialog', { name: /Sample Buyer Co\./ }, WAIT);
    await waitFor(() => {
      expect(within(drawer).queryByText('Sample Contact Person')).toBeNull();
      expect(within(drawer).queryAllByText('Sample Street 1')).toHaveLength(0);
    }, WAIT);
  });

  it('DELETE 失败时留在表单，并按原行号提示没删掉', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers/c1') return detail();
      if (call.method === 'PATCH' && call.path === 'customers/c1') return detail();
      if (call.method === 'DELETE' && call.path === 'customers/c1/contacts/ct1')
        return Response.json(
          { error: { message: 'delete failed', localizedMessage: { message: '删除失败' } } },
          { status: 500 },
        );
      if (call.method === 'GET' && call.path.startsWith('biz-dict'))
        return { items: [], total: 0, page: 1, pageSize: 100 };
      return notFound();
    };
    await renderAt('/customers/c1/edit', sales);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove contact 1' }, WAIT),
    );
    await userEvent.click(
      within(await screen.findByRole('alertdialog', {}, WAIT))
        .getByRole('button', { name: 'Remove contact' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Edit customer' }, WAIT);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(/these rows were not saved: Contacts 1/, {}, WAIT),
    ).toBeVisible();
    // 留在表单上，没有当成保存成功关掉。
    expect(screen.getByRole('dialog', { name: 'Edit customer' })).toBeVisible();
  });
});

/* -------------------------------------------------------------------------- */
/* 客户域四条：RS-CUS-006 / 009 / 018。RS-CUS-030 由上面那组用例守住。          */
/* -------------------------------------------------------------------------- */

describe('RS-CUS-006 客户列表导出', () => {
  it('点击导出按钮生成 CSV，表头与列表列一致', async () => {
    let blob: Blob | undefined;
    const objectUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((value) => {
      blob = value as Blob;
      return 'blob:customers-export';
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    try {
      answer = (call) =>
        call.method === 'GET' && call.path === 'customers' ? page(row()) : notFound();
      const grants: AuthorizationSnapshot = {
        unrestricted: false,
        permissions: [
          ...sales.permissions,
          { resource: { type: 'composite', id: 'salesOrders' }, actions: ['view'] },
        ],
      };
      await renderAt('/customers', grants);
      // 先等到真实记录，不是骨架卡。
      expect(
        await screen.findByText('Sample Buyer Co.', {}, WAIT),
      ).toBeVisible();
      await userEvent.click(
        await screen.findByRole('button', { name: 'Export' }, WAIT),
      );
      await waitFor(() => expect(objectUrl).toHaveBeenCalled(), WAIT);
      expect(blob).toBeDefined();
      const csv = (await blob!.text()).replace(/^\uFEFF/u, '').trim();
      const [header, firstRow] = csv.split(/\r?\n/u);
      expect(header).toBe(
        'Code,Name,Primary contact / phone / title,Salesperson,Customer group,Source,Level,Follow-up status,Contact record,Related orders',
      );
      expect(firstRow).toContain('CU-20261101-0001');
      expect(click).toHaveBeenCalled();
    } finally {
      // 放行被扣住的原型方法，无论断言成败都恢复。
      objectUrl.mockRestore();
      click.mockRestore();
    }
  });
});

describe('RS-CUS-009 客户行末隐藏与推荐', () => {
  it('行末菜单出现隐藏与推荐，点击写对应布尔列且列表状态随之变化', async () => {
    const flags = { hiddenFromMall: false, isRecommended: false };
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers')
        return page(row({ ...flags }));
      if (call.method === 'PATCH' && call.path === 'customers/c1') {
        Object.assign(flags, call.json);
        return row({ ...flags });
      }
      return notFound();
    };
    await renderAt('/customers', sales);
    expect(
      await screen.findByText('Sample Buyer Co.', {}, WAIT),
    ).toBeVisible();
    await userEvent.click(
      screen.getByRole('button', { name: 'Actions for Sample Buyer Co.' }),
    );
    expect(
      await screen.findByRole('menuitem', { name: 'Hide from mall' }, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByRole('menuitem', { name: 'Recommend' }, WAIT),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Hide from mall' }));
    await waitFor(
      () =>
        expect(
          api.mock.calls
            .map(([call]) => call)
            .filter(
              (call) =>
                call.method === 'PATCH' && call.path === 'customers/c1',
            )
            .map((call) => call.json),
        ).toEqual([{ hiddenFromMall: true }]),
      WAIT,
    );
    expect(flags.hiddenFromMall).toBe(true);
    // 列表展示随之变化：隐藏徽标出现（写入前不存在）。
    expect(await screen.findByText('Hidden', {}, WAIT)).toBeVisible();
  });

  it('没有 customers.update 的会话连行末菜单触发器都看不到', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers' ? page(row()) : notFound();
    await renderAt('/customers', salesViewer);
    expect(
      await screen.findByText('Sample Buyer Co.', {}, WAIT),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Actions for Sample Buyer Co.' }),
    ).toBeNull();
  });
});

describe('RS-CUS-018 客户交货地址下拉引用', () => {
  it('交货地址下拉把选项写进详细地址文本框，保存后经地址端点落库', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'customers/c1')
        return detail({
          addresses: [{
            id: 'ad1', address: 'Old street', isDefault: true, status: 'active',
            createdAt: '2026-11-01T00:00:00.000Z',
            updatedAt: '2026-11-01T00:00:00.000Z',
          }],
        });
      if (
        call.method === 'GET' &&
        call.path === 'biz-dict/entries' &&
        call.query?.dictType === 'delivery_address'
      )
        return {
          items: [{ code: 'DOCK1', name: 'Sample Dock 1', status: 'active' }],
          total: 1, page: 1, pageSize: 100,
        };
      if (call.method === 'GET' && call.path === 'biz-dict/entries')
        return { items: [], total: 0, page: 1, pageSize: 100 };
      if (call.method === 'PATCH' && call.path === 'customers/c1') return detail();
      if (call.method === 'PATCH' && call.path === 'customers/c1/addresses/ad1')
        return detail();
      return notFound();
    };
    await renderAt('/customers/c1/edit', sales);
    // 先等到交货地址字典真的读到（不然下拉是空的）。
    await waitFor(
      () =>
        expect(
          api.mock.calls
            .map(([call]) => call)
            .some((call) => call.query?.dictType === 'delivery_address'),
        ).toBe(true),
      WAIT,
    );
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Pick from the address dictionary' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Sample Dock 1' }, WAIT),
    );
    const addressBox = await screen.findByRole('textbox', { name: 'Address 1' }, WAIT);
    expect((addressBox as HTMLInputElement).value).toBe('Sample Dock 1');
    const dialog = addressBox.closest<HTMLElement>('[role="dialog"]')!;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(
      () =>
        expect(
          api.mock.calls
            .map(([call]) => call)
            .filter(
              (call) =>
                call.method === 'PATCH' && call.path === 'customers/c1/addresses/ad1',
            )
            .map((call) => call.json),
        ).toEqual([{ address: 'Sample Dock 1', isDefault: true }]),
      WAIT,
    );
  });

  it('详情展示客户交货地址', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'customers/c1' ? detail() : notFound();
    await renderAt('/customers/c1', sales);
    const drawer = await screen.findByRole(
      'dialog', { name: /Sample Buyer Co\./, }, WAIT,
    );
    expect(
      (await within(drawer).findAllByText('Sample Street 1', {}, WAIT)).length,
    ).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* 前端审查 #23：saveRows 的循环并发。用可控 deferred 证明并发真的发生，且失败   */
/* 列表按原顺序收集，不因并发完成先后乱序。                                     */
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

const rowT = (key: string): string => {
  if (key === 'customers.contacts') return 'Contacts';
  if (key === 'customers.address.title') return 'Address';
  return key;
};

const contactRow = (key: string, name: string): ContactRow => ({
  key, name, title: '', phone: '', email: '', isPrimary: false,
  socialMediaType: '', socialAccount: '', department: '', decisionRole: '',
});

const fakeClient = (addContact: (id: string, input: { name: string }) => Promise<unknown>) =>
  ({ addContact, updateContact: vi.fn(), addAddress: vi.fn(), updateAddress: vi.fn() }) as unknown as CustomersClient;

describe('前端审查 #23 客户小表 saveRows 并发', () => {
  it('并发：第一个联系人请求挂起时第二个已经发出（串行版本此时只发了一个）', async () => {
    const first = deferred<unknown>();
    const addContact = vi.fn((_id: string, input: { name: string }) =>
      input.name === 'First Person' ? first.promise : Promise.resolve({ id: 'ct2' }),
    );
    const values: CustomerFormValues = {
      ...emptyCustomerForm(),
      contacts: [contactRow('k1', 'First Person'), contactRow('k2', 'Second Person')],
    };
    const running = saveRows(fakeClient(addContact), 'c1', values, emptySavedRows(), rowT);
    // 第一个仍挂着；并发实现同步发出全部任务，所以第二个此刻已经发出。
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
    const values: CustomerFormValues = {
      ...emptyCustomerForm(),
      contacts: [
        contactRow('k1', 'First Person'),
        contactRow('k2', 'Second Person'),
        contactRow('k3', 'Third Person'),
      ],
    };
    const running = saveRows(fakeClient(addContact), 'c1', values, emptySavedRows(), rowT);
    // 让第 3 行先被判定失败，再让第 1 行失败；按原顺序应仍是 1 在前。
    gates[2].resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    gates[0].resolve();
    gates[1].resolve();
    expect(await running).toEqual(['Contacts 1', 'Contacts 3']);
  });
});
