import { apiClientToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PurchaseOrderDetailPage from '../../client/pages/purchase-orders/detail/index.js';
import PurchaseOrdersPage from '../../client/pages/purchase-orders/index.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-PUR-014/015/019/020 的采购订单列表与详情缺口。真实应用 hook 与路由，
 * 只把 HTTP 与浏览器 CSV 下载换成替身；数据一律编造，不来自客户。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-12-01T08:00:00.000Z';
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };

const csv = vi.hoisted(() => ({
  download: vi.fn<(filename: string, content: string) => void>(),
}));
vi.mock('../../client/components/erp/list-import-export-csv.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../client/components/erp/list-import-export-csv.js')
    >();
  return { ...actual, downloadCsv: csv.download };
});

const ITEM = {
  id: 'i1',
  code: 'M-77',
  name: 'Bearing Assembly',
  spec: 'SPEC-B',
  itemType: 'material',
  categoryCode: 'CAT-901',
  barcode: 'BC-772901',
  brand: 'Sample Brand',
  manufacturerModel: 'MDL-77',
  englishName: 'Bearing Assembly EN',
  unitCode: 'PCS',
  status: 'active',
};
/** 类目字典：服务端从根拼到它自己，页面用「 / 」连起来显示。 */
const CATEGORY = {
  id: 'c1',
  code: 'CAT-901',
  name: 'Bearings',
  parentId: null,
  sort: 0,
  status: 'active',
  path: [
    { code: 'CAT-100', name: 'Mechanical' },
    { code: 'CAT-901', name: 'Bearings' },
  ],
};
const PURCHASE_ORDER = {
  id: 'po1',
  orderNo: 'CG-20261201-0001',
  orderDate: '2026-12-01',
  status: 'draft',
  remark: 'Sample remark',
  submittedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  sourceSystem: null,
  sourceKey: null,
  supplierId: 's1',
  supplier: { id: 's1', code: 'SU-1', name: 'Sample Supplier', status: 'active' },
  itemSummary: [
    { code: ITEM.code, name: ITEM.name, spec: ITEM.spec, unitCode: ITEM.unitCode },
  ],
  latestDeliveryDate: null,
  projectCode: null,
  totalQty: 5,
  taxIncludedTotal: 1358.02,
  payableTotal: 1234.56,
};
const SALES_ORDER = {
  ...PURCHASE_ORDER,
  id: 'so1',
  orderNo: 'XS-20261201-0001',
  customerId: 'c1',
  customer: { id: 'c1', code: 'CU-1', name: 'Sample Customer', status: 'active' },
  supplierId: undefined,
  supplier: undefined,
  paidAmount: 3,
  receivedAmount: 88.5,
};
const PURCHASE_DETAIL = {
  ...PURCHASE_ORDER,
  status: 'ordered',
  submittedAt: NOW,
  paidAmount: 66.5,
  deliveryAddress: '18 Sample Road, Building 5',
  settlementCode: 'cash',
  settlementLabel: 'Cash on delivery',
  lines: [
    {
      id: 'l1',
      itemId: ITEM.id,
      qty: 5,
      receivedQty: 0,
      remainingQty: 5,
      doneQty: 0,
      taxRate: 13,
      deliveryDate: null,
    },
  ],
};
const SALES_DETAIL = {
  ...PURCHASE_DETAIL,
  id: 'so1',
  orderNo: SALES_ORDER.orderNo,
  customerId: 'c1',
  customer: SALES_ORDER.customer,
  supplierId: undefined,
  supplier: undefined,
};

const pageOf = (...rows: Record<string, unknown>[]) => ({
  items: rows, total: rows.length, page: 1, pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });

