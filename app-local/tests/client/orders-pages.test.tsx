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
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { ACTION_ICONS } from '../../client/lib/action-icons.js';
import PurchaseOrderDetailPage from '../../client/pages/purchase-orders/detail/index.js';
import PurchaseOrderEditPage from '../../client/pages/purchase-orders/edit.js';
import PurchaseOrdersPage from '../../client/pages/purchase-orders/index.js';
import PurchaseOrderNewPage from '../../client/pages/purchase-orders/new.js';
import PurchaseOrderReceiptPage from '../../client/pages/purchase-orders/receipt.js';
import SalesOrderDetailPage from '../../client/pages/sales-orders/detail/index.js';
import SalesOrderEditPage from '../../client/pages/sales-orders/edit.js';
import SalesOrdersPage from '../../client/pages/sales-orders/index.js';
import SalesOrderNewPage from '../../client/pages/sales-orders/new.js';
import SalesOrderReceiptPage from '../../client/pages/sales-orders/receipt.js';
import { today } from '../../client/pages/orders/model.js';

import { expectActionIcon } from './action-icon-assert.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-021 采购订单、R-022 销售订单的页面。真实的应用 hook 与路由容器，只把 HTTP 换成夹具；
 * 两类订单同形，同一组用例各跑一遍。示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-27T08:00:00.000Z';
const DENIED = 'You do not have permission for this action.';
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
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

const ITEM_A = {
  id: 'i1',
  code: 'M2611180001',
  name: 'Sample Steel Sheet',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
};
const ITEM_B = {
  ...ITEM_A,
  id: 'i2',
  code: 'M2611180002',
  name: 'Sample Aluminum Bar',
};
/** 选项端点的窄行：五个明细属性 + 首图 id（RS-SAL-005）。 */
const optionOf = (item: Raw): Raw => ({
  id: item.id,
  code: item.code,
  name: item.name,
  spec: item.spec,
  unit: item.unitCode ?? 'KG',
  brand: item.brand ?? null,
  manufacturerModel: item.manufacturerModel ?? null,
  englishName: item.englishName ?? null,
  barcode: item.barcode ?? null,
  categoryCode: item.categoryCode ?? null,
  itemImageFileId: item.itemImageFileId ?? null,
});
const PARTNER = {
  id: 'p1',
  code: 'SU202611080002',
  name: 'Sample Vendor Co.',
  status: 'active',
};
const WAREHOUSE = {
  id: 'w1',
  code: 'WH01',
  name: 'Sample Warehouse',
  status: 'active',
};

interface Kind {
  readonly kind: 'purchase' | 'sales';
  readonly path: string;
  readonly api: string;
  readonly l: 'purchaseOrders' | 'salesOrders';
  readonly partner: string;
  readonly partnerKey: 'supplierId' | 'customerId';
  readonly doneKey: 'receivedQty' | 'shippedQty';
  readonly makeAction: 'createReceipt' | 'createIssue';
  readonly makeSegment: 'create-receipt' | 'create-issue';
  readonly no: {
    first: string;
    created: string;
    doc: string;
  };
}

const KINDS: readonly Kind[] = [
  {
    kind: 'purchase',
    path: '/purchase-orders',
    api: 'purchase-orders',
    l: 'purchaseOrders',
    partner: 'suppliers',
    partnerKey: 'supplierId',
    doneKey: 'receivedQty',
    makeAction: 'createReceipt',
    makeSegment: 'create-receipt',
    no: {
      first: 'CG-20261127-0001',
      created: 'CG-20261127-0002',
      doc: 'RK-20261127-0001',
    },
  },
  {
    kind: 'sales',
    path: '/sales-orders',
    api: 'sales-orders',
    l: 'salesOrders',
    partner: 'customers',
    partnerKey: 'customerId',
    doneKey: 'shippedQty',
    makeAction: 'createIssue',
    makeSegment: 'create-issue',
    no: {
      first: 'XS-20261127-0001',
      created: 'XS-20261127-0002',
      doc: 'CK-20261127-0001',
    },
  },
];

type Raw = Record<string, unknown>;
/** 端点的原始形状（采购、销售字段名不同），页面负责换成共用的形状。 */
function rawOrder(kind: Kind, overrides: Raw = {}): Raw {
  const lines = [
    {
      id: 'l1',
      itemId: 'i1',
      qty: 10,
      price: 2.5,
      receivedQty: 0,
      shippedQty: 0,
      remainingQty: 10,
    },
    {
      id: 'l2',
      itemId: 'i2',
      qty: 4,
      price: null,
      receivedQty: 0,
      shippedQty: 0,
      remainingQty: 4,
    },
  ];
  return {
    id: 'o1',
    orderNo: kind.no.first,
    status: 'draft',
    orderDate: '2026-11-27',
    remark: 'Sample remark',
    submittedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    [kind.partnerKey]: PARTNER.id,
    [kind.kind === 'purchase' ? 'supplier' : 'customer']: PARTNER,
    lines,
    ...overrides,
  };
}

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const writer = (kind: Kind): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    grant(kind.l, [
      'view',
      'create',
      'update',
      'submit',
      'cancel',
      kind.makeAction,
    ]),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant(kind.partner, ['view']),
  ],
});
const proxyWriter = (kind: Kind): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    grant(kind.l, [
      'view',
      'create',
      'update',
      'submit',
      'cancel',
      kind.makeAction,
      'proxyEntry',
    ]),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant(kind.partner, ['view']),
    grant('bizOptions', ['view']),
  ],
});
const viewer = (kind: Kind): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [grant(kind.l, ['view']), grant('items', ['view'])],
});

const say = (kind: Kind) => {
  const group = enUS[kind.l];
  const fill = (text: string, name: string): string =>
    text.replace('{{name}}', name);
  return {
    newLabel: group.newTitle,
    submit: group.actions.submit,
    make: group.actions.make,
    ordered: group.status.ordered,
    cancelled: group.status.cancelled,
    partnerLabel: group.partnerLabel,
    receiptLineTitle: group.receiptLineTitle,
    createdToast: fill(group.createdToast, kind.no.created),
    submittedToast: fill(group.submittedToast, kind.no.created),
    madeToast: fill(group.madeToast, kind.no.doc),
    savedToast: fill(group.savedToast, kind.no.first),
    cancelledToast: fill(group.cancelledToast, kind.no.first),
    cancelTitle: fill(group.cancelTitle, kind.no.first),
    exceeds: enUS.orderDocs.errors.receiptExceeds.replace(
      '{{done}}',
      group.actions.doneWord,
    ),
    notDraft: enUS.orderDocs.form.notDraft,
  };
};

let permissions: AuthorizationSnapshot;
/** 「方法 路径」→ 应答；没登记的一律 404。 */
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
        <Route path='/purchase-orders' element={<PurchaseOrdersPage />}>
          <Route path='new' element={<PurchaseOrderNewPage />} />
          <Route path=':purchaseOrderId' element={<PurchaseOrderDetailPage />}>
            <Route path='edit' element={<PurchaseOrderEditPage />} />
            <Route
              path='create-receipt'
              element={<PurchaseOrderReceiptPage />}
            />
          </Route>
        </Route>
        <Route path='/sales-orders' element={<SalesOrdersPage />}>
          <Route path='new' element={<SalesOrderNewPage />} />
          <Route path=':salesOrderId' element={<SalesOrderDetailPage />}>
            <Route path='edit' element={<SalesOrderEditPage />} />
            <Route path='create-issue' element={<SalesOrderReceiptPage />} />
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
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const calls = (method: string, path: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

/**
 * 在控件里选一项。会增长的字段（往来单位、仓库、项目、明细物料）已于 2026-12-04
 * 改成模态选择器：点字段按钮 → 选行 → 选定；其余小字典仍是内联下拉。
 */
const PICKER_FIELDS = new Set([
  'Supplier', 'Customer', 'Warehouse', 'Project', 'Item, line 1',
]);

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  option: string,
  scope: HTMLElement = document.body,
): Promise<void> {
  const itemLine = /^Item, line \d+$/u.test(name);
  if ((PICKER_FIELDS.has(name) || itemLine) && scope === document.body) {
    // 两步录入：点「添加明细」已经打开物料选择器，此时直接选行；换物料才点行内按钮。
    if (!itemLine || screen.queryByRole('dialog') === null) {
      await user.click(await within(scope).findByRole('button', { name }, WAIT));
    }
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    // 行分两列显示「编码」「名称」；先试整串，再试去掉编码的名称。
    const candidates = [option];
    const space = option.indexOf(' ');
    if (space > 0) candidates.push(option.slice(space + 1));
    let row = candidates
      .map((text) => within(dialog).queryByText(text))
      .find((found) => found !== null);
    if (!row) {
      row = await within(dialog).findByText(
        (_content, element) =>
          candidates.some((text) => element?.textContent?.includes(text)),
        {},
        WAIT,
      );
    }
    await user.click(row as HTMLElement);
    await user.click(
      within(dialog).getByRole('button', { name: enUS.erp.partyPick.pick }),
    );
    return;
  }
  await user.click(await within(scope).findByRole('combobox', { name }, WAIT));
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
}

/** 等选中的物料真被装配到行上（按钮文字变成「编码 名称」），再断言这一行画了什么。 */
async function chosenItem(name: string): Promise<void> {
  await waitFor(
    () =>
      expect(
        screen.getByRole('button', { name: 'Item, line 1' }),
      ).toHaveTextContent(name),
    WAIT,
  );
}

/**
 * 等对话框里的某个控件出现（权限落定、读到这一张单之前对话框里是一句「加载中」），
 * 返回它此刻所在的对话框。
 */
async function liveDialog(
  name: string,
  role: 'textbox' | 'combobox',
): Promise<HTMLElement> {
  const field = await screen.findByRole(role, { name }, WAIT);
  return field.closest<HTMLElement>('[role="dialog"]')!;
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items': () => page(ITEM_A, ITEM_B),
    'GET items/options': () =>
      page(
        ...[ITEM_A, ITEM_B].map((item) => ({
          id: item.id,
          code: item.code,
          name: item.name,
          spec: item.spec,
          unit: 'KG',
        })),
      ),
    'GET suppliers/options': () => page(PARTNER),
    'GET customers/options': () => page(PARTNER),
    'GET warehouses': () => page(WAREHOUSE),
    'GET purchase-orders': () => page(rawOrder(KINDS[0]!)),
    'GET sales-orders': () => page(rawOrder(KINDS[1]!)),
    'GET purchase-orders/o1': () => rawOrder(KINDS[0]!),
    'GET sales-orders/o1': () => rawOrder(KINDS[1]!),
  };
});

