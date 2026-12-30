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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';
import SalesOrderNewPage from '../../client/pages/sales-orders/new.js';
import PurchaseOrderDetailPage from '../../client/pages/purchase-orders/detail/index.js';
import PurchaseOrdersPage from '../../client/pages/purchase-orders/index.js';
import PurchaseOrderNewPage from '../../client/pages/purchase-orders/new.js';
import { today } from '../../client/pages/orders/model.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-022 复刻补齐（第三批）RS-SAL-008：销售订单新建页的「连续新建」。
 * 真实的应用 hook 与路由容器，只把 HTTP 换成夹具；示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-12-02T08:00:00.000Z';
const ITEM = {
  id: 'i1', code: 'M2612110001', name: 'Sample Plate', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active',
};
const PARTNER = { id: 'c1', code: 'CU-1', name: 'Sample Customer', status: 'active' };
const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Main warehouse', status: 'active' };
const PERSON = { userId: 'u1', name: 'Sample Seller', departmentId: null, departmentName: null };

const page = (...items: unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});
const writer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('salesOrders', ['view', 'create', 'update']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('customers', ['view']),
    grant('bizOptions', ['view']),
    grant('bizDict', ['view']),
  ],
};

const order = (overrides: Record<string, unknown> = {}) => ({
  id: 'o9',
  orderNo: 'XS-20261202-0009',
  status: 'draft',
  orderDate: '2026-12-02',
  remark: '',
  submittedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  customerId: PARTNER.id,
  customer: PARTNER,
  salesPartyCode: null,
  salesParty: null,
  lines: [],
  ...overrides,
});

let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: writer } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname}</span>;
}

async function renderAt(route: string) {
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/sales-orders' element={<SalesOrdersPage />}>
          <Route path='new' element={<SalesOrderNewPage />} />
          <Route path=':salesOrderId' element={<SalesOrderDetailPage />} />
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

const posts = (): ApiCall[] =>
  api.mock.calls.map(([call]) => call).filter((call) => call.method === 'POST' && call.path === 'sales-orders');

const PICKER_FIELDS = new Set([
  'Customer', 'Supplier', 'Warehouse', 'Item, line 1',
]);

async function choose(name: string, option: string): Promise<void> {
  const itemLine = /^Item, line \d+$/u.test(name);
  if (PICKER_FIELDS.has(name) || itemLine) {
    // 两步录入：点「添加明细」已经打开物料选择器，此时直接选行；换物料才点行内按钮。
    if (!itemLine || screen.queryByRole('dialog') === null) {
      await userEvent.click(await screen.findByRole('button', { name }, WAIT));
    }
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const candidates = [option];
    const space = option.indexOf(' ');
    if (space > 0) candidates.push(option.slice(space + 1));
    const row = candidates
      .map((text) => within(dialog).queryByText(text))
      .find((found) => found !== null);
    expect(row).toBeDefined();
    await userEvent.click(row as HTMLElement);
    await userEvent.click(
      within(dialog).getByRole('button', { name: enUS.erp.partyPick.pick }),
    );
    return;
  }
  await userEvent.click(await screen.findByRole('combobox', { name }, WAIT));
  await userEvent.click(await screen.findByRole('option', { name: option }, WAIT));
}

/** 填一张最小可保存的单：客户、仓库、一行物料与数量（经办人固定为登录人，不在新建页选）。 */
async function fillOnce(): Promise<void> {
  await choose('Customer', `${PARTNER.code} ${PARTNER.name}`);
  await choose('Warehouse', `${WAREHOUSE.code} ${WAREHOUSE.name}`);
  await userEvent.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
  await choose('Item, line 1', `${ITEM.code} ${ITEM.name}`);
  await userEvent.type(
    await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    '2',
  );
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  api.mockImplementation((call: ApiCall) =>
    call.path === 'authorization/permissions' ? { data: writer } : answer(call),
  );
  handlers = {
    'GET items': () => page(ITEM),
    'GET items/options': () => page({ ...ITEM, unit: 'KG' }),
    'GET customers/options': () => page(PARTNER),
    'GET warehouses': () => page(WAREHOUSE),
    'GET person-options': () => page(PERSON),
    'GET biz-dict/entries': () => page(),
    'GET sales-orders': () => page(),
    'GET sales-orders/o9': () => order(),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RS-SAL-008 连续新建', () => {
  it('is checked by default on the sales order new page', async () => {
    await renderAt('/sales-orders/new');
    const checkbox = await screen.findByRole(
      'checkbox', { name: 'Continue creating' }, WAIT,
    );
    expect(checkbox).toBeChecked();
  });

  it('stays on the new page after saving and keeps the header defaults, clearing the customer and lines', async () => {
    const created: Record<string, unknown>[] = [];
    handlers = {
      ...handlers,
      'POST sales-orders': (call) => {
        created.push(call.json as Record<string, unknown>);
        return order();
      },
    };
    await renderAt('/sales-orders/new');
    expect(
      await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT),
    ).toBeChecked();

    await fillOnce();
    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(posts()).toHaveLength(1), WAIT);
    expect(created[0]).toMatchObject({
      warehouseId: WAREHOUSE.id,
      lines: [{ itemId: ITEM.id, qty: 2 }],
    });
    // 新建页不再送经办人：服务端按当前登录人缺省，界面也不给选。
    expect(created[0]).not.toHaveProperty('handlerUserId');
    // 留在新建页，而不是进详情。
    expect(screen.getByTestId('location')).toHaveTextContent('/sales-orders/new');

    // 表头默认值保留：仓库还在；客户与明细清空。
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Warehouse' }))
        .toHaveTextContent(`${WAREHOUSE.code} ${WAREHOUSE.name}`),
      WAIT,
    );
    expect(
      screen.queryByRole('combobox', { name: 'Salesperson' }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Customer' })).not.toHaveTextContent(PARTNER.name);
    expect(screen.queryByRole('button', { name: 'Item, line 1' })).toBeNull();
    // 日期回到今天（表头默认值）。
    expect(screen.getByRole('textbox', { name: 'Order date' })).toHaveValue(today());
  });

  it('goes to the new order detail when the checkbox is unchecked', async () => {
    handlers = {
      ...handlers,
      'POST sales-orders': () => order(),
    };
    await renderAt('/sales-orders/new');
    const checkbox = await screen.findByRole(
      'checkbox', { name: 'Continue creating' }, WAIT,
    );
    await userEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();

    await fillOnce();
    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/sales-orders/o9'),
      WAIT,
    );
    expect(await screen.findByText('XS-20261202-0009', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'Continue creating' })).toBeNull();
  });
});

