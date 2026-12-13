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
import { FavoriteReportsWidget } from '../../client/pages/home/widgets.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-HOM-010 口径③：首页「常用报表」的入口是原生链接（`<a href>`），
 * 补一句「按住 Ctrl 点选可在新窗口打开」的提示；没有常用报表时没有可点链接，不摆提示。
 */
const T = 15_000;
const WAIT = { timeout: T };

const FAVORITE = {
  key: 'sales_tracking',
  titleKey: 'reporting.titles.sales_tracking',
  category: 'sales',
};
const reader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [{
    resource: { type: 'composite', id: 'reports' },
    actions: ['view', 'run', 'export', 'favorite'],
  }],
};

let calls: ApiCall[];
let favorites: readonly typeof FAVORITE[];

function answer(call: ApiCall): unknown {
  calls.push(call);
  if (call.path === 'authorization/permissions') return { data: reader };
  if (call.path === 'reports/favorites' && call.method === 'GET') {
    return { items: favorites };
  }
  return new Response(null, { status: 404 });
}

function services(app: { container: { singleton: (...args: unknown[]) => unknown } }) {
  app.container.singleton(
    authorizationClientToken,
    (resolver: { resolve: (token: unknown) => unknown }) =>
      new AuthorizationClient(resolver.resolve(apiClientToken) as never),
  );
}

async function renderHome() {
  calls = [];
  return renderWithApp(<FavoriteReportsWidget roleKey='sales' />, {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
    fetch: answerApi(answer),
    services,
  });
}

beforeEach(() => {
  calls = [];
});

describe('home favorite reports ctrl-click hint (RS-HOM-010)', () => {
  it('shows the hint next to native report links', async () => {
    favorites = [FAVORITE];
    await renderHome();
    const list = await screen.findByTestId('favorite-reports-list', {}, WAIT);
    // 提示的前提是入口真的是链接；按钮没有新标签这个原生行为。
    expect(within(list).getByRole('link', { name: enUS.reporting.titles.sales_tracking }))
      .toHaveAttribute('href', '/reports?key=sales_tracking');
    expect(screen.getByTestId('favorite-reports-ctrl-hint'))
      .toHaveTextContent('Hold Ctrl (⌘) and click a report to open it in a new tab.');
  });

  it('does not show the hint when there is no report link', async () => {
    favorites = [];
    await renderHome();
    expect(
      await screen.findByText(enUS.dashboard.reports.empty, {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByTestId('favorite-reports-ctrl-hint')).not.toBeInTheDocument();
  });
});
