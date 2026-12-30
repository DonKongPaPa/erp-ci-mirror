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
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { DocFilesClient } from '../../client/components/erp/doc-files.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-134 客户端：确认订单时的客户确认对话框、详情里的登记 / 修改 / 清除块、
 * 列表的客户确认列与筛选、手机卡片、撤回提交的入口与被拒提示。
 * 真实的应用 hook 与路由容器，只把 HTTP 换成夹具；数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-12-22T02:00:00.000Z';
const ORDER_NO = 'XS-20261222-0001';
const CUSTOMER = { id: 'c1', code: 'CU-1', name: 'Sample Customer', status: 'active' };
const ITEM = {
  id: 'i1', code: 'M1', name: 'Sample Material', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active',
};
const copy = {
  salesOrders: enUS.salesOrders,
  orderDocs: enUS.orderDocs,
  erp: enUS.erp,
};
const keys = copy.salesOrders.customerConfirm;

const pageOf = (...items: unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

const orderOf = (overrides: Record<string, unknown> = {}) => ({
  id: 'o1',
  orderNo: ORDER_NO,
  status: 'draft',
  orderDate: '2026-12-22',
  remark: '',
  submittedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  customerId: CUSTOMER.id,
  customer: CUSTOMER,
  customerOrderNo: null,
  quotationId: null,
  currencyCode: 'CNY',
  payableTotal: 120,
  receivedAmount: 0,
  invoicedAmount: 0,
  customerConfirmedAt: null,
  customerConfirmMethod: null,
  customerConfirmNote: null,
  customerConfirmedById: null,
  customerConfirmedBy: null,
  withdrawable: false,
  files: [],
  lines: [{
    id: 'l1', itemId: ITEM.id, qty: 2, price: 60, taxRate: 13,
    shippedQty: 0, remainingQty: 2, deliveryDate: null, note: null,
    unitRelation: null, baseQty: null, auxUnit: null,
  }],
  ...overrides,
});

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const writer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view', 'viewPrice', 'submit']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
  ],
};
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view', 'viewPrice']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
  ],
};

