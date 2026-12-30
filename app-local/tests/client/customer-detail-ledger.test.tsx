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
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import CustomerDetailPage from '../../client/pages/customers/detail.js';
import CustomersPage from '../../client/pages/customers/index.js';
import IncomeRecordNewPage from '../../client/pages/income-records/new.js';
import IncomeRecordsPage from '../../client/pages/income-records/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-096 复刻补齐（第二批）：客户详情抽屉的四个往来页签、销售窄读、收款按钮，
 * 与 R-022 第 8 条的收入记录新建页预填。真实的应用 hook 与路由，只把 HTTP 换成夹具；
 * 示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const at = '2026-11-01T00:00:00.000Z';

const permission = (id: string, actions: readonly string[]) => ({
  resource: { type: 'composite', id },
  actions: [...actions],
});
const snapshot = (...permissions: AuthorizationSnapshot['permissions']): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions,
});

const customer = { id: 'c1', code: 'CU1', name: 'Sample Customer' };
const secondCustomer = { id: 'c2', code: 'CU2', name: 'Sample Second Customer' };
const detail = (overrides: Record<string, unknown> = {}) => ({
  id: customer.id,
  code: customer.code,
  name: customer.name,
  entity: {
    id: 'e1',
    name: customer.name,
    entityType: 'company',
    unifiedCreditCode: null,
    registeredAddress: null,
    phone: null,
    email: null,
  },
  group: null,
  salesperson: null,
  note: null,
  contacts: [],
  addresses: [],
  createdAt: at,
  updatedAt: at,
  ...overrides,
});
const pageOf = (items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const quotation = (id: string, docNo: string) => ({
  id,
  docNo,
  quoteDate: '2026-11-02',
  payableTotal: 120,
  handler: { userId: 'u1', name: 'Sample Seller' },
});
const stockRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'out1',
  docNo: 'CK-20261102-0001',
  docDate: '2026-11-02',
  warehouses: [
    { id: 'w1', name: 'Main warehouse' },
    { id: 'w2', name: 'Second warehouse' },
  ],
  handler: { userId: 'u1', name: 'Sample Keeper' },
  ...overrides,
});
const income = (overrides: Record<string, unknown> = {}) => ({
  id: 'in1',
  docNo: 'INCM-20261103-0001',
  date: '2026-11-03',
  status: 'draft',
  bindMode: 'none',
  customerId: customer.id,
  customer,
  payerName: null,
  invoiceToName: null,
  invoiceNo: null,
  incomeTypeCode: null,
  incomeTypeLabel: null,
  invoiceTypeCode: null,
  invoiceTypeLabel: null,
  fundAccountCode: null,
  fundAccountLabel: null,
  handler: null,
  projectCode: null,
  projectLabel: null,
  remark: '',
  totalAmount: 88,
  confirmedAt: null,
  voidedAt: null,
  createdAt: at,
  updatedAt: at,
  lines: [],
  files: [],
  ...overrides,
});

const notFound = () => new Response(null, { status: 404 });

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

const calls = (path: string): ApiCall[] =>
  api.mock.calls.map(([call]) => call).filter((call) => call.path === path);

/** jsdom 没有布局：按查询串回答断点，桌面认 min-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

let mounted: { unmount(): void }[] = [];
async function renderAt(route: string, grants: AuthorizationSnapshot) {
  for (const view of mounted) view.unmount();
  mounted = [];
  permissions = grants;
  const view = await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/customers' element={<CustomersPage />}>
          <Route path=':customerId' element={<CustomerDetailPage />} />
        </Route>
        <Route path='/income-records' element={<IncomeRecordsPage />}>
          <Route path='new' element={<IncomeRecordNewPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: (request: Request) => answerApi(api)(request),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
  mounted.push(view);
  return view;
}

const lookups = (call: ApiCall): unknown => {
  if (call.path === 'customers/c1') return detail();
  if (call.path === 'biz-dict/entries') {
    if (call.query?.dictType === 'income_type')
      return pageOf([{
        id: 'dict-it-01', dictType: 'income_type', code: 'IT-01', name: 'Sample income type',
        rate: null, isDefault: true, sort: 0,
      }]);
    return pageOf([]);
  }
  if (call.path.startsWith('person-options')) return pageOf([]);
  if (call.path.startsWith('reconciliation/partners'))
    return pageOf([customer, secondCustomer]);
  if (call.path === 'income-records') return pageOf([]);
  if (call.path === 'sale-invoice-records') return pageOf([]);
  if (call.path === 'sales-orders/o1')
    return { id: 'o1', orderNo: 'XS-20261102-0001', customerId: secondCustomer.id };
  return notFound();
};

beforeEach(() => {
  viewport(1024);
  api.mockClear();
  getSession.mockClear();
  answer = lookups;
});

afterEach(() => {
  for (const view of mounted) view.unmount();
  mounted = [];
  vi.unstubAllGlobals();
});

/** #1056 起收入类型是必填项：新建收入记录的保存先选类型，既有断言不变。 */
async function chooseIncomeType(): Promise<void> {
  await userEvent.click(await screen.findByRole('combobox', { name: 'Income type' }, WAIT));
  await userEvent.click(await screen.findByRole('option', { name: 'Sample income type' }, WAIT));
}

