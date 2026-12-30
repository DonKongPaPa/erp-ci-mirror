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
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import QuotationPrintViewPage from '../../client/pages/doc-print/quotation-print.js';
import SalesOrderPrintViewPage from '../../client/pages/doc-print/sales-order-print.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** R-132 客户打印视图：A4 内容、空公司抬头只显示单据名、待定行、作废水印、手机提示与打印痕迹。 */
const T = 15_000;
const WAIT = { timeout: T };
const permission = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const snapshot = (
  ...items: { resource: { type: string; id: string }; actions: string[] }[]
): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: items,
});
const C = enUS.docPrint.customer;

const COMPANY = {
  name: 'Sample Company',
  address: 'Sample Address',
  phone: '555-0100',
  bankName: 'Sample Bank',
  accountNo: 'ACC-0001',
};
const EMPTY_COMPANY = {
  name: '',
  address: '',
  phone: '',
  bankName: '',
  accountNo: '',
};

const quotationData = (overrides: Record<string, unknown> = {}) => ({
  docType: 'quotation',
  company: COMPANY,
  docNo: 'QT-20261222-0001',
  docDate: '2026-12-22',
  validUntil: '2027-01-21',
  customerName: 'Sample Customer',
  contactName: 'Sample Contact',
  contactPhone: '555-0100',
  deliveryAddress: 'Sample Delivery Address',
  lines: [
    {
      seq: 1,
      itemName: 'Sample Steel Sheet',
      spec: '1.5mm',
      unit: 'KG',
      qty: 10,
      price: 113,
      deliveryDate: '2026-12-30',
    },
    {
      seq: 2,
      itemName: 'Custom flange by drawing',
      spec: null,
      unit: '',
      qty: 2,
      price: null,
      deliveryDate: '2027-01-05',
    },
  ],
  totals: {
    taxIncludedTotal: 1130,
    taxExcludedTotal: 1000,
    taxTotal: 130,
    discountAmount: 10,
    payableTotal: 1120,
  },
  remark: 'Sample remark',
  handlerName: 'Sample Salesperson',
  voided: false,
  ...overrides,
});

