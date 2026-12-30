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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';

import enUS from '../../client/locales/en-US.js';
import ExpenseNewPage from '../../client/pages/expenses/new.js';
import FinanceRequestNewPage from '../../client/pages/finance-requests/new.js';
import InspectionNewPage from '../../client/pages/inspections/new.js';
import InvoiceReceiptNewPage from '../../client/pages/invoice-receipts/new.js';
import PurchaseOrderDetailPage from '../../client/pages/purchase-orders/detail/index.js';
import PurchaseOrderNewPage from '../../client/pages/purchase-orders/new.js';
import { PurchaseReturnsNewPage } from '../../client/pages/returns/new.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-021 条目 11 下游动作：采购订单详情的「退货 / 检验 / 请款 / 到票 / 付款 / 复制 / 打印」。
 * 按钮按对应的建单动作显隐；点击跳到对应单据的预填新建表单（订单 id、供应商、金额带入）；
 * 复制生成一张 draft 采购订单且不带原单的入库 / 到票 / 付款记录；打印走既有 doc-print；
 * 导出与短信提醒不出现。真实的应用 hook 与路由，只把 HTTP 换成夹具；数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-30T08:00:00.000Z';
const ORDER_NO = 'CG-20261128-0001';
const SUPPLIER = { id: 's1', code: 'SU001', name: 'Sample Supplier', status: 'active' };
const ITEM = {
  id: 'i1', code: 'M1', name: 'Sample Material', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active',
};
const RECEIPT_ROW = {
  id: 'rk1',
  docNo: 'RK-20261130-0001',
  docType: 'in',
  reason: 'purchase_receipt',
  status: 'posted',
  docDate: '2026-11-30',
  createdAt: NOW,
  updatedAt: NOW,
  warehouses: [{ id: 'w1', name: 'Main warehouse' }],
};
const PAYABLE_ROW = {
  id: 'o1',
  orderNo: ORDER_NO,
  orderDate: '2026-11-28',
  status: 'ordered',
  payableTotal: 120,
  paidAmount: 0,
  invoicedAmount: 0,
  unpaidAmount: 120,
  supplier: { id: SUPPLIER.id, code: SUPPLIER.code, name: SUPPLIER.name },
};

const orderOf = (overrides: Record<string, unknown> = {}) => ({
  id: 'o1',
  orderNo: ORDER_NO,
  status: 'ordered',
  orderDate: '2026-11-28',
  remark: 'Sample remark',
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  supplierId: SUPPLIER.id,
  supplier: SUPPLIER,
  warehouseId: 'w1',
  payableTotal: 120,
  lines: [
    {
      // 已收 5：详情页「退货」按已收数量带出明细行（R-020 的 sourceType=order 口径）。
      id: 'l1', itemId: ITEM.id, qty: 5, price: 24, receivedQty: 5,
      remainingQty: 5, taxRate: 13,
    },
  ],
  itemSummary: [],
  // 原单带一张附件：复制生成的新草稿不能把这张附件搬过去。
  files: [{ id: 'f1', name: 'quotation.pdf', contentType: 'application/pdf', size: 1024 }],
  ...overrides,
});
const NEW_ORDER = orderOf({
  id: 'o2',
  orderNo: 'CG-20261202-0009',
  status: 'draft',
  submittedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
});

const pageOf = (items: readonly unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const baseGrants = [
  grant('purchaseOrders', ['view', 'viewPrice']),
  grant('items', ['view']),
  grant('inventory', ['warehouseView']),
];
/** 七个下游动作全开的会话：各建单动作 + 入库窄读（打印取数）+ 打印动作。 */
const allActions: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('purchaseOrders', ['view', 'viewPrice', 'create']),
    grant('items', ['view']),
    // 复制 / 新建订单要按编码名称显示供应商，真实采购角色本来就有这个读动作。
    grant('suppliers', ['view']),
    grant('inventory', ['warehouseView', 'stockView']),
    grant('purchaseReturns', ['view', 'create']),
    grant('inspectionOrders', ['view', 'create']),
    grant('financeRequests', ['view', 'create']),
    grant('invoiceReceipts', ['view', 'create']),
    grant('expenses', ['view', 'create']),
    grant('docPrintPurchaseReceipt', ['print']),
  ],
};

