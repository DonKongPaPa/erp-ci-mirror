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
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ItemDetailPage from '../../client/pages/items/detail.js';
import ItemsPage from '../../client/pages/items/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R019-07 打印标签弹窗：从物料详情打开，选模板、填份数（1–200）与可选数量，
 * 「预览并打印」进打印视图；一张模板都没有时给出建模板引导。
 * 真实 hook 与路由容器，只把 HTTP 换成夹具；数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.items;
const LP = enUS.labelPrint;
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};
const notFound = () => new Response(null, { status: 404 });
const page = (...items: Record<string, unknown>[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const ITEM = {
  id: 'i1',
  code: 'M2611270001',
  name: 'Sample brass sheet',
  spec: 'Sample 2.0mm',
  itemType: 'material',
  categoryCode: 'C1',
  unitCode: 'KG',
  status: 'active',
  legacyCode: null,
  englishName: null,
  stockMin: null,
  stockMax: null,
  barcode: null,
  brand: null,
  manufacturerModel: null,
  auxUnitCode: null,
  unitRatio: null,
  purchaseLeadDays: null,
  note: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const TEMPLATE = {
  id: 't1',
  name: 'Material 100 × 50',
  widthMm: 100,
  heightMm: 50,
  fields: ['itemCode', 'itemName', 'quantity'],
  fontSize: 'medium',
  isDefault: true,
  createdAt: '2026-12-13T00:00:00.000Z',
  updatedAt: '2026-12-13T00:00:00.000Z',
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

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{`${location.pathname}${location.search}`}</span>;
}

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/items' element={<ItemsPage />}>
          <Route path=':itemId' element={<ItemDetailPage />} />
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

async function openDialog(grants: AuthorizationSnapshot) {
  const user = userEvent.setup();
  await renderAt('/items/i1', grants);
  expect((await screen.findAllByText(ITEM.name, {}, WAIT)).length).toBeGreaterThan(0);
  await user.click(await screen.findByRole('tab', { name: L.tabs.printLabel }, WAIT));
  await user.click(await screen.findByRole('button', { name: L.printLabel.button }, WAIT));
  const dialog = await screen.findByRole('dialog', {}, WAIT);
  return { user, dialog };
}

const locationOf = (): string => screen.getByTestId('location').textContent ?? '';

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET items/i1': () => ITEM,
    'GET units': () => page({ code: 'KG', name: 'Kilogram' }),
    'GET item-categories': () => page({ id: 'c1', code: 'C1', name: 'Metal' }),
    'GET label-templates': () => ({ items: [TEMPLATE] }),
  };
});

describe('R019-07 打印标签弹窗', () => {
  it('选模板、填份数与数量后进打印视图，且不写库', async () => {
    const { user, dialog } = await openDialog(admin);
    // 预览按默认模板渲染物料编号，证明模板与预览都到了。
    expect(await within(dialog).findByText(ITEM.code, {}, WAIT)).toBeVisible();
    expect(await within(dialog).findByText(LP.note, {}, WAIT)).toBeVisible();

    const copies = within(dialog).getByRole('spinbutton', { name: LP.copies });
    await user.clear(copies);
    await user.type(copies, '2');
    const quantity = await within(dialog).findByRole(
      'textbox',
      { name: LP.quantity },
      WAIT,
    );
    await user.type(quantity, '25');

    await user.click(within(dialog).getByRole('button', { name: LP.previewAndPrint }));
    await waitFor(() => expect(locationOf()).toContain('/label-print/i1'), WAIT);
    const search = new URLSearchParams(locationOf().split('?')[1] ?? '');
    expect(search.get('templateId')).toBe('t1');
    expect(search.get('copies')).toBe('2');
    expect(search.get('quantity')).toBe('25');
    // 打印本身不写库：没有 POST / PATCH / DELETE。
    expect(
      api.mock.calls
        .map(([call]) => call)
        .filter((call) => ['POST', 'PATCH', 'DELETE'].includes(call.method)),
    ).toHaveLength(0);
  });

  it('模板下拉显示模板名称而不是 id，多模板时能按名称切', async () => {
    const second = {
      ...TEMPLATE,
      id: 't2',
      name: 'Backup 60 × 40',
      isDefault: false,
    };
    handlers = {
      ...handlers,
      'GET label-templates': () => ({ items: [TEMPLATE, second] }),
    };
    const { user, dialog } = await openDialog(admin);
    const trigger = await within(dialog).findByRole(
      'combobox',
      { name: LP.selectTemplate },
      WAIT,
    );
    // 默认模板选中时，触发器上要能读到名称；不是 UUID。
    expect(trigger).toHaveTextContent(TEMPLATE.name);
    expect(trigger).not.toHaveTextContent(TEMPLATE.id);

    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: second.name }, WAIT));
    await waitFor(
      () => expect(trigger).toHaveTextContent(second.name),
      WAIT,
    );
  });

  it('一张模板都没有时给出建模板引导', async () => {
    handlers = { ...handlers, 'GET label-templates': () => ({ items: [] }) };
    const { dialog } = await openDialog(admin);
    expect(await within(dialog).findByText(LP.empty, {}, WAIT)).toBeVisible();
    const link = await within(dialog).findByRole('button', { name: LP.goToTemplates }, WAIT);
    expect(link).toHaveAttribute('href', '/settings/label-templates');
    expect(within(dialog).queryByRole('button', { name: LP.previewAndPrint })).toBeNull();
  });

  it('没有模板页权限的人只看到「联系管理员」，没有建模板入口', async () => {
    handlers = { ...handlers, 'GET label-templates': () => ({ items: [] }) };
    const { dialog } = await openDialog(viewer);
    expect(await within(dialog).findByText(LP.empty, {}, WAIT)).toBeVisible();
    expect(await within(dialog).findByText(LP.askAdmin, {}, WAIT)).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: LP.goToTemplates })).toBeNull();
  });

  it('份数越界时提示，不进打印视图', async () => {
    const { user, dialog } = await openDialog(admin);
    const copies = await within(dialog).findByRole(
      'spinbutton',
      { name: LP.copies },
      WAIT,
    );
    await user.clear(copies);
    await user.type(copies, '0');
    await user.click(within(dialog).getByRole('button', { name: LP.previewAndPrint }));
    expect(await within(dialog).findByText(LP.copiesInvalid, {}, WAIT)).toBeVisible();
    expect(locationOf()).toContain('/items/i1');
    expect(locationOf()).not.toContain('/label-print');
  });
});
