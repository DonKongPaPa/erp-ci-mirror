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
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { dateTimeText } from '../../client/lib/format.js';
import { ReconciliationClient } from '../../client/pages/reconciliation/client.js';
import IncomeRecordDetailPage from '../../client/pages/income-records/detail/index.js';
import IncomeRecordNewPage from '../../client/pages/income-records/new.js';
import IncomeRecordsPage from '../../client/pages/income-records/index.js';
import SaleInvoiceRecordDetailPage from '../../client/pages/sale-invoice-records/detail/index.js';
import SaleInvoiceRecordNewPage from '../../client/pages/sale-invoice-records/new.js';
import SaleInvoiceRecordsPage from '../../client/pages/sale-invoice-records/index.js';
import ReceivableReconDetailPage from '../../client/pages/receivable-recons/detail/index.js';
import ReceivableReconNewPage from '../../client/pages/receivable-recons/new.js';
import ReceivableReconsPage from '../../client/pages/receivable-recons/index.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** 退款与退货腿客户端：退款记录、对账单退货腿、作废前金额后果、手机卡片。数据一律编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const at = '2026-12-20T08:00:00.000Z';
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const finance = (): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    ...['incomeRecords', 'saleInvoiceRecords', 'receivableRecons', 'payableRecons']
      .map((id) => grant(id, ['view', 'create', 'update', 'confirm', 'void'])),
    grant('salesOrders', ['view', 'viewPrice', 'financeView']),
    grant('salesReturns', ['financeView']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
    grant('items', ['view']),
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
  partnerId: customer.id, partnerName: customer.name, reason: 'sales_issue',
  status: 'posted', totalQty: 10, amount: 1000,
};
const sourceReturn = {
  id: 'retStock1', docNo: 'RK-20261220-0001', docDate: '2026-12-20',
  partnerId: customer.id, partnerName: customer.name, reason: 'sales_return',
  status: 'posted', totalQty: 2, amount: 200,
};
const sourceReturn2 = {
  id: 'retStock2', docNo: 'RK-20261221-0002', docDate: '2026-12-21',
  partnerId: customer.id, partnerName: customer.name, reason: 'sales_return',
  status: 'posted', totalQty: 1, amount: 100,
};
const returnOption = {
  id: 'th1', docNo: 'TH-20261220-0001', returnDate: '2026-12-20',
  status: 'posted', customerId: customer.id, amount: 200,
  lines: [{ itemId: 'i1', qty: 2 }],
};
const snapshotOut = {
  id: 'sl1', reconId: 'r1', side: 'out', sourceDocId: 'out1', sourceDocNo: sourceOut.docNo,
  itemId: 'i1', item: { id: 'i1', code: 'M0001', name: 'Sample Sheet', spec: null, unitCode: 'KG' },
  qty: 10, taxRate: 0, taxIncludedPrice: 100, taxIncludedAmount: 1000, settledAmount: null, note: null,
};
const snapshotReturn = {
  id: 'sl2', reconId: 'r1', side: 'return', sourceDocId: 'retStock1', sourceDocNo: sourceReturn.docNo,
  itemId: 'i1', item: { id: 'i1', code: 'M0001', name: 'Sample Sheet', spec: null, unitCode: 'KG' },
  qty: 2, taxRate: 0, taxIncludedPrice: 100, taxIncludedAmount: 200, settledAmount: null, note: null,
};
const recon = (overrides: Record<string, unknown> = {}) => ({
  id: 'r1', docNo: 'YS-20261128-0001', reconDate: '2026-11-28',
  expectedPayDate: null, periodAmount: 500, status: 'draft',
  reconStatus: 'unsettled', reconciledIncomeAmount: 0, reconciledInvoiceAmount: 0,
  refundedAmount: 0,
  customer, supplier: null, contactName: null, phone: null, invoiceTypeCode: null,
  handler: null, projectCode: null, remark: '', confirmedAt: null, voidedAt: null,
  createdAt: at, updatedAt: at, snapshotLines: [snapshotOut], files: [],
  ...overrides,
});
const reconConfirmed = recon({
  status: 'confirmed', periodAmount: 800, reconciledIncomeAmount: 800,
  incomeStatus: 'settled', refundedAmount: 200,
  snapshotLines: [snapshotOut, snapshotReturn],
});
const income = (overrides: Record<string, unknown> = {}) => ({
  id: 'in1', docNo: 'INCM-20261128-0001', date: '2026-11-28', status: 'draft',
  bindMode: 'receivable_recon', customerId: customer.id, customer,
  payerName: null, invoiceToName: null, invoiceNo: null,
  incomeTypeCode: null, incomeTypeLabel: null, invoiceTypeCode: null,
  invoiceTypeLabel: null, fundAccountCode: null, fundAccountLabel: null,
  handler: null, projectCode: null, projectLabel: null, remark: '',
  totalAmount: 100, isRefund: false, salesReturnId: null, salesReturnNo: null,
  confirmedAt: null, voidedAt: null, createdAt: at, updatedAt: at,
  lines: [{
    id: 'il1', recordId: 'in1', salesOrderId: null, receivableReconId: 'r1',
    orderPayableAmount: 500, receivedBefore: 0, amount: 100, note: null,
  }],
  files: [],
  ...overrides,
});
const refundRecord = {
  ...income({
    id: 'inRef', docNo: 'INCM-20261220-0009', status: 'confirmed', totalAmount: 200,
    isRefund: true, salesReturnId: 'th1', salesReturnNo: returnOption.docNo,
    lines: [{
      id: 'il9', recordId: 'inRef', salesOrderId: null, receivableReconId: 'r1',
      orderPayableAmount: 500, receivedBefore: 0, amount: 200, note: null,
    }],
  }),
};
const invoiceDoc = {
  ...income({
    id: 'si1', docNo: 'SI-20261128-0001', date: '2026-11-28', status: 'confirmed',
    bindMode: 'sales_order', totalAmount: 300,
    lines: [{
      id: 'sil1', recordId: 'si1', salesOrderId: 'o1', receivableReconId: null,
      orderPayableAmount: 1000, invoicedBefore: 0, amount: 300, note: null,
    }],
  }),
};
const salesOrder = {
  id: 'o1', orderNo: 'XS-20261127-0001', orderDate: '2026-11-27', status: 'ordered',
  customerId: 'c1', customer, payableTotal: 1000, paidAmount: 0,
  receivedAmount: 800, invoicedAmount: 0, refundedAmount: 200,
  remark: '', submittedAt: at, createdAt: at, updatedAt: at, lines: [],
};

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
let mounted: { unmount(): void }[] = [];

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  for (const view of mounted) view.unmount();
  mounted = [];
  permissions = grants;
  const view = await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/income-records' element={<IncomeRecordsPage />}>
          <Route path='new' element={<IncomeRecordNewPage />} />
          <Route path=':incomeRecordId' element={<IncomeRecordDetailPage />} />
        </Route>
        <Route path='/sale-invoice-records' element={<SaleInvoiceRecordsPage />}>
          <Route path='new' element={<SaleInvoiceRecordNewPage />} />
          <Route path=':saleInvoiceRecordId' element={<SaleInvoiceRecordDetailPage />} />
        </Route>
        <Route path='/receivable-recons' element={<ReceivableReconsPage />}>
          <Route path='new' element={<ReceivableReconNewPage />} />
          <Route path=':receivableReconId' element={<ReceivableReconDetailPage />} />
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

