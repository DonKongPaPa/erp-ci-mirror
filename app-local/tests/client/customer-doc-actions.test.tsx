import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { apiClientToken, toasterToken } from '@nocobase/app-client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { formatCustomerPrintText } from '../../client/pages/doc-print/customer-model.js';
import QuotationDetailPage from '../../client/pages/quotations/detail/index.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** R-132 详情入口与复制单据文字：按动作显隐、手机上也有、内容干净、成功提示。 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-12-22T08:00:00.000Z';

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const pageOf = (items: readonly unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const CUSTOMER = {
  id: 'c1',
  code: 'CU001',
  name: 'Sample Customer',
  status: 'active',
};
const ITEM = {
  id: 'i1',
  code: 'M1',
  name: 'Sample Material',
  spec: '1.5mm',
  itemType: 'material',
  categoryCode: null,
  unitCode: 'PCS',
  status: 'active',
};
const PERSON = { userId: 'u1', name: 'Sample Salesperson' };

const quotationOf = () => ({
  id: 'r1',
  docNo: 'QT-20261222-0001',
  quoteDate: '2026-12-22',
  validUntil: '2027-01-21',
  status: 'confirmed',
  expired: false,
  warehouse: null,
  customer: { id: CUSTOMER.id, code: CUSTOMER.code, name: CUSTOMER.name },
  contactName: 'Sample Contact',
  contactPhone: '555-0100',
  deliveryAddress: 'Sample Address',
  projectCode: null,
  projectLabel: null,
  settlementCode: null,
  settlementLabel: null,
  customerOrderNo: null,
  remark: 'Sample remark',
  handler: PERSON,
  discountAmount: 0,
  totalQty: 10,
  taxIncludedTotal: 1130,
  taxExcludedTotal: 1000,
  taxTotal: 130,
  payableTotal: 1130,
  convertedOrderId: null,
  createdAt: NOW,
  updatedAt: NOW,
  lines: [
    {
      id: 'l1',
      quotationId: 'r1',
      itemId: ITEM.id,
      pendingItemName: null,
      qty: 10,
      price: 113,
      deliveryDate: '2026-12-30',
      taxRate: 13,
      taxExcludedPrice: 100,
      taxExcludedAmount: 1000,
      taxAmount: 130,
      taxIncludedAmount: 1130,
      note: null,
      item: {
        id: ITEM.id,
        code: ITEM.code,
        name: ITEM.name,
        spec: ITEM.spec,
        unitCode: ITEM.unitCode,
      },
    },
  ],
  files: [],
});

const orderOf = () => ({
  id: 'o1',
  orderNo: 'XS-20261222-0001',
  status: 'ordered',
  orderDate: '2026-12-22',
  remark: 'Sample remark',
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  customerId: CUSTOMER.id,
  customer: CUSTOMER,
  payableTotal: 565,
  receivedAmount: 0,
  invoicedAmount: 0,
  lines: [
    {
      id: 'l1',
      itemId: ITEM.id,
      qty: 5,
      shippedQty: 0,
      remainingQty: 5,
      price: 113,
      taxRate: 13,
      deliveryDate: '2026-12-31',
    },
  ],
});

const quotationPrint = {
  docType: 'quotation',
  company: {
    name: 'Sample Company',
    address: 'Sample Address',
    phone: '555-0100',
    bankName: 'Sample Bank',
    accountNo: 'ACC-0001',
  },
  docNo: 'QT-20261222-0001',
  docDate: '2026-12-22',
  validUntil: '2027-01-21',
  customerName: CUSTOMER.name,
  contactName: 'Sample Contact',
  contactPhone: '555-0100',
  deliveryAddress: 'Sample Address',
  lines: [
    {
      seq: 1,
      itemName: ITEM.name,
      spec: ITEM.spec,
      unit: 'KG',
      qty: 10,
      price: 113,
      deliveryDate: '2026-12-30',
    },
  ],
  totals: {
    taxIncludedTotal: 1130,
    taxExcludedTotal: 1000,
    taxTotal: 130,
    discountAmount: 0,
    payableTotal: 1130,
  },
  remark: 'Sample remark',
  handlerName: PERSON.name,
  voided: false,
};
const salesOrderPrint = {
  docType: 'sales_order',
  company: quotationPrint.company,
  docNo: 'XS-20261222-0001',
  docDate: '2026-12-22',
  customerName: CUSTOMER.name,
  contactName: 'Sample Contact',
  contactPhone: '555-0100',
  deliveryAddress: 'Sample Address',
  lines: [
    {
      seq: 1,
      itemName: ITEM.name,
      spec: ITEM.spec,
      unit: 'KG',
      qty: 5,
      price: 113,
      deliveryDate: '2026-12-31',
    },
  ],
  totals: { taxIncludedTotal: 565, taxExcludedTotal: 500, taxTotal: 65 },
  remark: 'Sample remark',
  handlerName: PERSON.name,
  voided: false,
};

const salesLike: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('quotations', ['view']),
    grant('salesOrders', ['view', 'viewPrice']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('docPrintQuotation', ['print']),
    grant('docPrintSalesOrder', ['print']),
  ],
};
const warehouseLike: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('quotations', ['view']),
    grant('salesOrders', ['view', 'viewPrice']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('docPrintSalesIssue', ['print']),
    grant('docPrintInternalIssue', ['print']),
  ],
};
const planningLike: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('quotations', ['view']),
    grant('salesOrders', ['view', 'viewPrice']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
  ],
};

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
const toaster = {
  show: vi.fn(),
  close: vi.fn(),
};
const writeText = vi.fn(async () => undefined);

