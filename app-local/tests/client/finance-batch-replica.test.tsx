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
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import DocNewPage from '../../client/pages/income-records/new.js';
import ExpenseDetailPage from '../../client/pages/expenses/detail/index.js';
import ExpensesPage from '../../client/pages/expenses/index.js';
import ExpenseNewPage from '../../client/pages/expenses/new.js';
import RequestNewPage from '../../client/pages/finance-requests/new.js';
import InvoiceReceiptNewPage from '../../client/pages/invoice-receipts/new.js';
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
    grant('invoiceReceipts', ['view', 'create', 'update', 'confirm', 'void']),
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
const secondSupplier = {
  id: 's2', code: 'SU2', name: 'Second Vendor',
  payeeAccountNo: 'ACC-2', payeeBankName: 'Second Bank', payeeBankCode: 'BANK-2',
};
const payableOrder = {
  id: 'po1', orderNo: 'CG-20261127-0001', orderDate: '2026-11-27',
  status: 'ordered', payableTotal: 500, paidAmount: 100, invoicedAmount: 0,
  unpaidAmount: 400, supplier,
};
const saleOrder = {
  id: 'so1', orderNo: 'XS-20261128-0001', orderDate: '2026-11-28', status: 'ordered',
  customerId: 'c1', payableTotal: 800, receivedAmount: 100, invoicedAmount: 50,
  customer: { id: 'c1', code: 'CU1', name: 'Sample Customer' },
};
const DOC_ID = 'f1';
const DOC_NO = 'EXP-20261213-0001';
const savedExpense = (overrides: Record<string, unknown> = {}) => ({
  id: DOC_ID,
  docNo: DOC_NO,
  expenseDate: '2026-12-13',
  status: 'draft',
  expenseTypeCode: null,
  expenseTypeLabel: null,
  fundAccountCode: null,
  fundAccountLabel: null,
  payeeName: 'Sample Vendor',
  supplier,
  payeeAccountNo: 'ACC-1',
  payeeBankName: 'Sample Bank',
  payeeBankCode: 'BANK-1',
  bindMode: 'none',
  handler: null,
  projectCode: null,
  projectLabel: null,
  remark: '',
  totalAmount: 30,
  confirmedAt: null,
  voidedAt: null,
  createdAt: at,
  updatedAt: at,
  lines: [],
  files: [],
  ...overrides,
});

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
let expensesRows: unknown[] = [];
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call));
const getSession = vi.fn(async () => ({ data: null }));

const lookups = (call: ApiCall): unknown => {
  if (call.path === 'biz-dict/entries') {
    const dictType = String(call.query?.dictType ?? '');
    const entry = (code: string, name: string, sort: number) => ({
      id: `${dictType}-${code}`, dictType, code, name, rate: null,
      startDate: null, endDate: null, description: null, isDefault: sort === 0,
      sort, status: 'active', createdAt: at, updatedAt: at,
    });
    const entries: Record<string, unknown[]> = {
      expense_type: [entry('GOODS', 'Goods', 0), entry('TRAVEL', 'Travel', 1)],
      fund_account: [entry('CASH', 'Cash', 0), entry('BANK', 'Bank', 1)],
      project: [entry('P1', 'Project One', 0), entry('P2', 'Project Two', 1)],
    };
    return pageOf(entries[dictType] ?? []);
  }
  if (call.path.startsWith('person-options'))
    return pageOf([
      { userId: 'u1', name: 'Sam Finance', departmentId: null, departmentName: null },
      { userId: 'u2', name: 'Alex Finance', departmentId: null, departmentName: null },
    ]);
  if (call.path.startsWith('expenses/supplier-options'))
    return pageOf([supplier, secondSupplier]);
  if (call.path === 'purchase-orders/payable') return pageOf([payableOrder]);
  if (call.path.startsWith('payable-recons/options')) return pageOf([]);
  if (call.path.startsWith('sales-orders/receivable')) return pageOf([saleOrder]);
  if (call.path === 'reconciliation/partners')
    return pageOf([{ id: 'c1', code: 'CU1', name: 'Sample Customer' }]);
  if (call.method === 'GET' && call.path === 'expenses') return pageOf(expensesRows);
  if (call.method === 'GET' && call.path === `expenses/${DOC_ID}`)
    return savedExpense();
  return notFound();
};

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname}</span>;
}

