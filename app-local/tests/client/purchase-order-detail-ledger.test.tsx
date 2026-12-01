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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';

import enUS from '../../client/locales/en-US.js';
import PurchaseOrderDetailPage from '../../client/pages/purchase-orders/detail/index.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-021 条目 11（差距表第 1 条）：采购订单详情的五个台账页签。
 * 页签按会话**已有**的读动作显隐（条目 11 不扩授权），取数走既有列表端点加可选筛选参数；
 * 销售订单的详情分支不挂这些页签。真实的应用 hook 与路由，只把 HTTP 换成夹具；数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-30T08:00:00.000Z';

const ORDER = {
  id: 'o1',
  orderNo: 'CG-20261128-0001',
  status: 'ordered',
  orderDate: '2026-11-28',
  remark: 'Sample remark',
  submittedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  supplierId: 's1',
  supplier: { id: 's1', code: 'SU001', name: 'Sample Supplier', status: 'active' },
  warehouseId: 'w1',
  lines: [
    { id: 'l1', itemId: 'i1', qty: 5, receivedQty: 0, remainingQty: 5 },
  ],
  itemSummary: [],
};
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
const INVOICE_ROW = {
  id: 'iv1',
  docNo: 'FP-20261130-0001',
  date: '2026-11-30',
  status: 'draft',
  bindMode: 'purchase_order',
  supplier: { id: 's1', code: 'SU001', name: 'Sample Supplier' },
  totalAmount: 120,
  createdAt: NOW,
  updatedAt: NOW,
};
const PAYMENT_ROW = {
  id: 'zc1',
  docNo: 'ZC-20261130-0001',
  date: '2026-11-30',
  status: 'confirmed',
  bindMode: 'purchase_order',
  supplier: { id: 's1', code: 'SU001', name: 'Sample Supplier' },
  totalAmount: 80,
  createdAt: NOW,
  updatedAt: NOW,
};
const INSPECTION_ROW = {
  id: 'jy1',
  docNo: 'JY-20261130-0001',
  inspectionDate: '2026-11-30',
  scene: 'iqc',
  status: 'pending',
  verdict: null,
  purchaseOrder: { id: 'o1', orderNo: ORDER.orderNo, orderDate: '2026-11-28' },
  supplier: { id: 's1', code: 'SU001', name: 'Sample Supplier' },
  remark: '',
  createdAt: NOW,
  updatedAt: NOW,
  itemSummary: [],
  createdBy: null,
};
const RETURN_ROW = {
  id: 'th1',
  docNo: 'XT-20261130-0001',
  docType: 'purchase',
  sourceType: 'order',
  sourceId: 'o1',
  status: 'draft',
  partner: { id: 's1', code: 'SU001', name: 'Sample Supplier' },
  remark: '',
  createdAt: NOW,
  updatedAt: NOW,
};

const pageOf = (items: readonly unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const baseGrants = [
  grant('purchaseOrders', ['view']),
  grant('items', ['view']),
  grant('inventory', ['warehouseView']),
];
const allLedgerGrants: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    ...baseGrants,
    grant('inventory', ['warehouseView', 'stockView']),
    grant('invoiceReceipts', ['view']),
    grant('expenses', ['view']),
    grant('inspectionOrders', ['view']),
    grant('purchaseReturns', ['view']),
  ],
};

/** 五个页签各自的取数路径与夹具行；顺序与设计的五页签一致。 */
const LEDGER = [
  { tab: 'receipt', path: 'stock-docs', row: RECEIPT_ROW, docNo: RECEIPT_ROW.docNo },
  { tab: 'invoice', path: 'invoice-receipts', row: INVOICE_ROW, docNo: INVOICE_ROW.docNo },
  { tab: 'payment', path: 'expenses', row: PAYMENT_ROW, docNo: PAYMENT_ROW.docNo },
  { tab: 'inspection', path: 'inspections', row: INSPECTION_ROW, docNo: INSPECTION_ROW.docNo },
  { tab: 'return', path: 'purchase-returns', row: RETURN_ROW, docNo: RETURN_ROW.docNo },
] as const;

let permissions: AuthorizationSnapshot;
const api = vi.fn((call: ApiCall) => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path === 'purchase-orders/o1') return ORDER;
  if (call.path === 'sales-orders/o1') return { ...ORDER, customerId: 's1', supplier: undefined, supplierId: undefined };
  if (call.path === 'items') return pageOf([ITEM]);
  if (call.path.startsWith('warehouses')) return pageOf([]);
  for (const entry of LEDGER) {
    if (call.path === entry.path && call.method === 'GET') return pageOf([entry.row]);
  }
  return new Response(null, { status: 404 });
});
const getSession = vi.fn(async () => ({ data: null }));

const callsOf = (path: string): ApiCall[] =>
  api.mock.calls.map(([call]) => call).filter((call) => call.path === path);

async function renderDetail(
  route: string,
  grants: AuthorizationSnapshot,
) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/purchase-orders/:purchaseOrderId'
          element={<PurchaseOrderDetailPage />}
        />
        <Route
          path='/sales-orders/:salesOrderId'
          element={<SalesOrderDetailPage />}
        />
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
});

