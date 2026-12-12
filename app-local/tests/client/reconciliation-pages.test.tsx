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
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import IncomeRecordDetailPage from '../../client/pages/income-records/detail/index.js';
import IncomeRecordEditPage from '../../client/pages/income-records/edit.js';
import IncomeRecordsPage from '../../client/pages/income-records/index.js';
import IncomeRecordNewPage from '../../client/pages/income-records/new.js';
import ReceivableReconDetailPage from '../../client/pages/receivable-recons/detail/index.js';
import ReceivableReconEditPage from '../../client/pages/receivable-recons/edit.js';
import ReceivableReconsPage from '../../client/pages/receivable-recons/index.js';
import PayableReconDetailPage from '../../client/pages/payable-recons/detail/index.js';
import PayableReconEditPage from '../../client/pages/payable-recons/edit.js';
import PayableReconsPage from '../../client/pages/payable-recons/index.js';
import ReceivableReconNewPage from '../../client/pages/receivable-recons/new.js';
import SaleInvoiceRecordsPage from '../../client/pages/sale-invoice-records/index.js';
import SaleInvoiceRecordNewPage from '../../client/pages/sale-invoice-records/new.js';
import { today } from '../../client/pages/orders/model.js';
import packageMetadata from '../../package.json' with { type: 'json' };
import { NavigationMenu } from '../../client/layouts/components/navigation-menu';
import { AppSidebarProvider } from '../../client/layouts/components/app-sidebar';
import {
  createAppSidebarPreferenceStore,
  SidebarPreferenceProvider,
} from '../../client/layouts/use-sidebar-preference.js';
import {
  buildRouteNavigation,
  useRouteNavigation,
  routeKey,
} from '../../client/routing/route-navigation';
import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';

/** R-065 第二片页面：真实应用 hook 与路由，HTTP 用夹具；数据一律编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const at = '2026-11-28T08:00:00.000Z';
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const DOC_ACTIONS = ['view', 'create', 'update', 'confirm', 'void'];
const finance = (): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    ...['incomeRecords', 'saleInvoiceRecords', 'receivableRecons', 'payableRecons']
      .map((id) => grant(id, DOC_ACTIONS)),
    grant('salesOrders', ['view', 'financeView']),
    grant('purchaseOrders', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
});
const sales = (): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view', 'viewPrice']),
    grant('items', ['view']),
  ],
});
const notFound = () => new Response(null, { status: 404 });
const pageOf = (items: unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

const customer = { id: 'c1', code: 'CU1', name: 'Sample Customer' };
const sourceOut = {
  id: 'out1', docNo: 'CK-20261127-0001', docDate: '2026-11-27',
  partnerId: customer.id, partnerName: customer.name, reason: 'sale_out',
  status: 'posted', totalQty: 5,
};
const snapshot = {
  id: 'sl1', reconId: 'r1', side: 'out', sourceDocId: 'out1', itemId: 'i1',
  item: { id: 'i1', code: 'M0001', name: 'Sample Sheet', spec: null, unitCode: 'KG' },
  qty: 5, taxRate: 13, taxIncludedPrice: 20, taxIncludedAmount: 100, settledAmount: 60, note: null,
};
const recon = (overrides: Record<string, unknown> = {}) => ({
  id: 'r1', docNo: 'YS-20261128-0001', reconDate: '2026-11-28',
  expectedPayDate: null, periodAmount: 500, status: 'draft',
  reconStatus: 'unsettled', reconciledIncomeAmount: 0, reconciledInvoiceAmount: 0,
  customer, supplier: null, contactName: null, phone: null, invoiceTypeCode: null,
  handler: null, projectCode: null, remark: '', confirmedAt: null, voidedAt: null,
  createdAt: at, updatedAt: at, snapshotLines: [snapshot], files: [],
  ...overrides,
});
const income = (overrides: Record<string, unknown> = {}) => ({
  id: 'in1', docNo: 'INCM-20261128-0001', date: '2026-11-28', status: 'draft',
  bindMode: 'receivable_recon', customerId: customer.id, customer,
  payerName: null, invoiceToName: null, invoiceNo: null,
  incomeTypeCode: null, incomeTypeLabel: null, invoiceTypeCode: null,
  invoiceTypeLabel: null, fundAccountCode: null, fundAccountLabel: null,
  handler: null, projectCode: null, projectLabel: null, remark: '',
  totalAmount: 100, confirmedAt: null, voidedAt: null, createdAt: at, updatedAt: at,
  lines: [{
    id: 'il1', recordId: 'in1', salesOrderId: null, receivableReconId: 'r1',
    orderPayableAmount: 500, receivedBefore: 0, amount: 100, note: null,
  }],
  files: [],
  ...overrides,
});
const salesOrder = {
  id: 'o1', orderNo: 'XS-20261127-0001', orderDate: '2026-11-27', status: 'ordered',
  customerId: 'c1', customer, payableTotal: 500, paidAmount: 0,
  receivedAmount: 120, invoicedAmount: 80, remark: '', submittedAt: at,
  createdAt: at, updatedAt: at, lines: [],
};
/** RS-FIN-010：上游单据的客户刻意不在下拉的前 100 个里，证明客户框的值来自单据。 */
const orderCustomer = { id: 'c2', code: 'CU2', name: 'Order Customer' };
const salesOrderWithOtherCustomer = {
  ...salesOrder, id: 'o2', orderNo: 'XS-20261127-0002',
  customerId: orderCustomer.id, customer: orderCustomer,
};
/** 应付对账单的列表行：供应商只有窄引用（id/code/name）；数据编造。 */
const supplier = { id: 's1', code: 'SU1', name: 'Sample Supplier' };
const payableRecon = recon({
  id: 'p1', docNo: 'YF-20261128-0001', customer: null, supplier,
  reconciledPaidAmount: 0,
});

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
/** 服务端状态：作废收入记录后核销列回到原值。 */
let reconAfterVoid = recon();
let voided = false;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname}</span>;
}