let permissions: AuthorizationSnapshot;
let createdOrders: Record<string, unknown>[];
let createdFinance: Record<string, unknown>[];
/** 默认夹具；个别用例可以临时换掉某个端点的回包，其余仍走这里。 */
const originalApi = (call: ApiCall): unknown => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'purchase-orders/o1') return orderOf();
  if (call.path === 'purchase-orders/o2') return NEW_ORDER;
  if (call.path === 'items') return pageOf([ITEM]);
  if (call.path.startsWith('warehouses')) return pageOf([]);
  if (call.path.startsWith('suppliers/options')) return pageOf([SUPPLIER]);
  if (call.path.startsWith('suppliers/')) return SUPPLIER;
  if (call.path === 'stock-docs') return pageOf([RECEIPT_ROW]);
  if (call.path === 'person-options') return pageOf([]);
  if (call.path === 'inspections/order-options') {
    return pageOf([{
      id: 'o1',
      orderNo: ORDER_NO,
      orderDate: '2026-11-28',
      supplier: { id: SUPPLIER.id, code: SUPPLIER.code, name: SUPPLIER.name },
      lines: [{
        itemId: ITEM.id,
        item: { code: ITEM.code, name: ITEM.name, spec: null, unitCode: ITEM.unitCode },
        purchaseQty: 5,
        receivedRemainQty: 5,
      }],
    }]);
  }
  if (call.path === 'purchase-returns/order-options') {
    return pageOf([{
      id: 'o1',
      orderNo: ORDER_NO,
      orderDate: '2026-11-28',
      warehouseId: 'w1',
      updatedAt: NOW,
      lines: [{
        sourceLineId: 'l1',
        itemId: ITEM.id,
        itemCode: ITEM.code,
        itemName: ITEM.name,
        unitCode: ITEM.unitCode,
        warehouseId: 'w1',
        batchNo: '',
        qty: 5,
        remainQty: 5,
        doneQty: 5,
        returnedQty: 0,
      }],
    }]);
  }
  if (call.path === 'purchase-orders/payable') return pageOf([PAYABLE_ROW]);
  if (call.path === 'expenses/supplier-options') {
    return pageOf([{
      id: SUPPLIER.id, code: SUPPLIER.code, name: SUPPLIER.name,
      payeeAccountNo: null, payeeBankName: null, payeeBankCode: null,
    }]);
  }
  if (call.path === 'payable-recons/options') return pageOf([]);
  if (call.path === 'biz-dict/entries') return pageOf([]);
  if (call.method === 'POST' && call.path === 'purchase-orders') {
    createdOrders.push({ ...(call.json as Record<string, unknown>) });
    return NEW_ORDER;
  }
  if (
    call.method === 'POST' && (call.path === 'expenses' || call.path === 'invoice-receipts')
  ) {
    createdFinance.push({ ...(call.json as Record<string, unknown>) });
    return {
      id: 'f1', docNo: 'ZC-20261201-0001', date: '2026-12-01', status: 'draft',
      supplier: SUPPLIER, totalAmount: 88, remark: '', createdAt: NOW, updatedAt: NOW,
      lines: [],
    };
  }
  return new Response(null, { status: 404 });
};
const api = vi.fn((call: ApiCall) => originalApi(call));
const getSession = vi.fn(async () => ({ data: null }));

const callsOf = (path: string): ApiCall[] =>
  api.mock.calls.map(([call]) => call).filter((call) => call.path === path);

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/purchase-orders/:purchaseOrderId'
          element={<PurchaseOrderDetailPage />}
        />
        <Route path='/purchase-orders/new' element={<PurchaseOrderNewPage />} />
        <Route path='/purchase-returns/new' element={<PurchaseReturnsNewPage />} />
        <Route path='/inspections/new' element={<InspectionNewPage />} />
        <Route path='/finance-requests/new' element={<FinanceRequestNewPage />} />
        <Route path='/invoice-receipts/new' element={<InvoiceReceiptNewPage />} />
        <Route path='/expenses/new' element={<ExpenseNewPage />} />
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

const DETAIL_ACTIONS: readonly { name: string; href: string }[] = [
  {
    name: enUS.purchaseOrders.actions.returnDoc,
    href: '/purchase-returns/new?sourceType=order&sourceId=o1',
  },
  {
    name: enUS.purchaseOrders.actions.inspect,
    href: '/inspections/new?purchaseOrderId=o1',
  },
  {
    name: enUS.purchaseOrders.actions.requestFunds,
    href: '/finance-requests/new?amount=120',
  },
  {
    name: enUS.purchaseOrders.actions.invoice,
    href: '/invoice-receipts/new?purchaseOrderId=o1&supplierId=s1&amount=120',
  },
  {
    name: enUS.purchaseOrders.actions.pay,
    href: '/expenses/new?purchaseOrderId=o1&supplierId=s1&amount=120',
  },
  {
    name: enUS.purchaseOrders.actions.copy,
    href: '/purchase-orders/new?copyFrom=o1',
  },
  {
    name: enUS.docPrint.print,
    href: '/doc-print/purchase-receipt/RK-20261130-0001',
  },
];