describe('R-021 条目 11 采购订单五个台账页签', () => {
  it('依次点五个页签，各自按设计的筛选参数取数并列出本订单的单据号', async () => {
    await renderDetail('/purchase-orders/o1', allLedgerGrants);
    // 先等到详情装配出来，不拿加载中的空状态冒充稳定态。
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();

    for (const entry of LEDGER) {
      const tabName = enUS.purchaseOrders.ledger[entry.tab];
      const tab = await screen.findByRole('tab', { name: tabName }, WAIT);
      await userEvent.click(tab);
      // 先等到面板内容真的出现（单据号只在台账表里画），再查表与请求。
      expect(await screen.findByText(entry.docNo, {}, WAIT)).toBeVisible();
      // 只在台账面板自己那张表里查：详情页还有操作日志等其他表。
      const panel = screen.getByTestId(`purchase-ledger-panel-${entry.tab}`);
      const table = within(panel).getByRole('table');
      expect(within(table).getByText(entry.docNo)).toBeVisible();
      const request = callsOf(entry.path).at(-1);
      expect(request, `点「${tabName}」应当请求 ${entry.path}`).toBeDefined();
      if (entry.tab === 'receipt') {
        expect(request?.query?.sourceType).toBe('purchase_order');
        expect(request?.query?.sourceId).toBe('o1');
      } else {
        expect(request?.query?.purchaseOrderId).toBe('o1');
      }
    }
  });

  it('入库页签按回包画行：回包里有几行就画几行，不带别家的单据', async () => {
    await renderDetail('/purchase-orders/o1', allLedgerGrants);
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole(
      'tab', { name: enUS.purchaseOrders.ledger.receipt }, WAIT,
    ));
    expect(await screen.findByText(RECEIPT_ROW.docNo, {}, WAIT)).toBeVisible();
    const table = within(
      screen.getByTestId('purchase-ledger-panel-receipt'),
    ).getByRole('table');
    // 一行数据 + 表头行；回包多带一行（别家订单）时这条会红。
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText('Main warehouse')).toBeVisible();
  });

  it('没有对应读动作的会话看不到对应页签，也不发那条请求', async () => {
    await renderDetail('/purchase-orders/o1', {
      unrestricted: false,
      permissions: [
        ...baseGrants,
        // 只有入库的窄读：其余四个页签应当一个都不出现。
        grant('inventory', ['warehouseView', 'stockView']),
      ],
    });
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    // 这个会话持入库窄读：入库页签在，其余四个不在。
    expect(await screen.findByRole(
      'tab', { name: enUS.purchaseOrders.ledger.receipt }, WAIT,
    )).toBeInTheDocument();
    for (const name of ['invoice', 'payment', 'inspection', 'return'] as const) {
      expect(screen.queryByRole('tab', { name: enUS.purchaseOrders.ledger[name] }))
        .toBeNull();
    }
    // 稳定后再断言不发请求：其余四个端点一条都不该发。
    expect(callsOf('invoice-receipts')).toHaveLength(0);
    expect(callsOf('expenses')).toHaveLength(0);
    expect(callsOf('inspections')).toHaveLength(0);
    expect(callsOf('purchase-returns')).toHaveLength(0);

    await userEvent.click(await screen.findByRole(
      'tab', { name: enUS.purchaseOrders.ledger.receipt }, WAIT,
    ));
    expect(await screen.findByText(RECEIPT_ROW.docNo, {}, WAIT)).toBeVisible();
    expect(callsOf('invoice-receipts')).toHaveLength(0);
    expect(callsOf('expenses')).toHaveLength(0);
    expect(callsOf('inspections')).toHaveLength(0);
    expect(callsOf('purchase-returns')).toHaveLength(0);
  });

  it('没有任何台账读动作的会话看到的是原详情，没有页签栏', async () => {
    await renderDetail('/purchase-orders/o1', {
      unrestricted: false,
      permissions: baseGrants,
    });
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    for (const entry of LEDGER) {
      expect(screen.queryByRole('tab', { name: enUS.purchaseOrders.ledger[entry.tab] }))
        .toBeNull();
      expect(callsOf(entry.path)).toHaveLength(0);
    }
    // 表头与明细照旧画在页面上（页签栏没了，内容不能跟着丢）。
    expect(screen.getByText(enUS.orderDocs.form.header)).toBeInTheDocument();
  });

  it('销售订单详情不挂台账页签，也不发五个端点的请求', async () => {
    await renderDetail('/sales-orders/o1', {
      unrestricted: false,
      permissions: [
        grant('salesOrders', ['view']),
        grant('items', ['view']),
        grant('inventory', ['warehouseView', 'stockView']),
        grant('invoiceReceipts', ['view']),
        grant('expenses', ['view']),
        grant('inspectionOrders', ['view']),
        grant('purchaseReturns', ['view']),
      ],
    });
    expect(await screen.findByText(ORDER.orderNo, {}, WAIT)).toBeInTheDocument();
    for (const entry of LEDGER) {
      expect(screen.queryByRole('tab', { name: enUS.purchaseOrders.ledger[entry.tab] }))
        .toBeNull();
    }
    await waitFor(() => {
      for (const entry of LEDGER) expect(callsOf(entry.path)).toHaveLength(0);
    }, WAIT);
  });
});
