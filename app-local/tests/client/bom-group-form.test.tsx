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
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import BomsPage from '../../client/pages/boms/index.js';
import BomNewPage from '../../client/pages/boms/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/** RS-ITM-024：BOM 表单能选 bom_group 字典，并把分组码写进提交体。 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.boms;
const NOW = '2026-12-02T08:00:00.000Z';
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const page = (...items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });
const notFound = () => new Response(null, { status: 404 });
const PRODUCT = { id: 'p1', code: 'P001', name: 'Sample Product', spec: null, unitCode: 'PCS', status: 'active' };
const STEEL = { id: 'i1', code: 'M001', name: 'Sample Steel', spec: null, unitCode: 'KG', status: 'active' };
const GROUP = {
  id: 'g1', dictType: 'bom_group', code: 'G1', name: '钣金组', rate: null,
  startDate: null, endDate: null, description: null, isDefault: false,
  sort: 0, status: 'active', createdAt: NOW, updatedAt: NOW,
};
const created = {
  id: 'b9', docNo: 'BOM-20261202-0001', version: 'A',
  product: PRODUCT, isDefault: false, effectiveFrom: '2026-01-01', effectiveTo: null,
  dailyOutput: null, status: 'active', groupCode: 'G1', remark: '',
  createdAt: NOW, updatedAt: NOW, lines: [], operations: [], files: [],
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

async function renderNew(grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/boms' element={<BomsPage />}>
          <Route path='new' element={<BomNewPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/boms/new',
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items': () => page(PRODUCT, STEEL),
    'GET boms': () => page(),
    'GET operations': () => page(),
    'GET work-centers': () => page(),
    'GET biz-dict/entries': () => page(GROUP),
  };
});

describe('RS-ITM-024 BOM 表单分组', () => {
  it('能从 bom_group 字典选分组，提交体带上 groupCode', async () => {
    const user = userEvent.setup();
    const stored: { created?: Record<string, unknown> } = {};
    handlers = {
      ...handlers,
      'POST boms': (call) => {
        stored.created = call.json as Record<string, unknown>;
        return created;
      },
    };
    await renderNew(admin);
    await screen.findByRole('textbox', { name: L.fields.version }, WAIT);

    const combo = await screen.findByRole('combobox', { name: L.fields.group }, WAIT);
    await user.click(combo);
    await user.click(await screen.findByRole('option', { name: 'G1 钣金组' }, WAIT));

    await user.click(await screen.findByRole('combobox', { name: L.fields.product }, WAIT));
    await user.click(await screen.findByRole('option', { name: 'P001 Sample Product' }, WAIT));
    await user.type(await screen.findByRole('textbox', { name: L.fields.version }, WAIT), 'A');
    const from = await screen.findByLabelText(L.fields.effectiveFrom, {}, WAIT);
    fireEvent.change(from, { target: { value: '2026-01-01' } });
    await user.click(await screen.findByRole('button', { name: L.actions.addLine }, WAIT));
    await user.click(
      await screen.findByRole('combobox', {
        name: L.fields.itemInLine.replace('{{row}}', '1'),
      }, WAIT),
    );
    await user.click(
      await screen.findByRole('option', { name: 'M001 Sample Steel' }, WAIT),
    );
    await user.type(
      await screen.findByRole('textbox', {
        name: L.fields.qtyInLine.replace('{{row}}', '1'),
      }, WAIT),
      '2',
    );
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));

    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created?.groupCode).toBe('G1');
  });

  it('没有字典读动作时不拉字典条目，分组框仍可见', async () => {
    permissions = {
      unrestricted: false,
      permissions: [{ resource: { type: 'composite', id: 'boms' }, actions: ['create'] }],
    };
    await renderNew(permissions);
    await screen.findByRole('textbox', { name: L.fields.version }, WAIT);
    expect(screen.getByRole('combobox', { name: L.fields.group })).toBeVisible();
    expect(
      api.mock.calls
        .map(([call]) => call)
        .filter((call) => call.path === 'biz-dict/entries'),
    ).toHaveLength(0);
  });
});