let mounted: { unmount(): void }[] = [];
async function renderAt(route: string, grants: AuthorizationSnapshot) {
  for (const view of mounted) view.unmount();
  mounted = [];
  permissions = grants;
  const view = await renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/income-records' element={<IncomeRecordsPage />}>
          <Route path='new' element={<IncomeRecordNewPage />} />
          <Route path=':incomeRecordId' element={<IncomeRecordDetailPage />}>
            <Route path='edit' element={<IncomeRecordEditPage />} />
          </Route>
        </Route>
        <Route path='/sale-invoice-records' element={<SaleInvoiceRecordsPage />}>
          <Route path='new' element={<SaleInvoiceRecordNewPage />} />
        </Route>
        <Route path='/receivable-recons' element={<ReceivableReconsPage />}>
          <Route path='new' element={<ReceivableReconNewPage />} />
          <Route path=':receivableReconId' element={<ReceivableReconDetailPage />}>
            <Route path='edit' element={<ReceivableReconEditPage />} />
          </Route>
        </Route>
        <Route path='/payable-recons' element={<PayableReconsPage />}>
          <Route path=':payableReconId' element={<PayableReconDetailPage />}>
            <Route path='edit' element={<PayableReconEditPage />} />
          </Route>
        </Route>
        <Route path='/sales-orders/:salesOrderId' element={<SalesOrderDetailPage />} />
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
  if (call.path === 'biz-dict/entries') return pageOf([]);
  if (call.path.startsWith('person-options')) return pageOf([]);
  if (call.path.startsWith('reconciliation/partners')) return pageOf([customer]);
  if (call.path.startsWith('reconciliation/source-docs')) return pageOf([sourceOut]);
  if (call.path.startsWith('sales-orders/receivable')) return pageOf([salesOrder]);
  if (call.path.startsWith('receivable-recons/options'))
    return pageOf([{
      id: 'r1', docNo: recon().docNo, reconDate: recon().reconDate,
      periodAmount: 500, reconciledIncomeAmount: reconAfterVoid.reconciledIncomeAmount,
      reconciledInvoiceAmount: reconAfterVoid.reconciledInvoiceAmount,
    }]);
  if (call.path === 'income-records') return pageOf([]);
  if (call.path === 'sale-invoice-records') return pageOf([]);
  if (call.path === 'receivable-recons') return pageOf([]);
  if (call.path === 'payable-recons') return pageOf([]);
  if (call.path === 'receivable-recons/r1') return reconAfterVoid;
  if (call.path === 'income-records/in1') return income();
  if (call.path === 'sales-orders/o1') return salesOrder;
  if (call.path === 'items') return pageOf([]);
  if (call.path === 'warehouses') return pageOf([]);
  return notFound();
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  api.mockClear();
  getSession.mockClear();
  voided = false;
  reconAfterVoid = recon();
  answer = lookups;
});