const defaultAnswer = (call: ApiCall): unknown => {
  if (call.path === 'quotations/r1') return quotationOf();
  if (call.path === 'sales-orders/o1') return orderOf();
  if (call.path === 'doc-print/quotation/r1') return quotationPrint;
  if (call.path === 'doc-print/sales-order/o1') return salesOrderPrint;
  if (call.path === 'items' || call.path.startsWith('items'))
    return pageOf([ITEM]);
  if (call.path.startsWith('warehouses')) return pageOf([]);
  if (call.path.startsWith('units')) return pageOf([]);
  if (call.path.startsWith('item-categories')) return pageOf([]);
  if (call.path.startsWith('person-options')) return pageOf([]);
  if (call.path.startsWith('biz-dict')) return pageOf([]);
  return new Response(null, { status: 404 });
};

async function renderAt(
  route: '/quotations/r1' | '/sales-orders/o1',
  grants: AuthorizationSnapshot,
) {
  permissions = grants;
  return await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/quotations/:quotationId'
          element={<QuotationDetailPage />}
        />
        <Route
          path='/sales-orders/:salesOrderId'
          element={<SalesOrderDetailPage />}
        />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.instance(toasterToken, toaster);
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const copyButton = () =>
  screen.queryByRole('button', { name: enUS.docPrint.customer.copy });
const printLink = () =>
  screen.queryByRole('button', { name: enUS.docPrint.print });

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  toaster.show.mockClear();
  writeText.mockClear();
  answer = defaultAnswer;
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
});

const keepClipboard = (): void => {
  // userEvent.setup 会把 navigator.clipboard 换成它自己的 stub；复制测试用回本用例的 spy。
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it('销售有打印与复制入口；仓管与计划看不到；手机上入口仍在', async () => {
  await renderAt('/quotations/r1', salesLike);
  expect(
    await screen.findByText('QT-20261222-0001', {}, WAIT),
  ).toBeInTheDocument();
  const print = await screen.findByRole(
    'button',
    { name: enUS.docPrint.print },
    WAIT,
  );
  expect(print).toHaveAttribute('href', '/doc-print/quotation/r1');
  expect(copyButton()).toBeVisible();
  cleanup();

  await renderAt('/sales-orders/o1', salesLike);
  expect(
    await screen.findByText('XS-20261222-0001', {}, WAIT),
  ).toBeInTheDocument();
  const orderPrint = await screen.findByRole(
    'button',
    { name: enUS.docPrint.print },
    WAIT,
  );
  expect(orderPrint).toHaveAttribute('href', '/doc-print/sales-order/o1');
  expect(copyButton()).toBeVisible();
});

it('仓管与计划（无新打印动作）在两张详情都看不到入口', async () => {
  for (const grants of [warehouseLike, planningLike]) {
    await renderAt('/quotations/r1', grants);
    expect(
      await screen.findByText('QT-20261222-0001', {}, WAIT),
    ).toBeInTheDocument();
    expect(printLink()).toBeNull();
    expect(copyButton()).toBeNull();
    cleanup();
    await renderAt('/sales-orders/o1', grants);
    expect(
      await screen.findByText('XS-20261222-0001', {}, WAIT),
    ).toBeInTheDocument();
    expect(printLink()).toBeNull();
    expect(copyButton()).toBeNull();
    cleanup();
  }
});

it('手机上报价单详情仍有打印与复制入口', async () => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  });
  await renderAt('/quotations/r1', salesLike);
  expect(
    await screen.findByText('QT-20261222-0001', {}, WAIT),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole('button', { name: enUS.docPrint.print }, WAIT),
  ).toBeVisible();
  expect(copyButton()).toBeVisible();
});

