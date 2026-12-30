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
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PurchaseOrderNewPage from '../../client/pages/purchase-orders/new.js';
import SalesOrderNewPage from '../../client/pages/sales-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 整页表单的失焦即校验：采购与销售订单共用 order-form-page，新建与编辑同一份组件。
 * 一条用例先让明细行备注非法并失焦看红字，再提交看全量错误照旧出齐、且不发请求。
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

const KINDS = [
  {
    kind: 'purchase',
    path: '/purchase-orders',
    api: 'purchase-orders',
    page: PurchaseOrderNewPage,
    partnerLabel: enUS.purchaseOrders.partnerLabel,
    partnerRequired: enUS.orderDocs.errors.partnerRequired.replace(
      '{{partner}}',
      enUS.purchaseOrders.partnerLabel,
    ),
  },
  {
    kind: 'sales',
    path: '/sales-orders',
    api: 'sales-orders',
    page: SalesOrderNewPage,
    partnerLabel: enUS.salesOrders.partnerLabel,
    partnerRequired: enUS.orderDocs.errors.partnerRequired.replace(
      '{{partner}}',
      enUS.salesOrders.partnerLabel,
    ),
  },
] as const;

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const writer = (resource: string, partners: string): AuthorizationSnapshot => ({
  unrestricted: false,
  permissions: [
    grant(resource, ['view', 'create', 'update']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant(partners, ['view']),
  ],
});

let permissions: AuthorizationSnapshot;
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
  return <span data-testid='location'>ok</span>;
}

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/purchase-orders' element={<Outlet />}>
          <Route path='new' element={<PurchaseOrderNewPage />} />
        </Route>
        <Route path='/sales-orders' element={<Outlet />}>
          <Route path='new' element={<SalesOrderNewPage />} />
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items': () => page(ITEM),
    'GET items/options': () =>
      page({ id: ITEM.id, code: ITEM.code, name: ITEM.name, spec: ITEM.spec, unit: 'KG' }),
    'GET suppliers/options': () => page(PARTNER),
    'GET customers/options': () => page(PARTNER),
    'GET warehouses': () => page(WAREHOUSE),
  };
});

/** 两步录入：点「添加明细」→ 在物料选择器里选一件 → 行才出现。 */
async function addItemLine(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
  const dialog = await screen.findByRole('dialog', {}, WAIT);
  await user.click(await within(dialog).findByText(ITEM.name, {}, WAIT));
  const pick = await within(dialog).findByRole(
    'button',
    { name: enUS.erp.partyPick.pick },
    WAIT,
  );
  await waitFor(() => expect(pick).toBeEnabled(), WAIT);
  await user.click(pick);
}

