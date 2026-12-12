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
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import DocNewPage from '../../client/pages/income-records/new.js';
import ExpenseNewPage from '../../client/pages/expenses/new.js';
import RequestNewPage from '../../client/pages/finance-requests/new.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** RS-FIN 复刻补齐批次：真实 hook 与路由容器、HTTP 用夹具；数据一律编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const at = '2026-11-28T08:00:00.000Z';
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});
const finance = (): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    grant('expenses', ['view', 'create', 'update', 'confirm', 'void']),
    grant('incomeRecords', ['view', 'create', 'update', 'confirm']),
    grant('financeRequests', ['view', 'create', 'update']),
    grant('purchaseOrders', ['financeView']),
    grant('salesOrders', ['financeView']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
    grant('receivableRecons', ['view']),
  ],
});
const notFound = () => new Response(null, { status: 404 });
const pageOf = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });
const supplier = {
  id: 's1', code: 'SU1', name: 'Sample Vendor',
  payeeAccountNo: 'ACC-1', payeeBankName: 'Sample Bank', payeeBankCode: 'BANK-1',
};
const saleOrder = {
  id: 'so1', orderNo: 'XS-20261128-0001', orderDate: '2026-11-28', status: 'ordered',
  customerId: 'c1', payableTotal: 800, receivedAmount: 100, invoicedAmount: 50,
  customer: { id: 'c1', code: 'CU1', name: 'Sample Customer' },
};

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call));
const getSession = vi.fn(async () => ({ data: null }));

const lookups = (call: ApiCall): unknown => {
  if (call.path === 'biz-dict/entries')
    return pageOf([{ id: 'e1', dictType: 'expense_type', code: 'GOODS', name: 'Goods', rate: null, startDate: null, endDate: null, description: null, isDefault: true, sort: 0, status: 'active', createdAt: at, updatedAt: at }]);
  if (call.path.startsWith('person-options'))
    return pageOf([{ userId: 'u1', name: 'Sam Finance', departmentId: null, departmentName: null }]);
  if (call.path.startsWith('expenses/supplier-options')) return pageOf([supplier]);
  if (call.path === 'purchase-orders/payable') return pageOf([]);
  if (call.path.startsWith('payable-recons/options')) return pageOf([]);
  if (call.path.startsWith('sales-orders/receivable')) return pageOf([saleOrder]);
  if (call.path === 'reconciliation/partners')
    return pageOf([{ id: 'c1', code: 'CU1', name: 'Sample Customer' }]);
  return notFound();
};

async function renderAt(route: string, page: ReactElement, path: string): Promise<void> {
  permissions = finance();
  await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path={path} element={page} />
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
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = lookups;
});