let permissions: AuthorizationSnapshot;
let currentOrders: Record<string, unknown>[];
let extraAnswer: (call: ApiCall) => unknown;
let calls: ApiCall[];
const api = vi.fn((call: ApiCall) => {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.method === 'GET' && call.path === 'sales-orders') return pageOf(...currentOrders);
  if (call.method === 'GET' && call.path === 'sales-orders/summary') {
    return { pageTotal: 0, allTotal: 0, count: currentOrders.length };
  }
  const detail = currentOrders.find((row) => call.path === `sales-orders/${String(row.id)}`);
  if (call.method === 'GET' && detail !== undefined) return detail;
  const extra = extraAnswer(call);
  if (extra !== undefined) return extra;
  if (call.method === 'GET' && call.path === 'items') return pageOf([ITEM]);
  if (call.method === 'GET') return pageOf();
  return new Response(null, { status: 404 });
});
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, grants: AuthorizationSnapshot = writer) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/sales-orders' element={<SalesOrdersPage />} />
        <Route path='/sales-orders/:salesOrderId' element={<SalesOrderDetailPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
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

function chooseFile(input: HTMLElement, file: File): void {
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  fireEvent.change(input);
}

function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

const callsOf = (method: string, path: string): ApiCall[] =>
  calls.filter((call) => call.method === method && call.path === path);

let uploads: { name: string; category: string | undefined }[];
let restoreUpload: () => void;

beforeEach(() => {
  calls = [];
  uploads = [];
  currentOrders = [orderOf()];
  extraAnswer = () => undefined;
  api.mockClear();
  getSession.mockClear();
  const spy = vi.spyOn(DocFilesClient.prototype, 'upload').mockImplementation(
    async (file: File, category?: string) => {
      uploads.push({ name: file.name, category });
      return {
        id: `f-${uploads.length}`,
        name: file.name,
        contentType: file.type || 'image/png',
        size: file.size,
        category: category ?? null,
      };
    },
  );
  restoreUpload = () => spy.mockRestore();
});

afterEach(() => {
  restoreUpload();
  vi.unstubAllGlobals();
});

describe('R-134 确认订单的客户确认对话框', () => {
  it('点确认先弹框：选方式、改时间、填说明、挂截图后提交带完整 customerConfirmation', async () => {
    const user = userEvent.setup();
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: copy.salesOrders.actions.submit }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(
      within(dialog).getByText(keys.submitTitle.replace('{{name}}', ORDER_NO)),
    ).toBeVisible();
    expect(within(dialog).getByText(keys.submitDescription)).toBeVisible();
    expect(within(dialog).getByText(keys.submitDescription)).toHaveTextContent(
      /cannot be edited/u,
    );
    expect(within(dialog).getByText(keys.submitDescription)).toHaveTextContent(
      /withdraw/u,
    );
    // 点确认先弹框，还没发提交请求。
    expect(callsOf('POST', 'sales-orders/o1/submit')).toHaveLength(0);

    await user.click(within(dialog).getByRole('combobox', { name: keys.method }));
    await user.click(
      await screen.findByRole('option', { name: keys.methods.wechat }, WAIT),
    );
    const dateInput = await within(dialog).findByTestId('customer-confirm-date', {}, WAIT);
    await user.clear(dateInput);
    await user.type(dateInput, '2026-12-20');
    const timeInput = await within(dialog).findByTestId('customer-confirm-time', {}, WAIT);
    await user.clear(timeInput);
    await user.type(timeInput, '09:15');
    await user.type(
      within(dialog).getByTestId('customer-confirm-note'),
      'Customer agreed on WeChat',
    );
    chooseFile(
      await within(dialog).findByTestId('attachment-file-input', {}, WAIT),
      new File(['png'], 'wechat.png', { type: 'image/png' }),
    );
    expect(await within(dialog).findByAltText('wechat.png', {}, WAIT)).toBeVisible();
    expect(uploads).toEqual([{ name: 'wechat.png', category: 'customer_confirmation' }]);

    const submit = within(dialog).getByTestId('customer-confirm-submit');
    await waitFor(() => expect(submit).toBeEnabled(), WAIT);
    await user.click(submit);
    await waitFor(() => {
      expect(callsOf('POST', 'sales-orders/o1/submit')).toHaveLength(1);
    }, WAIT);
    const submitCall = callsOf('POST', 'sales-orders/o1/submit')[0]!;
    expect(submitCall.json).toEqual({
      customerConfirmation: {
        method: 'wechat',
        confirmedAt: new Date(2026, 11, 20, 9, 15, 0, 0).toISOString(),
        note: 'Customer agreed on WeChat',
        fileIds: ['f-1'],
      },
    });
  });

  it('R-134：确认订单对话框点取消不发提交请求', async () => {
    const user = userEvent.setup();
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: copy.salesOrders.actions.submit }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(within(dialog).getByText(keys.submitDescription)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: keys.cancel }));
    await waitFor(
      () => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(callsOf('POST', 'sales-orders/o1/submit')).toHaveLength(0);
  });

  it('选「还没确认，先提交」：不带 customerConfirmation 也能提交', async () => {
    const user = userEvent.setup();
    currentOrders = [orderOf()];
    extraAnswer = (call) => {
      if (call.method === 'POST' && call.path === 'sales-orders/o1/submit') {
        currentOrders = [orderOf({ status: 'ordered', submittedAt: NOW })];
        return currentOrders[0];
      }
      return undefined;
    };
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: copy.salesOrders.actions.submit }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.click(within(dialog).getByRole('combobox', { name: keys.method }));
    await user.click(await screen.findByRole('option', { name: keys.notConfirmed }, WAIT));
    expect(await within(dialog).findByText(keys.notConfirmedHint, {}, WAIT)).toBeVisible();
    await user.click(within(dialog).getByTestId('customer-confirm-submit'));
    await waitFor(() => {
      expect(callsOf('POST', 'sales-orders/o1/submit')).toHaveLength(1);
    }, WAIT);
    expect(callsOf('POST', 'sales-orders/o1/submit')[0]!.json).toBeUndefined();
  });

  it('方式必选：不选就点确认只在框里报必填，不发请求', async () => {
    const user = userEvent.setup();
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: copy.salesOrders.actions.submit }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.click(within(dialog).getByTestId('customer-confirm-submit'));
    expect(await within(dialog).findByText(keys.methodRequired, {}, WAIT)).toBeVisible();
    expect(callsOf('POST', 'sales-orders/o1/submit')).toHaveLength(0);
  });
});

