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
import ExpenseDetailPage from '../../client/pages/expenses/detail/index.js';
import ExpenseEditPage from '../../client/pages/expenses/edit.js';
import ExpensesPage from '../../client/pages/expenses/index.js';
import ExpenseNewPage from '../../client/pages/expenses/new.js';
import InvoiceReceiptDetailPage from '../../client/pages/invoice-receipts/detail/index.js';
import InvoiceReceiptEditPage from '../../client/pages/invoice-receipts/edit.js';
import InvoiceReceiptsPage from '../../client/pages/invoice-receipts/index.js';
import InvoiceReceiptNewPage from '../../client/pages/invoice-receipts/new.js';
import { today } from '../../client/pages/orders/model.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/** R-065 的财务页面：真实 hook 与路由容器，HTTP 用夹具；示例数据一律编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const at = '2026-11-28T08:00:00.000Z';
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const finance = (extra: string[] = []): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    grant('expenses', ['view', 'create', 'update', 'confirm', 'void']),
    grant('invoiceReceipts', ['view', 'create', 'update', 'confirm', 'void']),
    grant('purchaseOrders', ['financeView']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
    ...(extra.length > 0 ? [grant('expenses', extra)] : []),
  ],
});
const notFound = () => new Response(null, { status: 404 });
const pageOf = (items: unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

/** jsdom 没有布局：按查询串回答断点，手机认 max-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => vi.unstubAllGlobals());

const supplier = {
  id: 's1', code: 'SU1', name: 'Sample Vendor',
  payeeAccountNo: 'ACC-1', payeeBankName: 'Sample Bank', payeeBankCode: 'BANK-1',
};
const secondSupplier = {
  id: 's2', code: 'SU2', name: 'Second Vendor',
  payeeAccountNo: 'ACC-2', payeeBankName: 'Second Bank', payeeBankCode: 'BANK-2',
};
const payable = {
  id: 'po1', orderNo: 'CG-20261127-0001', orderDate: '2026-11-27',
  status: 'ordered', payableTotal: 500, paidAmount: 100, invoicedAmount: 0,
  unpaidAmount: 400, supplier,
};
/** 同一家供应商的第二张订单：选它后表单供应商不变，收款四列必须保持单据快照。 */
const payableSameSupplier = {
  id: 'po2', orderNo: 'CG-20261127-0002', orderDate: '2026-11-27',
  status: 'ordered', payableTotal: 300, paidAmount: 0, invoicedAmount: 0,
  unpaidAmount: 300, supplier,
};
/** 另一家供应商的订单：选它后表单供应商变了，未改过的收款四列跟随新档案。 */
const payableOtherSupplier = {
  id: 'po3', orderNo: 'CG-20261127-0003', orderDate: '2026-11-27',
  status: 'ordered', payableTotal: 200, paidAmount: 0, invoicedAmount: 0,
  unpaidAmount: 200, supplier: secondSupplier,
};
const record = (overrides: Record<string, unknown> = {}) => ({
  id: 'f1', docNo: 'EXP-20261128-0001', expenseDate: '2026-11-28',
  status: 'draft', expenseTypeCode: null, expenseTypeLabel: null,
  fundAccountCode: null, fundAccountLabel: null,
  payeeName: 'Sample Vendor', supplier, payeeAccountNo: 'ACC-1',
  payeeBankName: 'Sample Bank', payeeBankCode: 'BANK-1',
  bindMode: 'purchase_order', handler: null, projectCode: null,
  projectLabel: null, remark: '', totalAmount: 50,
  confirmedAt: null, voidedAt: null, createdAt: at, updatedAt: at,
  lines: [{
    id: 'fl1', recordId: 'f1', purchaseOrderId: 'po1',
    orderNo: payable.orderNo, orderPayableAmount: 500, paidBefore: 100,
    amount: 50, note: null,
  }],
  files: [],
  ...overrides,
});

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
/** 页面实际发出的完整请求地址（含查询串），用来钉住下拉的取数参数。 */
const requestUrls: string[] = [];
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

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/expenses' element={<ExpensesPage />}>
          <Route path='new' element={<ExpenseNewPage />} />
          <Route path=':expenseId' element={<ExpenseDetailPage />}>
            <Route path='edit' element={<ExpenseEditPage />} />
          </Route>
        </Route>
        <Route path='/invoice-receipts' element={<InvoiceReceiptsPage />}>
          <Route path='new' element={<InvoiceReceiptNewPage />} />
          <Route path=':invoiceReceiptId' element={<InvoiceReceiptDetailPage />}>
            <Route path='edit' element={<InvoiceReceiptEditPage />} />
          </Route>
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: (request: Request) => {
        const url = new URL(request.url);
        requestUrls.push(`${url.pathname}${url.search}`);
        return answerApi(api)(request);
      },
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

const lookups = (call: ApiCall): unknown => {
  if (call.path === 'biz-dict/entries')
    return pageOf([{ id: 'e1', dictType: 'expense_type', code: 'GOODS', name: 'Goods', rate: null, startDate: null, endDate: null, description: null, isDefault: true, sort: 0, status: 'active', createdAt: at, updatedAt: at }]);
  if (call.path.startsWith('person-options'))
    return pageOf([{ userId: 'u1', name: 'Sam Finance', departmentId: null, departmentName: null }]);
  if (call.path.startsWith('expenses/supplier-options')) return pageOf([supplier, secondSupplier]);
  if (call.path === 'purchase-orders/payable')
    return pageOf([payable, payableSameSupplier, payableOtherSupplier]);
  if (call.path.startsWith('payable-recons/options'))
    return pageOf([{ id: 'recon-1', docNo: 'YF-TEST-1', reconDate: '2026-11-28', periodAmount: 100, reconciledPaidAmount: 0, reconciledInvoiceAmount: 0 }]);
  return notFound();
};

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  requestUrls.length = 0;
  answer = lookups;
});