describe.each(KINDS)('$kind 整页表单失焦校验与草稿保存', (kind) => {
  it('明细行备注非法失焦就出红字；草稿仍挡超长备注，确实存不了的错不发请求', async () => {
    const user = userEvent.setup();
    await renderAt(
      `${kind.path}/new`,
      writer(
        kind.kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
        kind.kind === 'purchase' ? 'suppliers' : 'customers',
      ),
    );
    await addItemLine(user);
    const note = await screen.findByRole(
      'textbox',
      { name: 'Line note, line 1' },
      WAIT,
    );
    await user.click(note);
    fireEvent.change(note, { target: { value: 'x'.repeat(501) } });
    await user.tab();

    // 失焦：当前字段的红字当场出现。
    const tooLong = await screen.findByText(
      enUS.orderDocs.errors.noteTooLong,
      {},
      WAIT,
    );
    expect(tooLong).toBeVisible();

    // 保存草稿：备注超长是「存不了」的格式错，仍被拦下、不发请求；
    // 没填的往来单位 / 物料 / 数量不再一起报出来。
    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );
    expect(
      await screen.findByText(enUS.orderDocs.errors.noteTooLong, {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByText(kind.partnerRequired)).toBeNull();
    expect(screen.queryByText(enUS.orderDocs.errors.itemRequired)).toBeNull();
    expect(screen.queryByText(enUS.orderDocs.errors.qtyRequired)).toBeNull();
    await waitFor(() => expect(calls('POST', kind.api)).toHaveLength(0), WAIT);
  });

  it('失焦只按草稿口径校验：空往来单位 / 空物料 / 空数量失焦不报必填', async () => {
    const user = userEvent.setup();
    await renderAt(
      `${kind.path}/new`,
      writer(
        kind.kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
        kind.kind === 'purchase' ? 'suppliers' : 'customers',
      ),
    );
    await addItemLine(user);
    const qty = await screen.findByRole(
      'textbox',
      { name: 'Quantity, line 1' },
      WAIT,
    );
    await user.click(qty);
    await user.tab();
    expect(qty).not.toHaveFocus();
    await waitFor(() => {
      expect(screen.queryByText(kind.partnerRequired)).toBeNull();
      expect(screen.queryByText(enUS.orderDocs.errors.itemRequired)).toBeNull();
      expect(screen.queryByText(enUS.orderDocs.errors.qtyRequired)).toBeNull();
      expect(qty).not.toHaveAttribute('aria-invalid', 'true');
    }, WAIT);
  });

  it('空表单点保存草稿：发请求保存 0 行空草稿，不报必填错', async () => {
    const user = userEvent.setup();
    const stored: Record<string, unknown> = {};
    handlers = {
      ...handlers,
      [`POST ${kind.api}`]: (call) => {
        stored.body = call.json;
        return {
          id: 'o-empty',
          orderNo: 'CG-EMPTY-1',
          status: 'draft',
          orderDate: '2026-12-23',
          remark: '',
          submittedAt: null,
          createdAt: '2026-12-23T00:00:00.000Z',
          updatedAt: '2026-12-23T00:00:00.000Z',
          [kind.kind === 'purchase' ? 'supplierId' : 'customerId']: '',
          [kind.kind === 'purchase' ? 'supplier' : 'customer']: null,
          lines: [],
        };
      },
      [`GET ${kind.api}/o-empty`]: () => ({
        id: 'o-empty',
        orderNo: 'CG-EMPTY-1',
        status: 'draft',
        orderDate: '2026-12-23',
        remark: '',
        submittedAt: null,
        createdAt: '2026-12-23T00:00:00.000Z',
        updatedAt: '2026-12-23T00:00:00.000Z',
        [kind.kind === 'purchase' ? 'supplierId' : 'customerId']: '',
        [kind.kind === 'purchase' ? 'supplier' : 'customer']: null,
        lines: [],
      }),
    };
    const view = await renderAt(
      `${kind.path}/new`,
      writer(
        kind.kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
        kind.kind === 'purchase' ? 'suppliers' : 'customers',
      ),
    );
    if (kind.kind === 'sales') {
      await user.click(
        await screen.findByRole('checkbox', { name: 'Continue creating' }, WAIT),
      );
    }
    // 等表单渲染出来（页头按钮出现）。
    await screen.findByRole('button', { name: 'Save draft' }, WAIT);
    // 完整性提示照常显示，但不挡保存。
    expect(
      await screen.findByText('2 more item(s) needed before submitting', {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByText(kind.partnerRequired)).toBeNull();
    expect(screen.queryByText(enUS.orderDocs.errors.linesRequired)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(calls('POST', kind.api)).toHaveLength(1), WAIT);
    const body = stored.body as Record<string, unknown>;
    expect(body).not.toHaveProperty(
      kind.kind === 'purchase' ? 'supplierId' : 'customerId',
    );
    expect(body.lines).toEqual([]);
    expect(body.orderDate).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(view.toasts()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'success',
          title: kind.kind === 'purchase'
            ? 'Created purchase order "CG-EMPTY-1"'
            : 'Created sales order "CG-EMPTY-1"',
        }),
      ]),
    );
  });

  it('校验被拦：滚到第一个出错字段并聚焦、标 aria-invalid；改值后旧错清除', async () => {
    const scroll = vi.fn();
    const proto = HTMLElement.prototype as { scrollIntoView?: unknown };
    const previous = proto.scrollIntoView;
    proto.scrollIntoView = scroll;
    try {
      const user = userEvent.setup();
      await renderAt(
        `${kind.path}/new`,
        writer(
          kind.kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
          kind.kind === 'purchase' ? 'suppliers' : 'customers',
        ),
      );
      await addItemLine(user);
      const note = await screen.findByRole(
        'textbox',
        { name: 'Line note, line 1' },
        WAIT,
      );
      fireEvent.change(note, { target: { value: 'x'.repeat(501) } });
      await user.click(
        await screen.findByRole('button', { name: 'Save draft' }, WAIT),
      );
      const message = enUS.orderDocs.errors.noteTooLong;
      await screen.findByText(message, {}, WAIT);
      await waitFor(() => {
        expect(note).toHaveFocus();
        expect(note).toHaveAttribute('aria-invalid', 'true');
        const described = (note.getAttribute('aria-describedby') ?? '')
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

      fireEvent.change(note, { target: { value: 'ok' } });
      await waitFor(() => {
        expect(screen.queryByText(message)).not.toBeInTheDocument();
        expect(note).not.toHaveAttribute('aria-invalid', 'true');
      }, WAIT);
    } finally {
      if (previous === undefined) delete proto.scrollIntoView;
      else proto.scrollIntoView = previous;
    }
  });
});
