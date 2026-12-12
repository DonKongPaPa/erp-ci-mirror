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
import { screen, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ExpenseDetailPage from '../../client/pages/expenses/detail/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-FIN-005：支出明细的上游金额列与表尾合计。
 * 真实 hook 与路由容器，HTTP 用夹具；金额一律编造，且各行互不相同以挡住真空断言。
 */
const T = 15_000;
const WAIT = { timeout: T };
const at = '2026-12-04T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });

const record = {
  id: 'exp-upstream-1',
  docNo: 'EXP-20261204-0001',
  expenseDate: '2026-12-04',
  status: 'draft',
  expenseTypeCode: null,
  expenseTypeLabel: null,
  fundAccountCode: null,
  fundAccountLabel: null,
  payeeName: 'Sample Vendor',
  supplier: { id: 's1', code: 'SU1', name: 'Sample Vendor' },
  payeeAccountNo: null,
  payeeBankName: null,
  payeeBankCode: null,
  bindMode: 'purchase_order',
  handler: null,
  projectCode: null,
  projectLabel: null,
  remark: '',
  // 两行支出金额之和；任何单行的金额都不等于它。
  totalAmount: '50.50',
  confirmedAt: null,
  voidedAt: null,
  createdAt: at,
  updatedAt: at,
  lines: [
    {
      id: 'line-a', recordId: 'exp-upstream-1', purchaseOrderId: 'po-a',
      orderNo: 'CG-TEST-A', orderPayableAmount: '501.25', paidBefore: '123.45',
      requestAmount: '88.25', requestPaidAmount: '30.50',
      sourceRequestDocNo: 'QK-TEST-9', amount: '42.00', note: null,
    },
    {
      id: 'line-b', recordId: 'exp-upstream-1', purchaseOrderId: 'po-b',
      orderNo: 'CG-TEST-B', orderPayableAmount: '777.75', paidBefore: '11.10',
      requestAmount: '99.90', requestPaidAmount: '5.05',
      sourceRequestDocNo: 'QK-TEST-10', amount: '8.50', note: null,
    },
  ],
  files: [],
};

const permissions: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'expenses' }, actions: ['view'] },
  ],
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : call.method === 'GET' && call.path === 'expenses/exp-upstream-1'
      ? record
      : notFound());
const getSession = vi.fn(async () => ({ data: null }));

async function renderDetail(): Promise<void> {
  await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/expenses/:expenseId' element={<ExpenseDetailPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/expenses/exp-upstream-1',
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
});

describe('RS-FIN-005 支出明细', () => {
  it('显示优惠后、已支出、请款、请款已付四列，逐行的值互不相同', async () => {
    await renderDetail();
    // 先等到明细表真的挂上 DOM，再在表内断言（不用同步查一下就算）。
    const payableHeader = await screen.findByRole(
      'columnheader', { name: 'Order payable amount' }, WAIT,
    );
    const table = payableHeader.closest('table');
    expect(table).not.toBeNull();
    const scope = within(table as HTMLElement);

    for (const name of [
      'Upstream order', 'Paid before', 'Request amount',
      'Request paid amount', 'Expense amount',
    ]) {
      expect(scope.getByRole('columnheader', { name })).toBeVisible();
    }

    // 八个上游金额互不相同：整段列渲染删掉或全部取死值都会红。
    for (const value of [
      '¥501.25', '¥123.45', '¥88.25', '¥30.50',
      '¥777.75', '¥11.10', '¥99.90', '¥5.05',
    ]) {
      expect(scope.getByText(value)).toBeVisible();
    }
    expect(scope.queryByText('¥999.99')).toBeNull();
  });

  it('填了支出金额后表尾显示总金额，取两行之和而不是单行的数', async () => {
    await renderDetail();
    const payableHeader = await screen.findByRole(
      'columnheader', { name: 'Order payable amount' }, WAIT,
    );
    const table = payableHeader.closest('table');
    expect(table).not.toBeNull();
    const scope = within(table as HTMLElement);

    // 合计行必须与列对齐：标签在左侧合并单元格，金额落在金额列。
    const totalLabel = await scope.findByText('Total amount', {}, WAIT);
    const totalRow = totalLabel.closest('tr');
    expect(totalRow).not.toBeNull();
    expect(within(totalRow as HTMLElement).getByText('¥50.50')).toBeVisible();

    // 合计不是抄某一行：两行的支出金额都不等于它。
    expect(scope.getByText('¥42.00')).toBeVisible();
    expect(scope.getByText('¥8.50')).toBeVisible();
    expect(within(totalRow as HTMLElement).queryByText('¥42.00')).toBeNull();
  });
});
