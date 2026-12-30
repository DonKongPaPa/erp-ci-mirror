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
import zhCN from '../../client/locales/zh-CN.js';
import InboundOrderDetailPage from '../../client/pages/inbound-orders/detail.js';
import InboundOrderEditPage from '../../client/pages/inbound-orders/edit.js';
import InboundOrdersPage from '../../client/pages/inbound-orders/index.js';
import InboundOrderNewPage from '../../client/pages/inbound-orders/new.js';
import OutboundOrdersPage from '../../client/pages/outbound-orders/index.js';
import OutboundOrderNewPage from '../../client/pages/outbound-orders/new.js';
import OutboundOrderDetailPage from '../../client/pages/outbound-orders/detail.js';
import OutboundOrderEditPage from '../../client/pages/outbound-orders/edit.js';

import { rememberPrintTrace } from '../../client/pages/doc-print/trace.js';
import { emptyForm, emptyLine, inputOf } from '../../client/pages/stock-docs/model.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-020 入库单、出库单（《基座ERP前端设计》2.4、3.3）。真实的应用 hook 与路由容器，只把 HTTP 换成夹具。
 * 仓管持 stockView / stockWrite / stockPost / stockVoid 与仓库、物料的读；只读身份只持 stockView。示例数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const permission = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const keeper: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    permission('inventory', [
      'stockView',
      'stockWrite',
      'stockPost',
      'stockVoid',
      'warehouseView',
    ]),
    permission('items', ['view']),
  ],
};
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [permission('inventory', ['stockView'])],
};
const notFound = () => new Response(null, { status: 404 });
const at = '2026-11-27T10:30:00.000Z';

const item = {
  id: 'i1',
  code: 'M001',
  name: 'Sample Sheet Metal',
  spec: '1.5mm',
  itemType: 'material',
  categoryCode: 'RAW',
  unitCode: 'KG',
  status: 'active',
  legacyCode: null,
  note: null,
  createdById: 'u1',
  createdAt: at,
  updatedAt: at,
};
const warehouse = {
  id: 'w1',
  code: 'WH01',
  name: 'Sample Warehouse',
  status: 'active',
  note: '',
  createdAt: at,
  updatedAt: at,
};
const line = (overrides: Record<string, unknown> = {}) => ({
  id: 'l1',
  docId: 'd1',
  itemId: 'i1',
  warehouseId: 'w1',
  batchNo: '',
  qty: 120,
  ...overrides,
});
function doc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'd1',
    docNo: 'RK-20261127-0001',
    docType: 'in',
    reason: 'other_in',
    status: 'draft',
    remark: '',
    sourceType: null,
    sourceId: null,
    createdById: 'u1',
    postedAt: null,
    postedById: null,
    createdAt: at,
    updatedAt: at,
    lines: [line()],
    ...overrides,
  };
}
const outDoc = (overrides: Record<string, unknown> = {}) =>
  doc({
    docNo: 'CK-20261127-0001',
    docType: 'out',
    reason: 'other_out',
    ...overrides,
  });
const pageOf = <T,>(items: readonly T[]) => ({
  items: [...items],
  total: items.length,
  page: 1,
  pageSize: 20,
});
const lookups = (call: ApiCall): unknown => {
  if (call.method === 'GET' && call.path === 'items') return pageOf([item]);
  if (call.method === 'GET' && call.path === 'warehouses')
    return pageOf([warehouse]);
  return notFound();
};
const rejected = (status: number, reason: string, message: string) =>
  Response.json(
    {
      error: {
        message: 'raw',
        reason,
        localizedMessage: { locale: 'en-US', message },
      },
    },
    { status },
  );

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return (
    <span data-testid='location'>
      {`${location.pathname}${location.search}`}
    </span>
  );
}

async function renderAt(
  route: string,
  grants: AuthorizationSnapshot,
  copy: typeof enUS | typeof zhCN = enUS,
) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/inbound-orders' element={<InboundOrdersPage />}>
          <Route path='new' element={<InboundOrderNewPage />} />
          <Route path=':docId' element={<InboundOrderDetailPage />}>
            <Route path='edit' element={<InboundOrderEditPage />} />
          </Route>
        </Route>
        <Route path='/outbound-orders' element={<OutboundOrdersPage />}>
          <Route path='new' element={<OutboundOrderNewPage />} />
          <Route path=':docId' element={<OutboundOrderDetailPage />}>
            <Route path='edit' element={<OutboundOrderEditPage />} />
          </Route>
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: copy },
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

const calls = (method: string, path: string) =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

