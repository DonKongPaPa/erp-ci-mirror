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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ItemDetailPage from '../../client/pages/items/detail.js';
import ItemsPage from '../../client/pages/items/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R019-06 物料「设为隐藏」的组件验收：行末设为隐藏 / 取消隐藏、已隐藏标记、
 * 三态筛选写进地址栏、详情徽标、只读账号看不到入口、三种视口下筛选标签可见。
 * 应用 hook 与路由容器保持真实，只把 HTTP 换成夹具。
 */
const T = 15_000;
const WAIT = { timeout: T };
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'items' }, actions: ['view'] },
  ],
};

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'i1',
    code: 'M2611270001',
    name: 'Sample brass sheet',
    spec: 'Sample 2.0mm',
    itemType: 'material',
    categoryCode: 'RAW',
    unitCode: 'KG',
    status: 'active',
    legacyCode: null,
    note: null,
    hidden: false,
    description: null,
    imageFileIds: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

const page = (...items: Record<string, unknown>[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const unit = {
  code: 'KG',
  name: 'Sample kilogram',
  decimals: 2,
  status: 'active',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const category = {
  id: 'c1',
  code: 'RAW',
  name: 'Sample raw material',
  parentId: null,
  status: 'active',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
const notFound = () => new Response(null, { status: 404 });

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname + location.search}</span>;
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

const gets = (path: string) =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === 'GET' && call.path === path);
const patches = () =>
  api.mock.calls.map(([call]) => call).filter((call) => call.method === 'PATCH');

/** 两本字典：三个标签都会取，各一页最多 100 条。 */
const dictionaries = (call: ApiCall): unknown => {
  if (call.method === 'GET' && call.path === 'units')
    return page(unit);
  if (call.method === 'GET' && call.path === 'item-categories')
    return page(category);
  return notFound();
};

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = dictionaries;
});

afterEach(() => vi.unstubAllGlobals());

