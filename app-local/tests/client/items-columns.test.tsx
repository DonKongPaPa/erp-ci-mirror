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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ItemsPage from '../../client/pages/items/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-ITM-005：物品列表的列配置公共件。偏好存在 userPreferences 的 `items.columns`，
 * 只记隐藏列 id；刷新后仍保持；手机上收进筛选面板。
 */
const T = 15_000;
const WAIT = { timeout: T };
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };

// useUserPreference 只在已登录会话下工作；这里给一个编造的登录人。
vi.mock('@nocobase/app-plugin-authentication/client', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@nocobase/app-plugin-authentication/client')
    >();
  return {
    ...actual,
    useAuthentication: () => ({
      client: {},
      session: { user: { id: 'u-columns' }, session: { id: 's-columns' } },
      isPending: false,
      refresh: vi.fn(),
      preparation: 'ready',
      retryPreparation: vi.fn(),
    }),
  };
});

const item = {
  id: 'i1',
  code: 'M2611270001',
  name: 'Sample item',
  spec: 'Sample spec',
  itemType: 'material',
  categoryCode: null,
  unitCode: 'PCS',
  status: 'active',
  legacyCode: null,
  note: null,
  description: null,
  imageFileIds: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const unit = {
  code: 'PCS', name: 'Piece', decimals: 0, status: 'active',
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
};
const page = (...items: Record<string, unknown>[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

let stored: Record<string, unknown> = {};
let permissions: AuthorizationSnapshot;
const getSession = vi.fn(async () => ({ data: null }));

function renderItems(): Promise<unknown> {
  permissions = manager;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/items' element={<ItemsPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/items',
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi((call: ApiCall) => {
        if (call.path === 'authorization/permissions') return { data: permissions };
        if (call.path === 'users/me/preferences') return { data: { ...stored } };
        if (call.path.startsWith('users/me/preferences/')) {
          if (call.method === 'PUT' && call.json && typeof call.json === 'object') {
            stored['items.columns'] = (call.json as { value: unknown }).value;
          }
          return {};
        }
        if (call.path === 'items' && call.method === 'GET') return page(item);
        if (call.path === 'units' && call.method === 'GET') return page(unit);
        if (call.path === 'item-categories' && call.method === 'GET') return page();
        return new Response(null, { status: 404 });
      }),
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

/** jsdom 没有布局：用查询串回答断点。 */
function viewport(width: number): void {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

beforeEach(() => {
  stored = {};
  getSession.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('RS-ITM-005 列配置', () => {
  it('勾选隐藏列后表格只显示所选列，偏好写入并在刷新后保持', async () => {
    viewport(1024);
    const user = userEvent.setup();
    await renderItems();
    await screen.findByText('M2611270001', {}, WAIT);
    expect(screen.getByRole('columnheader', { name: 'Specification' })).toBeVisible();

    const button = await screen.findByRole('button', { name: 'Field settings' }, WAIT);
    await user.click(button);
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Specification' }, WAIT));

    await waitFor(() => {
      expect(screen.queryByRole('columnheader', { name: 'Specification' })).toBeNull();
    }, WAIT);
    await waitFor(() => {
      expect(stored['items.columns']).toEqual(['spec']);
    }, WAIT);

    // 刷新：用同样的偏好重新渲染，隐藏列仍然不见了。
    vi.clearAllTimers();
    await renderItems();
    await screen.findByText('M2611270001', {}, WAIT);
    expect(screen.queryByRole('columnheader', { name: 'Specification' })).toBeNull();
  });

  it('手机上字段配置收进筛选面板', async () => {
    viewport(375);
    const user = userEvent.setup();
    await renderItems();
    await screen.findByText('M2611270001', {}, WAIT);
    // 手机首屏工具栏里没有字段配置：先展开筛选面板。
    expect(screen.queryByRole('button', { name: 'Field settings' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    const button = await screen.findByRole('button', { name: 'Field settings' }, WAIT);
    const panel = document.querySelector('[data-slot="data-table-filter-panel"]');
    expect(panel, '字段配置必须在筛选面板里').not.toBeNull();
    expect(within(panel as HTMLElement).getByRole('button', { name: 'Field settings' }))
      .toBe(button!);
  });
});