beforeEach(() => {
  sessionStorage.clear();
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

describe('R-020 入库单', () => {
  it('lists this direction only, with type, source and row actions for a draft', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs'
        ? pageOf([doc()])
        : notFound();
    await renderAt('/inbound-orders', keeper);

    expect(
      await screen.findByRole('link', { name: 'RK-20261127-0001' }, WAIT),
    ).toHaveAttribute('href', '/inbound-orders/d1');
    expect(await screen.findByText('Other inbound', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('Entered manually', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('Draft', {}, WAIT)).toBeVisible();
    // 默认是全部状态；只按单据方向取。
    expect(calls('GET', 'stock-docs').map((call) => call.query)).toEqual([
      { docType: 'in', page: '1', pageSize: '20' },
    ]);
    expect(
      await screen.findByRole('button', { name: 'New inbound order' }, WAIT),
    ).toHaveAttribute('href', '/inbound-orders/new');
    await userEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Actions for RK-20261127-0001' },
        WAIT,
      ),
    );
    expect(
      await screen.findByRole('menuitem', { name: 'Edit' }, WAIT),
    ).toHaveAttribute('href', '/inbound-orders/d1/edit');
    expect(
      await screen.findByRole('menuitem', { name: 'Void' }, WAIT),
    ).toBeInTheDocument();
  });

  it('a viewer sees no create button and a row menu with only View (RS-INV-011)', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs'
        ? pageOf([doc()])
        : notFound();
    await renderAt('/inbound-orders', viewer);
    expect(
      await screen.findByText('RK-20261127-0001', {}, WAIT),
    ).toBeVisible();

    expect(
      screen.queryByRole('button', { name: 'New inbound order' }),
    ).not.toBeInTheDocument();
    // RS-INV-011：只持读权限的行末菜单只剩「查看」。
    await userEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Actions for RK-20261127-0001' },
        WAIT,
      ),
    );
    expect(
      await screen.findByRole('menuitem', { name: 'View' }, WAIT),
    ).toHaveAttribute('href', '/inbound-orders/d1');
    expect(
      screen.queryByRole('menuitem', { name: 'Edit' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('menuitem', { name: 'Void' }),
    ).not.toBeInTheDocument();
  });

  it('creates a draft by hand and lands on the document', async () => {
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'stock-docs')
        return doc({ id: 'd9', docNo: 'RK-20261127-0009' });
      return lookups(call);
    };
    const view = await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);
    // 条目 7 起新建页默认勾选「连续新建」；这条用例验的是保存后进详情，先取消勾选。
    await userEvent.click(
      await screen.findByRole(
        'checkbox',
        { name: 'Create another after saving' },
        WAIT,
      ),
    );

    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Item, line 1' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole(
        'option',
        { name: 'M001 Sample Sheet Metal' },
        WAIT,
      ),
    );
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Warehouse, line 1' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT),
    );
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
      '12.5',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );

    await waitFor(
      () =>
        expect(calls('POST', 'stock-docs')[0]?.json).toEqual({
          docType: 'in',
          reason: 'other_in',
          remark: '',
          lines: [
            { itemId: 'i1', warehouseId: 'w1', batchNo: '', qty: 12.5 },
          ],
        }),
      WAIT,
    );
    expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: 'Saved as a draft' }),
    ]);
    await waitFor(
      () =>
        expect(screen.getByTestId('location')).toHaveTextContent(
          '/inbound-orders/d9',
        ),
      WAIT,
    );
  });

  it('refuses to save a line whose quantity is not positive, without a request', async () => {
    await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
      '0',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );

    expect(
      await screen.findByText(
        'Enter a quantity greater than 0, with at most four decimals.',
        {},
        WAIT,
      ),
    ).toBeVisible();
    // 物料、仓库没选也一并标出来。
    expect(
      await screen.findAllByText('Required.', {}, WAIT),
    ).toHaveLength(2);
    expect(calls('POST', 'stock-docs')).toEqual([]);
  });

  it('数量框带单位与步长、负号与超小数位被拦，金额框显示千分位', async () => {
    answer = lookups;
    await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Item, line 1' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'M001 Sample Sheet Metal' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Warehouse, line 1' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT),
    );

    const qty = () => screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT);
    await qty();
    expect(await qty()).toHaveAttribute('inputmode', 'decimal');
    expect(
      await within((await qty()).parentElement as HTMLElement).findByText('KG'),
    ).toBeVisible();

    fireEvent.keyDown(await qty(), { key: 'ArrowUp' });
    expect(await qty()).toHaveValue('1');
    fireEvent.change(await qty(), { target: { value: '-3' } });
    expect(await qty()).toHaveValue('3');

    fireEvent.change(await qty(), { target: { value: '1.23456' } });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );
    expect(
      await screen.findByText(
        'Enter a quantity greater than 0, with at most four decimals.',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(calls('POST', 'stock-docs')).toEqual([]);

    const discount = await screen.findByRole('textbox', { name: 'Discount amount' });
    fireEvent.change(discount, { target: { value: '1234567.5' } });
    fireEvent.blur(discount);
    expect(discount).toHaveValue('1,234,567.50');

    fireEvent.change(await qty(), { target: { value: '12.5' } });
    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }));
    await waitFor(
      () => expect(calls('POST', 'stock-docs').length).toBeGreaterThan(0),
      WAIT,
    );
    expect(calls('POST', 'stock-docs')[0]?.json.lines[0].qty).toBe(12.5);
    expect(calls('POST', 'stock-docs')[0]?.json.discountAmount).toBe(1234567.5);
  });

  it('shows the server sentence on 422 and keeps what was typed', async () => {
    answer = (call) =>
      call.method === 'POST' && call.path === 'stock-docs'
        ? rejected(422, 'STOCK_LINE_INVALID', 'A document line is invalid.')
        : lookups(call);
    const view = await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Item, line 1' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'M001 Sample Sheet Metal' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Warehouse, line 1' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT),
    );
    const qty = await screen.findByRole(
      'textbox',
      { name: 'Quantity, line 1' },
      WAIT,
    );
    await userEvent.type(qty, '5');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );

    expect(
      await screen.findByText('A document line is invalid.', {}, WAIT),
    ).toBeVisible();
    expect(view.toasts()).toEqual([]);
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/inbound-orders/new',
    );
    expect(
      screen.getByRole('textbox', { name: 'Quantity, line 1' }),
    ).toHaveValue('5');
  });

  it('shows a draft with its header, its line and the actions it still allows', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs/d1'
        ? doc()
        : lookups(call);
    await renderAt('/inbound-orders/d1', keeper);

    expect(
      await screen.findByRole('heading', { name: /RK-20261127-0001/ }, WAIT),
    ).toBeVisible();
    expect(await screen.findByText('Draft', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByText(
        'This is a draft. Stock increases only when it is posted.',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(await screen.findByText('Sample Sheet Metal', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('120', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByRole('button', { name: 'Edit' }, WAIT),
    ).toHaveAttribute('href', '/inbound-orders/d1/edit');
    expect(
      await screen.findByRole('button', { name: 'Post' }, WAIT),
    ).toBeEnabled();
    expect(
      await screen.findByRole('button', { name: 'Void' }, WAIT),
    ).toBeInTheDocument();
  });

  it('posts after a confirmation, then offers nothing but a way to the stock', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1') return doc();
      if (call.method === 'POST' && call.path === 'stock-docs/d1/post')
        return doc({ status: 'posted', postedAt: at });
      return lookups(call);
    };
    const view = await renderAt('/inbound-orders/d1', keeper);
    const post = await screen.findByRole('button', { name: 'Post' }, WAIT);

    await userEvent.click(post);
    const confirm = await screen.findByRole(
      'alertdialog',
      { name: 'Post RK-20261127-0001?' },
      WAIT,
    );
    await userEvent.click(
      await within(confirm).findByRole(
        'button',
        { name: 'Post' },
        WAIT,
      ),
    );

    await waitFor(() => expect(calls('POST', 'stock-docs/d1/post')).toHaveLength(1), WAIT);
    expect(
      await screen.findByText('Posted. Stock has increased.', {}, WAIT),
    ).toBeVisible();
    expect(view.toasts()).toEqual([
      expect.objectContaining({
        type: 'success',
        title: 'Posted RK-20261127-0001. Stock has increased.',
      }),
    ]);
    expect(
      await screen.findByRole('link', { name: 'View stock' }, WAIT),
    ).toHaveAttribute('href', '/stock');
    // 已过账：没有任何写入口。
    for (const name of ['Post', 'Edit', 'Void']) {
      expect(
        screen.queryByRole('button', { name }),
        `${name} 不该再出现`,
      ).not.toBeInTheDocument();
    }
  });

  it('voids a draft after a confirmation', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1') return doc();
      if (call.method === 'POST' && call.path === 'stock-docs/d1/void')
        return doc({ status: 'void' });
      return lookups(call);
    };
    const view = await renderAt('/inbound-orders/d1', keeper);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Void' }, WAIT),
    );
    const dialog = await screen.findByRole(
      'dialog',
      { name: 'Void RK-20261127-0001?' },
      WAIT,
    );
    const reason = await within(dialog).findByRole(
      'textbox', { name: enUS.voidReason.reasonLabel }, WAIT,
    );
    fireEvent.change(reason, { target: { value: enUS.voidReason.quick.typo } });
    await userEvent.click(within(dialog).getByTestId('void-reason-confirm'));

    await waitFor(
      () => expect(calls('POST', 'stock-docs/d1/void')).toHaveLength(1),
      WAIT,
    );
    expect(calls('POST', 'stock-docs/d1/void')[0]?.json).toEqual({
      reason: enUS.voidReason.quick.typo,
    });
    expect(await screen.findByText('Void', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByText(
        'This document is void. It does not affect stock and cannot be posted.',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(view.toasts()).toEqual([
      expect.objectContaining({
        type: 'success',
        title: 'Voided RK-20261127-0001',
      }),
    ]);
  });

  it('a posted document has no edit entry: the edit address explains instead of showing a form', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs/d1'
        ? doc({ status: 'posted', postedAt: at })
        : lookups(call);
    await renderAt('/inbound-orders/d1/edit', keeper);

    expect(
      await screen.findByText(
        'Only a draft document can be changed.',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Save draft' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('textbox', { name: 'Quantity, line 1' }),
    ).not.toBeInTheDocument();
  });

  it('edits a draft by replacing its lines', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1') return doc();
      if (call.method === 'PATCH' && call.path === 'stock-docs/d1')
        return doc({ lines: [line({ qty: 130 })] });
      return lookups(call);
    };
    await renderAt('/inbound-orders/d1/edit', keeper);
    const qty = await screen.findByRole(
      'textbox',
      { name: 'Quantity, line 1' },
      WAIT,
    );
    expect(qty).toHaveValue('120');

    await userEvent.clear(qty);
    await userEvent.type(qty, '130');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );

    await waitFor(
      () =>
        expect(calls('PATCH', 'stock-docs/d1')[0]?.json).toEqual({
          reason: 'other_in',
          remark: '',
          lines: [{ itemId: 'i1', warehouseId: 'w1', batchNo: '', qty: 130 }],
        }),
      WAIT,
    );
  });
});

  it('单价保留四位小数：输入 0.1235 后提交体与详情回显都是 0.1235', async () => {
    let created: Record<string, unknown> | undefined;
    const priced: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        permission('inventory', [
          'stockView', 'stockWrite', 'stockPost', 'stockVoid',
          'warehouseView', 'stockPriceView',
        ]),
        permission('items', ['view']),
        permission('bizDict', ['view']),
        permission('bizOptions', ['view']),
      ],
    };
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'stock-docs') {
        created = call.json as Record<string, unknown>;
        return doc({ id: 'd9', lines: [line({ taxIncludedPrice: 0.1235 })] });
      }
      if (call.method === 'GET' && call.path === 'stock-docs/d9')
        return doc({ id: 'd9', lines: [line({ taxIncludedPrice: 0.1235 })] });
      return lookups(call);
    };
    await renderAt('/inbound-orders/new', priced);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);
    // 条目 7 起新建页默认勾选「连续新建」；这条用例验的是详情回显，先取消勾选。
    await userEvent.click(
      await screen.findByRole(
        'checkbox',
        { name: 'Create another after saving' },
        WAIT,
      ),
    );
    await userEvent.click(await screen.findByRole('combobox', { name: 'Item, line 1' }, WAIT));
    await userEvent.click(await screen.findByRole('option', { name: 'M001 Sample Sheet Metal' }, WAIT));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Warehouse, line 1' }, WAIT));
    await userEvent.click(await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT), {
      target: { value: '10' },
    });

    const price = await screen.findByRole('textbox', { name: 'Tax-included price, line 1' }, WAIT);
    fireEvent.change(price, { target: { value: '0.1235' } });
    fireEvent.blur(price);
    expect(price).toHaveValue('0.1235');

    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    const savedLines = created!.lines as Record<string, unknown>[];
    expect(savedLines[0].taxIncludedPrice).toBe(0.1235);
    expect(await screen.findByText('¥0.1235', {}, WAIT)).toBeVisible();
  });

  it('金额字段仍按改前的两位小数处理：输入 0.123 得到 0.12', async () => {
    let created: Record<string, unknown> | undefined;
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'stock-docs') {
        created = call.json as Record<string, unknown>;
        return doc({ id: 'd9' });
      }
      if (call.method === 'GET' && call.path === 'stock-docs/d9') return doc({ id: 'd9' });
      return lookups(call);
    };
    await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);
    const discount = await screen.findByRole('textbox', { name: 'Discount amount' }, WAIT);
    fireEvent.change(discount, { target: { value: '0.123' } });
    fireEvent.blur(discount);
    expect(discount).toHaveValue('0.12');

    await userEvent.click(await screen.findByRole('combobox', { name: 'Item, line 1' }, WAIT));
    await userEvent.click(await screen.findByRole('option', { name: 'M001 Sample Sheet Metal' }, WAIT));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Warehouse, line 1' }, WAIT));
    await userEvent.click(await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT), {
      target: { value: '10' },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));
    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created!.discountAmount).toBe(0.12);
  });

  it('sends the wave-0 header and line fields in the create body', async () => {
    let created: unknown;
    const waveKeeper: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        permission('inventory', [
          'stockView', 'stockWrite', 'stockPost', 'stockVoid',
          'warehouseView', 'stockPriceView',
        ]),
        permission('items', ['view']),
        permission('bizDict', ['view']),
        permission('bizOptions', ['view']),
      ],
    };
    const entry = (dictType: string, code: string, name: string) => ({
      id: `${dictType}-1`, dictType, code, name, rate: null,
      startDate: null, endDate: null, description: null,
      isDefault: dictType === 'tax_rate', sort: 0,
      status: 'active', createdAt: at, updatedAt: at,
    });
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'biz-dict/entries')
        return pageOf([entry('project', 'PRJ-1', 'Sample Project')]);
      if (call.method === 'GET' && call.path.startsWith('person-options'))
        return pageOf([{ userId: 'u1', name: 'Sam Keeper', departmentId: 'd1', departmentName: 'Sample Dept' }]);
      if (call.method === 'GET' && call.path === 'department-options')
        return pageOf([{ id: 'd1', name: 'Sample Dept' }]);
      if (call.method === 'GET' && call.path === 'suppliers/options')
        return pageOf([{ id: 's1', code: 'SU1', name: 'Sample Vendor' }]);
      if (call.method === 'POST' && call.path === 'stock-docs') {
        created = call.json;
        return doc({ id: 'd9' });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', waveKeeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    fireEvent.change(await screen.findByLabelText('Inbound date', {}, WAIT), { target: { value: '2026-11-28' } });
    await user.click(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'SU1 Sample Vendor' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Contact' }, WAIT), 'Sam');
    await user.type(await screen.findByRole('textbox', { name: 'Phone' }, WAIT), '000-1234');
    await user.type(await screen.findByRole('textbox', { name: 'Discount amount' }, WAIT), '3');
    await user.click(await screen.findByRole('combobox', { name: 'Item, line 1' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'M001 Sample Sheet Metal' }, WAIT));
    await user.click(await screen.findByRole('combobox', { name: 'Warehouse, line 1' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT), '10');
    await user.type(await screen.findByRole('textbox', { name: 'Tax-included price, line 1' }, WAIT), '11.3');
    await user.clear(await screen.findByLabelText('Tax rate, line 1', {}, WAIT));
    await user.type(await screen.findByLabelText('Tax rate, line 1', {}, WAIT), '13');
    await user.keyboard('{Escape}');
    const productionDate = await screen.findByLabelText('Production date, line 1', {}, WAIT);
    const expiryDate = await screen.findByLabelText('Expiry date, line 1', {}, WAIT);
    expect(productionDate).toHaveAttribute('type', 'text');
    expect(expiryDate).toHaveAttribute('type', 'text');
    expect(screen.getByRole('textbox', { name: 'Production date, line 1' })).toBeVisible();
    fireEvent.change(productionDate, { target: { value: '2026-11-01' } });
    fireEvent.change(expiryDate, { target: { value: '2026-12-01' } });
    await user.type(await screen.findByRole('textbox', { name: 'Line note, line 1' }, WAIT), 'Sample line');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(created).toBeDefined(), WAIT);
    expect(created).toMatchObject({
      docType: 'in',
      reason: 'other_in',
      docDate: '2026-11-28',
      partnerId: 's1',
      contactName: 'Sam',
      contactPhone: '000-1234',
      discountAmount: 3,
      lines: [{
        itemId: 'i1', warehouseId: 'w1', qty: 10,
        taxIncludedPrice: 11.3, taxRate: 13,
        productionDate: '2026-11-01', expiryDate: '2026-12-01',
        note: 'Sample line',
      }],
    });
    const lines = (created as { lines: Record<string, unknown>[] }).lines;
    for (const key of ['taxExcludedAmount', 'taxAmount', 'taxIncludedAmount']) {
      expect(lines[0]).not.toHaveProperty(key);
    }
    expect(created).not.toHaveProperty('taxIncludedTotal');
  });

  it('出入库明细税率默认取字典 rate，档位可下拉选（不是 TR-xx）', async () => {
    const user = userEvent.setup();
    const taxKeeper: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...keeper.permissions,
        permission('bizDict', ['view']),
        permission('bizOptions', ['view']),
      ],
    };
    const tiers = [
      { id: 't0', dictType: 'tax_rate', code: 'TR-00', name: '0%', rate: 0, isDefault: false, sort: 0 },
      { id: 't6', dictType: 'tax_rate', code: 'TR-06', name: '6%', rate: 6, isDefault: false, sort: 1 },
      { id: 't13', dictType: 'tax_rate', code: 'TR-13', name: '13%', rate: 13, isDefault: true, sort: 2 },
    ];
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'biz-dict/entries')
        return pageOf(call.query?.dictType === 'tax_rate' ? tiers : []);
      return lookups(call);
    };
    await renderAt('/inbound-orders/new', taxKeeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    // 初始空行的税率本来就是空；默认档位在「加行」时填进去，钉住旧代码把 TR-13 塞进这一格。
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
    const taxRate = await screen.findByLabelText('Tax rate, line 2', {}, WAIT);
    expect(taxRate).toHaveValue('13');
    expect(taxRate).not.toHaveValue('TR-13');

    await user.click(taxRate);
    expect(await screen.findByRole('option', { name: '13%' }, WAIT)).toBeVisible();
    expect(screen.getByRole('option', { name: '6%' })).toBeVisible();
    await user.click(screen.getByRole('option', { name: '6%' }));
    expect(taxRate).toHaveValue('6');
  });

  it('requires a taker on an internal-use draft before saving', async () => {
    const waveKeeper: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        permission('inventory', ['stockView', 'stockWrite', 'warehouseView']),
        permission('items', ['view']),
      ],
    };
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ reason: 'internal_use', takerDepartmentId: null, takerUserId: null });
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/outbound-orders/d1/edit', waveKeeper);
    await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT);
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    expect((await screen.findAllByText('Required.', {}, WAIT)).length).toBeGreaterThan(0);
    expect(calls('PATCH', 'stock-docs/d1')).toHaveLength(0);
  });

  it('brings the outstanding lines in from a purchase order', async () => {
    const waveKeeper: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...keeper.permissions,
        permission('purchaseOrders', ['receive']),
      ],
    };
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'suppliers/options')
        return pageOf([{ id: 's1', code: 'SU1', name: 'Sample Vendor' }]);
      if (call.method === 'GET' && call.path === 'purchase-orders/receivable')
        return pageOf([{
          id: 'po1', orderNo: 'CG-20261127-0001', orderDate: '2026-11-27',
          status: 'ordered', warehouseId: 'w1', latestDeliveryDate: '2026-12-01',
          contactName: 'Sam', contactPhone: '000-1234',
          supplier: { id: 's1', code: 'SU1', name: 'Sample Vendor' },
          lines: [{
            id: 'pl1', itemId: 'i1', qty: 10, receivedQty: 2, remainingQty: 8,
            deliveryDate: '2026-12-01',
            item: { id: 'i1', code: 'M001', name: 'Sample Sheet Metal', spec: null, unitCode: 'KG' },
          }],
        }]);
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', waveKeeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    expect(await screen.findByRole('columnheader', { name: 'Order number' }, WAIT)).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: 'Select order CG-20261127-0001' }, WAIT),
    );

    expect(await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT)).toHaveValue('8');
    expect(await screen.findByText('From purchase order', {}, WAIT)).toBeVisible();
    expect(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT)).toHaveTextContent('SU1 Sample Vendor');
  });