const salesOrderData = (overrides: Record<string, unknown> = {}) => ({
  docType: 'sales_order',
  company: COMPANY,
  docNo: 'XS-20261222-0001',
  docDate: '2026-12-22',
  customerName: 'Sample Customer',
  contactName: 'Sample Contact',
  contactPhone: '555-0100',
  deliveryAddress: 'Sample Delivery Address',
  lines: [
    {
      seq: 1,
      itemName: 'Sample Steel Sheet',
      spec: '1.5mm',
      unit: 'KG',
      qty: 5,
      price: 113,
      deliveryDate: '2026-12-31',
    },
  ],
  totals: { taxIncludedTotal: 565, taxExcludedTotal: 500, taxTotal: 65 },
  remark: 'Sample order remark',
  handlerName: 'Sample Salesperson',
  voided: false,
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
const print = vi.fn();

async function renderQuotation(path: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/doc-print/quotation/:quotationId'
          element={<QuotationPrintViewPage />}
        />
      </Routes>
    </AuthenticationProvider>,
    {
      route: path,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

async function renderSalesOrder(path: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/doc-print/sales-order/:salesOrderId'
          element={<SalesOrderPrintViewPage />}
        />
      </Routes>
    </AuthenticationProvider>,
    {
      route: path,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const dataCalls = (pathPrefix: string) =>
  api.mock.calls
    .map(([call]) => call)
    .filter(
      (call) => call.method === 'GET' && call.path.startsWith(pathPrefix),
    );

function setMobile(mobile: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: mobile && query.includes('max-width'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  });
}

beforeEach(() => {
  sessionStorage.clear();
  api.mockClear();
  getSession.mockClear();
  print.mockClear();
  Object.defineProperty(window, 'print', { value: print, configurable: true });
  setMobile(false);
  answer = () => new Response(null, { status: 404 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('没有 docPrintQuotation.print 时显示 403 且不发取数请求', async () => {
  await renderQuotation(
    '/doc-print/quotation/q1',
    snapshot(permission('docPrintSalesOrder', ['print'])),
  );
  await screen.findByTestId('doc-print-denied', {}, WAIT);
  expect(dataCalls('doc-print/')).toHaveLength(0);
});

it('报价单打印视图渲染抬头、客户、明细与价格、合计、备注、落款；不带内部字段', async () => {
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'doc-print/quotation/q1')
      return quotationData();
    return new Response(null, { status: 404 });
  };
  const { container } = await renderQuotation(
    '/doc-print/quotation/q1',
    snapshot(permission('docPrintQuotation', ['print'])),
  );
  await screen.findByTestId('customer-print-page', {}, WAIT);
  expect(screen.getByTestId('customer-print-company')).toHaveTextContent(
    'Sample Company',
  );
  expect(screen.getByTestId('customer-print-company')).toHaveTextContent(
    'Sample Address',
  );
  expect(screen.getByTestId('customer-print-title')).toHaveTextContent(
    'Quotation',
  );
  const meta = screen.getByTestId('customer-print-meta');
  expect(meta).toHaveTextContent('QT-20261222-0001');
  expect(meta).toHaveTextContent('2026-12-22');
  expect(meta).toHaveTextContent('2027-01-21');
  expect(meta).toHaveTextContent('Sample Customer');
  expect(meta).toHaveTextContent('Sample Contact');
  expect(meta).toHaveTextContent('555-0100');
  expect(meta).toHaveTextContent('Sample Delivery Address');

  const table = screen.getByTestId('customer-print-lines');
  const headers = within(table)
    .getAllByRole('columnheader')
    .map((cell) => cell.textContent);
  expect(headers).toEqual([
    '#',
    'Item name',
    'Specification',
    'Unit',
    'Qty',
    'Unit price (tax incl.)',
    'Delivery date',
  ]);
  expect(table).toHaveTextContent('Sample Steel Sheet');
  expect(table).toHaveTextContent('1.5mm');
  expect(table).toHaveTextContent('KG');
  expect(table).toHaveTextContent('¥113.00');
  expect(table).toHaveTextContent('2026-12-30');
  expect(table).toHaveTextContent('Custom flange by drawing');
  expect(table).toHaveTextContent('2027-01-05');

  const totals = screen.getByTestId('customer-print-totals');
  expect(totals).toHaveTextContent('¥1,130.00');
  expect(totals).toHaveTextContent('¥1,000.00');
  expect(totals).toHaveTextContent('¥130.00');
  expect(totals).toHaveTextContent('¥10.00');
  expect(totals).toHaveTextContent('¥1,120.00');
  expect(screen.getByTestId('customer-print-page')).toHaveTextContent(
    'Sample remark',
  );
  const signoff = screen.getByTestId('customer-print-signoff');
  expect(signoff).toHaveTextContent('Sample Company');
  expect(signoff).toHaveTextContent('Sample Bank');
  expect(signoff).toHaveTextContent('ACC-0001');
  expect(signoff).toHaveTextContent('Sample Salesperson');
  expect(screen.queryByTestId('customer-print-watermark')).toBeNull();
  expect(screen.queryByTestId('customer-print-mobile-hint')).toBeNull();
  expect(container.textContent).not.toMatch(/stock|status|unitCost|itemId/u);

  const button = screen.getByRole('button', { name: enUS.docPrint.print });
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'doc-print/quotation/q1')
      return quotationData();
    if (
      call.method === 'POST' &&
      call.path === 'doc-print/quotation/q1/print-mark'
    )
      return {
        docNo: 'QT-20261222-0001',
        printCount: 1,
        lastPrintedAt: '2026-12-22T10:00:00+08:00',
        lastPrintedBy: 'u1',
      };
    return new Response(null, { status: 404 });
  };
  await waitFor(() => expect(button).toBeEnabled(), WAIT);
  await userEvent.click(button);
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1), WAIT);
  expect(
    api.mock.calls.some(
      ([call]) =>
        call.method === 'POST' &&
        call.path === 'doc-print/quotation/q1/print-mark',
    ),
  ).toBe(true);
});

it('公司信息为空时抬头只显示单据名；联系人等为空时对应键不画', async () => {
  const bare = quotationData({
    company: EMPTY_COMPANY,
    contactName: undefined,
    contactPhone: undefined,
    deliveryAddress: undefined,
  });
  delete (bare as Record<string, unknown>).contactName;
  delete (bare as Record<string, unknown>).contactPhone;
  delete (bare as Record<string, unknown>).deliveryAddress;
  answer = (call: ApiCall) =>
    call.method === 'GET' && call.path === 'doc-print/quotation/q1'
      ? bare
      : new Response(null, { status: 404 });
  await renderQuotation(
    '/doc-print/quotation/q1',
    snapshot(permission('docPrintQuotation', ['print'])),
  );
  await screen.findByTestId('customer-print-page', {}, WAIT);
  expect(screen.queryByTestId('customer-print-company')).toBeNull();
  expect(screen.getByTestId('customer-print-title')).toHaveTextContent(
    'Quotation',
  );
  const meta = screen.getByTestId('customer-print-meta');
  expect(meta).toHaveTextContent('Sample Customer');
  expect(meta.textContent).not.toContain('Sample Contact');
  expect(meta.textContent).not.toContain('555-0100');
});

it('已作废单据打作废水印；手机上给出打印 / 分享提示', async () => {
  setMobile(true);
  answer = (call: ApiCall) =>
    call.method === 'GET' && call.path === 'doc-print/quotation/q1'
      ? quotationData({ voided: true })
      : new Response(null, { status: 404 });
  await renderQuotation(
    '/doc-print/quotation/q1',
    snapshot(permission('docPrintQuotation', ['print'])),
  );
  await screen.findByTestId('customer-print-page', {}, WAIT);
  expect(screen.getByTestId('customer-print-watermark')).toHaveTextContent(
    C.watermark,
  );
  expect(screen.getByTestId('customer-print-mobile-hint')).toHaveTextContent(
    C.mobileHint,
  );
});

it('G16：客户打印页的备注不再指向不存在的附件', async () => {
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'doc-print/sales-order/o1')
      return salesOrderData({ remark: '请按合同交付。' });
    return new Response(null, { status: 404 });
  };
  await renderSalesOrder(
    '/doc-print/sales-order/o1',
    snapshot(permission('docPrintSalesOrder', ['print'])),
  );
  const page = await screen.findByTestId('customer-print-page', {}, WAIT);
  expect(page).toHaveTextContent('请按合同交付。');
  expect(page.textContent ?? '').not.toContain('见附件');
  expect(page.textContent ?? '').not.toContain('报价明细.pdf');
});

it('销售订单打印视图联查物料名称 / 规格 / 单位，只画三项合计', async () => {
  answer = (call: ApiCall) => {
    if (call.method === 'GET' && call.path === 'doc-print/sales-order/o1')
      return salesOrderData();
    return new Response(null, { status: 404 });
  };
  await renderSalesOrder(
    '/doc-print/sales-order/o1',
    snapshot(permission('docPrintSalesOrder', ['print'])),
  );
  await screen.findByTestId('customer-print-page', {}, WAIT);
  expect(screen.getByTestId('customer-print-title')).toHaveTextContent(
    'Sales order',
  );
  const table = screen.getByTestId('customer-print-lines');
  expect(table).toHaveTextContent('Sample Steel Sheet');
  expect(table).toHaveTextContent('1.5mm');
  expect(table).toHaveTextContent('KG');
  const totals = screen.getByTestId('customer-print-totals');
  expect(totals).toHaveTextContent('¥565.00');
  expect(totals).toHaveTextContent('¥500.00');
  expect(totals).toHaveTextContent('¥65.00');
  expect(totals.textContent).not.toContain('Discount');
  expect(totals.textContent).not.toContain('Amount payable');
});

it('没有 docPrintSalesOrder.print 时销售订单打印视图 403 且不取数', async () => {
  await renderSalesOrder(
    '/doc-print/sales-order/o1',
    snapshot(permission('docPrintQuotation', ['print'])),
  );
  await screen.findByTestId('doc-print-denied', {}, WAIT);
  expect(dataCalls('doc-print/')).toHaveLength(0);
});