describe('R-065 finance pages', () => {
  it('creates an expense draft with a payable order line and no register flag', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses') {
        created = call.json;
        return record();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/new', finance());
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    await user.click(
      await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT),
    );
    expect(await screen.findByRole('columnheader', { name: 'Order number' }, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: 'Select order CG-20261127-0001' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Expense amount' }, WAIT),
      '50',
    );
    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      expenseDate: today(),
      bindMode: 'purchase_order',
      supplierId: 's1',
      lines: [{ purchaseOrderId: 'po1', amount: 50 }],
    });
    expect(created).not.toHaveProperty('confirm');
    // 财务读的是窄形状：请求体里不带订单明细、单价、备注、经办人。
    expect(JSON.stringify(created)).not.toContain('price');
    expect(JSON.stringify(created)).not.toContain('handler');
  });

  it('R-015 第三批: 带 supplierId 进支出新建页时预选供应商、绑定方式默认不绑定', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses') {
        created = call.json;
        return record({ bindMode: 'none', totalAmount: 88, lines: [] });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/new?supplierId=s1', finance());
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    // 预选：供应商下拉已是跳转带来的那家；绑定方式已是「不绑定单据」。
    const supplierBox = await screen.findByRole('combobox', { name: 'Supplier' }, WAIT);
    // 供应商选项在 effect 里异步取：先等到预填的标识被换成名称，再断言（不是同步查一下就算）。
    await waitFor(() => expect(supplierBox.textContent).toContain('Sample Vendor'), WAIT);
    const bindBox = screen.getByRole('combobox', { name: 'Binding mode' });
    // Radix 挂载后才把值换成词条，等它显示出来再断言。
    await waitFor(() => expect(bindBox.textContent).toContain('No document'), WAIT);

    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '88');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ bindMode: 'none', supplierId: 's1' });
  });

  it('R-065 补记：支出编辑页回显单据快照，切换供应商只更新未改字段，清空开户行提交 null', async () => {
    const snapshot = record({
      payeeName: 'Snapshot Payee',
      payeeAccountNo: 'SNAP-ACC',
      payeeBankName: 'Snapshot Bank',
      payeeBankCode: 'SNAP-BANK',
    });
    let patched: unknown;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'expenses/f1') return snapshot;
      if (call.method === 'PATCH' && call.path === 'expenses/f1') {
        patched = call.json;
        return snapshot;
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/f1/edit', finance());
    await screen.findByRole('heading', { name: 'Edit expense record' }, WAIT);

    const account = await screen.findByRole('textbox', { name: 'Payee account' }, WAIT);
    const bankName = await screen.findByRole('textbox', { name: 'Payee bank' }, WAIT);
    const bankCode = await screen.findByRole('textbox', { name: 'Bank code' }, WAIT);
    const payee = await screen.findByRole('textbox', { name: 'Payee' }, WAIT);
    // 打开时只显示单据快照，不用供应商档案现值覆盖历史值（快照与档案刻意不同）。
    expect(account).toHaveValue('SNAP-ACC');
    expect(bankName).toHaveValue('Snapshot Bank');
    expect(bankCode).toHaveValue('SNAP-BANK');
    expect(payee).toHaveValue('Snapshot Payee');
    await waitFor(
      () => expect(screen.getByRole('combobox', { name: 'Supplier' }).textContent).toContain('Sample Vendor'),
      WAIT,
    );
    expect(account).toHaveValue('SNAP-ACC');

    // 用户改收款账户后主动切换供应商：改过的保留，没改的跟随新供应商。
    await user.clear(account);
    await user.type(account, 'Hand Edited Account');
    await user.click(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'SU2 Second Vendor' }, WAIT));
    await waitFor(() => expect(bankName).toHaveValue('Second Bank'), WAIT);
    expect(account).toHaveValue('Hand Edited Account');
    expect(bankCode).toHaveValue('BANK-2');
    expect(payee).toHaveValue('Second Vendor');

    // 清空开户行后保存：三键始终进 PATCH 体，空串转 null。
    await user.clear(bankName);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(patched).toBeDefined(), WAIT);
    expect(patched).toMatchObject({
      payeeName: 'Second Vendor',
      payeeAccountNo: 'Hand Edited Account',
      payeeBankName: null,
      payeeBankCode: 'BANK-2',
    });
    for (const key of ['payeeAccountNo', 'payeeBankName', 'payeeBankCode'])
      expect(patched).toHaveProperty(key);
  });

  it('R-065 补记：编辑页选同供应商的订单不覆盖收款四列快照', async () => {
    const snapshot = record({
      payeeName: 'Snapshot Payee',
      payeeAccountNo: 'SNAP-ACC',
      payeeBankName: 'Snapshot Bank',
      payeeBankCode: 'SNAP-BANK',
    });
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'expenses/f1') return snapshot;
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/f1/edit', finance());
    await screen.findByRole('heading', { name: 'Edit expense record' }, WAIT);

    // 单据供应商是 s1；订单 po2 的供应商也是 s1。选它之后表单供应商没变，
    // 收款四列必须仍是单据快照，不能悄悄换成档案现值。
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select order CG-20261127-0002' }, WAIT));
    expect(
      await screen.findByRole('textbox', { name: 'Payee' }, WAIT),
    ).toHaveValue('Snapshot Payee');
    expect(screen.getByRole('textbox', { name: 'Payee account' })).toHaveValue('SNAP-ACC');
    expect(screen.getByRole('textbox', { name: 'Payee bank' })).toHaveValue('Snapshot Bank');
    expect(screen.getByRole('textbox', { name: 'Bank code' })).toHaveValue('SNAP-BANK');
  });

  it('R-065 补记：编辑页选不同供应商的订单只更新未改的收款四列', async () => {
    const snapshot = record({
      payeeName: 'Snapshot Payee',
      payeeAccountNo: 'SNAP-ACC',
      payeeBankName: 'Snapshot Bank',
      payeeBankCode: 'SNAP-BANK',
    });
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'expenses/f1') return snapshot;
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/f1/edit', finance());
    await screen.findByRole('heading', { name: 'Edit expense record' }, WAIT);

    const account = await screen.findByRole('textbox', { name: 'Payee account' }, WAIT);
    const bankName = screen.getByRole('textbox', { name: 'Payee bank' });
    const bankCode = screen.getByRole('textbox', { name: 'Bank code' });
    const payee = screen.getByRole('textbox', { name: 'Payee' });
    // 用户改联行号；订单 po3 的供应商是 s2，表单供应商由 s1 变成 s2。
    await user.clear(bankCode);
    await user.type(bankCode, 'Hand Edited Code');
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Select order CG-20261127-0003' }, WAIT));
    await waitFor(() => expect(account).toHaveValue('ACC-2'), WAIT);
    expect(bankName).toHaveValue('Second Bank');
    expect(payee).toHaveValue('Second Vendor');
    expect(bankCode).toHaveValue('Hand Edited Code');
  });

  it('uses the shared amount field for the finance line amount', async () => {
    await renderAt('/expenses/new', finance());
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);
    const amount = await screen.findByRole('textbox', { name: 'Expense amount' }, WAIT);
    expect(amount).toHaveAttribute('inputmode', 'decimal');
    fireEvent.change(amount, { target: { value: '-5' } });
    expect(amount).toHaveValue('5.00');
    fireEvent.change(amount, { target: { value: '1234.5' } });
    fireEvent.blur(amount);
    expect(amount).toHaveValue('1,234.50');

  });

  it('uses the application DatePicker for the document date, blocks an empty date and submits YYYY-MM-DD', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses') {
        created = call.json;
        return record();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/new', finance());
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    const dateInput = await screen.findByLabelText(/Expense date/u, {}, WAIT);
    expect(dateInput).toHaveAttribute('type', 'text');
    expect((dateInput as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/u);

    await user.click(
      await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select order CG-20261127-0001' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Expense amount' }, WAIT),
      '50',
    );

    // 清空必填日期：提示出现，且不发 POST。
    fireEvent.change(dateInput, { target: { value: '' } });
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    expect(await screen.findByText(enUS.finance.errors.dateRequired, {}, WAIT)).toBeVisible();
    expect(created).toBeUndefined();

    fireEvent.change(dateInput, { target: { value: '2026-12-15' } });
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({ expenseDate: '2026-12-15' });
  });

  it('shows the register button only with the confirm action', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'expenses/f1') return record();
      return lookups(call);
    };
    const reader: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        grant('expenses', ['view']),
        grant('purchaseOrders', ['financeView']),
      ],
    };
    await renderAt('/expenses/f1', reader);
    expect((await screen.findAllByText('EXP-20261128-0001', {}, WAIT)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Register' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Void' })).not.toBeInTheDocument();

    await renderAt('/expenses/f1', finance());
    expect(await screen.findByRole('button', { name: 'Register' }, WAIT)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Void' })).toBeVisible();
  });

  it('renders the amount column with two decimals, thousands separators and right alignment', async () => {
    answer = (call) => {
      if (call.path === 'expenses')
        return pageOf([
          record({ totalAmount: 1200 }),
          record({ id: 'f2', docNo: 'EXP-20261128-0002', totalAmount: null }),
        ]);
      return lookups(call);
    };
    await renderAt('/expenses', finance());

    // RS-FIN-001：总金额与「本币总金额」两列同值，各自右对齐、带千分位。
    const amounts = await screen.findAllByText('¥1,200.00', {}, WAIT);
    expect(amounts).toHaveLength(2);
    for (const amount of amounts) {
      expect(amount).toHaveClass('text-right');
      expect(amount).toHaveClass('tabular-nums');
    }
    const header = await screen.findByRole('columnheader', { name: 'Total amount' }, WAIT);
    expect(header.querySelector('.text-right')).not.toBeNull();
    const localHeader = await screen.findByRole('columnheader', { name: 'Local total amount' }, WAIT);
    expect(localHeader.querySelector('.text-right')).not.toBeNull();
    // 空金额留空，不能补成 0.00。
    expect(screen.queryByText('¥0.00')).toBeNull();
  });

  it('registers an invoice receipt with no binding in one step', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'invoice-receipts') {
        created = call.json;
        return record({ docNo: 'RCV-20261128-0001', invoiceDate: '2026-11-28' });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/invoice-receipts/new', finance());
    await screen.findByRole('heading', { name: 'New invoice receipt record' }, WAIT);

    await user.click(await screen.findByRole('combobox', { name: 'Binding mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'No document' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Issuer' }, WAIT), 'Sample Issuer');
    const invoiceNo = await screen.findByRole('textbox', { name: 'Invoice number' }, WAIT);
    await user.type(invoiceNo, 'INV-001');
    // 扫码件手输后要点它自己的「添加」才进表单，和原来纯文本框逐字入表不同。
    await user.click(within(invoiceNo.parentElement!).getByRole('button', { name: 'Add' }));
    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '88');
    await user.click(await screen.findByRole('button', { name: 'Save and register' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      invoiceDate: today(),
      bindMode: 'none',
      amount: 88,
      issuerName: 'Sample Issuer',
      invoiceNo: 'INV-001',
      confirm: true,
    });
  });
  it('R-146：支出「保存并登记」同步连点两次只发一次 POST', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses')
        return gate.then(() => record({ status: 'confirmed', confirmedAt: at }));
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/new', finance());
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);
    await user.click(
      await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select order CG-20261127-0001' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Expense amount' }, WAIT),
      '50',
    );
    const saveAndRegister = await screen.findByRole('button', {
      name: 'Save and register',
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
        .map(([call]) => call)
        .filter((call) => call.method === 'POST' && call.path === 'expenses');
    expect(postCalls()).toHaveLength(1);
    expect(postCalls()[0]?.json).toMatchObject({ confirm: true });
    await act(async () => release());
    await waitFor(() => expect(postCalls()).toHaveLength(1), WAIT);
  });

  it('R-146：到票「保存并登记」同步连点两次只发一次 POST', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'invoice-receipts')
        return gate.then(() =>
          record({
            docNo: 'RCV-20261128-0001',
            invoiceDate: '2026-11-28',
            status: 'confirmed',
            confirmedAt: at,
          }),
        );
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/invoice-receipts/new', finance());
    await screen.findByRole('heading', { name: 'New invoice receipt record' }, WAIT);
    await user.click(await screen.findByRole('combobox', { name: 'Binding mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'No document' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Issuer' }, WAIT), 'Sample Issuer');
    const invoiceNo = await screen.findByRole('textbox', { name: 'Invoice number' }, WAIT);
    await user.type(invoiceNo, 'INV-001');
    await user.click(within(invoiceNo.parentElement!).getByRole('button', { name: 'Add' }));
    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '88');
    const saveAndRegister = await screen.findByRole('button', {
      name: 'Save and register',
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
        .map(([call]) => call)
        .filter(
          (call) => call.method === 'POST' && call.path === 'invoice-receipts',
        );
    expect(postCalls()).toHaveLength(1);
    expect(postCalls()[0]?.json).toMatchObject({ confirm: true });
    await act(async () => release());
    await waitFor(() => expect(postCalls()).toHaveLength(1), WAIT);
  });

  it('R-146：同一任务点「保存并登记」再点「保存草稿」只发一次 POST，第二键已置忙', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'invoice-receipts')
        return gate.then(() =>
          record({
            docNo: 'RCV-20261128-0001',
            invoiceDate: '2026-11-28',
            status: 'confirmed',
            confirmedAt: at,
          }),
        );
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/invoice-receipts/new', finance());
    await screen.findByRole('heading', { name: 'New invoice receipt record' }, WAIT);
    await user.click(await screen.findByRole('combobox', { name: 'Binding mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'No document' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Issuer' }, WAIT), 'Sample Issuer');
    const invoiceNo = await screen.findByRole('textbox', { name: 'Invoice number' }, WAIT);
    await user.type(invoiceNo, 'INV-001');
    await user.click(within(invoiceNo.parentElement!).getByRole('button', { name: 'Add' }));
    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '88');
    const saveAndRegister = await screen.findByRole('button', {
      name: 'Save and register',
    }, WAIT);
    const saveDraft = await screen.findByRole('button', { name: 'Save draft' }, WAIT);
    await waitFor(() => expect(saveAndRegister).toBeEnabled(), WAIT);
    await waitFor(() => expect(saveDraft).toBeEnabled(), WAIT);
    await act(async () => {
      saveAndRegister.click();
      expect(
        saveDraft.disabled || saveDraft.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      saveDraft.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const postCalls = () =>
      api.mock.calls
        .map(([call]) => call)
        .filter(
          (call) => call.method === 'POST' && call.path === 'invoice-receipts',
        );
    expect(postCalls()).toHaveLength(1);
    expect(postCalls()[0]?.json).toMatchObject({ confirm: true });
    await act(async () => release());
    await waitFor(() => expect(postCalls()).toHaveLength(1), WAIT);
  });


  it('R-152：编辑支出草稿点「保存并登记」先 PATCH 草稿再 POST 登记，成功后提示已登记', async () => {
    const sequence: string[] = [];
    let patched: unknown;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'expenses/f1') return record();
      if (call.method === 'PATCH' && call.path === 'expenses/f1') {
        sequence.push('PATCH');
        patched = call.json;
        return record();
      }
      if (call.method === 'POST' && call.path === 'expenses/f1/confirm') {
        sequence.push('POST confirm');
        return record({ status: 'confirmed', confirmedAt: at });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    const view = await renderAt('/expenses/f1/edit', finance());
    await screen.findByRole('heading', { name: 'Edit expense record' }, WAIT);
    await user.click(
      await screen.findByRole('button', { name: 'Save and register' }, WAIT),
    );
    await waitFor(() => expect(sequence).toEqual(['PATCH', 'POST confirm']), WAIT);
    expect(patched).not.toHaveProperty('confirm');
    await waitFor(
      () => expect(view.toasts()).toContainEqual(expect.objectContaining({
        type: 'success',
        title: 'Registered expense record "EXP-20261128-0001"',
      })),
      WAIT,
    );
    expect(
      view.toasts().some((toast) =>
        String(toast.title).includes('Saved expense record'),
      ),
    ).toBe(false);
  });

  it('R-152：编辑支出草稿登记失败时提示已保存草稿与原因，不提示已登记且留在草稿页', async () => {
    const sequence: string[] = [];
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'expenses/f1') return record();
      if (call.method === 'PATCH' && call.path === 'expenses/f1') {
        sequence.push('PATCH');
        return record();
      }
      if (call.method === 'POST' && call.path === 'expenses/f1/confirm') {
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
    const view = await renderAt('/expenses/f1/edit', finance());
    await screen.findByRole('heading', { name: 'Edit expense record' }, WAIT);
    await user.click(
      await screen.findByRole('button', { name: 'Save and register' }, WAIT),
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
    expect(screen.getByTestId('location')).toHaveTextContent('/expenses/f1/edit');
  });
});