describe('R-020 出库单', () => {
  it('marks a line that exceeds the on-hand quantity and disables posting', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ lines: [line({ qty: 60 })] });
      if (call.method === 'GET' && call.path === 'stock/balances')
        return {
          items: [{ itemId: 'i1', warehouseId: 'w1', batchNo: '', qty: 45 }],
          total: 1,
          page: 1,
          pageSize: 100,
        };
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1', keeper);

    expect(
      await screen.findByText('45 (exceeds by 15)', {}, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByRole('alert', {}, WAIT),
    ).toHaveTextContent('1 line(s) exceed the on-hand quantity');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Post' })).toBeDisabled(),
    );
    expect(calls('GET', 'stock/balances')[0]?.query).toEqual({
      itemId: 'i1',
      warehouseId: 'w1',
      page: '1',
      pageSize: '100',
    });
  });

  it('keeps the server sentence in the confirmation when posting is refused (422)', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ lines: [line({ qty: 10 })] });
      if (call.method === 'GET' && call.path === 'stock/balances')
        return {
          items: [{ itemId: 'i1', warehouseId: 'w1', batchNo: '', qty: 45 }],
          total: 1,
          page: 1,
          pageSize: 100,
        };
      if (call.method === 'POST' && call.path === 'stock-docs/d1/post')
        return rejected(
          422,
          'STOCK_INSUFFICIENT',
          'Insufficient stock; the whole document was rolled back.',
        );
      return lookups(call);
    };
    const view = await renderAt('/outbound-orders/d1', keeper);
    const post = await screen.findByRole('button', { name: 'Post' }, WAIT);
    await waitFor(() => expect(post).toBeEnabled(), WAIT);

    await userEvent.click(post);
    const confirm = await screen.findByRole(
      'alertdialog',
      { name: 'Post CK-20261127-0001?' },
      WAIT,
    );
    await userEvent.click(
      await within(confirm).findByRole('button', { name: 'Post' }, WAIT),
    );

    expect(
      await within(confirm).findByText(
        'Insufficient stock; the whole document was rolled back.',
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(view.toasts()).toEqual([]);
    // 还是草稿，改与作废的入口都还在。
    expect(
      await within(confirm).findByRole('button', { name: 'Cancel' }, WAIT),
    ).toBeEnabled();
  });

  it('reloads the document when the server says it is no longer a draft', async () => {
    let stored = doc({
      docNo: 'CK-20261127-0001',
      docType: 'out',
      reason: 'other_out',
    });
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return stored;
      if (call.method === 'POST' && call.path === 'stock-docs/d1/void') {
        stored = { ...stored, status: 'posted', postedAt: at };
        return rejected(422, 'STOCK_DOC_NOT_DRAFT', 'Only a draft document can be changed.');
      }
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1', keeper);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Void' }, WAIT),
    );
    const dialog = await screen.findByRole(
      'dialog',
      { name: 'Void CK-20261127-0001?' },
      WAIT,
    );
    const reason = await within(dialog).findByRole(
      'textbox', { name: enUS.voidReason.reasonLabel }, WAIT,
    );
    fireEvent.change(reason, { target: { value: enUS.voidReason.quick.duplicate } });
    await userEvent.click(within(dialog).getByTestId('void-reason-confirm'));

    // 单据已不是草稿：这一页重新读一遍，按过账后的样子显示，确认框关掉。
    expect(
      await screen.findByText('Posted. Stock has decreased.', {}, WAIT),
    ).toBeVisible();
    await waitFor(
      () => expect(screen.queryByTestId('void-reason-confirm')).toBeNull(),
      WAIT,
    );
    expect(calls('POST', 'stock-docs/d1/void')[0]?.json).toEqual({
      reason: enUS.voidReason.quick.duplicate,
    });
    expect(calls('GET', 'stock-docs/d1')).toHaveLength(2);
  });

  it('过账确认框同步连点两次只发一次 POST（防连点锁）', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ lines: [line({ qty: 10 })] });
      if (call.method === 'GET' && call.path === 'stock/balances')
        return {
          items: [{ itemId: 'i1', warehouseId: 'w1', batchNo: '', qty: 45 }],
          total: 1,
          page: 1,
          pageSize: 100,
        };
      if (call.method === 'POST' && call.path === 'stock-docs/d1/post')
        return gate.then(() => outDoc({ status: 'posted', postedAt: at }));
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1', keeper);
    const post = await screen.findByRole('button', { name: 'Post' }, WAIT);
    await waitFor(() => expect(post).toBeEnabled(), WAIT);

    await userEvent.click(post);
    const confirm = await screen.findByRole(
      'alertdialog',
      { name: 'Post CK-20261127-0001?' },
      WAIT,
    );
    const confirmButton = within(confirm).getByRole('button', { name: 'Post' });
    // 同一批事件里连点两次（手机连触的竞态）：busy 状态还没重渲染，必须靠同步锁挡下第二次。
    await act(async () => {
      confirmButton.click();
      expect(
        confirmButton.disabled ||
          confirmButton.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      confirmButton.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(calls('POST', 'stock-docs/d1/post')).toHaveLength(1);
    await act(async () => {
      release();
    });
    await waitFor(
      () => expect(calls('POST', 'stock-docs/d1/post')).toHaveLength(1),
      WAIT,
    );
    expect(
      await screen.findByText('Posted. Stock has decreased.', {}, WAIT),
    ).toBeVisible();
  });

  it('过账被拒（单据已不是草稿）时显示中文提示，不端出 Stock rule violated 原文', async () => {
    let posted = false;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc(
          posted
            ? { status: 'posted', postedAt: at }
            : { lines: [line({ qty: 10 })] },
        );
      if (call.method === 'GET' && call.path === 'stock/balances')
        return {
          items: [{ itemId: 'i1', warehouseId: 'w1', batchNo: '', qty: 45 }],
          total: 1,
          page: 1,
          pageSize: 100,
        };
      if (call.method === 'POST' && call.path === 'stock-docs/d1/post') {
        posted = true;
        return rejected(
          422,
          'STOCK_DOC_NOT_DRAFT',
          'Stock rule violated: doc-not-draft',
        );
      }
      return lookups(call);
    };
    const view = await renderAt('/outbound-orders/d1', keeper, zhCN);
    const post = await screen.findByRole(
      'button',
      { name: zhCN.stockDocs.post },
      WAIT,
    );
    await waitFor(() => expect(post).toBeEnabled(), WAIT);

    await userEvent.click(post);
    const confirm = await screen.findByRole(
      'alertdialog',
      {
        name: zhCN.stockDocs.out.postTitle.replace(
          '{{docNo}}',
          'CK-20261127-0001',
        ),
      },
      WAIT,
    );
    await userEvent.click(
      await within(confirm).findByRole(
        'button',
        { name: zhCN.stockDocs.post },
        WAIT,
      ),
    );

    await waitFor(
      () =>
        expect(view.toasts()).toEqual([
          expect.objectContaining({
            type: 'error',
            title: zhCN.inventory.errors.docNotDraft,
          }),
        ]),
      WAIT,
    );
    const fullText = document.body.textContent ?? '';
    expect(fullText).not.toContain('Stock rule violated');
    expect(fullText).not.toContain('doc-not-draft');
    expect(
      await screen.findByText(zhCN.inventory.errors.docNotDraft, {}, WAIT),
    ).toBeVisible();
  });

  it('returns straight to the document after saving, without a discard prompt', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1') return outDoc();
      if (call.method === 'PATCH' && call.path === 'stock-docs/d1')
        return outDoc({ lines: [line({ qty: 130 })] });
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1/edit', keeper);
    const qty = await screen.findByRole(
      'textbox',
      { name: 'Quantity, line 1' },
      WAIT,
    );
    await userEvent.clear(qty);
    await userEvent.type(qty, '130');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );

    // 保存成功必须真的离开表单回到详情；若还问「放弃修改」，导航会被挡住，这里会超时。
    await waitFor(
      () =>
        expect(screen.getByTestId('location')).toHaveTextContent(
          /^\/outbound-orders\/d1$/,
        ),
      WAIT,
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(calls('PATCH', 'stock-docs/d1')).toHaveLength(1);
  });
  it('draws price columns only with stockPriceView', async () => {
    const priced = outDoc({
      taxIncludedTotal: 113, taxExcludedTotal: 100, taxTotal: 13, discountAmount: 0,
      payableTotal: 113,
      lines: [line({
        taxIncludedPrice: 11.3, taxExcludedPrice: 10, taxRate: 13,
        taxExcludedAmount: 100, taxAmount: 13, taxIncludedAmount: 113,
        productionDate: '2026-11-01', expiryDate: '2026-12-01', note: 'Sample line',
      })],
    });
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1') return priced;
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1', viewer);
    expect(await screen.findByText('CK-20261127-0001', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: 'Tax-included price' })).toBeNull();

    const pricedKeeper: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...keeper.permissions,
        permission('inventory', ['stockPriceView']),
      ],
    };
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1') return priced;
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1', pricedKeeper);
    expect(await screen.findByRole('columnheader', { name: 'Tax-included price' }, WAIT)).toBeVisible();
    // 单价与行金额都带货币符号；税率仍是裸数字。
    expect(await screen.findByText('¥11.30', {}, WAIT)).toBeVisible();
    expect(screen.getByText('¥10.00')).toBeVisible();
    expect(screen.getAllByText('13').length).toBeGreaterThanOrEqual(1);
  });

});

