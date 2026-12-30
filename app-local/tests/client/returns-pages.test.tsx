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
import PurchaseReturnsDetailPage from '../../client/pages/purchase-returns/detail.js';
import PurchaseReturnsListPage from '../../client/pages/purchase-returns/index.js';
import PurchaseReturnsNewPage from '../../client/pages/purchase-returns/new.js';
import SalesReturnsDetailPage from '../../client/pages/sales-returns/detail.js';
import SalesReturnsListPage from '../../client/pages/sales-returns/index.js';
import SalesReturnsNewPage from '../../client/pages/sales-returns/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/** R-020 波 2 加片二：退货页面。真实 hook 与路由容器，HTTP 用夹具，数据一律编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-27T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const rejected = (reason: string, message = 'raw'): Response =>
  Response.json(
    {
      error: {
        message: 'raw',
        reason,
        localizedMessage: { locale: 'en-US', message },
      },
    },
    { status: 422 },
  );
const page = (...items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });

const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Sample Main Warehouse', status: 'active' };
const WAREHOUSE_2 = { id: 'w2', code: 'WH02', name: 'Sample Branch Warehouse', status: 'active' };
const WAREHOUSE_3 = { id: 'w3', code: 'WH03', name: 'Sample Overflow Warehouse', status: 'active' };
const HANDLER = {
  userId: 'u1',
  name: 'Sample Handler',
  departmentId: 'd1',
  departmentName: 'Sample Dept',
};
const ITEM = {
  id: 'i1',
  code: 'M2611180001',
  name: 'Sample Steel Sheet',
  spec: null,
  unitCode: 'KG',
};
const SOURCE = {
  id: 'sd1',
  docNo: 'RK-20261127-0001',
  docDate: '2026-11-27',
  partner: { id: 'p1', code: 'SUP1', name: 'Sample Supplier' },
  lines: [
    {
      sourceLineId: 'sl1',
      itemId: ITEM.id,
      itemCode: ITEM.code,
      itemName: ITEM.name,
      unitCode: ITEM.unitCode,
      warehouseId: WAREHOUSE.id,
      batchNo: 'B1',
      qty: 10,
      remainQty: 10,
      doneQty: 10,
      returnedQty: 0,
    },
  ],
};
const ORDER = {
  id: 'o1',
  orderNo: 'PO-20261127-0001',
  orderDate: '2026-11-27',
  status: 'ordered',
  remark: '',
  warehouseId: WAREHOUSE.id,
  supplier: { id: 'p1', code: 'SUP1', name: 'Sample Supplier' },
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  lines: [
    {
      id: 'ol1',
      itemId: ITEM.id,
      qty: 10,
      receivedQty: 8,
      remainingQty: 2,
    },
  ],
};
const SALES_ORDER = {
  id: 'so1',
  orderNo: 'XS-20261127-0001',
  orderDate: '2026-11-27',
  status: 'shipped',
  remark: '',
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU001', name: 'Sample Customer' },
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  lines: [
    {
      id: 'sol1',
      itemId: ITEM.id,
      qty: 10,
      shippedQty: 10,
      returnedQty: 2,
      remainingQty: 0,
    },
  ],
};
const ORDER_OPTION = {
  id: ORDER.id,
  orderNo: ORDER.orderNo,
  orderDate: ORDER.orderDate,
  warehouseId: WAREHOUSE.id,
  updatedAt: NOW,
  lines: [
    {
      sourceLineId: 'ol1',
      itemId: ITEM.id,
      itemCode: ITEM.code,
      itemName: ITEM.name,
      unitCode: ITEM.unitCode,
      warehouseId: WAREHOUSE.id,
      batchNo: '',
      qty: 8,
      remainQty: 8,
      doneQty: 8,
      returnedQty: 0,
    },
  ],
};
const SALES_ORDER_OPTION = {
  id: SALES_ORDER.id,
  orderNo: SALES_ORDER.orderNo,
  orderDate: SALES_ORDER.orderDate,
  warehouseId: WAREHOUSE.id,
  updatedAt: NOW,
  lines: [
    {
      sourceLineId: 'sol1',
      itemId: ITEM.id,
      itemCode: ITEM.code,
      itemName: ITEM.name,
      unitCode: ITEM.unitCode,
      warehouseId: WAREHOUSE.id,
      batchNo: '',
      qty: 10,
      remainQty: 8,
      doneQty: 10,
      returnedQty: 2,
    },
  ],
};
const L = enUS.returns;

type Raw = Record<string, unknown>;
function rawReturn(overrides: Raw = {}): Raw {
  return {
    id: 'r1',
    docNo: 'TH-20261127-0001',
    docType: 'purchase',
    sourceType: 'stock_doc',
    sourceId: SOURCE.id,
    sourceDocNo: SOURCE.docNo,
    status: 'draft',
    partner: SOURCE.partner,
    handler: { userId: HANDLER.userId, name: HANDLER.name },
    warehouse: { id: WAREHOUSE.id, name: WAREHOUSE.name },
    remark: 'Sample return remark',
    createdAt: NOW,
    updatedAt: NOW,
    lines: [
      {
        id: 'rl1',
        sourceLineId: 'sl1',
        itemId: ITEM.id,
        warehouseId: WAREHOUSE.id,
        batchNo: 'B1',
        qty: 10,
        returnQty: 3,
        remainQty: 7,
        note: null,
        item: { ...ITEM },
      },
    ],
    files: [],
    ...overrides,
  };
}
const listRow = (overrides: Raw = {}): Raw => {
  const { lines: _lines, files: _files, ...rest } = rawReturn(overrides);
  return rest;
};

