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
import { fireEvent, screen, waitFor } from '@testing-library/react';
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
    'GET suppliers/options': () => page(PARTNER),
    'GET customers/options': () => page(PARTNER),
    'GET warehouses': () => page(WAREHOUSE),
  };
});

describe.each(KINDS)('$kind 整页表单失焦校验', (kind) => {
  it('明细行备注非法失焦就出红字；再提交全量错误照旧出齐且不发请求', async () => {
    const user = userEvent.setup();
    await renderAt(
      `${kind.path}/new`,
      writer(
        kind.kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
        kind.kind === 'purchase' ? 'suppliers' : 'customers',
      ),
    );
    await user.click(await screen.findByRole('button', { name: 'Add line' }, WAIT));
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

    // 提交：全量校验照旧，没碰过的字段也一起标出。
    await user.click(
      await screen.findByRole('button', { name: 'Save draft' }, WAIT),
    );
    expect(await screen.findByText(kind.partnerRequired, {}, WAIT)).toBeVisible();
    expect(
      await screen.findByText(enUS.orderDocs.errors.itemRequired, {}, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByText(enUS.orderDocs.errors.qtyRequired, {}, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByText(enUS.orderDocs.errors.noteTooLong, {}, WAIT),
    ).toBeVisible();
    await waitFor(() => expect(calls('POST', kind.api)).toHaveLength(0), WAIT);
  });
});
