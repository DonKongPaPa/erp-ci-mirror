import { apiClientToken } from '@nocobase/app-client';
import { authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import StocktakingNewPage from '../../client/pages/stocktaking/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-INV-020：盘点单新建页的「字段配置」。勾选只影响这张表的显示列；
 * 隐藏列 id 存在当前登录人的偏好里（键 `stocktaking.columns`，只记隐藏的列），
 * 刷新后（重新挂载并读回偏好）配置仍在。偏好走框架端点 users/me/preferences。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.stocktaking;

const unrestricted: AuthorizationSnapshot = { unrestricted: true, permissions: [] };

const session = vi.hoisted(() => ({ userId: 'u-columns' }));
vi.mock('@nocobase/app-plugin-authentication/client', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@nocobase/app-plugin-authentication/client')
    >();
  return {
    ...actual,
    useAuthentication: () => ({
      client: {},
      session: {
        user: { id: session.userId },
        session: { id: 's-columns' },
      },
      isPending: false,
      refresh: vi.fn(),
      preparation: 'ready',
      retryPreparation: vi.fn(),
    }),
  };
});

const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Sample Main Warehouse', status: 'active' };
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
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

/** 服务端保存的偏好：GET 回读它，PUT 覆盖它，模拟刷新后仍在。 */
let storedValues: Record<string, unknown>;
const calls: ApiCall[] = [];

async function renderNewStocktaking() {
  calls.length = 0;
  return renderWithApp(
    <Routes>
      <Route path='/stocktakings/new' element={<StocktakingNewPage />} />
    </Routes>,
    {
      route: '/stocktakings/new',
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi((call: ApiCall) => {
        calls.push(call);
        if (call.path === 'authorization/permissions') return { data: unrestricted };
        if (call.path === 'users/me/preferences') {
          return { data: { ...storedValues } };
        }
        if (call.path.startsWith('users/me/preferences/')) {
          if (call.method === 'PUT' && call.json && typeof call.json === 'object') {
            const key = call.path.slice('users/me/preferences/'.length);
            storedValues[key] = (call.json as { value: unknown }).value;
          }
          return {};
        }
        if (call.path === 'items') return page(ITEM);
        if (call.path === 'warehouses') return page(WAREHOUSE);
        if (call.path === 'person-options') return page();
        if (call.path === 'stock/balances') return page();
        return new Response(null, { status: 404 });
      }),
      services: (app) => {
        app.container.instance(authenticationClientToken, {});
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const puts = () =>
  calls.filter(
    (call) => call.method === 'PUT' && call.path === 'users/me/preferences/stocktaking.columns',
  );

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  storedValues = {};
});

describe('RS-INV-020 盘点单字段配置', () => {
  it('新建页出现「字段配置」；取消勾选规格列后表格只剩所选列，勾回则恢复', async () => {
    const user = userEvent.setup();
    await renderNewStocktaking();
    await screen.findByRole('heading', { name: L.newTitle }, WAIT);

    // 默认四列可配置列全部显示。
    for (const name of ['Spec', 'Category', 'Barcode', 'System quantity']) {
      expect(
        screen.getByRole('columnheader', { name }),
        `${name} 默认应该显示`,
      ).toBeVisible();
    }

    await user.click(
      await screen.findByRole('button', { name: 'Field settings' }, WAIT),
    );
    const specCheckbox = await screen.findByRole(
      'menuitemcheckbox',
      { name: 'Spec' },
      WAIT,
    );
    expect(specCheckbox).toBeChecked();
    await user.click(specCheckbox);

    // 取消勾选后：规格整列消失，其余可配置列与固定列还在。
    await waitFor(
      () =>
        expect(
          screen.queryByRole('columnheader', { name: 'Spec' }),
        ).not.toBeInTheDocument(),
      WAIT,
    );
    for (const name of ['Category', 'Barcode', 'System quantity']) {
      expect(screen.getByRole('columnheader', { name })).toBeVisible();
    }
    expect(screen.getByRole('columnheader', { name: 'Item' })).toBeVisible();

    // 隐藏列 id 写进了偏好端点（键 stocktaking.columns，只记隐藏的）。
    await waitFor(() => expect(puts()).toHaveLength(1), WAIT);
    expect(puts()[0]?.json).toMatchObject({ value: ['spec'] });

    // 关掉菜单再勾回：列回来，偏好清成空数组。
    await userEvent.keyboard('{Escape}');
    await user.click(
      await screen.findByRole('button', { name: 'Field settings' }, WAIT),
    );
    await user.click(
      await screen.findByRole('menuitemcheckbox', { name: 'Spec' }, WAIT),
    );
    expect(
      await screen.findByRole('columnheader', { name: 'Spec' }, WAIT),
    ).toBeVisible();
    await waitFor(() => expect(puts()).toHaveLength(2), WAIT);
    expect(puts()[1]?.json).toMatchObject({ value: [] });
  });

  it('刷新后配置仍在：偏好里存了隐藏列，重挂的表格不显示那列', async () => {
    storedValues = { 'stocktaking.columns': ['spec', 'barcode'] };

    await renderNewStocktaking();
    await screen.findByRole('heading', { name: L.newTitle }, WAIT);

    await waitFor(
      () =>
        expect(
          screen.queryByRole('columnheader', { name: 'Spec' }),
        ).not.toBeInTheDocument(),
      WAIT,
    );
    expect(
      screen.queryByRole('columnheader', { name: 'Barcode' }),
    ).not.toBeInTheDocument();
    for (const name of ['Item', 'Category', 'System quantity', 'Counted quantity']) {
      expect(
        screen.getByRole('columnheader', { name }),
        `${name} 不该被藏掉`,
      ).toBeVisible();
    }
    // 没有新的交互就没有新的写。
    expect(puts()).toHaveLength(0);
  });

  it('偏好里存了不是字符串数组的内容时当作没配过，四列全显示', async () => {
    storedValues = { 'stocktaking.columns': 'spec' };

    await renderNewStocktaking();
    await screen.findByRole('heading', { name: L.newTitle }, WAIT);

    await waitFor(
      () =>
        expect(screen.getByRole('columnheader', { name: 'Spec' })).toBeVisible(),
      WAIT,
    );
    expect(screen.getByRole('columnheader', { name: 'Barcode' })).toBeVisible();
  });
});
