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
const sales = customerGrant('view', 'create', 'update');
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
});
