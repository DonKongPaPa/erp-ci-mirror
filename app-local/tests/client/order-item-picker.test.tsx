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
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PurchaseOrderDetailPage from '../../client/pages/purchase-orders/detail/index.js';
import PurchaseOrderEditPage from '../../client/pages/purchase-orders/edit.js';
import PurchaseOrdersPage from '../../client/pages/purchase-orders/index.js';
import PurchaseOrderNewPage from '../../client/pages/purchase-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-120 第二片 ①⑧：物料选择器与明细两步录入。
 * 真实页面容器与路由，HTTP 换成夹具；数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });
const rejected = (reason: string, message: string): Response =>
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

const SELF = { userId: 'u-self', name: 'Demo Buyer' };
const PARTNER = { id: 'p1', code: 'SU-1', name: 'Sample Vendor', status: 'active' };
const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Main warehouse', status: 'active' };
const ITEM = {
  id: 'i1',
  code: 'M1',
  name: 'Sample Steel Sheet',
  spec: '1.5mm',
  itemType: 'material',
  categoryCode: 'RAW',
  unitCode: 'KG',
  status: 'active',
};
const ITEM_B = {
  ...ITEM,
  id: 'i2',
  code: 'M2',
  name: 'Sample Aluminum Bar',
  spec: '2mm',
};
const INACTIVE_ITEM = {
  ...ITEM,
  id: 'i3',
  code: 'M3',
  name: 'Sample Old Part',
  spec: null,
  status: 'inactive',
};
const ITEM_DETAIL = {
  ...ITEM,
  spec: '1.5mm',
  categoryCode: 'RAW',
  barcode: '6901234567890',
  brand: 'Sample Brand',
  manufacturerModel: 'SS-150',
  purchaseLeadDays: 7,
  currentStock: 777,
  stockStatus: 'normal',
  basePurchasePrice: 888.88,
};
const ITEM_DETAIL_B = {
  ...ITEM_DETAIL,
  ...ITEM_B,
  barcode: '6901234567891',
  brand: 'Other Brand',
  manufacturerModel: 'AB-200',
  currentStock: 333,
  basePurchasePrice: 444.44,
};

interface FixtureItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
  readonly status?: string;
  readonly brand?: string | null;
  readonly manufacturerModel?: string | null;
  readonly barcode?: string | null;
  readonly categoryCode?: string | null;
}
const optionOf = (item: FixtureItem) => ({
  id: item.id,
  code: item.code,
  name: item.name,
  spec: item.spec,
  unit: item.unitCode,
  brand: item.brand ?? null,
  manufacturerModel: item.manufacturerModel ?? null,
  barcode: item.barcode ?? null,
  categoryCode: item.categoryCode ?? null,
  itemImageFileId: null,
});

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const writer = (options: { readonly stock?: boolean; readonly price?: boolean } = {}): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    grant('purchaseOrders', ['view', 'create', 'update', 'submit']),
    grant('items', options.price ? ['view', 'viewPurchasePrice'] : ['view']),
    grant('inventory', options.stock ? ['warehouseView', 'stockView'] : ['warehouseView']),
    grant('suppliers', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
});

const NOW = '2026-12-23T08:00:00.000Z';
const draftOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o1',
  orderNo: 'CG-20261223-0001',
  status: 'draft',
  orderDate: '2026-12-23',
  remark: '',
  submittedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  supplierId: PARTNER.id,
  supplier: PARTNER,
  handler: { userId: SELF.userId, name: SELF.name },
  lines: [],
  ...overrides,
});

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({
  data: { user: { id: SELF.userId, name: SELF.name }, session: { id: 's-1' } },
}));