async function openDrawer(grants: AuthorizationSnapshot): Promise<HTMLElement> {
  await renderAt('/customers/c1', grants);
  return await screen.findByRole('dialog', { name: /Sample Customer/ }, WAIT);
}

describe('R-096 第二批 客户详情往来页签', () => {
  it('drawer has the four ledger tabs; quotations tab filters by customer with the designed columns', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'quotations')
        return pageOf([quotation('q1', 'QT-20261102-0001'), quotation('q2', 'QT-20261102-0002')]);
      return lookups(call);
    };
    const drawer = await openDrawer(snapshot(
      permission('customers', ['view']),
      permission('quotations', ['view']),
    ));
    for (const name of ['Quotations', 'Outbound records', 'Invoices', 'Receipts'])
      expect(await within(drawer).findByRole('tab', { name }, WAIT)).toBeInTheDocument();

    await userEvent.click(within(drawer).getByRole('tab', { name: 'Quotations' }));
    expect(await within(drawer).findByText('QT-20261102-0001', {}, WAIT)).toBeVisible();
    await waitFor(() => expect(within(drawer).getByText('QT-20261102-0002')).toBeVisible(), WAIT);

    // 读的是按客户过滤的报价列表，不是全量。
    expect(calls('quotations')[0]?.query?.customerId).toBe(customer.id);
    for (const header of ['Quotation number', 'Quote date', 'Payable total (yuan)', 'Salesperson'])
      expect(within(drawer).getByRole('columnheader', { name: header })).toBeInTheDocument();
    // 页签只有设计里的四列，不带客户与明细。
    expect(within(drawer).queryByRole('columnheader', { name: 'Customer' })).toBeNull();
  });

  it('outbound tab shows the warehouse names and sends the customer filter', async () => {
    answer = (call) => (call.method === 'GET' && call.path === 'stock-docs'
      ? pageOf([stockRow()])
      : lookups(call));
    const drawer = await openDrawer(snapshot(
      permission('customers', ['view']),
      permission('inventory', ['stockView']),
    ));
    await userEvent.click(within(drawer).getByRole('tab', { name: 'Outbound records' }));
    expect(await within(drawer).findByText('Main warehouse、Second warehouse')).toBeVisible();
    const request = calls('stock-docs')[0];
    expect(request?.query?.customerId).toBe(customer.id);
    expect(request?.query?.docType).toBe('out');
    // 没有 stockPriceView：金额列不画（服务端也不会回金额键）。
    expect(within(drawer).queryByRole('columnheader', { name: 'Payable total (yuan)' })).toBeNull();
  });

  it('draws the amount column on outbound records only with stockPriceView', async () => {
    answer = (call) => (call.method === 'GET' && call.path === 'stock-docs'
      ? pageOf([stockRow({ payableTotal: 120 })])
      : lookups(call));
    const drawer = await openDrawer(snapshot(
      permission('customers', ['view']),
      permission('inventory', ['stockView', 'stockPriceView']),
    ));
    await userEvent.click(within(drawer).getByRole('tab', { name: 'Outbound records' }));
    expect(await within(drawer).findByText('Main warehouse、Second warehouse')).toBeVisible();
    expect(
      within(drawer).getByRole('columnheader', { name: 'Payable total (yuan)' }),
    ).toBeInTheDocument();
    expect(within(drawer).getByText('¥120.00')).toBeVisible();
  });

  it('outbound tab falls back to the narrow ledger for sales: no inventory read grant needed', async () => {
    answer = (call) => (call.path === `customers/${customer.id}/finance-ledger`
      ? pageOf([{
          docNo: 'CK-20261104-0001',
          date: '2026-11-04',
          amount: 88,
          remark: 'Sample outbound note',
          warehouses: [
            { id: 'w1', name: 'Main warehouse' },
            { id: 'w2', name: 'Second warehouse' },
          ],
        }])
      : lookups(call));
    const drawer = await openDrawer(snapshot(
      permission('customers', ['view', 'financeLedgerView']),
    ));
    await userEvent.click(within(drawer).getByRole('tab', { name: 'Outbound records' }));
    expect(await within(drawer).findByText('CK-20261104-0001', {}, WAIT)).toBeVisible();
    expect(within(drawer).getByText('Main warehouse、Second warehouse')).toBeVisible();
    expect(within(drawer).getByText('¥88.00')).toBeVisible();
    // 窄读四键 + 仓库：单号不是链接，没有经办人列，也没有金额锁。
    expect(within(drawer).queryByRole('link', { name: 'CK-20261104-0001' })).toBeNull();
    expect(within(drawer).queryByRole('columnheader', { name: 'Handler' })).toBeNull();
    const narrow = calls(`customers/${customer.id}/finance-ledger`);
    expect(narrow[narrow.length - 1]?.query?.kind).toBe('out');
    expect(calls('stock-docs')).toHaveLength(0);
  });

  it('invoice and receipt tabs use the narrow ledger for sales: five columns including isRefund, no doc list requests', async () => {
    answer = (call) => {
      if (call.path === `customers/${customer.id}/finance-ledger`) {
        return pageOf([{
          docNo: call.query?.kind === 'invoice' ? 'INV-20261103-0001' : 'INCM-20261103-0001',
          date: '2026-11-03',
          amount: 88,
          remark: 'Sample note',
        }]);
      }
      return lookups(call);
    };
    const drawer = await openDrawer(snapshot(
      permission('customers', ['view', 'financeLedgerView']),
    ));

    await userEvent.click(within(drawer).getByRole('tab', { name: 'Invoices' }));
    expect(await within(drawer).findByText('INV-20261103-0001', {}, WAIT)).toBeVisible();
    expect(
      within(drawer).getByRole('columnheader', { name: 'Document number' }),
    ).toBeInTheDocument();
    for (const header of ['Invoice date', 'Total amount', 'Note'])
      expect(within(drawer).getByRole('columnheader', { name: header })).toBeInTheDocument();
    // 窄读没有发票号码，单号也不是链接。
    expect(within(drawer).queryByRole('columnheader', { name: 'Invoice number' })).toBeNull();
    expect(within(drawer).queryByRole('link', { name: 'INV-20261103-0001' })).toBeNull();
    expect(calls(`customers/${customer.id}/finance-ledger`)[0]?.query?.kind).toBe('invoice');
    expect(calls('sale-invoice-records')).toHaveLength(0);

    await userEvent.click(within(drawer).getByRole('tab', { name: 'Receipts' }));
    expect(await within(drawer).findByText('INCM-20261103-0001', {}, WAIT)).toBeVisible();
    const narrow = calls(`customers/${customer.id}/finance-ledger`);
    expect(narrow[narrow.length - 1]?.query?.kind).toBe('income');
    expect(calls('income-records')).toHaveLength(0);
  });

  it('receipts tab shows refunds as negative red amounts with a Refund badge in narrow and full modes', async () => {
    answer = (call) => {
      if (call.path === `customers/${customer.id}/finance-ledger`) {
        return pageOf([
          { docNo: 'INCM-20261104-0002', date: '2026-11-04', amount: -200, isRefund: true, remark: 'Sample refund note' },
          { docNo: 'INCM-20261104-0001', date: '2026-11-03', amount: 1000, isRefund: false, remark: 'Sample receipt note' },
        ]);
      }
      if (call.path === 'income-records') {
        return pageOf([
          { id: 'ir2', docNo: 'INCM-20261104-0002', date: '2026-11-04', totalAmount: 200, isRefund: true, remark: 'Sample refund note' },
          { id: 'ir1', docNo: 'INCM-20261104-0001', date: '2026-11-03', totalAmount: 1000, isRefund: false, remark: 'Sample receipt note' },
        ]);
      }
      return lookups(call);
    };
    const narrowDrawer = await openDrawer(snapshot(
      permission('customers', ['view', 'financeLedgerView']),
    ));
    await userEvent.click(within(narrowDrawer).getByRole('tab', { name: 'Receipts' }));
    expect(await within(narrowDrawer).findByText('INCM-20261104-0002', {}, WAIT)).toBeVisible();
    const narrowRefund = await within(narrowDrawer).findByText('-¥200.00', {}, WAIT);
    expect(narrowRefund).toBeVisible();
    expect(narrowRefund.className).toContain('text-destructive');
    expect(within(narrowDrawer).getAllByText('Refund').length).toBeGreaterThan(0);
    expect(within(narrowDrawer).getByText('¥1,000.00')).toBeVisible();

    const fullDrawer = await openDrawer(snapshot(
      permission('customers', ['view']),
      permission('incomeRecords', ['view']),
    ));
    await userEvent.click(within(fullDrawer).getByRole('tab', { name: 'Receipts' }));
    expect(await within(fullDrawer).findByText('INCM-20261104-0002', {}, WAIT)).toBeVisible();
    const fullRefund = await within(fullDrawer).findByText('-¥200.00', {}, WAIT);
    expect(fullRefund).toBeVisible();
    expect(fullRefund.className).toContain('text-destructive');
    expect(within(fullDrawer).getAllByText('Refund').length).toBeGreaterThan(0);
  });

  it('without the invoice view or the narrow action a finance tab shows the no-permission state and sends no request', async () => {
    const drawer = await openDrawer(snapshot(permission('customers', ['view'])));
    await userEvent.click(within(drawer).getByRole('tab', { name: 'Invoices' }));
    expect(
      await within(drawer).findByText(enUS.customers.ledger.noPermission, {}, WAIT),
    ).toBeVisible();
    expect(calls('sale-invoice-records')).toHaveLength(0);
    expect(calls(`customers/${customer.id}/finance-ledger`)).toHaveLength(0);
  });

  it('the receive button follows incomeRecords.create and opens the new income page with the customer', async () => {
    const drawer = await openDrawer(snapshot(
      permission('customers', ['view']),
      permission('incomeRecords', ['create']),
    ));
    
    expect(
      await within(drawer).findByRole('button', { name: /Receive payment/ }, WAIT),
    ).toHaveAttribute('href', `/income-records/new?customerId=${customer.id}`);

    // 反向：没有 incomeRecords.create。先等到「编辑」按钮出现（授权已解析的稳定态），
    // 再断言收款按钮不存在 —— 不拿加载中的空状态冒充。
    const without = await openDrawer(snapshot(
      permission('customers', ['view', 'update']),
    ));
    expect(await within(without).findByRole('button', { name: 'Edit' }, WAIT)).toBeVisible();
    expect(within(without).queryByRole('button', { name: /Receive payment/ })).toBeNull();
  });
});

