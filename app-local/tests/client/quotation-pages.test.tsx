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
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import QuotationDetailPage from '../../client/pages/quotations/detail/index.js';
import QuotationEditPage from '../../client/pages/quotations/edit.js';
import QuotationsPage from '../../client/pages/quotations/index.js';
import QuotationNewPage from '../../client/pages/quotations/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-022 波 2：报价单页面。真实 hook 与路由容器，只把 HTTP 换成夹具；数据一律编造。
 * 六个合计由服务端算，页面只回显；请求体里不许出现任何一个合计键。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-28T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });

const CUSTOMER = { id: 'c1', code: 'C001', name: 'Sample Customer' };
const WAREHOUSE = { id: 'w1', code: 'W01', name: 'Sample Warehouse', status: 'active' };
const PERSON = {
  userId: 'u1',
  name: 'Sample Salesperson',
  departmentId: null,
  departmentName: null,
};
const ITEM = {
  id: 'i1',
  code: 'M2611280001',
  name: 'Sample Steel Sheet',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
};
const ITEM_SUMMARY = {
  id: ITEM.id,
  code: ITEM.code,
  name: ITEM.name,
  spec: ITEM.spec,
  unitCode: ITEM.unitCode,
};
const PROJECT = {
  id: 'pj1',
  dictType: 'project',
  code: 'PJ01',
  name: 'Sample Project',
  rate: null,
  isDefault: false,
  sort: 1,
};
const SETTLEMENT = { ...PROJECT, id: 's1', dictType: 'settlement', code: 'S1', name: 'Sample Settlement' };
const TAX_RATE = { ...PROJECT, id: 't1', dictType: 'tax_rate', code: 'TR-13', name: '13%', rate: 13 };
const L = enUS.quotations;

type Raw = Record<string, unknown>;
function rawQuotation(overrides: Raw = {}): Raw {
  return {
    id: 'r1',
    docNo: 'QT-20261128-0001',
    quoteDate: '2026-11-28',
    validUntil: '2026-12-28',
    status: 'draft',
    expired: false,
    warehouse: WAREHOUSE,
    customer: CUSTOMER,
    contactName: 'Sample Contact',
    contactPhone: '123456',
    deliveryAddress: 'Sample Address',
    projectCode: 'PJ01',
    projectLabel: PROJECT.name,
    settlementCode: 'S1',
    settlementLabel: SETTLEMENT.name,
    customerOrderNo: 'CO-1',
    handler: { userId: PERSON.userId, name: PERSON.name },
    discountAmount: 12,
    totalQty: 10,
    taxIncludedTotal: 2260,
    taxExcludedTotal: 2000,
    taxTotal: 260,
    payableTotal: 2248,
    convertedOrderId: null,
    createdAt: NOW,
    updatedAt: NOW,
    lines: [
      {
        id: 'l1',
        quotationId: 'r1',
        itemId: ITEM.id,
        qty: 10,
        price: 226,
        deliveryDate: '2026-12-01',
        taxRate: 13,
        taxExcludedPrice: 200,
        taxExcludedAmount: 2000,
        taxAmount: 260,
        taxIncludedAmount: 2260,
        note: null,
        item: ITEM_SUMMARY,
      },
    ],
    files: [],
    ...overrides,
  };
}
const PENDING_ITEM_NAME = 'Custom flange by drawing';
function pendingLine(overrides: Raw = {}): Raw {
  return {
    id: 'l2',
    quotationId: 'r1',
    itemId: null,
    pendingItemName: PENDING_ITEM_NAME,
    qty: 20,
    price: null,
    deliveryDate: '2026-12-30',
    taxRate: null,
    taxExcludedPrice: null,
    taxExcludedAmount: null,
    taxAmount: null,
    taxIncludedAmount: null,
    note: null,
    item: null,
    ...overrides,
  };
}

const listRow = (overrides: Raw = {}): Raw => {
  const { lines: _lines, files: _files, ...rest } = rawQuotation(overrides);
  return rest;
};

const grant = (id: string, actions: string[]) => ({ resource: { type: 'composite', id }, actions });
/** R-133：服务端按 BOM 现算的一行单件估算成本。 */
const UNIT_COST = {
  materialCost: 27,
  operationCost: 7,
  totalCost: 34,
  complete: true,
  bomDocNo: 'BOM-20261128-0001',
  messages: [],
};
/** 销售：六个动作 + R-133 的 viewCost 全有。 */
const seller: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('quotations', ['view', 'create', 'update', 'confirm', 'convert', 'void', 'viewCost']),
    grant('items', ['view']),
    grant('customers', ['view']),
    grant('inventory', ['warehouseView']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};
/** 没有 viewCost 的销售：成本列不画，确认也不弹低价确认。 */
const sellerNoCost: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('quotations', ['view', 'create', 'update', 'confirm', 'convert', 'void']),
    grant('items', ['view']),
  ],
};
/** 只持读与转单的销售子账号：转单入口只在已确定时出现，别的一个写动作都没有。 */
const converter: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('quotations', ['view', 'convert']),
    grant('items', ['view']),
  ],
};
/** 只读会话：一个写入口都不画。 */
const reader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('quotations', ['view']), grant('items', ['view'])],
};

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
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
        <Route path='/quotations' element={<QuotationsPage />}>
          <Route path='new' element={<QuotationNewPage />} />
          {/* 报价详情页没有 Outlet；编辑页在这里单独挂一条，测试能直接渲染表单。 */}
          <Route path=':quotationId/edit-direct' element={<QuotationEditPage />} />
          <Route path=':quotationId' element={<QuotationDetailPage />}>
            <Route path='edit' element={<QuotationEditPage />} />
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
}