let permissions: AuthorizationSnapshot;
const api = vi.fn((call: ApiCall) => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.method !== 'GET') return notFound();
  if (call.path === 'purchase-orders') return pageOf(PURCHASE_ORDER);
  if (call.path === 'sales-orders') return pageOf(SALES_ORDER);
  if (call.path === 'sales-orders/summary')
    return { pageTotal: 0, allTotal: 0, count: 1 };
  if (call.path === 'purchase-orders/po1') return PURCHASE_DETAIL;
  if (call.path === 'sales-orders/so1') return SALES_DETAIL;
  if (call.path === 'items') return pageOf(ITEM);
  if (call.path === 'item-categories') return pageOf(CATEGORY);
  return pageOf();
});
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(
  route: string,
  grants: AuthorizationSnapshot = manager,
) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/purchase-orders' element={<PurchaseOrdersPage />} />
        <Route
          path='/purchase-orders/:purchaseOrderId'
          element={<PurchaseOrderDetailPage />}
        />
        <Route path='/sales-orders' element={<SalesOrdersPage />} />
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

/** CSV 首行是列标签；末尾 CRLF，trimEnd 后按行拆就是 1 行表头 + N 行数据。 */
function csvParts(content: string): { labels: string[]; rows: string[] } {
  const [labels, ...rows] = content.replace(/^\uFEFF/u, '').trimEnd().split('\r\n');
  return { labels: labels.split(','), rows };
}

/** sr-only 的行操作列不是数据列，导出不该带它。 */
function visibleHeaders(): string[] {
  return screen.getAllByRole('columnheader')
    .map((header) => header.textContent?.trim() ?? '')
    .filter((label) => label !== '' && label !== enUS.erp.fields.actions);
}

function columnHeaders(): string[] {
  return screen.getAllByRole('columnheader')
    .map((header) => header.textContent?.trim() ?? '');
}

beforeEach(() => {
  csv.download.mockClear();
  api.mockClear();
  getSession.mockClear();
});

describe('RS-PUR-020 采购订单列表导入导出', () => {
  it('有导出按钮，点击生成 purchaseOrders.csv；表头与可见列一致，没有导入入口', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-orders');
    // 真的等到列表行装配出来，再断言按钮与列，不拿骨架态冒充稳定态。
    expect(await screen.findByText(PURCHASE_ORDER.orderNo, {}, WAIT))
      .toBeInTheDocument();

    const exportButton = await screen.findByRole(
      'button', { name: enUS.erp.listExport }, WAIT,
    );
    // IMPORT_KINDS 没有 purchaseOrders，这一页只有导出。
    expect(screen.queryByRole('button', { name: enUS.erp.listImport })).toBeNull();
    await user.click(exportButton);

    await waitFor(() => expect(csv.download).toHaveBeenCalledTimes(1), WAIT);
    const [filename, content] = csv.download.mock.calls[0]!;
    expect(filename).toBe('purchaseOrders.csv');
    const { labels, rows } = csvParts(content);
    expect(labels).toEqual(visibleHeaders());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(PURCHASE_ORDER.orderNo);
  });

  it('没有订单 view 权限时不画导出按钮', async () => {
    await renderAt('/purchase-orders', { unrestricted: false, permissions: [] });
    await screen.findByRole(
      'columnheader', { name: enUS.orderDocs.fields.orderNo }, WAIT,
    );
    expect(screen.queryByRole('button', { name: enUS.erp.listExport })).toBeNull();
  });
});

describe('RS-PUR-019 采购订单列表金额列', () => {
  it('列表有物品概要与优惠后金额列，金额与详情读同一个 payableTotal', async () => {
    await renderAt('/purchase-orders');
    expect(await screen.findByText(PURCHASE_ORDER.orderNo, {}, WAIT))
      .toBeInTheDocument();

    expect(screen.getByRole('columnheader', {
      name: enUS.orderDocs.fields.itemSummary,
    })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', {
      name: enUS.purchaseOrders.payableLabel,
    })).toBeInTheDocument();
    expect(screen.getByText(ITEM.name)).toBeInTheDocument();
    expect(screen.getByText('¥1,234.56')).toBeInTheDocument();
  });
});

