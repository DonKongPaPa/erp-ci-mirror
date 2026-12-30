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
import { type ReactElement } from 'react';
import { Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PurchaseOrderNewPage from '../../client/pages/purchase-orders/new.js';
import SalesOrderNewPage from '../../client/pages/sales-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-120 第一片：表单上的「还差 N 项才能下单」完整性提示。它来自 validateOrderForSubmit，
 * 点击其中一项聚焦对应字段，不挡保存草稿。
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

describe.each(KINDS)('$kind 表单的「还差 N 项才能下单」', (kind) => {
  it('空表单显示还差 2 项；点其中一项聚焦对应字段（往来单位、明细）', async () => {
    const user = userEvent.setup();
    await renderAt(
      `${kind.path}/new`,
      writer(
        kind.kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
        kind.kind === 'purchase' ? 'suppliers' : 'customers',
      ),
    );
    expect(
      await screen.findByText(
        enUS.orderDocs.readiness.missing.replace('{{count}}', '2'),
        {},
        WAIT,
      ),
    ).toBeVisible();

    const partnerItem = await screen.findByRole(
      'button',
      {
        name: enUS.orderDocs.readiness.itemLabel
          .replace('{{field}}', kind.partnerLabel)
          .replace('{{message}}', kind.partnerRequired),
      },
      WAIT,
    );
    await user.click(partnerItem);
    await waitFor(
      () => {
        expect(
          screen.getByRole('button', { name: kind.partnerLabel }),
        ).toHaveFocus();
      },
      WAIT,
    );

    const linesItem = await screen.findByRole(
      'button',
      {
        name: enUS.orderDocs.readiness.itemLabel
          .replace('{{field}}', enUS.orderDocs.fields.lines)
          .replace('{{message}}', enUS.orderDocs.errors.linesRequired),
      },
      WAIT,
    );
    await user.click(linesItem);
    await waitFor(
      () => {
        expect(
          screen.getByRole('button', { name: enUS.orderDocs.actions.addLine }),
        ).toHaveFocus();
      },
      WAIT,
    );
  });
});
