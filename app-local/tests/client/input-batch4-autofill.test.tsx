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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import IncomeRecordDetailPage from '../../client/pages/income-records/detail/index.js';
import IncomeRecordEditPage from '../../client/pages/income-records/edit.js';
import IncomeRecordsPage from '../../client/pages/income-records/index.js';
import IncomeRecordNewPage from '../../client/pages/income-records/new.js';
import QuotationNewPage from '../../client/pages/quotations/new.js';
import QuotationsPage from '../../client/pages/quotations/index.js';
import SalesOrderNewPage from '../../client/pages/sales-orders/new.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 输入方式修复第四批：选往来单位后带出联系人/电话/交货地址、上游单据显示单号。
 * 真实应用 hook 与路由，只有 HTTP 换成夹具；数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const notFound = () => new Response(null, { status: 404 });
const pageOf = (...items: unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});

const PARTNER_A = { id: 'p1', code: 'SU1', name: 'Vendor A', status: 'active' };
const PARTNER_B = { id: 'p2', code: 'SU2', name: 'Vendor B', status: 'active' };
const DETAIL_A = {
  id: 'p1', contactName: 'Contact A', phone: '111-AAAA', address: 'Address A',
  contacts: [], addresses: [],
};
const DETAIL_B = {
  id: 'p2', contactName: 'Contact B', phone: '222-BBBB', address: 'Address B',
  contacts: [], addresses: [],
};
/** 新详情端点把实体信息、联系人与交货地址分开放；旧夹具的扁平值映射过去。 */
const partyDetail = (flat: typeof DETAIL_A) => ({
  id: flat.id,
  code: 'CU1',
  name: 'Vendor A',
  entity: {
    id: 'e1', name: 'Vendor A', entityType: 'company',
    unifiedCreditCode: null, registeredAddress: flat.address,
    phone: flat.phone, email: null,
  },
  group: null, salesperson: null, note: null,
  contacts: [{ id: 'c1', name: flat.contactName, title: null, phone: flat.phone, email: null, isPrimary: true }],
  // 销售订单的交付地址按 R-120 从客户交货地址里取默认项，不再取 registeredAddress。
  addresses: [{ id: `a-${flat.id}`, address: flat.address, isDefault: true, status: 'active' }],
  createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z',
});
const ITEM = {
  id: 'i1', code: 'M1', name: 'Item One', spec: null, itemType: 'material',
  categoryCode: null, unitCode: 'KG', status: 'active',
};
const UUID_ORDER = '3f2a7c10-0e29-4b18-9a3d-0d1c5f8b6e42';
const ORDER_NO = 'XS-20261129-0009';
const upstreamOrder = {
  id: UUID_ORDER, orderNo: ORDER_NO, orderDate: '2026-11-29', status: 'ordered',
  customerId: 'p1', customer: { id: 'p1', code: 'SU1', name: 'Vendor A' },
};

const orderWriter: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view', 'create', 'update']),
    grant('customers', ['view']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};
const quotationWriter: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('quotations', ['view', 'create', 'update']),
    grant('customers', ['view']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};
const finance: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('incomeRecords', ['view', 'create', 'update', 'confirm']),
    grant('salesOrders', ['view', 'financeView']),
    grant('receivableRecons', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : handlers[`${call.method} ${call.path}`]?.(call) ?? notFound(),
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
        <Route path='/sales-orders' element={<SalesOrdersPage />}>
          <Route path='new' element={<SalesOrderNewPage />} />
        </Route>
        <Route path='/quotations' element={<QuotationsPage />}>
          <Route path='new' element={<QuotationNewPage />} />
        </Route>
        <Route path='/income-records' element={<IncomeRecordsPage />}>
          <Route path='new' element={<IncomeRecordNewPage />} />
          <Route path=':incomeRecordId' element={<IncomeRecordDetailPage />}>
            <Route path='edit' element={<IncomeRecordEditPage />} />
          </Route>
        </Route>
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
  mounted.push(view);
  return view;
}