/** jsdom 没有布局：按查询串回答断点，桌面认 min-width，手机认 max-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

async function openRowMenu(name = 'Sample brass sheet'): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole('button', { name: `Actions for ${name}` }, WAIT),
  );
  return await screen.findByRole('menu', {}, WAIT);
}

describe('R019-06 物料设为隐藏', () => {
  it('验收1：默认列表行末有设为隐藏；点了以后 PATCH 并发请求，该行从默认列表消失', async () => {
    let hidden = false;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'items') {
        const wantsHidden = call.query?.hidden === 'true';
        if (wantsHidden) return hidden ? page(item({ hidden: true })) : page();
        return hidden ? page() : page(item({ hidden: false }));
      }
      if (call.method === 'PATCH' && call.path === 'items/i1') {
        hidden = Boolean((call.json as Record<string, unknown>).hidden);
        return item({ hidden });
      }
      return dictionaries(call);
    };
    await renderAt('/items', manager);
    await screen.findByText('Sample brass sheet', {}, WAIT);

    const menu = await openRowMenu();
    await userEvent.click(
      within(menu).getByRole('menuitem', { name: 'Set hidden' }),
    );

    await waitFor(
      () => expect(patches().map((call) => [call.path, call.json])).toEqual([
        ['items/i1', { hidden: true }],
      ]),
      WAIT,
    );
    await waitFor(
      () => expect(screen.queryByText('Sample brass sheet')).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('验收1：已隐藏筛选下带「Hidden」标记，菜单变取消隐藏；点了恢复', async () => {
    let hidden = true;
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'items') {
        const wantsHidden = call.query?.hidden === 'true';
        if (wantsHidden) return hidden ? page(item({ hidden: true })) : page();
        return hidden ? page() : page(item({ hidden: false }));
      }
      if (call.method === 'PATCH' && call.path === 'items/i1') {
        hidden = Boolean((call.json as Record<string, unknown>).hidden);
        return item({ hidden });
      }
      return dictionaries(call);
    };
    await renderAt('/items?hidden=true', manager);
    await screen.findByText('Sample brass sheet', {}, WAIT);
    // 隐藏标记在列表行里可见，不是只靠颜色。
    const nameCell = screen.getByText('Sample brass sheet').parentElement!;
    expect(within(nameCell).getByText('Hidden')).toBeVisible();
    expect(
      screen.getByRole('combobox', { name: 'Visibility' }),
    ).toHaveTextContent('Hidden');

    const menu = await openRowMenu();
    expect(
      // eslint-disable-next-line app-local/no-sync-query-after-action -- 菜单已 await 到稳定态，这里断言隐藏行没有「设为隐藏」入口
      within(menu).queryByRole('menuitem', { name: 'Set hidden' }),
    ).toBeNull();
    await userEvent.click(
      within(menu).getByRole('menuitem', { name: 'Unhide' }),
    );

    await waitFor(
      () => expect(patches().map((call) => [call.path, call.json])).toEqual([
        ['items/i1', { hidden: false }],
      ]),
      WAIT,
    );
    await waitFor(
      () => expect(screen.queryByText('Sample brass sheet')).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('验收2：筛选默认未隐藏，三种取值都写进地址栏并进请求', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'items'
        ? page(item())
        : dictionaries(call);
    const user = userEvent.setup();
    await renderAt('/items', manager);
    await screen.findByText('Sample brass sheet', {}, WAIT);

    // 不传 hidden 时默认只看未隐藏：请求里没有这个键，地址栏也没有。
    expect(gets('items')[0]?.query).not.toHaveProperty('hidden');
    expect(screen.getByTestId('location')).not.toHaveTextContent('hidden=');

    await user.click(screen.getByRole('button', { name: 'Filters' }));
    const filter = await screen.findByRole('combobox', { name: 'Visibility' }, WAIT);
    expect(filter).toHaveTextContent('Not hidden (default)');

    await user.click(filter);
    await user.click(await screen.findByRole('option', { name: 'Hidden' }, WAIT));
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('hidden=true'),
      WAIT,
    );
    await waitFor(
      () =>
        expect(
          gets('items').some((call) => call.query?.hidden === 'true'),
        ).toBe(true),
      WAIT,
    );

    await user.click(screen.getByRole('combobox', { name: 'Visibility' }));
    await user.click(await screen.findByRole('option', { name: 'All' }, WAIT));
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('hidden=all'),
      WAIT,
    );
    await waitFor(
      () =>
        expect(gets('items').some((call) => call.query?.hidden === 'all')).toBe(true),
      WAIT,
    );

    await user.click(screen.getByRole('combobox', { name: 'Visibility' }));
    await user.click(
      await screen.findByRole('option', { name: 'Not hidden (default)' }, WAIT),
    );
    await waitFor(
      () => expect(screen.getByTestId('location')).not.toHaveTextContent('hidden='),
      WAIT,
    );
    await waitFor(
      () => expect(gets('items').at(-1)?.query).not.toHaveProperty('hidden'),
      WAIT,
    );
  });

  it('验收4 / R019-07：只持 items.view 的账号只有「Print label」，没有维护操作', async () => {
    const user = userEvent.setup();
    answer = (call) =>
      call.method === 'GET' && call.path === 'items'
        ? page(item({ hidden: true }))
        : dictionaries(call);
    await renderAt('/items', viewer);
    expect(await screen.findByText('Sample brass sheet', {}, WAIT)).toBeVisible();
    // R019-07 使行末入口对能查看物料的人出现：只有打印，维护项一个都没有。
    const trigger = await screen.findByRole(
      'button',
      { name: 'Actions for Sample brass sheet' },
      WAIT,
    );
    await user.click(trigger);
    const menu = await screen.findByRole('menu', {}, WAIT);
    expect(within(menu).getByRole('menuitem', { name: 'Print label' })).toBeVisible();
    for (const name of ['Copy', 'Set hidden', 'Unhide', 'Set as service item']) {
      expect(within(menu).queryByRole('menuitem', { name })).toBeNull();
    }
  });

  it('验收6：详情页显示「Hidden」标记', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'items/i1')
        return item({ hidden: true });
      return dictionaries(call);
    };
    await renderAt('/items/i1', manager);
    const drawer = await screen.findByRole(
      'dialog',
      { name: /Sample brass sheet/ },
      WAIT,
    );
    expect(await within(drawer).findByText('Hidden', {}, WAIT)).toBeVisible();
  });

  it('验收2 版式：1440 / 1280 / 375 下筛选标签与已隐藏标记都可见', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'items'
        ? page(item({ hidden: true }))
        : dictionaries(call);
    for (const width of [1440, 1280, 375]) {
      viewport(width);
      const rendered = await renderAt('/items?hidden=true', manager);
      expect(
        await screen.findByRole('combobox', { name: 'Visibility' }, WAIT),
        `${width}px 下筛选标签可见`,
      ).toHaveTextContent('Hidden');
      const nameCell = (await screen.findByText('Sample brass sheet', {}, WAIT))
        .parentElement!;
      expect(
        within(nameCell).getByText('Hidden'),
        `${width}px 下已隐藏标记可见`,
      ).toBeVisible();
      rendered.unmount();
    }
  });
});
