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
import { dateTimeText } from '../../client/lib/format.js';
import zhCN from '../../client/locales/zh-CN.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import IncomeRecordDetailPage from '../../client/pages/income-records/detail/index.js';
import IncomeRecordEditPage from '../../client/pages/income-records/edit.js';
import IncomeRecordsPage from '../../client/pages/income-records/index.js';
import IncomeRecordNewPage from '../../client/pages/income-records/new.js';
import ReceivableReconDetailPage from '../../client/pages/receivable-recons/detail/index.js';
import ReceivableReconEditPage from '../../client/pages/receivable-recons/edit.js';
import ReceivableReconsPage from '../../client/pages/receivable-recons/index.js';
import PayableReconDetailPage from '../../client/pages/payable-recons/detail/index.js';
import PayableReconNewPage from '../../client/pages/payable-recons/new.js';
import PayableReconEditPage from '../../client/pages/payable-recons/edit.js';
import PayableReconsPage from '../../client/pages/payable-recons/index.js';
import ReceivableReconNewPage from '../../client/pages/receivable-recons/new.js';
import SaleInvoiceRecordsPage from '../../client/pages/sale-invoice-records/index.js';
import SaleInvoiceRecordNewPage from '../../client/pages/sale-invoice-records/new.js';
import SaleInvoiceRecordDetailPage from '../../client/pages/sale-invoice-records/detail/index.js';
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
  id: 'sl1', reconId: 'r1', side: 'out', sourceDocId: 'out1', sourceDocNo: sourceOut.docNo,
  itemId: 'i1', item: { id: 'i1', code: 'M0001', name: 'Sample Sheet', spec: null, unitCode: 'KG' },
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
const saleInvoice = (overrides: Record<string, unknown> = {}) => ({
  id: 'iv1', docNo: 'FP-20261128-0001', date: '2026-11-28', status: 'draft',
  bindMode: 'receivable_recon', customerId: customer.id, customer,
  payerName: null, invoiceToName: null, invoiceNo: null,
  incomeTypeCode: null, incomeTypeLabel: null, invoiceTypeCode: null,
  invoiceTypeLabel: null, fundAccountCode: null, fundAccountLabel: null,
  handler: null, projectCode: null, projectLabel: null, remark: '',
  totalAmount: 100, confirmedAt: null, voidedAt: null, createdAt: at, updatedAt: at,
  lines: [{
    id: 'ivl1', recordId: 'iv1', salesOrderId: null, salesOrderNo: null,
    receivableReconId: 'r1', receivableReconNo: 'YS-20261128-0001',
    orderPayableAmount: 500, invoicedBefore: 0, amount: 100, note: null,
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
          <Route path=':saleInvoiceRecordId' element={<SaleInvoiceRecordDetailPage />} />
        </Route>
        <Route path='/receivable-recons' element={<ReceivableReconsPage />}>
          <Route path='new' element={<ReceivableReconNewPage />} />
          <Route path=':receivableReconId' element={<ReceivableReconDetailPage />}>
            <Route path='edit' element={<ReceivableReconEditPage />} />
          </Route>
        </Route>
        <Route path='/payable-recons' element={<PayableReconsPage />}>
          <Route path='new' element={<PayableReconNewPage />} />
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
  if (call.path === 'biz-dict/entries') {
    if (call.query?.dictType === 'income_type')
      return pageOf([{
        id: 'dict-it-01', dictType: 'income_type', code: 'IT-01', name: 'Sample income type',
        rate: null, isDefault: true, sort: 0,
      }]);
    if (call.query?.dictType === 'invoice_type')
      return pageOf([{
        id: 'dict-iv-01', dictType: 'invoice_type', code: 'IV-01', name: 'Sample invoice type',
        rate: null, isDefault: true, sort: 0,
      }]);
    return pageOf([]);
  }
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
  if (call.path === 'sale-invoice-records/iv1') return saleInvoice();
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

/** 收入类型是必填项：新建收入记录的用例先选好它再保存。 */
async function chooseIncomeType(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name: 'Income type' }, WAIT));
  await user.click(await screen.findByRole('option', { name: 'Sample income type' }, WAIT));
}

async function chooseCustomer(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name: 'Customer' }, WAIT));
  await user.type(await screen.findByPlaceholderText('Search by code or name', {}, WAIT), 'CU1');
  await user.click(await screen.findByText('CU1 Sample Customer', {}, WAIT));
}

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
    await chooseCustomer(user);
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
    expect(screen.getByText(sourceOut.docNo)).toBeVisible();
    expect(screen.queryByText('out1')).not.toBeInTheDocument();
    // 快照只读：详情里没有可改的数量或金额输入框。
    expect(screen.queryByRole('textbox', { name: /quantity/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove line/i })).not.toBeInTheDocument();
  });

  it('已选来源行显示单号，不回显 UUID 形式的内部编号', async () => {
    const internalId = '3f21c7a8-4e6b-4f9d-8b2e-1a7c5d9e0f12';
    const docNo = 'CK-20261127-0009';
    const sourceWithUuid = { ...sourceOut, id: internalId, docNo };
    answer = (call) => {
      if (call.path.startsWith('reconciliation/source-docs')) return pageOf([sourceWithUuid]);
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    await user.click(await screen.findByRole('checkbox', { name: `Select document ${docNo}` }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Add selected documents' }, WAIT));
    const amount = await screen.findByRole('textbox', {
      name: `Settlement amount ${docNo}`,
    }, WAIT);
    const row = amount.closest('li');
    expect(row).not.toBeNull();
    expect(row).toHaveTextContent(docNo);
    expect(row).not.toHaveTextContent(internalId);
    expect(screen.queryByText(internalId)).not.toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu,
    );
  });

  it('来源单号缺失时回退显示编号并保留完整提示', async () => {
    answer = (call) => {
      if (call.path === 'receivable-recons/r1')
        return recon({ snapshotLines: [{ ...snapshot, sourceDocNo: '' }] });
      return lookups(call);
    };
    await renderAt('/receivable-recons/r1/edit', finance());
    const amount = await screen.findByRole('textbox', {
      name: 'Settlement amount out1',
    }, WAIT);
    const row = amount.closest('li');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('out1')).toHaveAttribute('title', 'out1');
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
    const amount = await screen.findByRole('textbox', { name: `Settlement amount ${sourceOut.docNo}` }, WAIT);
    await user.type(amount, '60');
    await chooseCustomer(user);
    await user.type(await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT), '500');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ settledAmounts: { out1: 60 } });

    await renderAt('/receivable-recons/r1/edit', finance());
    expect(
      await screen.findByRole('textbox', { name: `Settlement amount ${sourceOut.docNo}` }, WAIT),
    ).toHaveValue('60.00');
  });

  it('逐单核销金额允许填 0，并显示它表示已收款 + 已开票的金额', async () => {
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
    expect(await screen.findByText(enUS.reconciliation.settledAmountHint, {}, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    await user.click(await screen.findByRole('checkbox', { name: 'Select document CK-20261127-0001' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Add selected documents' }, WAIT));
    const amount = await screen.findByRole('textbox', { name: `Settlement amount ${sourceOut.docNo}` }, WAIT);
    await user.type(amount, '0');
    await chooseCustomer(user);
    await user.type(await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT), '500');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ settledAmounts: { out1: 0 } });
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
      await screen.findByRole('button', { name: 'Select a statement' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Income amount' }, WAIT),
      '100',
    );
    await chooseIncomeType(user);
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
    await chooseCustomer(user);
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
      await screen.findByRole('button', { name: 'Select a statement' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Income amount' }, WAIT),
      '100',
    );
    await chooseIncomeType(user);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      incomeDate: today(), bindMode: 'receivable_recon',
      lines: [{ receivableReconId: 'r1', amount: 100 }],
    });
    expect(JSON.stringify(created)).not.toContain('salesOrderId');
    expect(created).not.toHaveProperty('confirm');
  });

  it('G36：收入记录登记确认框同步连点两次只发一次 POST', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'income-records/in1')
        return income();
      if (call.method === 'POST' && call.path === 'income-records/in1/confirm')
        return gate.then(() => income({ status: 'confirmed', confirmedAt: at }));
      return lookups(call);
    };
    await renderAt('/income-records/in1', finance());
    const register = await screen.findByRole(
      'button',
      { name: enUS.reconciliation.register },
      WAIT,
    );
    await waitFor(() => expect(register).toBeEnabled(), WAIT);
    await userEvent.click(register);
    const dialog = await screen.findByRole(
      'alertdialog',
      {
        name: enUS.reconciliation.confirmTitle.replace(
          '{{docNo}}',
          income().docNo,
        ),
      },
      WAIT,
    );
    const confirmButton = within(dialog).getByRole('button', {
      name: enUS.reconciliation.register,
    });
    // 同一批事件里连点两次：busy 状态还没重渲染，必须靠同步锁挡下第二次。
    await act(async () => {
      confirmButton.click();
      expect(
        confirmButton.disabled ||
          confirmButton.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      confirmButton.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const confirmCalls = () =>
      api.mock.calls
        .map(([call]) => call as ApiCall)
        .filter(
          (call) =>
            call.method === 'POST' &&
            call.path === 'income-records/in1/confirm',
        );
    expect(confirmCalls()).toHaveLength(1);
    await act(async () => {
      release();
    });
    await waitFor(() => expect(confirmCalls()).toHaveLength(1), WAIT);
  });

  it('G36：开票记录「保存并登记」同步连点两次只发一次 POST', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'sale-invoice-records')
        return gate.then(() => saleInvoice({ status: 'confirmed', confirmedAt: at }));
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/sale-invoice-records/new', finance());
    expect(
      await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT),
    ).toBeVisible();
    await user.click(
      await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', {
        name: 'Bind a receivable statement',
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select a statement' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'Select statement YS-20261128-0001',
      }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Invoice amount' }, WAIT),
      '100',
    );
    const saveAndRegister = await screen.findByRole('button', {
      name: enUS.reconciliation.saveAndRegister,
    }, WAIT);
    await waitFor(() => expect(saveAndRegister).toBeEnabled(), WAIT);
    // 同一批事件里连点两次：busy 状态还没重渲染，必须靠同步锁挡下第二次。
    await act(async () => {
      saveAndRegister.click();
      expect(
        saveAndRegister.disabled ||
          saveAndRegister.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      saveAndRegister.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const postCalls = () =>
      api.mock.calls
        .map(([call]) => call as ApiCall)
        .filter(
          (call) =>
            call.method === 'POST' && call.path === 'sale-invoice-records',
        );
    expect(postCalls()).toHaveLength(1);
    expect(postCalls()[0]?.json).toMatchObject({ confirm: true });
    await act(async () => {
      release();
    });
    await waitFor(() => expect(postCalls()).toHaveLength(1), WAIT);
  });

  it('G36：退款「保存并登记」同步连点两次只发一次 POST', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records')
        return gate.then(() =>
          income({ status: 'confirmed', confirmedAt: at, isRefund: true }),
        );
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    expect(
      await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT),
    ).toBeVisible();
    await chooseIncomeType(user);
    await user.click(
      await screen.findByRole('checkbox', {
        name: enUS.reconciliation.refund,
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', {
        name: 'Bind a receivable statement',
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select a statement' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', {
        name: 'Select statement YS-20261128-0001',
      }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Income amount' }, WAIT),
      '200',
    );
    const saveAndRegister = await screen.findByRole('button', {
      name: enUS.reconciliation.saveAndRegister,
    }, WAIT);
    await waitFor(() => expect(saveAndRegister).toBeEnabled(), WAIT);
    // 同一批事件里连点两次：busy 状态还没重渲染，必须靠同步锁挡下第二次。
    await act(async () => {
      saveAndRegister.click();
      expect(
        saveAndRegister.disabled ||
          saveAndRegister.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      saveAndRegister.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const postCalls = () =>
      api.mock.calls
        .map(([call]) => call as ApiCall)
        .filter(
          (call) =>
            call.method === 'POST' && call.path === 'income-records',
        );
    expect(postCalls()).toHaveLength(1);
    expect(postCalls()[0]?.json).toMatchObject({
      confirm: true,
      isRefund: true,
    });
    await act(async () => {
      release();
    });
    await waitFor(() => expect(postCalls()).toHaveLength(1), WAIT);
  });

  it('财务 422 显示服务端的 localizedMessage，不再泛化成固定一句', async () => {
    const serverMessage = 'Settled lines cannot exceed recorded receipts.';
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        return Response.json({
          error: {
            reason: 'FINANCE_SETTLED_AMOUNT_EXCEEDED',
            message: 'Reconciliation rule violated: settled-overpaid (r1)',
            localizedMessage: { locale: 'en-US', message: serverMessage },
          },
        }, { status: 422 });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select a statement' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT),
    );
    await user.type(await screen.findByRole('textbox', { name: 'Income amount' }, WAIT), '400');
    await chooseIncomeType(user);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    expect(await screen.findByText(serverMessage, {}, WAIT)).toBeVisible();
    expect(document.body.textContent).not.toContain(enUS.reconciliation.errors.generic);
  });

  it('必填项传空串：未选收入类型时给中文必填提示，不发英文 400 的请求', async () => {
    let posted = false;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        posted = true;
        return income();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select a statement' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT),
    );
    await user.type(await screen.findByRole('textbox', { name: 'Income amount' }, WAIT), '400');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    expect(
      await screen.findByText(enUS.reconciliation.errors.incomeTypeRequired, {}, WAIT),
    ).toBeVisible();
    expect(posted, '没选收入类型不发请求').toBe(false);

    await chooseIncomeType(user);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(posted).toBe(true), WAIT);
  });

  it('超收警示：显示对账单应收、已收、剩余，超过剩余时警示但不拦保存', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income();
      }
      if (call.path.startsWith('receivable-recons/options')) {
        return pageOf([{
          id: 'r1', docNo: recon().docNo, reconDate: recon().reconDate,
          periodAmount: 500, reconciledIncomeAmount: 100, reconciledInvoiceAmount: 0,
          customerId: customer.id, customer,
        }]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select a statement' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT),
    );

    // 三个参考数：应收 500、已收 100、剩余 400。
    const receivableInput = await screen.findByRole(
      'textbox', { name: enUS.reconciliation.reconReceivableAmount }, WAIT,
    );
    expect(receivableInput).toHaveValue('500');
    expect(
      screen.getByRole('textbox', { name: enUS.reconciliation.reconReceivedAmount }),
    ).toHaveValue('100');
    expect(screen.getByText(`${enUS.reconciliation.reconRemainingAmount} ¥400.00`)).toBeVisible();

    const amount = await screen.findByRole('textbox', { name: 'Income amount' }, WAIT);
    await user.type(amount, '400');
    // 恰好等于剩余不算超过：不警示。
    await waitFor(
      () => expect(screen.queryByText(enUS.reconciliation.overReceivedWarning)).not.toBeInTheDocument(),
      WAIT,
    );
    await user.clear(amount);
    await user.type(amount, '401');
    expect(await screen.findByText(enUS.reconciliation.overReceivedWarning, {}, WAIT)).toBeVisible();
    await user.clear(amount);
    await user.type(amount, '500');
    await chooseIncomeType(user);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ lines: [{ receivableReconId: 'r1', amount: 500 }] });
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
    await chooseIncomeType(user);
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
      await screen.findByRole('button', { name: 'Select a statement' }, WAIT),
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
    await chooseIncomeType(user);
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
    await user.type(await screen.findByPlaceholderText('Search by code or name', {}, WAIT), 'CU1');
    await user.click(await screen.findByText('CU1 Sample Customer', {}, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Total amount' }, WAIT),
      '50',
    );
    await chooseIncomeType(user);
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
  it('R-146：应收对账单「保存并登记」同步连点两次只发一次创建 POST', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'receivable-recons')
        return gate.then(() => recon({ id: 'r-new' }));
      if (call.method === 'POST' && call.path === 'receivable-recons/r-new/confirm')
        return recon({ id: 'r-new', status: 'confirmed', confirmedAt: at });
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    await user.click(
      await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT),
    );
    await user.click(
      await screen.findByRole('checkbox', { name: 'Select document CK-20261127-0001' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Add selected documents' }, WAIT),
    );
    await chooseCustomer(user);
    await user.type(
      await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT),
      '500',
    );
    const saveAndRegister = await screen.findByRole('button', {
      name: enUS.reconciliation.saveAndRegister,
    }, WAIT);
    await waitFor(() => expect(saveAndRegister).toBeEnabled(), WAIT);
    await act(async () => {
      saveAndRegister.click();
      expect(
        saveAndRegister.disabled ||
          saveAndRegister.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      saveAndRegister.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const postCalls = () =>
      api.mock.calls
        .map(([call]) => call as ApiCall)
        .filter(
          (call) => call.method === 'POST' && call.path === 'receivable-recons',
        );
    expect(postCalls()).toHaveLength(1);
    await act(async () => release());
    await waitFor(() => expect(postCalls()).toHaveLength(1), WAIT);
  });

  it('R-146：应付对账单「保存并登记」同步连点两次只发一次创建 POST', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'payable-recons')
        return gate.then(() => recon({ id: 'r-new', customer: null, supplier }));
      if (call.method === 'POST' && call.path === 'payable-recons/r-new/confirm')
        return recon({ id: 'r-new', customer: null, supplier, status: 'confirmed', confirmedAt: at });
      if (call.path.startsWith('reconciliation/partners')) return pageOf([supplier]);
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/payable-recons/new', finance());
    await user.click(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT));
    await user.type(await screen.findByPlaceholderText('Search by code or name', {}, WAIT), 'SU1');
    await user.click(await screen.findByText('SU1 Sample Supplier', {}, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select purchase inbound documents' }, WAIT),
    );
    await user.click(
      await screen.findByRole('checkbox', { name: 'Select document CK-20261127-0001' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Add selected documents' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT),
      '500',
    );
    const saveAndRegister = await screen.findByRole('button', {
      name: enUS.reconciliation.saveAndRegister,
    }, WAIT);
    await waitFor(() => expect(saveAndRegister).toBeEnabled(), WAIT);
    await act(async () => {
      saveAndRegister.click();
      expect(
        saveAndRegister.disabled ||
          saveAndRegister.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      saveAndRegister.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const postCalls = () =>
      api.mock.calls
        .map(([call]) => call as ApiCall)
        .filter(
          (call) => call.method === 'POST' && call.path === 'payable-recons',
        );
    expect(postCalls()).toHaveLength(1);
    await act(async () => release());
    await waitFor(() => expect(postCalls()).toHaveLength(1), WAIT);
  });


  it('R-152：编辑收入记录点「保存并登记」先 PATCH 草稿再 POST 登记，成功后提示已登记', async () => {
    const draft = income({ incomeTypeCode: 'IT-01', incomeTypeLabel: 'Sample income type' });
    const sequence: string[] = [];
    let patched: unknown;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'income-records/in1') return draft;
      if (call.method === 'PATCH' && call.path === 'income-records/in1') {
        sequence.push('PATCH');
        patched = call.json;
        return draft;
      }
      if (call.method === 'POST' && call.path === 'income-records/in1/confirm') {
        sequence.push('POST confirm');
        return income({
          incomeTypeCode: 'IT-01',
          incomeTypeLabel: 'Sample income type',
          status: 'confirmed',
          confirmedAt: at,
        });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    const view = await renderAt('/income-records/in1/edit', finance());
    await screen.findByRole('heading', { name: 'Edit income record' }, WAIT);
    await user.click(
      await screen.findByRole('button', { name: enUS.reconciliation.saveAndRegister }, WAIT),
    );
    await waitFor(() => expect(sequence).toEqual(['PATCH', 'POST confirm']), WAIT);
    expect(patched).not.toHaveProperty('confirm');
    await waitFor(
      () => expect(view.toasts()).toContainEqual(expect.objectContaining({
        type: 'success',
        title: 'Registered "INCM-20261128-0001"',
      })),
      WAIT,
    );
  });

  it('R-152：编辑收入记录登记失败时提示已保存草稿与原因，不提示已登记且留在草稿页', async () => {
    const draft = income({ incomeTypeCode: 'IT-01', incomeTypeLabel: 'Sample income type' });
    const sequence: string[] = [];
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'income-records/in1') return draft;
      if (call.method === 'PATCH' && call.path === 'income-records/in1') {
        sequence.push('PATCH');
        return draft;
      }
      if (call.method === 'POST' && call.path === 'income-records/in1/confirm') {
        sequence.push('POST confirm');
        return Response.json(
          {
            error: {
              reason: 'FINANCE_CONFIRM_FAILED',
              message: 'raw',
              localizedMessage: {
                locale: 'en-US',
                message: 'Sample registration lock',
              },
            },
          },
          { status: 422 },
        );
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    const view = await renderAt('/income-records/in1/edit', finance());
    await screen.findByRole('heading', { name: 'Edit income record' }, WAIT);
    await user.click(
      await screen.findByRole('button', { name: enUS.reconciliation.saveAndRegister }, WAIT),
    );
    await waitFor(() => expect(sequence).toEqual(['PATCH', 'POST confirm']), WAIT);
    expect(
      await screen.findByText(
        'Draft saved, registration failed: Sample registration lock',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(view.toasts()).toEqual([]);
    expect(screen.getByTestId('location')).toHaveTextContent('/income-records/in1/edit');
  });

  it('R-152：编辑应收对账单点「保存并登记」先 PATCH 草稿再 POST 登记，成功后提示已登记', async () => {
    const sequence: string[] = [];
    let patched: unknown;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'receivable-recons/r1') return recon();
      if (call.method === 'PATCH' && call.path === 'receivable-recons/r1') {
        sequence.push('PATCH');
        patched = call.json;
        return recon();
      }
      if (call.method === 'POST' && call.path === 'receivable-recons/r1/confirm') {
        sequence.push('POST confirm');
        return recon({ status: 'confirmed', confirmedAt: at });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    const view = await renderAt('/receivable-recons/r1/edit', finance());
    await screen.findByRole('heading', { name: 'Edit receivable statement' }, WAIT);
    await user.click(
      await screen.findByRole('button', { name: enUS.reconciliation.saveAndRegister }, WAIT),
    );
    await waitFor(() => expect(sequence).toEqual(['PATCH', 'POST confirm']), WAIT);
    expect(patched).not.toHaveProperty('confirm');
    await waitFor(
      () => expect(view.toasts()).toContainEqual(expect.objectContaining({
        type: 'success',
        title: 'Registered "YS-20261128-0001"',
      })),
      WAIT,
    );
  });

  it('R-152：编辑应收对账单登记失败时提示已保存草稿与原因，不提示已登记且留在草稿页', async () => {
    const sequence: string[] = [];
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'receivable-recons/r1') return recon();
      if (call.method === 'PATCH' && call.path === 'receivable-recons/r1') {
        sequence.push('PATCH');
        return recon();
      }
      if (call.method === 'POST' && call.path === 'receivable-recons/r1/confirm') {
        sequence.push('POST confirm');
        return Response.json(
          {
            error: {
              reason: 'RECON_CONFIRM_FAILED',
              message: 'raw',
              localizedMessage: {
                locale: 'en-US',
                message: 'Sample registration lock',
              },
            },
          },
          { status: 422 },
        );
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    const view = await renderAt('/receivable-recons/r1/edit', finance());
    await screen.findByRole('heading', { name: 'Edit receivable statement' }, WAIT);
    await user.click(
      await screen.findByRole('button', { name: enUS.reconciliation.saveAndRegister }, WAIT),
    );
    await waitFor(() => expect(sequence).toEqual(['PATCH', 'POST confirm']), WAIT);
    expect(
      await screen.findByText(
        'Draft saved, registration failed: Sample registration lock',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(view.toasts()).toEqual([]);
    expect(screen.getByTestId('location')).toHaveTextContent('/receivable-recons/r1/edit');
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
    await chooseCustomer(user);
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

describe('财务详情与首页入口小修（r4 B1–B3）', () => {
  it('B1-F08：没有物料查看权时不发 units 与 item-categories 请求，快照仍正常显示', async () => {
    api.mockClear();
    await renderAt('/receivable-recons/r1', finance());
    expect(await screen.findByText('Sample Sheet', {}, WAIT)).toBeVisible();
    const paths = api.mock.calls.map(([call]) => (call as ApiCall).path);
    expect(paths.filter((path) => path === 'units' || path === 'item-categories')).toEqual([]);
  });

  it('B1-F08：有物料查看权时取字典，单位列显示名称而不是编码', async () => {
    api.mockClear();
    answer = (call) => {
      if (call.path === 'units') {
        return pageOf([{ id: 'u-kg', code: 'KG', name: '千克', status: 'active' }]);
      }
      if (call.path === 'item-categories') return pageOf([]);
      return lookups(call);
    };
    const withItems: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [...finance().permissions, grant('items', ['view'])],
    };
    await renderAt('/receivable-recons/r1', withItems);
    expect(await screen.findByText('千克', {}, WAIT)).toBeVisible();
    const paths = api.mock.calls.map(([call]) => (call as ApiCall).path);
    expect(paths).toContain('units');
    expect(paths).toContain('item-categories');
  });

  it('B2-F03：收入记录详情的上游单据显示订单号而不是横线', async () => {
    answer = (call) => {
      if (call.path === 'income-records/in1') {
        return income({
          lines: [{
            id: 'il1', recordId: 'in1',
            salesOrderId: 'o1', salesOrderNo: 'XS-20261127-0001',
            receivableReconId: null, receivableReconNo: null,
            orderPayableAmount: 500, receivedBefore: 0, amount: 100, note: null,
          }],
        });
      }
      return lookups(call);
    };
    await renderAt('/income-records/in1', finance());
    const cell = (await screen.findByText('XS-20261127-0001', {}, WAIT)).closest('td');
    expect(cell).not.toBeNull();
    expect(cell?.textContent).toBe('XS-20261127-0001');
  });

  it('B3-F04：开票记录详情的上游单据显示对账单号而不是横线', async () => {
    answer = (call) => {
      if (call.path === 'sale-invoice-records/iv1') {
        return saleInvoice({
          lines: [{
            id: 'ivl1', recordId: 'iv1',
            salesOrderId: null, salesOrderNo: null,
            receivableReconId: 'r1', receivableReconNo: 'YS-20261128-0001',
            orderPayableAmount: 500, invoicedBefore: 0, amount: 100, note: null,
          }],
        });
      }
      return lookups(call);
    };
    await renderAt('/sale-invoice-records/iv1', finance());
    const cell = (await screen.findByText('YS-20261128-0001', {}, WAIT)).closest('td');
    expect(cell).not.toBeNull();
    expect(cell?.textContent).toBe('YS-20261128-0001');
  });

  it('B3-F03：开票记录详情显示收票方，不显示付款方', async () => {
    answer = (call) => {
      if (call.path === 'sale-invoice-records/iv1') {
        return saleInvoice({ payerName: '编造付款方', invoiceToName: '编造收票方' });
      }
      return lookups(call);
    };
    await renderAt('/sale-invoice-records/iv1', finance());
    expect(await screen.findByText('编造收票方', {}, WAIT)).toBeVisible();
    expect(screen.queryByText(enUS.reconciliation.payerName)).not.toBeInTheDocument();
    expect(screen.queryByText('编造付款方')).not.toBeInTheDocument();
  });

  it('B3-F03：收入记录详情显示付款方，不显示收票方', async () => {
    answer = (call) => {
      if (call.path === 'income-records/in1') {
        return income({ payerName: '编造付款方', invoiceToName: '编造收票方' });
      }
      return lookups(call);
    };
    await renderAt('/income-records/in1', finance());
    expect(await screen.findByText('编造付款方', {}, WAIT)).toBeVisible();
    expect(screen.queryByText(enUS.reconciliation.invoiceToName)).not.toBeInTheDocument();
    expect(screen.queryByText('编造收票方')).not.toBeInTheDocument();
  });

  it('B2-F12：对账单详情列出核销来源，有权限时可点进单据', async () => {
    answer = (call) => {
      if (call.path === 'receivable-recons/r1') {
        return recon({
          status: 'confirmed',
          reconciledIncomeAmount: 100,
          reconciledInvoiceAmount: 50,
          settlementSources: [
            { id: 'in1', docNo: 'INCM-20261128-0001', kind: 'income', date: '2026-11-28', amount: 60 },
            { id: 'in2', docNo: 'INCM-20261129-0002', kind: 'income', date: '2026-11-29', amount: 40 },
            { id: 'iv1', docNo: 'FP-20261128-0001', kind: 'saleInvoice', date: '2026-11-28', amount: 50 },
          ],
        });
      }
      return lookups(call);
    };
    await renderAt('/receivable-recons/r1', finance());
    const heading = await screen.findByRole(
      'heading', { name: enUS.reconciliation.settlementSources }, WAIT,
    );
    const section = heading.closest('section');
    expect(section).not.toBeNull();
    const scope = within(section as HTMLElement);
    expect(await scope.findByText('INCM-20261128-0001', {}, WAIT)).toBeVisible();
    expect(scope.getByText('INCM-20261129-0002')).toBeVisible();
    expect(scope.getByText('FP-20261128-0001')).toBeVisible();
    expect(scope.getAllByText(enUS.navigation.incomeRecords).length).toBeGreaterThan(0);
    expect(scope.getAllByText(enUS.saleInvoiceRecords.detailTitle).length).toBeGreaterThan(0);
    expect(scope.getAllByText('2026-11-28').length).toBeGreaterThan(0);
    expect(scope.getByText('¥60.00')).toBeVisible();
    expect(scope.getByText('¥40.00')).toBeVisible();
    expect(scope.getByText('¥50.00')).toBeVisible();
    expect(scope.getByRole('link', { name: 'INCM-20261128-0001' }))
      .toHaveAttribute('href', '/income-records/in1');
    expect(scope.getByRole('link', { name: 'FP-20261128-0001' }))
      .toHaveAttribute('href', '/sale-invoice-records/iv1');
  });

  it('B2-F12：没有单据查看权时核销来源只显示文字，不出现链接', async () => {
    const onlyRecon: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [grant('receivableRecons', ['view'])],
    };
    answer = (call) => {
      if (call.path === 'receivable-recons/r1') {
        return recon({
          status: 'confirmed',
          reconciledIncomeAmount: 60,
          settlementSources: [
            { id: 'in1', docNo: 'INCM-20261128-0001', kind: 'income', date: '2026-11-28', amount: 60 },
          ],
        });
      }
      return lookups(call);
    };
    await renderAt('/receivable-recons/r1', onlyRecon);
    const heading = await screen.findByRole(
      'heading', { name: enUS.reconciliation.settlementSources }, WAIT,
    );
    const section = heading.closest('section');
    expect(section).not.toBeNull();
    const scope = within(section as HTMLElement);
    expect(await scope.findByText('INCM-20261128-0001', {}, WAIT)).toBeVisible();
    expect(scope.queryByRole('link', { name: 'INCM-20261128-0001' })).not.toBeInTheDocument();
  });

  it('UUID：关联退货单缺单号时显示破折号，不把内部编号放上屏', async () => {
    const uuid = '11111111-2222-4333-8444-555555555555';
    answer = (call) => {
      if (call.path === 'income-records/in1') {
        return income({ salesReturnId: uuid, salesReturnNo: null });
      }
      return lookups(call);
    };
    await renderAt('/income-records/in1', finance());
    expect((await screen.findAllByText('INCM-20261128-0001', {}, WAIT)).length).toBeGreaterThan(0);
    const label = await screen.findByText(enUS.reconciliation.salesReturn, {}, WAIT);
    const field = label.closest('div');
    expect(field).not.toBeNull();
    expect(field).toHaveTextContent('—');
    expect(field).not.toHaveTextContent(uuid);
    expect(document.body.textContent ?? '').not.toContain(uuid);
  });
});

describe('财务表单小修（B1/B2/B3）', () => {
  it('B1-F02：对账单客户下拉按关键字走服务端搜索，能选回客户', async () => {
    let created: unknown;
    const searches: { kind?: string; q?: string }[] = [];
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'receivable-recons') {
        created = call.json;
        return recon();
      }
      if (call.path.startsWith('reconciliation/partners')) {
        const q = String(call.query?.q ?? '');
        searches.push({ kind: String(call.query?.kind ?? ''), q });
        return pageOf(q.toLowerCase().includes('sample') ? [customer] : []);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    await user.click(await screen.findByRole('checkbox', { name: 'Select document CK-20261127-0001' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Add selected documents' }, WAIT));
    await user.click(await screen.findByRole('combobox', { name: 'Customer' }, WAIT));
    await user.type(await screen.findByPlaceholderText('Search by code or name', {}, WAIT), 'Sample');
    await screen.findByText('CU1 Sample Customer', {}, WAIT);
    expect(searches.some((one) => one.kind === 'customer' && one.q === 'Sample')).toBe(true);
    await user.click(screen.getByText('CU1 Sample Customer'));
    await user.type(await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT), '500');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ customerId: 'c1' });
  });

  it('B1-F02：对账单供应商下拉同样可搜索，请求带 kind=supplier 与 q', async () => {
    const calls: ApiCall[] = [];
    answer = (call) => {
      if (call.path.startsWith('reconciliation/partners')) {
        calls.push(call);
        return pageOf([supplier]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/payable-recons/new', finance());
    await user.click(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT));
    await user.type(await screen.findByPlaceholderText('Search by code or name', {}, WAIT), 'SU1');
    await screen.findByText('SU1 Sample Supplier', {}, WAIT);
    expect(calls.some((call) => call.query?.kind === 'supplier' && call.query?.q === 'SU1')).toBe(true);
  });

  it('B1-F05：勾单弹窗把当前客户传给服务端，服务端按客户过滤', async () => {
    const calls: ApiCall[] = [];
    answer = (call) => {
      if (call.path.startsWith('reconciliation/source-docs')) {
        calls.push(call);
        return pageOf([sourceOut]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    await chooseCustomer(user);
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    expect(await screen.findByText('CK-20261127-0001', {}, WAIT)).toBeVisible();
    expect(calls.some((call) => call.query?.kind === 'out' && call.query?.partnerId === 'c1')).toBe(true);
  });

  it('B1-F06：勾单弹窗里点「筛选」不触发主表单校验红字', async () => {
    const calls: ApiCall[] = [];
    answer = (call) => {
      if (call.path.startsWith('reconciliation/source-docs')) {
        calls.push(call);
        return pageOf([sourceOut]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Search by document number' }, WAIT), 'CK');
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(calls.some((call) => call.query?.q === 'CK')).toBe(true), WAIT);
    expect(screen.queryByText(enUS.reconciliation.errors.partnerRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.errors.amountInvalid)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.errors.sourceRequired)).not.toBeInTheDocument();
  });

  it('B1-F06：收款表单的选单弹窗点「筛选」也不触发主表单校验', async () => {
    const calls: ApiCall[] = [];
    answer = (call) => {
      if (call.path.startsWith('sales-orders/receivable')) {
        calls.push(call);
        return pageOf([salesOrder]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT), 'XS');
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(calls.some((call) => call.query?.q === 'XS')).toBe(true), WAIT);
    expect(screen.queryByText(enUS.reconciliation.errors.upstreamRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.errors.incomeTypeRequired)).not.toBeInTheDocument();
  });

  it('B2-F01：切换绑定方式清掉旧引用与带出的金额，明细行保留', async () => {
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select order XS-20261127-0001' }, WAIT));
    const upstream = await screen.findByRole('textbox', { name: 'Upstream document' }, WAIT);
    expect(upstream).toHaveValue('XS-20261127-0001');
    await user.type(await screen.findByRole('textbox', { name: 'Income amount' }, WAIT), '100');
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    await waitFor(() => {
      expect(screen.getAllByRole('textbox', { name: 'Upstream document' })).toHaveLength(1);
      expect(screen.getByRole('textbox', { name: 'Upstream document' })).toHaveValue('');
      expect(screen.getByRole('textbox', { name: 'Income amount' })).toHaveValue('');
      expect(screen.queryByRole('textbox', { name: 'Receivable amount' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove line' })).toBeVisible();
    }, WAIT);
  });

  it('B2-F02：明细行按钮叫「选择对账单」，弹窗列出客户与本期对账金额', async () => {
    expect(enUS.reconciliation.pickRecon).not.toBe(enUS.reconciliation.bindReceivableRecon);
    expect(zhCN.reconciliation.pickRecon).toBe('选择对账单');
    expect(zhCN.reconciliation.pickRecon).not.toBe(zhCN.reconciliation.bindReceivableRecon);
    answer = (call) => {
      if (call.path.startsWith('receivable-recons/options')) {
        return pageOf([{
          id: 'r1', docNo: recon().docNo, reconDate: recon().reconDate,
          periodAmount: 750, reconciledIncomeAmount: 100, reconciledInvoiceAmount: 0,
          customerId: customer.id, customer,
        }]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    expect(await screen.findByRole('button', { name: 'Select a statement' }, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Select a statement' }, WAIT));
    expect(await screen.findByRole('heading', { name: 'Select a receivable statement' }, WAIT)).toBeVisible();
    expect(await screen.findByText('Sample Customer', {}, WAIT)).toBeVisible();
    expect(screen.getByText('Current period amount ¥750.00')).toBeVisible();
  });

  it('B2-F04/F05：绑订单也显示剩余应收（扣本笔）并在超收时动态警示但不拦保存', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income({ bindMode: 'sales_order' });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select order XS-20261127-0001' }, WAIT));
    expect(await screen.findByText(`${enUS.reconciliation.reconRemainingAmount} ¥380.00`, {}, WAIT)).toBeVisible();
    const amount = await screen.findByRole('textbox', { name: 'Income amount' }, WAIT);
    await user.type(amount, '380');
    await waitFor(
      () => expect(screen.getByText(`${enUS.reconciliation.reconRemainingAmount} ¥0.00`)).toBeVisible(),
      WAIT,
    );
    expect(screen.queryByText(enUS.reconciliation.overReceivedOrderWarning)).not.toBeInTheDocument();
    await user.clear(amount);
    await user.type(amount, '381');
    expect(await screen.findByText(enUS.reconciliation.overReceivedOrderWarning, {}, WAIT)).toBeVisible();
    await chooseIncomeType(user);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ bindMode: 'sales_order', lines: [{ salesOrderId: 'o1', amount: 381 }] });
  });

  it('B3-F02：收款与开票表单各给各自的超额提示', async () => {
    await renderAt('/income-records/new', finance());
    expect(await screen.findByText(enUS.reconciliation.linesHintIncome, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(enUS.reconciliation.linesHintSaleInvoice)).not.toBeInTheDocument();
    await renderAt('/sale-invoice-records/new', finance());
    expect(await screen.findByText(enUS.reconciliation.linesHintSaleInvoice, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(enUS.reconciliation.linesHintIncome)).not.toBeInTheDocument();
  });

  it('B3-F05：选单回填后之前的「请选择上游单据」红字消失', async () => {
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    expect(await screen.findByText(enUS.reconciliation.errors.upstreamRequired, {}, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select order XS-20261127-0001' }, WAIT));
    await waitFor(
      () => expect(screen.queryByText(enUS.reconciliation.errors.upstreamRequired)).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('B2-F10：表单在绑定方式下方说明两种绑定方式回写方向不同', async () => {
    await renderAt('/income-records/new', finance());
    expect(await screen.findByText(enUS.reconciliation.bindModeHint, {}, WAIT)).toBeVisible();
  });

  it('D-301：收入 / 开票 / 退款三处绑定方式提示统一写明双向回写', async () => {
    expect(enUS.reconciliation.bindModeHint).toContain('both write back the order received / invoiced / refunded amounts');
    expect(enUS.reconciliation.bindModeHint).toContain('statement reconciliation columns');
    expect(zhCN.reconciliation.bindModeHint).toContain('绑订单与绑对账单都会回写订单的已收 / 已开票 / 已退与对账单的核销列');

    await renderAt('/income-records/new', finance());
    expect(await screen.findByText(enUS.reconciliation.bindModeHint, {}, WAIT)).toBeVisible();
    await renderAt('/sale-invoice-records/new', finance());
    expect(await screen.findByText(enUS.reconciliation.bindModeHint, {}, WAIT)).toBeVisible();
    await renderAt('/income-records/new', finance());
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: enUS.reconciliation.refund }, WAIT));
    expect(await screen.findByText(enUS.reconciliation.bindModeHint, {}, WAIT)).toBeVisible();
  });

  it('D-301：追加退货单弹窗渲染 appendReturnHint，而不是通用筛选提示', async () => {
    answer = (call) => {
      if (call.path === 'receivable-recons/r1')
        return recon({ status: 'confirmed', confirmedAt: at, updatedAt: at });
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/r1', finance());
    const append = await screen.findByRole(
      'button', { name: enUS.reconciliation.appendReturn }, WAIT,
    );
    await waitFor(() => expect(append).toBeEnabled(), WAIT);
    await user.click(append);
    expect(await screen.findByText(enUS.reconciliation.appendReturnHint, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(enUS.reconciliation.pickSourceHint)).not.toBeInTheDocument();
  });

  it('D-301（手机 375）：追加退货单弹窗同样渲染 appendReturnHint', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    answer = (call) => {
      if (call.path === 'receivable-recons/r1')
        return recon({ status: 'confirmed', confirmedAt: at, updatedAt: at });
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/r1', finance());
    const append = await screen.findByRole(
      'button', { name: enUS.reconciliation.appendReturn }, WAIT,
    );
    await waitFor(() => expect(append).toBeEnabled(), WAIT);
    await user.click(append);
    expect(await screen.findByText(enUS.reconciliation.appendReturnHint, {}, WAIT)).toBeVisible();
  });

  it('D-301：对账单与收入详情状态条时间随最近一次更新，不显示最初登记时间', async () => {
    const confirmedAt = '2026-11-28T08:00:00.000Z';
    const updatedAt = '2026-11-29T09:30:00.000Z';
    const expected = enUS.reconciliation.confirmedStatus.replace(
      '{{time}}', dateTimeText(updatedAt, 'en-US'),
    );
    const oldTime = enUS.reconciliation.confirmedStatus.replace(
      '{{time}}', dateTimeText(confirmedAt, 'en-US'),
    );
    answer = (call) => {
      if (call.path === 'receivable-recons/r1')
        return recon({ status: 'confirmed', confirmedAt, updatedAt });
      if (call.path === 'income-records/in1')
        return income({ status: 'confirmed', confirmedAt, updatedAt });
      return lookups(call);
    };
    await renderAt('/receivable-recons/r1', finance());
    expect(await screen.findByText(expected, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(oldTime)).not.toBeInTheDocument();
    await renderAt('/income-records/in1', finance());
    expect(await screen.findByText(expected, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(oldTime)).not.toBeInTheDocument();

    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    await renderAt('/receivable-recons/r1', finance());
    expect(await screen.findByText(expected, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(oldTime)).not.toBeInTheDocument();
  });

  it('D-301：退款详情「已收入金额」的列名标注为登记前快照', async () => {
    expect(enUS.reconciliation.receivedBefore).toBe('Received before registration');
    expect(zhCN.reconciliation.receivedBefore).toBe('登记前已收入金额');
    const refundDoc = income({
      id: 'inRef', docNo: 'INCM-20261128-0009', status: 'confirmed', confirmedAt: at,
      isRefund: true, totalAmount: 200,
      lines: [{
        id: 'il9', recordId: 'inRef', salesOrderId: null, receivableReconId: 'r1',
        orderPayableAmount: 800, receivedBefore: 1000, amount: 200, note: null,
      }],
    });
    answer = (call) => {
      if (call.path === 'income-records/inRef') return refundDoc;
      return lookups(call);
    };
    await renderAt('/income-records/inRef', finance());
    const table = (await screen.findByRole(
      'heading', { name: enUS.reconciliation.lines }, WAIT,
    )).closest('section')?.querySelector('table') as HTMLElement;
    expect(table).not.toBeNull();
    expect(await within(table).findByRole(
      'columnheader', { name: enUS.reconciliation.receivedBefore }, WAIT,
    )).toBeVisible();
    expect(within(table).getByText('¥1,000.00')).toBeVisible();
    expect(within(table).getByText('-¥200.00')).toBeVisible();
  });

  it('条目 11：编辑收款 / 开票单时不把上游 UUID 显示在表单上', async () => {
    const uuid = '3f21c7a8-4e6b-4f9d-8b2e-1a7c5d9e0f12';
    const recordWithUuid = income({
      bindMode: 'sales_order', isRefund: true, salesReturnId: uuid, salesReturnNo: null,
      lines: [{
        id: 'il1', recordId: 'in1', salesOrderId: uuid, receivableReconId: null,
        orderPayableAmount: 500, receivedBefore: 0, amount: 100, note: null,
      }],
    });
    answer = (call) => {
      if (call.path === 'income-records/in1') return recordWithUuid;
      if (call.path === `sales-orders/${uuid}`) return { ...salesOrder, id: uuid, orderNo: 'XS-20261127-0099' };
      return lookups(call);
    };
    await renderAt('/income-records/in1/edit', finance());
    const upstream = await screen.findByRole('textbox', { name: 'Upstream document' }, WAIT);
    await waitFor(() => expect(upstream).toHaveValue('XS-20261127-0099'), WAIT);
    expect(screen.getByRole('textbox', { name: 'Linked sales return' })).toHaveValue('');
    expect(document.body.textContent ?? '').not.toContain(uuid);
  });
});

describe('G02 手机对账、收入与开票详情明细卡保留数量与金额', () => {
  const phone = () => vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767px)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const pair = (scope: HTMLElement, label: string, value: string) => {
    const term = within(scope).getByText(label);
    expect(term.parentElement).toHaveTextContent(value);
  };

  it('对账单详情手机卡：快照的数量、单价、金额、备注和核销来源金额都带标签', async () => {
    phone();
    answer = (call) => {
      if (call.path === 'receivable-recons/r1') {
        return recon({
          status: 'confirmed',
          reconciledIncomeAmount: 60,
          snapshotLines: [{ ...snapshot, note: 'Sample snapshot note' }],
          settlementSources: [{
            id: 'in1', docNo: 'INCM-20261128-0001', kind: 'income',
            date: '2026-11-28', amount: 60,
          }],
        });
      }
      return lookups(call);
    };
    await renderAt('/receivable-recons/r1', finance());
    expect(await screen.findByText('CK-20261127-0001', {}, WAIT)).toBeVisible();

    const sourceSection = (await screen.findByRole(
      'heading', { name: enUS.reconciliation.settlementSources }, WAIT,
    )).closest('section') as HTMLElement;
    await waitFor(
      () => expect(sourceSection.querySelector('[data-slot="data-table-card-body"]')).not.toBeNull(),
      WAIT,
    );
    const sourceCard = sourceSection.querySelector('[data-slot="data-table-card-body"]') as HTMLElement;
    pair(sourceCard, enUS.reconciliation.settlementSourceAmount, '¥60.00');

    const linesSection = (await screen.findByRole(
      'heading', { name: enUS.reconciliation.outboundLines }, WAIT,
    )).closest('section') as HTMLElement;
    await waitFor(
      () => expect(linesSection.querySelector('[data-slot="data-table-card-body"]')).not.toBeNull(),
      WAIT,
    );
    const lineCard = linesSection.querySelector('[data-slot="data-table-card-body"]') as HTMLElement;
    pair(lineCard, enUS.reconciliation.qty, '5');
    pair(lineCard, enUS.reconciliation.taxIncludedPrice, '¥20.00');
    pair(lineCard, enUS.reconciliation.taxIncludedAmount, '¥100.00');
    pair(lineCard, enUS.reconciliation.remark, 'Sample snapshot note');
  });

  it('对账单详情桌面表仍显示核销来源与快照明细的全部列', async () => {
    answer = (call) => {
      if (call.path === 'receivable-recons/r1') {
        return recon({
          status: 'confirmed',
          reconciledIncomeAmount: 60,
          snapshotLines: [{ ...snapshot, note: 'Sample snapshot note' }],
          settlementSources: [{
            id: 'in1', docNo: 'INCM-20261128-0001', kind: 'income',
            date: '2026-11-28', amount: 60,
          }],
        });
      }
      return lookups(call);
    };
    await renderAt('/receivable-recons/r1', finance());
    expect(await screen.findByText('CK-20261127-0001', {}, WAIT)).toBeVisible();

    const sourceTable = (await screen.findByRole(
      'heading', { name: enUS.reconciliation.settlementSources }, WAIT,
    )).closest('section')?.querySelector('table') as HTMLElement;
    expect(sourceTable).not.toBeNull();
    for (const name of [
      enUS.reconciliation.docNo,
      enUS.reconciliation.settlementSourceKind,
      enUS.reconciliation.date,
      enUS.reconciliation.settlementSourceAmount,
    ]) {
      expect(await within(sourceTable).findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }

    const linesTable = (await screen.findByRole(
      'heading', { name: enUS.reconciliation.outboundLines }, WAIT,
    )).closest('section')?.querySelector('table') as HTMLElement;
    expect(linesTable).not.toBeNull();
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
      expect(await within(linesTable).findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
  });

  it('收入与开票详情手机卡：本单金额与前后金额都带标签', async () => {
    phone();
    answer = (call) => {
      if (call.path === 'income-records/in1') {
        return income({
          lines: [{
            id: 'il1', recordId: 'in1', salesOrderId: null, receivableReconId: 'r1',
            orderPayableAmount: 500, receivedBefore: 100, amount: 100,
            note: 'Sample income note',
          }],
        });
      }
      if (call.path === 'sale-invoice-records/iv1') {
        return saleInvoice({
          lines: [{
            id: 'ivl1', recordId: 'iv1', salesOrderId: null, salesOrderNo: null,
            receivableReconId: 'r1', receivableReconNo: 'YS-20261128-0001',
            orderPayableAmount: 500, invoicedBefore: 20, amount: 100,
            note: 'Sample invoice note',
          }],
        });
      }
      return lookups(call);
    };

    for (const [route, docLabel, beforeLabel, amountLabel, note] of [
      ['/income-records/in1', 'INCM-20261128-0001',
        enUS.reconciliation.receivedBefore, enUS.reconciliation.incomeAmount,
        'Sample income note'],
      ['/sale-invoice-records/iv1', 'FP-20261128-0001',
        enUS.reconciliation.invoicedBefore, enUS.reconciliation.invoiceAmount,
        'Sample invoice note'],
    ] as const) {
      await renderAt(route, finance());
      expect((await screen.findAllByText(docLabel, {}, WAIT)).length).toBeGreaterThan(0);
      const linesSection = (await screen.findByRole(
        'heading', { name: enUS.reconciliation.lines }, WAIT,
      )).closest('section') as HTMLElement;
      await waitFor(
        () => expect(linesSection.querySelector('[data-slot="data-table-card-body"]')).not.toBeNull(),
        WAIT,
      );
      const card = linesSection.querySelector('[data-slot="data-table-card-body"]') as HTMLElement;
      pair(card, enUS.reconciliation.orderPayable, '¥500.00');
      pair(card, beforeLabel, beforeLabel === enUS.reconciliation.receivedBefore ? '¥100.00' : '¥20.00');
      pair(card, amountLabel, '¥100.00');
      pair(card, enUS.reconciliation.remark, note);
    }
  });

  it('收入与开票详情桌面表仍显示五个明细列', async () => {
    answer = (call) => {
      if (call.path === 'income-records/in1') return income();
      if (call.path === 'sale-invoice-records/iv1') return saleInvoice();
      return lookups(call);
    };
    for (const [route, docLabel, beforeLabel, amountLabel] of [
      ['/income-records/in1', 'INCM-20261128-0001',
        enUS.reconciliation.receivedBefore, enUS.reconciliation.incomeAmount],
      ['/sale-invoice-records/iv1', 'FP-20261128-0001',
        enUS.reconciliation.invoicedBefore, enUS.reconciliation.invoiceAmount],
    ] as const) {
      await renderAt(route, finance());
      expect((await screen.findAllByText(docLabel, {}, WAIT)).length).toBeGreaterThan(0);
      const table = (await screen.findByRole(
        'heading', { name: enUS.reconciliation.lines }, WAIT,
      )).closest('section')?.querySelector('table') as HTMLElement;
      expect(table).not.toBeNull();
      for (const name of [
        enUS.reconciliation.upstream,
        enUS.reconciliation.orderPayable,
        beforeLabel,
        amountLabel,
        enUS.reconciliation.remark,
      ]) {
        expect(await within(table).findByRole('columnheader', { name }, WAIT)).toBeVisible();
      }
    }
  });
});

describe('r9 片 B：财务表单校验定位与手机列表卡列名', () => {
  const withScroll = async (
    run: (scroll: ReturnType<typeof vi.fn>) => Promise<void>,
  ): Promise<void> => {
    const scroll = vi.fn();
    const proto = HTMLElement.prototype as { scrollIntoView?: unknown };
    const previous = proto.scrollIntoView;
    proto.scrollIntoView = scroll;
    try {
      await run(scroll);
    } finally {
      if (previous === undefined) delete proto.scrollIntoView;
      else proto.scrollIntoView = previous;
    }
  };

  it('对账单表单被拦：滚到第一个出错字段并聚焦、标 aria-invalid；选好客户后旧错清除', async () => {
    await withScroll(async (scroll) => {
      const user = userEvent.setup();
      await renderAt('/receivable-recons/new', finance());
      await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
      const message = enUS.reconciliation.errors.partnerRequired;
      const customer = await screen.findByRole(
        'combobox',
        { name: enUS.reconciliation.customer },
        WAIT,
      );
      await screen.findByText(message, {}, WAIT);
      await waitFor(() => {
        expect(customer).toHaveFocus();
        expect(customer).toHaveAttribute('aria-invalid', 'true');
        const described = (customer.getAttribute('aria-describedby') ?? '')
          .split(/\s+/u)
          .filter(Boolean);
        expect(
          described.some((id) =>
            document.getElementById(id)?.textContent?.includes(message),
          ),
        ).toBe(true);
        expect(scroll).toHaveBeenCalledWith(
          expect.objectContaining({ block: 'center' }),
        );
      }, WAIT);
      const errorId = (customer.getAttribute('aria-describedby') ?? '')
        .split(/\s+/u)[0]!;

      await chooseCustomer(user);
      await waitFor(() => {
        expect(customer).not.toHaveAttribute('aria-invalid', 'true');
        expect(document.getElementById(errorId)).toBeNull();
      }, WAIT);
    });
  });

  it('对账单漏选来源：聚焦来源按钮并关联错误；选入来源后旧错清除', async () => {
    await withScroll(async (scroll) => {
      const user = userEvent.setup();
      await renderAt('/receivable-recons/new', finance());
      await chooseCustomer(user);
      await user.type(
        await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT),
        '500',
      );
      await user.click(
        await screen.findByRole('button', { name: 'Save draft' }, WAIT),
      );
      const message = enUS.reconciliation.errors.sourceRequired;
      const trigger = await screen.findByRole(
        'button',
        { name: enUS.reconciliation.pickOutbound },
        WAIT,
      );
      await screen.findByText(message, {}, WAIT);
      await waitFor(() => {
        expect(trigger).toHaveFocus();
        expect(trigger).toHaveAttribute('aria-invalid', 'true');
        const described = (trigger.getAttribute('aria-describedby') ?? '')
          .split(/\s+/u)
          .filter(Boolean);
        expect(described.some((id) => id.endsWith('-sourceIds-error'))).toBe(true);
        expect(
          described.some((id) =>
            document.getElementById(id)?.textContent?.includes(message),
          ),
        ).toBe(true);
        expect(screen.getByRole('alert')).toHaveTextContent(message);
        expect(scroll).toHaveBeenCalledWith(
          expect.objectContaining({ block: 'center' }),
        );
      }, WAIT);
      const errorId = (trigger.getAttribute('aria-describedby') ?? '')
        .split(/\s+/u)[0]!;

      await user.click(trigger);
      await user.click(
        await screen.findByRole(
          'checkbox',
          { name: 'Select document CK-20261127-0001' },
          WAIT,
        ),
      );
      await user.click(
        await screen.findByRole('button', { name: 'Add selected documents' }, WAIT),
      );
      await waitFor(() => {
        expect(trigger).not.toHaveAttribute('aria-invalid', 'true');
        expect(trigger).not.toHaveAttribute('aria-describedby');
        expect(document.getElementById(errorId)).toBeNull();
      }, WAIT);
    });
  });

  it('收入记录表单被拦：滚到收入类型并聚焦、标 aria-invalid；选好类型后旧错清除', async () => {
    await withScroll(async (scroll) => {
      const user = userEvent.setup();
      await renderAt('/income-records/new', finance());
      await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
      const message = enUS.reconciliation.errors.incomeTypeRequired;
      const type = await screen.findByRole(
        'combobox',
        { name: enUS.reconciliation.incomeType },
        WAIT,
      );
      await screen.findByText(message, {}, WAIT);
      await waitFor(() => {
        expect(type).toHaveFocus();
        expect(type).toHaveAttribute('aria-invalid', 'true');
        const described = (type.getAttribute('aria-describedby') ?? '')
          .split(/\s+/u)
          .filter(Boolean);
        expect(
          described.some((id) =>
            document.getElementById(id)?.textContent?.includes(message),
          ),
        ).toBe(true);
        expect(scroll).toHaveBeenCalledWith(
          expect.objectContaining({ block: 'center' }),
        );
      }, WAIT);
      const errorId = (type.getAttribute('aria-describedby') ?? '').split(/\s+/u)[0]!;

      await chooseIncomeType(user);
      await waitFor(() => {
        expect(type).not.toHaveAttribute('aria-invalid', 'true');
        expect(document.getElementById(errorId)).toBeNull();
      }, WAIT);
    });
  });

  it('开票表单同一字段二次提交：再次滚到并聚焦；改值先清旧错', async () => {
    await withScroll(async (scroll) => {
      const user = userEvent.setup();
      await renderAt('/sale-invoice-records/new', finance());
      await user.click(
        await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT),
      );
      await user.click(
        await screen.findByRole('option', { name: enUS.reconciliation.bindNone }, WAIT),
      );
      const amount = await screen.findByRole(
        'textbox',
        { name: enUS.reconciliation.totalAmount },
        WAIT,
      );
      const save = screen.getByRole('button', { name: 'Save draft' });
      const message = enUS.reconciliation.errors.amountInvalid;
      const beforeSubmit = scroll.mock.calls.length;

      await user.click(save);
      await screen.findByText(message, {}, WAIT);
      await waitFor(() => {
        expect(amount).toHaveFocus();
        expect(amount).toHaveAttribute('aria-invalid', 'true');
        const described = (amount.getAttribute('aria-describedby') ?? '')
          .split(/\s+/u)
          .filter(Boolean);
        expect(
          described.some((id) =>
            document.getElementById(id)?.textContent?.includes(message),
          ),
        ).toBe(true);
        expect(scroll.mock.calls.length).toBe(beforeSubmit + 1);
      }, WAIT);

      fireEvent.change(amount, { target: { value: '0' } });
      await waitFor(() => {
        expect(screen.queryByText(message)).not.toBeInTheDocument();
        expect(amount).not.toHaveAttribute('aria-invalid', 'true');
      }, WAIT);

      await user.click(screen.getByRole('button', { name: 'Save draft' }));
      await screen.findByText(message, {}, WAIT);
      await waitFor(() => {
        expect(amount).toHaveFocus();
        expect(amount).toHaveAttribute('aria-invalid', 'true');
        expect(scroll.mock.calls.length).toBe(beforeSubmit + 2);
      }, WAIT);
    });
  });

  it('手机列表卡：对账 / 收入 / 开票都按列名显示金额、日期、往来单位与状态', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const cases = [
      {
        route: '/income-records',
        api: 'income-records',
        row: income(),
        labels: [
          enUS.reconciliation.date,
          enUS.reconciliation.customer,
          enUS.reconciliation.totalAmount,
          enUS.erp.fields.status,
        ],
      },
      {
        route: '/sale-invoice-records',
        api: 'sale-invoice-records',
        row: saleInvoice(),
        labels: [
          enUS.reconciliation.date,
          enUS.reconciliation.customer,
          enUS.reconciliation.totalAmount,
          enUS.erp.fields.status,
        ],
      },
      {
        route: '/receivable-recons',
        api: 'receivable-recons',
        row: recon(),
        labels: [
          enUS.reconciliation.reconDate,
          enUS.reconciliation.customer,
          enUS.reconciliation.periodAmount,
          enUS.reconciliation.reconciledIncomeAmount,
        ],
      },
    ] as const;
    for (const item of cases) {
      answer = (call) => {
        if (call.method === 'GET' && call.path === item.api)
          return pageOf([item.row]);
        return lookups(call);
      };
      const view = await renderAt(item.route, finance());
      const card = await screen.findByRole(
        'article',
        { name: item.row.docNo },
        WAIT,
      );
      for (const label of item.labels) {
        expect(within(card).getByText(label)).toBeVisible();
      }
      view.unmount();
    }
  });
});
describe('R-150：选单弹窗点「筛选」不提交外层表单', () => {
  const sourceCalls = (q: string, extra: Record<string, unknown> = {}) =>
    api.mock.calls.some(([call]) => {
      const record = call as ApiCall;
      return record.method === 'GET' &&
        record.path === 'reconciliation/source-docs' &&
        record.query?.q === q &&
        Object.entries(extra).every(([key, value]) => record.query?.[key] === value);
    });
  const writes = (method: string, path: string) =>
    api.mock.calls.filter(
      ([call]) => call.method === method && call.path === path,
    );

  it('应收对账单新建空表单：勾单弹窗点「筛选」不校验也不保存', async () => {
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickOutbound }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.pickSourceSearch }, WAIT),
      'CK',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(sourceCalls('CK')).toBe(true), WAIT);
    expect(screen.queryByText(enUS.reconciliation.errors.partnerRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.errors.sourceRequired)).not.toBeInTheDocument();
    expect(writes('POST', 'receivable-recons')).toEqual([]);
  });

  it('应收对账单新建已勾单：点「筛选」不提交外层表单，已勾内容不丢', async () => {
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    await chooseCustomer(user);
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickOutbound }, WAIT));
    await user.click(
      await screen.findByRole('checkbox', {
        name: enUS.reconciliation.pickSourceDoc.replace('{{docNo}}', sourceOut.docNo),
      }, WAIT),
    );
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.addSelected }, WAIT));
    expect(await screen.findByText(sourceOut.docNo, {}, WAIT)).toBeVisible();

    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickOutbound }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.pickSourceSearch }, WAIT),
      'CK',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(sourceCalls('CK', { kind: 'out' })).toBe(true), WAIT);
    expect(writes('POST', 'receivable-recons')).toEqual([]);
    expect(screen.queryByText(enUS.reconciliation.errors.partnerRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.errors.sourceRequired)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(await screen.findByText(sourceOut.docNo, {}, WAIT)).toBeVisible();
  });

  it('应收对账单追加退货弹窗点「筛选」不提交外层表单', async () => {
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    await chooseCustomer(user);
    await user.click(
      await screen.findByRole('button', { name: enUS.reconciliation.pickSalesReturnDoc }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.pickSourceSearch }, WAIT),
      'RK',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(sourceCalls('RK', { kind: 'return' })).toBe(true), WAIT);
    expect(writes('POST', 'receivable-recons')).toEqual([]);
    expect(screen.queryByText(enUS.reconciliation.errors.sourceRequired)).not.toBeInTheDocument();
  });

  it('收款表单已选销售订单：点「筛选」不提交外层表单，已填内容不丢', async () => {
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickSalesOrder }, WAIT));
    await user.click(
      await screen.findByRole('button', {
        name: enUS.reconciliation.pickOrder.replace('{{orderNo}}', salesOrder.orderNo),
      }, WAIT),
    );
    await chooseIncomeType(user);
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.incomeAmount }, WAIT),
      '100',
    );
    expect(
      await screen.findByRole('textbox', { name: enUS.reconciliation.upstream }, WAIT),
    ).toHaveValue(salesOrder.orderNo);

    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickSalesOrder }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT),
      'XS',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'sales-orders/receivable' &&
              call.query?.q === 'XS',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(writes('POST', 'income-records')).toEqual([]);
    expect(screen.queryByText(enUS.reconciliation.errors.incomeTypeRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.errors.upstreamRequired)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(
      await screen.findByRole('textbox', { name: enUS.reconciliation.upstream }, WAIT),
    ).toHaveValue(salesOrder.orderNo);
    expect(
      await screen.findByRole('textbox', { name: enUS.reconciliation.incomeAmount }, WAIT),
    ).toHaveValue('100.00');
  });

  it('收款表单绑对账单弹窗点「筛选」不提交外层表单', async () => {
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('combobox', { name: enUS.reconciliation.bindMode }, WAIT));
    await user.click(
      await screen.findByRole('option', { name: enUS.reconciliation.bindReceivableRecon }, WAIT),
    );
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickRecon }, WAIT));
    await user.click(
      await screen.findByRole('button', {
        name: enUS.reconciliation.pickReconDoc.replace('{{docNo}}', recon().docNo),
      }, WAIT),
    );
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickRecon }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.pickReconSearch }, WAIT),
      'YS',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'receivable-recons/options' &&
              call.query?.q === 'YS',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(writes('POST', 'income-records')).toEqual([]);
    expect(screen.queryByText(enUS.reconciliation.errors.upstreamRequired)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(
      await screen.findByDisplayValue(recon().docNo, {}, WAIT),
    ).toBeVisible();
  });

  it('退款表单选退货单弹窗点「筛选」不提交外层表单', async () => {
    const returnOption = {
      id: 'th1', docNo: 'TH-20261220-0001', returnDate: '2026-12-20',
      status: 'posted', customerId: customer.id, amount: 200,
      lines: [{ itemId: 'i1', qty: 2 }],
    };
    answer = (call: ApiCall) => {
      if (call.path.startsWith('sales-returns/finance-options')) return pageOf([returnOption]);
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', {
      unrestricted: false,
      permissions: [
        ...finance().permissions,
        grant('salesReturns', ['financeView']),
      ],
    });
    await chooseIncomeType(user);
    await user.click(await screen.findByRole('checkbox', { name: enUS.reconciliation.refund }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: enUS.reconciliation.pickSalesReturn }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.pickReturnDocSearch }, WAIT),
      'TH',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'sales-returns/finance-options' &&
              call.query?.q === 'TH',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(writes('POST', 'income-records')).toEqual([]);
    expect(screen.queryByText(enUS.reconciliation.errors.upstreamRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.errors.incomeTypeRequired)).not.toBeInTheDocument();

    await user.click(
      await screen.findByRole('button', {
        name: enUS.reconciliation.pickReturnDoc.replace('{{docNo}}', returnOption.docNo),
      }, WAIT),
    );
    expect(await screen.findByDisplayValue(returnOption.docNo, {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: enUS.reconciliation.pickSalesReturn }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.pickReturnDocSearch }, WAIT),
      'TH',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.filter(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'sales-returns/finance-options' &&
              call.query?.q === 'TH',
          ).length,
        ).toBeGreaterThan(1),
      WAIT,
    );
    expect(writes('POST', 'income-records')).toEqual([]);
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(await screen.findByDisplayValue(returnOption.docNo, {}, WAIT)).toBeVisible();
  });

  it('开票表单空表单与已选订单：两个选单弹窗点「筛选」都不提交外层表单', async () => {
    const user = userEvent.setup();
    await renderAt('/sale-invoice-records/new', finance());
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickSalesOrder }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT),
      'XS',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'sales-orders/receivable' &&
              call.query?.q === 'XS',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(writes('POST', 'sale-invoice-records')).toEqual([]);
    expect(screen.queryByText(enUS.reconciliation.errors.upstreamRequired)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Close' }));

    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickSalesOrder }, WAIT));
    await user.click(
      await screen.findByRole('button', {
        name: enUS.reconciliation.pickOrder.replace('{{orderNo}}', salesOrder.orderNo),
      }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.invoiceAmount }, WAIT),
      '80',
    );
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickSalesOrder }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT),
      'XS',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.filter(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'sales-orders/receivable' &&
              call.query?.q === 'XS',
          ).length,
        ).toBeGreaterThan(1),
      WAIT,
    );
    expect(writes('POST', 'sale-invoice-records')).toEqual([]);
    expect(screen.queryByText(enUS.reconciliation.errors.upstreamRequired)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(
      await screen.findByRole('textbox', { name: enUS.reconciliation.upstream }, WAIT),
    ).toHaveValue(salesOrder.orderNo);
    expect(
      await screen.findByRole('textbox', { name: enUS.reconciliation.invoiceAmount }, WAIT),
    ).toHaveValue('80.00');

    await user.click(await screen.findByRole('combobox', { name: enUS.reconciliation.bindMode }, WAIT));
    await user.click(
      await screen.findByRole('option', { name: enUS.reconciliation.bindReceivableRecon }, WAIT),
    );
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickRecon }, WAIT));
    await user.click(
      await screen.findByRole('button', {
        name: enUS.reconciliation.pickReconDoc.replace('{{docNo}}', recon().docNo),
      }, WAIT),
    );
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.pickRecon }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.pickReconSearch }, WAIT),
      'YS',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'receivable-recons/options' &&
              call.query?.q === 'YS',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(writes('POST', 'sale-invoice-records')).toEqual([]);
  });
});