async function renderWithRoutes(route: string, routes: ReactElement): Promise<void> {
  permissions = finance();
  await renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      {routes}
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

async function renderAt(route: string, page: ReactElement, path: string): Promise<void> {
  await renderWithRoutes(
    route,
    <Routes>
      <Route path={path} element={page} />
    </Routes>,
  );
}

/** RS-FIN-007：列表、新建、详情都是真实路由，才能守住保存后的去向。 */
async function renderExpensesAt(route: string): Promise<void> {
  await renderWithRoutes(
    route,
    <Routes>
      <Route path='/expenses' element={<ExpensesPage />}>
        <Route path='new' element={<ExpenseNewPage />} />
        <Route path=':expenseId' element={<ExpenseDetailPage />} />
      </Route>
    </Routes>,
  );
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = lookups;
  expensesRows = [];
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

  it('R-065 补记：支出新建页有收款账户/开户行/联行号三个可编辑输入', async () => {
    await renderAt('/expenses/new', <ExpenseNewPage />, '/expenses/new');
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);
    for (const name of ['Payee account', 'Payee bank', 'Bank code']) {
      const input = await screen.findByRole('textbox', { name }, WAIT);
      expect(input).not.toHaveAttribute('readonly');
      expect(input).not.toBeDisabled();
    }
  });

  it('R-065 补记：到票表单不出现收款账户/开户行/联行号', async () => {
    await renderAt('/invoice-receipts/new', <InvoiceReceiptNewPage />, '/invoice-receipts/new');
    await screen.findByRole('heading', { name: 'New invoice receipt record' }, WAIT);
    // 到票有收款方，但没有支出这三个银行录入。
    expect(await screen.findByRole('textbox', { name: 'Payee' }, WAIT)).toBeVisible();
    for (const name of ['Payee account', 'Payee bank', 'Bank code']) {
      expect(screen.queryByRole('textbox', { name })).not.toBeInTheDocument();
    }
  });

  it('R-065 补记：选供应商带出收款信息与收款方，改过的字段不被覆盖，保存请求体带实际值', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses') {
        created = call.json;
        return savedExpense();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    // 供应商详情「付款」入口的预填形态：?supplierId= 进入，绑定方式为「不绑定单据」。
    await renderAt('/expenses/new?supplierId=s1', <ExpenseNewPage />, '/expenses/new');
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    const account = await screen.findByRole('textbox', { name: 'Payee account' }, WAIT);
    const bankName = await screen.findByRole('textbox', { name: 'Payee bank' }, WAIT);
    const bankCode = await screen.findByRole('textbox', { name: 'Bank code' }, WAIT);
    const payee = await screen.findByRole('textbox', { name: 'Payee' }, WAIT);
    // 供应商选项是异步取的：先等到预填供应商的档案值被带出，再断言。
    await waitFor(() => expect(account).toHaveValue('ACC-1'), WAIT);
    expect(bankName).toHaveValue('Sample Bank');
    expect(bankCode).toHaveValue('BANK-1');
    expect(payee).toHaveValue('Sample Vendor');

    // 用户改开户行与收款方，再换成第二家供应商：改过的两项保留，其余跟随新供应商。
    await user.clear(bankName);
    await user.type(bankName, 'Hand Edited Bank');
    await user.clear(payee);
    await user.type(payee, 'Manual Payee');
    await user.click(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'SU2 Second Vendor' }, WAIT));
    await waitFor(() => expect(account).toHaveValue('ACC-2'), WAIT);
    expect(bankName).toHaveValue('Hand Edited Bank');
    expect(bankCode).toHaveValue('BANK-2');
    expect(payee).toHaveValue('Manual Payee');

    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '30');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      bindMode: 'none',
      supplierId: 's2',
      payeeName: 'Manual Payee',
      payeeAccountNo: 'ACC-2',
      payeeBankName: 'Hand Edited Bank',
      payeeBankCode: 'BANK-2',
    });
  });

  it('R-065 补记：新建页选订单带出的供应商时带出收款四列', async () => {
    const user = userEvent.setup();
    await renderAt('/expenses/new', <ExpenseNewPage />, '/expenses/new');
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    const account = await screen.findByRole('textbox', { name: 'Payee account' }, WAIT);
    const bankName = await screen.findByRole('textbox', { name: 'Payee bank' }, WAIT);
    const bankCode = await screen.findByRole('textbox', { name: 'Bank code' }, WAIT);
    const payee = await screen.findByRole('textbox', { name: 'Payee' }, WAIT);
    expect(account).toHaveValue('');
    expect(payee).toHaveValue('');

    // 采购订单的选择器会把订单供应商回填到表单供应商；按同一条规则带出四列。
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select order CG-20261127-0001' }, WAIT));
    await waitFor(() => expect(account).toHaveValue('ACC-1'), WAIT);
    expect(bankName).toHaveValue('Sample Bank');
    expect(bankCode).toHaveValue('BANK-1');
    expect(payee).toHaveValue('Sample Vendor');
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

  it('RS-FIN-007：勾选连续新建时保存后留在新建页、表单清空、不进详情', async () => {
    const created: unknown[] = [];
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses') {
        created.push(call.json);
        expensesRows = [savedExpense({ totalAmount: 30 })];
        return savedExpense({ totalAmount: 30 });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    // supplierId 预填时绑定方式默认「不绑定单据」，正好填一个总金额即可保存。
    await renderExpensesAt('/expenses/new?supplierId=s1');
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    const toggle = await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT);
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(toggle).toBeChecked();

    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '30');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created.length).toBe(1), WAIT);
    // 保存成功：停留在新建页时表单会被重置（回到默认「绑定采购订单」，明细金额为空），
    // 这个重置标记出现后才能断言地址没变；只查地址会与导航竞态。
    const lineAmount = await screen.findByRole('textbox', { name: 'Expense amount' }, WAIT);
    expect(lineAmount).toHaveValue('');
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent(/^\/expenses\/new$/),
      WAIT,
    );
    expect(await screen.findByRole('heading', { name: 'New expense record' }, WAIT)).toBeVisible();
    // 详情页没有出现：无论是加载态标题还是单据号标题都不在。
    expect(screen.queryByRole('heading', { name: 'Expense record details' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: DOC_NO })).not.toBeInTheDocument();
  });

  it('RS-FIN-007：不勾连续新建时保存后回列表，新单据出现在列表里', async () => {
    const created: unknown[] = [];
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses') {
        created.push(call.json);
        expensesRows = [savedExpense({ totalAmount: 30 })];
        return savedExpense({ totalAmount: 30 });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderExpensesAt('/expenses/new?supplierId=s1');
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);
    expect(await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT)).not.toBeChecked();

    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '30');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created.length).toBe(1), WAIT);
    // 回到列表页地址，列表里能看到刚保存的单据；不是停在详情。
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent(/^\/expenses$/),
      WAIT,
    );
    expect(await screen.findByRole('heading', { name: 'Expense records' }, WAIT)).toBeVisible();
    expect(await screen.findByText(DOC_NO, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Expense record details' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: DOC_NO })).not.toBeInTheDocument();
  });

  it('RS-FIN-007：勾选连续新建时保留日期、类型、资金账户、经办人、项目，清空供应商与明细', async () => {
    const created: unknown[] = [];
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses') {
        created.push(call.json);
        return savedExpense({ totalAmount: 30 });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderExpensesAt('/expenses/new');
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    const choose = async (label: string, option: string | RegExp): Promise<void> => {
      await user.click(await screen.findByRole('combobox', { name: label }, WAIT));
      if (label === 'Handler') {
        await user.type(
          await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
          'Alex',
        );
      }
      await user.click(await screen.findByRole('option', { name: option }, WAIT));
    };

    // 第 1 步：把设计点名保留的五项都改成非默认值，再选供应商、填明细。
    const date = await screen.findByRole('textbox', { name: 'Expense date' }, WAIT);
    await user.clear(date);
    await user.type(date, '2026-12-01');
    await choose('Expense type', 'Travel');
    await choose('Fund account', 'Bank');
    await choose('Project', 'Project Two');
    await choose('Handler', 'Alex Finance');
    await choose('Supplier', /Sample Vendor/);
    await choose('Upstream order', /CG-20261127-0001/);
    await user.type(await screen.findByRole('textbox', { name: 'Expense amount' }, WAIT), '30');

    // 第 2 步：勾选连续新建并保存。
    await user.click(await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created.length).toBe(1), WAIT);
    expect(created[0]).toMatchObject({
      expenseDate: '2026-12-01',
      expenseTypeCode: 'TRAVEL',
      fundAccountCode: 'BANK',
      handlerUserId: 'u2',
      projectCode: 'P2',
      supplierId: 's1',
      lines: [{ purchaseOrderId: 'po1', amount: 30 }],
    });

    // 第 3 步：明细金额清空是「真的重置了」的标记；以此等待保存后的稳定态。
    await waitFor(
      () => expect(screen.getByRole('textbox', { name: 'Expense amount' })).toHaveValue(''),
      WAIT,
    );
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent(/^\/expenses\/new$/),
      WAIT,
    );
    expect(await screen.findByRole('heading', { name: 'New expense record' }, WAIT)).toBeVisible();
    // 设计点名保留的五项必须还是第 1 步选的非默认值。
    expect(screen.getByRole('textbox', { name: 'Expense date' })).toHaveValue('2026-12-01');
    expect(screen.getByRole('combobox', { name: 'Expense type' })).toHaveTextContent('Travel');
    expect(screen.getByRole('combobox', { name: 'Fund account' })).toHaveTextContent('Bank');
    expect(screen.getByRole('combobox', { name: 'Handler' })).toHaveTextContent('Alex Finance');
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveTextContent('Project Two');
    // 供应商与明细金额按重置清空；详情页没有出现。
    expect(screen.getByRole('combobox', { name: 'Supplier' })).not.toHaveTextContent('Sample Vendor');
    expect(screen.getByRole('textbox', { name: 'Expense amount' })).toHaveValue('');
    expect(screen.queryByRole('heading', { name: 'Expense record details' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: DOC_NO })).not.toBeInTheDocument();
  });

  it('RS-FIN-010/011：收入新建的明细行显示只读的优惠后金额与已收入金额', async () => {
    const user = userEvent.setup();
    await renderAt('/income-records/new', <DocNewPage />, '/income-records/new');
    await screen.findByRole('heading', { name: 'New income record' }, WAIT);

    // 收入新建默认绑销售订单：用选择器选一张订单，两列只读快照应来自选择器。
    await user.click(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT));
    await user.click(await screen.findByRole('button', { name: /XS-20261128-0001/ }, WAIT));

    const payable = await screen.findByRole('textbox', { name: 'Payable after discount' }, WAIT);
    const before = await screen.findByRole('textbox', { name: 'Received before registration' }, WAIT);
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