it('复制单据文字：取白名单打印数据写剪贴板，内容干净并有成功提示', async () => {
  const user = userEvent.setup({ writeToClipboard: false });
  keepClipboard();
  await renderAt('/quotations/r1', salesLike);
  expect(
    await screen.findByText('QT-20261222-0001', {}, WAIT),
  ).toBeInTheDocument();
  await user.click(copyButton()!);
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1), WAIT);
  const text = writeText.mock.calls[0]?.[0] as string;
  expect(text).toContain('QT-20261222-0001');
  expect(text).toContain('2026-12-22');
  expect(text).toContain('Sample Customer');
  expect(text).toContain('Sample Material');
  expect(text).toContain('1.5mm');
  expect(text).toContain('¥113.00');
  expect(text).toContain('¥1,130.00');
  expect(text).toContain('Sample remark');
  expect(text).not.toMatch(/stock|status|跳到主内容|NocoBoard|Navigation/u);
  expect(
    text.split('\n').some((line) => line.includes('1. Sample Material')),
  ).toBe(true);
  await waitFor(
    () =>
      expect(toaster.show).toHaveBeenCalledWith({
        type: 'success',
        title: enUS.docPrint.customer.copied,
      }),
    WAIT,
  );
});

it('销售订单复制单据文字同样干净；复制失败给出错误提示', async () => {
  const user = userEvent.setup({ writeToClipboard: false });
  keepClipboard();
  await renderAt('/sales-orders/o1', salesLike);
  expect(
    await screen.findByText('XS-20261222-0001', {}, WAIT),
  ).toBeInTheDocument();
  await user.click(copyButton()!);
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1), WAIT);
  const text = writeText.mock.calls[0]?.[0] as string;
  expect(text).toContain('XS-20261222-0001');
  expect(text).toContain(
    'Sample Material / 1.5mm / KG / 5 / ¥113.00 / 2026-12-31',
  );
  expect(text).not.toContain('Discount');
  expect(text).not.toMatch(/stock|status|cancelled|draft/u);

  writeText.mockRejectedValueOnce(new Error('denied'));
  await user.click(copyButton()!);
  await waitFor(
    () =>
      expect(toaster.show).toHaveBeenCalledWith({
        type: 'error',
        title: enUS.docPrint.customer.copyFailed,
      }),
    WAIT,
  );
});

it('G16：转出订单的详情与复制单据文字都不再指向不存在的附件', async () => {
  const user = userEvent.setup({ writeToClipboard: false });
  keepClipboard();
  const cleanRemark = '请按合同交付。';
  answer = (call) => {
    if (call.path === 'sales-orders/o1')
      return { ...orderOf(), remark: cleanRemark };
    if (call.path === 'doc-print/sales-order/o1')
      return { ...salesOrderPrint, remark: cleanRemark };
    return defaultAnswer(call);
  };
  await renderAt('/sales-orders/o1', salesLike);
  expect(
    await screen.findByText('XS-20261222-0001', {}, WAIT),
  ).toBeInTheDocument();
  expect(await screen.findByText(cleanRemark, {}, WAIT)).toBeVisible();
  const detailText = document.body.textContent ?? '';
  expect(detailText).not.toContain('见附件');
  expect(detailText).not.toContain('报价明细.pdf');

  await user.click(copyButton()!);
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1), WAIT);
  const text = writeText.mock.calls[0]?.[0] as string;
  expect(text).toContain(cleanRemark);
  expect(text).not.toContain('见附件');
  expect(text).not.toContain('报价明细.pdf');
});

it('纯文本格式化：空联系方式省略、作废带标记、明细每行一行', () => {
  const t = (key: string) => key;
  const text = formatCustomerPrintText(
    {
      ...quotationPrint,
      contactName: undefined,
      contactPhone: undefined,
      deliveryAddress: undefined,
      voided: true,
    } as typeof quotationPrint,
    t,
    'en-US',
  );
  expect(text.split('\n')[0]).toContain(
    'docPrint.title.quotation QT-20261222-0001',
  );
  expect(text.split('\n')[0]).toContain('docPrint.customer.voidedTag');
  expect(text).not.toContain('docPrint.customer.contactName');
  expect(text).not.toContain('stock');
  expect(text).not.toContain('status');
});