describe('finance option lookups and rule messages', () => {
  it('requests each option endpoint at its limit and names a supplier absent from the options', async () => {
    const personSizes: (string | undefined)[] = [];
    const supplierSizes: (string | undefined)[] = [];
    answer = (call) => {
      if (call.path === 'person-options') {
        personSizes.push(call.query?.pageSize as string | undefined);
        return pageOf([]);
      }
      if (call.path === 'expenses/supplier-options') {
        supplierSizes.push(call.query?.pageSize as string | undefined);
        return pageOf([]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/new', finance());
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);
    const handler = await screen.findByRole('combobox', { name: 'Handler' }, WAIT);
    await user.click(handler);
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sam',
    );
    await waitFor(() => expect(personSizes).toContain('20'), WAIT);
    expect(personSizes).not.toContain('100');
    expect(supplierSizes).toContain('100');

    await user.click(
      await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select order CG-20261127-0001' }, WAIT),
    );
    const supplier = await screen.findByRole('combobox', { name: 'Supplier' }, WAIT);
    expect(supplier.textContent).toContain('Sample Vendor');
    expect(supplier.textContent).not.toContain('s1');
  });

  it('loads the expense supplier dropdown with the exact page query and shows the supplier name', async () => {
    const supplierCalls: ApiCall[] = [];
    answer = (call) => {
      if (call.path === 'expenses/supplier-options') supplierCalls.push(call);
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/new', finance());
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    await user.click(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT));
    expect(
      await screen.findByRole('option', { name: 'SU1 Sample Vendor' }, WAIT),
    ).toBeVisible();
    expect(supplierCalls.length).toBeGreaterThan(0);
    expect(supplierCalls[0]).toMatchObject({
      method: 'GET', path: 'expenses/supplier-options', query: { q: '', pageSize: '100' },
    });
    expect(requestUrls).toEqual(expect.arrayContaining([
      expect.stringMatching(/\/expenses\/supplier-options\?q=&pageSize=100$/u),
    ]));
  });

  it('loads the invoice receipt supplier dropdown with the same query and shows the supplier name', async () => {
    const supplierCalls: ApiCall[] = [];
    answer = (call) => {
      if (call.path === 'expenses/supplier-options') supplierCalls.push(call);
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/invoice-receipts/new', finance());
    await screen.findByRole('heading', { name: 'New invoice receipt record' }, WAIT);

    await user.click(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT));
    expect(
      await screen.findByRole('option', { name: 'SU1 Sample Vendor' }, WAIT),
    ).toBeVisible();
    expect(supplierCalls.length).toBeGreaterThan(0);
    expect(supplierCalls[0]).toMatchObject({
      method: 'GET', path: 'expenses/supplier-options', query: { q: '', pageSize: '100' },
    });
    expect(requestUrls).toEqual(expect.arrayContaining([
      expect.stringMatching(/\/expenses\/supplier-options\?q=&pageSize=100$/u),
    ]));
  });

  it('shows the localized finance rule message instead of the raw reason when registering fails', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'expenses/f1') return record();
      if (call.method === 'POST' && call.path === 'expenses/f1/confirm')
        return Response.json(
          {
            error: {
              reason: 'FINANCE_PARTNER_INVALID',
              message: 'Finance rule violated: partner-invalid (s1)',
              localizedMessage: {
                locale: 'en-US',
                message: 'The supplier on the selected order is inactive.',
              },
            },
          },
          { status: 422 },
        );
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/f1', finance());
    await user.click(await screen.findByRole('button', { name: 'Register' }, WAIT));
    const dialog = await screen.findByRole('alertdialog', { name: /Register EXP-20261128-0001/u }, WAIT);
    await user.click(within(dialog).getByRole('button', { name: 'Register' }));
    expect(
      await within(dialog).findByText('The supplier on the selected order is inactive.', {}, WAIT),
    ).toBeVisible();
    expect(document.body.textContent).not.toContain('partner-invalid (s1)');
  });

  it('voids a draft expense only after a reason is typed, and sends that reason', async () => {
    let voidJson: unknown;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'expenses/f1') return record();
      if (call.method === 'POST' && call.path === 'expenses/f1/void') {
        voidJson = call.json;
        return record({ status: 'void', voidedAt: at });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/f1', finance());
    await user.click(await screen.findByRole('button', { name: 'Void' }, WAIT));
    const dialog = await screen.findByRole(
      'dialog', { name: 'Void EXP-20261128-0001?' }, WAIT,
    );
    const confirmButton = await within(dialog).findByTestId('void-reason-confirm', {}, WAIT);
    expect(confirmButton).toBeDisabled();
    const reason = await within(dialog).findByRole(
      'textbox', { name: enUS.voidReason.reasonLabel }, WAIT,
    );
    await user.type(reason, 'R080 重复单据');
    expect(confirmButton).toBeEnabled();
    await user.click(confirmButton);
    await waitFor(() => expect(voidJson).toEqual({ reason: 'R080 重复单据' }), WAIT);
  });
});