describe('R-072 人员选项与草稿编辑', () => {
  const waveKeeper: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      permission('inventory', [
        'stockView', 'stockWrite', 'warehouseView',
      ]),
      permission('items', ['view']),
      permission('bizOptions', ['view']),
    ],
  };

  it('echoes a saved handler from the record and only searches person-options after typing', async () => {
    let personSize: string | undefined;
    answer = (call) => {
      if (call.path === 'person-options') {
        personSize = call.query?.pageSize as string | undefined;
        return pageOf([]);
      }
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({
          handlerUserId: 'u-admin',
          handler: { userId: 'u-admin', name: 'Sam Admin' },
          lines: [line({ qty: 10 })],
        });
      return lookups(call);
    };

    await renderAt('/outbound-orders/d1/edit', waveKeeper);
    await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT);
    const handler = screen.getByRole('combobox', { name: 'Handler' });
    expect(handler.textContent).toContain('Sam Admin');
    expect(handler.textContent).not.toContain('u-admin');
    // 回显不靠选项端点：输入之前一条 person-options 请求都没有。
    expect(personSize).toBeUndefined();
    const user = userEvent.setup();
    await user.click(handler);
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sam',
    );
    await waitFor(() => expect(personSize).toBe('20'), WAIT);
  });

  it('saves an edited draft without echoing a handler the option endpoint did not return', async () => {
    let patched: Record<string, unknown> | undefined;
    answer = (call) => {
      if (call.path.startsWith('person-options')) return pageOf([]);
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({
          reason: 'other_out',
          handlerUserId: 'u-admin',
          handler: { userId: 'u-admin', name: 'Sam Admin' },
          lines: [line({ qty: 1 })],
        });
      if (call.method === 'PATCH' && call.path === 'stock-docs/d1') {
        patched = call.json as Record<string, unknown>;
        return outDoc({ lines: [line({ qty: 2 })] });
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/outbound-orders/d1/edit', waveKeeper);

    const qty = await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT);
    await user.clear(qty);
    await user.type(qty, '2');
    await user.click(await screen.findByRole('button', { name: 'Save draft' }, WAIT));

    await waitFor(() => expect(patched).toBeDefined(), WAIT);
    expect(patched).not.toHaveProperty('handlerUserId');
    expect(patched).not.toHaveProperty('takerUserId');
    const lines = patched!.lines as readonly Record<string, unknown>[];
    expect(lines).toEqual([expect.objectContaining({ qty: 2 })]);
  });
});

describe('R-076 详情打印痕迹', () => {
  it('打印入口指向单层前缀的打印地址', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs/d1'
        ? doc({ reason: 'purchase_receipt', status: 'posted', postedAt: at })
        : lookups(call);
    await renderAt('/inbound-orders/d1', {
      unrestricted: false,
      permissions: [
        ...keeper.permissions,
        permission('docPrintPurchaseReceipt', ['print']),
      ],
    });

    expect(
      await screen.findByRole(
        'button',
        { name: enUS.docPrint.print },
        WAIT,
      ),
    ).toHaveAttribute(
      'href',
      '/doc-print/purchase-receipt/RK-20261127-0001',
    );
  });

  it('shows the print count and last printer, and refetches the detail when coming back', async () => {
    rememberPrintTrace('CK-20261127-0001', {
      printCount: 2,
      lastPrintedAt: '2026-11-28T10:01:00+08:00',
      lastPrintedBy: 'u1',
      lastPrintedByName: 'Sam Keeper',
    });
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ lines: [line({ qty: 10 })] });
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1', keeper);

    expect(await screen.findByText('CK-20261127-0001', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('Print count', {}, WAIT)).toBeVisible();
    const countField = screen.getByText('Print count').closest('div');
    expect(countField?.textContent).toContain('2');
    expect(screen.getByText('Last printed by')).toBeVisible();
    expect(screen.getByText('Sam Keeper')).toBeVisible();
    await waitFor(() => expect(calls('GET', 'stock-docs/d1').length).toBeGreaterThan(1), WAIT);
  });
});

describe('库存单据的往来单位搜索下拉', () => {
  it('选中往来单位后带出默认联系人、电话与交货地址，且带出的值仍能改', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'suppliers/options')
        return pageOf([{ id: 's1', code: 'SU001', name: 'Sample Supplier' }]);
      if (call.method === 'GET' && call.path === 'suppliers/s1')
        return {
          id: 's1', code: 'SU001', name: 'Sample Supplier',
          entity: {
            id: 'e1', name: 'Sample Supplier', entityType: 'company',
            unifiedCreditCode: null, registeredAddress: 'Default Address',
            phone: '1234567', email: null,
          },
          group: null, buyer: null, payeeAccountNo: null, payeeBankName: null,
          payeeBankCode: null, note: null, status: 'active',
          contacts: [{ id: 'c1', name: 'Default Contact', title: null, phone: '1234567', email: null, isPrimary: true }],
          createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z',
        };
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    const partner = await screen.findByRole('combobox', { name: 'Supplier' }, WAIT);
    await user.click(partner);
    await user.click(await screen.findByRole('option', { name: 'SU001 Sample Supplier' }, WAIT));

    // 真的等到带出结果再断言，而不是只等下拉关掉。
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Contact' })).toHaveValue('Default Contact');
      expect(screen.getByRole('textbox', { name: 'Phone' })).toHaveValue('1234567');
      expect(screen.getByRole('textbox', { name: 'Delivery address' })).toHaveValue('Default Address');
    }, WAIT);

    const contact = screen.getByRole('textbox', { name: 'Contact' });
    await user.clear(contact);
    await user.type(contact, 'Changed Contact');
    expect(contact).toHaveValue('Changed Contact');
  });
});