const grant = (id: string, actions: string[]) => ({ resource: { type: 'composite', id }, actions });
/** 采购：建、改、读、作废；没有过账。 */
const purchase: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('purchaseReturns', ['view', 'create', 'update', 'void']),
    grant('purchaseOrders', ['view']),
    grant('inventory', ['warehouseView']),
    grant('bizOptions', ['view']),
  ],
};
/** 销售：建、改、读销售退货，能读订单与仓库。 */
const sales: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesReturns', ['view', 'create', 'update', 'void']),
    grant('salesOrders', ['view']),
    grant('inventory', ['warehouseView']),
    grant('bizOptions', ['view']),
  ],
};
/** 仓管：只有两页的 postView 窄读与过账；没有建、改、作废。 */
const warehouse: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('purchaseReturns', ['postView', 'post']),
    grant('inventory', ['warehouseView']),
    grant('bizOptions', ['view']),
  ],
};
/** 财务：只有销售退货的 financeView 窄读。 */
const finance: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('salesReturns', ['financeView'])],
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
        <Route path='/purchase-returns' element={<PurchaseReturnsListPage />} />
        <Route path='/purchase-returns/new' element={<PurchaseReturnsNewPage />} />
        <Route path='/purchase-returns/:returnId' element={<PurchaseReturnsDetailPage />} />
        <Route path='/sales-returns' element={<SalesReturnsListPage />} />
        <Route path='/sales-returns/new' element={<SalesReturnsNewPage />} />
        <Route path='/sales-returns/:returnId' element={<SalesReturnsDetailPage />} />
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

const financeRow = {
  id: 'r2',
  docNo: 'TH-20261127-0002',
  returnDate: '2026-11-27',
  status: 'posted',
  customerId: 'c1',
  lines: [{ itemId: ITEM.id, qty: 3 }],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET warehouses': () => page(WAREHOUSE),
    'GET person-options': () => page(HANDLER),
    'GET purchase-orders': () => page(ORDER),
    'GET purchase-returns': () => page(listRow()),
    'GET purchase-returns/r1': () => rawReturn(),
    'GET purchase-returns/source-options': () => page(SOURCE),
    'GET purchase-returns/order-options': () => page(ORDER_OPTION),
    'GET sales-returns/order-options': () => page(SALES_ORDER_OPTION),
    'GET sales-returns/source-options': () => page(SOURCE),
    'GET sales-returns/finance-options': () => page(financeRow),
    'GET stock-docs': () =>
      page({ id: 'd1', docNo: 'CK-20261127-0001', docType: 'out', reason: 'purchase_return', status: 'posted' }),
  };
});

describe('R-020 退货页面：列表按角色显示不同的列与按钮', () => {
  it('采购看得到备注列、新建与作废，看不到过账按钮', async () => {
    await renderAt('/purchase-returns', purchase);
    // 先等到单据落定，再断言「没有」的东西。
    expect(await screen.findByText('TH-20261127-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByText('Sample return remark')).toBeVisible();
    expect(screen.getByRole('button', { name: L.actions.new })).toBeVisible();
    expect(screen.getByRole('button', { name: L.actions.void })).toBeVisible();
    expect(screen.queryByRole('button', { name: L.actions.post })).not.toBeInTheDocument();
  });

  it('仓管只看待过账列表：有过账按钮，没有新建与备注列', async () => {
    await renderAt('/purchase-returns', warehouse);
    expect(await screen.findByText('TH-20261127-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('returns-pending-hint')).toBeVisible();
    expect(screen.getByRole('button', { name: L.actions.post })).toBeVisible();
    expect(screen.queryByRole('button', { name: L.actions.void })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.actions.new })).not.toBeInTheDocument();
    expect(screen.queryByText('Sample return remark')).not.toBeInTheDocument();
    const listCall = api.mock.calls.find((call) => call[0].path === 'purchase-returns');
    expect(listCall?.[0].query?.status).toBe('draft');
  });

  it('财务只看到销售退货的窄列：没有备注、经办人与新建', async () => {
    await renderAt('/sales-returns', finance);
    expect(await screen.findByText('TH-20261127-0002', {}, WAIT)).toBeVisible();
    expect(screen.getByText('c1')).toBeVisible();
    expect(screen.queryByText('Sample return remark')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.actions.new })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.actions.post })).not.toBeInTheDocument();
  });
});