const calls = (method: string, path: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  option: string,
): Promise<void> {
  // 明细物料 2026-12-04 起改为模态选择器；其余字段仍是在联下拉。
  if (/^Item, line \d+$/u.test(name)) {
    await user.click(await screen.findByRole('button', { name }, WAIT));
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.click(await within(dialog).findByText(ITEM.name, {}, WAIT));
    await user.click(
      within(dialog).getByRole('button', { name: enUS.erp.partyPick.pick }),
    );
    return;
  }
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
}

async function choosePerson(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  option: string,
): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.type(
    await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
    option.slice(0, Math.max(3, Math.ceil(option.length / 2))),
  );
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
}

async function action(name: string) {
  return (
    screen.queryByRole('button', { name }) ??
    screen.queryByRole('link', { name })
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items': () => page(ITEM),
    'GET items/options': () => page({ ...ITEM, unit: 'KG' }),
    'GET customers/options': () => page(CUSTOMER),
    'GET warehouses': () => page(WAREHOUSE),
    'GET biz-dict/entries': () => page(PROJECT, SETTLEMENT, TAX_RATE),
    'GET person-options': (call) => {
      const q = String(call.query?.q ?? '').toLowerCase();
      return q !== '' && PERSON.name.toLowerCase().includes(q)
        ? page(PERSON)
        : page();
    },
    'GET quotations': () => page(listRow()),
    'GET quotations/r1': () => rawQuotation(),
    'GET quotations/unit-cost': () => ({ unitCost: null }),
  };
});