const calls = (method: string, path: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

/**
 * 会增长的字段（往来单位、明细物料）在 R-120 之后是「按钮 + 模态选择器」：
 * 点字段按钮（可访问名是字段标签 Customer / Supplier / Item, line N）→ 在弹窗里
 * 点行 → 选定。报价单的客户仍是内联下拉，走 combobox。
 */
async function pickFromDialog(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  option: string,
): Promise<void> {
  const itemLine = /^Item, line \d+$/u.test(name);
  if (!itemLine || screen.queryByRole('dialog') === null) {
    await user.click(await screen.findByRole('button', { name }, WAIT));
  }
  const dialog = await screen.findByRole('dialog', {}, WAIT);
  // 行分两列显示「编码」「名称」；先试整串，再试去掉编码的名称。
  const candidates = [option];
  const space = option.indexOf(' ');
  if (space > 0) candidates.push(option.slice(space + 1));
  const row = candidates
    .map((text) => within(dialog).queryByText(text))
    .find((found) => found !== null);
  expect(row).not.toBeNull();
  await user.click(row as HTMLElement);
  const pick = await within(dialog).findByRole(
    'button',
    { name: enUS.erp.partyPick.pick },
    WAIT,
  );
  await waitFor(() => expect(pick).toBeEnabled(), WAIT);
  await user.click(pick);
}

/** 内联下拉：报价单的客户等小字典仍用 combobox。 */
async function chooseInline(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  option: string,
): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
}

const fieldValue = async (
  name: string,
): Promise<HTMLInputElement | HTMLTextAreaElement> =>
  (await screen.findByRole('textbox', { name }, WAIT)) as
    | HTMLInputElement
    | HTMLTextAreaElement;

function baseHandlers(): Record<string, (call: ApiCall) => unknown> {
  return {
    'GET customers/options': () => pageOf(PARTNER_A, PARTNER_B),
    'GET suppliers/options': () => pageOf(PARTNER_A, PARTNER_B),
    'GET reconciliation/partners': () => pageOf(PARTNER_A),
    'GET customers/p1': () => partyDetail(DETAIL_A),
    'GET customers/p2': () => partyDetail(DETAIL_B),
    'GET items': () => pageOf(ITEM),
    // 明细物料的模态选择器读窄端点；行里显示单位。
    'GET items/options': () => pageOf({ ...ITEM, unit: ITEM.unitCode }),
    'GET warehouses': () => pageOf([]),
    'GET biz-dict/entries': () => pageOf([]),
    'GET person-options': () => pageOf([]),
    'GET sales-orders/receivable': () => pageOf(upstreamOrder),
    'GET receivable-recons/options': () => pageOf([]),
  };
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  api.mockClear();
  getSession.mockClear();
  handlers = baseHandlers();
});

afterEach(() => {
  for (const view of mounted) view.unmount();
  mounted = [];
  vi.unstubAllGlobals();
});

async function fillOneOrderLine(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
  await pickFromDialog(user, 'Item, line 1', `${ITEM.code} ${ITEM.name}`);
  await user.type(
    await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    '10',
  );
}

