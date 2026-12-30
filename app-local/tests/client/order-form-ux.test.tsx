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
import { Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PurchaseOrderNewPage from '../../client/pages/purchase-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 用户对整张订单表单的反馈（2026-12-04）：供应商仍是下拉、采购员还要选、联系人/电话/地址是空文本框、
 * 明细交付日期是普通输入框。这一组用例在真实页面容器上跑，HTTP 换成夹具，数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 100,
});
const notFound = () => new Response(null, { status: 404 });

const SELF = { userId: 'u-self', name: 'Demo Buyer' };
const PARTNER = {
  id: 'p1',
  code: 'SU202611080002',
  name: 'Sample Vendor Co.',
  status: 'active',
};
const ITEM = {
  id: 'i1',
  code: 'M2611180001',
  name: 'Sample Steel Sheet',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
};
const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Sample Warehouse', status: 'active' };
const SUPPLIER_DETAIL = {
  id: 'p1',
  code: PARTNER.code,
  name: PARTNER.name,
  entity: {
    phone: '010-12345678',
    registeredAddress: 'Sample vendor registered address',
  },
  contacts: [
    {
      id: 'c1',
      name: 'Demo Contact',
      phone: '020-8888',
      isPrimary: true,
    },
  ],
};
const PROJECT = {
  id: 'pr1',
  dictType: 'project',
  code: 'PRJ-1',
  name: 'Sample Project',
  rate: null,
  isDefault: false,
  sort: 0,
};
const DELIVERY_ADDRESS = {
  id: 'a1',
  dictType: 'delivery_address',
  code: 'ADDR-1',
  name: 'Sample warehouse dock',
  rate: null,
  isDefault: true,
  sort: 0,
};

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const permissions: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('purchaseOrders', ['view', 'create', 'update']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('suppliers', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};

let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({
  data: { user: { id: SELF.userId, name: SELF.name }, session: { id: 's-1' } },
}));

async function renderForm(): Promise<void> {
  await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/purchase-orders' element={<Outlet />}>
          <Route path='new' element={<PurchaseOrderNewPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/purchase-orders/new',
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

/** 打开供应商选择器、打字、选中、回填。返回字段按钮，便于断言回填后的文本。 */
async function pickPartner(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  const trigger = await screen.findByRole(
    'button',
    { name: enUS.purchaseOrders.partnerLabel },
    WAIT,
  );
  await user.click(trigger);
  const dialog = await screen.findByRole('dialog', {}, WAIT);
  const search = within(dialog).getByRole('textbox', {
    name: enUS.erp.partyPick.search,
  });
  await user.type(search, 'Sample');
  // 搜索必须发到服务端：请求要带 q，不能只是在浏览器里过滤预加载的全量选项。
  await waitFor(
    () =>
      expect(
        calls('GET', 'suppliers/options').some((call) => call.query?.q === 'Sample'),
      ).toBe(true),
    WAIT,
  );
  await user.click(await within(dialog).findByText(PARTNER.name, {}, WAIT));
  await user.click(
    within(dialog).getByRole('button', { name: enUS.erp.partyPick.pick }),
  );
  return trigger;
}

/** 在已经打开的物料选择器里点一行再选定。 */
async function pickItemInDialog(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
): Promise<void> {
  const dialog = await screen.findByRole('dialog', {}, WAIT);
  await user.click(await within(dialog).findByText(name, {}, WAIT));
  const pick = await within(dialog).findByRole(
    'button',
    { name: enUS.erp.partyPick.pick },
    WAIT,
  );
  await waitFor(() => expect(pick).toBeEnabled(), WAIT);
  await user.click(pick);
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items': () => page(ITEM),
    'GET items/options': () =>
      page({
        id: ITEM.id,
        code: ITEM.code,
        name: ITEM.name,
        spec: ITEM.spec,
        unit: 'KG',
      }),
    'GET suppliers/options': () => page(PARTNER),
    'GET customers/options': () => page(PARTNER),
    'GET warehouses': () => page(WAREHOUSE),
    'GET person-options': () => page(SELF, { userId: 'u-other', name: 'Other Buyer' }),
    'GET biz-dict/entries': (call: ApiCall) => {
      if (call.query?.dictType === 'delivery_address') return page(DELIVERY_ADDRESS);
      if (call.query?.dictType === 'project') return page(PROJECT);
      return page();
    },
    'GET suppliers/p1': () => SUPPLIER_DETAIL,
  };
});