describe('R-022 波 2 报价单页面', () => {
  it('列表只按端点支持的筛选项取数：状态、客户、项目、有效期与关键字', async () => {
    const user = userEvent.setup();
    await renderAt('/quotations', seller);

    expect(await screen.findByText('QT-20261128-0001', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByRole('button', { name: L.actions.new }, WAIT),
    ).toHaveAttribute('href', '/quotations/new');
    expect(calls('GET', 'quotations').map((call) => call.query)).toEqual([
      { page: '1', pageSize: '20' },
    ]);

    await user.click(screen.getByRole('button', { name: /Filters/ }));
    await choose(user, L.filters.status, L.status.confirmed);
    await waitFor(
      () =>
        expect(calls('GET', 'quotations').at(-1)?.query).toEqual({
          status: 'confirmed',
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
    await choose(user, L.filters.customer, `${CUSTOMER.code} ${CUSTOMER.name}`);
    await waitFor(
      () =>
        expect(calls('GET', 'quotations').at(-1)?.query).toEqual({
          status: 'confirmed',
          customerId: CUSTOMER.id,
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
    await choose(user, L.filters.project, PROJECT.name);
    await waitFor(
      () =>
        expect(calls('GET', 'quotations').at(-1)?.query?.projectCode).toBe(PROJECT.code),
      WAIT,
    );
    await choosePerson(user, L.filters.handler, PERSON.name);
    await waitFor(
      () => expect(calls('GET', 'quotations').at(-1)?.query?.handlerUserId).toBe(PERSON.userId),
      WAIT,
    );
    await choose(user, L.filters.item, `${ITEM.code} ${ITEM.name}`);
    await waitFor(
      () => expect(calls('GET', 'quotations').at(-1)?.query?.itemId).toBe(ITEM.id),
      WAIT,
    );
    await choose(user, L.filters.settlement, SETTLEMENT.name);
    await waitFor(
      () => expect(calls('GET', 'quotations').at(-1)?.query?.settlementCode).toBe(SETTLEMENT.code),
      WAIT,
    );
    for (const header of [
      L.fields.itemSummary, L.fields.taxIncludedTotal, L.fields.payableTotal, L.fields.remark,
    ])
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    const from = await screen.findByLabelText(L.filters.validFrom, {}, WAIT);
    fireEvent.change(from, { target: { value: '2026-11-01' } });
    await waitFor(
      () =>
        expect(calls('GET', 'quotations').at(-1)?.query?.validFrom).toBe('2026-11-01'),
      WAIT,
    );
    expect(
      screen.queryByRole('textbox', { name: /created from/i }),
    ).not.toBeInTheDocument();
  });

  it('新建提交体只有手填字段；六个合计只回显服务端算出的值', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST quotations': (call) => {
        stored.created = call.json;
        stored.quotation = rawQuotation({
          id: 'r9',
          docNo: 'QT-20261128-0002',
          ...(call.json as Raw),
          customer: CUSTOMER,
          warehouse: WAREHOUSE,
          handler: { userId: PERSON.userId, name: PERSON.name },
          lines: [
            {
              ...(rawQuotation().lines as { id: string }[])[0],
              id: 'n1',
              quotationId: 'r9',
            },
          ],
        });
        return stored.quotation;
      },
      'GET quotations/r9': () => stored.quotation,
    };
    await renderAt('/quotations/new', seller);

    await choose(user, L.fields.customer, `${CUSTOMER.code} ${CUSTOMER.name}`);
    // 必填标签带星号，按前缀匹配（可访问名忽略 aria-hidden 的星号）。
    const quoteDate = await screen.findByLabelText(/Quote date/u, {}, WAIT);
    fireEvent.change(quoteDate, { target: { value: '2026-11-28' } });
    fireEvent.change(
      await screen.findByLabelText(L.fields.validUntil, {}, WAIT),
      { target: { value: '2026-12-28' } },
    );
    await choose(user, L.fields.warehouse, `${WAREHOUSE.code} ${WAREHOUSE.name}`);
    await choose(user, L.fields.settlement, SETTLEMENT.name);
    await choose(user, L.fields.project, PROJECT.name);
    await choosePerson(user, L.fields.handler, PERSON.name);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.customerOrderNo }, WAIT),
      'CO-2',
    );
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.remark }, WAIT),
      'Sample remark',
    );
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.contactName }, WAIT),
      'Sample Contact',
    );
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.contactPhone }, WAIT),
      '123456',
    );
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.deliveryAddress }, WAIT),
      'Sample Address',
    );
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.discountAmount }, WAIT),
      '0.1235',
    );
    // LinesEditor 的按钮用的是 orderDocs 的文案，与销售订单明细同一构件。
    await user.click(
      await screen.findByRole('button', { name: enUS.orderDocs.actions.addLine }, WAIT),
    );
    await choose(user, enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'), `${ITEM.code} ${ITEM.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: enUS.orderDocs.fields.qtyInLine.replace('{{row}}', '1') }, WAIT),
      '10',
    );
    await user.type(
      await screen.findByRole('textbox', { name: enUS.orderDocs.fields.priceInLine.replace('{{row}}', '1') }, WAIT),
      '226',
    );
    const taxRate = await screen.findByLabelText(
      enUS.orderDocs.fields.taxRateInLine.replace('{{row}}', '1'),
      {},
      WAIT,
    );
    // 新行的税率已经按字典默认值填了 13，这里重写一遍确认可以手填。
    await user.clear(taxRate);
    await user.type(taxRate, '13');
    // 打字会展开档位浮层；先 Esc 关掉，浮层的焦点管理器才不会把页脚按钮隔在外面。
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));

    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toEqual({
      quoteDate: '2026-11-28',
      validUntil: '2026-12-28',
      customerId: CUSTOMER.id,
      warehouseId: WAREHOUSE.id,
      contactName: 'Sample Contact',
      contactPhone: '123456',
      deliveryAddress: 'Sample Address',
      settlementCode: SETTLEMENT.code,
      projectCode: PROJECT.code,
      customerOrderNo: 'CO-2',
      remark: 'Sample remark',
      handlerUserId: PERSON.userId,
      discountAmount: 0.1235,
      fileIds: [],
      lines: [{ itemId: ITEM.id, qty: 10, price: 226, taxRate: 13 }],
    });
    for (const key of ['totalQty', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal', 'payableTotal', 'status', 'docNo'])
      expect(stored.created, `${key} 不该由页面算或提交`).not.toHaveProperty(key);

    expect(await screen.findByText('QT-20261128-0002', {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('quotation-total-qty')).toHaveTextContent('10');
    expect(screen.getByTestId('quotation-tax-included-total')).toHaveTextContent('¥2,260.00');
    expect(screen.getByTestId('quotation-discount-amount')).toHaveTextContent('¥0.1235');
    expect(screen.getByTestId('quotation-payable-total')).toHaveTextContent('¥2,248.00');
    expect(screen.getByTestId('location')).toHaveTextContent('/quotations/r9');
  });

  it.each([
    ['draft', false, ['edit', 'confirm', 'void'], ['convert']],
    ['confirmed', false, ['void', 'convert'], ['edit', 'confirm']],
    ['converted', false, [], ['edit', 'confirm', 'void', 'convert']],
    ['confirmed', true, ['void', 'convert'], ['edit', 'confirm']],
  ] as const)(
    '详情按状态与过期标记显隐动作：%s（expired=%s）',
    async (status, expired, visible, hidden) => {
      handlers = {
        ...handlers,
        'GET quotations/r1': () => rawQuotation({ status, expired }),
      };
      await renderAt('/quotations/r1', seller);

      expect(await screen.findByText('QT-20261128-0001', {}, WAIT)).toBeVisible();
      expect(screen.getByText(L.status[status])).toBeInTheDocument();
      for (const key of visible)
        expect(await action(L.actions[key]), `${key} 应当出现`).not.toBeNull();
      for (const key of hidden)
        expect(await action(L.actions[key]), `${key} 不该出现`).toBeNull();
      if (expired) expect(await screen.findByText(L.expired, {}, WAIT)).toBeVisible();
      else
        await waitFor(
          () => expect(screen.queryByText(L.expired)).not.toBeInTheDocument(),
          WAIT,
        );
    },
  );

  it('uses shared number and amount fields in the quotation form', async () => {
    await renderAt('/quotations/new', seller);
    const discount = await screen.findByRole('textbox', { name: L.fields.discountAmount }, WAIT);
    expect(discount).toHaveAttribute('inputmode', 'decimal');
    fireEvent.change(discount, { target: { value: '-5' } });
    expect(discount).toHaveValue('5.0000');
    fireEvent.change(discount, { target: { value: '0.1235' } });
    expect(discount).toHaveValue('0.1235');
    fireEvent.change(discount, { target: { value: '1234.5678' } });
    expect(discount).toHaveValue('1,234.5678');

    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: enUS.orderDocs.actions.addLine }, WAIT),
    );
    await choose(
      user,
      enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
      `${ITEM.code} ${ITEM.name}`,
    );
    const qtyName = enUS.orderDocs.fields.qtyInLine.replace('{{row}}', '1');
    const qty = () => screen.getByRole('textbox', { name: qtyName });
    await screen.findByRole('textbox', { name: qtyName }, WAIT);
    expect(
      within(qty().closest('[data-slot=input-group]')!).getByText(ITEM.unitCode),
    ).toBeInTheDocument();
    fireEvent.change(qty(), { target: { value: '-2' } });
    expect(qty()).toHaveValue('2');
    fireEvent.change(qty(), { target: { value: '1.23456' } });
    expect(qty()).toHaveValue('1.2345');
    const taxRate = await screen.findByLabelText(
      enUS.orderDocs.fields.taxRateInLine.replace('{{row}}', '1'),
      {},
      WAIT,
    );
    expect(
      await within(taxRate.closest('[data-slot=input-group]')!).findByText('%'),
    ).toBeInTheDocument();
  });

  it('报价明细税率默认取字典 rate，档位可下拉选（不是 code）', async () => {
    const user = userEvent.setup();
    const tiers = [
      { ...TAX_RATE, id: 't6', code: 'TR-06', name: '6%', rate: 6, isDefault: false, sort: 1 },
      { ...TAX_RATE, id: 't9', code: 'TR-09', name: '9%', rate: 9, isDefault: false, sort: 2 },
      { ...TAX_RATE, isDefault: true },
    ];
    handlers = {
      ...handlers,
      'GET biz-dict/entries': (call) =>
        call.query?.dictType === 'tax_rate' ? page(...tiers) : page(PROJECT, SETTLEMENT),
    };
    await renderAt('/quotations/new', seller);

    await user.click(
      await screen.findByRole('button', { name: enUS.orderDocs.actions.addLine }, WAIT),
    );
    const taxRate = await screen.findByLabelText(
      enUS.orderDocs.fields.taxRateInLine.replace('{{row}}', '1'),
      {},
      WAIT,
    );
    expect(taxRate).toHaveValue('13');
    expect(taxRate).not.toHaveValue('TR-13');

    await user.click(taxRate);
    expect(await screen.findByRole('option', { name: '9%' }, WAIT)).toBeVisible();
    expect(screen.getByRole('option', { name: '6%' })).toBeVisible();
    await user.click(screen.getByRole('option', { name: '6%' }));
    expect(taxRate).toHaveValue('6');
  });

  it('已确定的报价单可转一次销售订单，跳到生成的草稿订单', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ status: 'confirmed' }),
      'POST quotations/r1/create-sales-order': () => ({
        quotation: rawQuotation({ status: 'converted', convertedOrderId: 'o2' }),
        salesOrderId: 'o2',
      }),
    };
    const view = await renderAt('/quotations/r1', converter);

    expect(await screen.findByText('QT-20261128-0001', {}, WAIT)).toBeVisible();
    expect(await action(L.actions.edit)).toBeNull();
    const convert = await screen.findByRole('button', { name: L.actions.convert }, WAIT);
    await user.click(convert);
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.convertConfirm.title.replace('{{name}}', 'QT-20261128-0001'),
    );
    expect(dialog).toHaveTextContent(L.convertConfirm.description);
    expect(calls('POST', 'quotations/r1/create-sales-order')).toHaveLength(0);
    await user.click(
      within(dialog).getByRole('button', { name: L.actions.convert }),
    );
    await waitFor(
      () =>
        expect(calls('POST', 'quotations/r1/create-sales-order')).toHaveLength(1),
      WAIT,
    );
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/sales-orders/o2'),
      WAIT,
    );
    expect(view.toasts()).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'success' })]),
    );
  });

  it('R-134：转销售订单点取消不发请求', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ status: 'confirmed' }),
      'POST quotations/r1/create-sales-order': () => ({
        quotation: rawQuotation({ status: 'converted', convertedOrderId: 'o2' }),
        salesOrderId: 'o2',
      }),
    };
    await renderAt('/quotations/r1', converter);
    await user.click(
      await screen.findByRole('button', { name: L.actions.convert }, WAIT),
    );
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(L.convertConfirm.description);
    await user.click(
      within(dialog).getByRole('button', { name: enUS.settings.cancel }),
    );
    await waitFor(
      () => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(calls('POST', 'quotations/r1/create-sales-order')).toHaveLength(0);
  });

  it('作废报价单要先填原因，并把原因透传给端点', async () => {
    const user = userEvent.setup();
    let current: Raw = rawQuotation();
    handlers = {
      ...handlers,
      'GET quotations/r1': () => current,
      'POST quotations/r1/void': () => {
        current = rawQuotation({ status: 'void' });
        return current;
      },
    };
    await renderAt('/quotations/r1', seller);
    await user.click(
      await screen.findByRole('button', { name: L.actions.void }, WAIT),
    );
    const input = await screen.findByTestId('void-reason-input', {}, WAIT);
    const confirm = screen.getByTestId('void-reason-confirm');
    expect(confirm, '空原因时确认按钮禁用').toBeDisabled();
    await user.type(input, '重复报价，作废');
    expect(confirm, '填了原因才能确认').toBeEnabled();
    await user.click(confirm);
    await waitFor(
      () => expect(calls('POST', 'quotations/r1/void')).toHaveLength(1),
      WAIT,
    );
    expect(calls('POST', 'quotations/r1/void')[0]?.json).toEqual({
      reason: '重复报价，作废',
    });
  });

  it('RS-SAL-029：报价单新建不出现「图片」列（R-022 验收 7 / 清单 :103 少图片列）', async () => {
    const user = userEvent.setup();
    const withImage = { ...ITEM, itemImageFileId: 'file-quote' };
    handlers = {
      ...handlers,
      'GET items': () => page(withImage),
      'GET items/options': () => page({ ...withImage, unit: 'KG' }),
    };
    await renderAt('/quotations/new', seller);
    await user.click(
      await screen.findByRole(
        'button',
        { name: enUS.orderDocs.actions.addLine },
        WAIT,
      ),
    );
    await choose(
      user,
      enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
      `${ITEM.code} ${ITEM.name}`,
    );
    // 等明细行真的装配出来，再断言列与缩略图都不存在（不是拿加载态凑数）。
    await waitFor(
      () =>
        expect(
          screen.getByRole('button', {
            name: enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
          }),
        ).toHaveTextContent(ITEM.name),
      WAIT,
    );
    expect(screen.queryByRole('columnheader', { name: 'Image' })).toBeNull();
    expect(screen.queryByRole('img', { name: 'Item image, line 1' })).toBeNull();
  });

  it('RS-SAL-029：报价单编辑不出现「图片」列（R-022 验收 7 / 清单 :103 少图片列）', async () => {
    const withImage = { ...ITEM, itemImageFileId: 'file-quote' };
    handlers = {
      ...handlers,
      'GET items': () => page(withImage),
      'GET items/options': () => page({ ...withImage, unit: 'KG' }),
    };
    await renderAt('/quotations/r1/edit-direct', seller);
    await waitFor(
      () =>
        expect(
          screen.getByRole('button', {
            name: enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
          }),
        ).toHaveTextContent(ITEM.name),
      WAIT,
    );
    expect(screen.queryByRole('columnheader', { name: 'Image' })).toBeNull();
    expect(screen.queryByRole('img', { name: 'Item image, line 1' })).toBeNull();
  });

  it('R-135：新建报价单能加待定行并存草稿，提交体不夹带空物料', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST quotations': (call) => {
        stored.created = call.json;
        stored.quotation = rawQuotation({
          id: 'r9',
          docNo: 'QT-20261221-0001',
          lines: [pendingLine({ id: 'n1', quotationId: 'r9' })],
        });
        return stored.quotation;
      },
      'GET quotations/r9': () => stored.quotation,
    };
    await renderAt('/quotations/new', seller);
    await choose(user, L.fields.customer, `${CUSTOMER.code} ${CUSTOMER.name}`);
    await user.click(
      await screen.findByRole('button', { name: enUS.orderDocs.actions.addLine }, WAIT),
    );
    const pendingLabel = enUS.orderDocs.fields.pendingItemNameInLine.replace('{{row}}', '1');
    await user.type(await screen.findByRole('textbox', { name: pendingLabel }, WAIT), PENDING_ITEM_NAME);
    await user.type(
      await screen.findByRole('textbox', { name: enUS.orderDocs.fields.qtyInLine.replace('{{row}}', '1') }, WAIT),
      '20',
    );
    await user.type(
      await screen.findByRole('textbox', { name: enUS.orderDocs.fields.deliveryDateInLine.replace('{{row}}', '1') }, WAIT),
      '2026-12-30',
    );
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));

    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    const body = stored.created as { lines: Raw[] };
    expect(body.lines).toHaveLength(1);
    expect(body.lines[0]).toMatchObject({
      pendingItemName: PENDING_ITEM_NAME,
      qty: 20,
      deliveryDate: '2026-12-30',
    });
    expect(body.lines[0], '待定行不能夹带空 itemId').not.toHaveProperty('itemId');
    expect(body.lines[0]).not.toHaveProperty('item');
    expect(await screen.findByText('QT-20261221-0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText(PENDING_ITEM_NAME, {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('location')).toHaveTextContent('/quotations/r9');
  });

  it('R-135：既没选物料也没填品名说明时本地拦下，不发建单请求', async () => {
    const user = userEvent.setup();
    await renderAt('/quotations/new', seller);
    await choose(user, L.fields.customer, `${CUSTOMER.code} ${CUSTOMER.name}`);
    await user.click(
      await screen.findByRole('button', { name: enUS.orderDocs.actions.addLine }, WAIT),
    );
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));
    expect(await screen.findByText(
      enUS.quotations.errors.itemRequired.replace('{{row}}', '1'),
      {},
      WAIT,
    )).toBeVisible();
    expect(calls('POST', 'quotations')).toHaveLength(0);
  });

  it('R-135：本地明细提示带行号前缀，两行明细时第二行出错显示第 2 行', async () => {
    const user = userEvent.setup();
    await renderAt('/quotations/new', seller);
    await choose(user, L.fields.customer, `${CUSTOMER.code} ${CUSTOMER.name}`);
    const add = await screen.findByRole('button', { name: enUS.orderDocs.actions.addLine }, WAIT);
    await user.click(add);
    await user.click(add);
    const pendingLabel = (row: number): string =>
      enUS.orderDocs.fields.pendingItemNameInLine.replace('{{row}}', String(row));
    const qtyLabel = (row: number): string =>
      enUS.orderDocs.fields.qtyInLine.replace('{{row}}', String(row));
    // 第一行填合法的待定行，第二行留空 → 只有第二行报「都没填」。
    await user.type(await screen.findByRole('textbox', { name: pendingLabel(1) }, WAIT), '定制件甲');
    await user.type(await screen.findByRole('textbox', { name: qtyLabel(1) }, WAIT), '1');
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));
    const row2Required = enUS.quotations.errors.itemRequired.replace('{{row}}', '2');
    expect(await screen.findByText(row2Required, {}, WAIT)).toBeVisible();
    expect(
      screen.queryByText(enUS.quotations.errors.itemRequired.replace('{{row}}', '1')),
    ).toBeNull();
    expect(calls('POST', 'quotations')).toHaveLength(0);

    // 第二行再选物料并填品名说明 → 报「两者都有」，仍带第 2 行前缀。
    await choose(
      user,
      enUS.orderDocs.fields.itemInLine.replace('{{row}}', '2'),
      `${ITEM.code} ${ITEM.name}`,
    );
    await user.type(await screen.findByRole('textbox', { name: pendingLabel(2) }, WAIT), '也填品名');
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));
    const row2Conflict = enUS.quotations.errors.itemConflict.replace('{{row}}', '2');
    expect(await screen.findByText(row2Conflict, {}, WAIT)).toBeVisible();
    expect(calls('POST', 'quotations')).toHaveLength(0);
  });

  it('R-135：详情显示待定行的品名说明，列表物品概要显示品名', async () => {
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ lines: [pendingLine()] }),
    };
    await renderAt('/quotations/r1', seller);
    expect(await screen.findByText('QT-20261128-0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText(PENDING_ITEM_NAME, {}, WAIT)).toBeVisible();

    handlers = {
      ...handlers,
      'GET quotations': () => page(listRow({
        itemSummary: [{ code: '', name: PENDING_ITEM_NAME, spec: null, unitCode: '' }],
      })),
    };
    await renderAt('/quotations', seller);
    expect(await screen.findByText(PENDING_ITEM_NAME, {}, WAIT)).toBeVisible();
  });

  it('R-135：手机卡片模式下详情待定行显示品名说明', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ lines: [pendingLine()] }),
    };
    await renderAt('/quotations/r1', seller);
    expect(await screen.findByText('QT-20261128-0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText(PENDING_ITEM_NAME, {}, WAIT)).toBeVisible();
  });

  it('R-135：有待定行的草稿点确定被本地拦下并说清第几行，不发确认请求', async () => {
    const user = userEvent.setup();
    const itemLine = (rawQuotation().lines as Raw[])[0]!;
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ lines: [itemLine, pendingLine({ id: 'l2' })] }),
    };
    const view = await renderAt('/quotations/r1', seller);
    expect(await screen.findByText(PENDING_ITEM_NAME, {}, WAIT)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: L.actions.confirm }, WAIT));
    const expected = enUS.quotations.errors.lineItemPending.replace('{{row}}', '2');
    await waitFor(
      () => expect(view.toasts()).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'error', title: expected }),
      ])),
      WAIT,
    );
    expect(calls('POST', 'quotations/r1/confirm')).toHaveLength(0);
  });

  it('R-135：全部选好物料的草稿可以确定', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'POST quotations/r1/confirm': () => rawQuotation({ status: 'confirmed' }),
    };
    const view = await renderAt('/quotations/r1', seller);
    await user.click(await screen.findByRole('button', { name: L.actions.confirm }, WAIT));
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.confirmDialog.title.replace('{{name}}', 'QT-20261128-0001'),
    );
    expect(dialog).toHaveTextContent(L.confirmDialog.description);
    await user.click(
      within(dialog).getByRole('button', { name: L.actions.confirm }),
    );
    await waitFor(
      () => expect(calls('POST', 'quotations/r1/confirm')).toHaveLength(1),
      WAIT,
    );
    expect(view.toasts()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'success',
        title: L.toasts.confirmed.replace('{{name}}', 'QT-20261128-0001'),
      }),
    ]));
  });

  it('R-135 编辑待定行：选好物料后保存，提交体只带物料、不带待定品名', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ lines: [pendingLine()] }),
      'PATCH quotations/r1': (call) => {
        stored.patched = call.json;
        return rawQuotation({
          lines: [{ ...(rawQuotation().lines as Raw[])[0], qty: 20 }],
        });
      },
    };
    await renderAt('/quotations/r1/edit-direct', seller);
    const pendingLabel = enUS.orderDocs.fields.pendingItemNameInLine.replace('{{row}}', '1');
    expect(await screen.findByRole('textbox', { name: pendingLabel }, WAIT))
      .toHaveValue(PENDING_ITEM_NAME);
    await choose(
      user,
      enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
      `${ITEM.code} ${ITEM.name}`,
    );
    await waitFor(
      () => expect(screen.getByRole('textbox', { name: pendingLabel })).toHaveValue(''),
      WAIT,
    );
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));
    await waitFor(() => expect(stored.patched).toBeDefined(), WAIT);
    const lines = (stored.patched as { lines: Raw[] }).lines;
    expect(lines[0]).toMatchObject({ itemId: ITEM.id, qty: 20 });
    expect(lines[0]).not.toHaveProperty('pendingItemName');
  });

  it('R-133：详情显示单件估算成本列与材料/工序明细；手机卡片带列名', async () => {
    const line = { ...(rawQuotation().lines as Raw[])[0], unitCost: UNIT_COST };
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ lines: [line] }),
    };
    await renderAt('/quotations/r1', seller);
    expect(
      await screen.findByRole('columnheader', { name: L.fields.unitCost }, WAIT),
    ).toBeVisible();
    expect(screen.getByText('¥34.00')).toBeVisible();
    expect(
      screen.getByText(L.unitCost.material.replace('{{amount}}', '¥27.00')),
    ).toBeVisible();
    expect(
      screen.getByText(L.unitCost.operation.replace('{{amount}}', '¥7.00')),
    ).toBeVisible();

    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await renderAt('/quotations/r1', seller);
    expect(await screen.findByText(L.fields.unitCost, {}, WAIT)).toBeVisible();
    expect(screen.getByText('¥34.00')).toBeVisible();
    expect(
      screen.getByText(L.unitCost.material.replace('{{amount}}', '¥27.00')),
    ).toBeVisible();
    expect(
      screen.getByText(L.unitCost.operation.replace('{{amount}}', '¥7.00')),
    ).toBeVisible();
  });

  it('R-133：不完整的成本列出原因', async () => {
    const line = {
      ...(rawQuotation().lines as Raw[])[0],
      unitCost: {
        materialCost: 10,
        operationCost: 5,
        totalCost: 15,
        complete: false,
        bomDocNo: 'BOM-20261128-0001',
        messages: ['missing-purchase-price', 'missing-operation-price'],
      },
    };
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ lines: [line] }),
    };
    await renderAt('/quotations/r1', seller);
    expect(
      await screen.findByText(L.unitCost.messages.missingPurchasePrice, {}, WAIT),
    ).toBeVisible();
    expect(screen.getByText(L.unitCost.messages.missingOperationPrice)).toBeVisible();
  });

  it('G15：成本不完整时行内不提示低于估算成本，仍列出不完整原因', async () => {
    const user = userEvent.setup();
    const incomplete = {
      materialCost: 10,
      operationCost: 0,
      totalCost: 10,
      complete: false,
      bomDocNo: 'BOM-20261128-0001',
      messages: ['missing-operation-price'],
    };
    handlers = {
      ...handlers,
      'GET quotations/unit-cost': () => ({ unitCost: incomplete }),
    };
    await renderAt('/quotations/new', seller);
    fireEvent.change(
      await screen.findByLabelText(/Quote date/u, {}, WAIT),
      { target: { value: '2026-11-28' } },
    );
    await user.click(
      await screen.findByRole('button', { name: enUS.orderDocs.actions.addLine }, WAIT),
    );
    await choose(
      user,
      enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
      `${ITEM.code} ${ITEM.name}`,
    );
    expect(
      await screen.findByText(L.unitCost.messages.missingOperationPrice, {}, WAIT),
    ).toBeVisible();
    const price = await screen.findByRole(
      'textbox',
      { name: enUS.orderDocs.fields.priceInLine.replace('{{row}}', '1') },
      WAIT,
    );
    fireEvent.change(price, { target: { value: '5' } });
    await waitFor(
      () => expect(screen.getByText('¥10.00')).toBeVisible(),
      WAIT,
    );
    expect(
      screen.queryByText(enUS.quotations.unitCost.belowCost),
      '成本不完整时不按这个偏低的估算值提示低于成本',
    ).not.toBeInTheDocument();
  });

  it('G15：成本不完整时确定报价不弹低价确认框', async () => {
    const user = userEvent.setup();
    const incompleteLine = {
      ...(rawQuotation().lines as Raw[])[0],
      price: 5,
      unitCost: {
        materialCost: 10,
        operationCost: 0,
        totalCost: 10,
        complete: false,
        bomDocNo: 'BOM-20261128-0001',
        messages: ['missing-operation-price'],
      },
    };
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ lines: [incompleteLine] }),
      'POST quotations/r1/confirm': () =>
        rawQuotation({ status: 'confirmed', lines: [incompleteLine] }),
    };
    await renderAt('/quotations/r1', seller);
    await user.click(await screen.findByRole('button', { name: L.actions.confirm }, WAIT));
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.confirmDialog.title.replace('{{name}}', 'QT-20261128-0001'),
    );
    expect(dialog).not.toHaveTextContent(L.confirmLowCost.title);
    expect(calls('POST', 'quotations/r1/confirm')).toHaveLength(0);
    await user.click(
      within(dialog).getByRole('button', { name: L.actions.confirm }),
    );
    await waitFor(
      () => expect(calls('POST', 'quotations/r1/confirm')).toHaveLength(1),
      WAIT,
    );
  });

  it('R-133：没有 viewCost 的会话不显示成本列', async () => {
    const line = { ...(rawQuotation().lines as Raw[])[0], unitCost: UNIT_COST };
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ lines: [line] }),
    };
    await renderAt('/quotations/r1', sellerNoCost);
    expect(await screen.findByText('QT-20261128-0001', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: L.fields.unitCost })).toBeNull();
    expect(screen.queryByText('¥34.00')).toBeNull();
  });

  it('R-133：报价明细选物料后现查成本，行内显示；单价低于成本提示一句但不拦', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET quotations/unit-cost': () => ({ unitCost: UNIT_COST }),
    };
    await renderAt('/quotations/new', seller);
    const quoteDate = await screen.findByLabelText(/Quote date/u, {}, WAIT);
    fireEvent.change(quoteDate, { target: { value: '2026-11-28' } });
    await user.click(
      await screen.findByRole('button', { name: enUS.orderDocs.actions.addLine }, WAIT),
    );
    await choose(
      user,
      enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
      `${ITEM.code} ${ITEM.name}`,
    );
    await waitFor(
      () => expect(calls('GET', 'quotations/unit-cost')).toHaveLength(1),
      WAIT,
    );
    expect(calls('GET', 'quotations/unit-cost')[0]?.query).toEqual({
      itemId: ITEM.id,
      date: '2026-11-28',
    });
    expect(await screen.findByText('¥34.00', {}, WAIT)).toBeVisible();
    const price = await screen.findByRole(
      'textbox',
      { name: enUS.orderDocs.fields.priceInLine.replace('{{row}}', '1') },
      WAIT,
    );
    fireEvent.change(price, { target: { value: '30' } });
    expect(
      await screen.findByText(enUS.quotations.unitCost.belowCost, {}, WAIT),
    ).toBeVisible();
    fireEvent.change(price, { target: { value: '40' } });
    await waitFor(
      () =>
        expect(
          screen.queryByText(enUS.quotations.unitCost.belowCost),
        ).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('R-133：低于成本的草稿点确定先弹确认框，列出哪几行、单价与成本，确认后才提交', async () => {
    const user = userEvent.setup();
    const line = { ...(rawQuotation().lines as Raw[])[0], price: 30, unitCost: UNIT_COST };
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ lines: [line] }),
      'POST quotations/r1/confirm': () => rawQuotation({ status: 'confirmed', lines: [line] }),
    };
    await renderAt('/quotations/r1', seller);
    await user.click(await screen.findByRole('button', { name: L.actions.confirm }, WAIT));
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(within(dialog).getByText(L.confirmLowCost.title)).toBeVisible();
    expect(dialog).toHaveTextContent(L.confirmLowCost.description);
    expect(within(dialog).getByText(new RegExp(ITEM.code))).toBeVisible();
    expect(within(dialog).getAllByText('¥30.00').length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText('¥34.00').length).toBeGreaterThan(0);
    expect(calls('POST', 'quotations/r1/confirm')).toHaveLength(0);
    await user.click(
      within(dialog).getByRole('button', { name: L.confirmLowCost.confirm }),
    );
    await waitFor(
      () => expect(calls('POST', 'quotations/r1/confirm')).toHaveLength(1),
      WAIT,
    );
  });

  it('R-134：单价不低于成本时也先弹确认框，取消不发请求，确认才提交', async () => {
    const user = userEvent.setup();
    const line = { ...(rawQuotation().lines as Raw[])[0], price: 40, unitCost: UNIT_COST };
    handlers = {
      ...handlers,
      'GET quotations/r1': () => rawQuotation({ lines: [line] }),
      'POST quotations/r1/confirm': () => rawQuotation({ status: 'confirmed', lines: [line] }),
    };
    const view = await renderAt('/quotations/r1', seller);
    await user.click(await screen.findByRole('button', { name: L.actions.confirm }, WAIT));
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      L.confirmDialog.title.replace('{{name}}', 'QT-20261128-0001'),
    );
    expect(dialog).toHaveTextContent(L.confirmDialog.description);
    expect(calls('POST', 'quotations/r1/confirm')).toHaveLength(0);
    await user.click(
      within(dialog).getByRole('button', { name: enUS.settings.cancel }),
    );
    await waitFor(
      () => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(calls('POST', 'quotations/r1/confirm')).toHaveLength(0);
    expect(view.toasts()).toEqual([]);
    await user.click(await screen.findByRole('button', { name: L.actions.confirm }, WAIT));
    const reopened = await screen.findByRole('alertdialog', {}, WAIT);
    await user.click(
      within(reopened).getByRole('button', { name: L.actions.confirm }),
    );
    await waitFor(
      () => expect(calls('POST', 'quotations/r1/confirm')).toHaveLength(1),
      WAIT,
    );
  });

  it('只读会话不画新建、编辑、确定、作废与转销售订单', async () => {
    await renderAt('/quotations/r1', reader);

    expect(await screen.findByText('QT-20261128-0001', {}, WAIT)).toBeVisible();
    for (const key of ['edit', 'confirm', 'void', 'convert'] as const)
      expect(await action(L.actions[key]), `${key} 不该出现`).toBeNull();
    await renderAt('/quotations', reader);
    expect(await screen.findByText('QT-20261128-0001', {}, WAIT)).toBeVisible();
    await waitFor(
      () =>
        expect(
          screen.queryByRole('button', { name: L.actions.new }),
        ).not.toBeInTheDocument(),
      WAIT,
    );
  });
});