describe('RS-PUR-014/015 采购订单详情', () => {
  it('保存后详情回显交付地址与结算方式', async () => {
    await renderAt('/purchase-orders/po1');
    expect(await screen.findByText(PURCHASE_ORDER.orderNo, {}, WAIT))
      .toBeInTheDocument();
    expect(screen.getByText(PURCHASE_DETAIL.deliveryAddress)).toBeInTheDocument();
    expect(screen.getByText(PURCHASE_DETAIL.settlementLabel)).toBeInTheDocument();
  });

  it('采购明细有五列物品属性，类目显示层级路径', async () => {
    await renderAt('/purchase-orders/po1');
    expect(await screen.findAllByText(ITEM.code, {}, WAIT)).not.toHaveLength(0);

    const headers = columnHeaders();
    expect(headers).toContain(enUS.orderDocs.fields.brand);
    expect(headers).toContain(enUS.orderDocs.fields.manufacturerModel);
    expect(headers).toContain(enUS.orderDocs.fields.englishName);
    expect(headers).toContain(enUS.orderDocs.fields.category);
    expect(headers).toContain(enUS.orderDocs.fields.barcode);
    expect(screen.getByText(ITEM.brand)).toBeInTheDocument();
    expect(screen.getByText(ITEM.manufacturerModel)).toBeInTheDocument();
    expect(screen.getByText(ITEM.englishName)).toBeInTheDocument();
    expect(screen.getByText('Mechanical / Bearings')).toBeInTheDocument();
    expect(screen.getByText(ITEM.barcode)).toBeInTheDocument();
  });
});

describe('回归：销售侧行为不变', () => {
  it('销售列表仍导出 salesOrders.csv，表头与可见列一致', async () => {
    const user = userEvent.setup();
    await renderAt('/sales-orders');
    expect(await screen.findByText(SALES_ORDER.orderNo, {}, WAIT))
      .toBeInTheDocument();

    const exportButton = await screen.findByRole(
      'button', { name: enUS.erp.listExport }, WAIT,
    );
    await user.click(exportButton);
    await waitFor(() => expect(csv.download).toHaveBeenCalledTimes(1), WAIT);
    const [filename, content] = csv.download.mock.calls[0]!;
    expect(filename).toBe('salesOrders.csv');
    const { labels, rows } = csvParts(content);
    expect(labels).toEqual(visibleHeaders());
    expect(labels).toContain(enUS.salesOrders.paidLabel);
    const paidIndex = labels.indexOf(enUS.salesOrders.paidLabel);
    expect(rows[0]!.split(',')[paidIndex]).toBe('88.5');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(SALES_ORDER.orderNo);
  });

  it('采购订单详情仍读采购侧的 paidAmount 显示已付金额', async () => {
    await renderAt('/purchase-orders/po1');
    expect(await screen.findByText(PURCHASE_ORDER.orderNo, {}, WAIT))
      .toBeInTheDocument();
    expect(screen.getByText(enUS.purchaseOrders.paidLabel)).toBeVisible();
    expect(screen.getByText('¥66.50')).toBeVisible();
  });

  it('RS-SAL-005：销售详情同样出现五列物品属性', async () => {
    await renderAt('/sales-orders/so1');
    expect(await screen.findByText(SALES_ORDER.orderNo, {}, WAIT))
      .toBeInTheDocument();
    expect((await screen.findAllByText(ITEM.code, {}, WAIT)).length)
      .toBeGreaterThan(0);

    const headers = columnHeaders();
    expect(headers).toContain(enUS.orderDocs.fields.brand);
    expect(headers).toContain(enUS.orderDocs.fields.manufacturerModel);
    expect(headers).toContain(enUS.orderDocs.fields.englishName);
    expect(headers).toContain(enUS.orderDocs.fields.category);
    expect(headers).toContain(enUS.orderDocs.fields.barcode);
    expect(screen.getByText(ITEM.brand)).toBeInTheDocument();
    expect(screen.getByText(ITEM.manufacturerModel)).toBeInTheDocument();
    expect(screen.getByText(ITEM.englishName)).toBeInTheDocument();
    expect(screen.getByText('Mechanical / Bearings')).toBeInTheDocument();
    expect(screen.getByText(ITEM.barcode)).toBeInTheDocument();
  });
});