describe('R-096 出入库按原因判侧', () => {
  it('销售退货是入库但对方是客户：选项与详情都读客户侧', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path.startsWith('customers/options'))
        return pageOf([{ id: 'c1', code: 'CU001', name: 'Sample Customer' }]);
      if (call.method === 'GET' && call.path === 'customers/c1')
        return {
          id: 'c1', code: 'CU001', name: 'Sample Customer',
          entity: {
            id: 'e1', name: 'Sample Customer', entityType: 'company',
            unifiedCreditCode: null, registeredAddress: 'Customer Address',
            phone: '999-0001', email: null,
          },
          group: null, salesperson: null, note: null,
          contacts: [{ id: 'pc1', name: 'Customer Contact', title: null, phone: '999-0001', email: null, isPrimary: true }],
          addresses: [],
          createdAt: at, updatedAt: at,
        };
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    await user.click(await screen.findByRole('combobox', { name: 'Type' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Sales return' }, WAIT));

    const partner = await screen.findByRole('combobox', { name: 'Customer' }, WAIT);
    await user.click(partner);
    await user.click(await screen.findByRole('option', { name: 'CU001 Sample Customer' }, WAIT));
    await waitFor(() => expect(calls('GET', 'customers/c1').length).toBeGreaterThan(0), WAIT);
    expect(calls('GET', 'suppliers/c1')).toHaveLength(0);
    expect(screen.getByRole('textbox', { name: 'Contact' })).toHaveValue('Customer Contact');
  });

  it('无侧的原因不显示往来单位选择器，换原因时清掉旧单位', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path.startsWith('suppliers/options'))
        return pageOf([{ id: 's1', code: 'SU001', name: 'Sample Supplier' }]);
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    const partner = await screen.findByRole('combobox', { name: 'Supplier' }, WAIT);
    await user.click(partner);
    await user.click(await screen.findByRole('option', { name: 'SU001 Sample Supplier' }, WAIT));

    await user.click(await screen.findByRole('combobox', { name: 'Type' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Production receipt' }, WAIT));

    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Supplier' })).toBeNull(), WAIT);
  });
});

describe('换原因后的往来单位字段与标签', () => {
  function partnerAnswers(): (call: ApiCall) => unknown {
    return (call) => {
      if (call.method === 'GET' && call.path.startsWith('suppliers/options'))
        return pageOf([{ id: 's1', code: 'SU001', name: 'Sample Supplier' }]);
      if (call.method === 'GET' && call.path === 'suppliers/s1')
        return {
          id: 's1', code: 'SU001', name: 'Sample Supplier',
          entity: {
            id: 'e1', name: 'Sample Supplier', entityType: 'company',
            unifiedCreditCode: null, registeredAddress: 'Supplier Address',
            phone: '111-0001', email: null,
          },
          group: null, buyer: null, payeeAccountNo: null, payeeBankName: null,
          payeeBankCode: null, note: null, status: 'active',
          contacts: [{ id: 'sc1', name: 'Supplier Contact', title: null, phone: '111-0001', email: null, isPrimary: true }],
          createdAt: at, updatedAt: at,
        };
      if (call.method === 'GET' && call.path.startsWith('customers/options'))
        return pageOf([{ id: 'c1', code: 'CU001', name: 'Sample Customer' }]);
      if (call.method === 'GET' && call.path === 'customers/c1')
        return {
          id: 'c1', code: 'CU001', name: 'Sample Customer',
          entity: {
            id: 'e2', name: 'Sample Customer', entityType: 'company',
            unifiedCreditCode: null, registeredAddress: null,
            phone: '222-0002', email: null,
          },
          group: null, salesperson: null, note: null,
          contacts: [{ id: 'cc1', name: 'Customer Contact', title: null, phone: '222-0002', email: null, isPrimary: true }],
          addresses: [],
          createdAt: at, updatedAt: at,
        };
      return lookups(call);
    };
  }

  async function selectSupplier(user: ReturnType<typeof userEvent.setup>) {
    const partner = await screen.findByRole('combobox', { name: 'Supplier' }, WAIT);
    await user.click(partner);
    await user.click(await screen.findByRole('option', { name: 'SU001 Sample Supplier' }, WAIT));
    // 等到带出结果再动原因，否则测的只是空字段。
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Contact' })).toHaveValue('Supplier Contact');
      expect(screen.getByRole('textbox', { name: 'Phone' })).toHaveValue('111-0001');
      expect(screen.getByRole('textbox', { name: 'Delivery address' })).toHaveValue('Supplier Address');
    }, WAIT);
  }

  it('跨侧换原因：选客户后联系人与电话是客户的，交货地址不再留供应商的', async () => {
    answer = partnerAnswers();
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);
    await selectSupplier(user);

    await user.click(await screen.findByRole('combobox', { name: 'Type' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Sales return' }, WAIT));
    // 等到新侧的选择器出现再选客户（标签此时按侧，不按单据方向）。
    const partner = await screen.findByRole('combobox', { name: /^(Supplier|Customer)$/ }, WAIT);
    await user.click(partner);
    await user.click(await screen.findByRole('option', { name: 'CU001 Sample Customer' }, WAIT));
    await waitFor(() => expect(calls('GET', 'customers/c1').length).toBeGreaterThan(0), WAIT);

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Contact' })).toHaveValue('Customer Contact');
      expect(screen.getByRole('textbox', { name: 'Phone' })).toHaveValue('222-0002');
      expect(screen.getByRole('textbox', { name: 'Delivery address' })).toHaveValue('');
    }, WAIT);
  });

  it('同侧换原因也清掉上次带出的联系人、电话与地址', async () => {
    answer = partnerAnswers();
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);
    await selectSupplier(user);

    await user.click(await screen.findByRole('combobox', { name: 'Type' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Purchase receipt' }, WAIT));
    // 等到原因真的切过去：同侧选择器还在，且不再显示上一次选中的单位。
    const partner = await screen.findByRole('combobox', { name: 'Supplier' }, WAIT);
    await waitFor(() => expect(partner.textContent).not.toContain('SU001'), WAIT);

    expect(screen.getByRole('textbox', { name: 'Contact' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Phone' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Delivery address' })).toHaveValue('');
  });

  it('往来单位标签按原因判侧，不按单据方向', async () => {
    answer = partnerAnswers();
    const user = userEvent.setup();
    await renderAt('/outbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New outbound order' }, WAIT);

    // 其他出库：出库但对方是供应商。
    expect(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT)).toBeVisible();
    // 采购退货：出库但对方仍是供应商。
    await user.click(await screen.findByRole('combobox', { name: 'Type' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Purchase return' }, WAIT));
    expect(await screen.findByRole('combobox', { name: 'Supplier' }, WAIT)).toBeVisible();
    // 销售出库：对方是客户。
    await user.click(await screen.findByRole('combobox', { name: 'Type' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Sales issue' }, WAIT));
    expect(await screen.findByRole('combobox', { name: 'Customer' }, WAIT)).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Supplier' })).toBeNull();
  });
});

describe('R-071 条目 5：订单选择器的结构化筛选', () => {
  it('筛选项齐全，列有供应商与物品摘要，应用后带进请求', async () => {
    const pickerKeeper: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...keeper.permissions,
        permission('purchaseOrders', ['receive']),
      ],
    };
    const narrow = {
      id: 'o1',
      orderNo: 'CG-20261201-0001',
      orderDate: '2026-12-01',
      status: 'ordered',
      warehouseId: null,
      latestDeliveryDate: null,
      contactName: null,
      contactPhone: null,
      supplier: { id: 's1', code: 'SU001', name: 'Sample Supplier' },
      itemSummary: [
        { code: 'M001', name: 'Sample Sheet Metal', spec: '1.5mm', unitCode: 'KG' },
      ],
      lines: [
        {
          id: 'ol1', orderId: 'o1', itemId: 'i1', qty: 5, remainingQty: 5,
          deliveryDate: null,
          item: { id: 'i1', code: 'M001', name: 'Sample Sheet Metal', spec: '1.5mm', unitCode: 'KG' },
        },
      ],
    };
    answer = (call) => {
      if (call.method === 'GET' && call.path.startsWith('purchase-orders/receivable')) {
        return pageOf([narrow]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', pickerKeeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    const dialog = await screen.findByRole('dialog', {}, WAIT);

    // 筛选项齐全：关键字、单号、供应商、物品编号、物品名称、规格、状态。
    expect(within(dialog).getByRole('textbox', { name: 'Search by order number' })).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: 'Order number' })).toBeVisible();
    expect(within(dialog).getByRole('combobox', { name: 'Supplier' })).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: 'Item code' })).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: 'Item name' })).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: 'Specification' })).toBeVisible();
    expect(within(dialog).getByRole('combobox', { name: 'Status' })).toBeVisible();

    // 行上有供应商与物品概要。
    expect(await within(dialog).findByText('CG-20261201-0001', {}, WAIT)).toBeVisible();
    expect(within(dialog).getByText('Sample Supplier')).toBeVisible();
    expect(within(dialog).getByText('M001 Sample Sheet Metal')).toBeVisible();

    await user.type(within(dialog).getByRole('textbox', { name: 'Item code' }), 'M001');
    await user.click(within(dialog).getByRole('button', { name: 'Filters' }));
    await waitFor(
      () => {
        const requests = api.mock.calls
          .map(([call]) => call)
          .filter((call) => call.path.startsWith('purchase-orders/receivable'));
        expect(requests.at(-1)?.query).toMatchObject({ itemCode: 'M001' });
      },
      WAIT,
    );
  });
});

describe('R-071 条目 4：出入库列表的入库方、物品摘要、金额与筛选', () => {
  const listed = () =>
    doc({
      partner: { id: 's1', code: 'SU001', name: 'Sample Supplier' },
      itemSummary: [
        { code: 'M001', name: 'Sample Sheet Metal', spec: '1.5mm', unitCode: 'KG' },
      ],
      payableTotal: 120,
    });

  it('持价格动作的会话看到入库方、物品摘要与金额列', async () => {
    const pricedKeeper: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [...keeper.permissions, permission('inventory', ['stockPriceView'])],
    };
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs'
        ? pageOf([listed()])
        : lookups(call);
    await renderAt('/inbound-orders', pricedKeeper);

    expect(await screen.findByText('Sample Supplier', {}, WAIT)).toBeVisible();
    expect(screen.getByText('M001 Sample Sheet Metal')).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Received from' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Item summary' })).toBeVisible();
    expect(await screen.findByText('¥120.00', {}, WAIT)).toBeVisible();
  });

  it('没有价格动作的会话没有任何金额列', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs'
        ? pageOf([listed()])
        : lookups(call);
    await renderAt('/inbound-orders', viewer);

    expect(await screen.findByText('Sample Supplier', {}, WAIT)).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Item summary' })).toBeVisible();
    expect(screen.queryByText('¥120.00')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Payable amount' })).toBeNull();
  });

  it('仓库、物料、来源类型与上游单据四个筛选都写进请求', async () => {
    const filterKeeper: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...keeper.permissions,
        permission('purchaseOrders', ['receive']),
      ],
    };
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs') {
        return pageOf([listed()]);
      }
      if (call.method === 'GET' && call.path.startsWith('purchase-orders/receivable')) {
        return pageOf([{
          id: 'order-1',
          orderNo: 'CG-20261201-0001',
          orderDate: '2026-12-01',
          status: 'ordered',
          warehouseId: null,
          latestDeliveryDate: null,
          contactName: null,
          contactPhone: null,
          supplier: { id: 's1', code: 'SU001', name: 'Sample Supplier' },
          itemSummary: [],
          lines: [{
            id: 'ol1', orderId: 'order-1', itemId: 'i1', qty: 5, remainingQty: 5,
            deliveryDate: null,
            item: { id: 'i1', code: 'M001', name: 'Sample Sheet Metal', spec: '1.5mm', unitCode: 'KG' },
          }],
        }]);
      }
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/inbound-orders', filterKeeper);
    await screen.findByText('Sample Supplier', {}, WAIT);

    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));

    await user.click(await screen.findByRole('combobox', { name: 'Warehouse' }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT));
    await waitFor(
      () =>
        expect(calls('GET', 'stock-docs').at(-1)?.query).toMatchObject({
          docType: 'in',
          warehouseId: 'w1',
        }),
      WAIT,
    );

    await user.click(screen.getByRole('combobox', { name: 'Item' }));
    await user.click(await screen.findByRole('option', { name: 'M001 Sample Sheet Metal' }, WAIT));
    await waitFor(
      () => expect(calls('GET', 'stock-docs').at(-1)?.query).toMatchObject({ itemId: 'i1' }),
      WAIT,
    );

    await user.click(screen.getByRole('combobox', { name: 'Source type' }));
    await user.click(await screen.findByRole('option', { name: 'From purchase order' }, WAIT));
    await waitFor(
      () =>
        expect(calls('GET', 'stock-docs').at(-1)?.query).toMatchObject({
          sourceType: 'purchase_order',
        }),
      WAIT,
    );

    // 上游单据用订单选择器，不填内部 id。
    await user.click(screen.getByRole('button', { name: 'Select a source document' }));
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.click(
      await within(dialog).findByRole('button', { name: 'Select order CG-20261201-0001' }, WAIT),
    );
    await waitFor(
      () => expect(calls('GET', 'stock-docs').at(-1)?.query).toMatchObject({ sourceId: 'order-1' }),
      WAIT,
    );
  });

  it('类型筛选写进请求与地址栏，选「全部」后移除（RS-INV-009 / 016）', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs'
        ? pageOf([listed()])
        : lookups(call);
    const user = userEvent.setup();
    await renderAt('/inbound-orders', keeper);
    await screen.findByText('Sample Supplier', {}, WAIT);

    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    // 选项与新建单据用同一份字典：入库方向四种原因都在。
    await user.click(await screen.findByRole('combobox', { name: 'Type' }, WAIT));
    for (const label of [
      'Purchase receipt',
      'Production receipt',
      'Sales return',
      'Other inbound',
    ])
      expect(await screen.findByRole('option', { name: label }, WAIT)).toBeVisible();
    await user.click(screen.getByRole('option', { name: 'Purchase receipt' }));
    await waitFor(
      () =>
        expect(calls('GET', 'stock-docs').at(-1)?.query).toMatchObject({
          docType: 'in',
          reason: 'purchase_receipt',
        }),
      WAIT,
    );
    expect(screen.getByTestId('location')).toHaveTextContent(
      'reason=purchase_receipt',
    );

    // 选「全部」与其它筛选一样把这个键从地址栏与请求里去掉。
    await user.click(screen.getByRole('combobox', { name: 'Type' }));
    await user.click(await screen.findByRole('option', { name: 'All' }, WAIT));
    await waitFor(
      () =>
        expect(calls('GET', 'stock-docs').at(-1)?.query).not.toHaveProperty(
          'reason',
        ),
      WAIT,
    );
    expect(screen.getByTestId('location')).not.toHaveTextContent('reason=');
  });
});
describe('R-071 条目 3：出库单物流与销售员、明细辅助单位', () => {
  it('出库单表头能录物流与销售方，明细能录单位关系、基本单位数量与辅助单位', async () => {
    const auxKeeper: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [...keeper.permissions, permission('bizOptions', ['view'])],
    };
    answer = (call) => {
      if (call.method === 'GET' && call.path.startsWith('person-options'))
        return pageOf([
          {
            userId: 'u9',
            name: 'Sam Sales',
            departmentId: null,
            departmentName: null,
          },
        ]);
      if (call.method === 'POST' && call.path === 'stock-docs')
        return outDoc({ id: 'd9', docNo: 'CK-20261127-0009' });
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/outbound-orders/new', auxKeeper);
    await screen.findByRole('heading', { name: 'New outbound order' }, WAIT);

    // 表头四个新字段在出库单新建页可见。
    await user.type(
      await screen.findByRole('textbox', { name: 'Logistics company' }, WAIT),
      'Sample Logistics',
    );
    await user.type(
      screen.getByRole('textbox', { name: 'Logistics number' }),
      'WL-0001',
    );
    await user.type(screen.getByRole('textbox', { name: 'Seller' }), 'Sample Seller');
    await waitFor(
      () =>
        expect(screen.getByRole('textbox', { name: 'Logistics company' }))
          .toHaveValue('Sample Logistics'),
      WAIT,
    );
    await user.click(screen.getByRole('combobox', { name: 'Salesperson' }));
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sam',
    );
    await user.click(
      await screen.findByRole('option', { name: 'Sam Sales' }, WAIT),
    );

    await user.click(
      await screen.findByRole('combobox', { name: 'Item, line 1' }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', { name: 'M001 Sample Sheet Metal' }, WAIT),
    );
    await user.click(
      await screen.findByRole('combobox', { name: 'Warehouse, line 1' }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
      '2',
    );
    await user.type(
      screen.getByRole('textbox', { name: 'Unit relation, line 1' }),
      '1 carton = 12 bottles',
    );
    await user.type(
      screen.getByRole('textbox', { name: 'Base-unit quantity, line 1' }),
      '24',
    );
    await user.type(
      screen.getByRole('textbox', { name: 'Auxiliary unit, line 1' }),
      'carton',
    );

    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );
    await waitFor(
      () =>
        expect(calls('POST', 'stock-docs')[0]?.json).toEqual({
          docType: 'out',
          reason: 'other_out',
          remark: '',
          logisticsCompany: 'Sample Logistics',
          logisticsNo: 'WL-0001',
          sellerName: 'Sample Seller',
          salespersonUserId: 'u9',
          lines: [
            {
              itemId: 'i1',
              warehouseId: 'w1',
              batchNo: '',
              qty: 2,
              unitRelation: '1 carton = 12 bottles',
              baseQty: 24,
              auxUnit: 'carton',
            },
          ],
        }),
      WAIT,
    );
  });

  it('出库单详情显示物流与销售方，明细三列有值', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs/d1'
        ? outDoc({
            logisticsCompany: 'Sample Logistics',
            logisticsNo: 'WL-0001',
            sellerName: 'Sample Seller',
            salesperson: { userId: 'u9', name: 'Sam Sales' },
            lines: [
              line({
                unitRelation: '1 carton = 12 bottles',
                baseQty: 24,
                auxUnit: 'carton',
              }),
            ],
          })
        : lookups(call);
    await renderAt('/outbound-orders/d1', keeper);

    expect(await screen.findByText('Sample Logistics', {}, WAIT)).toBeVisible();
    expect(screen.getByText('WL-0001')).toBeVisible();
    expect(screen.getByText('Sample Seller')).toBeVisible();
    expect(screen.getByText('Sam Sales')).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Unit relation' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Base-unit quantity' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Auxiliary unit' })).toBeVisible();
    expect(screen.getByText('1 carton = 12 bottles')).toBeVisible();
    expect(screen.getByText('carton')).toBeVisible();
  });
});