function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

const lookups = (call: ApiCall): unknown => {
  if (call.path === 'biz-dict/entries') {
    if (call.query?.dictType === 'income_type')
      return pageOf([{ id: 'it1', dictType: 'income_type', code: 'IT-01', name: 'Sample income type', rate: null, isDefault: true, sort: 0 }]);
    if (call.query?.dictType === 'invoice_type')
      return pageOf([{ id: 'iv1', dictType: 'invoice_type', code: 'IV-01', name: 'Sample invoice type', rate: null, isDefault: true, sort: 0 }]);
    return pageOf([]);
  }
  if (call.path.startsWith('person-options')) return pageOf([]);
  if (call.path.startsWith('reconciliation/partners')) return pageOf([customer]);
  if (call.path === 'reconciliation/source-docs') {
    if (call.query?.kind === 'return') return pageOf([sourceReturn]);
    return pageOf([sourceOut]);
  }
  if (call.path.startsWith('sales-orders/receivable')) return pageOf([{
    id: salesOrder.id, orderNo: salesOrder.orderNo, orderDate: salesOrder.orderDate,
    status: salesOrder.status, customerId: customer.id, payableTotal: 1000,
    receivedAmount: 800, invoicedAmount: 0, refundedAmount: 200, customer,
  }]);
  if (call.path.startsWith('receivable-recons/options'))
    return pageOf([{ id: 'r1', docNo: recon().docNo, reconDate: recon().reconDate, periodAmount: 500, reconciledIncomeAmount: 0, reconciledInvoiceAmount: 0 }]);
  if (call.path.startsWith('sales-returns/finance-options')) return pageOf([returnOption]);
  if (call.path === 'income-records') return pageOf([]);
  if (call.path === 'sale-invoice-records') return pageOf([]);
  if (call.path === 'receivable-recons') return pageOf([]);
  if (call.path === 'income-records/in1') return income();
  if (call.path === 'income-records/inRef') return refundRecord;
  if (call.path === 'sale-invoice-records/si1') return invoiceDoc;
  if (call.path === 'receivable-recons/r1') return reconConfirmed;
  if (call.path === 'sales-orders/o1') return salesOrder;
  return notFound();
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  api.mockClear();
  getSession.mockClear();
  answer = lookups;
});

