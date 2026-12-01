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
      'Follow-up', 'Delivery addresses', 'Other information'])
      expect(await within(dialog).findByText(section, {}, WAIT)).toBeVisible();
    const regions = within(dialog).getAllByRole('region')
      .map((region) => region.getAttribute('aria-label'));
    expect(regions.slice(0, 6)).toEqual([
      'Basic information', 'Classification', 'Domestic attributes',
      'Follow-up', 'Delivery addresses', 'Other information',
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
      'Social media 1', 'Account 1', 'Department 1', 'Decision role 1'])
      expect(await within(dialog).findByLabelText(name, WAIT)).toBeInTheDocument();

    // 去掉空白联系人后，贸易类型留空也能提交：空着表示未填。
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove contact 1' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(posts()).toHaveLength(1), WAIT);
    expect(posts()[0]?.json).toMatchObject({ name: 'Sample New Buyer', tradeType: null });

    // 自定义字段可加行、可删行。
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add field' }));
    expect(await within(dialog).findByLabelText('Field name 1', WAIT)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove field 1' }));
    await waitFor(
      () => expect(within(dialog).queryByLabelText('Field name 1')).toBeNull(), WAIT,
    );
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
    expect(within(drawer).getByText('Sample Street 1')).toBeVisible();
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
});