describe('R-020 退货页面：新建提交与错误提示', () => {
  it('经办人下拉先输入再搜索：输入前不发请求，请求带 q', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-returns/new', purchase);
    const combo = await screen.findByRole('combobox', { name: L.fields.handler }, WAIT);
    const personCalls = (): { query?: Record<string, unknown> }[] =>
      api.mock.calls
        .map(([call]) => call as { path: string; query?: Record<string, unknown> })
        .filter((call) => call.path === 'person-options');
    await user.click(combo);
    expect(personCalls()).toHaveLength(0);
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sample',
    );
    await waitFor(() => expect(personCalls().at(-1)?.query?.q).toBe('Sample'), WAIT);
    await user.click(
      await screen.findByRole('option', { name: 'Sample Handler · Sample Dept' }, WAIT),
    );
  });

  it('从出入库单选择后带出仓库与批次，提交体只含服务端接受的键', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST purchase-returns': (call) => {
        stored.created = call.json;
        return rawReturn({ id: 'r9', docNo: 'TH-20261127-0009', ...(call.json as Raw) });
      },
      'GET purchase-returns/r9': () => rawReturn({ id: 'r9', docNo: 'TH-20261127-0009' }),
    };
    await renderAt('/purchase-returns/new', purchase);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.source.pick.replace('{{docNo}}', SOURCE.docNo) }, WAIT));
    const qty = await screen.findByRole('textbox', { name: L.fields.returnQtyLine.replace('{{n}}', '1') }, WAIT);
    fireEvent.change(qty, { target: { value: '3' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));

    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toEqual({
      sourceType: 'stock_doc',
      sourceId: SOURCE.id,
      remark: '',
      fileIds: [],
      lines: [{ sourceLineId: 'sl1', returnQty: 3, warehouseId: WAREHOUSE.id }],
    });
  });

  it('退货数量框有步长、负号被拦、超小数位出红字且提交值仍是数字', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST purchase-returns': (call) => {
        stored.created = call.json;
        return rawReturn({ id: 'r9', docNo: 'TH-20261127-0009' });
      },
      'GET purchase-returns/r9': () => rawReturn({ id: 'r9', docNo: 'TH-20261127-0009' }),
    };
    await renderAt('/purchase-returns/new', purchase);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: L.source.pick.replace('{{docNo}}', SOURCE.docNo) }, WAIT),
    );

    const qtyName = L.fields.returnQtyLine.replace('{{n}}', '1');
    const qty = () => screen.findByRole('textbox', { name: qtyName }, WAIT);
    await qty();
    expect(await qty()).toHaveAttribute('inputmode', 'decimal');
    // 来源行带出物料单位，数量框显示单位后缀（与物料档案同一份单位）。
    const qtyGroup = (await qty()).parentElement as HTMLElement;
    expect(await within(qtyGroup).findByText(ITEM.unitCode, {}, WAIT)).toBeVisible();

    fireEvent.keyDown(await qty(), { key: 'ArrowUp' });
    expect(await qty()).toHaveValue('1');
    fireEvent.change(await qty(), { target: { value: '-3' } });
    expect(await qty()).toHaveValue('3');

    fireEvent.change(await qty(), { target: { value: '1.23456' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));
    expect(await screen.findByText(L.errors.qtyInvalid, {}, WAIT)).toBeVisible();
    expect(stored.created).toBeUndefined();

    fireEvent.change(await qty(), { target: { value: '2.5' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }));
    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created.lines[0].returnQty).toBe(2.5);
  });

  it('从订单选择带出明细、订单头仓库与物料编码名称（同一份来源选项）', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'GET purchase-returns/order-options': () => page(ORDER_OPTION),
      'POST purchase-returns': (call) => {
        stored.created = call.json;
        return rawReturn({ id: 'r9', docNo: 'TH-20261127-0009' });
      },
      'GET purchase-returns/r9': () => rawReturn({ id: 'r9', docNo: 'TH-20261127-0009' }),
    };
    await renderAt('/purchase-returns/new', purchase);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.source.modeOrder }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.source.pickOrder.replace('{{orderNo}}', ORDER.orderNo) }, WAIT));
    const qty = await screen.findByRole('textbox', { name: L.fields.returnQtyLine.replace('{{n}}', '1') }, WAIT);
    expect(await screen.findByText(`${ITEM.code} ${ITEM.name}`, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(ITEM.id)).not.toBeInTheDocument();
    expect(
      await screen.findByRole('combobox', { name: L.fields.warehouseLine.replace('{{n}}', '1') }, WAIT),
    ).toHaveTextContent(WAREHOUSE.name);
    fireEvent.change(qty, { target: { value: '2' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));

    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toEqual({
      sourceType: 'order',
      sourceId: ORDER.id,
      remark: '',
      fileIds: [],
      lines: [{ sourceLineId: 'ol1', returnQty: 2, warehouseId: WAREHOUSE.id }],
    });
  });

  it('本地校验超上限时提示带上限与已收/已退两个数', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'POST purchase-returns': () => rejected('RETURN_QTY_EXCEED'),
    };
    await renderAt('/purchase-returns/new', purchase);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.source.pick.replace('{{docNo}}', SOURCE.docNo) }, WAIT));
    const qty = await screen.findByRole('textbox', { name: L.fields.returnQtyLine.replace('{{n}}', '1') }, WAIT);
    fireEvent.change(qty, { target: { value: '99' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));

    expect(await screen.findByText(
      'This line can return at most 10 (received 10, already returned 0).',
      {},
      WAIT,
    )).toBeVisible();
  });

  it('服务端 422 的具体上限提示原样显示，不被通用规则文案盖掉', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'POST purchase-returns': () => rejected(
        'RETURN_QTY_EXCEED',
        'This line can return at most 8 (received 10, already returned 2).',
      ),
    };
    await renderAt('/purchase-returns/new', purchase);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.source.pick.replace('{{docNo}}', SOURCE.docNo) }, WAIT));
    const qty = await screen.findByRole('textbox', { name: L.fields.returnQtyLine.replace('{{n}}', '1') }, WAIT);
    fireEvent.change(qty, { target: { value: '5' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));

    expect(await screen.findByText(
      'This line can return at most 8 (received 10, already returned 2).',
      {},
      WAIT,
    )).toBeVisible();
  });
});