/** 临时替换扫码能力与摄像头，finally 里还原；传 undefined 表示浏览器不支持。 */
async function withScanCapability(
  code: string | undefined,
  run: () => Promise<void>,
): Promise<void> {
  const detectorBefore = (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
  const playBefore = HTMLMediaElement.prototype.play;
  const mediaBefore = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  class FakeBarcodeDetector {
    static getSupportedFormats = async (): Promise<string[]> => ['qr_code'];
    readonly detect = vi.fn(async (): Promise<Array<{ rawValue: string }>> =>
      code === undefined ? [] : [{ rawValue: code }],
    );
    constructor(_options: unknown) {}
  }
  vi.stubGlobal('BarcodeDetector', code === undefined ? undefined : FakeBarcodeDetector);
  if (code !== undefined) {
    HTMLMediaElement.prototype.play = vi.fn(async (): Promise<void> => {});
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [{ stop: vi.fn() }],
        })),
      },
    });
  }
  try {
    await run();
  } finally {
    vi.stubGlobal('BarcodeDetector', detectorBefore);
    HTMLMediaElement.prototype.play = playBefore;
    if (mediaBefore)
      Object.defineProperty(navigator, 'mediaDevices', mediaBefore);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  }
}

describe('到票发票号：扫码与手输都写进表单', () => {
  let created: unknown;

  function capture(): void {
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'invoice-receipts') {
        created = call.json;
        return record({ docNo: 'RCV-20261128-0002', invoiceDate: '2026-11-28' });
      }
      return lookups(call);
    };
  }

  async function fillHeader(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('combobox', { name: 'Binding mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'No document' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Issuer' }, WAIT), 'Sample Issuer');
    await user.type(await screen.findByRole('textbox', { name: 'Total amount' }, WAIT), '88');
  }

  it('没有 BarcodeDetector 时出现手输框；手输提交后写请求带发票号', async () => {
    capture();
    await withScanCapability(undefined, async () => {
      const user = userEvent.setup();
      await renderAt('/invoice-receipts/new', finance());
      await screen.findByRole('heading', { name: 'New invoice receipt record' }, WAIT);
      const invoiceNo = await screen.findByRole('textbox', { name: 'Invoice number' }, WAIT);
      expect(invoiceNo).toBeVisible();
      expect(screen.queryByRole('button', { name: enUS.productUnits.scan.camera })).toBeNull();

      await fillHeader(user);
      await user.type(invoiceNo, 'INV-MANUAL-2');
      await user.click(within(invoiceNo.parentElement!).getByRole('button', { name: 'Add' }));
      await user.click(await screen.findByRole('button', { name: 'Save and register' }, WAIT));

      await waitFor(() => expect(created).toBeDefined(), WAIT);
      expect((created as Record<string, unknown>).invoiceNo).toBe('INV-MANUAL-2');
    });
  });

  it('扫到码后发票号写进表单，提交体带扫到的码而不是手输占位值', async () => {
    capture();
    await withScanCapability('INV-SCANNED-2', async () => {
      const user = userEvent.setup();
      await renderAt('/invoice-receipts/new', finance());
      await screen.findByRole('heading', { name: 'New invoice receipt record' }, WAIT);
      await fillHeader(user);
      const invoiceNo = await screen.findByRole('textbox', { name: 'Invoice number' }, WAIT);
      await user.type(invoiceNo, 'PLACEHOLDER');

      await user.click(
        await screen.findByRole('button', { name: enUS.productUnits.scan.camera }, WAIT),
      );
      await waitFor(() => expect(invoiceNo).toHaveValue(''), { timeout: 10_000 });

      await user.click(await screen.findByRole('button', { name: 'Save and register' }, WAIT));
      await waitFor(() => expect(created).toBeDefined(), WAIT);
      expect((created as Record<string, unknown>).invoiceNo).toBe('INV-SCANNED-2');
    });
  }, 20_000);
});