describe('R-022 第 8 条 收入记录新建页预填', () => {
  it('preselects the customer from customerId, defaults to no binding, and saves customerId', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income();
      }
      return lookups(call);
    };
    await renderAt(`/income-records/new?customerId=${customer.id}`, snapshot(
      permission('incomeRecords', ['create', 'view']),
      permission('bizDict', ['view']),
      permission('bizOptions', ['view']),
      permission('receivableRecons', ['view']),
    ));

    expect(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT))
      .toHaveTextContent('No binding');
    const customerSelect = await screen.findByRole('combobox', { name: 'Customer' }, WAIT);
    await waitFor(() => expect(customerSelect).toHaveTextContent(customer.name), WAIT);
    await chooseIncomeType();

    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Total amount' }, WAIT),
      '88',
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      bindMode: 'none',
      customerId: customer.id,
      amount: 88,
    });
  });

  it('with salesOrderId binds that order and takes the customer from the order', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income({ customerId: secondCustomer.id, customer: secondCustomer });
      }
      return lookups(call);
    };
    await renderAt(
      `/income-records/new?salesOrderId=o1&customerId=${customer.id}`,
      snapshot(
        permission('incomeRecords', ['create', 'view']),
        permission('bizDict', ['view']),
        permission('bizOptions', ['view']),
        permission('receivableRecons', ['view']),
        permission('salesOrders', ['view']),
      ),
    );

    expect(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT))
      .toHaveTextContent('Bind sales orders');
    // 两个参数都带时以订单上的客户为准。
    const customerSelect = await screen.findByRole('combobox', { name: 'Customer' }, WAIT);
    await waitFor(() => expect(customerSelect).toHaveTextContent(secondCustomer.name), WAIT);
    expect(
      await screen.findByRole('textbox', { name: 'Upstream document' }, WAIT),
    ).toHaveValue('XS-20261102-0001');
    await chooseIncomeType();

    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Income amount' }, WAIT),
      '88',
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      bindMode: 'sales_order',
      customerId: secondCustomer.id,
      lines: [{ salesOrderId: 'o1', amount: 88 }],
    });
  });
});