describe('R-020 退货页面：过账、作废与生成单据', () => {
  it('详情的过账按钮按角色与状态显隐', async () => {
    await renderAt('/purchase-returns/r1', warehouse);
    expect(await screen.findByText('TH-20261127-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('returns-detail-post')).toBeVisible();
    expect(screen.queryByTestId('returns-detail-void')).not.toBeInTheDocument();
  });

  it('采购在草稿详情里能作废、不能过账', async () => {
    await renderAt('/purchase-returns/r1', purchase);
    expect(await screen.findByText('TH-20261127-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('returns-detail-void')).toBeVisible();
    expect(screen.queryByTestId('returns-detail-post')).not.toBeInTheDocument();
  });

  it('已过账的详情没有过账与作废按钮', async () => {
    handlers = { ...handlers, 'GET purchase-returns/r1': () => rawReturn({ status: 'posted' }) };
    await renderAt('/purchase-returns/r1', warehouse);
    expect(await screen.findByText('TH-20261127-0001', {}, WAIT)).toBeVisible();
    expect(screen.queryByTestId('returns-detail-post')).not.toBeInTheDocument();
    expect(screen.queryByTestId('returns-detail-void')).not.toBeInTheDocument();
  });

  it('R-146：退货过账同一任务连点两次只发一个 POST，第一击后按钮已置忙', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let posted = false;
    handlers = {
      ...handlers,
      'GET purchase-returns/r1': () => rawReturn(posted ? { status: 'posted' } : {}),
      'POST purchase-returns/r1/post': () =>
        gate.then(() => {
          posted = true;
          return rawReturn({ status: 'posted' });
        }),
    };
    await renderAt('/purchase-returns/r1', warehouse);
    const post = await screen.findByTestId('returns-detail-post', {}, WAIT);
    await waitFor(() => expect(post).toBeEnabled(), WAIT);
    await act(async () => {
      post.click();
      expect(
        post.disabled || post.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      post.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const postCalls = () =>
      api.mock.calls
        .map(([call]) => call)
        .filter(
          (call) =>
            call.method === 'POST' && call.path === 'purchase-returns/r1/post',
        );
    expect(postCalls()).toHaveLength(1);
    await act(async () => release());
    await waitFor(() => expect(postCalls()).toHaveLength(1), WAIT);
  });

  it('R-146：过账成功后清掉本动作之前产生的错误提示', async () => {
    let attempts = 0;
    handlers = {
      ...handlers,
      'GET purchase-returns/r1': () =>
        rawReturn(attempts >= 2 ? { status: 'posted' } : {}),
      'POST purchase-returns/r1/post': () => {
        attempts += 1;
        return attempts === 1
          ? rejected('RETURN_NOT_DRAFT')
          : rawReturn({ status: 'posted' });
      },
    };
    await renderAt('/purchase-returns/r1', warehouse);
    const post = await screen.findByTestId('returns-detail-post', {}, WAIT);
    await waitFor(() => expect(post).toBeEnabled(), WAIT);
    await userEvent.click(post);
    const errorText = enUS.returns.errors.returnNotDraft;
    expect(await screen.findByText(errorText, {}, WAIT)).toBeVisible();
    await waitFor(() => expect(post).toBeEnabled(), WAIT);
    await userEvent.click(post);
    await waitFor(
      () => expect(screen.queryByText(errorText)).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('作废必须填原因：确认按钮在填之前禁用，提交体带上原因', async () => {
    const user = userEvent.setup();
    let voidBody: unknown;
    handlers = {
      ...handlers,
      'POST purchase-returns/r1/void': (call) => {
        voidBody = call.json;
        return rawReturn({ status: 'void' });
      },
    };
    await renderAt('/purchase-returns/r1', purchase);
    await user.click(await screen.findByTestId('returns-detail-void', {}, WAIT));
    const confirm = await screen.findByTestId('void-reason-confirm', {}, WAIT);
    expect(confirm).toBeDisabled();
    const reason = await screen.findByRole(
      'textbox', { name: enUS.voidReason.reasonLabel }, WAIT,
    );
    fireEvent.change(reason, { target: { value: 'Damaged on receipt' } });
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(voidBody).toBeDefined(), WAIT);
    expect(voidBody).toEqual({ reason: 'Damaged on receipt' });
  });

  it('已过账详情按 returnDocId 反查并链接到生成的出库单', async () => {
    handlers = {
      ...handlers,
      'GET purchase-returns/r1': () => rawReturn({ status: 'posted' }),
    };
    await renderAt('/purchase-returns/r1', warehouse);
    const link = await screen.findByTestId('returns-generated-doc', {}, WAIT);
    expect(link).toHaveTextContent('CK-20261127-0001');
    expect(link).toHaveAttribute('href', '/outbound-orders/d1');
    const call = api.mock.calls.find((entry) => entry[0].path === 'stock-docs');
    expect(call?.[0].query).toMatchObject({ returnDocId: 'r1', docType: 'out' });
  });

  it('详情来源单据显示类型与单号并链接，物品显示编码与名称，不出现内部编号', async () => {
    const sourceOrderId = '4919b6fa-ccce-46f5-97ba-83b07a978a3e';
    const warehouseUuid = '7a2c1f4e-1f2b-4c43-9a5f-6d7e8f901234';
    handlers = {
      ...handlers,
      'GET purchase-returns/r1': () => rawReturn({
        sourceType: 'order',
        sourceId: sourceOrderId,
        sourceDocNo: 'PO-20261127-0001',
        lines: [{
          id: 'rl1', sourceLineId: 'ol1', itemId: ITEM.id,
          warehouseId: warehouseUuid, warehouse: null,
          batchNo: '', qty: 10, returnQty: 3, remainQty: 7, note: null,
          item: { ...ITEM },
        }],
      }),
    };
    await renderAt('/purchase-returns/r1', purchase);
    const link = await screen.findByRole('link', { name: 'Purchase order PO-20261127-0001' }, WAIT);
    expect(link).toBeVisible();
    expect(link).toHaveAttribute('href', `/purchase-orders/${sourceOrderId}`);
    expect(screen.getByText(ITEM.code)).toBeVisible();
    expect(screen.getByText(ITEM.name)).toBeVisible();
    expect(screen.queryByText(ITEM.id)).not.toBeInTheDocument();
    expect(screen.queryByText(sourceOrderId)).not.toBeInTheDocument();
    expect(screen.queryByText(warehouseUuid)).not.toBeInTheDocument();
  });

  it('出入库单来源的详情链接到入库单', async () => {
    await renderAt('/purchase-returns/r1', purchase);
    const link = await screen.findByRole('link', { name: `Inbound document ${SOURCE.docNo}` }, WAIT);
    expect(link).toHaveAttribute('href', `/inbound-orders/${SOURCE.id}`);
  });
});


/** 前端自适应：退货列表的空态、窄屏卡片与新建页取数次序。 */
describe('return list adaptation', () => {
  const phone = () => vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767px)',
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));

  it('offers a next step in the empty state only with create permission', async () => {
    handlers = { ...handlers, 'GET purchase-returns': () => page() };
    const first = await renderAt('/purchase-returns', purchase);
    await waitFor(() => expect(document.body.textContent).toContain(enUS.returns.emptyHint), WAIT);
    const enabled = screen.getAllByRole('button', { name: L.actions.new });
    expect(enabled).toHaveLength(2);
    expect(enabled[1]?.querySelector('svg')).not.toBeNull();
    first.unmount();

    await renderAt('/purchase-returns', warehouse);
    await waitFor(() => expect(document.body.textContent).toContain(enUS.returns.emptyHint), WAIT);
    expect(screen.queryAllByRole('button', { name: L.actions.new })).toHaveLength(0);
  });

  it('renders phone cards instead of a table below md', async () => {
    phone();
    await renderAt('/purchase-returns', purchase);
    const list = await screen.findByRole('list', {}, WAIT);
    // Skeleton rows are cards too now; wait for the real record's article.
    const cards = await within(list).findAllByRole('article', {}, WAIT);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveTextContent('TH-20261127-0001');
    expect(within(cards[0]!).getByText(L.columns.supplier)).toBeVisible();
    expect(within(cards[0]!).getByText(SOURCE.partner.name)).toBeVisible();
    expect(within(cards[0]!).getByText(L.columns.remark)).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it.each([
    ['/purchase-returns', purchase, 'purchase-returns', 'purchase'],
    ['/sales-returns', sales, 'sales-returns', 'sales'],
  ] as const)('手机退货卡把作废操作放在卡末，不压住状态与往来单位（%s）', async (route, grants, apiPath, docType) => {
    phone();
    handlers = {
      ...handlers,
      [`GET ${apiPath}`]: () => page(listRow({ docType })),
    };
    const view = await renderAt(route, grants);
    const titleLink = await screen.findByRole(
      'link',
      { name: 'TH-20261127-0001' },
      WAIT,
    );
    const card = titleLink.closest('[data-slot="record-card"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(card).toHaveAttribute('aria-label', 'TH-20261127-0001');
    expect(within(card).getByText(L.status.draft)).toBeVisible();
    const voidButton = within(card).getByRole('button', { name: L.actions.void });
    expect(voidButton.closest('.absolute')).toBeNull();
    expect(voidButton.closest('[data-slot="record-card"]')).toBe(card);
    expect(within(card).getByText(
      docType === 'purchase' ? L.columns.supplier : L.columns.customer,
    )).toBeVisible();
    view.unmount();
  });

  it('defers warehouse options until the source picker is opened', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-returns/new', purchase);
    await screen.findByRole('button', { name: L.actions.pickSource }, WAIT);
    expect(api.mock.calls.some((call) => call[0].path === 'warehouses')).toBe(false);
    await user.click(screen.getByRole('button', { name: L.actions.pickSource }));
    await waitFor(() => expect(api.mock.calls.some((call) => call[0].path === 'warehouses')).toBe(true), WAIT);
  });
});

describe('R-020 销售退货：从订单预填进入时仓库可取数', () => {
  it('订单带出明细后，点一次仓库下拉就列出全部在用仓库，选仓库填数量保存草稿带上仓库', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'GET warehouses': () => page(WAREHOUSE, WAREHOUSE_2, WAREHOUSE_3),
      'GET sales-returns/order-options': (call) =>
        call.query?.orderId === 'so1' ? page(SALES_ORDER_OPTION) : page(),
      'POST sales-returns': (call) => {
        stored.created = call.json;
        return rawReturn({
          id: 'r9',
          docNo: 'TH-20261127-0009',
          docType: 'sales',
          sourceType: 'order',
          sourceId: SALES_ORDER.id,
          ...(call.json as Raw),
        });
      },
      'GET sales-returns/r9': () =>
        rawReturn({
          id: 'r9',
          docNo: 'TH-20261127-0009',
          docType: 'sales',
          sourceType: 'order',
          sourceId: SALES_ORDER.id,
        }),
    };
    await renderAt('/sales-returns/new?sourceType=order&sourceId=so1', sales);
    // 订单预填把来源与明细行带出来。
    expect(await screen.findByText(SALES_ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    // 真实现场先填了页头字段再点仓库：填备注并失焦，制造一次重渲染。
    const remark = await screen.findByRole('textbox', { name: L.fields.remark }, WAIT);
    await user.click(remark);
    await user.type(remark, 'Sample return remark');
    // 仓库取数必须已经按列表页同一形状（status=active）发出。
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            (call) => call[0].path === 'warehouses' && call[0].query?.status === 'active',
          ),
        ).toBe(true),
      WAIT,
    );
    const warehouse = await screen.findByRole(
      'combobox',
      { name: L.fields.warehouseLine.replace('{{n}}', '1') },
      WAIT,
    );
    await user.click(warehouse);
    const options = await screen.findAllByRole('option', {}, WAIT);
    expect(options).toHaveLength(3);
    expect(options.map((option) => option.textContent)).toEqual([
      WAREHOUSE.name,
      WAREHOUSE_2.name,
      WAREHOUSE_3.name,
    ]);
    await user.click(screen.getByRole('option', { name: WAREHOUSE_2.name }));
    const qty = await screen.findByRole(
      'textbox',
      { name: L.fields.returnQtyLine.replace('{{n}}', '1') },
      WAIT,
    );
    fireEvent.change(qty, { target: { value: '2' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));
    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toEqual({
      sourceType: 'order',
      sourceId: SALES_ORDER.id,
      remark: 'Sample return remark',
      fileIds: [],
      lines: [{ sourceLineId: 'sol1', returnQty: 2, warehouseId: WAREHOUSE_2.id }],
    });
  });

  it('G36：退货保存草稿同步连点两次只发一次 POST', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'GET warehouses': () => page(WAREHOUSE, WAREHOUSE_2, WAREHOUSE_3),
      'GET sales-returns/order-options': (call) =>
        call.query?.orderId === 'so1' ? page(SALES_ORDER_OPTION) : page(),
      'POST sales-returns': (call) => {
        stored.created = call.json;
        return gate.then(() =>
          rawReturn({
            id: 'r9',
            docNo: 'TH-20261127-0009',
            docType: 'sales',
            sourceType: 'order',
            sourceId: SALES_ORDER.id,
            ...(call.json as Raw),
          }),
        );
      },
      'GET sales-returns/r9': () =>
        rawReturn({
          id: 'r9',
          docNo: 'TH-20261127-0009',
          docType: 'sales',
          sourceType: 'order',
          sourceId: SALES_ORDER.id,
        }),
    };
    const user = userEvent.setup();
    await renderAt('/sales-returns/new?sourceType=order&sourceId=so1', sales);
    expect(await screen.findByText(SALES_ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    const remark = await screen.findByRole('textbox', { name: L.fields.remark }, WAIT);
    await user.type(remark, 'Sample return remark');
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            (call) =>
              call[0].path === 'warehouses' && call[0].query?.status === 'active',
          ),
        ).toBe(true),
      WAIT,
    );
    const warehouse = await screen.findByRole(
      'combobox',
      { name: L.fields.warehouseLine.replace('{{n}}', '1') },
      WAIT,
    );
    await user.click(warehouse);
    await user.click(await screen.findByRole('option', { name: WAREHOUSE_2.name }, WAIT));
    const qty = await screen.findByRole(
      'textbox',
      { name: L.fields.returnQtyLine.replace('{{n}}', '1') },
      WAIT,
    );
    fireEvent.change(qty, { target: { value: '2' } });
    const save = await screen.findByRole('button', { name: L.actions.save }, WAIT);
    await waitFor(() => expect(save).toBeEnabled(), WAIT);
    // 同一批事件里连点两次：busy 状态还没重渲染，必须靠同步锁挡下第二次。
    await act(async () => {
      save.click();
      expect(
        save.disabled || save.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      save.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const postCalls = () =>
      api.mock.calls
        .map(([call]) => call)
        .filter((call) => call.method === 'POST' && call.path === 'sales-returns');
    expect(postCalls()).toHaveLength(1);
    expect(stored.created).toBeDefined();
    await act(async () => {
      release();
    });
    await waitFor(() => expect(postCalls()).toHaveLength(1), WAIT);
  });
});

describe('R-020 销售退货：手工新建选择来源从订单带出明细', () => {
  it('从订单选择后取订单详情带出物料、发货数量与可退上限，可选仓库、填数量、保存草稿', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'GET sales-returns/order-options': () => page(SALES_ORDER_OPTION),
      'POST sales-returns': (call) => {
        stored.created = call.json;
        return rawReturn({
          id: 'r9',
          docNo: 'TH-20261127-0009',
          docType: 'sales',
          sourceType: 'order',
          sourceId: SALES_ORDER.id,
          ...(call.json as Raw),
        });
      },
      'GET sales-returns/r9': () =>
        rawReturn({
          id: 'r9',
          docNo: 'TH-20261127-0009',
          docType: 'sales',
          sourceType: 'order',
          sourceId: SALES_ORDER.id,
        }),
    };
    await renderAt('/sales-returns/new', sales);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.source.modeOrder }, WAIT));
    await user.click(await screen.findByRole('button', {
      name: L.source.pickOrder.replace('{{orderNo}}', SALES_ORDER.orderNo),
    }, WAIT));
    expect(await screen.findByText(SALES_ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    const qty = await screen.findByRole('textbox', {
      name: L.fields.returnQtyLine.replace('{{n}}', '1'),
    }, WAIT);
    // 来源数量是来源单据的 10；尚可退数量扣掉已退 2 是 8。
    {
      const headers = screen.getAllByRole('columnheader').map((one) => one.textContent?.trim());
      const row = screen.getByText(`${ITEM.code} ${ITEM.name}`).closest('tr');
      expect(row).not.toBeNull();
      const cells = within(row as HTMLElement).getAllByRole('cell');
      expect(cells[headers.indexOf(L.fields.qty)]).toHaveTextContent('10');
      expect(cells[headers.indexOf(L.fields.remainQty)]).toHaveTextContent('8');
    }
    expect(screen.getByText(`${ITEM.code} ${ITEM.name}`)).toBeVisible();
    expect(screen.queryByText(ITEM.id)).not.toBeInTheDocument();
    const warehouse = await screen.findByRole('combobox', {
      name: L.fields.warehouseLine.replace('{{n}}', '1'),
    }, WAIT);
    await user.click(warehouse);
    await user.click(await screen.findByRole('option', { name: WAREHOUSE.name }, WAIT));
    fireEvent.change(qty, { target: { value: '3' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));
    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toEqual({
      sourceType: 'order',
      sourceId: SALES_ORDER.id,
      remark: '',
      fileIds: [],
      lines: [{ sourceLineId: 'sol1', returnQty: 3, warehouseId: WAREHOUSE.id }],
    });
  });

  it('手机卡片上来源数量与尚可退数量都带列名', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET sales-returns/order-options': () => page(SALES_ORDER_OPTION),
    };
    const view = await renderAt('/sales-returns/new', sales);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.source.modeOrder }, WAIT));
    await user.click(await screen.findByRole('button', {
      name: L.source.pickOrder.replace('{{orderNo}}', SALES_ORDER.orderNo),
    }, WAIT));
    await screen.findByText(SALES_ORDER.orderNo, {}, WAIT);
    await waitFor(
      () => expect(view.container.querySelector('[data-slot="data-table-card-body"]')).not.toBeNull(),
      WAIT,
    );
    const card = view.container.querySelector('[data-slot="data-table-card-body"]') as HTMLElement;
    expect(within(card).getByText(L.fields.qty)).toBeVisible();
    expect(within(card).getByText(L.fields.remainQty)).toBeVisible();
    expect(within(card).getByText('10')).toBeVisible();
    expect(within(card).getByText('8')).toBeVisible();
  });
});