describe.each(KINDS)('$kind order pages', (kind: Kind) => {
  it('代录的单据在编辑表单里显示「谁代谁录入」', async () => {
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () => rawOrder(kind, {
        handlerUserId: 'u-nominee',
        handler: { userId: 'u-nominee', name: 'Nominee Buyer' },
        createdBy: { userId: 'u-recorder', name: 'Actual Recorder' },
      }),
    };
    await renderAt(`${kind.path}/o1/edit`, writer(kind));

    // 先等到经办人字段真的出现，再断言标识，别拿骨架凑一个永远绿的「不存在」。
    const current = await screen.findByTestId('handler-current', {}, WAIT);
    expect(current).toHaveTextContent('Nominee Buyer');
    expect(await screen.findByTestId('handler-proxy-hint', {}, WAIT)).toHaveTextContent(
      enUS.orderDocs.form.handlerProxyHint
        .replace('{{actor}}', 'Actual Recorder')
        .replace('{{handler}}', 'Nominee Buyer'),
    );
  });

  it('R-133：明细编辑器默认不显示单件成本，也不现查成本', async () => {
    const user = userEvent.setup();
    await renderAt(`${kind.path}/new`, writer(kind));
    await user.click(
      await screen.findByRole('button', { name: 'Add line' }, WAIT),
    );
    await choose(user, 'Item, line 1', `${ITEM_A.code} ${ITEM_A.name}`);
    expect(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    ).toBeVisible();
    expect(
      screen.queryByRole('columnheader', { name: enUS.orderDocs.fields.unitCost }),
    ).toBeNull();
    expect(
      api.mock.calls.some(([call]) => call.path === 'quotations/unit-cost'),
    ).toBe(false);
  });

  it('经办人就是录入人时不显示代录标识', async () => {
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () => rawOrder(kind, {
        handlerUserId: 'u-recorder',
        handler: { userId: 'u-recorder', name: 'Actual Recorder' },
        createdBy: { userId: 'u-recorder', name: 'Actual Recorder' },
      }),
    };
    await renderAt(`${kind.path}/o1/edit`, writer(kind));

    expect(
      await screen.findByTestId('handler-current', {}, WAIT),
    ).toHaveTextContent('Actual Recorder');
    expect(screen.queryByTestId('handler-proxy-hint')).toBeNull();
  });

  it('没有 proxyEntry 授权：编辑页没有更改经办人的入口，保存也不送 handlerUserId', async () => {
    const user = userEvent.setup();
    let patched: unknown;
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () => rawOrder(kind, {
        handlerUserId: 'u-nominee',
        handler: { userId: 'u-nominee', name: 'Nominee Buyer' },
        createdBy: { userId: 'u-recorder', name: 'Actual Recorder' },
      }),
      [`PATCH ${kind.api}/o1`]: (call) => {
        patched = call.json;
        return rawOrder(kind, {
          handlerUserId: 'u-nominee',
          handler: { userId: 'u-nominee', name: 'Nominee Buyer' },
          createdBy: { userId: 'u-recorder', name: 'Actual Recorder' },
        });
      },
    };
    await renderAt(`${kind.path}/o1/edit`, writer(kind));

    expect(
      await screen.findByTestId('handler-current', {}, WAIT),
    ).toHaveTextContent('Nominee Buyer');
    expect(
      screen.queryByRole('combobox', { name: enUS[kind.l].handlerLabel }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: enUS.orderDocs.actions.changeHandler }),
    ).toBeNull();

    await user.type(
      await screen.findByRole('textbox', { name: 'Note' }, WAIT),
      ' edited',
    );
    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );
    await waitFor(() => expect(patched).toBeDefined(), WAIT);
    expect(patched).not.toHaveProperty('handlerUserId');
  });

  it('有 proxyEntry 授权：编辑页能改经办人，保存时送新经办人', async () => {
    const user = userEvent.setup();
    let patched: unknown;
    const base = {
      handlerUserId: 'u-self',
      handler: { userId: 'u-self', name: 'Self Buyer' },
      createdBy: { userId: 'u-self', name: 'Self Buyer' },
    };
    handlers = {
      ...handlers,
      'GET person-options': () => page(
        { userId: 'u-self', name: 'Self Buyer', departmentId: null, departmentName: null },
        { userId: 'u-other', name: 'Other Buyer', departmentId: null, departmentName: null },
      ),
      [`GET ${kind.api}/o1`]: () => rawOrder(kind, base),
      [`PATCH ${kind.api}/o1`]: (call) => {
        patched = call.json;
        return rawOrder(kind, {
          ...base,
          handlerUserId: 'u-other',
          handler: { userId: 'u-other', name: 'Other Buyer' },
        });
      },
    };
    await renderAt(`${kind.path}/o1/edit`, proxyWriter(kind));

    const combo = await screen.findByRole(
      'combobox',
      { name: enUS[kind.l].handlerLabel },
      WAIT,
    );
    expect(combo).toHaveTextContent('Self Buyer');
    await user.click(combo);
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Other',
    );
    await user.click(await screen.findByRole('option', { name: 'Other Buyer' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );
    await waitFor(() => expect(patched).toBeDefined(), WAIT);
    expect(patched).toMatchObject({ handlerUserId: 'u-other' });
  });

  const text = say(kind);
  const makePath = `${kind.api}/o1/${kind.makeSegment}`;

  it('draws the detail edit and cancel buttons from the action icon map', async () => {
    await renderAt(`${kind.path}/o1`, writer(kind));

    // 等详情的操作真的出来再断言，别拿骨架或空态凑一个永远绿的测试。
    const edit = await screen.findByText('Edit', {}, WAIT);
    expectActionIcon(
      edit.closest<HTMLElement>('a, button') ?? edit,
      ACTION_ICONS.edit,
      `${kind.kind} detail edit`,
    );
    const cancel = await screen.findByRole(
      'button',
      { name: 'Cancel order' },
      WAIT,
    );
    expectActionIcon(cancel, ACTION_ICONS.cancel, `${kind.kind} detail cancel`);
  });

  it('lists orders with a link to each one and sends only the list parameters of the contract', async () => {
    const user = userEvent.setup();
    await renderAt(kind.path, writer(kind));

    expect(await screen.findByText(kind.no.first, {}, WAIT)).toBeVisible();
    // 首列点开这一张单；「新建」带着列表的查询串。
    expect(screen.getByRole('link', { name: kind.no.first })).toHaveAttribute(
      'href',
      `${kind.path}/o1`,
    );
    expect(
      await screen.findByRole('button', { name: text.newLabel }, WAIT),
    ).toHaveAttribute('href', `${kind.path}/new`);
    expect(calls('GET', kind.api).map((call) => call.query)).toEqual([
      { page: '1', pageSize: '20' },
    ]);
    // 默认只有搜索框；点「筛选」才展开第二行（状态、往来单位、创建时间）。
    expect(
      screen.queryByRole('combobox', { name: 'Status' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Filters/ }));
    const status = await screen.findByRole(
      'combobox',
      { name: 'Status' },
      WAIT,
    );
    expect(
      await screen.findByRole('combobox', { name: text.partnerLabel }, WAIT),
    ).toBeInTheDocument();
    // 选一个状态就带着它重新取数。
    await user.click(status);
    await user.click(
      await screen.findByRole('option', { name: text.ordered }, WAIT),
    );
    await waitFor(
      () =>
        expect(calls('GET', kind.api).at(-1)?.query).toEqual({
          status: 'ordered',
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
  });

  it('shows the arrived / shipped status on the list row, the same as on the detail', async () => {
    const done = kind.kind === 'purchase' ? 'received' : 'shipped';
    const label = enUS[kind.l].status.done;
    handlers = {
      ...handlers,
      [`GET ${kind.api}`]: () => page(rawOrder(kind, { status: done })),
    };
    await renderAt(kind.path, writer(kind));

    // 先等到列表真的渲染出来，再断言状态列里的那枚徽标。
    const row = await screen.findByRole('link', { name: kind.no.first }, WAIT);
    expect(row.closest('tr')).not.toBeNull();
    expect(
      within(row.closest('tr')!).getByText(label),
    ).toBeInTheDocument();
  });

  it('shows an inactive partner by code and name in the edit form, with a hint', async () => {
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () =>
        rawOrder(kind, {
          [kind.kind === 'purchase' ? 'supplier' : 'customer']: {
            ...PARTNER,
            status: 'inactive',
          },
        }),
    };
    await renderAt(`${kind.path}/o1/edit`, writer(kind));

    const trigger = await screen.findByRole(
      'button',
      { name: text.partnerLabel },
      WAIT,
    );
    await waitFor(
      () =>
        expect(trigger).toHaveTextContent(
          `${PARTNER.code} ${PARTNER.name}`,
        ),
      WAIT,
    );
    expect(
      screen.getByText('That partner is inactive; reactivate it first.'),
    ).toBeInTheDocument();
  });

  it('shows a read-only viewer no create button and no row menu', async () => {
    await renderAt(kind.path, viewer(kind));

    expect(await screen.findByText(kind.no.first, {}, WAIT)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull(), WAIT);

    expect(
      screen.queryByRole('button', { name: text.newLabel }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: `Actions for ${kind.no.first}` }),
    ).not.toBeInTheDocument();
  });

  it('仓库名称读不到时表头显示 — 而不是内部编号', async () => {
    const warehouseId = '5bbf16f2-d00c-48e6-a204-6e4a8bf2d3de';
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () => rawOrder(kind, { warehouseId }),
    };
    await renderAt(`${kind.path}/o1`, viewer(kind));
    const label = await screen.findByText(
      enUS.orderDocs.fields.warehouse,
      { selector: 'dt' },
      WAIT,
    );
    expect(screen.queryByText(warehouseId)).toBeNull();
    const value = label.closest('div')?.querySelector('dd');
    expect(value).not.toBeNull();
    expect(value).toHaveTextContent('—');
  });

  it('creates a draft on the new page, lands on it and submits it', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      [`POST ${kind.api}`]: (call) => {
        const body = call.json as {
          lines: { itemId: string; qty: number; price?: number }[];
          remark?: string;
        };
        stored.created = body;
        stored.order = rawOrder(kind, {
          id: 'o9',
          orderNo: kind.no.created,
          remark: body.remark ?? '',
          lines: body.lines.map((line, index) => ({
            id: `n${index + 1}`,
            itemId: line.itemId,
            qty: line.qty,
            price: line.price ?? null,
            receivedQty: 0,
            shippedQty: 0,
            remainingQty: line.qty,
          })),
        });
        return stored.order;
      },
      [`GET ${kind.api}/o9`]: () => stored.order,
      [`POST ${kind.api}/o9/submit`]: () => {
        stored.order = {
          ...(stored.order as object),
          status: 'ordered',
          submittedAt: NOW,
        };
        return stored.order;
      },
    };
    const view = await renderAt(`${kind.path}/new`, writer(kind));

    // R-022 第三批 RS-SAL-008：销售订单新建页默认勾选「连续新建」，会停在新建页；
    // 这条用例验的是保存后落到详情，所以先取消勾选。采购订单没有这个勾选框。
    if (kind.kind === 'sales') {
      await user.click(
        await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT),
      );
    }
    await choose(user, text.partnerLabel, `${PARTNER.code} ${PARTNER.name}`);
    await user.click(
      await screen.findByRole('button', { name: 'Add line' }, WAIT),
    );
    await choose(user, 'Item, line 1', `${ITEM_A.code} ${ITEM_A.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
      '10',
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Unit price, line 1' }, WAIT),
      '2.5',
    );
    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );

    await waitFor(
      () =>
        expect(stored.created).toEqual({
          [kind.partnerKey]: PARTNER.id,
          orderDate: today(),
          remark: '',
          // RS-SAL-005：单位系数缺省 1，基本单位数量随数量算出 10。
          lines: [{ itemId: ITEM_A.id, qty: 10, price: 2.5, baseQty: 10 }],
        }),
      WAIT,
    );
    expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: text.createdToast }),
    ]);
    // 新建的到了这张单的页面：单号、状态、明细里的物料。
    expect(await screen.findByText(kind.no.created, {}, WAIT)).toBeVisible();
    expect(await screen.findByText(ITEM_A.name, {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('location')).toHaveTextContent(`${kind.path}/o9`);

    // 下单（确认）之后：明细锁定，没有「编辑」，主按钮变成生成入库单（出库单）。
    await user.click(
      await screen.findByRole('button', { name: text.submit }, WAIT),
    );
    // R-134：两类订单点提交都先弹确认框。
    if (kind.kind === 'sales') {
      const confirmDialog = await screen.findByRole('dialog', {}, WAIT);
      await user.click(within(confirmDialog).getByRole('combobox', {
        name: enUS.salesOrders.customerConfirm.method,
      }, WAIT));
      await user.click(await screen.findByRole('option', {
        name: enUS.salesOrders.customerConfirm.notConfirmed,
      }, WAIT));
      await user.click(within(confirmDialog).getByTestId('customer-confirm-submit'));
    } else {
      const confirmDialog = await screen.findByRole('alertdialog', {}, WAIT);
      expect(confirmDialog).toHaveTextContent(
        enUS.purchaseOrders.submitConfirm.title.replace(
          '{{name}}',
          kind.no.created,
        ),
      );
      expect(confirmDialog).toHaveTextContent(
        enUS.purchaseOrders.submitConfirm.description,
      );
      expect(calls('POST', `${kind.api}/o9/submit`)).toHaveLength(0);
      await user.click(
        within(confirmDialog).getByRole('button', { name: text.submit }),
      );
    }
    await waitFor(
      () => expect(calls('POST', `${kind.api}/o9/submit`)).toHaveLength(1),
      WAIT,
    );
    expect(await screen.findByText(text.ordered, {}, WAIT)).toBeVisible();
    expect(view.toasts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'success',
          title: text.submittedToast,
        }),
      ]),
    );
    expect(
      screen.queryByRole('button', { name: 'Edit' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: text.make })).toHaveAttribute(
      'href',
      `${kind.path}/o9/${kind.makeSegment}`,
    );
  });

  it('点添加明细不选物料关掉选择器：不产生空行，保存草稿仍是 0 行', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      [`POST ${kind.api}`]: (call) => {
        const body = call.json as { lines: unknown[] };
        stored.created = body;
        stored.order = rawOrder(kind, {
          id: 'o9',
          orderNo: kind.no.created,
          [kind.partnerKey]: '',
          [kind.kind === 'purchase' ? 'supplier' : 'customer']: null,
          lines: [],
        });
        return stored.order;
      },
      [`GET ${kind.api}/o9`]: () => stored.order,
    };
    await renderAt(`${kind.path}/new`, writer(kind));
    if (kind.kind === 'sales') {
      await user.click(
        await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT),
      );
    }
    await user.click(
      await screen.findByRole('button', { name: 'Add line' }, WAIT),
    );
    const picker = await screen.findByRole('dialog', {}, WAIT);
    expect(within(picker).getByRole('button', { name: enUS.erp.partyPick.pick })).toBeDisabled();
    await user.click(within(picker).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    expect(
      screen.queryByRole('textbox', { name: 'Quantity, line 1' }),
    ).toBeNull();
    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );
    await waitFor(() => expect(calls('POST', kind.api)).toHaveLength(1), WAIT);
    expect(stored.created).toMatchObject({ lines: [] });
    expect(stored.created).not.toHaveProperty(kind.partnerKey);

    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent(`${kind.path}/o9`),
      WAIT,
    );
    expect(
      await screen.findByText(enUS.orderDocs.form.linesEmpty, {}, WAIT),
    ).toBeVisible();

    await user.click(
      await screen.findByRole('button', { name: enUS.erp.actions.edit }, WAIT),
    );
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent(`${kind.path}/o9/edit`),
      WAIT,
    );
    expect(
      (await screen.findAllByText(enUS.orderDocs.form.linesEmpty, {}, WAIT)).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByRole('textbox', { name: 'Quantity, line 1' }),
    ).toBeNull();
  });

  it('草稿缺往来单位与明细时点下单：本地结构检查拦下并显示还差…去编辑，不发提交请求', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () => rawOrder(kind, {
        [kind.partnerKey]: '',
        [kind.kind === 'purchase' ? 'supplier' : 'customer']: null,
        lines: [],
      }),
    };
    await renderAt(`${kind.path}/o1`, writer(kind));
    expect(await screen.findByText(kind.no.first, {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: text.submit }, WAIT),
    );
    const prefix = enUS.orderDocs.readiness.blocked
      .replace('{{count}}', '2')
      .split('{{issues}}')[0]!
      .replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const alert = await screen.findByText(new RegExp(prefix, 'u'), {}, WAIT);
    expect(alert).toBeVisible();
    expect(alert.textContent).toContain(
      enUS.orderDocs.errors.partnerRequired.replace(
        '{{partner}}',
        enUS[kind.l].partnerLabel,
      ),
    );
    expect(alert.textContent).toContain(enUS.orderDocs.errors.linesRequired);
    if (kind.kind === 'sales') expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('POST', `${kind.api}/o1/submit`)).toHaveLength(0);
  });

  it('R-135：销售订单与采购订单明细没有报价单的待定品名输入（共用编辑器开关默认关）', async () => {
    const user = userEvent.setup();
    await renderAt(`${kind.path}/new`, writer(kind));
    await user.click(
      await screen.findByRole('button', { name: 'Add line' }, WAIT),
    );
    await choose(user, 'Item, line 1', `${ITEM_A.code} ${ITEM_A.name}`);
    await screen.findByRole('button', { name: 'Item, line 1' }, WAIT);
    const pendingLabel = enUS.orderDocs.fields.pendingItemNameInLine.replace('{{row}}', '1');
    expect(screen.queryByRole('textbox', { name: pendingLabel })).toBeNull();
  });

  it('RS-SAL-005：明细三列可填，基本单位数量按单位系数换算，保存后详情与编辑可见', async () => {
    const user = userEvent.setup();
    const auxItem = { ...ITEM_A, auxUnitCode: 'BOX', unitRatio: 24 };
    const stored: Raw = {};
    const savedOrder = (body: Raw): Raw =>
      rawOrder(kind, {
        id: 'o-aux',
        orderNo: kind.no.created,
        lines: [{
          id: 'l-aux',
          itemId: auxItem.id,
          qty: 2,
          price: 10,
          receivedQty: 0,
          shippedQty: 0,
          remainingQty: 2,
          unitRelation: '1 box = 24 pcs',
          baseQty: 48,
          auxUnit: 'box',
        }],
        ...(body as object),
      });
    handlers = {
      ...handlers,
      'GET items': () => page(auxItem, ITEM_B),
      [`POST ${kind.api}`]: (call) => {
        stored.body = call.json;
        stored.order = savedOrder(call.json as Raw);
        return stored.order;
      },
      [`GET ${kind.api}/o-aux`]: () => stored.order,
    };
    await renderAt(`${kind.path}/new`, writer(kind));

    if (kind.kind === 'sales') {
      await user.click(
        await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT),
      );
    }
    await choose(user, text.partnerLabel, `${PARTNER.code} ${PARTNER.name}`);
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await choose(user, 'Item, line 1', `${auxItem.code} ${auxItem.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
      '2',
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Unit price, line 1' }, WAIT),
      '10',
    );
    // 单位系数 24：基本单位数量默认算成 2 × 24。
    expect(
      await screen.findByRole('textbox', { name: 'Base quantity, line 1' }, WAIT),
    ).toHaveValue('48');
    await user.type(
      await screen.findByRole('textbox', { name: 'Unit relation, line 1' }, WAIT),
      '1 box = 24 pcs',
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Auxiliary unit, line 1' }, WAIT),
      'box',
    );
    await waitFor(() => {
      expect(
        screen.getByRole('textbox', { name: 'Unit relation, line 1' }),
      ).toHaveValue('1 box = 24 pcs');
      expect(
        screen.getByRole('textbox', { name: 'Auxiliary unit, line 1' }),
      ).toHaveValue('box');
      expect(
        screen.getByRole('textbox', { name: 'Base quantity, line 1' }),
      ).toHaveValue('48');
    }, WAIT);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(
      () => expect(stored.body).toMatchObject({
        lines: [{
          itemId: auxItem.id,
          qty: 2,
          price: 10,
          unitRelation: '1 box = 24 pcs',
          baseQty: 48,
          auxUnit: 'box',
        }],
      }),
      WAIT,
    );
    // 保存后落到详情：三列都画出来。
    expect(await screen.findByText('1 box = 24 pcs', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('48', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('box', {}, WAIT)).toBeVisible();

    // 再进编辑：表单里三列原样回读，基本数量仍是 48。
    await user.click(await screen.findByRole('button', { name: 'Edit' }, WAIT));
    expect(
      await screen.findByRole('textbox', { name: 'Unit relation, line 1' }, WAIT),
    ).toHaveValue('1 box = 24 pcs');
    expect(
      await screen.findByRole('textbox', { name: 'Base quantity, line 1' }, WAIT),
    ).toHaveValue('48');
    expect(
      await screen.findByRole('textbox', { name: 'Auxiliary unit, line 1' }, WAIT),
    ).toHaveValue('box');
  });

  it('RS-SAL-005：明细五列只读属性随选中物料带出，换物料后跟着变，空值画横线', async () => {
    const user = userEvent.setup();
    const attrItem = {
      ...ITEM_A,
      id: 'i-attr',
      code: 'M2611180009',
      name: 'Sample Bearing',
      brand: 'Sample Brand',
      manufacturerModel: '6205-2RS',
      englishName: 'Sample Bearing EN',
      categoryCode: 'CAT-33',
      barcode: '6901234567890',
    };
    // 从选择器新选、且不在档案列表里的物品：五列的值只能来自选项端点的回包。
    const pickedOnly = {
      ...ITEM_B,
      id: 'i-picked',
      code: 'M2611180010',
      name: 'Sample Pulley',
      brand: 'Other Brand',
      manufacturerModel: 'PL-90',
      englishName: 'Sample Pulley EN',
      categoryCode: 'CAT-99',
      barcode: '6901234500001',
    };
    const category = {
      id: 'c3',
      code: 'CAT-33',
      name: 'Bearings',
      parentId: 'c2',
      sort: 0,
      status: 'active',
      // 服务端从根拼到它自己；页面只负责用「 / 」连起来。
      path: [
        { code: 'CAT-11', name: 'Mechanical' },
        { code: 'CAT-22', name: 'Parts' },
        { code: 'CAT-33', name: 'Bearings' },
      ],
    };
    handlers = {
      ...handlers,
      'GET items': () => page(attrItem, ITEM_B),
      'GET items/options': () =>
        page(optionOf(attrItem), optionOf(pickedOnly), optionOf(ITEM_B)),
      'GET units': () => page(),
      'GET item-categories': () => page(category),
    };
    await renderAt(`${kind.path}/new`, writer(kind));
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await choose(user, 'Item, line 1', `${attrItem.code} ${attrItem.name}`);

    // 先等到物品的值装配出来，再断言列头与其余格子，不拿选择器的中间态凑数。
    expect(await screen.findByText('Sample Brand', {}, WAIT)).toBeVisible();
    const headers = screen
      .getAllByRole('columnheader')
      .map((header) => header.textContent?.trim() ?? '');
    expect(headers).toEqual(
      expect.arrayContaining([
        enUS.orderDocs.fields.brand,
        enUS.orderDocs.fields.manufacturerModel,
        enUS.orderDocs.fields.englishName,
        enUS.orderDocs.fields.category,
        enUS.orderDocs.fields.barcode,
      ]),
    );
    // 五列的值与物品一致；类目是一整条层级路径，不是编码。
    expect(screen.getByText('6205-2RS')).toBeVisible();
    expect(screen.getByText('Sample Bearing EN')).toBeVisible();
    expect(screen.getByText('Mechanical / Parts / Bearings')).toBeVisible();
    expect(screen.getByText('6901234567890')).toBeVisible();

    // 换一个不在档案列表里的物品：值跟着选项回包变，不留上一件的值。
    await choose(user, 'Item, line 1', `${pickedOnly.code} ${pickedOnly.name}`);
    expect(await screen.findByText('Other Brand', {}, WAIT)).toBeVisible();
    expect(screen.getByText('PL-90')).toBeVisible();
    expect(screen.getByText('Sample Pulley EN')).toBeVisible();
    expect(screen.getByText('6901234500001')).toBeVisible();
    // 字典里没有这个类目时退回编码本身，不露 UUID。
    expect(screen.getByText('CAT-99')).toBeVisible();
    expect(screen.queryByText('Sample Brand')).toBeNull();
    expect(screen.queryByText('Mechanical / Parts / Bearings')).toBeNull();

    // 再换到没有这些属性的物品：五格都画「—」。
    await choose(user, 'Item, line 1', `${ITEM_B.code} ${ITEM_B.name}`);
    await waitFor(() => {
      expect(screen.queryByText('Other Brand')).toBeNull();
      expect(screen.queryByText('PL-90')).toBeNull();
      expect(screen.queryByText('Sample Pulley EN')).toBeNull();
      expect(screen.queryByText('CAT-99')).toBeNull();
      expect(screen.queryByText('6901234500001')).toBeNull();
    }, WAIT);
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(5);
  });

  it('RS-SAL-005：明细「图片」列画选中物品的首图，换物料跟着变，无图的格子为空', async () => {
    const user = userEvent.setup();
    // 档案列表里的物品：首图来自列表读行的 itemImageFileId。
    const listedImage = {
      ...ITEM_A,
      id: 'i-image',
      code: 'M2611180011',
      name: 'Sample Bearing',
      itemImageFileId: 'file-listed',
    };
    // 只在选项回包里出现的物品：映射到行上时也要带上首图。
    const pickedImage = {
      ...ITEM_B,
      id: 'i-picked-image',
      code: 'M2611180012',
      name: 'Sample Pulley',
      itemImageFileId: 'file-picked',
    };
    handlers = {
      ...handlers,
      'GET items': () => page(listedImage, ITEM_B),
      'GET items/options': () =>
        page(optionOf(listedImage), optionOf(pickedImage), optionOf(ITEM_B)),
    };
    await renderAt(`${kind.path}/new`, writer(kind));
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await choose(user, 'Item, line 1', `${listedImage.code} ${listedImage.name}`);

    if (kind.kind === 'purchase') {
      // RS-PUR-015（复刻功能语义清单 :134）：采购明细列不含图片列，采购侧不画。
      await chosenItem(listedImage.name);
      await waitFor(() => {
        expect(
          screen.queryByRole('columnheader', { name: 'Image' }),
        ).toBeNull();
        expect(
          screen.queryByRole('img', { name: 'Item image, line 1' }),
        ).toBeNull();
      }, WAIT);
      return;
    }

    // 字段配置里有「图片」列；行上画的是物品首图的缩略图。
    expect(
      await screen.findByRole(
        'columnheader',
        { name: 'Image' },
        WAIT,
      ),
    ).toBeVisible();
    const first = await screen.findByRole(
      'img',
      { name: 'Item image, line 1' },
      WAIT,
    );
    expect(first.getAttribute('src')).toContain('file-listed');

    // 换一个不在档案列表里的物品：首图跟着选项回包变。
    await choose(user, 'Item, line 1', `${pickedImage.code} ${pickedImage.name}`);
    await waitFor(() => {
      expect(
        screen.getByRole('img', { name: 'Item image, line 1' }).getAttribute('src'),
      ).toContain('file-picked');
    }, WAIT);

    // 没有图片的物品：格子为空，不画占位符也不报错。
    await choose(user, 'Item, line 1', `${ITEM_B.code} ${ITEM_B.name}`);
    await waitFor(
      () =>
        expect(
          screen.queryByRole('img', { name: 'Item image, line 1' }),
        ).toBeNull(),
      WAIT,
    );
  });

  it('RS-SAL-005：详情明细同样画物品首图，无图的行不画', async () => {
    const listedImage = {
      ...ITEM_A,
      id: 'i1',
      name: 'Sample Steel Sheet',
      itemImageFileId: 'file-detail',
    };
    handlers = {
      ...handlers,
      'GET items': () => page(listedImage, ITEM_B),
    };
    await renderAt(`${kind.path}/o1`, writer(kind));

    if (kind.kind === 'purchase') {
      // RS-PUR-015（复刻功能语义清单 :134）：采购明细列不含图片列，详情也不画。
      expect(await screen.findByText(listedImage.name, {}, WAIT)).toBeVisible();
      expect(
        screen.queryByRole('columnheader', { name: 'Image' }),
      ).toBeNull();
      expect(screen.queryByRole('img', { name: 'Item image, line 1' })).toBeNull();
      return;
    }

    expect(
      await screen.findByRole(
        'columnheader',
        { name: 'Image' },
        WAIT,
      ),
    ).toBeVisible();
    const image = await screen.findByRole(
      'img',
      { name: 'Item image, line 1' },
      WAIT,
    );
    expect(image.getAttribute('src')).toContain('file-detail');
    // 第二行（i2）没有首图：这一格不画图。
    expect(
      screen.queryByRole('img', { name: 'Item image, line 2' }),
    ).toBeNull();
  });

  it('RS-SAL-005：没有 items.view 的会话取不到物品，图片列显示为空', async () => {
    const listedImage = {
      ...ITEM_A,
      itemImageFileId: 'file-denied',
    };
    const granted = (): boolean =>
      permissions.permissions.some((entry) => entry.resource.id === 'items');
    handlers = {
      ...handlers,
      // 服务端对没有 items.view 的会话回 403：图片列不能靠别处的物品列表偷看。
      'GET items': () =>
        granted() ? page(listedImage, ITEM_B) : new Response(null, { status: 403 }),
      'GET items/options': () =>
        granted() ? page(optionOf(listedImage)) : new Response(null, { status: 403 }),
    };
    const blind: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: writer(kind).permissions.filter(
        (entry) => entry.resource.id !== 'items',
      ),
    };
    const view = await renderAt(`${kind.path}/o1/edit`, blind);

    // 等明细行装配出来，再断言这一格里没有图（不是拿加载态凑数）。
    expect(
      await screen.findByRole('button', { name: 'Item, line 1' }, WAIT),
    ).toBeVisible();
    if (kind.kind === 'purchase') {
      // RS-PUR-015：采购明细连列都不出现。
      expect(
        screen.queryByRole('columnheader', { name: 'Image' }),
      ).toBeNull();
      expect(screen.queryByRole('img')).toBeNull();
      expect(view.toasts().filter((toast) => toast.type === 'error')).toEqual([]);
      return;
    }
    // 列仍在（字段配置里有），但格子为空：没有图片，也没有裂图或报错。
    expect(
      await screen.findByRole(
        'columnheader',
        { name: 'Image' },
        WAIT,
      ),
    ).toBeVisible();
    expect(screen.queryByRole('img')).toBeNull();
    expect(view.toasts().filter((toast) => toast.type === 'error')).toEqual([]);
  });

  it('RS-SAL-005：保存后详情的明细仍显示首图', async () => {
    const user = userEvent.setup();
    const imageItem = {
      ...ITEM_A,
      itemImageFileId: 'file-saved',
    };
    let stored: Raw = {};
    handlers = {
      ...handlers,
      'GET items': () => page(imageItem, ITEM_B),
      'GET items/options': () => page(optionOf(imageItem), optionOf(ITEM_B)),
      [`POST ${kind.api}`]: (call) => {
        const body = call.json as {
          lines: { itemId: string; qty: number; price?: number }[];
        };
        stored = rawOrder(kind, {
          id: 'o9',
          orderNo: kind.no.created,
          lines: body.lines.map((line, index) => ({
            id: `n${index + 1}`,
            itemId: line.itemId,
            qty: line.qty,
            price: line.price ?? null,
            receivedQty: 0,
            shippedQty: 0,
            remainingQty: line.qty,
          })),
        });
        return stored;
      },
      [`GET ${kind.api}/o9`]: () => stored,
    };
    await renderAt(`${kind.path}/new`, writer(kind));
    if (kind.kind === 'sales') {
      await user.click(
        await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT),
      );
    }
    await choose(user, text.partnerLabel, `${PARTNER.code} ${PARTNER.name}`);
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await choose(user, 'Item, line 1', `${imageItem.code} ${imageItem.name}`);
    if (kind.kind === 'purchase') {
      // RS-PUR-015：采购明细连列都不画，保存前后都不该有缩略图。
      await chosenItem(imageItem.name);
      await waitFor(() => {
        expect(
          screen.queryByRole('columnheader', { name: 'Image' }),
        ).toBeNull();
        expect(
          screen.queryByRole('img', { name: 'Item image, line 1' }),
        ).toBeNull();
      }, WAIT);
      return;
    }
    expect(
      await screen.findByRole('img', { name: 'Item image, line 1' }, WAIT),
    ).toHaveAttribute('src', expect.stringContaining('file-saved'));
    await user.type(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
      '10',
    );
    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );

    // 保存后落在详情：销售明细的图片列仍在，仍指向物品首图。
    expect(await screen.findByText(kind.no.created, {}, WAIT)).toBeVisible();
    const saved = await screen.findByRole(
      'img',
      { name: 'Item image, line 1' },
      WAIT,
    );
    expect(saved.getAttribute('src')).toContain('file-saved');
  });

  it('generates a draft stock document from the order and returns to the order', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      [`POST ${makePath}`]: () => ({
        id: 'd1',
        docNo: kind.no.doc,
        status: 'draft',
      }),
    };
    const view = await renderAt(
      `${kind.path}/o1/${kind.makeSegment}`,
      writer(kind),
    );

    const firstName = `${text.receiptLineTitle} 1`;
    const dialog = await liveDialog(firstName, 'textbox');
    const first = () =>
      within(dialog).findByRole('textbox', { name: firstName }, WAIT);
    // 每一行的本次数量默认就是未到货（未发货）数量。
    expect(await first()).toHaveValue('10');
    await choose(
      user,
      'Warehouse',
      `${WAREHOUSE.code} ${WAREHOUSE.name}`,
      dialog,
    );
    // 改小可以：第一行只生成 4。
    await user.clear(await first());
    await user.type(await first(), '4');
    await user.click(
      await within(dialog).findByRole('button', { name: 'Generate' }, WAIT),
    );

    await waitFor(
      () =>
        expect(calls('POST', makePath)[0]?.json).toEqual({
          warehouseId: WAREHOUSE.id,
          lines: [
            { lineId: 'l1', qty: 4 },
            { lineId: 'l2', qty: 4 },
          ],
        }),
      WAIT,
    );
    expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: text.madeToast }),
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    expect(screen.getByTestId('location')).toHaveTextContent(`${kind.path}/o1`);
  });

  it('keeps the dialog open with the server sentence when the endpoint answers 422', async () => {
    const user = userEvent.setup();
    const sentence = 'The quantity exceeds what remains on that line.';
    handlers = {
      ...handlers,
      [`POST ${makePath}`]: () =>
        rejected('ORDER_QTY_EXCEEDS_REMAINING', sentence),
    };
    const view = await renderAt(
      `${kind.path}/o1/${kind.makeSegment}`,
      writer(kind),
    );

    const firstName = `${text.receiptLineTitle} 1`;
    const dialog = await liveDialog(firstName, 'textbox');
    const first = () =>
      within(dialog).findByRole('textbox', { name: firstName }, WAIT);
    await choose(
      user,
      'Warehouse',
      `${WAREHOUSE.code} ${WAREHOUSE.name}`,
      dialog,
    );

    // 页面自己先拦：超过未到货数量不发请求，话标在这一行下面。
    await user.clear(await first());
    await user.type(await first(), '11');
    await user.click(
      await within(dialog).findByRole('button', { name: 'Generate' }, WAIT),
    );
    expect(
      await within(dialog).findByText(text.exceeds, {}, WAIT),
    ).toBeVisible();
    expect(calls('POST', makePath)).toEqual([]);

    // 改回未到货数量再提交，服务端仍拒绝（别人刚生成过）：显示服务端那句话，
    // 对话框不关、填的值还在、不发提示。
    await user.clear(await first());
    await user.type(await first(), '10');
    await user.click(
      await within(dialog).findByRole('button', { name: 'Generate' }, WAIT),
    );
    // 一句在上面的提示条里，一句标在这一行的数量下面，光标落到那一行。
    expect(await screen.findAllByText(sentence, {}, WAIT)).toHaveLength(2);
    expect(await first()).toHaveValue('10');
    expect(await first()).toHaveFocus();
    expect(
      await screen.findByRole('dialog', { name: text.make }, WAIT),
    ).toBeInTheDocument();
    expect(view.toasts()).toEqual([]);
    expect(calls('POST', makePath)).toHaveLength(1);
  });

  it('cancels an order only after the confirmation', async () => {
    const user = userEvent.setup();
    let current: Raw = rawOrder(kind);
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () => current,
      [`POST ${kind.api}/o1/cancel`]: () => {
        current = rawOrder(kind, { status: 'cancelled' });
        return current;
      },
    };
    const view = await renderAt(`${kind.path}/o1`, writer(kind));
    expect(
      await screen.findByRole('button', { name: 'Cancel order' }, WAIT),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel order' }));
    const confirm = await screen.findByRole('alertdialog', {}, WAIT);
    expect(
      await within(confirm).findByText(text.cancelTitle, {}, WAIT),
    ).toBeVisible();
    expect(
      within(confirm).getByRole('button', { name: 'Cancel order' }),
    ).toBeInTheDocument();
    // 没确认之前不发请求。
    expect(calls('POST', `${kind.api}/o1/cancel`)).toEqual([]);
    await user.click(
      within(confirm).getByRole('button', { name: 'Cancel order' }),
    );

    await waitFor(
      () => expect(calls('POST', `${kind.api}/o1/cancel`)).toHaveLength(1),
      WAIT,
    );
    expect(await screen.findByText(text.cancelled, {}, WAIT)).toBeVisible();
    expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: text.cancelledToast }),
    ]);
    // 已取消的单没有任何操作。
    await waitFor(
      () =>
        expect(
          screen.queryByRole('button', { name: 'Cancel order' }),
        ).toBeNull(),
      WAIT,
    );
    expect(
      screen.queryByRole('button', { name: text.submit }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: text.make }),
    ).not.toBeInTheDocument();
  });

  it('asks for a reason before cancelling a submitted order', async () => {
    const user = userEvent.setup();
    let current: Raw = rawOrder(kind, { status: 'ordered' });
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () => current,
      [`POST ${kind.api}/o1/cancel`]: () => {
        current = rawOrder(kind, { status: 'cancelled' });
        return current;
      },
    };
    const view = await renderAt(`${kind.path}/o1`, writer(kind));
    await user.click(
      await screen.findByRole('button', { name: 'Cancel order' }, WAIT),
    );
    expect(
      await screen.findByText(
        enUS.cancelOrderReason.title.replace('{{summary}}', kind.no.first),
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(screen.getByText(enUS.cancelOrderReason.description)).toBeVisible();
    const input = await screen.findByTestId('void-reason-input', {}, WAIT);
    const confirm = screen.getByTestId('void-reason-confirm');
    expect(confirm).toHaveTextContent(enUS.cancelOrderReason.confirm);
    expect(confirm, '空原因时确认按钮禁用').toBeDisabled();
    await user.type(input, '已提交录错，取消重开');
    expect(confirm, '填了原因才能确认').toBeEnabled();
    await user.click(confirm);
    await waitFor(
      () => expect(calls('POST', `${kind.api}/o1/cancel`)).toHaveLength(1),
      WAIT,
    );
    expect(calls('POST', `${kind.api}/o1/cancel`)[0]?.json).toEqual({
      reason: '已提交录错，取消重开',
    });
    expect(await screen.findByText(text.cancelled, {}, WAIT)).toBeVisible();
    expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: text.cancelledToast }),
    ]);
  });

  it('R-134 / D-223：列表取消已提交订单的弹窗用「取消」文案，点取消不发请求', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      [`GET ${kind.api}`]: () => page(rawOrder(kind, { status: 'ordered' })),
    };
    await renderAt(kind.path, writer(kind));
    expect(await screen.findByText(kind.no.first, {}, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', {
        name: `Actions for ${kind.no.first}`,
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: 'Cancel order' }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(dialog).toHaveTextContent(
      enUS.cancelOrderReason.title.replace('{{summary}}', kind.no.first),
    );
    expect(dialog).toHaveTextContent(enUS.cancelOrderReason.description);
    expect(dialog).not.toHaveTextContent(
      enUS.voidReason.title.replace('{{summary}}', kind.no.first),
    );
    await user.click(
      within(dialog).getByRole('button', { name: enUS.settings.cancel }),
    );
    await waitFor(
      () => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(calls('POST', `${kind.api}/o1/cancel`)).toHaveLength(0);
  });

  it('saves a draft with its whole document and returns to the order', async () => {
    const user = userEvent.setup();
    let patched: unknown;
    let saved: Raw = rawOrder(kind);
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () => saved,
      [`PATCH ${kind.api}/o1`]: (call) => {
        patched = call.json;
        // 保存之后回到这一张单，页面重新读一次：读到的就是刚存的那一份备注。
        const body = call.json as { remark?: string };
        saved = rawOrder(kind, { remark: body.remark ?? '' });
        return saved;
      },
    };
    const view = await renderAt(`${kind.path}/o1/edit`, writer(kind));

    await user.type(
      await screen.findByRole('textbox', { name: 'Note' }, WAIT),
      ' changed',
    );
    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );

    // 可改的字段全带上；单价没填的第二行不带 price 这个键。
    await waitFor(
      () =>
        expect(patched).toEqual({
          [kind.partnerKey]: PARTNER.id,
          orderDate: '2026-11-27',
          remark: 'Sample remark changed',
          lines: [
            { itemId: ITEM_A.id, qty: 10, price: 2.5 },
            { itemId: ITEM_B.id, qty: 4 },
          ],
        }),
      WAIT,
    );
    expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: text.savedToast }),
    ]);
    // 保存之后回到这一张单（不是列表），页面重新读一次：读到的就是刚存的那一份备注。
    await waitFor(
      () =>
        expect(screen.getByTestId('location')).toHaveTextContent(
          `${kind.path}/o1`,
        ),
      WAIT,
    );
    // 等编辑的子页真的卸掉，再对这一张单上的备注（表单还在的那一瞬，备注框里也是这句）。
    await waitFor(
      () =>
        expect(
          screen.queryByRole('textbox', { name: 'Note' }),
        ).not.toBeInTheDocument(),
      WAIT,
    );
    expect(
      await screen.findByText('Sample remark changed', {}, WAIT),
    ).toBeVisible();
  });

  it('refuses to edit an order that is no longer a draft', async () => {
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () =>
        rawOrder(kind, { status: 'ordered', submittedAt: NOW }),
    };
    await renderAt(`${kind.path}/o1/edit`, writer(kind));

    expect(await screen.findByText(text.notDraft, {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Save draft' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', { name: text.partnerLabel }),
    ).not.toBeInTheDocument();
    expect(calls('PATCH', `${kind.api}/o1`)).toEqual([]);
  });

  it('turns the edit page into the explanation when the server says the order was submitted meanwhile', async () => {
    const user = userEvent.setup();
    let reads = 0;
    handlers = {
      ...handlers,
      [`GET ${kind.api}/o1`]: () => {
        reads += 1;
        // 保存被拒之后页面重新读一次：这时它已经是已下单（已确认）。
        return reads > 1
          ? rawOrder(kind, { status: 'ordered', submittedAt: NOW })
          : rawOrder(kind);
      },
      [`PATCH ${kind.api}/o1`]: () =>
        rejected(
          'ORDER_NOT_DRAFT',
          'Only a draft order can be changed or submitted.',
        ),
    };
    await renderAt(`${kind.path}/o1/edit`, writer(kind));

    await user.type(
      await screen.findByRole('textbox', { name: 'Note' }, WAIT),
      ' changed',
    );
    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );

    expect(await screen.findByText(text.notDraft, {}, WAIT)).toBeVisible();
    expect(
      await waitFor(() => {
        expect(
          screen.queryByRole('button', { name: 'Save draft' }),
        ).not.toBeInTheDocument();
      }),
    ).toBeUndefined();
    expect(calls('PATCH', `${kind.api}/o1`)).toHaveLength(1);
    expect(reads).toBe(2);
  });

  it('sends the wave-0 fields in the create body and leaves server amounts alone', async () => {
    const user = userEvent.setup();
    let created: unknown;
    const waveWriter = (): AuthorizationSnapshot => ({
      unrestricted: false,
      permissions: [
        ...writer(kind).permissions,
        grant('bizDict', ['view']),
        grant('bizOptions', ['view']),
      ],
    });
    handlers = {
      ...handlers,
      'GET biz-dict/entries': (call) => {
        const type = call.query?.dictType;
        if (type === 'tax_rate')
          return page({
            id: 't1', dictType: type, code: '13', name: '13%', rate: 13,
            isDefault: true, sort: 0,
          });
        if (type === 'project')
          return page({
            id: 'pr1', dictType: type, code: 'PRJ-1', name: 'Sample Project',
            isDefault: false, sort: 0,
          });
        return page({
          id: 'st1', dictType: 'settlement', code: 'CASH', name: 'Cash',
          isDefault: false, sort: 0,
        });
      },
      'GET person-options': () =>
        page({ userId: 'u1', name: 'Sam Buyer', departmentId: null, departmentName: null }),
      [`POST ${kind.api}`]: (call) => {
        created = call.json;
        return rawOrder(kind, { id: 'o9', orderNo: kind.no.created });
      },
      [`GET ${kind.api}/o9`]: () => rawOrder(kind, { id: 'o9', orderNo: kind.no.created }),
    };
    await renderAt(`${kind.path}/new`, waveWriter());

    await choose(user, text.partnerLabel, `${PARTNER.code} ${PARTNER.name}`);
    await choose(user, 'Warehouse', `${WAREHOUSE.code} ${WAREHOUSE.name}`);
    await choose(user, 'Settlement method', 'Cash');
    await choose(user, 'Project', 'Sample Project');
    await user.type(await screen.findByRole('textbox', { name: 'Contact' }, WAIT), 'Sam');
    await user.type(await screen.findByRole('textbox', { name: 'Phone' }, WAIT), '000-1234');
    await user.type(await screen.findByRole('textbox', { name: kind.kind === 'purchase' ? 'Delivery address' : 'Delivery address' }, WAIT), 'Sample Street 1');
    await user.type(await screen.findByRole('textbox', { name: 'Discount amount' }, WAIT), '0.1235');
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await choose(user, 'Item, line 1', `${ITEM_A.code} ${ITEM_A.name}`);
    await user.type(await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT), '10');
    await user.type(await screen.findByRole('textbox', { name: 'Tax-excluded price, line 1' }, WAIT), '100');
    await user.type(await screen.findByRole('textbox', { name: 'Delivery date, line 1' }, WAIT), '2026-12-01');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      [kind.partnerKey]: PARTNER.id,
      warehouseId: WAREHOUSE.id,
      contactName: 'Sam',
      contactPhone: '000-1234',
      settlementCode: 'CASH',
      projectCode: 'PRJ-1',
      discountAmount: 0.1235,
      lines: [{
        itemId: ITEM_A.id,
        qty: 10,
        taxRate: 13,
        taxExcludedPrice: 100,
        deliveryDate: '2026-12-01',
      }],
    });
    // 前端不算金额：请求体里没有服务端算的列。
    const lines = (created as { lines: Record<string, unknown>[] }).lines;
    for (const key of ['taxExcludedAmount', 'taxAmount', 'taxIncludedAmount']) {
      expect(lines[0]).not.toHaveProperty(key);
    }
    expect(created).not.toHaveProperty('taxIncludedTotal');
  });

  it('uses shared number and amount fields in the order form', async () => {
    await renderAt(`${kind.path}/new`, writer(kind));
    const discount = await screen.findByRole('textbox', { name: 'Discount amount' }, WAIT);
    expect(discount).toHaveAttribute('inputmode', 'decimal');
    fireEvent.change(discount, { target: { value: '-5' } });
    expect(discount).toHaveValue('5.0000');
    fireEvent.change(discount, { target: { value: '0.1235' } });
    expect(discount).toHaveValue('0.1235');
    fireEvent.change(discount, { target: { value: '1234.5678' } });
    expect(discount).toHaveValue('1,234.5678');

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await choose(user, 'Item, line 1', `${ITEM_A.code} ${ITEM_A.name}`);
    const qty = () => screen.getByRole('textbox', { name: 'Quantity, line 1' });
    await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT);
    expect(qty()).toHaveAttribute('inputmode', 'decimal');
    expect(within(qty().closest('[data-slot=input-group]')!).getByText(ITEM_A.unitCode)).toBeInTheDocument();
    fireEvent.change(qty(), { target: { value: '-2' } });
    expect(qty()).toHaveValue('2');
    fireEvent.change(qty(), { target: { value: '1.23456' } });
    expect(qty()).toHaveValue('1.2345');
    fireEvent.keyDown(qty(), { key: 'ArrowUp' });
    expect(qty()).toHaveValue('2.2345');

    const taxRate = async () =>
      screen.findByLabelText('Tax rate, line 1', {}, WAIT);
    expect(
      await within((await taxRate()).closest('[data-slot=input-group]')!).findByText('%'),
    ).toBeInTheDocument();
    fireEvent.change(await taxRate(), { target: { value: '101' } });
    expect(await screen.findByRole('alert', WAIT)).toHaveTextContent('tax rate');
  });

  it('明细税率默认取字典 rate，档位可下拉选，不是 TR-xx', async () => {
    const user = userEvent.setup();
    const tiers = [
      { id: 't0', dictType: 'tax_rate', code: 'TR-00', name: '0%', rate: 0, isDefault: false, sort: 0 },
      { id: 't6', dictType: 'tax_rate', code: 'TR-06', name: '6%', rate: 6, isDefault: false, sort: 1 },
      { id: 't13', dictType: 'tax_rate', code: 'TR-13', name: '13%', rate: 13, isDefault: true, sort: 2 },
    ];
    const taxWriter: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...writer(kind).permissions,
        grant('bizDict', ['view']),
        grant('bizOptions', ['view']),
      ],
    };
    handlers = {
      ...handlers,
      'GET biz-dict/entries': (call) =>
        call.query?.dictType === 'tax_rate' ? page(...tiers) : page(),
    };
    await renderAt(`${kind.path}/new`, taxWriter);

    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await choose(user, 'Item, line 1', `${ITEM_A.code} ${ITEM_A.name}`);
    const taxRate = await screen.findByLabelText('Tax rate, line 1', {}, WAIT);
    // 钉住用户截图里的 bug：默认值必须是 rate 13，不能是 code TR-13。
    expect(taxRate).toHaveValue('13');
    expect(taxRate).not.toHaveValue('TR-13');

    await user.click(taxRate);
    expect(await screen.findByRole('option', { name: '13%' }, WAIT)).toBeVisible();
    expect(screen.getByRole('option', { name: '6%' })).toBeVisible();
    expect(screen.getByRole('option', { name: '0%' })).toBeVisible();

    await user.click(screen.getByRole('option', { name: '6%' }));
    expect(taxRate).toHaveValue('6');
  });

  it('draws price and amount columns only with viewPrice', async () => {
    const priced = rawOrder(kind, {
      taxIncludedTotal: 113,
      taxExcludedTotal: 100,
      taxTotal: 13,
      discountAmount: 0,
      payableTotal: 113,
      lines: [
        {
          id: 'l1', itemId: 'i1', qty: 10, price: 11.3,
          receivedQty: 0, shippedQty: 0, remainingQty: 10,
          taxRate: 13, taxExcludedPrice: 10,
          taxExcludedAmount: 100, taxAmount: 13, taxIncludedAmount: 113,
          deliveryDate: '2026-12-01',
        },
      ],
    });
    handlers = { ...handlers, [`GET ${kind.api}/o1`]: () => priced };

    await renderAt(`${kind.path}/o1`, viewer(kind));
    expect(await screen.findByText(kind.no.first, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: 'Unit price' })).toBeNull();
    expect(screen.queryByText('¥113.00')).toBeNull();

    // 同一个会话加上 viewPrice：列与服务端合计都出现。
    const pricedGrant = viewer(kind);
    pricedGrant.permissions[0]!.actions.push('viewPrice');
    await renderAt(`${kind.path}/o1`, pricedGrant);
    expect(await screen.findByRole('columnheader', { name: 'Unit price' }, WAIT)).toBeVisible();
    expect((await screen.findAllByText('¥113.00', {}, WAIT)).length).toBeGreaterThan(0);
  });

  it('shows the other role nothing and sends no request for the order', async () => {
    const other = KINDS.find((entry) => entry.kind !== kind.kind)!;
    await renderAt(`${kind.path}/o1`, writer(other));

    expect(await screen.findByText(DENIED, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(kind.no.first)).not.toBeInTheDocument();
    expect(screen.queryByText(ITEM_A.name)).not.toBeInTheDocument();
    expect(calls('GET', `${kind.api}/o1`)).toEqual([]);
    expect(calls('GET', kind.api)).toEqual([]);
  });
});