describe('R-020 复刻补齐第三批：手填单号、扫码录单与行末菜单', () => {
  it('RS-INV-002：默认勾选用系统编号，取消勾选后手填 RK-TEST-001 随请求体发出', async () => {
    answer = (call) =>
      call.method === 'POST' && call.path === 'stock-docs'
        ? doc({ id: 'd9', docNo: 'RK-TEST-001' })
        : lookups(call);
    const view = await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    // 默认勾选：没有手填单号框。
    const checkbox = await screen.findByRole(
      'checkbox',
      { name: 'Use system number' },
      WAIT,
    );
    expect(checkbox).toBeChecked();
    expect(
      screen.queryByRole('textbox', { name: 'Document number (hand-filled)' }),
    ).not.toBeInTheDocument();

    // 取消勾选：输入框出现；空着保存被客户端拦下，不发请求。
    await userEvent.click(checkbox);
    const docNo = await screen.findByRole(
      'textbox',
      { name: 'Document number (hand-filled)' },
      WAIT,
    );
    // 连续新建也取消：这条用例要落到详情，两个勾选框互不影响。
    await userEvent.click(
      await screen.findByRole(
        'checkbox',
        { name: 'Create another after saving' },
        WAIT,
      ),
    );
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Item, line 1' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'M001 Sample Sheet Metal' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Warehouse, line 1' }, WAIT),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Sample Warehouse' }, WAIT),
    );
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
      '2',
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );
    expect(await screen.findAllByText('Required.', {}, WAIT)).toHaveLength(1);
    expect(calls('POST', 'stock-docs')).toEqual([]);

    // 手填单号再保存：请求体带 useSystemNumber: false 与这个号，整键逐字段钉住。
    await userEvent.type(docNo, 'RK-TEST-001');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );
    await waitFor(
      () => expect(calls('POST', 'stock-docs')).toHaveLength(1),
      WAIT,
    );
    expect(calls('POST', 'stock-docs')[0]?.json).toEqual({
      docType: 'in',
      reason: 'other_in',
      remark: '',
      useSystemNumber: false,
      docNo: 'RK-TEST-001',
      lines: [{ itemId: 'i1', warehouseId: 'w1', batchNo: '', qty: 2 }],
    });
    expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: 'Saved as a draft' }),
    ]);
  });

  it('RS-INV-005：扫码命中加行，再扫同一码数量加一，扫不到只提示不改单据', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'items/lookup') {
        return call.query?.code === 'B001'
          ? { item: { ...item } }
          : rejected(404, 'ITEM_LOOKUP_NOT_FOUND', 'No item matches this barcode or code.');
      }
      return lookups(call);
    };
    await renderAt('/inbound-orders/new', keeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    const scan = await screen.findByRole('textbox', { name: 'Scan items in' }, WAIT);
    await userEvent.type(scan, 'B001{Enter}');

    // 扫码窄读按编码精确查：请求真发出，且只带这一个 code。
    await waitFor(
      () => {
        const lookups = calls('GET', 'items/lookup');
        expect(lookups).toHaveLength(1);
        expect(lookups[0]?.query).toEqual({ code: 'B001' });
      },
      WAIT,
    );

    // 命中：明细多出该物品一行，数量 1（第一行是新建页自带的空行，扫码追加在其后）。
    await waitFor(
      () =>
        expect(
          screen.getByRole('combobox', { name: 'Item, line 2' }).textContent,
        ).toContain('M001'),
      WAIT,
    );
    expect(screen.getByRole('textbox', { name: 'Quantity, line 2' })).toHaveValue('1');

    // 再扫同一个码：数量 +1，不新增第三行。
    await userEvent.type(scan, 'B001{Enter}');
    await waitFor(
      () =>
        expect(screen.getByRole('textbox', { name: 'Quantity, line 2' })).toHaveValue('2'),
      WAIT,
    );
    expect(screen.queryByRole('combobox', { name: 'Item, line 3' })).not.toBeInTheDocument();

    // 扫不到：提示一句，单据不变。
    await userEvent.type(scan, 'NOPE{Enter}');
    expect(
      await screen.findByText('No item matches this barcode or code.', {}, WAIT),
    ).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Quantity, line 2' })).toHaveValue('2');
    expect(screen.queryByRole('combobox', { name: 'Item, line 3' })).not.toBeInTheDocument();
  });

  it('RS-INV-005：没有 items.view 的会话不出现扫码框', async () => {
    const keeperNoItems: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [permission('inventory', ['stockView', 'stockWrite', 'warehouseView'])],
    };
    answer = lookups;
    await renderAt('/inbound-orders/new', keeperNoItems);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);

    expect(screen.queryByRole('textbox', { name: 'Scan items in' })).not.toBeInTheDocument();
  });

  it('RS-INV-011：草稿的行末是查看/修改/作废，已过账只剩查看，任何状态没有删除', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs'
        ? pageOf([
            doc({ id: 'd1', docNo: 'RK-20261127-0001', status: 'draft' }),
            doc({ id: 'd2', docNo: 'RK-20261127-0002', status: 'posted' }),
          ])
        : notFound();
    await renderAt('/inbound-orders', keeper);

    // 草稿：查看 / 修改 / 作废，没有删除。
    await userEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Actions for RK-20261127-0001' },
        WAIT,
      ),
    );
    expect(
      await screen.findByRole('menuitem', { name: 'View' }, WAIT),
    ).toHaveAttribute('href', '/inbound-orders/d1');
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveAttribute(
      'href',
      '/inbound-orders/d1/edit',
    );
    expect(screen.getByRole('menuitem', { name: 'Void' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: /Delete/i })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');

    // 已过账：只有查看。
    await userEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Actions for RK-20261127-0002' },
        WAIT,
      ),
    );
    const postedMenu = await screen.findByRole('menu', {}, WAIT);
    expect(
      within(postedMenu).getByRole('menuitem', { name: 'View' }),
    ).toHaveAttribute('href', '/inbound-orders/d2');
    expect(
      within(postedMenu).queryByRole('menuitem', { name: 'Edit' }),
    ).not.toBeInTheDocument();
    expect(
      within(postedMenu).queryByRole('menuitem', { name: 'Void' }),
    ).not.toBeInTheDocument();
    expect(
      within(postedMenu).queryByRole('menuitem', { name: /Delete/i }),
    ).not.toBeInTheDocument();
  });
});

describe('订单带价：界面没填的单价、税率不发 null', () => {
  it('从销售订单或采购订单选行时，空价格与税率键直接省略', () => {
    for (const [reason, sourceType] of [
      ['sales_issue', 'sales_order'],
      ['purchase_receipt', 'purchase_order'],
    ] as const) {
      const body = inputOf({
        ...emptyForm(reason),
        sourceType,
        sourceId: 'o1',
        // 选过订单后表单标记为带加片的形状，旧写法会把空价格序列化成 null。
        hasAddons: true,
        lines: [{ ...emptyLine(), itemId: 'i1', warehouseId: 'w1', qty: '10' }],
      });
      const line = body.lines[0]!;
      expect(line, `${sourceType} 不应发 taxIncludedPrice: null`).not.toHaveProperty('taxIncludedPrice');
      expect(line, `${sourceType} 不应发 taxExcludedPrice: null`).not.toHaveProperty('taxExcludedPrice');
      expect(line, `${sourceType} 不应发 taxRate: null`).not.toHaveProperty('taxRate');
    }
  });

  it('对照：手填单据清空价格仍按原样发 null', () => {
    const body = inputOf({
      ...emptyForm('other_in'),
      hasAddons: true,
      lines: [{ ...emptyLine(), itemId: 'i1', warehouseId: 'w1', qty: '10' }],
    });
    const line = body.lines[0]!;
    expect(line.taxIncludedPrice, '非订单来源保持旧行为').toBeNull();
    expect(line.taxRate).toBeNull();
  });
});