describe('D-220 / D-237 退货页小修', () => {
  it('订单来源尚可退数量扣掉草稿占用：显示 10 / 8，填 9 被本地拦并提示上限与已发/已退', async () => {
    const user = userEvent.setup();
    const option = {
      ...SALES_ORDER_OPTION,
      lines: [{
        ...SALES_ORDER_OPTION.lines[0],
        qty: 10,
        remainQty: 8,
        doneQty: 10,
        returnedQty: 2,
      }],
    };
    handlers = {
      ...handlers,
      'GET sales-returns/order-options': () => page(option),
    };
    const view = await renderAt('/sales-returns/new?sourceType=order&sourceId=so1', sales);
    expect(await screen.findByText(SALES_ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    const qty = await screen.findByRole('textbox', {
      name: L.fields.returnQtyLine.replace('{{n}}', '1'),
    }, WAIT);
    const table = view.container.querySelector('table') as HTMLElement;
    expect(within(table).getByText(L.fields.qty)).toBeVisible();
    expect(within(table).getByText('10')).toBeVisible();
    expect(within(table).getByText('8')).toBeVisible();
    fireEvent.change(qty, { target: { value: '9' } });
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));
    expect(await screen.findByText(
      'This line can return at most 8 (shipped 10, already returned 2).',
      {},
      WAIT,
    )).toBeVisible();
    expect(api.mock.calls.some((call) => call[0].method === 'POST')).toBe(false);
  });

  it('来源弹窗的已收/已发数量列来自同一份来源选项，不是 0', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET sales-returns/order-options': () => page(SALES_ORDER_OPTION),
    };
    await renderAt('/sales-returns/new', sales);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(await screen.findByRole('button', { name: L.source.modeOrder }, WAIT));
    const orderNo = await screen.findByText(SALES_ORDER.orderNo, {}, WAIT);
    const row = orderNo.closest('tr') as HTMLElement;
    expect(row).not.toBeNull();
    expect(screen.getByRole('columnheader', { name: L.source.done })).toBeVisible();
    expect(within(row).getByText('10')).toBeVisible();
    expect(within(row).queryByText('0')).not.toBeInTheDocument();
  });

  it('出库单来源已退 2 时新建页显示来源数量 10、尚可退 8', async () => {
    const user = userEvent.setup();
    const returnedSource = {
      ...SOURCE,
      lines: [{
        ...SOURCE.lines[0],
        qty: 10,
        remainQty: 8,
        doneQty: 10,
        returnedQty: 2,
      }],
    };
    handlers = {
      ...handlers,
      'GET sales-returns/source-options': () => page(returnedSource),
    };
    await renderAt('/sales-returns/new', sales);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(await screen.findByRole('button', {
      name: L.source.pick.replace('{{docNo}}', SOURCE.docNo),
    }, WAIT));
    const row = (await screen.findByText(`${ITEM.code} ${ITEM.name}`, {}, WAIT)).closest('tr');
    expect(row).not.toBeNull();
    const headers = screen.getAllByRole('columnheader').map((one) => one.textContent?.trim());
    const cells = within(row as HTMLElement).getAllByRole('cell');
    expect(cells[headers.indexOf(L.fields.qty)]).toHaveTextContent('10');
    expect(cells[headers.indexOf(L.fields.remainQty)]).toHaveTextContent('8');
    expect(cells[headers.indexOf(L.fields.warehouse)]).toHaveTextContent(WAREHOUSE.name);
  });
});