async function renderAt(
  route: string,
  snapshot: AuthorizationSnapshot,
) {
  permissions = snapshot;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/purchase-orders' element={<PurchaseOrdersPage />}>
          <Route path='new' element={<PurchaseOrderNewPage />} />
          <Route path=':purchaseOrderId' element={<PurchaseOrderDetailPage />}>
            <Route path='edit' element={<PurchaseOrderEditPage />} />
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

const dialogDetail = (dialog: HTMLElement): HTMLElement =>
  dialog.querySelector('[data-slot="data-select-detail"]') as HTMLElement;

async function openItemPicker(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
  const dialog = await screen.findByRole('dialog', {}, WAIT);
  await within(dialog).findByText(ITEM.name, {}, WAIT);
  return dialog;
}

async function pickRow(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  name: string,
): Promise<void> {
  // 右栏详情里也可能出现同名文字；只在左表结果里点行。
  const table = within(dialog).getByRole('table');
  await user.click(await within(table).findByText(name, {}, WAIT));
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
    'GET items': () => page(ITEM, ITEM_B, INACTIVE_ITEM),
    'GET items/options': (call: ApiCall) => {
      const q = String(call.query?.q ?? '').toLowerCase();
      const rows = [ITEM, ITEM_B].filter((item) =>
        q === '' || `${item.code} ${item.name} ${item.spec ?? ''}`.toLowerCase().includes(q),
      );
      return page(...rows.map(optionOf));
    },
    'GET items/i1': () => ITEM_DETAIL,
    'GET items/i2': () => ITEM_DETAIL_B,
    'GET items/i3': () => ({ ...INACTIVE_ITEM, ...ITEM_DETAIL, status: 'inactive' }),
    'GET suppliers/options': () => page(PARTNER),
    'GET suppliers/p1': () => ({
      id: PARTNER.id,
      code: PARTNER.code,
      name: PARTNER.name,
      status: 'active',
      entity: { phone: '010-0000', registeredAddress: 'Sample registered address' },
      contacts: [{ name: 'Sample Contact', phone: '020-0000', isPrimary: true }],
    }),
    'GET warehouses': () => page(WAREHOUSE),
    'GET biz-dict/entries': () => page(),
    'GET person-options': () => page(),
    'GET purchase-orders/o1': () => draftOrder(),
  };
});