describe('G02 手机出入库单详情明细卡保留数量与金额', () => {
  afterEach(() => vi.unstubAllGlobals());

  const pricedKeeper: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      ...keeper.permissions,
      permission('inventory', ['stockPriceView']),
    ],
  };
  const pricedLine = () => line({
    qty: 120,
    baseQty: 60,
    unitRelation: '1:2',
    auxUnit: 'BOX',
    taxRate: 13,
    taxIncludedPrice: 11.3,
    taxExcludedPrice: 10,
    taxExcludedAmount: 100,
    taxAmount: 13,
    taxIncludedAmount: 113,
    productionDate: '2026-11-01',
    expiryDate: '2026-12-01',
    note: 'Sample line',
  });
  const pricedDoc = (out: boolean) =>
    (out ? outDoc({ lines: [pricedLine()] }) : doc({ lines: [pricedLine()] }));
  const pairs: readonly (readonly [string, string])[] = [
    ['Quantity', '120'],
    ['Base-unit quantity', '60'],
    ['Tax-included price', '¥11.30'],
    ['Tax-excluded price', '¥10.00'],
    ['Tax-excluded amount', '¥100.00'],
    ['Tax amount', '¥13.00'],
    ['Tax-included amount', '¥113.00'],
  ];
  const headerNames = [
    'Item',
    'Warehouse',
    'Batch',
    'Quantity',
    'Unit relation',
    'Base-unit quantity',
    'Auxiliary unit',
    'Tax rate',
    'Tax-included price',
    'Tax-excluded price',
    'Tax-excluded amount',
    'Tax amount',
    'Tax-included amount',
    'Production date',
    'Expiry date',
    'Note',
  ];

  it('手机口径下数量与金额列都带列名且值可见（入库与出库）', async () => {
    for (const [route, out] of [
      ['/inbound-orders/d1', false],
      ['/outbound-orders/d1', true],
    ] as const) {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(max-width: 767px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      answer = (call) => {
        if (call.method === 'GET' && call.path === 'stock-docs/d1')
          return pricedDoc(out);
        return lookups(call);
      };
      const view = await renderAt(route, pricedKeeper);
      const linesSection = (await screen.findByRole(
        'heading', { name: enUS.stockDocs.lines }, WAIT,
      )).closest('section') as HTMLElement;
      await waitFor(
        () => expect(linesSection.querySelector('[data-slot="data-table-card-body"]')).not.toBeNull(),
        WAIT,
      );
      const card = linesSection.querySelector('[data-slot="data-table-card-body"]') as HTMLElement;
      for (const [label, value] of pairs) {
        const term = within(card).getByText(label);
        expect(term.parentElement).toHaveTextContent(value);
      }
      view.unmount();
    }
  });

  it('桌面口径下明细表格仍按全部列显示（入库与出库）', async () => {
    for (const [route, out] of [
      ['/inbound-orders/d1', false],
      ['/outbound-orders/d1', true],
    ] as const) {
      answer = (call) => {
        if (call.method === 'GET' && call.path === 'stock-docs/d1')
          return pricedDoc(out);
        return lookups(call);
      };
      const view = await renderAt(route, pricedKeeper);
      expect(await screen.findByText(out ? 'CK-20261127-0001' : 'RK-20261127-0001', {}, WAIT)).toBeVisible();
      const linesSection = (await screen.findByRole(
        'heading', { name: enUS.stockDocs.lines }, WAIT,
      )).closest('section') as HTMLElement;
      const table = linesSection.querySelector('table') as HTMLElement;
      expect(table).not.toBeNull();
      for (const name of headerNames) {
        expect(await within(table).findByRole('columnheader', { name }, WAIT)).toBeVisible();
      }
      view.unmount();
    }
  });
});

describe('r9 片 B：出入库校验定位、过账后现存量与手机列表卡列名', () => {
  afterEach(() => vi.unstubAllGlobals());

  const pricedKeeper: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      ...keeper.permissions,
      permission('inventory', ['stockPriceView']),
    ],
  };

  it('保存被拦：滚到第一个出错字段并聚焦、标 aria-invalid；选好物料后旧错清除', async () => {
    const scroll = vi.fn();
    const proto = HTMLElement.prototype as { scrollIntoView?: unknown };
    const previous = proto.scrollIntoView;
    proto.scrollIntoView = scroll;
    try {
      answer = lookups;
      const user = userEvent.setup();
      await renderAt('/inbound-orders/new', keeper);
      await user.click(
        await screen.findByRole('button', { name: 'Save draft' }, WAIT),
      );
      const itemSelect = await screen.findByRole(
        'combobox',
        { name: 'Item, line 1' },
        WAIT,
      );
      const message = enUS.erp.form.required;
      await waitFor(() => {
        expect(itemSelect).toHaveFocus();
        expect(itemSelect).toHaveAttribute('aria-invalid', 'true');
        const described = (itemSelect.getAttribute('aria-describedby') ?? '')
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
      expect(calls('POST', 'stock-docs')).toHaveLength(0);
      const errorId = (itemSelect.getAttribute('aria-describedby') ?? '')
        .split(/\s+/u)[0]!;

      await user.click(itemSelect);
      await user.click(
        await screen.findByRole('option', { name: 'M001 Sample Sheet Metal' }, WAIT),
      );
      await waitFor(() => {
        expect(itemSelect).not.toHaveAttribute('aria-invalid', 'true');
        expect(document.getElementById(errorId)).toBeNull();
      }, WAIT);
    } finally {
      if (previous === undefined) delete proto.scrollIntoView;
      else proto.scrollIntoView = previous;
    }
  });

  it('过账后的出库单明细卡仍显示现存量列名与数值', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ status: 'posted', lines: [line({ qty: 2 })], postedAt: at });
      if (call.method === 'GET' && call.path === 'stock/balances')
        return pageOf([{ itemId: 'i1', warehouseId: 'w1', batchNo: '', qty: 0 }]);
      return lookups(call);
    };
    await renderAt('/outbound-orders/d1', keeper);
    const linesSection = (await screen.findByRole(
      'heading', { name: enUS.stockDocs.lines }, WAIT,
    )).closest('section') as HTMLElement;
    await waitFor(
      () => expect(
        linesSection.querySelector('[data-slot="data-table-card-body"]'),
      ).not.toBeNull(),
      WAIT,
    );
    const card = linesSection.querySelector(
      '[data-slot="data-table-card-body"]',
    ) as HTMLElement;
    await waitFor(() => {
      const term = within(card).getByText(enUS.stockDocs.columns.onHand);
      expect(term.parentElement).toHaveTextContent('0');
    }, WAIT);
  });

  it.each([
    ['/inbound-orders', false],
    ['/outbound-orders', true],
  ] as const)('手机列表卡的物品摘要带列名、不落成无标签的头部数字（%s）', async (route, out) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs') {
        return pageOf([
          (out ? outDoc : doc)({
            status: 'posted',
            itemSummary: [{ code: 'M001', name: 'Sample Sheet Metal' }],
            partner: { id: 'p1', name: 'Sample Partner Company' },
          }),
        ]);
      }
      return lookups(call);
    };
    await renderAt(route, keeper);
    expect(
      await screen.findByText(out ? 'CK-20261127-0001' : 'RK-20261127-0001', {}, WAIT),
    ).toBeVisible();
    await waitFor(
      () => expect(
        document.querySelector('[data-slot="data-table-card-body"]'),
      ).not.toBeNull(),
      WAIT,
    );
    const card = document.querySelector(
      '[data-slot="data-table-card-body"]',
    ) as HTMLElement;
    const label = within(card).getByText(enUS.stockDocs.columns.itemSummary);
    expect(label.parentElement).toHaveTextContent('M001 Sample Sheet Metal');
    expect(within(card).getByText(enUS.stockDocs.columns.createdAt)).toBeVisible();
  });

  it.each([
    ['/inbound-orders', false],
    ['/outbound-orders', true],
  ] as const)('手机列表卡给应付/应收合计带列名，空的迁移档案列省略（%s）', async (route, out) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs') {
        return pageOf([
          (out ? outDoc : doc)({
            status: 'posted',
            sourceSystem: null,
            payableTotal: 500,
            itemSummary: [{ code: 'M001', name: 'Sample Sheet Metal' }],
            partner: { id: 'p1', name: 'Sample Partner Company' },
          }),
        ]);
      }
      return lookups(call);
    };
    await renderAt(route, pricedKeeper);
    const docNo = out ? 'CK-20261127-0001' : 'RK-20261127-0001';
    expect(await screen.findByText(docNo, {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(
        document.querySelector('[data-slot="data-table-card-body"]'),
      ).not.toBeNull(),
      WAIT,
    );
    const card = document.querySelector(
      '[data-slot="data-table-card-body"]',
    ) as HTMLElement;
    const amountLabel = within(card).getByText(
      out ? enUS.salesOrders.payableLabel : enUS.purchaseOrders.payableLabel,
    );
    expect(amountLabel.parentElement).toHaveTextContent('¥500.00');
    expect(within(card).queryByText(enUS.legacyDocs.archive)).not.toBeInTheDocument();
  });

  it.each([
    ['/inbound-orders', false],
    ['/outbound-orders', true],
  ] as const)('手机列表卡有旧档案来源时显示迁移档案列与值（%s）', async (route, out) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs') {
        return pageOf([
          (out ? outDoc : doc)({
            status: 'posted',
            sourceSystem: 'legacy',
            itemSummary: [{ code: 'M001', name: 'Sample Sheet Metal' }],
            partner: { id: 'p1', name: 'Sample Partner Company' },
          }),
        ]);
      }
      return lookups(call);
    };
    await renderAt(route, keeper);
    const docNo = out ? 'CK-20261127-0001' : 'RK-20261127-0001';
    expect(await screen.findByText(docNo, {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(
        document.querySelector('[data-slot="data-table-card-body"]'),
      ).not.toBeNull(),
      WAIT,
    );
    const card = document.querySelector(
      '[data-slot="data-table-card-body"]',
    ) as HTMLElement;
    const archiveLabels = within(card).getAllByText(enUS.legacyDocs.archive);
    expect(archiveLabels.length).toBeGreaterThanOrEqual(2);
    expect(
      archiveLabels.some((node) =>
        node.closest('dd')?.textContent?.includes(enUS.legacyDocs.archive),
      ),
    ).toBe(true);
  });
});
describe('R-150：选单弹窗点「筛选」不提交外层表单', () => {
  const pickKeeper: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      ...keeper.permissions,
      permission('salesOrders', ['ship']),
      permission('purchaseOrders', ['receive']),
    ],
  };
  const salesNarrow = {
    id: 'so1',
    orderNo: 'XS-20261201-0001',
    orderDate: '2026-12-01',
    status: 'ordered',
    warehouseId: 'w1',
    latestDeliveryDate: null,
    contactName: null,
    contactPhone: null,
    customer: { id: 'c1', code: 'CU1', name: 'Sample Customer' },
    lines: [{
      id: 'sl1',
      itemId: 'i1',
      qty: 10,
      receivedQty: 0,
      shippedQty: 0,
      remainingQty: 10,
      deliveryDate: null,
      item: { id: 'i1', code: 'M001', name: 'Sample Sheet Metal', spec: '1.5mm', unitCode: 'KG' },
    }],
  };
  const purchaseNarrow = {
    id: 'po1',
    orderNo: 'CG-20261201-0001',
    orderDate: '2026-12-01',
    status: 'ordered',
    warehouseId: 'w1',
    latestDeliveryDate: null,
    contactName: null,
    contactPhone: null,
    supplier: { id: 's1', code: 'SU1', name: 'Sample Vendor' },
    lines: [{
      id: 'pl1',
      itemId: 'i1',
      qty: 8,
      receivedQty: 0,
      remainingQty: 8,
      deliveryDate: null,
      item: { id: 'i1', code: 'M001', name: 'Sample Sheet Metal', spec: '1.5mm', unitCode: 'KG' },
    }],
  };

  function pickerAnswer(path: string, row: unknown) {
    return (call: ApiCall): unknown => {
      if (call.method === 'GET' && call.path === path) return pageOf([row]);
      if (call.method === 'POST' && call.path === 'stock-docs')
        return doc({ id: 'd9', docNo: 'CK-20261201-0009' });
      return lookups(call);
    };
  }

  async function chooseReason(
    user: ReturnType<typeof userEvent.setup>,
    label: string,
  ): Promise<void> {
    await user.click(await screen.findByRole('combobox', { name: 'Type' }, WAIT));
    await user.click(await screen.findByRole('option', { name: label }, WAIT));
  }

  it('出库新建空表单：点「筛选」不触发外层校验，也不保存', async () => {
    answer = pickerAnswer('sales-orders/shippable', salesNarrow);
    const user = userEvent.setup();
    await renderAt('/outbound-orders/new', pickKeeper);
    await screen.findByRole('heading', { name: 'New outbound order' }, WAIT);
    await chooseReason(user, enUS.stockDocs.reasons.sales_issue);
    await user.click(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT),
      'XS-20261201',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));

    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'sales-orders/shippable' &&
              call.query?.q === 'XS-20261201',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryByText('Required.')).not.toBeInTheDocument();
    expect(calls('POST', 'stock-docs')).toEqual([]);
  });

  it('出库新建已选单：点「筛选」不提交外层表单，已填内容不丢', async () => {
    answer = pickerAnswer('sales-orders/shippable', salesNarrow);
    const user = userEvent.setup();
    await renderAt('/outbound-orders/new', pickKeeper);
    await screen.findByRole('heading', { name: 'New outbound order' }, WAIT);
    await chooseReason(user, enUS.stockDocs.reasons.sales_issue);
    await user.click(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select order XS-20261201-0001' }, WAIT),
    );
    expect(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    ).toHaveValue('10');

    await user.click(await screen.findByRole('button', { name: 'Select a sales order' }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT),
      'XS-20261201',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));

    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'sales-orders/shippable' &&
              call.query?.q === 'XS-20261201',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(calls('POST', 'stock-docs')).toEqual([]);
    expect(screen.queryByText('Required.')).not.toBeInTheDocument();
    // 弹窗关闭后已填内容仍在。
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    ).toHaveValue('10');
    expect(screen.getByRole('textbox', { name: 'Quantity, line 1' })).toBeInTheDocument();
  });

  it('入库新建空表单：采购订单弹窗点「筛选」不触发外层校验，也不保存', async () => {
    answer = pickerAnswer('purchase-orders/receivable', purchaseNarrow);
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', pickKeeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT),
      'CG-20261201',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));

    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'purchase-orders/receivable' &&
              call.query?.q === 'CG-20261201',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryByText('Required.')).not.toBeInTheDocument();
    expect(calls('POST', 'stock-docs')).toEqual([]);
  });

  it('入库新建已选单：采购订单弹窗点「筛选」不提交外层表单，已填内容不丢', async () => {
    answer = pickerAnswer('purchase-orders/receivable', purchaseNarrow);
    const user = userEvent.setup();
    await renderAt('/inbound-orders/new', pickKeeper);
    await screen.findByRole('heading', { name: 'New inbound order' }, WAIT);
    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: 'Select order CG-20261201-0001' }, WAIT),
    );
    expect(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    ).toHaveValue('8');

    await user.click(await screen.findByRole('button', { name: 'Select a purchase order' }, WAIT));
    await user.type(
      await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT),
      'CG-20261201',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));

    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'purchase-orders/receivable' &&
              call.query?.q === 'CG-20261201',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(calls('POST', 'stock-docs')).toEqual([]);
    expect(screen.queryByText('Required.')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    ).toHaveValue('8');
  });
});

