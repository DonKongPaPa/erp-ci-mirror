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
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PurchaseRequestDetailPage from '../../client/pages/purchase-requests/detail.js';
import PurchaseRequestNewPage from '../../client/pages/purchase-requests/new.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-130 第一片客户端：订单详情 / 评审面板的提请购入口、预填、来源显示、
 * 请购单子页签与库存满足情况里的已提请购数量。真实 hook 与路由，只换 HTTP。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-12-22T08:00:00.000Z';
const ORDER_NO = 'XS-20261222-0001';
const ORDER_ID = 'o1';

const ITEMS = [
  { id: 'i1', code: 'M1', name: 'Sample Steel', spec: null, itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active' },
  { id: 'i2', code: 'M2', name: 'Sample Aluminum', spec: null, itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active' },
  { id: 'i3', code: 'M3', name: 'Sample Copper', spec: null, itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active' },
  { id: 'i4', code: 'M4', name: 'Sample Brass', spec: null, itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active' },
];

const DEPARTMENT = { id: 'd1', name: 'Sample Planning Dept' };
const OTHER_PERSON = {
  userId: 'u-other',
  name: 'Sample Other Person',
  departmentId: 'd1',
  departmentName: 'Sample Planning Dept',
};
const SELF = { userId: 'u-plan', name: 'Sample Planner' };

type Raw = Record<string, unknown>;

const orderLineOf = (overrides: Raw = {}): Raw => ({
  id: 'l1',
  itemId: 'i1',
  qty: 10,
  shippedQty: 0,
  remainingQty: 10,
  stockSatisfaction: { status: 'shortage', shortageQty: 10, scope: 'all' },
  purchaseRequestedQty: 0,
  ...overrides,
});

const orderOf = (lines: readonly Raw[], overrides: Raw = {}): Raw => ({
  id: ORDER_ID,
  orderNo: ORDER_NO,
  status: 'ordered',
  orderDate: '2026-12-22',
  remark: 'Sample remark',
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU001', name: 'Sample Customer', status: 'active' },
  lines: [...lines],
  ...overrides,
});

const rawRequest = (overrides: Raw = {}): Raw => ({
  id: 'r1',
  docNo: 'QG-20261222-0001',
  requestDate: '2026-12-22',
  requiredDate: '2026-12-29',
  status: 'draft',
  department: DEPARTMENT,
  requester: { userId: SELF.userId, name: SELF.name },
  projectCode: null,
  projectLabel: null,
  customText1: null,
  customText2: null,
  description: '',
  approvalId: null,
  convertedOrderId: null,
  totalQty: 10,
  estimatedTotal: null,
  salesOrderId: ORDER_ID,
  salesOrderNo: ORDER_NO,
  salesOrderStatus: 'ordered',
  createdAt: NOW,
  updatedAt: NOW,
  lines: [],
  files: [],
  ...overrides,
});

const pageOf = (items: readonly unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});

const grantsOf = (options: {
  readonly salesOrders?: readonly string[];
  readonly purchaseRequests?: readonly string[];
  readonly orderReviews?: readonly string[];
}): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    ...(options.salesOrders === undefined ? [] : [grant('salesOrders', [...options.salesOrders])]),
    ...(options.purchaseRequests === undefined ? [] : [grant('purchaseRequests', [...options.purchaseRequests])]),
    ...(options.orderReviews === undefined ? [] : [grant('orderReviews', [...options.orderReviews])]),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('bizOptions', ['view']),
    grant('bizDict', ['view']),
  ],
});

const planningGrants = (): AuthorizationSnapshot => grantsOf({
  salesOrders: ['view'],
  purchaseRequests: ['view', 'create', 'update'],
  orderReviews: ['view', 'create', 'confirm'],
});

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  if (handler !== undefined) return handler(call);
  if (call.method === 'GET' && call.path.startsWith('warehouses')) return pageOf([]);
  return new Response(null, { status: 404 });
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({
  data: { user: { id: SELF.userId, name: SELF.name }, session: { id: 's-1' } },
}));

