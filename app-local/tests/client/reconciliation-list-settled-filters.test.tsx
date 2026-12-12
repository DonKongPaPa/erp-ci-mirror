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
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PayableReconsPage from '../../client/pages/payable-recons/index.js';
import ReceivableReconsPage from '../../client/pages/receivable-recons/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-FIN-013 / RS-FIN-015：两张对账单列表的两条核销线（收款/付款、开票/到票）与往来单位筛选。
 * 金额与状态各两列；对照组用「收款核销 500、开票核销 0」证明两列不读同一个字段。
 * 每个筛选都建两个不同往来单位的对照组，筛选删掉时测试必须红。数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const at = '2026-12-03T08:00:00.000Z';
const pageOf = (items: unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'r0', docNo: 'DOC-0000', reconDate: '2026-12-01',
  expectedPayDate: null, periodAmount: 1000, status: 'confirmed',
  reconStatus: 'partial', incomeStatus: 'partial', paidStatus: 'partial',
  invoiceStatus: 'unsettled', reconciledIncomeAmount: 0, reconciledPaidAmount: 0,
  reconciledInvoiceAmount: 0, customer: null, supplier: null, contactName: null,
  phone: null, invoiceTypeCode: null, handler: null, projectCode: null, remark: '',
  confirmedAt: at, voidedAt: null, createdAt: at, updatedAt: at,
  snapshotLines: [], files: [],
  ...overrides,
});

const customerA = { id: 'cA', code: 'CUA', name: 'Alpha Customer' };
const customerB = { id: 'cB', code: 'CUB', name: 'Beta Customer' };
const supplierA = { id: 'sA', code: 'SUA', name: 'Alpha Supplier' };
const supplierB = { id: 'sB', code: 'SUB', name: 'Beta Supplier' };

const receivableRows = [
  row({
    id: 'rA', docNo: 'YS-A', customer: customerA,
    reconciledIncomeAmount: 250.5, reconStatus: 'partial', incomeStatus: 'partial',
  }),
  row({
    id: 'rB', docNo: 'YS-B', customer: customerB,
    reconciledIncomeAmount: 1000, reconStatus: 'settled', incomeStatus: 'settled',
  }),
];
const payableRows = [
  row({
    id: 'pA', docNo: 'YF-A', supplier: supplierA,
    reconciledPaidAmount: 320, reconStatus: 'partial', paidStatus: 'partial',
  }),
  row({
    id: 'pB', docNo: 'YF-B', supplier: supplierB,
    reconciledPaidAmount: 900, reconStatus: 'settled', paidStatus: 'settled',
  }),
];
/** 对照组：本侧核销 500、开票核销 0；两列若读同一字段就不可能同时出现 500.00 与 0.00。 */
const receivableControl = row({
  id: 'rC', docNo: 'YS-C', customer: customerA, periodAmount: 500,
  reconciledIncomeAmount: 500, reconciledInvoiceAmount: 0,
  incomeStatus: 'settled', invoiceStatus: 'unsettled', reconStatus: 'partial',
});
const payableControl = row({
  id: 'pC', docNo: 'YF-C', supplier: supplierA, periodAmount: 500,
  // 收款字段刻意给不同值：开票列若误读它，两侧对照都会红。
  reconciledIncomeAmount: 777.77, reconciledPaidAmount: 500, reconciledInvoiceAmount: 0,
  paidStatus: 'settled', invoiceStatus: 'unsettled', reconStatus: 'partial',
});

const finance = (): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'receivableRecons' }, actions: ['view'] },
    { resource: { type: 'composite', id: 'payableRecons' }, actions: ['view'] },
  ],
});

let permissions: AuthorizationSnapshot;
let mode: 'receivable-recons' | 'payable-recons';
let rows: readonly Record<string, unknown>[];
const listCalls: ApiCall[] = [];
const api = vi.fn((call: ApiCall): unknown =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call));
let answer: (call: ApiCall) => unknown;
const getSession = vi.fn(async () => ({ data: null }));

let mounted: { unmount(): void }[] = [];
async function renderAt(route: string) {
  for (const view of mounted) view.unmount();
  mounted = [];
  listCalls.length = 0;
  permissions = finance();
  const view = await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/receivable-recons' element={<ReceivableReconsPage />} />
        <Route path='/payable-recons' element={<PayableReconsPage />} />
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

/** 按列头定位同一行的单元格：值必须落在对应字段的列里，不能只在那一行里「出现过」。 */
async function cellUnder(headerLabel: string, docNo: string): Promise<string> {
  const headers = await screen.findAllByRole('columnheader', {}, WAIT);
  const header = headers.find((one) => one.textContent?.trim() === headerLabel);
  expect(header, `列头 ${headerLabel}`).toBeDefined();
  const index = headers.indexOf(header!);
  const doc = await screen.findByText(docNo, {}, WAIT);
  const tr = doc.closest('tr');
  expect(tr).not.toBeNull();
  const cell = within(tr!).getAllByRole('cell')[index];
  expect(cell, `${docNo} 的列 ${headerLabel}`).toBeDefined();
  return cell!.textContent ?? '';
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  api.mockClear();
  mode = 'receivable-recons';
  rows = receivableRows;
  answer = (call) => {
    if (call.path === 'authorization/permissions') return { data: permissions };
    if (call.path.split('?')[0] === mode) {
      listCalls.push(call);
      // 服务端按 id 过滤：这正是 /receivable-recons?customerId= 与
      // /payable-recons?supplierId= 的契约（路由 schema 与 provider 已支持）。
      const key = mode === 'receivable-recons' ? 'customerId' : 'supplierId';
      const wanted = call.query?.[key];
      const visible = wanted === undefined || wanted === ''
        ? rows
        : rows.filter((one) => (one[key === 'customerId' ? 'customer' : 'supplier'] as {
          id: string;
        } | null)?.id === wanted);
      return pageOf([...visible]);
    }
    // 对账列表的往来单位下拉走对账专用窄端点，只要求对账单 view。
    if (call.path.startsWith('reconciliation/partners'))
      return pageOf(call.query?.kind === 'supplier' ? [supplierA, supplierB] : [customerA, customerB]);
    if (call.path.startsWith('customers/options'))
      return pageOf([customerA, customerB]);
    if (call.path.startsWith('suppliers/options'))
      return pageOf([supplierA, supplierB]);
    if (call.path.startsWith('biz-dict/entries') || call.path.startsWith('person-options'))
      return pageOf([]);
    return notFound();
  };
});

