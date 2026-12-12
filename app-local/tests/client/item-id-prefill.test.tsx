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
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import InboundOrderNewPage from '../../client/pages/inbound-orders/new.js';
import OutboundOrderNewPage from '../../client/pages/outbound-orders/new.js';
import PurchaseOrderNewPage from '../../client/pages/purchase-orders/new.js';
import SalesOrderNewPage from '../../client/pages/sales-orders/new.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-ITM-015 验收③：物品详情的开单按钮带着 `?itemId=` 跳到四个新建页，
 * 新建页要把这一件物品带进第一条明细行。四个页面共用两张表单，这里各跑一遍。
 * 夹具里的 items 列表故意不回这件物品：名字与单位只能来自按 id 的那一次查询，
 * 光把 id 塞进行里是不会显示出来的。数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-12-03T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const pageOf = (rows: readonly unknown[]) => ({
  items: [...rows],
  total: rows.length,
  page: 1,
  pageSize: 20,
});

const ITEM = {
  id: 'i1',
  code: 'M1',
  name: 'Sample Material',
  spec: '1.5mm',
  itemType: 'material',
  categoryCode: 'RAW',
  unitCode: 'PCS',
  status: 'active',
  legacyCode: null,
  note: null,
  createdAt: AT,
  updatedAt: AT,
};
const OTHER_ITEM = {
  ...ITEM,
  id: 'i2',
  code: 'M2',
  name: 'Other Material',
  unitCode: 'BOX',
};
const INACTIVE_ITEM = {
  ...ITEM,
  id: 'i3',
  code: 'M3',
  name: 'Inactive Material',
  status: 'inactive',
};
const WAREHOUSE = {
  id: 'w1',
  code: 'WH01',
  name: 'Sample Warehouse',
  status: 'active',
  note: '',
  createdAt: AT,
  updatedAt: AT,
};
const PARTNER = {
  id: 'p1',
  code: 'SU01',
  name: 'Sample Vendor',
  status: 'active',
};

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const orderWriter = (
  l: 'purchaseOrders' | 'salesOrders',
  partner: 'suppliers' | 'customers',
): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    grant(l, ['view', 'create', 'update']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant(partner, ['view']),
  ],
});
const stockKeeper: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('inventory', ['stockView', 'stockWrite', 'warehouseView']),
    grant('items', ['view']),
  ],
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

const calls = (method: string, path: string) =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/purchase-orders/new' element={<PurchaseOrderNewPage />} />
        <Route path='/sales-orders/new' element={<SalesOrderNewPage />} />
        <Route path='/inbound-orders/new' element={<InboundOrderNewPage />} />
        <Route path='/outbound-orders/new' element={<OutboundOrderNewPage />} />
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

/**
 * 明细第一行的物品控件：名字来自选项，单位来自同一行的「单位」列。
 * 订单表单在 R-120 之后是「按钮 + 模态选择器」，出入库单仍是内联下拉。
 */
async function expectFirstLinePrefilled(
  code: string,
  name: string,
  unit: string,
  label: string,
  picker: boolean,
): Promise<HTMLElement> {
  const control = picker
    ? await screen.findByRole('button', { name: label }, WAIT)
    : await screen.findByRole('combobox', { name: label }, WAIT);
  await waitFor(() => expect(control).toHaveTextContent(`${code} ${name}`), WAIT);
  const row = control.closest('tr');
  expect(row).not.toBeNull();
  // 单位既出现在「单位」列，也做数量框的后缀；只要这一行里有它就是带出了物品。
  expect(within(row!).getAllByText(unit).length).toBeGreaterThan(0);
  return control;
}

beforeEach(() => {
  sessionStorage.clear();
  api.mockClear();
  getSession.mockClear();
  // items 列表里没有 i1：预填必须自己查一次 items/i1 才对得出名字与单位。
  handlers = {
    'GET items': () => pageOf([]),
    'GET items/i1': () => ITEM,
    'GET items/i2': () => OTHER_ITEM,
    'GET items/i3': () => INACTIVE_ITEM,
    'GET items/options': () =>
      pageOf([
        { ...ITEM, unit: ITEM.unitCode },
        { ...OTHER_ITEM, unit: OTHER_ITEM.unitCode },
      ]),
    'GET warehouses': () => pageOf([WAREHOUSE]),
    'GET suppliers/options': () => pageOf([PARTNER]),
    'GET customers/options': () => pageOf([PARTNER]),
    'GET person-options': () => pageOf([]),
    'GET department-options': () => pageOf([]),
    'GET biz-dict/entries': () => pageOf([]),
  };
});