describe('R-120 ①⑧ 物料选择器与两步录入', () => {
  it('点添加明细才打开物料选择器；不选物料关掉不产生空行', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-orders/new', writer());
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));

    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const search = await within(dialog).findByRole('textbox', {
      name: enUS.erp.partyPick.search,
    }, WAIT);
    await waitFor(() => expect(search).toHaveFocus(), WAIT);
    const disabledPick = await within(dialog).findByRole(
      'button',
      { name: enUS.erp.partyPick.pick },
      WAIT,
    );
    expect(disabledPick).toBeDisabled();
    // 服务端分页：请求真带 page / pageSize，不在浏览器里预读全量。
    const optionsCall = calls('GET', 'items/options')[0];
    expect(optionsCall?.query).toMatchObject({ page: '1', pageSize: '10' });

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    expect(screen.queryByRole('textbox', { name: 'Quantity, line 1' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Item, line 1' })).toBeNull();
  });

  it('点名称即选中、右栏按 GET items/:id 显示详情；选中后行才出现、单位已填、数量为空并聚焦', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-orders/new', writer());

    const dialog = await openItemPicker(user);
    // 点名称（不是点编码）也应选中整行。
    await user.click(within(dialog).getByText(ITEM.name));
    const detail = dialogDetail(dialog);
    await waitFor(
      () => expect(within(detail).getByText(ITEM_DETAIL.barcode)).toBeVisible(),
      WAIT,
    );
    expect(calls('GET', `items/${ITEM.id}`).length).toBeGreaterThan(0);
    expect(within(detail).getByText(ITEM_DETAIL.brand)).toBeVisible();
    expect(within(detail).getByText(ITEM_DETAIL.manufacturerModel)).toBeVisible();
    expect(within(detail).getByText('7')).toBeVisible();

    await pickRow(user, dialog, ITEM.name);
    const itemButton = await screen.findByRole('button', { name: 'Item, line 1' }, WAIT);
    expect(itemButton).toHaveTextContent(`${ITEM.code} ${ITEM.name}`);
    expect(itemButton).toHaveTextContent(ITEM.spec ?? '');
    // 三行只读文本必须按内容撑开高度：固定 h-7 会让第三行溢出按钮、压住下一行或被滚动条裁掉。
    expect(itemButton).toHaveClass('h-auto', 'min-h-7', 'whitespace-normal');
    expect(itemButton).not.toHaveClass('h-7');
    // 手机卡片里按钮必须随物料格收缩，不能带固定 min-w-56 / min-w-48 越界盖住「单位」。
    const itemCell = itemButton.closest('[data-slot="item-line-cell"]');
    expect(itemCell).not.toBeNull();
    expect(itemCell).toHaveClass('w-full', 'min-w-0', 'sm:min-w-56');
    expect(itemCell).not.toHaveClass('min-w-56');
    expect(itemButton).toHaveClass('w-full', 'min-w-0');
    expect(itemButton).not.toHaveClass('min-w-56', 'min-w-48');
    const qty = await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT);
    expect(qty).toHaveValue('');
    await waitFor(() => expect(qty).toHaveFocus(), WAIT);
    const row = qty.closest('tr');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getAllByText(ITEM.unitCode).length).toBeGreaterThan(0);
  });

  it('已在单里的物料再次选择：不新增第二行，数量 +1 并定位原行，给一句提示', async () => {
    const user = userEvent.setup();
    const view = await renderAt('/purchase-orders/new', writer());
    await openItemPicker(user).then((dialog) => pickRow(user, dialog, ITEM.name));
    const qty = await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT);
    await user.type(qty, '2');

    const dialog = await openItemPicker(user);
    await pickRow(user, dialog, ITEM.name);

    await waitFor(
      () => expect(screen.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveValue('3'),
      WAIT,
    );
    expect(screen.queryByRole('button', { name: 'Item, line 2' })).toBeNull();
    await waitFor(
      () => expect(screen.getByRole('textbox', { name: 'Quantity, line 1' })).toHaveFocus(),
      WAIT,
    );
    expect(view.toasts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: enUS.orderDocs.itemAlreadyAdded }),
      ]),
    );
  });

  it('键盘：打开焦点进搜索框，上下键移动结果，Enter 选择；Esc 关闭', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-orders/new', writer());
    const dialog = await openItemPicker(user);
    const search = await within(dialog).findByRole('textbox', {
      name: enUS.erp.partyPick.search,
    }, WAIT);
    await waitFor(() => expect(search).toHaveFocus(), WAIT);

    // 下移两次到第二件物料，Enter 直接选中。
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    const itemButton = await screen.findByRole('button', { name: 'Item, line 1' }, WAIT);
    expect(itemButton).toHaveTextContent(`${ITEM_B.code} ${ITEM_B.name}`);

    // 再开一次，Esc 关闭不产生第二行。
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await screen.findByRole('dialog', {}, WAIT);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    expect(screen.queryByRole('button', { name: 'Item, line 2' })).toBeNull();
  });

  it('库存与采购价：无权限时显示无查看权限，有权限时显示接口值', async () => {
    const user = userEvent.setup();

    const first = await renderAt('/purchase-orders/new', writer());
    let dialog = await openItemPicker(user);
    await user.click(within(dialog).getByText(ITEM.name));
    let detail = dialogDetail(dialog);
    await waitFor(
      () => expect(within(detail).getByText(ITEM_DETAIL.barcode)).toBeVisible(),
      WAIT,
    );
    expect(within(detail).getAllByText(enUS.erp.pick.noPermission)).toHaveLength(2);
    expect(within(detail).queryByText(String(ITEM_DETAIL.currentStock))).toBeNull();
    expect(within(detail).queryByText(String(ITEM_DETAIL.basePurchasePrice))).toBeNull();
    first.unmount();

    await renderAt('/purchase-orders/new', writer({ stock: true, price: true }));
    dialog = await openItemPicker(user);
    await user.click(within(dialog).getByText(ITEM.name));
    detail = dialogDetail(dialog);
    await waitFor(
      () => expect(within(detail).getByText(String(ITEM_DETAIL.currentStock))).toBeVisible(),
      WAIT,
    );
    expect(within(detail).getByText(String(ITEM_DETAIL.basePurchasePrice))).toBeVisible();
    expect(within(detail).queryByText(enUS.erp.pick.noPermission)).toBeNull();
  });

  it('编辑老单据：停用物料行内标明已停用、选择器固定项在最前、关掉保留、可换成在用物料', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () =>
        draftOrder({
          lines: [
            {
              id: 'l1',
              itemId: INACTIVE_ITEM.id,
              qty: 1,
              price: 2,
              receivedQty: 0,
              remainingQty: 1,
            },
          ],
        }),
    };
    await renderAt('/purchase-orders/o1/edit', writer());
    const itemButton = await screen.findByRole('button', { name: 'Item, line 1' }, WAIT);
    expect(itemButton).toHaveTextContent(`${INACTIVE_ITEM.code} ${INACTIVE_ITEM.name}`);
    expect(itemButton).toHaveTextContent(enUS.orderDocs.form.inactiveItem);

    await user.click(itemButton);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    // 固定项在第一行，状态写明已停用。
    const rows = within(dialog).getAllByRole('row');
    const firstDataRow = rows[1] ?? rows[0];
    expect(firstDataRow).not.toBeNull();
    expect(firstDataRow?.textContent).toContain(INACTIVE_ITEM.name);
    expect(firstDataRow?.textContent).toContain(enUS.erp.status.inactive);
    // 停用项作为固定项可看详情，但不能被重新选成当前值。
    await user.click(
      await within(firstDataRow as HTMLElement).findByText(INACTIVE_ITEM.name, {}, WAIT),
    );
    const disabledPick = await within(dialog).findByRole(
      'button',
      { name: enUS.erp.partyPick.pick },
      WAIT,
    );
    expect(disabledPick).toBeDisabled();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    expect(
      screen.getByRole('button', { name: 'Item, line 1' }),
    ).toHaveTextContent(INACTIVE_ITEM.name);

    // 换成在用物料：行内跟着变，不再有已停用。
    await user.click(screen.getByRole('button', { name: 'Item, line 1' }));
    const changeDialog = await screen.findByRole('dialog', {}, WAIT);
    await pickRow(user, changeDialog, ITEM.name);
    await waitFor(
      () =>
        expect(screen.getByRole('button', { name: 'Item, line 1' })).toHaveTextContent(
          `${ITEM.code} ${ITEM.name}`,
        ),
      WAIT,
    );
    expect(
      screen.getByRole('button', { name: 'Item, line 1' }),
    ).not.toHaveTextContent(enUS.orderDocs.form.inactiveItem);
  });

  it('停用物料的草稿仍可保存；提交被 ITEM_INACTIVE 拦下', async () => {
    const user = userEvent.setup();
    let patched: unknown;
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () =>
        draftOrder({
          lines: [
            {
              id: 'l1',
              itemId: INACTIVE_ITEM.id,
              qty: 1,
              price: 2,
              receivedQty: 0,
              remainingQty: 1,
            },
          ],
        }),
      'PATCH purchase-orders/o1': (call: ApiCall) => {
        patched = call.json;
        return draftOrder({
          lines: [
            {
              id: 'l1',
              itemId: INACTIVE_ITEM.id,
              qty: 1,
              price: 2,
              receivedQty: 0,
              remainingQty: 1,
            },
          ],
        });
      },
      'POST purchase-orders/o1/submit': () =>
        rejected('ITEM_INACTIVE', 'That item is inactive. Choose another one.'),
    };
    const first = await renderAt('/purchase-orders/o1/edit', writer());
    await screen.findByRole('button', { name: 'Item, line 1' }, WAIT);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(patched).toBeDefined(), WAIT);
    expect(patched).toMatchObject({
      lines: [expect.objectContaining({ itemId: INACTIVE_ITEM.id })],
    });
    first.unmount();

    const second = await renderAt('/purchase-orders/o1', writer());
    await screen.findByText('CG-20261223-0001', {}, WAIT);
    await user.click(await screen.findByRole('button', { name: 'Place order' }, WAIT));
    const confirm = await screen.findByRole('alertdialog', {}, WAIT);
    await user.click(within(confirm).getByRole('button', { name: 'Place order' }));
    await waitFor(
      () =>
        expect(calls('POST', 'purchase-orders/o1/submit').length).toBeGreaterThan(0),
      WAIT,
    );
    expect(
      second.toasts().some(
        (toast) =>
          toast.type === 'error' &&
          toast.title === 'That item is inactive. Choose another one.',
      ),
    ).toBe(true);
  });
});
