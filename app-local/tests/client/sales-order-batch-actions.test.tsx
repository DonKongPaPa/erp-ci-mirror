import { apiClientToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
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
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-SAL-017：销售订单列表勾选多行后的批量下游动作。
 * 真实应用 hook 与路由容器，只把 HTTP 换成夹具；单据号、客户名一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view']),
    { resource: { type: 'page', id: 'salesOrders' }, actions: [{ action: 'access' }] },
  ],
};
// 只有出库写权限：只能看到「批量出库」，合并动作不能露出来。
const shipOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view', 'createIssue']),
    grant('inventory', ['warehouseView']),
    { resource: { type: 'page', id: 'salesOrders' }, actions: [{ action: 'access' }] },
  ],
};

const copy = { salesOrders: enUS.salesOrders };
// 行为断言用固定英文标签，免得实现里漏了词条时测试红在 TypeError 上。
const LABELS = {
  selectOrder: (name: string) => `Select ${name}`,
  selected: (count: number) => `${count} orders selected`,
  issue: 'Batch issue',
  invoice: 'Merge invoice',
  receipt: 'Merge receipt',
  warehouse: 'Warehouse',
  submit: 'Create',
};

const order = (id: string, orderNo: string, overrides: Record<string, unknown> = {}) => ({
  id,
  orderNo,
  orderDate: '2026-12-02',
  status: 'ordered',
  remark: '',
  submittedAt: '2026-12-02T02:00:00.000Z',
  createdAt: '2026-12-02T02:00:00.000Z',
  updatedAt: '2026-12-02T02:00:00.000Z',
  sourceSystem: null,
  sourceKey: null,
  warehouseId: null,
  contactName: null,
  contactPhone: null,
  deliveryAddress: null,
  settlementCode: null,
  projectCode: null,
  handlerUserId: null,
  totalQty: 2,
  latestDeliveryDate: null,
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU-1', name: 'Sample customer', status: 'active' },
  customerOrderNo: null,
  quotationId: null,
  currencyCode: 'CNY',
  receiptStatus: 'none',
  invoiceStatus: 'none',
  taxIncludedTotal: 100,
  payableTotal: 100,
  paidAmount: 0,
  invoicedAmount: 0,
  discountAmount: 0,
  taxExcludedTotal: 100,
  taxTotal: 0,
  receivedAmount: 0,
  itemSummary: [
    { code: 'ITEM-1', name: 'Sample item', spec: null, unitCode: 'PCS' },
  ],
  ...overrides,
});

const firstNo = 'XS-20261202-0001';
const secondNo = 'XS-20261202-0002';
const first = order('so1', firstNo);
const second = order('so2', secondNo);
const page = (...items: Record<string, unknown>[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/sales-orders' element={<SalesOrdersPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: { ...enUS, ...copy } },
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

const calls = (method: string) =>
  api.mock.calls.map(([call]) => call).filter((call) => call.method === method);
const posts = () => calls('POST');
const selectOrder = (no: string) => LABELS.selectOrder(no);

async function selectTwo(): Promise<void> {
  // 先真的等到两行出现，再去点勾选框；不等待的「不存在」断言恒真。
  expect(await screen.findByText(firstNo, {}, WAIT)).toBeInTheDocument();
  expect(await screen.findByText(secondNo, {}, WAIT)).toBeInTheDocument();
  await userEvent.click(await screen.findByRole('checkbox', { name: selectOrder(firstNo) }, WAIT));
  await userEvent.click(await screen.findByRole('checkbox', { name: selectOrder(secondNo) }, WAIT));
  expect(await screen.findByText(
    LABELS.selected(2), {}, WAIT,
  )).toBeInTheDocument();
}

async function openIssueAndSubmit(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: LABELS.issue }, WAIT));
  const dialog = await screen.findByRole('dialog', {}, WAIT);
  const warehouse = await within(dialog).findByRole('combobox', { name: LABELS.warehouse }, WAIT);
  await userEvent.click(warehouse);
  await userEvent.click(await screen.findByRole('option', { name: /Sample warehouse/u }, WAIT));
  const submit = await within(dialog).findByRole('button', { name: LABELS.submit }, WAIT);
  await waitFor(() => expect(submit).toBeEnabled(), WAIT);
  await userEvent.click(submit);
  return dialog;
}

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

function withTwoOrders(): void {
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'sales-orders') return page(first, second);
    if (call.method === 'GET' && call.path === 'sales-orders/summary')
      return { pageTotal: 200, allTotal: 200, count: 2 };
    if (call.method === 'GET' && call.path.startsWith('warehouses'))
      return page({ id: 'w1', code: 'WH-1', name: 'Sample warehouse', status: 'active' });
    if (call.method === 'POST' && call.path === 'sales-orders/so1/create-issue')
      return { id: 'd1', docNo: 'CK-1', status: 'draft' };
    if (call.method === 'POST' && call.path === 'sales-orders/so2/create-issue')
      return { id: 'd2', docNo: 'CK-2', status: 'draft' };
    if (call.method === 'POST' &&
        (call.path === 'sale-invoice-records' || call.path === 'income-records'))
      return { id: 'f1', docNo: 'FP-1', status: 'draft', lines: [] };
    if (call.method === 'GET') return page();
    return notFound();
  };
}

