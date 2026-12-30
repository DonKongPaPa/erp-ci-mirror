import { apiClientToken } from '@nocobase/app-client';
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
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { Dashboard } from '../../client/pages/home/dashboard.js';
import packageMetadata from '../../package.json' with { type: 'json' };

const T = 15_000;
const WAIT = { timeout: T };

const basePermissions = (includesStock: boolean) =>
  ({
    unrestricted: false,
    permissions: [
      ...(includesStock
        ? [{ resource: { type: 'page', id: 'stock' }, actions: ['access'] }]
        : []),
      { resource: { type: 'page', id: 'salesReturns' }, actions: ['access'] },
    ],
  }) as AuthorizationSnapshot;

let currentSnapshot: AuthorizationSnapshot = basePermissions(false);

const calls: ApiCall[] = [];

function fetchAnswers(call: ApiCall) {
  calls.push(call);
  if (call.path === 'authorization/permissions')
    return { data: currentSnapshot };
  if (call.path === 'approvals/tasks') return { data: [] };
  if (call.path === 'approvals/mine') return { data: [] };
  return new Response(null, { status: 404 });
}

function registerAuthorization(app: {
  container: { singleton: (...args: unknown[]) => unknown };
}) {
  app.container.singleton(
    authorizationClientToken,
    (resolver: { resolve: (token: unknown) => unknown }) =>
      new AuthorizationClient(resolver.resolve(apiClientToken) as never),
  );
}

async function renderDashboard(roleKey: string) {
  calls.length = 0;
  return renderWithApp(<Dashboard roleKey={roleKey} />, {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
    fetch: answerApi(fetchAnswers),
    services: registerAuthorization,
  });
}

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
});

describe('R-153 sales returns entry on the home dashboard', () => {
  it.each([
    {
      roleKey: 'sales',
      gridTestId: 'quick-access-grid',
      stock: false,
      label: enUS.dashboard.quick.salesReturns,
    },
    {
      roleKey: 'warehouse',
      gridTestId: 'inventory-shortcuts-grid',
      stock: true,
      label: enUS.navigation.salesReturns,
    },
  ])(
    'shows the sales returns tile to $roleKey without opening a sidebar group',
    async ({ roleKey, gridTestId, stock, label }) => {
      currentSnapshot = basePermissions(stock);
      await renderDashboard(roleKey);
      const grid = await screen.findByTestId(gridTestId, {}, WAIT);
      const tile = await within(grid).findByRole(
        'link',
        { name: label },
        WAIT,
      );
      expect(tile).toHaveAttribute('href', '/sales-returns');
    },
  );
});