afterEach(() => {
  for (const view of mounted) view.unmount();
  mounted = [];
  vi.unstubAllGlobals();
});

describe('RS-FIN-013 / RS-FIN-015 对账单列表：两条核销线与往来单位筛选', () => {
  it('RS-FIN-013 ①② 应收列表两金额两状态列，收款 500 / 开票 0 证明读的是不同字段', async () => {
    rows = [receivableControl];
    await renderAt('/receivable-recons');
    for (const name of [
      enUS.reconciliation.reconciledIncomeAmount,
      enUS.reconciliation.incomeStatus,
      enUS.reconciliation.reconciledInvoiceAmount,
      enUS.reconciliation.invoiceStatus,
    ]) {
      expect(await screen.findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
    expect(await cellUnder(enUS.reconciliation.reconciledIncomeAmount, 'YS-C')).toBe('¥500.00');
    expect(await cellUnder(enUS.reconciliation.reconciledInvoiceAmount, 'YS-C')).toBe('¥0.00');
    expect(await cellUnder(enUS.reconciliation.incomeStatus, 'YS-C'))
      .toBe(String(enUS.reconciliation.reconStatusValues.settled));
    expect(await cellUnder(enUS.reconciliation.invoiceStatus, 'YS-C'))
      .toBe(String(enUS.reconciliation.reconStatusValues.unsettled));
  });

  it('RS-FIN-015 ①② 应付列表两金额两状态列，付款 500 / 到票 0 证明读的是不同字段', async () => {
    mode = 'payable-recons';
    rows = [payableControl];
    await renderAt('/payable-recons');
    for (const name of [
      enUS.reconciliation.reconciledPaidAmount,
      enUS.reconciliation.paidStatus,
      enUS.reconciliation.reconciledInvoiceAmount,
      enUS.reconciliation.invoiceStatus,
    ]) {
      expect(await screen.findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
    expect(await cellUnder(enUS.reconciliation.reconciledPaidAmount, 'YF-C')).toBe('¥500.00');
    expect(await cellUnder(enUS.reconciliation.reconciledInvoiceAmount, 'YF-C')).toBe('¥0.00');
    expect(await cellUnder(enUS.reconciliation.paidStatus, 'YF-C'))
      .toBe(String(enUS.reconciliation.reconStatusValues.settled));
    expect(await cellUnder(enUS.reconciliation.invoiceStatus, 'YF-C'))
      .toBe(String(enUS.reconciliation.reconStatusValues.unsettled));
  });

  it('RS-FIN-013 ③ 按客户筛选：筛 A 只回 A、筛 B 只回 B、不筛回两条', async () => {
    await renderAt('/receivable-recons');
    expect(await screen.findByText('YS-A', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('YS-B', {}, WAIT)).toBeVisible();

    await renderAt('/receivable-recons?customerId=cA');
    expect(await screen.findByText('YS-A', {}, WAIT)).toBeVisible();
    await waitFor(() => expect(screen.queryByText('YS-B')).not.toBeInTheDocument(), WAIT);
    expect(listCalls.at(-1)?.query?.customerId).toBe('cA');

    await renderAt('/receivable-recons?customerId=cB');
    expect(await screen.findByText('YS-B', {}, WAIT)).toBeVisible();
    await waitFor(() => expect(screen.queryByText('YS-A')).not.toBeInTheDocument(), WAIT);
    expect(listCalls.at(-1)?.query?.customerId).toBe('cB');
  });

  it('RS-FIN-015 ③ 按供应商筛选：筛 A 只回 A、筛 B 只回 B、不筛回两条', async () => {
    mode = 'payable-recons';
    rows = payableRows;
    await renderAt('/payable-recons');
    expect(await screen.findByText('YF-A', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('YF-B', {}, WAIT)).toBeVisible();

    await renderAt('/payable-recons?supplierId=sA');
    expect(await screen.findByText('YF-A', {}, WAIT)).toBeVisible();
    await waitFor(() => expect(screen.queryByText('YF-B')).not.toBeInTheDocument(), WAIT);
    expect(listCalls.at(-1)?.query?.supplierId).toBe('sA');

    await renderAt('/payable-recons?supplierId=sB');
    expect(await screen.findByText('YF-B', {}, WAIT)).toBeVisible();
    await waitFor(() => expect(screen.queryByText('YF-A')).not.toBeInTheDocument(), WAIT);
    expect(listCalls.at(-1)?.query?.supplierId).toBe('sB');
  });
});