describe('R-150：出库草稿编辑页选单弹窗点「筛选」也不提交外层表单', () => {
  it('更新路径：点「筛选」不发 PATCH / POST，已填内容不丢', async () => {
    const editKeeper: AuthorizationSnapshot = {
      unrestricted: false,
      permissions: [
        ...keeper.permissions,
        permission('salesOrders', ['ship']),
      ],
    };
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'stock-docs/d1')
        return outDoc({ reason: 'sales_issue', lines: [line({ qty: 5 })] });
      if (call.method === 'GET' && call.path === 'sales-orders/shippable')
        return pageOf([{
          id: 'so1',
          orderNo: 'XS-20261201-0001',
          orderDate: '2026-12-01',
          status: 'ordered',
          warehouseId: 'w1',
          latestDeliveryDate: null,
          contactName: null,
          contactPhone: null,
          customer: { id: 'c1', code: 'CU1', name: 'Sample Customer' },
          lines: [{
            id: 'sl1',
            itemId: 'i1',
            qty: 10,
            receivedQty: 0,
            shippedQty: 0,
            remainingQty: 10,
            deliveryDate: null,
            item: { id: 'i1', code: 'M001', name: 'Sample Sheet Metal', spec: '1.5mm', unitCode: 'KG' },
          }],
        }]);
      if (call.method === 'PATCH' && call.path === 'stock-docs/d1')
        return outDoc({ reason: 'sales_issue', lines: [line({ qty: 5 })] });
      return lookups(call);
    };
    const user = userEvent.setup();
    await renderAt('/outbound-orders/d1/edit', editKeeper);
    expect(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    ).toHaveValue('5');
    await user.click(
      await screen.findByRole('button', { name: 'Select a sales order' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Search by order number' }, WAIT),
      'XS',
    );
    await user.click(await screen.findByRole('button', { name: 'Filters' }, WAIT));
    await waitFor(
      () =>
        expect(
          api.mock.calls.some(
            ([call]) =>
              call.method === 'GET' &&
              call.path === 'sales-orders/shippable' &&
              call.query?.q === 'XS',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(calls('PATCH', 'stock-docs/d1')).toEqual([]);
    expect(calls('POST', 'stock-docs')).toEqual([]);
    expect(screen.queryByText('Required.')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(
      await screen.findByRole('textbox', { name: 'Quantity, line 1' }, WAIT),
    ).toHaveValue('5');
  });
});


describe('R-150：选单弹窗响应式布局', () => {
  afterEach(() => vi.unstubAllGlobals());

  const pickKeeper: AuthorizationSnapshot = {
    unrestricted: false,
    permissions: [
      ...keeper.permissions,
      permission('salesOrders', ['ship']),
    ],
  };
  const itemSummaryText = 'M-20261227-0026 传动轴、P-20261227-0002 零件清洗机';
  const salesOrderWithSummary = {
    id: 'so1',
    orderNo: 'XS-20261201-0001',
    orderDate: '2026-12-01',
    status: 'ordered',
    warehouseId: 'w1',
    latestDeliveryDate: null,
    contactName: null,
    contactPhone: null,
    customer: { id: 'c1', code: 'CU1', name: 'Sample Customer' },
    itemSummary: [
      { code: 'M-20261227-0026', name: '传动轴', spec: null, unitCode: 'PCS' },
      { code: 'P-20261227-0002', name: '零件清洗机', spec: null, unitCode: 'PCS' },
    ],
    lines: [{
      id: 'sl1',
      itemId: 'i1',
      qty: 10,
      receivedQty: 0,
      shippedQty: 0,
      remainingQty: 10,
      deliveryDate: null,
      item: { id: 'i1', code: 'M001', name: 'Sample Sheet Metal', spec: '1.5mm', unitCode: 'KG' },
    }],
  };

  async function openSalesPicker(): Promise<void> {
    const user = userEvent.setup();
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'sales-orders/shippable')
        return pageOf([salesOrderWithSummary]);
      return lookups(call);
    };
    await renderAt('/outbound-orders/new', pickKeeper);
    await screen.findByRole('heading', { name: 'New outbound order' }, WAIT);
    await user.click(await screen.findByRole('combobox', { name: 'Type' }, WAIT));
    await user.click(
      await screen.findByRole('option', { name: enUS.stockDocs.reasons.sales_issue }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Select a sales order' }, WAIT),
    );
  }

  it('弹窗内容列可收缩，重开保留数据后仍是同一栅格宽度约束', async () => {
    await openSalesPicker();
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(dialog).toHaveClass('grid-cols-1');
    expect(dialog.className).toContain('*:min-w-0');
    expect(await screen.findByText(itemSummaryText, {}, WAIT)).toHaveClass(
      'break-words',
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    await user.click(
      await screen.findByRole('button', { name: 'Select a sales order' }, WAIT),
    );
    const reopened = await screen.findByRole('dialog', {}, WAIT);
    expect(reopened).toHaveClass('grid-cols-1');
    expect(reopened.className).toContain('*:min-w-0');
    expect(
      await within(reopened).findByText(itemSummaryText, {}, WAIT),
    ).toHaveClass('break-words');
  });

  it('手机卡片把物料摘要放在带标签的可换行字段里', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    await openSalesPicker();
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const list = await within(dialog).findByRole('list', {}, WAIT);
    const card = list.querySelector('li')!;
    expect(
      within(card).getByText(enUS.stockDocs.columns.itemSummary),
    ).toBeVisible();
    const summary = within(card).getByText(itemSummaryText);
    expect(summary.closest('dd')).toHaveClass('min-w-0', 'break-words');
    expect(summary.closest('span.shrink-0')).toBeNull();
  });
});

describe('D-301 退货入库单的往来单位标签按原因判侧', () => {
  const inboundWithPartner = (
    reason: string,
    partner: { id: string; code: string; name: string },
  ) => doc({
    reason,
    partner,
    partnerId: partner.id,
    sourceType: reason === 'sales_return' ? 'sales_order' : 'purchase_order',
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('桌面：销售退货入库单把客户标为 Customer，采购入库仍标 Supplier', async () => {
    const customer = { id: 'c1', code: 'CU001', name: 'Sample Customer' };
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs/d1'
        ? inboundWithPartner('sales_return', customer)
        : lookups(call);
    await renderAt('/inbound-orders/d1', keeper);
    const customerValue = await screen.findByText('Sample Customer', {}, WAIT);
    const customerField = customerValue.closest('div') as HTMLElement;
    expect(within(customerField).getByText(enUS.partners.kind.customer)).toBeVisible();
    expect(
      within(customerField).queryByText(enUS.partners.kind.supplier),
    ).not.toBeInTheDocument();

    const supplier = { id: 's1', code: 'SU001', name: 'Sample Supplier' };
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs/d1'
        ? inboundWithPartner('purchase_receipt', supplier)
        : lookups(call);
    await renderAt('/inbound-orders/d1', keeper);
    const supplierValue = await screen.findByText('Sample Supplier', {}, WAIT);
    const supplierField = supplierValue.closest('div') as HTMLElement;
    expect(within(supplierField).getByText(enUS.partners.kind.supplier)).toBeVisible();
  });

  it('手机 375：销售退货入库单详情同样标 Customer 不标 Supplier', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const customer = { id: 'c1', code: 'CU001', name: 'Sample Customer' };
    answer = (call) =>
      call.method === 'GET' && call.path === 'stock-docs/d1'
        ? inboundWithPartner('sales_return', customer)
        : lookups(call);
    await renderAt('/inbound-orders/d1', keeper);
    const customerValue = await screen.findByText('Sample Customer', {}, WAIT);
    const customerField = customerValue.closest('div') as HTMLElement;
    expect(within(customerField).getByText(enUS.partners.kind.customer)).toBeVisible();
    expect(
      within(customerField).queryByText(enUS.partners.kind.supplier),
    ).not.toBeInTheDocument();
  });
});