describe('G02 手机销售退货详情明细卡保留数量与标签', () => {
  const returnDoc = () => rawReturn({
    docType: 'sales',
    docNo: 'TH-20261127-0005',
    status: 'draft',
    lines: [{
      id: 'rl1',
      sourceLineId: 'sol1',
      itemId: ITEM.id,
      warehouseId: WAREHOUSE.id,
      batchNo: 'B1',
      qty: 10,
      remainQty: 8,
      returnQty: 2,
      note: null,
      item: { ...ITEM },
    }],
  });

  it('手机口径下三列数量都带列名且值可见', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    handlers = { ...handlers, 'GET sales-returns/r1': returnDoc };
    const view = await renderAt('/sales-returns/r1', sales);
    expect(await screen.findByText('TH-20261127-0005', {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(view.container.querySelector('[data-slot="data-table-card-body"]')).not.toBeNull(),
      WAIT,
    );
    const card = view.container.querySelector('[data-slot="data-table-card-body"]') as HTMLElement;
    for (const [label, value] of [
      [L.fields.qty, '10'],
      [L.fields.remainQty, '8'],
      [L.fields.returnQty, '2'],
    ]) {
      const term = within(card).getByText(label);
      expect(term.parentElement).toHaveTextContent(value);
    }
  });

  it('桌面口径下明细表格列不减少', async () => {
    handlers = { ...handlers, 'GET sales-returns/r1': returnDoc };
    const view = await renderAt('/sales-returns/r1', sales);
    expect(await screen.findByText('TH-20261127-0005', {}, WAIT)).toBeVisible();
    const table = view.container.querySelector('table') as HTMLElement;
    expect(table).not.toBeNull();
    for (const name of [
      L.fields.item,
      L.fields.warehouse,
      L.fields.batchNo,
      L.fields.qty,
      L.fields.remainQty,
      L.fields.returnQty,
      L.fields.note,
    ]) {
      expect(await within(table).findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
  });
});

describe('r9 片 B：退货校验定位与明细卡列名', () => {
  it('保存被拦：滚到第一个出错字段并聚焦、标 aria-invalid；选好来源后旧错清除', async () => {
    const scroll = vi.fn();
    const proto = HTMLElement.prototype as { scrollIntoView?: unknown };
    const previous = proto.scrollIntoView;
    proto.scrollIntoView = scroll;
    try {
      const user = userEvent.setup();
      await renderAt('/sales-returns/new', sales);
      await user.click(
        await screen.findByRole('button', { name: L.actions.save }, WAIT),
      );
      const message = enUS.erp.form.required;
      const sourceLabel = await screen.findByText(L.form.sourceEmpty, {}, WAIT);
      const sourceField = sourceLabel.parentElement as HTMLElement;
      await waitFor(() => {
        expect(sourceField).toHaveFocus();
        expect(sourceField).toHaveAttribute('aria-invalid', 'true');
        const described = (sourceField.getAttribute('aria-describedby') ?? '')
          .split(/\s+/u)
          .filter(Boolean);
        expect(
          described.some((id) =>
            document.getElementById(id)?.textContent?.includes(message),
          ),
        ).toBe(true);
        expect(scroll).toHaveBeenCalledWith(
          expect.objectContaining({ block: 'center' }),
        );
      }, WAIT);
      expect(api.mock.calls.some((call) => call[0].method === 'POST')).toBe(false);
      const errorId = (sourceField.getAttribute('aria-describedby') ?? '')
        .split(/\s+/u)[0]!;

      await user.click(screen.getByRole('button', { name: L.actions.pickSource }));
      await user.click(
        await screen.findByRole(
          'button',
          { name: L.source.pick.replace('{{docNo}}', SOURCE.docNo) },
          WAIT,
        ),
      );
      await waitFor(() => {
        expect(sourceField).not.toHaveAttribute('aria-invalid', 'true');
        expect(document.getElementById(errorId)).toBeNull();
      }, WAIT);
    } finally {
      if (previous === undefined) delete proto.scrollIntoView;
      else proto.scrollIntoView = previous;
    }
  });

  it('手机详情明细卡给批次号与明细备注带列名', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    handlers = {
      ...handlers,
      'GET sales-returns/r1': () => rawReturn({
        docType: 'sales',
        docNo: 'TH-20261127-0005',
        status: 'draft',
        lines: [{
          id: 'rl1',
          sourceLineId: 'sol1',
          itemId: ITEM.id,
          warehouseId: WAREHOUSE.id,
          batchNo: 'B1',
          qty: 10,
          remainQty: 8,
          returnQty: 2,
          note: '质量不好（客户退回）',
          item: { ...ITEM },
        }],
      }),
    };
    const view = await renderAt('/sales-returns/r1', sales);
    expect(await screen.findByText('TH-20261127-0005', {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(view.container.querySelector('[data-slot="data-table-card-body"]')).not.toBeNull(),
      WAIT,
    );
    const card = view.container.querySelector(
      '[data-slot="data-table-card-body"]',
    ) as HTMLElement;
    expect(within(card).getByText(L.fields.batchNo).parentElement).toHaveTextContent('B1');
    expect(within(card).getByText(L.fields.note).parentElement)
      .toHaveTextContent('质量不好（客户退回）');
  });
});
describe('R-150：来源选单弹窗点「筛选」不提交外层表单', () => {
  it('空表单：来源弹窗点「筛选」不触发外层校验，也不保存', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-returns/new', purchase);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: L.source.search }, WAIT), 'RK');
    await user.click(await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'purchase-returns/source-options' &&
              call.query?.q === 'RK',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryByText(enUS.erp.form.required)).not.toBeInTheDocument();
    expect(
      api.mock.calls.filter(
        ([call]) => call.method === 'POST' && call.path === 'purchase-returns',
      ),
    ).toEqual([]);
  });

  it('已选来源：点「筛选」不提交外层表单，已填内容不丢', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-returns/new', purchase);
    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.click(
      await screen.findByRole('button', {
        name: L.source.pick.replace('{{docNo}}', SOURCE.docNo),
      }, WAIT),
    );
    const qty = await screen.findByRole('textbox', {
      name: L.fields.returnQtyLine.replace('{{n}}', '1'),
    }, WAIT);
    fireEvent.change(qty, { target: { value: '3' } });

    await user.click(await screen.findByRole('button', { name: L.actions.pickSource }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: L.source.search }, WAIT), 'RK');
    await user.click(await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'purchase-returns/source-options' &&
              call.query?.q === 'RK',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryByText(enUS.erp.form.required)).not.toBeInTheDocument();
    expect(
      api.mock.calls.filter(
        ([call]) => call.method === 'POST' && call.path === 'purchase-returns',
      ),
    ).toEqual([]);
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(
      await screen.findByRole('textbox', {
        name: L.fields.returnQtyLine.replace('{{n}}', '1'),
      }, WAIT),
    ).toHaveValue('3');
    expect(await screen.findByText(SOURCE.docNo, {}, WAIT)).toBeVisible();
  });
});