// 缺陷 6：默认销售员只预填「当前登录人确实是在职员工」的情况；root/管理员不是员工就留空。
describe('quotation salesperson default (R-022)', () => {
  const sessionOf = (userId: string, name: string) => ({
    data: { user: { id: userId, name }, session: { id: `s-${userId}` } },
  });

  it('prefills the signed-in user only when they are among the active employees', async () => {
    getSession.mockResolvedValue(sessionOf(PERSON.userId, PERSON.name));
    await renderAt('/quotations/new', seller);
    const handler = await screen.findByRole('combobox', { name: L.fields.handler }, WAIT);
    expect(
      calls('GET', 'person-options').map((call) => call.query),
      '应该按会话姓名发一次带 q 的搜索',
    ).not.toHaveLength(0);
    await waitFor(() => expect(handler).toHaveTextContent(PERSON.name), WAIT);
  });

  it('leaves the salesperson empty for a signed-in user who is not an active employee', async () => {
    getSession.mockResolvedValue(sessionOf('root-admin-not-an-employee', 'Root Admin'));
    await renderAt('/quotations/new', seller);
    const handler = await screen.findByRole('combobox', { name: L.fields.handler }, WAIT);
    await waitFor(() => expect(handler).not.toHaveTextContent(PERSON.name), WAIT);
    expect(handler).not.toHaveTextContent('root-admin-not-an-employee');
  });
});