describe('RS-ITM-015 新建页按 itemId 预填第一条明细', () => {
  it('采购订单：带出物品编号、名称与单位，按 id 只查一次', async () => {
    await renderAt(
      '/purchase-orders/new?itemId=i1',
      orderWriter('purchaseOrders', 'suppliers'),
    );
    await expectFirstLinePrefilled(
      ITEM.code,
      ITEM.name,
      ITEM.unitCode,
      enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
      true,
    );
    expect(calls('GET', `items/${ITEM.id}`)).toHaveLength(1);
  });

  it('销售订单：带出物品编号、名称与单位，按 id 只查一次', async () => {
    await renderAt(
      '/sales-orders/new?itemId=i1',
      orderWriter('salesOrders', 'customers'),
    );
    await expectFirstLinePrefilled(
      ITEM.code,
      ITEM.name,
      ITEM.unitCode,
      enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
      true,
    );
    expect(calls('GET', `items/${ITEM.id}`)).toHaveLength(1);
  });

  it('入库单：带出物品编号、名称与单位，按 id 只查一次', async () => {
    await renderAt('/inbound-orders/new?itemId=i1', stockKeeper);
    await expectFirstLinePrefilled(
      ITEM.code,
      ITEM.name,
      ITEM.unitCode,
      enUS.stockDocs.lineItem.replace('{{row}}', '1'),
      false,
    );
    expect(calls('GET', `items/${ITEM.id}`)).toHaveLength(1);
  });

  it('出库单：带出物品编号、名称与单位，按 id 只查一次', async () => {
    await renderAt('/outbound-orders/new?itemId=i1', stockKeeper);
    await expectFirstLinePrefilled(
      ITEM.code,
      ITEM.name,
      ITEM.unitCode,
      enUS.stockDocs.lineItem.replace('{{row}}', '1'),
      false,
    );
    expect(calls('GET', `items/${ITEM.id}`)).toHaveLength(1);
  });

  it('物品不存在时不预填、不报错，空表单照常打开', async () => {
    await renderAt(
      '/purchase-orders/new?itemId=i9',
      orderWriter('purchaseOrders', 'suppliers'),
    );
    // 表单还在：往来单位选择按钮画得出来，说明没有因为查不到物品而中断。
    expect(
      await screen.findByRole('button', {
        name: enUS.purchaseOrders.partnerLabel,
      }, WAIT),
    ).toBeInTheDocument();
    // 等这条查询真的回过来（404），再断言没添行 —— 否则可能在查询落地前就断言了。
    await waitFor(() => expect(calls('GET', 'items/i9')).toHaveLength(1), WAIT);
    // 订单新建原本就没有明细行；查不到物品时不能凭空添一行带 id 的空物品。
    expect(
      screen.queryByRole('button', {
        name: enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
      }),
    ).toBeNull();
    expect(screen.queryByText(/ITEM_LOOKUP|not found/u)).toBeNull();
  });

  it('物品已停用时不预填，空表单照常打开', async () => {
    await renderAt('/inbound-orders/new?itemId=i3', stockKeeper);
    expect(
      await screen.findByRole('button', { name: enUS.stockDocs.saveDraft }, WAIT),
    ).toBeInTheDocument();
    await waitFor(() => expect(calls('GET', 'items/i3')).toHaveLength(1), WAIT);
    const box = await screen.findByRole('combobox', {
      name: enUS.stockDocs.lineItem.replace('{{row}}', '1'),
    }, WAIT);
    expect(box).not.toHaveTextContent(INACTIVE_ITEM.code);
  });

  it('预填之后用户改物品，以用户的选择为准，不被再次覆盖', async () => {
    // 让备选物品出现在列表里，用户才改得到它；i1 仍只能靠按 id 查询带出来。
    handlers = { ...handlers, 'GET items': () => pageOf([OTHER_ITEM]) };
    const user = userEvent.setup();
    await renderAt(
      '/purchase-orders/new?itemId=i1',
      orderWriter('purchaseOrders', 'suppliers'),
    );
    const box = await expectFirstLinePrefilled(
      ITEM.code,
      ITEM.name,
      ITEM.unitCode,
      enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
      true,
    );
    await user.click(box);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.click(await within(dialog).findByText(OTHER_ITEM.name, {}, WAIT));
    const pick = await within(dialog).findByRole(
      'button',
      { name: enUS.erp.partyPick.pick },
      WAIT,
    );
    await waitFor(() => expect(pick).toBeEnabled(), WAIT);
    await user.click(pick);
    await waitFor(
      () => expect(box).toHaveTextContent(`${OTHER_ITEM.code} ${OTHER_ITEM.name}`),
      WAIT,
    );
    // 再触发一次渲染（备注框输入），已经被用户换掉的物品不能跳回 i1。
    await user.type(
      await screen.findByRole('textbox', { name: enUS.erp.fields.note }, WAIT),
      'a',
    );
    expect(box).toHaveTextContent(`${OTHER_ITEM.code} ${OTHER_ITEM.name}`);
    expect(box).not.toHaveTextContent(ITEM.code);
  });
});