describe('RS-FIN 复刻补齐（财务批次）', () => {
  it('RS-FIN-003：支出新建有两个只读框，系统供应商随选中的供应商变化，请款单为空', async () => {
    // 带 supplierId 预填：系统供应商框应显示这家供应商。
    await renderAt('/expenses/new?supplierId=s1', <ExpenseNewPage />, '/expenses/new');
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    const systemSupplier = await screen.findByRole('textbox', { name: 'System supplier' }, WAIT);
    const requestDoc = await screen.findByRole('textbox', { name: 'Request document no' }, WAIT);
    expect(systemSupplier).toHaveAttribute('readonly');
    expect(requestDoc).toHaveAttribute('readonly');
    expect(requestDoc).toHaveValue('');

    const supplierBox = await screen.findByRole('combobox', { name: 'Supplier' }, WAIT);
    await waitFor(() => expect(supplierBox.textContent).toContain('Sample Vendor'), WAIT);
    await waitFor(() => expect(systemSupplier).toHaveValue('Sample Vendor'), WAIT);
  });

  it('RS-FIN-004：绑定方式有第四个「绑定销售订单」，选中后按销售订单行提交', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses') {
        created = call.json;
        return new Response(null, { status: 201 });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/new', <ExpenseNewPage />, '/expenses/new');
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    const bind = await screen.findByRole('combobox', { name: 'Binding mode' }, WAIT);
    await user.click(bind);
    expect(await screen.findByRole('option', { name: 'Bind sales orders' }, WAIT)).toBeVisible();
    await user.click(screen.getByRole('option', { name: 'Bind sales orders' }));
    await waitFor(() => expect(bind.textContent).toContain('Bind sales orders'), WAIT);

    const order = await screen.findByRole('combobox', { name: 'Bind sales orders' }, WAIT);
    await user.click(order);
    await user.click(await screen.findByRole('option', { name: /XS-20261128-0001/ }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Expense amount' }, WAIT), '20');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      bindMode: 'sale_order',
      lines: [{ salesOrderId: 'so1', amount: 20 }],
    });
    expect(JSON.stringify(created)).not.toContain('paidAmount');
  });

  /**
   * 端到端复刻真端点：空 q 会被 ReceivableListQuery 的 min(1) 拒成 400。
   * 前端必须省略空 q，绑定销售订单下拉才列得出已确认订单。
   * 变异：把 saleOrderOptions 的空 q 拼接改回去 → 本条拿不到选项而红。
   */
  it('RS-FIN-004 端到端：绑定销售订单下拉列出已确认订单（空 q 不被服务端拒）', async () => {
    const receivableQueries: (string | undefined)[] = [];
    answer = (call) => {
      if (call.path.startsWith('sales-orders/receivable')) {
        // answerApi 把 URL 查询串拆进 call.query，空 q 在这里就是空串。
        const q = (call.query as { q?: string } | undefined)?.q;
        receivableQueries.push(q);
        if (q === '') {
          return new Response(JSON.stringify({ error: 'invalid q' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        return pageOf([saleOrder]);
      }
      return lookups(call);
    };

    const user = userEvent.setup();
    await renderAt('/expenses/new', <ExpenseNewPage />, '/expenses/new');
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    const bind = await screen.findByRole('combobox', { name: 'Binding mode' }, WAIT);
    await user.click(bind);
    await user.click(await screen.findByRole('option', { name: 'Bind sales orders' }, WAIT));
    await waitFor(() => expect(bind.textContent).toContain('Bind sales orders'), WAIT);

    const order = await screen.findByRole('combobox', { name: 'Bind sales orders' }, WAIT);
    await user.click(order);
    expect(
      await screen.findByRole('option', { name: /XS-20261128-0001/ }, WAIT),
    ).toBeVisible();
    expect(receivableQueries.length).toBeGreaterThan(0);
    for (const q of receivableQueries) expect(q).not.toBe('');
  });

  it('RS-FIN-007：连续新建默认不勾，勾选保存后留在新建页且保留表头默认值', async () => {
    const created: unknown[] = [];
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses') {
        created.push(call.json);
        return new Response(null, { status: 201 });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    // supplierId 预填时绑定方式默认「不绑定单据」，正好填一个总金额即可保存。
    await renderAt('/expenses/new?supplierId=s1', <ExpenseNewPage />, '/expenses/new');
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    const toggle = await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT);
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(toggle).toBeChecked();

    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '30');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created.length).toBe(1), WAIT);
    // 留在新建页（没有跳详情），且表头预填的供应商还在；再填一张能继续提交。
    expect(await screen.findByRole('heading', { name: 'New expense record' }, WAIT)).toBeVisible();
    const supplierBox = await screen.findByRole('combobox', { name: 'Supplier' }, WAIT);
    expect(supplierBox.textContent).toContain('Sample Vendor');
    await user.clear(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '45');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created.length).toBe(2), WAIT);
    expect(created[1]).toMatchObject({ bindMode: 'none', amount: 45 });
  });

  it('RS-FIN-010/011：收入新建的明细行显示只读的优惠后金额与已收入金额', async () => {
    const user = userEvent.setup();
    await renderAt('/income-records/new', <DocNewPage />, '/income-records/new');
    await screen.findByRole('heading', { name: 'New income record' }, WAIT);

    // 收入新建默认绑销售订单：用选择器选一张订单，两列只读快照应来自选择器。
    await user.click(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT));
    await user.click(await screen.findByRole('button', { name: /XS-20261128-0001/ }, WAIT));

    const payable = await screen.findByRole('textbox', { name: 'Payable after discount' }, WAIT);
    const before = await screen.findByRole('textbox', { name: 'Received before' }, WAIT);
    expect(payable).toHaveAttribute('readonly');
    expect(before).toHaveAttribute('readonly');
    expect(payable).toHaveValue('800');
    expect(before).toHaveValue('100');
  });

  it('RS-FIN-017：请款单可以加明细行，按行合计提交', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'finance-requests') {
        created = call.json;
        return new Response(null, { status: 201 });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/finance-requests/new', <RequestNewPage />, '/finance-requests/new');
    await screen.findByRole('heading', { name: 'New finance request' }, WAIT);

    const docType = await screen.findByRole('combobox', { name: 'Document type' }, WAIT);
    await user.click(docType);
    await user.click(await screen.findByRole('option', { name: 'Payment request' }, WAIT));

    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    const amounts = await screen.findAllByRole('textbox', { name: 'Line amount' }, WAIT);
    expect(amounts).toHaveLength(1);
    await user.type(amounts[0], '40');
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    const two = await screen.findAllByRole('textbox', { name: 'Line amount' }, WAIT);
    expect(two).toHaveLength(2);
    await user.type(two[1], '60');

    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      amount: 100,
      lines: [{ amount: 40 }, { amount: 60 }],
    });
  });
});