beforeEach(() => {
  // mockClear 只清调用记录，不清实现：上一个用例换过的回包会漏到下一个；重置回默认夹具。
  api.mockClear();
  api.mockImplementation((call: ApiCall) => originalApi(call));
  getSession.mockClear();
  createdOrders = [];
  createdFinance = [];
});

describe('R-021 条目 11 采购订单详情下游动作', () => {
  it('动作栏按建单动作出现七个按钮，链接到各自的预填新建表单；导出与短信不出现', async () => {
    await renderAt('/purchase-orders/o1', allActions);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    for (const action of DETAIL_ACTIONS) {
      // 根组件把 Link 画成带 href 的按钮（与详情页既有动作一致）；
      // 用 button 角色查，href 仍然逐条钉住。
      const link = await screen.findByRole('button', { name: action.name }, WAIT);
      expect(link).toHaveAttribute('href', action.href);
    }
    // 旧系统动作栏里的导出与短信提醒明确不做：页面上不出现这两个词。
    expect(screen.queryByText(/Export|导出/u)).toBeNull();
    expect(screen.queryByText(/SMS|短信/u)).toBeNull();
  });

  it('打印按钮取本单最新一张未作废的入库单，作废的不算', async () => {
    // 回包按列表顺序：最新是一张已作废的入库单，第二张才是可打印的。
    const voided = {
      ...RECEIPT_ROW,
      id: 'rk0',
      docNo: 'RK-20261130-0002',
      status: 'void',
    };
    api.mockImplementation((call: ApiCall) => {
      if (call.path === 'stock-docs') return pageOf([voided, RECEIPT_ROW]);
      return originalApi(call);
    });
    await renderAt('/purchase-orders/o1', allActions);
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    const print = await screen.findByRole(
      'button', { name: enUS.docPrint.print }, WAIT,
    );
    // 必须落到未作废的 RK-20261130-0001，不是列表最前面的那个作废单。
    expect(print).toHaveAttribute(
      'href',
      `/doc-print/purchase-receipt/${RECEIPT_ROW.docNo}`,
    );
  });

  it('没有对应建单动作的会话看不到对应按钮', async () => {
    await renderAt('/purchase-orders/o1', {
      unrestricted: false,
      permissions: baseGrants,
    });
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    for (const action of DETAIL_ACTIONS) {
      expect(screen.queryByRole('button', { name: action.name })).toBeNull();
    }
    // 稳定后不再有取数：没有 stockView 与 print，入库端点也不该被问。
    expect(callsOf('stock-docs')).toHaveLength(0);
  });

  it('复制生成一张 draft 采购订单：带表头与明细，不带附件，也不带原单的入库/到票/付款记录', async () => {
    await renderAt('/purchase-orders/new?copyFrom=o1', allActions);
    // 预填：供应商与明细行来自原单。供应商名称要等选项端点回来才画得出来。
    const partnerBox = await screen.findByRole(
      'button', { name: enUS.purchaseOrders.partnerLabel }, WAIT,
    );
    await waitFor(() => expect(partnerBox).toHaveTextContent(SUPPLIER.name), WAIT);
    expect(await screen.findByDisplayValue('5', {}, WAIT)).toBeInTheDocument();

    // 保存草稿：生成的是新订单的 draft。
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.orderDocs.actions.saveDraft }, WAIT),
    );
    await waitFor(() => expect(createdOrders).toHaveLength(1), WAIT);
    const body = createdOrders[0];
    expect(body.supplierId).toBe(SUPPLIER.id);
    // 提交体逐键钉住（回包/请求体多带一个键这条就会红）：明细只有来源行的原始输入。
    expect(body.lines).toEqual([{
      itemId: ITEM.id, qty: 5, price: 24,
      deliveryDate: null, taxRate: 13, taxExcludedPrice: null, note: null,
      // RS-SAL-005：复制走的编辑通道会显式送 null，清掉加片前的旧值。
      unitRelation: null, baseQty: null, auxUnit: null,
    }]);
    // 复制不带原单的附件；入库 / 到票 / 付款是别的表，新建订单根本不发它们的请求。
    expect(body.fileIds).toEqual([]);
    expect(callsOf('stock-docs')).toHaveLength(0);
    expect(callsOf('invoice-receipts')).toHaveLength(0);
    expect(callsOf('expenses')).toHaveLength(0);

    // 保存后落到新订单的详情：入库页签取数按新订单 id，回包为空（没有跟着搬过来的记录）。
    expect(await screen.findByText(NEW_ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    await waitFor(() => {
      expect(callsOf('stock-docs').at(-1)?.query?.sourceId).toBe('o2');
    }, WAIT);
  });
});