describe('R-134 详情的客户确认块', () => {
  it('已登记时显示方式词条、时间、登记人与凭据；块内只列客户确认类别的附件，通用附件带标签', async () => {
    currentOrders = [orderOf({
      status: 'ordered',
      submittedAt: NOW,
      withdrawable: true,
      customerConfirmedAt: NOW,
      customerConfirmMethod: 'wechat',
      customerConfirmNote: 'Confirmed on WeChat',
      customerConfirmedById: 'u1',
      customerConfirmedBy: { userId: 'u1', name: 'Sample Sales' },
      files: [
        {
          id: 'f-confirm', name: 'wechat.png', contentType: 'image/png',
          size: 3, category: 'customer_confirmation',
        },
        {
          id: 'f-generic', name: 'contract.pdf', contentType: 'application/pdf',
          size: 3, category: null,
        },
      ],
    })];
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    const section = await screen.findByTestId('customer-confirm-section', {}, WAIT);
    expect(within(section).getByText(keys.confirmed)).toBeVisible();
    expect(within(section).getByText(keys.methods.wechat)).toBeVisible();
    expect(within(section).queryByText('wechat')).toBeNull();
    expect(within(section).getByText('Sample Sales')).toBeVisible();
    expect(within(section).getByText('Confirmed on WeChat')).toBeVisible();
    expect(within(section).getByAltText('wechat.png')).toBeVisible();
    expect(within(section).queryByText('contract.pdf')).toBeNull();
    // 通用附件面板照常列出全部附件，对带类别的文件显示「客户确认」标签。
    expect(screen.getByText('contract.pdf')).toBeVisible();
    expect(
      screen.getAllByText(copy.erp.docFiles.categories.customerConfirmation).length,
    ).toBeGreaterThan(0);
  });

  it('未登记显示「未登记」，登记客户确认保存后发 POST customer-confirmation', async () => {
    const user = userEvent.setup();
    currentOrders = [orderOf()];
    extraAnswer = (call) => {
      if (call.method === 'POST' && call.path === 'sales-orders/o1/customer-confirmation') {
        return orderOf({
          customerConfirmedAt: NOW,
          customerConfirmMethod: 'phone',
          customerConfirmedById: 'u1',
          customerConfirmedBy: { userId: 'u1', name: 'Sample Sales' },
        });
      }
      return undefined;
    };
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    const section = await screen.findByTestId('customer-confirm-section', {}, WAIT);
    expect(within(section).getByText(keys.unregistered)).toBeVisible();
    await user.click(
      await within(section).findByRole('button', { name: keys.register }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(within(dialog).getByText(keys.registerTitle)).toBeVisible();
    await user.click(within(dialog).getByRole('combobox', { name: keys.method }));
    await user.click(await screen.findByRole('option', { name: keys.methods.phone }, WAIT));
    await user.click(within(dialog).getByTestId('customer-confirm-submit'));
    await waitFor(() => {
      expect(callsOf('POST', 'sales-orders/o1/customer-confirmation')).toHaveLength(1);
    }, WAIT);
    const body = callsOf('POST', 'sales-orders/o1/customer-confirmation')[0]!.json as Record<
      string, unknown
    >;
    expect(body).toMatchObject({ method: 'phone', note: null, fileIds: [] });
    expect(typeof body.confirmedAt).toBe('string');
  });

  it('清除必须带原因：空原因禁用确认，填原因后发 DELETE 带 reason', async () => {
    const user = userEvent.setup();
    currentOrders = [orderOf({
      status: 'ordered',
      submittedAt: NOW,
      customerConfirmedAt: NOW,
      customerConfirmMethod: 'wechat',
      customerConfirmedById: 'u1',
      customerConfirmedBy: { userId: 'u1', name: 'Sample Sales' },
    })];
    extraAnswer = (call) => {
      if (call.method === 'DELETE' && call.path === 'sales-orders/o1/customer-confirmation') {
        return orderOf({ status: 'ordered', submittedAt: NOW });
      }
      return undefined;
    };
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    const section = await screen.findByTestId('customer-confirm-section', {}, WAIT);
    await user.click(
      await within(section).findByRole('button', { name: keys.clear }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(within(dialog).getByText(keys.clearTitle)).toBeVisible();
    const confirm = within(dialog).getByTestId('customer-confirm-clear-submit');
    expect(confirm).toBeDisabled();
    await user.type(
      within(dialog).getByTestId('customer-confirm-clear-reason'),
      'Recorded the wrong method',
    );
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => {
      expect(callsOf('DELETE', 'sales-orders/o1/customer-confirmation')).toHaveLength(1);
    }, WAIT);
    expect(
      callsOf('DELETE', 'sales-orders/o1/customer-confirmation')[0]!.json,
    ).toEqual({ reason: 'Recorded the wrong method' });
  });

  it('R-146：清除客户确认同步连点两次只发一次 DELETE，第二击已置忙', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const user = userEvent.setup();
    currentOrders = [orderOf({
      status: 'ordered',
      submittedAt: NOW,
      customerConfirmedAt: NOW,
      customerConfirmMethod: 'wechat',
      customerConfirmedById: 'u1',
      customerConfirmedBy: { userId: 'u1', name: 'Sample Sales' },
    })];
    extraAnswer = (call) => {
      if (call.method === 'DELETE' && call.path === 'sales-orders/o1/customer-confirmation') {
        return gate.then(() => orderOf({ status: 'ordered', submittedAt: NOW }));
      }
      return undefined;
    };
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    const section = await screen.findByTestId('customer-confirm-section', {}, WAIT);
    await user.click(
      await within(section).findByRole('button', { name: keys.clear }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const confirm = within(dialog).getByTestId('customer-confirm-clear-submit');
    await user.type(
      within(dialog).getByTestId('customer-confirm-clear-reason'),
      'Recorded the wrong method',
    );
    expect(confirm).toBeEnabled();
    await act(async () => {
      confirm.click();
      expect(
        confirm.disabled || confirm.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      confirm.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      callsOf('DELETE', 'sales-orders/o1/customer-confirmation'),
    ).toHaveLength(1);
    await act(async () => {
      release();
    });
    await waitFor(
      () => expect(
        callsOf('DELETE', 'sales-orders/o1/customer-confirmation'),
      ).toHaveLength(1),
      WAIT,
    );
  });
});

describe('R-134 撤回提交的入口与提示', () => {
  it('已提交且满足条件时有入口；确认框写明后果，带原因发出撤回请求', async () => {
    const user = userEvent.setup();
    currentOrders = [orderOf({
      status: 'ordered', submittedAt: NOW, withdrawable: true,
    })];
    extraAnswer = (call) => {
      if (call.method === 'POST' && call.path === 'sales-orders/o1/withdraw-submit') {
        return Response.json({
          error: {
            message: 'raw',
            reason: 'ORDER_WITHDRAW_BLOCKED',
            localizedMessage: {
              locale: 'en-US',
              message: 'Cannot withdraw: sales return XT-20261222-0001 references this order',
            },
          },
        }, { status: 422 });
      }
      return undefined;
    };
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: keys.withdraw }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(within(dialog).getByText(keys.withdrawNote)).toBeVisible();
    const confirm = within(dialog).getByTestId('void-reason-confirm');
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByTestId('void-reason-input'), 'Wrong quantity');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => {
      expect(callsOf('POST', 'sales-orders/o1/withdraw-submit')).toHaveLength(1);
    }, WAIT);
    expect(callsOf('POST', 'sales-orders/o1/withdraw-submit')[0]!.json)
      .toEqual({ reason: 'Wrong quantity' });
    // 被拒时提示留在框里，写清挡着的单号。
    expect(await within(dialog).findByText(/XT-20261222-0001/u, {}, WAIT)).toBeVisible();
    expect(screen.getByRole('dialog')).toBeVisible();
  });

  it('入口不出现：草稿', async () => {
    currentOrders = [orderOf({ status: 'draft' })];
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: keys.withdraw })).toBeNull();
  });

  it('入口不出现：被评审或下游挡住（withdrawable=false）', async () => {
    currentOrders = [orderOf({
      status: 'ordered', submittedAt: NOW, withdrawable: false,
    })];
    await renderAt('/sales-orders/o1', writer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: keys.withdraw })).toBeNull();
  });

  it('入口不出现：没有 submit 权限', async () => {
    currentOrders = [orderOf({
      status: 'ordered', submittedAt: NOW, withdrawable: true,
    })];
    await renderAt('/sales-orders/o1', viewer);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: keys.withdraw })).toBeNull();
  });
});