describe('支出与到票的供应商选择器占位文字', () => {
  it('支出表单写“选供应商”，不是通用的“请选择”', async () => {
    await renderAt('/expenses/new', finance());
    const supplier = await screen.findByRole('combobox', { name: 'Supplier' }, WAIT);
    await waitFor(
      () => expect(within(supplier).getByText(enUS.erp.partyPick.supplier)).toBeVisible(),
      WAIT,
    );
    // 整节点精确匹配：「Select」是「Select supplier」的前缀，不能用包含断言。
    expect(within(supplier).queryByText(enUS.orderDocs.form.choose)).toBeNull();
  });

  it('到票表单写“选供应商”，不是通用的“请选择”', async () => {
    await renderAt('/invoice-receipts/new', finance());
    const supplier = await screen.findByRole('combobox', { name: 'Supplier' }, WAIT);
    await waitFor(
      () => expect(within(supplier).getByText(enUS.erp.partyPick.supplier)).toBeVisible(),
      WAIT,
    );
    // 整节点精确匹配：「Select」是「Select supplier」的前缀，不能用包含断言。
    expect(within(supplier).queryByText(enUS.orderDocs.form.choose)).toBeNull();
  });
});

/** 复刻补齐第 1 条：支出/到票可以改成绑定应付对账单，逐单填金额。 */
describe('复刻补齐：支出表单绑定应付对账单', () => {
  it('切换绑定方式后出现对账单下拉，提交体带 payableReconId 而不是采购订单号', async () => {
    let created: unknown;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'expenses') {
        created = call.json;
        return record();
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/new', finance());
    await screen.findByRole('heading', { name: 'New expense record' }, WAIT);

    await user.click(await screen.findByRole('combobox', { name: 'Binding mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind payable reconciliation' }, WAIT));
    const recon = await screen.findByRole('combobox', { name: /payable reconciliation/i }, WAIT);
    expect(recon).toBeVisible();
    await user.click(recon);
    await user.click(await screen.findByRole('option', { name: /YF-TEST-1/ }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Expense amount' }, WAIT), '40');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      bindMode: 'payable_recon',
      lines: [{ payableReconId: 'recon-1', amount: 40 }],
    });
    expect(JSON.stringify(created)).not.toContain('purchaseOrderId');
  });

  it('草稿编辑页可切换绑定方式，PATCH 带 bindMode 与 payableReconId', async () => {
    let patched: unknown;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'expenses/f1') return record();
      if (call.method === 'PATCH' && call.path === 'expenses/f1') {
        patched = call.json;
        return record({ bindMode: 'payable_recon' });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/f1/edit', finance());
    await screen.findByRole('heading', { name: 'Edit expense record' }, WAIT);

    await user.click(await screen.findByRole('combobox', { name: 'Binding mode' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Bind payable reconciliation' }, WAIT));
    const recon = await screen.findByRole('combobox', { name: /payable reconciliation/i }, WAIT);
    await user.click(recon);
    await user.click(await screen.findByRole('option', { name: /YF-TEST-1/ }, WAIT));
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(patched).toBeDefined(), WAIT);
    expect(patched).toMatchObject({
      bindMode: 'payable_recon',
      lines: [{ payableReconId: 'recon-1', amount: 50 }],
    });
    expect(JSON.stringify(patched)).not.toContain('purchaseOrderId');
  });
});

/** 复刻补齐第 2 条：列表四列与四个筛选项。数据一律编造。 */
describe('复刻补齐：财务列表的资金账户/经办人/项目/币种', () => {
  const replicaRecord = () => record({
    fundAccountCode: 'BANK-A', fundAccountLabel: 'Bank A',
    projectCode: 'PRJ-1', projectLabel: 'Project One',
    handler: { userId: 'u1', name: 'Sam Finance' },
    currencyCode: 'USD', remark: 'Replica note',
  });

  it('支出列表显示备注列，展开筛选后出现发起人并可筛选', async () => {
    answer = (call) => {
      if (call.path === 'expenses' || call.path.startsWith('expenses?')) return pageOf([replicaRecord()]);
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses', finance());
    for (const name of ['Fund account', 'Handler', 'Project', 'Currency', enUS.erp.fields.note]) {
      expect(await screen.findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
    await user.click(await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT));
    for (const name of ['Fund account', 'Handler', 'Project', 'Initiator']) {
      expect(await screen.findByRole('combobox', { name }, WAIT)).toBeVisible();
    }
    expect(await screen.findByRole('textbox', { name: 'Currency' }, WAIT)).toBeVisible();
    expect(await screen.findByText('Replica note', {}, WAIT)).toBeVisible();

    await user.click(await screen.findByRole('combobox', { name: 'Initiator' }, WAIT));
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sam',
    );
    await user.click(await screen.findByRole('option', { name: 'Sam Finance' }, WAIT));
    await waitFor(
      () => expect(requestUrls.some((url) => url.includes('initiatorUserId=u1'))).toBe(true),
      WAIT,
    );
  });

  it('到票列表也显示经办人、项目、币种与备注列', async () => {
    answer = (call) => {
      if (call.path === 'invoice-receipts' || call.path.startsWith('invoice-receipts?'))
        return pageOf([replicaRecord()]);
      return lookups(call);
    };
    await renderAt('/invoice-receipts', finance());
    for (const name of ['Handler', 'Project', 'Currency', enUS.erp.fields.note]) {
      expect(await screen.findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
  });

  it('手机卡片：单号 + 状态 + 收款方与金额，其余列不上卡', async () => {
    viewport(375);
    answer = (call) => {
      if (call.path === 'expenses' || call.path.startsWith('expenses?'))
        return pageOf([record({
          expenseDate: '2026-11-20',
          remark: 'Hidden remark',
          fundAccountCode: 'BANK-A',
          fundAccountLabel: 'Hidden fund account',
          handler: { userId: 'u1', name: 'Sam Finance' },
          projectCode: 'PRJ-1',
          projectLabel: 'Hidden project',
          currencyCode: 'USD',
          totalAmount: 1200,
        })]);
      return lookups(call);
    };
    await renderAt('/expenses', finance());

    // 先等到真实记录（不是骨架卡），再做卡片断言。
    const title = await screen.findByRole(
      'link',
      { name: 'EXP-20261128-0001' },
      WAIT,
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const card = title.closest('li')!;
    expect(title).toHaveAttribute('href', '/expenses/f1');
    expect(within(card).getByText('Draft')).toBeVisible();
    expect(within(card).getByText('Payee')).toBeVisible();
    expect(within(card).getByText('Sample Vendor')).toBeVisible();
    expect(within(card).getByText('Total amount')).toBeVisible();
    expect(within(card).getByText('¥1,200.00')).toBeVisible();
    expect(within(card).getAllByRole('term')).toHaveLength(2);
    expect(within(card).getByRole('button', {
      name: 'Actions for EXP-20261128-0001',
    })).toBeVisible();
    // 规则 43：不重复所有列 —— 日期、类型、资金账户、经办人、项目、币种与备注留在表格与详情。
    for (const hidden of [
      'Expense date',
      '2026-11-20',
      'Expense type',
      'Fund account',
      'Hidden fund account',
      'Handler',
      'Sam Finance',
      'Project',
      'Hidden project',
      'Currency',
      'USD',
      'Hidden remark',
      'Supplier',
    ]) {
      expect(within(card).queryByText(hidden)).toBeNull();
    }
  });
});

/** RS-FIN-008：到票列表的「开票方」「发票号码」两列；开票方读 issuerName，不是 payeeName。 */
describe('RS-FIN-008：到票记录列表的开票方与发票号码', () => {
  const invoiceRecord = () => record({
    id: 'r1', docNo: 'RCV-20261128-0001', invoiceDate: '2026-11-28',
    expenseDate: undefined,
    invoiceTypeCode: null, invoiceTypeLabel: null,
    issuerName: 'Fictional Issuer Co', invoiceNo: 'INV-FICTIONAL-001',
    payeeName: 'Wrong Payee Name', supplier: { ...supplier, name: 'Fictional Supplier' },
    handler: null, projectLabel: null, currencyCode: null,
    remark: '', totalAmount: 80,
  });

  it('到票列表显示开票方与发票号码两列，值取自 issuerName / invoiceNo', async () => {
    answer = (call) => {
      if (call.path === 'invoice-receipts' || call.path.startsWith('invoice-receipts?'))
        return pageOf([invoiceRecord()]);
      return lookups(call);
    };
    await renderAt('/invoice-receipts', finance());

    expect(await screen.findByRole('columnheader', { name: 'Issuer' }, WAIT)).toBeVisible();
    expect(await screen.findByRole('columnheader', { name: 'Invoice number' }, WAIT)).toBeVisible();
    // 先等到真实记录行（不是骨架），再断言单元格值。
    const link = await screen.findByRole('link', { name: 'RCV-20261128-0001' }, WAIT);
    const row = link.closest('tr')!;
    expect(within(row).getByText('Fictional Issuer Co')).toBeVisible();
    expect(within(row).getByText('INV-FICTIONAL-001')).toBeVisible();
    // payeeName 只是供应商列的回退，不得冒充开票方。
    expect(within(row).queryByText('Wrong Payee Name')).toBeNull();
  });

  it('支出记录列表不显示开票方与发票号码列', async () => {
    answer = (call) => {
      if (call.path === 'expenses' || call.path.startsWith('expenses?'))
        return pageOf([record()]);
      return lookups(call);
    };
    await renderAt('/expenses', finance());
    expect(await screen.findByRole('columnheader', { name: 'Expense number' }, WAIT)).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: 'Issuer' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Invoice number' })).toBeNull();
  });
});

/** B3-F02 / B1-F06：财务单据提示按单据类型区分，弹窗筛选不触发主表单校验。 */
describe('财务表单小修（B3-F02 / B1-F06）', () => {
  it('B3-F02：支出与到票表单各自提示未付 / 未到票金额', async () => {
    const expenseView = await renderAt('/expenses/new', finance());
    expect(await screen.findByText(enUS.finance.linesHintExpense, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(enUS.finance.linesHintInvoiceReceipt)).not.toBeInTheDocument();
    expenseView.unmount();

    await renderAt('/invoice-receipts/new', finance());
    expect(await screen.findByText(enUS.finance.linesHintInvoiceReceipt, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(enUS.finance.linesHintExpense)).not.toBeInTheDocument();
  });

  it('条目 11：支出预填销售订单时不把 UUID 显示在选择器上', async () => {
    const uuid = '3f21c7a8-4e6b-4f9d-8b2e-1a7c5d9e0f12';
    await renderAt(`/expenses/new?salesOrderId=${uuid}&customerId=c1`, finance());
    await screen.findByRole('heading', { name: enUS.expenses.newTitle }, WAIT);
    expect(
      await screen.findByRole('combobox', { name: enUS.finance.bindSalesOrder }, WAIT),
    ).toBeVisible();
    expect(document.body.textContent ?? '').not.toContain(uuid);
  });

  it('B1-F06：支出表单的采购订单弹窗点「筛选」不触发主表单校验', async () => {
    const calls: ApiCall[] = [];
    answer = (call) => {
      if (call.path === 'purchase-orders/payable') {
        calls.push(call);
        return pageOf([payable]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/expenses/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT), 'CG');
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(calls.some((call) => call.query?.q === 'CG')).toBe(true), WAIT);
    expect(screen.queryByText(enUS.finance.errors.orderRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.finance.errors.amountRequired)).not.toBeInTheDocument();
  });
});

describe('R-150：采购订单选单弹窗点「筛选」不提交外层表单', () => {
  const payableCalls = (q: string) =>
    api.mock.calls.some(
      ([call]) =>
        call.method === 'GET' &&
        call.path === 'purchase-orders/payable' &&
        call.query?.q === q,
    );
  const writes = (path: string) =>
    api.mock.calls.filter(
      ([call]) => call.method === 'POST' && call.path === path,
    );

  it('支出新建空表单：点「筛选」不触发外层校验，也不保存', async () => {
    const user = userEvent.setup();
    await renderAt('/expenses/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT), 'CG');
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(payableCalls('CG')).toBe(true), WAIT);
    expect(screen.queryByText(enUS.finance.errors.orderRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.finance.errors.amountRequired)).not.toBeInTheDocument();
    expect(writes('expenses')).toEqual([]);
  });

  it('支出新建已填：点「筛选」不提交外层表单，已填内容不丢', async () => {
    const user = userEvent.setup();
    await renderAt('/expenses/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select order CG-20261127-0001' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Expense amount' }, WAIT),
      '50',
    );
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT), 'CG');
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(payableCalls('CG')).toBe(true), WAIT);
    expect(screen.queryByText(enUS.finance.errors.orderRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.finance.errors.amountRequired)).not.toBeInTheDocument();
    expect(writes('expenses')).toEqual([]);
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(
      await screen.findByRole('textbox', { name: 'Expense amount' }, WAIT),
    ).toHaveValue('50.00');
    expect(await screen.findByText(/CG-20261127-0001/u, {}, WAIT)).toBeVisible();
  });

  it('到票新建空表单与已填：点「筛选」都不提交外层表单', async () => {
    const user = userEvent.setup();
    await renderAt('/invoice-receipts/new', finance());
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT), 'CG');
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(() => expect(payableCalls('CG')).toBe(true), WAIT);
    expect(writes('invoice-receipts')).toEqual([]);
    expect(screen.queryByText(enUS.finance.errors.orderRequired)).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.finance.errors.amountRequired)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Close' }));

    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select order CG-20261127-0001' }, WAIT),
    );
    const amount = await screen.findByRole('textbox', {
      name: enUS.finance.invoiceAmount,
    }, WAIT);
    await user.type(amount, '50');
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT), 'CG');
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.filter(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'purchase-orders/payable' &&
              call.query?.q === 'CG',
          ).length,
        ).toBeGreaterThan(1),
      WAIT,
    );
    expect(writes('invoice-receipts')).toEqual([]);
    expect(screen.queryByText(enUS.finance.errors.orderRequired)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(
      await screen.findByRole('textbox', { name: enUS.finance.invoiceAmount }, WAIT),
    ).toHaveValue('50.00');
    expect(await screen.findByText(/CG-20261127-0001/u, {}, WAIT)).toBeVisible();
  });
});