/**
 * R-021 复刻补齐（第三批）RS-PUR-018：采购订单新建页的「连续新建」。
 * 与销售共用同一个公共勾选框，但采购默认不勾选；勾选保存后留在新建页，
 * 保留供应商 / 仓库 / 经办人 / 结算方式，取消勾选保存后进详情。
 */
describe('RS-PUR-018 采购订单连续新建', () => {
  const PURCHASE_PARTNER = {
    id: 's1', code: 'SU001', name: 'Sample Supplier', status: 'active',
  };
  const PURCHASE_ORDER = order({
    id: 'p9',
    orderNo: 'CG-20261202-0009',
    supplierId: PURCHASE_PARTNER.id,
    supplier: PURCHASE_PARTNER,
  });
  const purchaseGrants: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      grant('purchaseOrders', ['view', 'create', 'update']),
      grant('suppliers', ['view']),
      grant('items', ['view']),
      grant('inventory', ['warehouseView']),
      grant('bizOptions', ['view']),
      grant('bizDict', ['view']),
    ],
  };

  async function renderPurchaseAt(route: string) {
    return renderWithApp(
      <AuthenticationProvider>
        <LocationProbe />
        <Routes>
          <Route path='/purchase-orders' element={<PurchaseOrdersPage />}>
            <Route path='new' element={<PurchaseOrderNewPage />} />
            <Route path=':purchaseOrderId' element={<PurchaseOrderDetailPage />} />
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

  const purchasePosts = (): ApiCall[] =>
    api.mock.calls.map(([call]) => call).filter((call) => call.method === 'POST' && call.path === 'purchase-orders');

  /** 填一张最小可保存的采购单：供应商、仓库、结算方式、一行物料与数量。 */
  async function fillPurchaseOnce(): Promise<void> {
    await choose('Supplier', `${PURCHASE_PARTNER.code} ${PURCHASE_PARTNER.name}`);
    await choose('Warehouse', `${WAREHOUSE.code} ${WAREHOUSE.name}`);
    await choose('Settlement method', 'Cash on delivery');
    await userEvent.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await choose('Item, line 1', `${ITEM.code} ${ITEM.name}`);
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
      '2',
    );
  }

  beforeEach(() => {
    api.mockClear();
    getSession.mockClear();
    handlers = {
      'GET items': () => page(ITEM),
      'GET items/options': () => page({ ...ITEM, unit: 'KG' }),
      'GET suppliers/options': () => page(PURCHASE_PARTNER),
      'GET suppliers/s1': () => ({ ...PURCHASE_PARTNER, contacts: [], entity: {} }),
      'GET warehouses': () => page(WAREHOUSE),
      'GET person-options': () => page(PERSON),
      'GET biz-dict/entries': (call) =>
        call.query?.dictType === 'settlement'
          ? page({
              id: 'd1', dictType: 'settlement', code: 'cod', name: 'Cash on delivery',
              sort: 0, isDefault: true, status: 'active',
            })
          : page(),
      'GET purchase-orders': () => page(),
      'GET purchase-orders/p9': () => PURCHASE_ORDER,
    };
    api.mockImplementation((call: ApiCall) =>
      call.path === 'authorization/permissions' ? { data: purchaseGrants } : answer(call),
    );
  });

  it('is unchecked by default on the purchase order new page', async () => {
    await renderPurchaseAt('/purchase-orders/new');
    const checkbox = await screen.findByRole(
      'checkbox', { name: 'Continue creating' }, WAIT,
    );
    expect(checkbox).not.toBeChecked();
  });

  it('stays on the new page after saving and keeps supplier, warehouse, buyer and settlement, clearing lines', async () => {
    const created: Record<string, unknown>[] = [];
    handlers = {
      ...handlers,
      'POST purchase-orders': (call) => {
        created.push(call.json as Record<string, unknown>);
        return PURCHASE_ORDER;
      },
    };
    await renderPurchaseAt('/purchase-orders/new');
    const checkbox = await screen.findByRole(
      'checkbox', { name: 'Continue creating' }, WAIT,
    );
    expect(checkbox).not.toBeChecked();
    await userEvent.click(checkbox);
    expect(checkbox).toBeChecked();

    await fillPurchaseOnce();
    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(purchasePosts()).toHaveLength(1), WAIT);
    expect(created[0]).toMatchObject({
      supplierId: PURCHASE_PARTNER.id,
      warehouseId: WAREHOUSE.id,
      settlementCode: 'cod',
      lines: [{ itemId: ITEM.id, qty: 2 }],
    });
    expect(created[0]).not.toHaveProperty('handlerUserId');
    // 留在新建页，而不是进详情。
    expect(screen.getByTestId('location')).toHaveTextContent('/purchase-orders/new');

    // 表头默认值保留：供应商、仓库、结算方式还在；明细清空。
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Supplier' }))
        .toHaveTextContent(`${PURCHASE_PARTNER.code} ${PURCHASE_PARTNER.name}`),
      WAIT,
    );
    expect(screen.getByRole('button', { name: 'Warehouse' }))
      .toHaveTextContent(`${WAREHOUSE.code} ${WAREHOUSE.name}`);
    expect(screen.queryByRole('combobox', { name: 'Buyer' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Settlement method' }))
      .toHaveTextContent('Cash on delivery');
    expect(screen.queryByRole('button', { name: 'Item, line 1' })).toBeNull();
  });

  it('goes to the new purchase order detail when the checkbox is left unchecked', async () => {
    handlers = {
      ...handlers,
      'POST purchase-orders': () => PURCHASE_ORDER,
    };
    await renderPurchaseAt('/purchase-orders/new');
    expect(
      await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT),
    ).not.toBeChecked();

    await fillPurchaseOnce();
    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/purchase-orders/p9'),
      WAIT,
    );
    expect(await screen.findByText('CG-20261202-0009', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'Continue creating' })).toBeNull();
  });
});