describe('R-021 条目 11 预填新建表单', () => {
  it('检验单新建按 purchaseOrderId 预填订单与明细行', async () => {
    await renderAt('/inspections/new?purchaseOrderId=o1', {
      unrestricted: false,
      permissions: [
        grant('inspectionOrders', ['view', 'create']),
        grant('bizOptions', ['view']),
      ],
    });
    // 订单输入框是只读的：预填后直接显示单号，不再手点「选订单」。
    expect(
      await screen.findByDisplayValue(ORDER_NO, {}, WAIT),
    ).toBeInTheDocument();
    // 明细行跟着带出来：收货数量默认填满尚可收货数量 5（三个只读算列同值，按名称取收货数量）。
    expect(
      await screen.findByRole('textbox', {
        name: enUS.inspections.fields.receivedQtyLine.replace('{{n}}', '1'),
      }, WAIT),
    ).toHaveValue('5');
  });

  it('退货单新建按 sourceType=order&sourceId 预填来源与明细行', async () => {
    await renderAt('/purchase-returns/new?sourceType=order&sourceId=o1', {
      unrestricted: false,
      permissions: [
        grant('purchaseReturns', ['view', 'create']),
        grant('purchaseOrders', ['view']),
        grant('bizOptions', ['view']),
      ],
    });
    // 来源栏预填后直接显示订单号（来源栏是文字，不是输入框）。
    expect(await screen.findByText(ORDER_NO, {}, WAIT)).toBeInTheDocument();
    // 明细行跟着带出来：来源行数量快照 5 与尚可退数量 5 各画一次（退货数量输入留空）。
    expect(await screen.findAllByText('5', {}, WAIT)).toHaveLength(2);
    expect(screen.queryByDisplayValue('5')).toBeNull();
  });

  it('到票记录新建按 purchaseOrderId+supplierId+amount 预填上游订单、供应商与金额', async () => {
    let created: Record<string, unknown> | undefined;
    const saveInvoice = async (): Promise<void> => {
      await userEvent.click(
        await screen.findByRole('button', { name: enUS.finance.saveDraft }, WAIT),
      );
      await waitFor(() => expect(createdFinance).toHaveLength(1), WAIT);
      created = createdFinance[0];
    };
    await renderAt('/invoice-receipts/new?purchaseOrderId=o1&supplierId=s1&amount=88', {
      unrestricted: false,
      permissions: [
        grant('invoiceReceipts', ['view', 'create']),
        grant('bizDict', ['view']),
        grant('bizOptions', ['view']),
      ],
    });
    // 供应商与上游订单的名称等选项端点回来才画得出来：等到标签落定再断言。
    const supplierBox = await screen.findByRole(
      'combobox', { name: enUS.finance.supplier }, WAIT,
    );
    await waitFor(() => expect(supplierBox).toHaveTextContent(SUPPLIER.name), WAIT);
    const orderBox = await screen.findByRole(
      'combobox', { name: enUS.finance.upstreamOrder }, WAIT,
    );
    await waitFor(() => expect(orderBox).toHaveTextContent(ORDER_NO), WAIT);
    // AmountField 失焦时按两位小数补位显示。
    expect(
      await screen.findByRole('textbox', { name: enUS.finance.invoiceAmount }, WAIT),
    ).toHaveValue('88.00');
    await saveInvoice();
    expect(created).toMatchObject({
      supplierId: SUPPLIER.id,
      bindMode: 'purchase_order',
      lines: [{ purchaseOrderId: 'o1', amount: 88 }],
    });
  });

  it('付款记录新建按同样的三个参数预填并保存', async () => {
    await renderAt('/expenses/new?purchaseOrderId=o1&supplierId=s1&amount=88', {
      unrestricted: false,
      permissions: [
        grant('expenses', ['view', 'create']),
        grant('bizDict', ['view']),
        grant('bizOptions', ['view']),
      ],
    });
    const supplierBox = await screen.findByRole(
      'combobox', { name: enUS.finance.supplier }, WAIT,
    );
    await waitFor(() => expect(supplierBox).toHaveTextContent(SUPPLIER.name), WAIT);
    await userEvent.click(
      await screen.findByRole('button', { name: enUS.finance.saveDraft }, WAIT),
    );
    await waitFor(() => expect(createdFinance).toHaveLength(1), WAIT);
    expect(createdFinance[0]).toMatchObject({
      supplierId: SUPPLIER.id,
      bindMode: 'purchase_order',
      lines: [{ purchaseOrderId: 'o1', amount: 88 }],
    });
  });

  it('请款单新建按 amount 预填金额', async () => {
    await renderAt('/finance-requests/new?amount=88', {
      unrestricted: false,
      permissions: [
        grant('financeRequests', ['view', 'create']),
        grant('bizDict', ['view']),
        grant('bizOptions', ['view']),
      ],
    });
    expect(
      await screen.findByRole('textbox', { name: enUS.financeRequestDocs.fields.amount }, WAIT),
    ).toHaveValue('88.00');
  });
});