it('R-134：采购订单下单先弹确认框，点取消不发请求', async () => {
  const user = userEvent.setup();
  await renderAt('/purchase-orders/o1', writer(KINDS[0]!));
  expect(await screen.findByText(KINDS[0]!.no.first, {}, WAIT)).toBeVisible();
  await user.click(
    await screen.findByRole('button', { name: 'Place order' }, WAIT),
  );
  const dialog = await screen.findByRole('alertdialog', {}, WAIT);
  expect(dialog).toHaveTextContent(
    enUS.purchaseOrders.submitConfirm.title.replace('{{name}}', KINDS[0]!.no.first),
  );
  expect(dialog).toHaveTextContent(
    enUS.purchaseOrders.submitConfirm.description,
  );
  expect(calls('POST', 'purchase-orders/o1/submit')).toHaveLength(0);
  await user.click(
    within(dialog).getByRole('button', { name: enUS.settings.cancel }),
  );
  await waitFor(
    () => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
    WAIT,
  );
  expect(calls('POST', 'purchase-orders/o1/submit')).toHaveLength(0);
});

it('G36：采购订单下单确认框连点两次只发一次 POST', async () => {
  const user = userEvent.setup();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  handlers = {
    ...handlers,
    'POST purchase-orders/o1/submit': async () => {
      await gate;
      return rawOrder(KINDS[0]!, { status: 'ordered', submittedAt: NOW });
    },
  };
  await renderAt('/purchase-orders/o1', writer(KINDS[0]!));
  expect(await screen.findByText(KINDS[0]!.no.first, {}, WAIT)).toBeVisible();
  await user.click(
    await screen.findByRole('button', { name: 'Place order' }, WAIT),
  );
  const dialog = await screen.findByRole('alertdialog', {}, WAIT);
  const confirm = within(dialog).getByRole('button', { name: 'Place order' });
  // 同一批事件里连点两次（手机连触的竞态）：busy 状态还没重渲染，必须靠同步锁挡下第二次。
  await act(async () => {
    confirm.click();
    expect(
      confirm.disabled || confirm.getAttribute('aria-busy') === 'true',
    ).toBe(true);
    confirm.click();
    // 等两个请求（若有第二次）都进入 fetch，再数 POST。
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(calls('POST', 'purchase-orders/o1/submit')).toHaveLength(1);
  await act(async () => {
    release();
  });
  await waitFor(
    () => expect(calls('POST', 'purchase-orders/o1/submit')).toHaveLength(1),
    WAIT,
  );
});

// 缺陷 5 与界面模拟 SIMU-F06（欠账 D-077 的老缺口）：请购单转出的采购订单详情里，
// 「来源请购单」要是一条能点回原单的链接，文案自述「请购单 + 单据号」；
// 会话没有请购单读权限时不给链接、也不出现编号，只留一句不带编号的「请购单」。
it('RS-SAL-005：图片位不是图片时退回附件芯片，不留浏览器裂图', async () => {
  const user = userEvent.setup();
  const sales = KINDS[1]!;
  const withImage = { ...ITEM_A, itemImageFileId: 'file-pdf' };
  handlers = {
    ...handlers,
    'GET items': () => page(withImage, ITEM_B),
    'GET items/options': () => page(optionOf(withImage), optionOf(ITEM_B)),
  };
  await renderAt('/sales-orders/new', writer(sales));
  await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
  await choose(user, 'Item, line 1', `${withImage.code} ${withImage.name}`);
  const image = await screen.findByRole(
    'img',
    { name: 'Item image, line 1' },
    WAIT,
  );
  expect(image.getAttribute('src')).toContain('file-pdf');

  // 图片位允许 PDF（上传只校验 DOC_FILE_TYPES），取不到内容类型时按附件芯片降级。
  fireEvent.error(image);
  await waitFor(
    () =>
      expect(
        screen.queryByRole('img', { name: 'Item image, line 1' }),
      ).toBeNull(),
    WAIT,
  );
  expect(screen.getByText('Item image, line 1')).toBeVisible();
});

describe('purchase order backlink to its purchase request', () => {
  const sourcedOrder = () =>
    rawOrder(KINDS[0]!, {
      purchaseRequestId: 'pr-20261128-0001',
      purchaseRequestDocNo: 'QG-20261128-0001',
    });
  /** writer 的授权之外再给请购单的窄读（view）：只有它能看到回链。 */
  const withRequestView = (kind: Kind): AuthorizationSnapshot => {
    const snapshot = writer(kind);
    snapshot.permissions.push(grant('purchaseRequests', ['view']));
    return snapshot;
  };

  it('renders a self-describing link back to the source purchase request', async () => {
    handlers = { ...handlers, 'GET purchase-orders/o1': sourcedOrder };
    await renderAt('/purchase-orders/o1', withRequestView(KINDS[0]!));
    expect(
      await screen.findByText(
        enUS.orderDocs.fields.sourcePurchaseRequest,
        {},
        WAIT,
      ),
    ).toBeVisible();
    const linkText = enUS.orderDocs.fields.sourceRequestLink.replace(
      '{{docNo}}',
      'QG-20261128-0001',
    );
    const link = await screen.findByRole('link', { name: linkText }, WAIT);
    expect(link).toHaveAttribute(
      'href',
      '/purchase-requests/pr-20261128-0001',
    );
    expect(link, '文案带「请购单」与单据号，而不是内部编号').toHaveTextContent(
      linkText,
    );
    expect(link).not.toHaveTextContent('pr-20261128-0001');
  });

  it('shows no link and no number to a session that cannot read purchase requests', async () => {
    handlers = { ...handlers, 'GET purchase-orders/o1': sourcedOrder };
    // writer 不带 purchaseRequests 的任何动作：行保留，但链接与编号都不出现。
    await renderAt('/purchase-orders/o1', writer(KINDS[0]!));
    expect(
      await screen.findByText(
        enUS.orderDocs.fields.sourcePurchaseRequest,
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(
      await screen.findByText(
        enUS.orderDocs.fields.sourceRequestPlain,
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(
      document.querySelector('a[href="/purchase-requests/pr-20261128-0001"]'),
    ).toBeNull();
    expect(screen.queryAllByText(/QG-20261128-0001/u)).toEqual([]);
  });

  it('shows no backlink on an order that did not come from a purchase request', async () => {
    await renderAt('/purchase-orders/o1', writer(KINDS[0]!));
    await expect(
      screen.findByText(KINDS[0]!.no.first, {}, WAIT),
    ).resolves.toBeVisible();
    await waitFor(
      () =>
        expect(
          screen.queryByText(enUS.orderDocs.fields.sourcePurchaseRequest),
        ).not.toBeInTheDocument(),
      WAIT,
    );
  });
});

describe('R-021 条目 8：一键填充与从销售订单选择', () => {
  it('列头一键填充把同一交付日期写到每一行，清空则恢复为空', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-orders/new', writer(KINDS[0]!));
    await screen.findByRole('heading', {
      name: enUS.purchaseOrders.newTitle,
    }, WAIT);

    // 新建默认没有行；两步录入加两行（两个不同物料），两行都要被填到。
    await user.click(
      await screen.findByRole('button', { name: 'Add line' }, WAIT),
    );
    await choose(user, 'Item, line 1', `${ITEM_A.code} ${ITEM_A.name}`);
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await choose(user, 'Item, line 2', `${ITEM_B.code} ${ITEM_B.name}`);
    const fill = await screen.findByRole(
      'button',
      { name: 'Fill the delivery date for every line' },
      WAIT,
    );
    // 列头一眼看出是「批量」按钮，不再是一个和行内长得一样的日期框。
    expect(fill).toHaveTextContent('Fill all rows');
    expect(
      screen.queryByRole('textbox', {
        name: 'Fill the delivery date for every line',
      }),
    ).toBeNull();
    await user.click(fill);
    const grid = await screen.findByRole('grid', {}, WAIT);
    const day = grid.querySelector('button[data-day="12/1/2026"]');
    expect(day).not.toBeNull();
    await user.click(day as HTMLElement);
    await waitFor(
      () => {
        expect(screen.getByRole('textbox', { name: 'Delivery date, line 1' }))
          .toHaveValue('2026-12-01');
        expect(screen.getByRole('textbox', { name: 'Delivery date, line 2' }))
          .toHaveValue('2026-12-01');
      },
      WAIT,
    );

    // 清空：所有行的交付日期一起清空。
    await user.click(fill);
    await user.click(
      await screen.findByRole(
        'button',
        { name: enUS.datePicker.clear },
        WAIT,
      ),
    );
    await waitFor(
      () => {
        expect(screen.getByRole('textbox', { name: 'Delivery date, line 1' }))
          .toHaveValue('');
        expect(screen.getByRole('textbox', { name: 'Delivery date, line 2' }))
          .toHaveValue('');
      },
      WAIT,
    );
  });

  it('从销售订单选择带出物料与数量，单价留空，保存前可补往来单位', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    const pickerWriter: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...writer(KINDS[0]!).permissions,
        grant('salesOrders', ['purchaseOptions']),
      ],
    };
    handlers = {
      ...handlers,
      'GET sales-orders/purchase-options': () =>
        page({
          id: 'so1',
          orderNo: 'XS-20261127-0009',
          orderDate: '2026-11-27',
          itemSummary: [
            { code: ITEM_A.code, name: ITEM_A.name, spec: null, unitCode: ITEM_A.unitCode },
          ],
          lines: [
            {
              itemId: ITEM_A.id,
              itemCode: ITEM_A.code,
              itemName: ITEM_A.name,
              spec: null,
              unitCode: ITEM_A.unitCode,
              qty: 7,
            },
          ],
        }),
      'POST purchase-orders': (call) => {
        stored.created = call.json;
        return rawOrder(KINDS[0]!, { id: 'o9', orderNo: KINDS[0]!.no.created });
      },
      'GET purchase-orders/o9': () =>
        rawOrder(KINDS[0]!, { id: 'o9', orderNo: KINDS[0]!.no.created }),
    };
    await renderAt('/purchase-orders/new', pickerWriter);
    await screen.findByRole('heading', {
      name: enUS.purchaseOrders.newTitle,
    }, WAIT);

    await choose(
      user,
      enUS.purchaseOrders.partnerLabel,
      `${PARTNER.code} ${PARTNER.name}`,
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select from sales orders' }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    // 选择器只有单号、日期、物品与数量；没有客户与价格列。
    expect(within(dialog).queryByRole('columnheader', { name: 'Customer' })).toBeNull();
    expect(within(dialog).queryByRole('columnheader', { name: 'Unit price' })).toBeNull();
    expect(await within(dialog).findByText('XS-20261127-0009', {}, WAIT)).toBeVisible();
    await user.click(within(dialog).getByText('XS-20261127-0009'));
    const pick = await within(dialog).findByRole(
      'button',
      { name: enUS.erp.partyPick.pick },
      WAIT,
    );
    await waitFor(() => expect(pick).toBeEnabled(), WAIT);
    await user.click(pick);

    // 带出明细：物料、数量在；单价留空。
    expect(
      await screen.findByRole('button', { name: 'Item, line 1' }, WAIT),
    ).toHaveTextContent(`${ITEM_A.code} ${ITEM_A.name}`);
    expect(
      screen.getByRole('textbox', { name: 'Quantity, line 1' }),
    ).toHaveValue('7');
    expect(
      screen.getByRole('textbox', { name: 'Unit price, line 1' }),
    ).toHaveValue('');

    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );
    await waitFor(
      () =>
        expect(stored.created).toMatchObject({
          supplierId: PARTNER.id,
          lines: [{ itemId: ITEM_A.id, qty: 7 }],
        }),
      WAIT,
    );
  });
});

/** R-022 复刻补齐（第三批）RS-SAL-004：销售方只属于销售订单。 */
describe('RS-SAL-004 sales party', () => {
  const SALES_KIND = KINDS[1]!;
  const SALES_PARTY = { code: 'SP-01', name: 'Sample Seller', status: 'active' };
  const withDict = (kind: Kind): AuthorizationSnapshot => ({
    unrestricted: false,
    permissions: [...writer(kind).permissions, grant('bizDict', ['view'])],
  });

  it('lets the new sales order pick a seller from the dictionary and sends its code', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'GET biz-dict/entries': (call) =>
        call.query?.dictType === 'sales_party'
          ? page(SALES_PARTY)
          : page(),
      'POST sales-orders': (call) => {
        stored.created = call.json;
        return rawOrder(SALES_KIND, { id: 'o9', orderNo: SALES_KIND.no.created });
      },
      'GET sales-orders/o9': () => rawOrder(SALES_KIND, {
        id: 'o9',
        orderNo: SALES_KIND.no.created,
      }),
    };
    await renderAt('/sales-orders/new', withDict(SALES_KIND));

    await choose(user, 'Sales party', SALES_PARTY.name);
    await choose(user, enUS.salesOrders.partnerLabel, `${PARTNER.code} ${PARTNER.name}`);
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    await choose(user, 'Item, line 1', `${ITEM_A.code} ${ITEM_A.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
      '3',
    );
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(
      () => expect(stored.created).toMatchObject({
        salesPartyCode: SALES_PARTY.code,
        lines: [{ itemId: ITEM_A.id, qty: 3 }],
      }),
      WAIT,
    );
  });

  it('shows the seller name on the sales detail', async () => {
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(SALES_KIND, {
        salesPartyCode: SALES_PARTY.code,
        salesParty: { code: SALES_PARTY.code, name: SALES_PARTY.name },
      }),
    };
    await renderAt('/sales-orders/o1', withDict(SALES_KIND));
    expect(await screen.findByText(SALES_PARTY.name, {}, WAIT)).toBeVisible();
  });

  it('falls back to the seller code when the dictionary has no such entry', async () => {
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(SALES_KIND, {
        salesPartyCode: 'SP-GONE',
        salesParty: { code: 'SP-GONE', name: 'SP-GONE' },
      }),
    };
    await renderAt('/sales-orders/o1', withDict(SALES_KIND));
    expect(await screen.findByText('SP-GONE', {}, WAIT)).toBeVisible();
  });

  it('does not draw the seller select on the purchase order form', async () => {
    handlers = {
      ...handlers,
      'GET biz-dict/entries': () => page(SALES_PARTY),
    };
    await renderAt('/purchase-orders/new', withDict(KINDS[0]!));
    // 先等表单真的画出来，再断言这个下拉不存在。
    expect(
      await screen.findByRole('button', { name: 'Supplier' }, WAIT),
    ).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Sales party' })).toBeNull();
  });
});

describe('R028-02 销售订单的销售员筛选', () => {
  it('先输入再搜索：输入前不发人员请求，选中后写进筛选查询串', async () => {
    const SALES_KIND = KINDS[1]!;
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET person-options': (call) => {
        const q = String(call.query?.q ?? '').toLowerCase();
        const items =
          q !== '' && 'sam seller'.includes(q)
            ? [{ userId: 'u-seller', name: 'Sam Seller', departmentId: null, departmentName: null }]
            : [];
        return { items, total: items.length, page: 1, pageSize: 20 };
      },
    };
    const grants: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [...writer(SALES_KIND).permissions, grant('bizOptions', ['view'])],
    };
    await renderAt('/sales-orders', grants);
    await screen.findByText(SALES_KIND.no.first, {}, WAIT);
    await user.click(screen.getByRole('button', { name: /Filters/ }));
    const combo = await screen.findByRole(
      'combobox',
      { name: enUS.salesOrders.filters.handler },
      WAIT,
    );
    const personCalls = (): { query?: Record<string, unknown> }[] =>
      calls('GET', 'person-options') as unknown as { query?: Record<string, unknown> }[];
    await user.click(combo);
    expect(personCalls()).toHaveLength(0);
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sam',
    );
    await waitFor(() => expect(personCalls().at(-1)?.query?.q).toBe('Sam'), WAIT);
    await user.click(await screen.findByRole('option', { name: 'Sam Seller' }, WAIT));
    await waitFor(
      () =>
        expect(calls('GET', SALES_KIND.api).at(-1)?.query?.handlerUserId).toBe(
          'u-seller',
        ),
      WAIT,
    );
  });
});

describe('A2-F01 本单物料库存满足情况', () => {
  it('销售订单详情明细显示够用 / 缺 N 个单位 / —，全部仓库写明', async () => {
    const sales = KINDS[1]!;
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(sales, {
        lines: [
          {
            id: 'l1', itemId: 'i1', qty: 3,
            receivedQty: 0, shippedQty: 0, remainingQty: 3,
            stockSatisfaction: { status: 'sufficient', shortageQty: 0, scope: 'all' },
          },
          {
            id: 'l2', itemId: 'i2', qty: 5,
            receivedQty: 0, shippedQty: 0, remainingQty: 5,
            stockSatisfaction: { status: 'shortage', shortageQty: 2, scope: 'all' },
          },
          {
            id: 'l3', itemId: 'i3', qty: 1,
            receivedQty: 0, shippedQty: 0, remainingQty: 1,
            stockSatisfaction: { status: 'untracked', shortageQty: null, scope: 'all' },
          },
        ],
      }),
    };
    await renderAt('/sales-orders/o1', writer(sales));
    expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
    expect(await screen.findByRole(
      'columnheader',
      { name: enUS.orderDocs.fields.stockSatisfactionAllWarehouses },
      WAIT,
    )).toBeVisible();
    expect(screen.getByText(enUS.orderDocs.stock.sufficient)).toBeVisible();
    expect(
      screen.getByText(enUS.orderDocs.stock.shortage.replace('{{qty}}', '2')),
    ).toBeVisible();
    const cells = screen.getAllByTestId('stock-satisfaction');
    expect(cells.map((cell) => cell.getAttribute('data-status'))).toEqual([
      'sufficient', 'shortage', 'untracked',
    ]);
    expect(cells[2]).toHaveTextContent('—');
    expect(screen.queryAllByTestId('stock-same-item-hint')).toHaveLength(0);
  });

  it('同一物料多行时在库存满足情况后显示合并计算提示，单行不显示', async () => {
    const sales = KINDS[1]!;
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(sales, {
        lines: [
          {
            id: 'l1', itemId: 'i1', qty: 6,
            receivedQty: 0, shippedQty: 0, remainingQty: 6,
            stockSatisfaction: { status: 'shortage', shortageQty: 2, scope: 'all' },
          },
          {
            id: 'l2', itemId: 'i1', qty: 4,
            receivedQty: 0, shippedQty: 0, remainingQty: 4,
            stockSatisfaction: { status: 'shortage', shortageQty: 2, scope: 'all' },
          },
        ],
      }),
    };
    await renderAt('/sales-orders/o1', writer(sales));
    expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
    const hints = await screen.findAllByTestId('stock-same-item-hint', {}, WAIT);
    expect(hints).toHaveLength(2);
    for (const hint of hints) {
      expect(hint).toHaveTextContent(
        enUS.orderDocs.stock.sameItemMerged.replace('{{count}}', '2'),
      );
    }
  });

  it('采购订单详情不出现库存满足情况列', async () => {
    const purchase = KINDS[0]!;
    await renderAt('/purchase-orders/o1', writer(purchase));
    expect(await screen.findByText(purchase.no.first, {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('columnheader', { name: enUS.orderDocs.fields.stockSatisfaction }),
    ).toBeNull();
    expect(
      screen.queryByRole('columnheader', {
        name: enUS.orderDocs.fields.stockSatisfactionAllWarehouses,
      }),
    ).toBeNull();
  });

  it('R022-02: 有 inventory.balanceView 时销售订单详情显示现存量列，服务类行画 —', async () => {
    const sales = KINDS[1]!;
    const withOnHand: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...writer(sales).permissions.filter(
          (entry) => !(entry.resource.type === 'composite' && entry.resource.id === 'inventory'),
        ),
        grant('inventory', ['warehouseView', 'balanceView']),
      ],
    };
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(sales, {
        lines: [
          {
            id: 'l1', itemId: 'i1', qty: 3,
            receivedQty: 0, shippedQty: 0, remainingQty: 3,
            stockSatisfaction: { status: 'sufficient', shortageQty: 0, scope: 'all' },
            onHandQty: 12.5,
          },
          {
            id: 'l2', itemId: 'i2', qty: 5,
            receivedQty: 0, shippedQty: 0, remainingQty: 5,
            stockSatisfaction: { status: 'shortage', shortageQty: 2, scope: 'all' },
            onHandQty: 3,
          },
          {
            id: 'l3', itemId: 'i3', qty: 1,
            receivedQty: 0, shippedQty: 0, remainingQty: 1,
            stockSatisfaction: { status: 'untracked', shortageQty: null, scope: 'all' },
          },
        ],
      }),
    };
    await renderAt('/sales-orders/o1', withOnHand);
    expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
    expect(await screen.findByRole(
      'columnheader',
      { name: enUS.orderDocs.fields.onHandQty },
      WAIT,
    )).toBeVisible();
    await waitFor(
      () => expect(screen.getAllByTestId('stock-satisfaction')).toHaveLength(3),
      WAIT,
    );
    expect(screen.getAllByTestId('on-hand-qty').map((cell) => cell.textContent))
      .toEqual(['12.5', '3']);
    const serviceSatisfaction = screen
      .getAllByTestId('stock-satisfaction')
      .find((cell) => cell.getAttribute('data-status') === 'untracked');
    expect(serviceSatisfaction, '第三条是服务类行').toBeDefined();
    const serviceRow = serviceSatisfaction!.closest('tr');
    expect(serviceRow).not.toBeNull();
    const serviceTable = serviceRow!.closest('table');
    expect(serviceTable).not.toBeNull();
    const headers = within(serviceTable as HTMLElement).getAllByRole('columnheader');
    const onHandIndex = headers.findIndex(
      (header) => header.textContent === enUS.orderDocs.fields.onHandQty,
    );
    expect(onHandIndex).toBeGreaterThanOrEqual(0);
    expect(
      within(serviceRow!).getAllByRole('cell')[onHandIndex],
      '服务类物料界面显示 —',
    ).toHaveTextContent('—');
  });

  it('R022-02: 没有 inventory.balanceView 时销售订单详情不渲染现存量列', async () => {
    const sales = KINDS[1]!;
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(sales, {
        lines: [
          {
            id: 'l1', itemId: 'i1', qty: 3,
            receivedQty: 0, shippedQty: 0, remainingQty: 3,
            stockSatisfaction: { status: 'sufficient', shortageQty: 0, scope: 'all' },
            onHandQty: 12,
          },
        ],
      }),
    };
    await renderAt('/sales-orders/o1', writer(sales));
    expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
    expect(await screen.findByRole(
      'columnheader',
      { name: enUS.orderDocs.fields.stockSatisfactionAllWarehouses },
      WAIT,
    )).toBeVisible();
    expect(
      screen.queryByRole('columnheader', { name: enUS.orderDocs.fields.onHandQty }),
    ).toBeNull();
    expect(screen.queryByTestId('on-hand-qty')).toBeNull();
  });

  it('R022-02: 手机卡片显示现存量列名与数值', async () => {
    const sales = KINDS[1]!;
    const withOnHand: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...writer(sales).permissions.filter(
          (entry) => !(entry.resource.type === 'composite' && entry.resource.id === 'inventory'),
        ),
        grant('inventory', ['warehouseView', 'balanceView']),
      ],
    };
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(sales, {
        lines: [
          {
            id: 'l1', itemId: 'i1', qty: 3,
            receivedQty: 0, shippedQty: 0, remainingQty: 3,
            stockSatisfaction: { status: 'sufficient', shortageQty: 0, scope: 'all' },
            onHandQty: 12,
          },
        ],
      }),
    };
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await renderAt('/sales-orders/o1', withOnHand);
      expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
      await waitFor(
        () => expect(document.querySelector('[data-slot="data-table-card"]')).not.toBeNull(),
        WAIT,
      );
      expect(await screen.findByText(enUS.orderDocs.fields.onHandQty, {}, WAIT)).toBeVisible();
      expect(screen.getByTestId('on-hand-qty')).toHaveTextContent('12');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('G02 手机明细卡保留销售订单的数量与金额', () => {
  const pricedLine = {
    id: 'l1',
    itemId: 'i1',
    qty: 10,
    price: 100,
    receivedQty: 0,
    shippedQty: 0,
    remainingQty: 10,
    taxRate: 13,
    taxExcludedPrice: 88.5,
    taxExcludedAmount: 885,
    taxAmount: 115.05,
    taxIncludedAmount: 1000.05,
    stockSatisfaction: { status: 'shortage', shortageQty: 2, scope: 'warehouse' },
    onHandQty: 12.5,
  };
  const pricedViewer = (
    kind: Kind,
  ): AuthorizationSnapshot => ({
    unrestricted: false,
    permissions: [
      grant(kind.l, ['view', 'viewPrice']),
      grant('items', ['view']),
      grant('inventory', ['warehouseView', 'balanceView']),
    ],
  });
  const phone = () =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  const linesSection = async (): Promise<HTMLElement> => {
    const heading = await screen.findByRole(
      'heading', { name: enUS.orderDocs.fields.lines }, WAIT,
    );
    return heading.closest('section') as HTMLElement;
  };
  const lineCard = async (): Promise<HTMLElement> => {
    const section = await linesSection();
    await waitFor(
      () => expect(
        section.querySelector('[data-slot="data-table-card-body"]'),
      ).not.toBeNull(),
      WAIT,
    );
    return section.querySelector(
      '[data-slot="data-table-card-body"]',
    ) as HTMLElement;
  };

  it('销售订单详情手机卡：数量、金额、库存满足情况与现存量都带标签和值', async () => {
    const sales = KINDS[1]!;
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(sales, {
        status: 'ordered',
        submittedAt: NOW,
        taxIncludedTotal: 1000.05,
        payableTotal: 1000.05,
        lines: [pricedLine],
      }),
    };
    phone();
    try {
      await renderAt('/sales-orders/o1', pricedViewer(sales));
      expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
      const card = await lineCard();
      const pairs = [
        [enUS.orderDocs.fields.qty, '10'],
        [enUS.orderDocs.fields.stockSatisfactionCard, 'Short by 2 units'],
        [enUS.orderDocs.fields.onHandQty, '12.5'],
        [enUS.orderDocs.fields.price, '¥100.00'],
        [enUS.orderDocs.fields.taxExcludedPrice, '¥88.50'],
        [enUS.orderDocs.fields.taxExcludedAmount, '¥885.00'],
        [enUS.orderDocs.fields.taxAmount, '¥115.05'],
        [enUS.orderDocs.fields.taxIncludedAmount, '¥1,000.05'],
      ] as const;
      for (const [label, value] of pairs) {
        const term = await within(card).findByText(label, {}, WAIT);
        expect(term.parentElement).toHaveTextContent(value);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('销售订单详情手机卡给基本单位数量带列名，不再出现无标签的头部数字', async () => {
    const sales = KINDS[1]!;
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(sales, {
        status: 'ordered',
        submittedAt: NOW,
        taxIncludedTotal: 1000.05,
        payableTotal: 1000.05,
        lines: [{ ...pricedLine, baseQty: 24 }],
      }),
    };
    phone();
    try {
      await renderAt('/sales-orders/o1', pricedViewer(sales));
      expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
      const card = await lineCard();
      const label = await within(card).findByText(
        enUS.orderDocs.fields.baseQty,
        {},
        WAIT,
      );
      expect(label.tagName).toBe('DT');
      expect(label.parentElement).toHaveTextContent('24');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('销售订单详情桌面表仍显示全部列，不因手机卡标记少列', async () => {
    const sales = KINDS[1]!;
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(sales, {
        status: 'ordered',
        submittedAt: NOW,
        taxIncludedTotal: 1000.05,
        payableTotal: 1000.05,
        lines: [pricedLine],
      }),
    };
    await renderAt('/sales-orders/o1', pricedViewer(sales));
    expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
    const section = await linesSection();
    await waitFor(
      () => expect(section.querySelector('table')).not.toBeNull(),
      WAIT,
    );
    const table = section.querySelector('table') as HTMLElement;
    const names = [
      '#',
      enUS.orderDocs.fields.item,
      enUS.orderDocs.fields.unit,
      enUS.orderDocs.fields.image,
      enUS.orderDocs.fields.brand,
      enUS.orderDocs.fields.manufacturerModel,
      enUS.orderDocs.fields.englishName,
      enUS.orderDocs.fields.category,
      enUS.orderDocs.fields.barcode,
      enUS.orderDocs.fields.qty,
      enUS.orderDocs.fields.stockSatisfaction,
      enUS.orderDocs.fields.onHandQty,
      enUS.orderDocs.fields.unitRelation,
      enUS.orderDocs.fields.baseQty,
      enUS.orderDocs.fields.auxUnit,
      enUS.orderDocs.fields.taxRate,
      enUS.orderDocs.fields.deliveryDate,
      enUS.orderDocs.fields.shippedQty,
      enUS.orderDocs.fields.returnedQty,
      enUS.orderDocs.fields.netShippedQty,
      enUS.orderDocs.fields.unshippedQty,
      enUS.orderDocs.fields.price,
      enUS.orderDocs.fields.taxExcludedPrice,
      enUS.orderDocs.fields.taxExcludedAmount,
      enUS.orderDocs.fields.taxAmount,
      enUS.orderDocs.fields.taxIncludedAmount,
    ];
    for (const name of names) {
      expect(await within(table).findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
  });

  it('采购订单共用同一份明细列配置，手机卡同样保留数量与金额', async () => {
    const purchase = KINDS[0]!;
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () => rawOrder(purchase, {
        status: 'ordered',
        submittedAt: NOW,
        taxIncludedTotal: 1000.05,
        payableTotal: 1000.05,
        lines: [{
          id: 'l1', itemId: 'i1', qty: 10, price: 100,
          receivedQty: 0, remainingQty: 10,
          taxRate: 13, taxExcludedPrice: 88.5,
          taxExcludedAmount: 885, taxAmount: 115.05,
          taxIncludedAmount: 1000.05,
        }],
      }),
    };
    phone();
    try {
      await renderAt('/purchase-orders/o1', pricedViewer(purchase));
      expect(await screen.findByText(purchase.no.first, {}, WAIT)).toBeVisible();
      const card = await lineCard();
      for (const [label, value] of [
        [enUS.orderDocs.fields.qty, '10'],
        [enUS.orderDocs.fields.price, '¥100.00'],
        [enUS.orderDocs.fields.taxExcludedPrice, '¥88.50'],
        [enUS.orderDocs.fields.taxExcludedAmount, '¥885.00'],
        [enUS.orderDocs.fields.taxAmount, '¥115.05'],
        [enUS.orderDocs.fields.taxIncludedAmount, '¥1,000.05'],
      ] as const) {
        const term = await within(card).findByText(label, {}, WAIT);
        expect(term.parentElement).toHaveTextContent(value);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('销售订单详情手机卡：全部仓库时用全仓短标签', async () => {
    const sales = KINDS[1]!;
    handlers = {
      ...handlers,
      'GET sales-orders/o1': () => rawOrder(sales, {
        status: 'ordered',
        submittedAt: NOW,
        lines: [{
          ...pricedLine,
          stockSatisfaction: { status: 'shortage', shortageQty: 2, scope: 'all' },
        }],
      }),
    };
    phone();
    try {
      await renderAt('/sales-orders/o1', pricedViewer(sales));
      expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
      const card = await lineCard();
      const term = await within(card).findByText(
        enUS.orderDocs.fields.stockSatisfactionAllWarehousesCard, {}, WAIT,
      );
      expect(term.parentElement).toHaveTextContent('Short by 2 units');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('小修片 A 第 1 条：采购订单默认税率与缺税率说明', () => {
  const purchase = KINDS[0]!;

  it('从请购转来的草稿编辑时，空税率套用字典默认档', async () => {
    const taxWriter: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [...writer(purchase).permissions, grant('bizDict', ['view'])],
    };
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () => rawOrder(purchase, {
        status: 'draft',
        purchaseRequestId: 'pr-1',
        purchaseRequestDocNo: 'QG-20261221-0001',
        lines: [{ id: 'l1', itemId: ITEM_A.id, qty: 10, price: 60, receivedQty: 0, remainingQty: 10, taxRate: null }],
      }),
      'GET biz-dict/entries': (call) => call.query?.dictType === 'tax_rate'
        ? page({ id: 't13', dictType: 'tax_rate', code: 'TR-13', name: '13%', rate: 13, isDefault: true, sort: 0 })
        : page(),
    };
    await renderAt('/purchase-orders/o1/edit', taxWriter);
    const rate = await screen.findByLabelText('Tax rate, line 1', {}, WAIT);
    await waitFor(() => expect(rate).toHaveValue('13'), WAIT);
  });

  it('普通草稿编辑时，空税率不套默认档（等字典已加载再断言）', async () => {
    const user = userEvent.setup();
    const taxWriter: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [...writer(purchase).permissions, grant('bizDict', ['view'])],
    };
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () => rawOrder(purchase, {
        status: 'draft',
        lines: [{ id: 'l1', itemId: ITEM_A.id, qty: 10, price: 60, receivedQty: 0, remainingQty: 10, taxRate: null }],
      }),
      'GET biz-dict/entries': (call) => call.query?.dictType === 'tax_rate'
        ? page({ id: 't13', dictType: 'tax_rate', code: 'TR-13', name: '13%', rate: 13, isDefault: true, sort: 0 })
        : page(),
    };
    await renderAt('/purchase-orders/o1/edit', taxWriter);
    const rate = await screen.findByLabelText('Tax rate, line 1', {}, WAIT);
    await user.click(rate);
    expect(await screen.findByRole('option', { name: '13%' }, WAIT)).toBeVisible();
    expect(screen.getByLabelText('Tax rate, line 1')).toHaveValue('');
  });

  it('详情里有行填了单价却没税率时显示合计说明', async () => {
    const pricedViewer: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [grant('purchaseOrders', ['view', 'viewPrice']), grant('items', ['view'])],
    };
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () => rawOrder(purchase, {
        status: 'ordered',
        taxIncludedTotal: null,
        taxExcludedTotal: null,
        taxTotal: null,
        payableTotal: null,
        lines: [{ id: 'l1', itemId: ITEM_A.id, qty: 10, price: 60, receivedQty: 0, remainingQty: 10, taxRate: null }],
      }),
    };
    await renderAt('/purchase-orders/o1', pricedViewer);
    expect(await screen.findByText(purchase.no.first, {}, WAIT)).toBeVisible();
    expect(await screen.findByText(enUS.orderDocs.missingTaxRateHint, {}, WAIT)).toBeVisible();
  });

  it('详情里有税率或没有单价时不显示合计说明', async () => {
    const pricedViewer: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [grant('purchaseOrders', ['view', 'viewPrice']), grant('items', ['view'])],
    };
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () => rawOrder(purchase, {
        status: 'ordered',
        lines: [
          { id: 'l1', itemId: ITEM_A.id, qty: 10, price: 60, taxRate: 13, receivedQty: 0, remainingQty: 10 },
          { id: 'l2', itemId: ITEM_B.id, qty: 1, price: null, taxRate: null, receivedQty: 0, remainingQty: 1 },
        ],
      }),
    };
    await renderAt('/purchase-orders/o1', pricedViewer);
    expect(await screen.findByText(purchase.no.first, {}, WAIT)).toBeVisible();
    expect(screen.queryByText(enUS.orderDocs.missingTaxRateHint)).not.toBeInTheDocument();
  });

  it('编辑表单有单价没税率时显示说明，补上税率后消失', async () => {
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () => rawOrder(purchase, {
        status: 'draft',
        lines: [{ id: 'l1', itemId: ITEM_A.id, qty: 10, price: 60, receivedQty: 0, remainingQty: 10, taxRate: null }],
      }),
    };
    await renderAt('/purchase-orders/o1/edit', writer(purchase));
    const rate = await screen.findByLabelText('Tax rate, line 1', {}, WAIT);
    expect(await screen.findByText(enUS.orderDocs.missingTaxRateHint, {}, WAIT)).toBeVisible();
    fireEvent.change(rate, { target: { value: '13' } });
    await waitFor(
      () => expect(screen.queryByText(enUS.orderDocs.missingTaxRateHint)).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('清空税率时一并清空未税单价，保存不再发送上次算出的未税单价', async () => {
    const user = userEvent.setup();
    let patched: unknown;
    const lineWithTax = {
      id: 'l1', itemId: ITEM_A.id, qty: 10, price: 60,
      receivedQty: 0, remainingQty: 10,
      taxRate: 13, taxExcludedPrice: 60,
    };
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () => rawOrder(purchase, {
        status: 'draft',
        lines: [lineWithTax],
      }),
      'PATCH purchase-orders/o1': (call) => {
        patched = call.json;
        return rawOrder(purchase, {
          status: 'draft',
          lines: [{ ...lineWithTax, taxRate: null, taxExcludedPrice: null }],
        });
      },
    };
    await renderAt('/purchase-orders/o1/edit', writer(purchase));
    const rate = await screen.findByLabelText('Tax rate, line 1', {}, WAIT);
    expect(rate).toHaveValue('13');
    expect(screen.getByLabelText('Tax-excluded price, line 1')).toHaveValue('60');

    fireEvent.change(rate, { target: { value: '' } });
    await waitFor(
      () => expect(screen.getByLabelText('Tax-excluded price, line 1')).toHaveValue(''),
      WAIT,
    );
    expect(
      await screen.findByText(enUS.orderDocs.missingTaxRateHint, {}, WAIT),
    ).toBeVisible();

    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(patched).toBeDefined(), WAIT);
    expect(patched).toMatchObject({
      lines: [{
        itemId: ITEM_A.id,
        qty: 10,
        price: 60,
        taxRate: null,
        taxExcludedPrice: null,
      }],
    });
  });

  it('清空未税单价时保留税率', async () => {
    const lineWithTax = {
      id: 'l1', itemId: ITEM_A.id, qty: 10, price: 60,
      receivedQty: 0, remainingQty: 10,
      taxRate: 13, taxExcludedPrice: 60,
    };
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () => rawOrder(purchase, {
        status: 'draft',
        lines: [lineWithTax],
      }),
    };
    await renderAt('/purchase-orders/o1/edit', writer(purchase));
    const rate = await screen.findByLabelText('Tax rate, line 1', {}, WAIT);
    const taxExcluded = screen.getByLabelText('Tax-excluded price, line 1');
    expect(rate).toHaveValue('13');
    expect(taxExcluded).toHaveValue('60');
    fireEvent.change(taxExcluded, { target: { value: '' } });
    await waitFor(
      () => expect(screen.getByLabelText('Tax-excluded price, line 1')).toHaveValue(''),
      WAIT,
    );
    expect(screen.getByLabelText('Tax rate, line 1')).toHaveValue('13');
  });
});

describe('小修片 A 第 5 条：销售订单详情的打印出库单入口', () => {
  const sales = KINDS[1]!;
  const printGrants: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      grant('salesOrders', ['view', 'viewPrice']),
      grant('items', ['view']),
      grant('docPrintSalesIssue', ['print']),
    ],
  };

  it('有过账出库单时给出打印出库单入口，指向打印视图', async () => {
    handlers = {
      ...handlers,
      'GET doc-print/sales-issue-doc/o1': () => ({ docNo: 'CK-20261221-0015' }),
    };
    await renderAt('/sales-orders/o1', printGrants);
    expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
    const print = await screen.findByRole(
      'button',
      { name: enUS.salesOrders.actions.printIssue },
      WAIT,
    );
    expect(print).toHaveAttribute('href', '/doc-print/sales-issue/CK-20261221-0015');
  });

  it('没有过账出库单时不显示入口，且确实问过窄读端点', async () => {
    handlers = {
      ...handlers,
      'GET doc-print/sales-issue-doc/o1': () => ({ docNo: null }),
    };
    await renderAt('/sales-orders/o1', printGrants);
    expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(calls('GET', 'doc-print/sales-issue-doc/o1')).toHaveLength(1),
      WAIT,
    );
    expect(
      screen.queryByRole('button', { name: enUS.salesOrders.actions.printIssue }),
    ).not.toBeInTheDocument();
  });

  it('没有打印权限时不显示入口也不发出库单窄读', async () => {
    await renderAt('/sales-orders/o1', writer(sales));
    expect(await screen.findByText(sales.no.first, {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: enUS.salesOrders.actions.printIssue }),
    ).not.toBeInTheDocument();
    expect(calls('GET', 'doc-print/sales-issue-doc/o1')).toHaveLength(0);
  });
});

describe('R-021 取消转出的采购订单：确认框写明请购单退回已批准', () => {
  const purchase = KINDS[0]!;
  const requestDocNo = 'QG-20261127-0001';
  const note = enUS.purchaseOrders.cancelRequestNote.replace('{{docNo}}', requestDocNo);

  it('草稿取消确认框在订单来自请购单时出现说明', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () => rawOrder(purchase, {
        status: 'draft',
        purchaseRequestId: 'pr1',
        purchaseRequestDocNo: requestDocNo,
      }),
    };
    await renderAt('/purchase-orders/o1', writer(purchase));
    await user.click(await screen.findByRole('button', { name: 'Cancel order' }, WAIT));
    const confirm = await screen.findByRole('alertdialog', {}, WAIT);
    expect(await within(confirm).findByText(note, {}, WAIT)).toBeVisible();
  });

  it('不是请购单转出的订单不出现这句说明', async () => {
    const user = userEvent.setup();
    await renderAt('/purchase-orders/o1', writer(purchase));
    await user.click(await screen.findByRole('button', { name: 'Cancel order' }, WAIT));
    const confirm = await screen.findByRole('alertdialog', {}, WAIT);
    const phrase = enUS.purchaseOrders.cancelRequestNote.split('{{docNo}}')[0]!.trim();
    expect(within(confirm).queryByText(phrase, { exact: false })).toBeNull();
  });

  it('已下单的转出订单取消原因弹窗也出现说明', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET purchase-orders/o1': () => rawOrder(purchase, {
        status: 'ordered',
        purchaseRequestId: 'pr1',
        purchaseRequestDocNo: requestDocNo,
      }),
    };
    await renderAt('/purchase-orders/o1', writer(purchase));
    await user.click(await screen.findByRole('button', { name: 'Cancel order' }, WAIT));
    await screen.findByTestId('void-reason-input', {}, WAIT);
    expect(await screen.findByText(note, {}, WAIT)).toBeVisible();
  });
});

describe('R-150：采购订单「从销售订单选择」弹窗点「筛选」不提交外层表单', () => {
  const pickerWriter = (): AuthorizationSnapshot => ({
    unrestricted: false,
    permissions: [
      ...writer(KINDS[0]!).permissions,
      grant('salesOrders', ['purchaseOptions']),
    ],
  });
  const option = {
    id: 'so1',
    orderNo: 'XS-20261127-0009',
    orderDate: '2026-11-27',
    itemSummary: [
      { code: ITEM_A.code, name: ITEM_A.name, spec: null, unitCode: ITEM_A.unitCode },
    ],
    lines: [
      {
        itemId: ITEM_A.id,
        itemCode: ITEM_A.code,
        itemName: ITEM_A.name,
        spec: null,
        unitCode: ITEM_A.unitCode,
        qty: 7,
      },
    ],
  };
  const filterCalls = (orderNo: string) =>
    api.mock.calls.some(
      ([call]) =>
        call.method === 'GET' &&
        call.path === 'sales-orders/purchase-options' &&
        call.query?.orderNo === orderNo,
    );
  const postCalls = () => calls('POST', 'purchase-orders');

  it('空表单：弹窗点「筛选」不触发外层校验，也不保存', async () => {
    handlers = {
      ...handlers,
      'GET sales-orders/purchase-options': () => page(option),
    };
    const user = userEvent.setup();
    await renderAt('/purchase-orders/new', pickerWriter());
    await screen.findByRole('heading', { name: enUS.purchaseOrders.newTitle }, WAIT);
    await user.click(
      await screen.findByRole('button', { name: 'Select from sales orders' }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.type(
      within(dialog).getByRole('textbox', { name: enUS.orderDocs.fields.orderNo }),
      option.orderNo,
    );
    await user.click(within(dialog).getByRole('button', { name: 'Filters' }));
    await waitFor(() => expect(filterCalls(option.orderNo)).toBe(true), WAIT);
    expect(
      screen.queryByText(
        enUS.orderDocs.errors.partnerRequired.replace('{{partner}}', 'Supplier'),
      ),
    ).not.toBeInTheDocument();
    expect(postCalls()).toEqual([]);
  });

  it('已选单：弹窗点「筛选」不提交外层表单，已填内容不丢', async () => {
    handlers = {
      ...handlers,
      'GET sales-orders/purchase-options': () => page(option),
    };
    const user = userEvent.setup();
    await renderAt('/purchase-orders/new', pickerWriter());
    await screen.findByRole('heading', { name: enUS.purchaseOrders.newTitle }, WAIT);
    await choose(user, enUS.purchaseOrders.partnerLabel, `${PARTNER.code} ${PARTNER.name}`);
    await user.click(
      await screen.findByRole('button', { name: 'Select from sales orders' }, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.click(within(dialog).getByText(option.orderNo));
    await user.click(
      await within(dialog).findByRole('button', { name: enUS.erp.partyPick.pick }, WAIT),
    );
    expect(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    ).toHaveValue('7');

    await user.click(
      await screen.findByRole('button', { name: 'Select from sales orders' }, WAIT),
    );
    const reopened = await screen.findByRole('dialog', {}, WAIT);
    await user.type(
      within(reopened).getByRole('textbox', { name: enUS.orderDocs.fields.orderNo }),
      option.orderNo,
    );
    await user.click(within(reopened).getByRole('button', { name: 'Filters' }));
    await waitFor(() => expect(filterCalls(option.orderNo)).toBe(true), WAIT);
    expect(postCalls()).toEqual([]);
    await user.click(within(reopened).getByRole('button', { name: 'Close' }));
    expect(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    ).toHaveValue('7');
    expect(
      await screen.findByRole('button', { name: enUS.purchaseOrders.partnerLabel }, WAIT),
    ).toHaveTextContent(`${PARTNER.code} ${PARTNER.name}`);
  });
});