afterEach(() => {
  for (const view of mounted) view.unmount();
  mounted = [];
  vi.unstubAllGlobals();
});

async function chooseIncomeType(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name: 'Income type' }, WAIT));
  await user.click(await screen.findByRole('option', { name: 'Sample income type' }, WAIT));
}

async function chooseCustomer(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name: 'Customer' }, WAIT));
  await user.type(await screen.findByPlaceholderText('Search by code or name', {}, WAIT), 'CU1');
  await user.click(await screen.findByText('CU1 Sample Customer', {}, WAIT));
}

describe('退款（收入退款）', () => {
  it('退款勾选与关联退货单：选择器带客户过滤、提交带 isRefund 与 salesReturnId', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income({ status: 'draft' });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await chooseIncomeType(user);
    const refundBox = await screen.findByRole('checkbox', { name: 'Refund' }, WAIT);
    expect(refundBox).not.toBeChecked();
    await user.click(refundBox);

    await user.click(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select order XS-20261127-0001' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select a sales return' }, WAIT));
    const returnCall = api.mock.calls
      .map(([call]) => call as ApiCall)
      .find((call) => call.path === 'sales-returns/finance-options');
    expect(returnCall?.query).toMatchObject({ customerId: customer.id, salesOrderId: 'o1' });
    expect(await screen.findByText('TH-20261220-0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText(/Return quantity 2/u)).toBeVisible();
    expect(await screen.findByText(/Amount ¥200\.00/u)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Select return TH-20261220-0001' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Income amount' }, WAIT), '200');
    expect(await screen.findByDisplayValue('TH-20261220-0001', {}, WAIT)).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      isRefund: true,
      salesReturnId: 'th1',
      bindMode: 'sales_order',
      lines: [{ salesOrderId: 'o1', amount: 200 }],
    });
  });

  it('退款不绑定单据被前端拦下，不发出保存请求', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        created = call.json;
        return income({ status: 'draft' });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await chooseIncomeType(user);
    await user.click(await screen.findByRole('checkbox', { name: 'Refund' }, WAIT));
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'No binding' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '200');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    expect(await screen.findByText(enUS.reconciliation.errors.refundNeedsBinding, {}, WAIT)).toBeVisible();
    expect(created).toBeUndefined();
  });

  it('开票记录新建页没有退款勾选', async () => {
    await renderAt('/sale-invoice-records/new', finance());
    expect(await screen.findByRole('button', { name: 'Save draft' }, WAIT)).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'Refund' })).not.toBeInTheDocument();
  });

  it('收入列表与详情：退款标识、红字负数与关联退货单', async () => {
    answer = (call) => {
      if (call.path === 'income-records') {
        return pageOf([
          refundRecord,
          income({ id: 'in2', docNo: 'INCM-20261128-0002', status: 'confirmed', totalAmount: 100 }),
        ]);
      }
      return lookups(call);
    };
    await renderAt('/income-records', finance());
    expect((await screen.findAllByText('INCM-20261220-0009', {}, WAIT)).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Refund').length).toBeGreaterThan(0);
    const negative = screen.getByText('-¥200.00');
    expect(negative).toBeVisible();
    expect(negative.className).toContain('text-destructive');

    await renderAt('/income-records/inRef', finance());
    expect((await screen.findAllByText('INCM-20261220-0009', {}, WAIT)).length).toBeGreaterThan(0);
    expect(screen.getAllByText('TH-20261220-0001').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Refund').length).toBeGreaterThan(0);
    expect(screen.getAllByText('-¥200.00').length).toBeGreaterThan(0);
  });

  it('手机卡片：退款记录有「退款」标识与红字负数', async () => {
    viewport(375);
    answer = (call) => {
      if (call.path === 'income-records') return pageOf([refundRecord]);
      return lookups(call);
    };
    await renderAt('/income-records', finance());
    const link = await screen.findByRole('link', { name: 'INCM-20261220-0009' }, WAIT);
    const card = link.closest('article')!;
    expect(within(card).getByText('Refund')).toBeVisible();
    const amount = within(card).getByText('-¥200.00');
    expect(amount).toBeVisible();
    expect(amount.className).toContain('text-destructive');
  });

  it('D-301：退款表单显示可退金额，不出现负的剩余应收与收款超收警示，渲染退款与绑定说明', async () => {
    answer = (call) => {
      if (call.path.startsWith('receivable-recons/options')) {
        return pageOf([{
          id: 'r1', docNo: recon().docNo, reconDate: recon().reconDate,
          periodAmount: 800, reconciledIncomeAmount: 1000, reconciledInvoiceAmount: 1000,
          customerId: customer.id, customer,
        }]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('checkbox', { name: 'Refund' }, WAIT));
    expect(await screen.findByText(enUS.reconciliation.refundHint, {}, WAIT)).toBeVisible();
    expect(screen.getByText(enUS.reconciliation.bindModeHint)).toBeVisible();

    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select a statement' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT),
    );
    expect(
      await screen.findByText(`${enUS.reconciliation.refundableAmount} ¥1,000.00`, {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByText(/remaining receivable/iu)).not.toBeInTheDocument();
    expect(screen.queryByText(/-¥/u)).not.toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'Select a sales return' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select return TH-20261220-0001' }, WAIT),
    );
    expect(
      await screen.findByText(`${enUS.reconciliation.refundableAmount} ¥1,000.00`, {}, WAIT),
    ).toBeVisible();

    const amount = await screen.findByRole('textbox', { name: 'Income amount' }, WAIT);
    await user.type(amount, '200');
    await waitFor(() => expect(amount).toHaveValue('200'), WAIT);
    expect(screen.queryByText(enUS.reconciliation.overReceivedWarning)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.overReceivedOrderWarning)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.reconciliation.refundExceedsWarning)).not.toBeInTheDocument();
    expect(screen.queryByText(/-¥/u)).not.toBeInTheDocument();

    await user.clear(amount);
    await user.type(amount, '1001');
    expect(await screen.findByText(enUS.reconciliation.refundExceedsWarning, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(enUS.reconciliation.overReceivedWarning)).not.toBeInTheDocument();
  });

  it('D-301（手机 375）：退款表单同样显示可退金额，不弹收款超收警示', async () => {
    viewport(375);
    answer = (call) => {
      if (call.path.startsWith('receivable-recons/options')) {
        return pageOf([{
          id: 'r1', docNo: recon().docNo, reconDate: recon().reconDate,
          periodAmount: 800, reconciledIncomeAmount: 1000, reconciledInvoiceAmount: 1000,
          customerId: customer.id, customer,
        }]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await user.click(await screen.findByRole('checkbox', { name: 'Refund' }, WAIT));
    expect(await screen.findByText(enUS.reconciliation.refundHint, {}, WAIT)).toBeVisible();
    expect(await screen.findByText(enUS.reconciliation.bindModeHint, {}, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select a statement' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT),
    );
    expect(
      await screen.findByText(`${enUS.reconciliation.refundableAmount} ¥1,000.00`, {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByText(/remaining receivable/iu)).not.toBeInTheDocument();
    const amount = await screen.findByRole('textbox', { name: 'Income amount' }, WAIT);
    await user.type(amount, '200');
    await waitFor(() => expect(amount).toHaveValue('200'), WAIT);
    expect(screen.queryByText(enUS.reconciliation.overReceivedWarning)).not.toBeInTheDocument();
    expect(screen.queryByText(/-¥/u)).not.toBeInTheDocument();
  });

  it('D-301：退款详情已收入金额标为登记前快照，状态条时间随最近更新', async () => {
    const confirmedAt = '2026-11-28T08:00:00.000Z';
    const updatedAt = '2026-11-28T10:30:00.000Z';
    const refundDoc = {
      ...refundRecord,
      confirmedAt, updatedAt,
      lines: [{
        id: 'il9', recordId: 'inRef', salesOrderId: null, receivableReconId: 'r1',
        orderPayableAmount: 800, receivedBefore: 1000, amount: 200, note: null,
      }],
    };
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
      'columnheader', { name: 'Received before registration' }, WAIT,
    )).toBeVisible();
    expect(within(table).getByText('¥1,000.00')).toBeVisible();
    expect(within(table).getByText('-¥200.00')).toBeVisible();
    const expected = enUS.reconciliation.confirmedStatus.replace(
      '{{time}}', dateTimeText(updatedAt, 'en-US'),
    );
    expect(await screen.findByText(expected, {}, WAIT)).toBeVisible();
    const oldTime = enUS.reconciliation.confirmedStatus.replace(
      '{{time}}', dateTimeText(confirmedAt, 'en-US'),
    );
    expect(screen.queryByText(oldTime)).not.toBeInTheDocument();
  });

  it('D-301（手机 375）：退款详情明细卡与状态条同样用登记前快照与最近更新时间', async () => {
    viewport(375);
    const confirmedAt = '2026-11-28T08:00:00.000Z';
    const updatedAt = '2026-11-28T10:30:00.000Z';
    const refundDoc = {
      ...refundRecord,
      confirmedAt, updatedAt,
      lines: [{
        id: 'il9', recordId: 'inRef', salesOrderId: null, receivableReconId: 'r1',
        orderPayableAmount: 800, receivedBefore: 1000, amount: 200, note: null,
      }],
    };
    answer = (call) => {
      if (call.path === 'income-records/inRef') return refundDoc;
      return lookups(call);
    };
    await renderAt('/income-records/inRef', finance());
    const linesSection = (await screen.findByRole(
      'heading', { name: enUS.reconciliation.lines }, WAIT,
    )).closest('section') as HTMLElement;
    await waitFor(
      () => expect(linesSection.querySelector('[data-slot="data-table-card-body"]')).not.toBeNull(),
      WAIT,
    );
    const card = linesSection.querySelector('[data-slot="data-table-card-body"]') as HTMLElement;
    const beforeLabel = within(card).getByText('Received before registration');
    expect(beforeLabel.parentElement).toHaveTextContent('¥1,000.00');
    const expected = enUS.reconciliation.confirmedStatus.replace(
      '{{time}}', dateTimeText(updatedAt, 'en-US'),
    );
    expect(await screen.findByText(expected, {}, WAIT)).toBeVisible();
  });
});

describe('对账单退货腿', () => {
  it('新建表单：可勾退货入库单，本期金额自动带出净额，仍可改且必须大于 0', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.path === 'reconciliation/source-docs') {
        if (call.query?.kind === 'return') return pageOf([sourceReturn]);
        return pageOf([sourceOut]);
      }
      if (call.method === 'POST' && call.path === 'receivable-recons') {
        created = call.json;
        return recon({ periodAmount: 700, returnDocIds: ['retStock1'] });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    await user.click(await screen.findByRole('checkbox', { name: 'Select document CK-20261127-0001' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Add selected documents' }, WAIT));
    const period = await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT);
    await waitFor(() => expect(period).toHaveValue('1,000.00'), WAIT);

    await user.click(await screen.findByRole('button', { name: 'Select sales return inbound documents' }, WAIT));
    await user.click(await screen.findByRole('checkbox', { name: 'Select document RK-20261220-0001' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Add selected documents' }, WAIT));
    await waitFor(() => expect(period).toHaveValue('800.00'), WAIT);

    await chooseCustomer(user);
    await user.clear(period);
    await user.type(period, '700');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      periodAmount: 700,
      outStockDocIds: ['out1'],
      returnDocIds: ['retStock1'],
    });

    let zeroCreated: unknown;
    answer = (call) => {
      if (call.path === 'reconciliation/source-docs') {
        if (call.query?.kind === 'return') return pageOf([sourceReturn]);
        return pageOf([sourceOut]);
      }
      if (call.method === 'POST' && call.path === 'receivable-recons') {
        zeroCreated = call.json;
        return recon();
      }
      return lookups(call);
    };
    await renderAt('/receivable-recons/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select sales outbound documents' }, WAIT));
    await user.click(await screen.findByRole('checkbox', { name: 'Select document CK-20261127-0001' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Add selected documents' }, WAIT));
    const zeroPeriod = await screen.findByRole('textbox', { name: 'Current period amount' }, WAIT);
    await user.clear(zeroPeriod);
    await user.type(zeroPeriod, '0');
    await chooseCustomer(user);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    expect(await screen.findByText(enUS.reconciliation.errors.amountInvalid, {}, WAIT)).toBeVisible();
    expect(zeroCreated).toBeUndefined();
  });

  it('对账单详情分出库 / 退货行，已确认可追加退货单并刷新本期金额', async () => {
    let appendBody: unknown;
    answer = (call) => {
      if (call.path === 'reconciliation/source-docs' && call.query?.kind === 'return') {
        return pageOf([sourceReturn2]);
      }
      if (call.method === 'POST' && call.path === 'receivable-recons/r1/append-returns') {
        appendBody = call.json;
        return recon({
          status: 'confirmed', periodAmount: 800, reconciledIncomeAmount: 800,
          incomeStatus: 'settled', refundedAmount: 200,
          snapshotLines: [snapshotOut, snapshotReturn, {
            ...snapshotReturn, id: 'sl3', sourceDocId: 'retStock2',
            sourceDocNo: sourceReturn2.docNo, qty: 1, taxIncludedAmount: 100,
          }],
        });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/receivable-recons/r1', finance());
    expect(await screen.findByText('Outbound lines', {}, WAIT)).toBeVisible();
    expect(screen.getByText('Return lines')).toBeVisible();
    expect(screen.getByText(snapshotOut.sourceDocNo)).toBeVisible();
    expect(screen.getByText(snapshotReturn.sourceDocNo)).toBeVisible();
    expect(screen.getByText('Refund amount')).toBeVisible();

    await user.click(await screen.findByRole('button', { name: 'Append return documents' }, WAIT));
    await user.click(await screen.findByRole('checkbox', { name: `Select document ${sourceReturn2.docNo}` }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Add selected documents' }, WAIT));
    await waitFor(() => expect(appendBody).toBeDefined(), WAIT);
    expect(appendBody).toEqual({ returnDocIds: ['retStock2'] });
    expect(await screen.findByText(`Return documents appended; current period amount ¥800.00`, {}, WAIT)).toBeVisible();
  });
});

describe('作废前金额后果', () => {
  it('收入记录作废弹窗列出改前改后，干算结果来自 void-preview', async () => {
    answer = (call) => {
      if (call.path === 'income-records/in1') return income({ status: 'confirmed', bindMode: 'sales_order' });
      if (call.path === 'finance/void-preview') {
        return {
          targets: [
            { docType: 'salesOrders', docNo: 'XS-20261127-0001', field: 'receivedAmount', label: 'Received amount', before: 1000, after: 400 },
            { docType: 'receivableRecons', docNo: 'YS-20261128-0001', field: 'reconciledIncomeAmount', label: 'Reconciled receipts', before: 1000, after: 400 },
            { docType: 'receivableRecons', docNo: 'YS-20261128-0001', field: 'reconStatus', label: 'Reconciliation status', before: 'settled', after: 'partial' },
          ],
        };
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/in1', finance());
    await user.click(await screen.findByRole('button', { name: /^Void$/u }, WAIT));
    expect(await screen.findByTestId('void-effect-list', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByText(/Order XS-20261127-0001 Received amount ¥1,000\.00 → ¥400\.00/u, {}, WAIT),
    ).toBeVisible();
    expect(
      screen.getByText(/Statement YS-20261128-0001 Reconciled receipts ¥1,000\.00 → ¥400\.00/u),
    ).toBeVisible();
    expect(
      screen.getByText(/Statement YS-20261128-0001 Reconciliation status Settled → Partially settled/u),
    ).toBeVisible();
    const previewCall = api.mock.calls
      .map(([call]) => call as ApiCall)
      .find((call) => call.path === 'finance/void-preview');
    expect(previewCall?.query).toMatchObject({ docType: 'incomeRecords', docId: 'in1' });
  });

  it('开票记录与对账单的作废弹窗也列出后果', async () => {
    answer = (call) => {
      if (call.path === 'sale-invoice-records/si1') return invoiceDoc;
      if (call.path === 'receivable-recons/r1') return reconConfirmed;
      if (call.path === 'finance/void-preview') {
        if (call.query?.docType === 'saleInvoiceRecords') {
          return {
            targets: [
              { docType: 'salesOrders', docNo: 'XS-20261127-0001', field: 'invoicedAmount', label: 'Invoiced amount', before: 300, after: 0 },
            ],
          };
        }
        return {
          targets: [
            { docType: 'receivableRecons', docNo: 'YS-20261128-0001', field: 'reconciledIncomeAmount', label: 'Reconciled receipts', before: 800, after: 0 },
            { docType: 'salesOrders', docNo: 'XS-20261127-0001', field: 'receivedAmount', label: 'Received amount', before: 800, after: 0 },
          ],
        };
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/sale-invoice-records/si1', finance());
    await user.click(await screen.findByRole('button', { name: /^Void$/u }, WAIT));
    expect(await screen.findByText(/Order XS-20261127-0001 Invoiced amount ¥300\.00 → ¥0\.00/u, {}, WAIT)).toBeVisible();

    await renderAt('/receivable-recons/r1', finance());
    await user.click(await screen.findByRole('button', { name: /^Void$/u }, WAIT));
    expect(await screen.findByText(/Statement YS-20261128-0001 Reconciled receipts ¥800\.00 → ¥0\.00/u, {}, WAIT)).toBeVisible();
    expect(screen.getByText(/Order XS-20261127-0001 Received amount ¥800\.00 → ¥0\.00/u)).toBeVisible();
  });

  it('拿不到预览时退回通用文案，仍可作废', async () => {
    let voided = false;
    answer = (call) => {
      if (call.path === 'income-records/in1') return income({ status: 'confirmed' });
      if (call.path === 'finance/void-preview') return notFound();
      if (call.method === 'POST' && call.path === 'income-records/in1/void') {
        voided = true;
        return income({ status: 'void' });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/in1', finance());
    await user.click(await screen.findByRole('button', { name: /^Void$/u }, WAIT));
    expect(await screen.findByText(enUS.voidReason.description, {}, WAIT)).toBeVisible();
    expect(screen.queryByTestId('void-effect-list')).not.toBeInTheDocument();
    fireEvent.change(await screen.findByTestId('void-reason-input', {}, WAIT), { target: { value: 'Entered by mistake' } });
    await user.click(await screen.findByTestId('void-reason-confirm', {}, WAIT));
    await waitFor(() => expect(voided).toBe(true), WAIT);
  });
});

describe('订单退款数', () => {
  it('销售订单详情显示已收净额、收款合计与退款金额', async () => {
    await renderAt('/sales-orders/o1', sales());
    expect(await screen.findByText('XS-20261127-0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('Received amount', {}, WAIT)).toBeVisible();
    expect(screen.getByText('¥800.00')).toBeVisible();
    expect(screen.getByText('Receipts total')).toBeVisible();
    expect(screen.getAllByText('¥1,000.00').length).toBeGreaterThan(0);
    expect(screen.getByText('Refund amount')).toBeVisible();
    expect(screen.getByText('¥200.00')).toBeVisible();
  });
});

describe('补记：作废被拒的新文案', () => {
  it('真作废被拒 422 时显示服务端新文案，不落到通用文案；预览可列出负数', async () => {
    const rejectedMessage = '作废之后已收会变成负数：这张单据上还有没撤的退款，先作废对应的退款记录';
    let voidCalled = false;
    answer = (call) => {
      if (call.path === 'income-records/in1') return income({ status: 'confirmed', bindMode: 'sales_order' });
      if (call.path === 'finance/void-preview') {
        return {
          targets: [{
            docType: 'salesOrders', docNo: 'XS-20261127-0001', field: 'receivedAmount',
            label: 'Received amount', before: 800, after: -200,
          }],
        };
      }
      if (call.method === 'POST' && call.path === 'income-records/in1/void') {
        voidCalled = true;
        return Response.json({
          error: {
            reason: 'FINANCE_REFUND_EXCEEDS_RECEIVED',
            message: 'Reconciliation rule violated: refund-exceeds-received-on-void',
            localizedMessage: { locale: 'zh-CN', message: rejectedMessage },
          },
        }, { status: 422 });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/in1', finance());
    await user.click(await screen.findByRole('button', { name: /^Void$/u }, WAIT));
    expect(await screen.findByText(/Received amount ¥800\.00 → ¥-200\.00/u, {}, WAIT)).toBeVisible();
    fireEvent.change(await screen.findByTestId('void-reason-input', {}, WAIT), {
      target: { value: 'Entered by mistake' },
    });
    await user.click(await screen.findByTestId('void-reason-confirm', {}, WAIT));
    expect(await screen.findByText(rejectedMessage, {}, WAIT)).toBeVisible();
    expect(voidCalled).toBe(true);
  });
});


describe('补记二：C 多条订单对账单退款提示与 I 追加客户端幂等头', () => {
  it('退款绑多订单对账单登记被拒时显示服务端文案，并可改绑销售订单', async () => {
    const expected = 'This statement does not map to a single sales order (it has multiple orders, or contains outbound documents not created from an order); bind the refund to a specific sales order.';
    let payload: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'income-records') {
        payload = call.json;
        return Response.json({
          error: {
            reason: 'FINANCE_REFUND_UNMAPPED',
            message: 'Reconciliation rule violated: refund-unmapped',
          },
        }, { status: 422 });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance());
    await chooseIncomeType(user);
    await user.click(await screen.findByRole('checkbox', { name: 'Refund' }, WAIT));
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind a receivable statement' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select a statement' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select statement YS-20261128-0001' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Income amount' }, WAIT), '200');
    await user.click(await screen.findByRole('button', { name: 'Save and register' }, WAIT));
    expect(await screen.findByText(expected, {}, WAIT)).toBeVisible();
    expect(payload, '登记请求才带 confirm:true 并会被服务端拒绝').toMatchObject({
      confirm: true, isRefund: true, bindMode: 'receivable_recon',
      lines: [expect.objectContaining({ receivableReconId: 'r1', amount: 200 })],
    });
    await user.click(await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind sales orders' }, WAIT));
    expect(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT)).toBeVisible();
  });

  it('appendReturns 不发 Idempotency-Key，create 仍带合法幂等键', async () => {
    const calls: { headers?: Record<string, string>; path: string }[] = [];
    const fake = {
      request: async (options: { headers?: Record<string, string>; path: string }) => {
        calls.push(options);
        return {} as never;
      },
    };
    const client = new ReconciliationClient(fake as never);
    await client.appendReturns('r1', ['retStock1']);
    await client.create('income-records', { bindMode: 'none', amount: 1 });
    expect(calls[0]).toMatchObject({ path: 'receivable-recons/r1/append-returns' });
    expect(calls[0]?.headers, '追加退货腿重复提交按 422 处理，不带幂等头').toBeUndefined();
    expect(calls[1]?.headers?.['Idempotency-Key']).toMatch(/^\d{13}\.[0-9a-f-]{36}$/iu);
  });
});