describe('订单表单界面反馈', () => {
  it('供应商是模态选择器：能搜、能选、能回填，选中读详情', async () => {
    const user = userEvent.setup();
    await renderForm();

    const trigger = await screen.findByRole(
      'button',
      { name: enUS.purchaseOrders.partnerLabel },
      WAIT,
    );
    expect(trigger).toHaveTextContent(enUS.erp.partyPick.supplier);
    expect(screen.queryByRole('dialog')).toBeNull();

    const afterPick = await pickPartner(user);
    expect(afterPick).toHaveTextContent(`${PARTNER.code} ${PARTNER.name}`);
    await waitFor(
      () => expect(calls('GET', 'suppliers/p1').length).toBeGreaterThan(0),
      WAIT,
    );
  });

  it('新建页的采购员只读显示当前登录人，没有更改入口也没有下拉', async () => {
    await renderForm();

    const current = await screen.findByTestId('handler-current', {}, WAIT);
    expect(current).toHaveTextContent(SELF.name);
    expect(
      screen.queryByRole('combobox', { name: enUS.purchaseOrders.handlerLabel }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: enUS.orderDocs.actions.changeHandler }),
    ).toBeNull();
  });

  it('选了供应商带出联系人/电话/地址，且交付地址有下拉可改', async () => {
    const user = userEvent.setup();
    await renderForm();
    await pickPartner(user);

    const contact = await screen.findByLabelText(
      enUS.orderDocs.fields.contactName,
      {},
      WAIT,
    );
    expect(contact).toHaveValue('Demo Contact');
    expect(
      screen.getByLabelText(enUS.orderDocs.fields.contactPhone),
    ).toHaveValue('020-8888');
    const address = screen.getByLabelText(
      enUS.purchaseOrders.deliveryAddress as string,
    );
    // 不再把供应商注册地址当交货地址：初始为空，等用户从预设里选或自己打。
    expect(address).toHaveValue('');

    const addressPick = await screen.findByRole(
      'combobox',
      { name: enUS.orderDocs.fields.pickDeliveryAddress },
      WAIT,
    );
    await user.click(addressPick);
    await user.click(
      await screen.findByRole(
        'option',
        { name: /Sample warehouse dock/u },
        WAIT,
      ),
    );
    expect(address).toHaveValue('Sample warehouse dock');
  });

  it('明细交付日期是日期控件，不是纯文本框', async () => {
    const user = userEvent.setup();
    await renderForm();
    await pickPartner(user);
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await pickItemInDialog(user, ITEM.name);

    const dateInput = await screen.findByRole(
      'textbox',
      { name: 'Delivery date, line 1' },
      WAIT,
    );
    const row = dateInput.closest('tr');
    expect(row).not.toBeNull();
    expect(
      within(row as HTMLElement).getByRole('button', {
        name: enUS.datePicker.openCalendar,
      }),
    ).toBeVisible();
  });

  it('仓库与项目会增长，用可搜索选择器；搜索发到服务端 q', async () => {
    const user = userEvent.setup();
    await renderForm();

    const warehouse = await screen.findByRole(
      'button',
      { name: enUS.orderDocs.fields.warehouse },
      WAIT,
    );
    await user.click(warehouse);
    let dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.type(
      within(dialog).getByRole('textbox', { name: enUS.erp.partyPick.search }),
      'WH',
    );
    await waitFor(
      () =>
        expect(
          calls('GET', 'warehouses').some((call) => call.query?.q === 'WH'),
        ).toBe(true),
      WAIT,
    );
    await user.click(await within(dialog).findByText(WAREHOUSE.name, {}, WAIT));
    await user.click(
      within(dialog).getByRole('button', { name: enUS.erp.partyPick.pick }),
    );
    expect(warehouse).toHaveTextContent(`${WAREHOUSE.code} ${WAREHOUSE.name}`);

    const project = await screen.findByRole(
      'button',
      { name: enUS.orderDocs.fields.project },
      WAIT,
    );
    await user.click(project);
    dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.type(
      within(dialog).getByRole('textbox', { name: enUS.erp.partyPick.search }),
      'PRJ',
    );
    await waitFor(
      () =>
        expect(
          calls('GET', 'biz-dict/entries').some(
            (call) => call.query?.q === 'PRJ' && call.query?.dictType === 'project',
          ),
        ).toBe(true),
      WAIT,
    );
    await user.click(await within(dialog).findByText(PROJECT.name, {}, WAIT));
    await user.click(
      within(dialog).getByRole('button', { name: enUS.erp.partyPick.pick }),
    );
    expect(project).toHaveTextContent(`${PROJECT.code} ${PROJECT.name}`);
  });

  it('明细物料用可搜索选择器：两步录入，选中后才出现行并聚焦数量', async () => {
    const user = userEvent.setup();
    await renderForm();
    await pickPartner(user);
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));

    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const search = await within(dialog).findByRole('textbox', {
      name: enUS.erp.partyPick.search,
    }, WAIT);
    await waitFor(() => expect(search).toHaveFocus(), WAIT);
    await user.type(search, 'Steel');
    await waitFor(
      () =>
        expect(
          calls('GET', 'items/options').some((call) => call.query?.q === 'Steel'),
        ).toBe(true),
      WAIT,
    );
    await user.click(await within(dialog).findByText(ITEM.name, {}, WAIT));
    await waitFor(
      () => expect(calls('GET', `items/${ITEM.id}`).length).toBeGreaterThan(0),
      WAIT,
    );
    const pick = await within(dialog).findByRole(
      'button',
      { name: enUS.erp.partyPick.pick },
      WAIT,
    );
    await waitFor(() => expect(pick).toBeEnabled(), WAIT);
    await user.click(pick);

    const itemButton = await screen.findByRole(
      'button',
      { name: 'Item, line 1' },
      WAIT,
    );
    expect(itemButton).toHaveTextContent(`${ITEM.code} ${ITEM.name}`);
    const qty = await screen.findByRole(
      'textbox',
      { name: 'Quantity, line 1' },
      WAIT,
    );
    expect(qty).toHaveValue('');
    await waitFor(() => expect(qty).toHaveFocus(), WAIT);
  });
});