/** 批量出库局部失败夹具：第一张成功、第二张 422。单据号一律编造，不连真库。 */
function withPartialIssueFailure(): void {
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'sales-orders') return page(first, second);
    if (call.method === 'GET' && call.path === 'sales-orders/summary')
      return { pageTotal: 200, allTotal: 200, count: 2 };
    if (call.method === 'GET' && call.path.startsWith('warehouses'))
      return page({ id: 'w1', code: 'WH-1', name: 'Sample warehouse', status: 'active' });
    if (call.method === 'POST' && call.path === 'sales-orders/so1/create-issue')
      return { id: 'd1', docNo: 'CK-1', status: 'draft' };
    if (call.method === 'POST' && call.path === 'sales-orders/so2/create-issue')
      return Response.json(
        {
          error: {
            message: 'issue failed',
            reason: 'ISSUE_FAILED',
            localizedMessage: { locale: 'en-US', message: 'Issue failed' },
          },
        },
        { status: 422 },
      );
    if (call.method === 'GET') return page();
    return notFound();
  };
}

describe('RS-SAL-017 销售订单批量下游动作', () => {
  it('勾选两行后出现批量动作，未勾选时没有', async () => {
    withTwoOrders();
    await renderAt('/sales-orders', manager);
    // 前向：两行真的出现之后才勾选，才断言「已选」与三个入口。
    await selectTwo();
    for (const label of [LABELS.issue, LABELS.invoice, LABELS.receipt]) {
      expect(await screen.findByRole('button', { name: label }, WAIT)).toBeInTheDocument();
    }
  });

  it('未勾选任何行时不出现批量动作', async () => {
    withTwoOrders();
    await renderAt('/sales-orders', manager);
    expect(await screen.findByText(firstNo, {}, WAIT)).toBeInTheDocument();
    expect(await screen.findByText(secondNo, {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByTestId('sales-order-batch-count')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: LABELS.issue })).not.toBeInTheDocument();
  });

  it('批量出库：循环既有端点，每张订单生成一张草稿出库单', async () => {
    withTwoOrders();
    await renderAt('/sales-orders', manager);
    await selectTwo();
    await userEvent.click(await screen.findByRole('button', { name: LABELS.issue }, WAIT));
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const warehouse = await within(dialog).findByRole('combobox', { name: LABELS.warehouse }, WAIT);
    await userEvent.click(warehouse);
    await userEvent.click(await screen.findByRole('option', { name: /Sample warehouse/u }, WAIT));
    const submit = await within(dialog).findByRole('button', { name: LABELS.submit }, WAIT);
    await waitFor(() => expect(submit).toBeEnabled(), WAIT);
    await userEvent.click(submit);

    await waitFor(() => {
      expect(posts().filter((call) => String(call.path).endsWith('/create-issue'))).toHaveLength(2);
    }, WAIT);
    const issues = posts().filter((call) => String(call.path).endsWith('/create-issue'));
    expect(issues.map((call) => call.path).sort()).toEqual([
      'sales-orders/so1/create-issue',
      'sales-orders/so2/create-issue',
    ]);
    // 旧系统原文没有记载批量出库合成几张；现有端点按订单出单，所以是两张草稿。
    for (const call of issues) {
      expect(call.json).toMatchObject({ warehouseId: 'w1', lines: [] });
    }
    expect(posts().some((call) => String(call.path).startsWith('batch'))).toBe(false);
  });

  it('批量动作完成后与列表一起重取页脚合计', async () => {
    withTwoOrders();
    const baseAnswer = answer;
    let total = 200;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders/summary')
        return { pageTotal: total, allTotal: total, count: 2 };
      return baseAnswer(call);
    };
    await renderAt('/sales-orders', manager);
    await selectTwo();
    await waitFor(() => {
      expect(
        calls('GET').filter((call) => call.path === 'sales-orders/summary'),
      ).toHaveLength(1);
    }, WAIT);
    const before = calls('GET').filter(
      (call) => call.path === 'sales-orders/summary',
    ).length;

    total = 300;
    await openIssueAndSubmit();
    await waitFor(() => {
      expect(
        calls('GET').filter((call) => call.path === 'sales-orders/summary')
          .length,
      ).toBeGreaterThan(before);
      const totals = screen.getByTestId('sales-order-totals');
      expect(within(totals).getByText('This page: ¥300.00')).toBeVisible();
    }, WAIT);
  });

  it('批量出库局部失败：提示 1 成功 / 1 失败，成功那张确实建了单', async () => {
    withPartialIssueFailure();
    const view = await renderAt('/sales-orders', manager);
    await selectTwo();
    const dialog = await openIssueAndSubmit();

    // 两张都发出去了：失败的那张没有挡住成功的那张（并发），busy 落定后才清。
    await waitFor(() => {
      expect(posts().filter((call) => String(call.path).endsWith('/create-issue'))).toHaveLength(2);
    }, WAIT);
    // 成功数 + 失败数进 toaster，用户知道到底建了几张单。
    await waitFor(() => {
      expect(view.toasts().some((toast) => toast.title === '1 created, 1 failed')).toBe(true);
    }, WAIT);
    const partial = view.toasts().find((toast) => toast.title === '1 created, 1 failed');
    // 失败的订单号按原顺序出现在提示里，不是被静默吞掉。
    expect(partial?.description).toContain(secondNo);
    expect(await within(dialog).findByRole('alert', {}, WAIT)).toHaveTextContent(secondNo);
    // 成功那张确实请求过，请求体带仓库与空行 —— 不连真库，只看 mock client。
    const succeeded = posts().filter((call) => call.path === 'sales-orders/so1/create-issue');
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0]?.json).toMatchObject({ warehouseId: 'w1', lines: [] });
    // 成功的那张已从勾选里撤掉：用户再点一次不会重复建草稿单。
    expect(await screen.findByText(LABELS.selected(1), {}, WAIT)).toBeVisible();
  });

  it('批量出库局部失败后：成功的那张不在选中集里，失败的那张还在', async () => {
    withPartialIssueFailure();
    const view = await renderAt('/sales-orders', manager);
    await selectTwo();
    const dialog = await openIssueAndSubmit();

    // 成功 + 失败都落定：两张 POST 都已发出，toast 给出成功数。
    await waitFor(() => {
      expect(posts().filter((call) => String(call.path).endsWith('/create-issue'))).toHaveLength(2);
    }, WAIT);
    await waitFor(() => {
      expect(view.toasts().some((toast) => toast.title === '1 created, 1 failed')).toBe(true);
    }, WAIT);
    // 已选数从 2 降到 1：只留下失败那张，用户可重试它。
    expect(await screen.findByText(LABELS.selected(1), {}, WAIT)).toBeVisible();
    // 关掉对话框后逐个核对勾选状态：成功的不勾、失败的仍勾。
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(cancel).toBeEnabled(), WAIT);
    await userEvent.click(cancel);
    expect(await screen.findByRole('checkbox', { name: selectOrder(firstNo) }, WAIT))
      .not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: selectOrder(secondNo) })).toBeChecked();
  });

  it('合并开票：一次请求生成一张单据，行带两张订单', async () => {
    withTwoOrders();
    await renderAt('/sales-orders', manager);
    await selectTwo();
    await userEvent.click(await screen.findByRole('button', { name: LABELS.invoice }, WAIT));
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const submit = await within(dialog).findByRole('button', { name: LABELS.submit }, WAIT);
    await waitFor(() => expect(submit).toBeEnabled(), WAIT);
    await userEvent.click(submit);

    await waitFor(() => {
      expect(posts().filter((call) => call.path === 'sale-invoice-records')).toHaveLength(1);
    }, WAIT);
    const created = posts().filter((call) => call.path === 'sale-invoice-records');
    expect(created).toHaveLength(1);
    expect(created[0]?.json).toMatchObject({
      bindMode: 'sales_order',
      lines: [
        { salesOrderId: 'so1', amount: 100 },
        { salesOrderId: 'so2', amount: 100 },
      ],
    });
    expect(String(created[0]?.json?.invoiceDate)).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(posts().filter((call) => String(call.path).endsWith('/create-issue'))).toHaveLength(0);
  });

  it('合并收款：一次请求生成一张单据', async () => {
    withTwoOrders();
    await renderAt('/sales-orders', manager);
    await selectTwo();
    await userEvent.click(await screen.findByRole('button', { name: LABELS.receipt }, WAIT));
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const submit = await within(dialog).findByRole('button', { name: LABELS.submit }, WAIT);
    await waitFor(() => expect(submit).toBeEnabled(), WAIT);
    await userEvent.click(submit);

    await waitFor(() => {
      expect(posts().filter((call) => call.path === 'income-records')).toHaveLength(1);
    }, WAIT);
    const created = posts().filter((call) => call.path === 'income-records');
    expect(created).toHaveLength(1);
    expect(created[0]?.json).toMatchObject({
      bindMode: 'sales_order',
      lines: [
        { salesOrderId: 'so1', amount: 100 },
        { salesOrderId: 'so2', amount: 100 },
      ],
    });
  });

  it('反向：只读会话看不到勾选框与批量动作', async () => {
    withTwoOrders();
    await renderAt('/sales-orders', viewOnly);
    expect(await screen.findByText(firstNo, {}, WAIT)).toBeInTheDocument();
    expect(await screen.findByText(secondNo, {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: selectOrder(firstNo) })).not.toBeInTheDocument();
    expect(screen.queryByTestId('sales-order-batch-count')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: LABELS.issue })).not.toBeInTheDocument();
  });

  it('反向：只有出库写权限只看到批量出库', async () => {
    withTwoOrders();
    await renderAt('/sales-orders', shipOnly);
    await selectTwo();
    expect(await screen.findByRole('button', { name: LABELS.issue }, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: LABELS.invoice })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: LABELS.receipt })).not.toBeInTheDocument();
  });
});