describe('R-134 列表的客户确认列、筛选与手机卡片', () => {
  it('列表列显示已确认 / 未登记，筛选写进查询串', async () => {
    const user = userEvent.setup();
    currentOrders = [
      orderOf({ id: 'o1', orderNo: 'XS-20261222-0001', customerConfirmedAt: NOW }),
      orderOf({ id: 'o2', orderNo: 'XS-20261222-0002', customerConfirmedAt: null }),
    ];
    await renderAt('/sales-orders', viewer);
    expect(await screen.findByText('XS-20261222-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByText('XS-20261222-0002')).toBeVisible();
    expect(screen.getByRole('columnheader', {
      name: copy.salesOrders.fields.customerConfirmation,
    })).toBeVisible();
    expect(screen.getByText(keys.confirmed)).toBeVisible();
    expect(screen.getByText(keys.unregistered)).toBeVisible();

    await user.click(await screen.findByRole('button', { name: /filter/i }, WAIT));
    const filter = await screen.findByRole('combobox', {
      name: copy.salesOrders.filters.customerConfirmed,
    }, WAIT);
    await user.click(filter);
    await user.click(await screen.findByRole('option', { name: keys.confirmed }, WAIT));
    await waitFor(() => {
      const last = callsOf('GET', 'sales-orders').at(-1);
      expect(last?.query).toMatchObject({ customerConfirmed: 'yes', page: '1' });
    }, WAIT);
  });

  it('手机卡片带「客户确认」列名与未登记状态', async () => {
    viewport(375);
    currentOrders = [orderOf({ customerConfirmedAt: null })];
    await renderAt('/sales-orders', viewer);
    const title = await screen.findByRole('link', { name: ORDER_NO }, WAIT);
    const card = title.closest('li')!;
    expect(within(card).getByText(copy.salesOrders.fields.customerConfirmation)).toBeVisible();
    expect(within(card).getByText(keys.unregistered)).toBeVisible();
  });
});