const callsOf = (method: string, path: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

async function renderSalesDetail(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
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

async function renderPurchasePages(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/purchase-requests/new' element={<PurchaseRequestNewPage />} />
        <Route path='/purchase-requests/:purchaseRequestId' element={<PurchaseRequestDetailPage />} />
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

/** jsdom 没有布局：按查询串回答断点，手机认 max-width（R-101 卡片用）。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

const L = enUS.purchaseRequests;
const purchaseEntryName = enUS.salesOrders.actions.requestPurchase;

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items': () => pageOf(ITEMS),
    'GET department-options': () => pageOf([DEPARTMENT]),
    'GET person-options': () => pageOf([OTHER_PERSON]),
    'GET biz-dict/entries': () => pageOf([]),
    'GET order-reviews': () => pageOf([]),
    'GET operation-logs/doc/purchaseRequests/r1': () => pageOf([]),
    'GET operation-logs/doc/purchaseRequests/r9': () => pageOf([]),
  };
});

describe('R-130 订单到请购入口与来源关联', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('R-130 客户端：计划在订单详情与评审面板都看到提请购入口，链接带来源参数', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([orderLineOf()]),
    };
    await renderSalesDetail('/sales-orders/o1', planningGrants());
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    const entry = await screen.findByRole('button', { name: purchaseEntryName }, WAIT);
    expect(entry).toHaveAttribute(
      'href',
      '/purchase-requests/new?sourceType=order&sourceId=o1',
    );

    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    const panel = await screen.findByTestId('order-review-tab', {}, WAIT);
    const panelEntry = within(panel).getByRole('button', { name: purchaseEntryName });
    expect(panelEntry).toHaveAttribute(
      'href',
      '/purchase-requests/new?sourceType=order&sourceId=o1',
    );
  });

  it('R-130 客户端：销售会话看不到提请购入口', async () => {
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([orderLineOf()]),
    };
    await renderSalesDetail(
      '/sales-orders/o1',
      grantsOf({ salesOrders: ['view', 'viewPrice'], orderReviews: ['view'] }),
    );
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: purchaseEntryName })).toBeNull();
  });

  it.each([
    ['cancelled', 'cancelled'],
    ['shipped', 'shipped'],
  ])('R-130 客户端：订单 %s 时计划看不到提请购入口', async (status) => {
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([orderLineOf()], { status }),
    };
    await renderSalesDetail('/sales-orders/o1', planningGrants());
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: purchaseEntryName })).toBeNull();
  });

  it('R-130 客户端：从订单提请购预填缺料物料与扣减在途数量的明细，保存时带来源键', async () => {
    const user = userEvent.setup();
    const headerBodies: Raw[] = [];
    const lineBodies: Raw[] = [];
    let createdRequest: Raw = rawRequest();
    const order = orderOf([
      orderLineOf({
        id: 'l1', itemId: 'i1', qty: 10, remainingQty: 10,
        stockSatisfaction: { status: 'shortage', shortageQty: 10, scope: 'all' },
        purchaseRequestedQty: 3,
      }),
      orderLineOf({
        id: 'l2', itemId: 'i2', qty: 4, remainingQty: 4,
        stockSatisfaction: { status: 'shortage', shortageQty: 4, scope: 'all' },
        purchaseRequestedQty: 4,
      }),
      orderLineOf({
        id: 'l3', itemId: 'i3', qty: 5, remainingQty: 5,
        stockSatisfaction: { status: 'sufficient', shortageQty: 0, scope: 'all' },
        purchaseRequestedQty: 0,
      }),
      orderLineOf({
        id: 'l4', itemId: 'i4', qty: 2, remainingQty: 2,
        stockSatisfaction: { status: 'shortage', shortageQty: 2, scope: 'all' },
        purchaseRequestedQty: 0,
      }),
    ]);
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => order,
      'POST purchase-requests': (call) => {
        headerBodies.push({ ...(call.json as Raw) });
        createdRequest = rawRequest({
          id: 'r9',
          docNo: 'QG-20261222-0009',
          ...(call.json as Raw),
          department: DEPARTMENT,
          requester: { userId: SELF.userId, name: SELF.name },
          lines: [],
        });
        return createdRequest;
      },
      'POST purchase-requests/r9/lines': (call) => {
        lineBodies.push({ ...(call.json as Raw) });
        return createdRequest;
      },
      'GET purchase-requests/r9': () => createdRequest,
    };
    await renderPurchasePages(
      '/purchase-requests/new?sourceType=order&sourceId=o1',
      planningGrants(),
    );

    const description = await screen.findByRole(
      'textbox', { name: L.fields.description }, WAIT,
    );
    expect(description).toHaveValue(
      L.prefill.description.replace('{{docNo}}', ORDER_NO),
    );
    const qty1 = await screen.findByRole(
      'textbox', { name: L.fields.qtyLine.replace('{{n}}', '1') }, WAIT,
    );
    expect(qty1).toHaveValue('7');
    const qty2 = screen.getByRole('textbox', {
      name: L.fields.qtyLine.replace('{{n}}', '2'),
    });
    expect(qty2).toHaveValue('2');
    expect(screen.queryByRole('textbox', {
      name: L.fields.qtyLine.replace('{{n}}', '3'),
    })).toBeNull();
    expect(screen.getByText(`${ITEMS[0]!.code} ${ITEMS[0]!.name}`)).toBeVisible();
    expect(screen.getByText(`${ITEMS[3]!.code} ${ITEMS[3]!.name}`)).toBeVisible();
    expect(screen.queryByText(`${ITEMS[1]!.code} ${ITEMS[1]!.name}`)).toBeNull();
    const price1 = screen.getByRole('textbox', {
      name: L.fields.expectedPriceLine.replace('{{n}}', '1'),
    });
    expect(price1).toHaveValue('');
    const dateField = screen.getByLabelText(/Request date/u);
    expect((dateField as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    const requester = await screen.findByRole(
      'combobox', { name: L.fields.requester }, WAIT,
    );
    await waitFor(() => expect(requester).toHaveTextContent(SELF.name), WAIT);
    expect(screen.getByRole('combobox', { name: L.fields.department }))
      .not.toHaveTextContent(DEPARTMENT.name);

    // 数量可改（重新取控件，前面的断言可能等到了物料列表回包后的重渲染）。
    fireEvent.change(
      screen.getByRole('textbox', { name: L.fields.qtyLine.replace('{{n}}', '1') }),
      { target: { value: '6' } },
    );
    await waitFor(
      () => expect(screen.getByRole('textbox', {
        name: L.fields.qtyLine.replace('{{n}}', '1'),
      })).toHaveValue('6'),
      WAIT,
    );
    await user.click(await screen.findByRole(
      'combobox', { name: L.fields.department }, WAIT,
    ));
    await user.click(await screen.findByRole('option', { name: DEPARTMENT.name }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));

    await waitFor(() => expect(lineBodies).toHaveLength(1), WAIT);
    expect(headerBodies).toHaveLength(1);
    expect(headerBodies[0]).toEqual({
      requestDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u),
      departmentId: DEPARTMENT.id,
      requesterUserId: SELF.userId,
      description: L.prefill.description.replace('{{docNo}}', ORDER_NO),
      fileIds: [],
      salesOrderId: ORDER_ID,
    });
    expect(lineBodies[0]).toEqual({
      lines: [
        { itemId: 'i1', qty: 6, salesOrderLineId: 'l1' },
        { itemId: 'i4', qty: 2, salesOrderLineId: 'l4' },
      ],
      replace: true,
    });
  });

  it('R-130 客户端：提请购预填需求日期优先取已确认评审的交期，可改并随建单提交', async () => {
    const user = userEvent.setup();
    const headerBodies: Raw[] = [];
    let createdRequest: Raw = rawRequest();
    const order = orderOf([orderLineOf()], { latestDeliveryDate: '2026-12-30' });
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => order,
      'GET order-reviews': () => pageOf([{
        id: 'rv1',
        salesOrderId: ORDER_ID,
        status: 'confirmed',
        reviewer: { userId: SELF.userId, name: SELF.name },
        reviewedAt: NOW,
        confirmedDeliveryDate: '2026-12-29',
        confirmedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      }]),
      'POST purchase-requests': (call) => {
        headerBodies.push({ ...(call.json as Raw) });
        createdRequest = rawRequest({
          id: 'r9',
          docNo: 'QG-20261222-0009',
          ...(call.json as Raw),
          department: DEPARTMENT,
          requester: { userId: SELF.userId, name: SELF.name },
          lines: [],
        });
        return createdRequest;
      },
      'POST purchase-requests/r9/lines': () => createdRequest,
      'GET purchase-requests/r9': () => createdRequest,
    };
    await renderPurchasePages(
      '/purchase-requests/new?sourceType=order&sourceId=o1',
      planningGrants(),
    );
    const requiredDate = await screen.findByLabelText(
      new RegExp(L.fields.requiredDate, 'u'),
      {},
      WAIT,
    );
    await waitFor(() => expect(requiredDate).toHaveValue('2026-12-29'), WAIT);
    fireEvent.change(requiredDate, { target: { value: '2026-12-28' } });
    await user.click(await screen.findByRole(
      'combobox', { name: L.fields.department }, WAIT,
    ));
    await user.click(await screen.findByRole('option', { name: DEPARTMENT.name }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));

    await waitFor(() => expect(headerBodies).toHaveLength(1), WAIT);
    expect(headerBodies[0]).toMatchObject({ requiredDate: '2026-12-28' });
  });

  it('R-130 客户端：没有评审读权限时预填页不提交未改动的 requiredDate，由服务端算默认值', async () => {
    const user = userEvent.setup();
    const headerBodies: Raw[] = [];
    let createdRequest: Raw = rawRequest();
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([orderLineOf()], { latestDeliveryDate: '2026-12-30' }),
      'POST purchase-requests': (call) => {
        headerBodies.push({ ...(call.json as Raw) });
        createdRequest = rawRequest({
          id: 'r9',
          docNo: 'QG-20261222-0010',
          ...(call.json as Raw),
          requiredDate: '2026-12-29',
          department: DEPARTMENT,
          requester: { userId: SELF.userId, name: SELF.name },
          lines: [],
        });
        return createdRequest;
      },
      'POST purchase-requests/r9/lines': () => createdRequest,
      'GET purchase-requests/r9': () => createdRequest,
    };
    await renderPurchasePages(
      '/purchase-requests/new?sourceType=order&sourceId=o1',
      grantsOf({
        salesOrders: ['view'],
        purchaseRequests: ['view', 'create', 'update'],
      }),
    );
    const requiredDate = await screen.findByLabelText(
      new RegExp(L.fields.requiredDate, 'u'),
      {},
      WAIT,
    );
    expect(requiredDate).toHaveValue('');
    expect(callsOf('GET', 'order-reviews')).toHaveLength(0);
    await user.click(await screen.findByRole('combobox', { name: L.fields.department }, WAIT));
    await user.click(await screen.findByRole('option', { name: DEPARTMENT.name }, WAIT));
    const save = await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT);
    await waitFor(() => expect(save).toBeEnabled(), WAIT);
    await user.click(save);
    await waitFor(() => expect(headerBodies).toHaveLength(1), WAIT);
    expect(headerBodies[0]).toMatchObject({ salesOrderId: 'o1' });
    expect(headerBodies[0]).not.toHaveProperty('requiredDate');
  });

  it('R-130 客户端：没有订单和评审查看权限时，预填页仍提交 salesOrderId 且不带 requiredDate，显示来源无权查看', async () => {
    const user = userEvent.setup();
    const headerBodies: Raw[] = [];
    let createdRequest: Raw = rawRequest();
    handlers = {
      ...handlers,
      'POST purchase-requests': (call) => {
        headerBodies.push({ ...(call.json as Raw) });
        createdRequest = rawRequest({
          id: 'r9',
          docNo: 'QG-20261222-0011',
          ...(call.json as Raw),
          requiredDate: '2026-12-29',
          department: DEPARTMENT,
          requester: { userId: SELF.userId, name: SELF.name },
          lines: [],
        });
        return createdRequest;
      },
      'POST purchase-requests/r9/lines': () => createdRequest,
      'GET purchase-requests/r9': () => createdRequest,
    };
    await renderPurchasePages(
      '/purchase-requests/new?sourceType=order&sourceId=o1',
      grantsOf({ purchaseRequests: ['view', 'create', 'update'] }),
    );
    expect(await screen.findByText(L.prefill.sourceUnreadable, {}, WAIT)).toBeVisible();
    const requiredDate = await screen.findByLabelText(
      new RegExp(L.fields.requiredDate, 'u'),
      {},
      WAIT,
    );
    expect(requiredDate).toHaveValue('');
    expect(callsOf('GET', 'sales-orders/o1')).toHaveLength(0);
    expect(callsOf('GET', 'order-reviews')).toHaveLength(0);
    await user.click(await screen.findByRole('combobox', { name: L.fields.department }, WAIT));
    await user.click(await screen.findByRole('option', { name: DEPARTMENT.name }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.actions.addLine }, WAIT));
    await user.click(await screen.findByRole(
      'combobox', { name: L.fields.itemLine.replace('{{n}}', '1') }, WAIT,
    ));
    await user.click(await screen.findByRole(
      'option', { name: `${ITEMS[0]!.code} ${ITEMS[0]!.name}` }, WAIT,
    ));
    await user.type(await screen.findByRole(
      'textbox', { name: L.fields.qtyLine.replace('{{n}}', '1') }, WAIT,
    ), '5');
    const save = await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT);
    await waitFor(() => expect(save).toBeEnabled(), WAIT);
    await user.click(save);
    await waitFor(() => expect(headerBodies).toHaveLength(1), WAIT);
    expect(headerBodies[0]).toMatchObject({ salesOrderId: 'o1' });
    expect(headerBodies[0]).not.toHaveProperty('requiredDate');
  });

  it('R-130 客户端：订单没有已确认评审时预填取最迟到货日；两者都没有则留空', async () => {
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([orderLineOf()], { latestDeliveryDate: '2026-12-30' }),
      'GET order-reviews': () => pageOf([]),
    };
    const first = await renderPurchasePages(
      '/purchase-requests/new?sourceType=order&sourceId=o1',
      planningGrants(),
    );
    const requiredDate = await screen.findByLabelText(
      new RegExp(L.fields.requiredDate, 'u'),
      {},
      WAIT,
    );
    await waitFor(() => expect(requiredDate).toHaveValue('2026-12-30'), WAIT);
    first.unmount();

    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([orderLineOf()]),
      'GET order-reviews': () => pageOf([]),
    };
    await renderPurchasePages(
      '/purchase-requests/new?sourceType=order&sourceId=o1',
      planningGrants(),
    );
    const emptyDate = await screen.findByLabelText(
      new RegExp(L.fields.requiredDate, 'u'),
      {},
      WAIT,
    );
    await waitFor(() => expect(emptyDate).toHaveValue(''), WAIT);
  });

  it('R-130 客户端：订单没有缺料行时提示并给空的明细', async () => {
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([
        orderLineOf({
          id: 'l1', itemId: 'i1', qty: 5, remainingQty: 5,
          stockSatisfaction: { status: 'sufficient', shortageQty: 0, scope: 'all' },
          purchaseRequestedQty: 0,
        }),
      ]),
    };
    await renderPurchasePages(
      '/purchase-requests/new?sourceType=order&sourceId=o1',
      planningGrants(),
    );
    expect(await screen.findByText(L.prefill.noShortage, {}, WAIT)).toBeVisible();
    expect(await screen.findByText(L.form.linesEmpty, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('textbox', {
      name: L.fields.qtyLine.replace('{{n}}', '1'),
    })).toBeNull();
    expect(screen.getByRole('textbox', { name: L.fields.description })).toHaveValue(
      L.prefill.description.replace('{{docNo}}', ORDER_NO),
    );
    expect(screen.getByRole('button', { name: L.actions.addLine })).toBeVisible();
  });

  it('R-130 客户端：请购单详情显示来源销售订单，有 salesOrders.view 才给链接，取消状态照实显示', async () => {
    handlers = {
      ...handlers,
      'GET purchase-requests/r1': () => rawRequest({ salesOrderStatus: 'ordered' }),
    };
    await renderPurchasePages(
      '/purchase-requests/r1',
      grantsOf({ purchaseRequests: ['view'], salesOrders: ['view'] }),
    );
    expect(await screen.findByText('QG-20261222-0001', {}, WAIT)).toBeInTheDocument();
    expect(screen.getByText(L.fields.source)).toBeVisible();
    const sourceText = L.fields.sourceSalesOrder.replace('{{docNo}}', ORDER_NO);
    const link = await screen.findByRole('link', { name: sourceText }, WAIT);
    expect(link).toHaveAttribute('href', `/sales-orders/${ORDER_ID}`);
    expect(
      screen.getByText(L.fields.sourceOrderStatus.replace('{{status}}', enUS.salesOrders.status.ordered)),
    ).toBeVisible();
  });

  it('R-130 客户端：没有 salesOrders.view 时来源只显示单号、不给链接', async () => {
    handlers = {
      ...handlers,
      'GET purchase-requests/r1': () => rawRequest({ salesOrderStatus: 'cancelled' }),
    };
    await renderPurchasePages(
      '/purchase-requests/r1',
      grantsOf({ purchaseRequests: ['view'] }),
    );
    expect(await screen.findByText('QG-20261222-0001', {}, WAIT)).toBeInTheDocument();
    const sourceText = L.fields.sourceSalesOrder.replace('{{docNo}}', ORDER_NO);
    expect(screen.getByText(sourceText)).toBeVisible();
    expect(screen.queryByRole('link', { name: sourceText })).toBeNull();
    expect(
      screen.getByText(L.fields.sourceOrderStatus.replace('{{status}}', enUS.salesOrders.status.cancelled)),
    ).toBeVisible();
  });

  it('R-130 客户端：订单详情的请购单子页签按订单过滤、只在有 purchaseRequests.view 时显示', async () => {
    const user = userEvent.setup();
    const own = rawRequest({ id: 'q-own', docNo: 'QG-20261222-0011', status: 'approving', totalQty: 7 });
    const foreign = rawRequest({ id: 'q-foreign', docNo: 'QG-20261222-0099', salesOrderId: 'o2', salesOrderNo: 'XS-20261222-0002', totalQty: 9 });
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([orderLineOf()]),
      'GET purchase-requests': (call) => {
        const filter = String(call.query?.salesOrderId ?? '');
        const rows = [own, foreign];
        return pageOf(filter === '' ? rows : rows.filter((row) => row.salesOrderId === filter));
      },
    };
    await renderSalesDetail('/sales-orders/o1', planningGrants());
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    await user.click(await screen.findByTestId('sales-purchase-requests-tab-trigger', {}, WAIT));
    const panel = await screen.findByTestId('sales-purchase-requests-panel', {}, WAIT);
    expect(await within(panel).findByText('QG-20261222-0011', {}, WAIT)).toBeVisible();
    expect(within(panel).queryByText('QG-20261222-0099')).toBeNull();
    expect(within(panel).getByText(enUS.purchaseRequests.status.approving)).toBeVisible();
    expect(within(panel).getByText('7')).toBeVisible();
    expect(
      within(panel).getByRole('link', { name: 'QG-20261222-0011' }),
    ).toHaveAttribute('href', '/purchase-requests/q-own');
    const listCalls = callsOf('GET', 'purchase-requests');
    expect(listCalls.at(-1)?.query).toMatchObject({ salesOrderId: 'o1' });
  });

  it('R-130 客户端：没有 purchaseRequests.view 时订单详情没有请购单子页签', async () => {
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([orderLineOf()]),
    };
    await renderSalesDetail(
      '/sales-orders/o1',
      grantsOf({ salesOrders: ['view'], orderReviews: ['view'] }),
    );
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: enUS.orderReviews.infoTab })).toBeInTheDocument();
    expect(screen.queryByTestId('sales-purchase-requests-tab-trigger')).toBeNull();
  });

  it('R-130 客户端：请购单子页签的手机卡片带列名（R-101）', async () => {
    viewport(375);
    const user = userEvent.setup();
    const own = rawRequest({ id: 'q-own', docNo: 'QG-20261222-0011', status: 'approving', totalQty: 7 });
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([orderLineOf()]),
      'GET purchase-requests': () => pageOf([own]),
    };
    await renderSalesDetail('/sales-orders/o1', planningGrants());
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    await user.click(await screen.findByTestId('sales-purchase-requests-tab-trigger', {}, WAIT));
    const panel = await screen.findByTestId('sales-purchase-requests-panel', {}, WAIT);
    const link = await within(panel).findByRole('link', { name: 'QG-20261222-0011' }, WAIT);
    const card = link.closest('[data-slot="data-table-card-body"]');
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByText(L.fields.docNo)).toBeVisible();
    expect(within(card as HTMLElement).getByText(enUS.salesOrders.ledger.status)).toBeVisible();
    expect(within(card as HTMLElement).getByText(L.fields.qty)).toBeVisible();
    expect(within(card as HTMLElement).getByText('7')).toBeVisible();
  });

  it('R-130 客户端：库存满足情况单元格显示已提请购数量（大于 0 才显示），评审面板同样显示', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => orderOf([
        orderLineOf({
          id: 'l1', itemId: 'i1', qty: 10, remainingQty: 10,
          stockSatisfaction: { status: 'shortage', shortageQty: 10, scope: 'all' },
          purchaseRequestedQty: 3,
        }),
        orderLineOf({
          id: 'l2', itemId: 'i2', qty: 4, remainingQty: 4,
          stockSatisfaction: { status: 'shortage', shortageQty: 4, scope: 'all' },
          purchaseRequestedQty: 0,
        }),
      ]),
    };
    await renderSalesDetail('/sales-orders/o1', planningGrants());
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    const hints = await screen.findAllByTestId('stock-purchase-requested', {}, WAIT);
    expect(hints).toHaveLength(1);
    expect(hints[0]).toHaveTextContent(
      enUS.orderDocs.stock.purchaseRequested.replace('{{qty}}', '3'),
    );

    await user.click(await screen.findByTestId('order-review-tab-trigger', {}, WAIT));
    const panel = await screen.findByTestId('order-review-tab', {}, WAIT);
    const reviewHints = within(panel).getAllByTestId('stock-purchase-requested');
    expect(reviewHints).toHaveLength(1);
    expect(reviewHints[0]).toHaveTextContent(
      enUS.orderDocs.stock.purchaseRequested.replace('{{qty}}', '3'),
    );
  });
});