describe('input batch 4: partner autofill on order and quotation forms', () => {
  it('fills empty contact/phone/address from the partner detail and submits those values', async () => {
    const user = userEvent.setup();
    let created: unknown;
    handlers = {
      ...handlers,
      'POST sales-orders': (call) => {
        created = call.json;
        return { ...upstreamOrder, id: 'o9', orderNo: 'XS-NEW', status: 'draft' };
      },
      'GET sales-orders/o9': () => ({
        ...upstreamOrder, id: 'o9', orderNo: 'XS-NEW', status: 'draft', lines: [],
      }),
    };
    await renderAt('/sales-orders/new', orderWriter);

    await pickFromDialog(user, 'Customer', `${PARTNER_A.code} ${PARTNER_A.name}`);
    await waitFor(async () => {
      expect((await fieldValue('Contact')).value).toBe(DETAIL_A.contactName);
    }, WAIT);
    expect((await fieldValue('Phone')).value).toBe(DETAIL_A.phone);
    expect((await fieldValue('Delivery address')).value).toBe(DETAIL_A.address);
    await fillOneOrderLine(user);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      customerId: PARTNER_A.id,
      contactName: DETAIL_A.contactName,
      contactPhone: DETAIL_A.phone,
      deliveryAddress: DETAIL_A.address,
    });
    expect(calls('GET', 'customers/p1').length).toBeGreaterThan(0);
  });

  it('keeps user-typed values and only replaces previously autofilled values when the partner changes', async () => {
    const user = userEvent.setup();
    await renderAt('/sales-orders/new', orderWriter);

    await pickFromDialog(user, 'Customer', `${PARTNER_A.code} ${PARTNER_A.name}`);
    await waitFor(async () => {
      expect((await fieldValue('Contact')).value).toBe(DETAIL_A.contactName);
    }, WAIT);
    await user.clear(await screen.findByRole('textbox', { name: 'Contact' }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Contact' }, WAIT),
      'Typed by user',
    );
    await pickFromDialog(user, 'Customer', `${PARTNER_B.code} ${PARTNER_B.name}`);

    await waitFor(async () => {
      expect((await fieldValue('Phone')).value).toBe(DETAIL_B.phone);
    }, WAIT);
    expect((await fieldValue('Contact')).value).toBe('Typed by user');
    expect((await fieldValue('Delivery address')).value).toBe(DETAIL_B.address);
  });

  it('does not overwrite values typed before choosing a partner', async () => {
    const user = userEvent.setup();
    await renderAt('/sales-orders/new', orderWriter);

    await user.type(
      await screen.findByRole('textbox', { name: 'Phone' }, WAIT),
      'Typed first',
    );
    await pickFromDialog(user, 'Customer', `${PARTNER_A.code} ${PARTNER_A.name}`);
    await waitFor(async () => {
      expect((await fieldValue('Delivery address')).value).toBe(DETAIL_A.address);
    }, WAIT);
    expect((await fieldValue('Phone')).value).toBe('Typed first');
  });

  it('fills quotation contact/phone/address and submits them unchanged', async () => {
    const user = userEvent.setup();
    let created: unknown;
    handlers = {
      ...handlers,
      'POST quotations': (call) => {
        created = call.json;
        return {
          id: 'q9', docNo: 'QT-NEW', quoteDate: '2026-11-29', validUntil: '',
          status: 'draft', customer: PARTNER_A, warehouse: null, handler: null,
          lines: [], files: [],
        };
      },
      'GET quotations/q9': () => ({
        id: 'q9', docNo: 'QT-NEW', quoteDate: '2026-11-29', validUntil: '',
        status: 'draft', customer: PARTNER_A, warehouse: null, handler: null,
        lines: [], files: [],
      }),
    };
    await renderAt('/quotations/new', quotationWriter);

    await chooseInline(user, 'Customer', `${PARTNER_A.code} ${PARTNER_A.name}`);
    await waitFor(async () => {
      expect((await fieldValue('Contact')).value).toBe(DETAIL_A.contactName);
    }, WAIT);
    expect((await fieldValue('Phone')).value).toBe(DETAIL_A.phone);
    expect((await fieldValue('Delivery address')).value).toBe(DETAIL_A.address);
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await pickFromDialog(user, 'Item, line 1', `${ITEM.code} ${ITEM.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
      '2',
    );
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      customerId: PARTNER_A.id,
      contactName: DETAIL_A.contactName,
      contactPhone: DETAIL_A.phone,
      deliveryAddress: DETAIL_A.address,
    });
  });
});

describe('input batch 4: upstream document shows its number', () => {
  it('shows the sales order number instead of the identifier after picking', async () => {
    const user = userEvent.setup();
    await renderAt('/income-records/new', finance);

    expect(
      await screen.findByRole('combobox', { name: 'Bind mode' }, WAIT),
    ).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: 'Select a sales order' }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: `Select order ${ORDER_NO}` }, WAIT),
    );

    const cell = await screen.findByRole(
      'textbox',
      { name: 'Upstream document' },
      WAIT,
    ) as HTMLInputElement;
    await waitFor(() => expect(cell.value).toBe(ORDER_NO), WAIT);
    expect(cell.value).not.toContain(UUID_ORDER);
    expect(cell.value).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/iu);
  });

  it('shows the sales order number on an existing record whose line only stores the identifier', async () => {
    handlers = {
      ...handlers,
      [`GET income-records/${UUID_ORDER}`]: () => ({
        id: 'in-1', docNo: 'INCM-NEW', date: '2026-11-29', status: 'draft',
        bindMode: 'sales_order', customerId: 'p1',
        customer: { id: 'p1', code: 'SU1', name: 'Vendor A' },
        payerName: null, invoiceToName: null, invoiceNo: null,
        incomeTypeCode: null, incomeTypeLabel: null, invoiceTypeCode: null,
        invoiceTypeLabel: null, fundAccountCode: null, fundAccountLabel: null,
        handler: null, projectCode: null, projectLabel: null, remark: '',
        totalAmount: 100, confirmedAt: null, voidedAt: null,
        createdAt: '2026-11-29T08:00:00.000Z', updatedAt: '2026-11-29T08:00:00.000Z',
        lines: [{
          id: 'il-1', recordId: 'in-1', salesOrderId: UUID_ORDER,
          receivableReconId: null, amount: 100, orderPayableAmount: 100,
          receivedBefore: 0, note: null,
        }],
        files: [],
      }),
      [`GET sales-orders/${UUID_ORDER}`]: () => upstreamOrder,
    };
    await renderAt(`/income-records/${UUID_ORDER}/edit`, finance);

    const cell = await screen.findByRole(
      'textbox',
      { name: 'Upstream document' },
      WAIT,
    ) as HTMLInputElement;
    await waitFor(() => expect(cell.value).toBe(ORDER_NO), WAIT);
    expect(cell.value).not.toContain(UUID_ORDER);
  });
});