describe('R-150：应付对账单选单弹窗点「筛选」不提交外层表单', () => {
  const inboundCalls = (q: string) =>
    api.mock.calls.some(
      ([call]) =>
        call.method === 'GET' &&
        call.path === 'reconciliation/source-docs' &&
        call.query?.kind === 'in' &&
        call.query?.q === q,
    );
  const writes = () =>
    api.mock.calls.filter(
      ([call]) => call.method === 'POST' && call.path === 'payable-recons',
    );

  it('空表单：点「筛选」不触发外层校验，也不保存', async () => {
    const user = userEvent.setup();
    await renderAt('/payable-recons/new', finance());
    await user.click(
      await screen.findByRole('button', { name: enUS.reconciliation.pickInbound }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.pickSourceSearch }, WAIT),
      'RK',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(inboundCalls('RK')).toBe(true), WAIT);
    expect(screen.queryByText(enUS.reconciliation.errors.partnerRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.errors.sourceRequired)).not.toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it('已勾单：点「筛选」不提交外层表单，已勾内容不丢', async () => {
    const user = userEvent.setup();
    await renderAt('/payable-recons/new', finance());
    await user.click(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT));
    await user.type(
      await screen.findByPlaceholderText('Search by code or name', {}, WAIT),
      'CU1',
    );
    await user.click(await screen.findByText('CU1 Sample Customer', {}, WAIT));
    await user.click(
      await screen.findByRole('button', { name: enUS.reconciliation.pickInbound }, WAIT),
    );
    await user.click(
      await screen.findByRole('checkbox', {
        name: enUS.reconciliation.pickSourceDoc.replace('{{docNo}}', sourceOut.docNo),
      }, WAIT),
    );
    await user.click(await screen.findByRole('button', { name: enUS.reconciliation.addSelected }, WAIT));
    expect(await screen.findByText(sourceOut.docNo, {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: enUS.reconciliation.pickInbound }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: enUS.reconciliation.pickSourceSearch }, WAIT),
      'RK',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(inboundCalls('RK')).toBe(true), WAIT);
    expect(writes()).toEqual([]);
    expect(screen.queryByText(enUS.reconciliation.errors.partnerRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.errors.sourceRequired)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(await screen.findByText(sourceOut.docNo, {}, WAIT)).toBeVisible();
  });
});