afterEach(() => {
  for (const view of mounted) view.unmount();
  mounted = [];
  vi.unstubAllGlobals();
});

describe('R-065 reconciliation pages', () => {
  it('creates a receivable recon from checked outbound docs and shows a read-only snapshot', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'receivable-recons') {
        created = call.json;
        return recon();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    // 先等到目标结构（勾选按钮）真的出现，再操作。
    expect(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    expect(await screen.findByText('CK-20261127-0001', {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('checkbox', { name: 'Select document CK-20261127-0001' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Add selected documents' }, WAIT),
    );
    await user.click(await screen.findByRole('combobox', { name: 'Customer' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'CU1 Sample Customer' }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT),
      '500',
    );
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      reconDate: today(), periodAmount: 500, outStockDocIds: ['out1'],
    });
    expect(created).not.toHaveProperty('purchaseStockDocIds');

    await renderAt('/receivable-recons/r1', finance());
    expect(await screen.findByText(/Sample Sheet/u, {}, WAIT)).toBeVisible();
    expect(screen.getByText('out1')).toBeVisible();
    // 快照只读：详情里没有可改的数量或金额输入框。
    expect(screen.queryByRole('textbox', { name: /quantity/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove line/i })).not.toBeInTheDocument();
  });

  it('逐单核销金额：明细表逐单可填，保存带到请求，编辑页回读原值', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'receivable-recons') {
        created = call.json;
        return recon();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    expect(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    await user.click(await screen.findByRole('checkbox', { name: 'Select document CK-20261127-0001' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Add selected documents' }, WAIT));
    // 等明细行上的核销金额框真的出现，再填；填之前不碰保存按钮。
    const amount = await screen.findByRole('textbox', { name: 'Settlement amount out1' }, WAIT);
    await user.type(amount, '60');
    await user.click(await screen.findByRole('combobox', { name: 'Customer' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'CU1 Sample Customer' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT), '500');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ settledAmounts: { out1: 60 } });

    await renderAt('/receivable-recons/r1/edit', finance());
    expect(
      await screen.findByRole('textbox', { name: 'Settlement amount out1' }, WAIT),
    ).toHaveValue('60.00');
  });

  it('uses the application DatePicker on the income form, blocks an empty date and submits YYYY-MM-DD', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    expect(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select a receivable statement' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Income amount' }, WAIT),
      '100',
    );
    const dateInput = await screen.findByLabelText(/Income date/u, {}, WAIT);
    expect(dateInput).toHaveAttribute('type', 'text');
    expect((dateInput as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/u);

    // 清空必填日期：提示出现，且不发 POST。
    fireEvent.change(dateInput, { target: { value: '' } });
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    expect(await screen.findByText(enUS.reconciliation.errors.dateRequired, {}, WAIT)).toBeVisible();
    expect(created).toBeUndefined();

    fireEvent.change(dateInput, { target: { value: '2026-12-18' } });
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ incomeDate: '2026-12-18' });
  });

  it('uses the application DatePicker inputs on the recon form, blocks an empty statement date and submits YYYY-MM-DD', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'receivable-recons') {
        created = call.json;
        return recon();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    expect(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    await user.click(
      await screen.findByRole('checkbox', { name: 'Select document CK-20261127-0001' }, WAIT),
    );
    await user.click(await screen.findByRole('button', { name: 'Add selected documents' }, WAIT));
    await user.click(await screen.findByRole('combobox', { name: 'Customer' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'CU1 Sample Customer' }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT),
      '500',
    );

    const reconDate = await screen.findByLabelText(/Statement date/u, {}, WAIT);
    const expectedPay = await screen.findByLabelText(/Expected payment date/u, {}, WAIT);
    expect(reconDate).toHaveAttribute('type', 'text');
    expect(expectedPay).toHaveAttribute('type', 'text');

    // 清空必填日期：提示出现，且不发 POST。
    fireEvent.change(reconDate, { target: { value: '' } });
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    expect(await screen.findByText(enUS.reconciliation.errors.dateRequired, {}, WAIT)).toBeVisible();
    expect(created).toBeUndefined();

    fireEvent.change(reconDate, { target: { value: '2026-12-19' } });
    fireEvent.change(expectedPay, { target: { value: '2027-01-19' } });
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      reconDate: '2026-12-19', expectedPayDate: '2027-01-19',
    });
  });

  it('binds a confirmed statement when creating an income record', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    expect(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select a receivable statement' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Income amount' }, WAIT),
      '100',
    );
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      incomeDate: today(), bindMode: 'receivable_recon',
      lines: [{ receivableReconId: 'r1', amount: 100 }],
    });
    expect(JSON.stringify(created)).not.toContain('salesOrderId');
    expect(created).not.toHaveProperty('confirm');
  });

  it('RS-FIN-010：绑销售订单后客户框禁用，值来自订单', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income();
      }
      if (call.path.startsWith('sales-orders/receivable')) {
        return pageOf([salesOrderWithOtherCustomer]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(
      await screen.findByRole('button', { name: 'Select a sales order' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select order XS-20261127-0002' }, WAIT),
    );

    const customerBox = await screen.findByRole('combobox', { name: 'Customer' }, WAIT);
    expect(customerBox).toBeDisabled();
    expect(customerBox).toHaveTextContent('CU2 Order Customer');
    await user.type(
      await screen.findByRole('textbox', { name: 'Income amount' }, WAIT),
      '100',
    );
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      bindMode: 'sales_order', customerId: 'c2',
      lines: [{ salesOrderId: 'o2', amount: 100 }],
    });
  });

  it('RS-FIN-010：绑应收对账单后客户框禁用，值来自对账单', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income();
      }
      if (call.path.startsWith('receivable-recons/options')) {
        return pageOf([{
          id: 'r1', docNo: recon().docNo, reconDate: recon().reconDate,
          periodAmount: 500, reconciledIncomeAmount: 0, reconciledInvoiceAmount: 0,
          customerId: orderCustomer.id, customer: orderCustomer,
        }]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select a receivable statement' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT),
    );

    const customerBox = await screen.findByRole('combobox', { name: 'Customer' }, WAIT);
    expect(customerBox).toBeDisabled();
    expect(customerBox).toHaveTextContent('CU2 Order Customer');
    await user.type(
      await screen.findByRole('textbox', { name: 'Income amount' }, WAIT),
      '100',
    );
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      bindMode: 'receivable_recon', customerId: 'c2',
      lines: [{ receivableReconId: 'r1', amount: 100 }],
    });
  });

  it('RS-FIN-010：不绑单据时客户框可选，手工选的客户随请求体发送', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'No binding' }, WAIT));

    const customerBox = await screen.findByRole('combobox', { name: 'Customer' }, WAIT);
    expect(customerBox).toBeEnabled();
    await user.click(customerBox);
    await user.click(await screen.findByRole('option', { name: 'CU1 Sample Customer' }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Total amount' }, WAIT),
      '50',
    );
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ bindMode: 'none', amount: 50, customerId: 'c1' });
  });

  it('RS-FIN-010：编辑已绑单据的收入记录，客户框同样禁用并显示单据客户', async () => {
    await renderAt('/income-records/in1/edit', finance());
    const customerBox = await screen.findByRole('combobox', { name: 'Customer' }, WAIT);
    expect(customerBox).toBeDisabled();
    expect(customerBox).toHaveTextContent('CU1 Sample Customer');
  });

  it('shows the two reconciled amounts and status, and reverts them after voiding the record', async () => {
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records/in1/void') {
        voided = true;
        reconAfterVoid = recon({
          status: 'confirmed', reconStatus: 'unsettled',
          reconciledIncomeAmount: 0, reconciledInvoiceAmount: 0,
        });
        return income({ status: 'void' });
      }
      return lookups(call);
    };
    reconAfterVoid = recon({
      status: 'confirmed', reconStatus: 'partial',
      reconciledIncomeAmount: 100, reconciledInvoiceAmount: 0,
    });
    const user = userEvent.setup();
    await renderAt('/income-records/in1', finance());
    expect((await screen.findAllByText('INCM-20261128-0001', {}, WAIT)).length).toBeGreaterThan(0);

    await renderAt('/receivable-recons/r1', finance());
    // 列表也有「已核销收款」列头（详情以浮层盖在列表上），所以断言限定在详情的核销区块里。
    const panel = await screen.findByRole('region', { name: 'Reconciliation' }, WAIT);
    expect(await within(panel).findByText('Reconciled receipts', {}, WAIT)).toBeVisible();
    expect(within(panel).getByText('Reconciled invoices')).toBeVisible();
    expect(within(panel).getByText('Partially settled')).toBeVisible();
    expect(within(panel).getByText('¥100.00')).toBeVisible();

    await renderAt('/income-records/in1', finance());
    await user.click(await screen.findByRole('button', { name: 'Void' }, WAIT));
    const dialog = await screen.findByRole(
      'dialog', { name: /Void INCM-20261128-0001/u }, WAIT,
    );
    const confirmButton = await within(dialog).findByTestId('void-reason-confirm', {}, WAIT);
    expect(confirmButton).toBeDisabled();
    const reason = await within(dialog).findByRole(
      'textbox', { name: enUS.voidReason.reasonLabel }, WAIT,
    );
    await user.type(reason, 'R080 重复单据');
    expect(confirmButton).toBeEnabled();
    await user.click(confirmButton);
    await waitFor(() => expect(voided).toBe(true), WAIT);
    const voidCall = api.mock.calls
      .map(([call]) => call as ApiCall)
      .find((call) => call.method === 'POST' && call.path === 'income-records/in1/void');
    expect(voidCall?.json).toEqual({ reason: 'R080 重复单据' });

    await renderAt('/receivable-recons/r1', finance());
    const after = await screen.findByRole('region', { name: 'Reconciliation' }, WAIT);
    expect(await within(after).findByText('Reconciled receipts', {}, WAIT)).toBeVisible();
    expect(within(after).getByText('Not settled')).toBeVisible();
    expect(within(after).getAllByText('¥0.00').length).toBeGreaterThan(0);
  });

  it('shows received and invoiced amounts on the sales order detail without touching purchase links', async () => {
    await renderAt('/sales-orders/o1', sales());
    expect(await screen.findByText('XS-20261127-0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('Received amount', {}, WAIT)).toBeVisible();
    expect(screen.getByText(/120/u)).toBeVisible();
    expect(screen.getByText('Invoiced amount')).toBeVisible();
    expect(screen.getByText(/80/u)).toBeVisible();
  });

  it('hides all four finance page entries from a non-finance role', async () => {
    const routes: AppClientRegisteredRoute[] = [
      'incomeRecords', 'saleInvoiceRecords', 'receivableRecons', 'payableRecons',
    ].map((id) => ({
      id, name: id, path: `/${id}`, packageName: packageMetadata.name,
      source: 'application', auth: 'required',
      authz: { resource: { type: 'page', id }, action: 'access' },
      navigation: { title: `navigation.${id}` },
      componentLoader: async () => ({ default: () => null }),
    }));
    function Menu(): ReactElement {
      const { items } = useRouteNavigation(routes);
      return (
        <NavigationMenu
          items={items}
          label='Finance navigation'
          selectedKey={routeKey(routes[0]!)}
        />
      );
    }
    async function renderMenu(grants: AuthorizationSnapshot) {
      permissions = grants;
      return await renderWithApp(
        <SidebarPreferenceProvider value={createAppSidebarPreferenceStore('/main')}>
          <AppSidebarProvider><Menu /></AppSidebarProvider>
        </SidebarPreferenceProvider>,
        {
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
    await renderMenu(sales());
    expect(await screen.findByRole('navigation', { name: 'Finance navigation' }, WAIT)).toBeVisible();
    for (const label of ['Income records', 'Sale invoices', 'Receivable statements', 'Payable statements']) {
      expect(screen.queryByRole('link', { name: label })).not.toBeInTheDocument();
    }

    // R-085 归组后四页在「财务」组里、不占顶层；菜单怎么画（紧凑态先点开组）由
    // company-navigation 的测试守，这里只断言导航数据。
    const menu = buildRouteNavigation(routes, new Set());
    const finance = menu.find(({ route }) => route.name === 'businessFinance');
    expect(finance?.children.map(({ route }) => route.name)).toEqual([
      'incomeRecords', 'saleInvoiceRecords', 'receivableRecons', 'payableRecons',
    ]);
    expect(menu.filter(({ route }) => route.componentLoader)).toEqual([]);
    void act;
  });

});


describe('取消按钮与金额列', () => {
  it('renders the cancel action with an icon on the income record form', async () => {
    await renderAt('/income-records/new', finance());
    const cancel = await screen.findByRole('button', { name: enUS.actions.cancel }, WAIT);
    expect(cancel.querySelector('svg')).not.toBeNull();
    expect(cancel.querySelector('[data-icon="inline-start"]')).not.toBeNull();
  });

  it('uses the shared amount field for the income line amount', async () => {
    await renderAt('/income-records/new', finance());
    const amount = await screen.findByRole('textbox', { name: 'Income amount' }, WAIT);
    expect(amount).toHaveAttribute('inputmode', 'decimal');
    fireEvent.change(amount, { target: { value: '-5' } });
    expect(amount).toHaveValue('5.00');
    fireEvent.change(amount, { target: { value: '1234.5' } });
    fireEvent.blur(amount);
    expect(amount).toHaveValue('1,234.50');
  });

  it('uses the shared amount field for the reconciliation period amount', async () => {
    await renderAt('/receivable-recons/new', finance());
    const amount = await screen.findByRole('textbox', { name: enUS.reconciliation.periodAmount }, WAIT);
    expect(amount).toHaveAttribute('inputmode', 'decimal');
    fireEvent.change(amount, { target: { value: '-5' } });
    expect(amount).toHaveValue('5.00');
    fireEvent.change(amount, { target: { value: '1234.5' } });
    fireEvent.blur(amount);
    expect(amount).toHaveValue('1,234.50');
  });

  it('renders the cancel action with an icon on the sale invoice form', async () => {
    await renderAt('/sale-invoice-records/new', finance());
    const cancel = await screen.findByRole('button', { name: enUS.actions.cancel }, WAIT);
    expect(cancel.querySelector('svg')).not.toBeNull();
    expect(cancel.querySelector('[data-icon="inline-start"]')).not.toBeNull();
  });

  it('renders amounts with thousands separators and keeps the header right-aligned', async () => {
    answer = (call) => (call.path === 'income-records'
      ? pageOf([
          income({ id: 'in2', docNo: 'INCM-20261128-0002', totalAmount: 1200 }),
          income({ id: 'in3', docNo: 'INCM-20261128-0003', totalAmount: undefined }),
        ])
      : lookups(call));
    await renderAt('/income-records', finance());

    const amount = await screen.findByText('¥1,200.00', {}, WAIT);
    expect(amount).toHaveClass('text-right');
    expect(amount).toHaveClass('tabular-nums');
    const header = await screen.findByRole('columnheader', { name: enUS.reconciliation.totalAmount }, WAIT);
    expect(header.querySelector('.text-right')).not.toBeNull();
    expect(screen.queryByText('¥0.00')).toBeNull();
  });
});

/** 前端自适应：文案、限宽、金额、空态、窄屏、脏表单离开。 */
describe('finance list and form adaptation', () => {
  it('shows localized binding mode labels instead of raw values', async () => {
    await renderAt('/income-records/new', finance());
    const combo = await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT);
    await waitFor(() => expect(combo.textContent).not.toContain('sales_order'), WAIT);
    expect(combo.textContent).toContain(enUS.reconciliation.bindSalesOrder);
  });

  it('maps an internal finance reason to a localized message, not the raw rule code', async () => {
    answer = (call) => {
      if (call.path === 'income-records/missing')
        return Response.json(
          { error: { reason: 'FINANCE_NOT_FOUND', message: 'Reconciliation rule violated: finance-not-found' } },
          { status: 422 },
        );
      return lookups(call);
    };
    await renderAt('/income-records/missing', finance());
    expect(
      await screen.findByText(enUS.reconciliation.errors.notFound, {}, WAIT),
    ).toBeVisible();
    expect(document.body.textContent).not.toContain('finance-not-found');
  });

  it('limits the single-column form to a readable width', async () => {
    await renderAt('/income-records/new', finance());
    const form = await waitFor(() => {
      const found = document.querySelector('form[data-slot="feedback-form"]');
      expect(found).not.toBeNull();
      return found!;
    }, WAIT);
    expect(form).toHaveClass('max-w-3xl');
  });

  it('right-aligns amount cells and keeps two decimals', async () => {
    answer = (call) => (call.path === 'income-records' ? pageOf([income()]) : lookups(call));
    await renderAt('/income-records', finance());
    const amount = await screen.findByText('¥100.00', {}, WAIT);
    expect(amount).toHaveClass('text-right');
    expect(amount).toHaveClass('tabular-nums');
  });

  it('offers a next step in the empty state only with create permission', async () => {
    await renderAt('/income-records', finance());
    await waitFor(() => expect(document.body.textContent).toContain(enUS.incomeRecords.emptyHint), WAIT);
    const enabled = screen.getAllByRole('button', { name: 'New income record' });
    expect(enabled).toHaveLength(2);
    expect(enabled[1]?.querySelector('svg')).not.toBeNull();

    const reader: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [grant('incomeRecords', ['view'])],
    };
    await renderAt('/income-records', reader);
    await waitFor(() => expect(document.body.textContent).toContain(enUS.incomeRecords.emptyHint), WAIT);
    expect(screen.queryAllByRole('button', { name: 'New income record' })).toHaveLength(0);
  });

  it('renders phone cards instead of a table below md', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    answer = (call) => (call.path === 'income-records' ? pageOf([income()]) : lookups(call));
    await renderAt('/income-records', finance());
    const list = await screen.findByRole('list', {}, WAIT);
    // Skeleton rows are cards too now; wait for the real record's article.
    const cards = await within(list).findAllByRole('article', {}, WAIT);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveTextContent('INCM-20261128-0001');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('recon list shows upstream document numbers and split reconciliation statuses', async () => {
    answer = (call) => (call.path === 'payable-recons'
      ? pageOf([recon({
          ...payableRecon,
          sourceDocNos: ['RK-20261128-0001'],
          paidStatus: 'partial', invoiceStatus: 'settled',
        })])
      : lookups(call));
    await renderAt('/payable-recons', finance());
    for (const name of [
      enUS.reconciliation.sourceDocNos,
      enUS.reconciliation.paidStatus,
      enUS.reconciliation.invoiceStatus,
    ]) {
      expect(await screen.findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
    const docCell = await screen.findByText('RK-20261128-0001', {}, WAIT);
    const row = docCell.closest('tr');
    expect(row).not.toBeNull();
    expect(row).toHaveTextContent(String(enUS.reconciliation.reconStatusValues.partial));
    expect(row).toHaveTextContent(String(enUS.reconciliation.reconStatusValues.settled));
  });

  it('shows the supplier name in the payable list column and on the phone card', async () => {
    answer = (call) => (call.path === 'payable-recons' ? pageOf([payableRecon]) : lookups(call));
    await renderAt('/payable-recons', finance());
    const cell = await screen.findByText('Sample Supplier', {}, WAIT);
    expect(cell).toBeVisible();
    // 名称就在这一行的供应商列里，不在别处。
    const row = cell.closest('tr');
    expect(row).not.toBeNull();
    expect(row).toHaveTextContent('YF-20261128-0001');

    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    await renderAt('/payable-recons', finance());
    const list = await screen.findByRole('list', {}, WAIT);
    const cards = await within(list).findAllByRole('article', {}, WAIT);
    const card = cards.find((entry) => entry.textContent?.includes('YF-20261128-0001'));
    expect(card).toBeDefined();
    expect(card).toHaveTextContent('Sample Supplier');
  });

  it('confirms leaving a dirty form and leaves a clean one directly', async () => {
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.type(await screen.findByRole('textbox', { name: 'Payer' }, WAIT), 'Jane');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent('Discard changes?');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/income-records/new'), WAIT);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    const again = await screen.findByRole('alertdialog', {}, WAIT);
    await user.click(within(again).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/income-records'), WAIT);

    await renderAt('/income-records/new', finance());
    await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/income-records'), WAIT);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

/**
 * RS-FIN-012/013/014/015：对账单表头三字段、两张列表的三列与逐列只读明细表。
 * 数据一律编造；界面上不许出现 expectedPayDate / contactName 这类原始键名。
 */
describe('RS-FIN-012/013/014/015 reconciliation columns', () => {
  it('RS-FIN-012 fills the three header fields and echoes them when editing', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'receivable-recons') {
        created = call.json;
        return recon();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    // 先等表单真的出现，再填；每一个字段都用可访问名定位。
    expect(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    await user.click(await screen.findByRole('checkbox', { name: 'Select document CK-20261127-0001' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Add selected documents' }, WAIT));
    await user.click(await screen.findByRole('combobox', { name: 'Customer' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'CU1 Sample Customer' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT), '500');

    const expectedPay = await screen.findByLabelText(/Expected payment date/u, {}, WAIT);
    expect(expectedPay).toHaveAttribute('type', 'text');
    fireEvent.change(expectedPay, { target: { value: '2027-03-15' } });
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.contactName }, WAIT),
      'Jane Doe',
    );
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.phone }, WAIT),
      '021-88888888',
    );
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      expectedPayDate: '2027-03-15', contactName: 'Jane Doe', phone: '021-88888888',
    });
    expect(document.body.textContent).not.toContain('expectedPayDate');
    expect(document.body.textContent).not.toContain('contactName');

    // 回显：编辑页从详情回包取三个值，input 里必须真的有值。
    answer = (call) => (call.path === 'receivable-recons/r1'
      ? recon({
          expectedPayDate: '2027-03-15', contactName: 'Jane Doe', phone: '021-88888888',
        })
      : lookups(call));
    await renderAt('/receivable-recons/r1/edit', finance());
    expect(await screen.findByLabelText(/Expected payment date/u, {}, WAIT)).toHaveValue('2027-03-15');
    expect(
      await screen.findByRole('textbox', { name: enUS.reconciliation.contactName }, WAIT),
    ).toHaveValue('Jane Doe');
    expect(
      await screen.findByRole('textbox', { name: enUS.reconciliation.phone }, WAIT),
    ).toHaveValue('021-88888888');
  });

  it('RS-FIN-013/015 shows expected payment date, handler and remark on both recon lists', async () => {
    answer = (call) => {
      if (call.path === 'receivable-recons')
        return pageOf([recon({
          expectedPayDate: '2027-02-20',
          handler: { userId: 'u2', name: 'Zhang San' },
          remark: '一期对账',
        })]);
      if (call.path === 'payable-recons')
        return pageOf([recon({
          ...payableRecon,
          expectedPayDate: '2027-04-01',
          handler: { userId: 'u3', name: 'Li Si' },
          remark: '季度对账',
        })]);
      return lookups(call);
    };

    await renderAt('/receivable-recons', finance());
    for (const name of [
      enUS.reconciliation.expectedPayDate,
      enUS.reconciliation.handler,
      enUS.reconciliation.remark,
    ]) {
      expect(await screen.findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
    let docCell = await screen.findByText('YS-20261128-0001', {}, WAIT);
    let row = docCell.closest('tr');
    expect(row).not.toBeNull();
    expect(row).toHaveTextContent('2027-02-20');
    expect(row).toHaveTextContent('Zhang San');
    expect(row).toHaveTextContent('一期对账');

    await renderAt('/payable-recons', finance());
    for (const name of [
      enUS.reconciliation.expectedPayDate,
      enUS.reconciliation.handler,
      enUS.reconciliation.remark,
    ]) {
      expect(await screen.findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
    docCell = await screen.findByText('YF-20261128-0001', {}, WAIT);
    row = docCell.closest('tr');
    expect(row).not.toBeNull();
    expect(row).toHaveTextContent('2027-04-01');
    expect(row).toHaveTextContent('Li Si');
    expect(row).toHaveTextContent('季度对账');
    expect(document.body.textContent).not.toContain('expectedPayDate');
  });

  it('RS-FIN-014 shows one read-only column per existing snapshot key in the detail table', async () => {
    await renderAt('/receivable-recons/r1', finance());
    // 骨架表也在 DOM 里：先等到真实快照行出现，再取它所在的表。
    const codeCell = await screen.findByText('M0001', {}, WAIT);
    const table = codeCell.closest('table');
    expect(table).not.toBeNull();
    for (const name of [
      enUS.reconciliation.sourceDoc,
      enUS.reconciliation.itemCode,
      enUS.reconciliation.itemName,
      enUS.reconciliation.spec,
      enUS.reconciliation.unit,
      enUS.reconciliation.qty,
      enUS.reconciliation.taxRate,
      enUS.reconciliation.taxIncludedPrice,
      enUS.reconciliation.taxIncludedAmount,
      enUS.reconciliation.remark,
    ]) {
      expect(await within(table).findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
    expect(within(table).getByText('M0001')).toBeVisible();
    expect(within(table).getByText('Sample Sheet')).toBeVisible();
    expect(within(table).getByText('13')).toBeVisible();
    expect(within(table).getByText('¥20.00')).toBeVisible();
    expect(within(table).getByText('¥100.00')).toBeVisible();
    // 逐列只读：表格里没有输入控件，也没有删行按钮。
    expect(within(table).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(table).queryByRole('button', { name: /remove line/i })).not.toBeInTheDocument();
    expect(table.textContent).not.toContain('taxIncludedAmount');
  });
});
