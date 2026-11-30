import { resolveAppClientContributions } from '@nocobase/app-client/plugins';
import { renderWithApp } from '@nocobase/app-testing/client';
import { screen } from '@testing-library/react';
import { createElement } from 'react';
import { expect, it } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import applicationRoutes from '../../client/routes.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-096 第五片之二复核：旧 /partners 地址必须落到显式的 NotFound 页，
 * 不能被框架的通配路由重定向到首页（那会让「404」测试假绿）。
 */
it('the retired /partners path renders the not-found page instead of redirecting home', async () => {
  const routes = resolveAppClientContributions([
    {
      packageName: packageMetadata.name,
      routes: applicationRoutes,
      source: 'application',
    },
  ]).routes;
  const flatten = (items: readonly unknown[]): any[] =>
    items.flatMap((item: any) => [item, ...flatten(item.children ?? [])]);
  const route = flatten(routes).find((item) => item.path === '/partners');
  expect(route, '旧路径应当有一条显式路由，而不是交给通配重定向').toBeDefined();
  expect(route.componentLoader).toBeTypeOf('function');

  const module = await route.componentLoader();
  await renderWithApp(createElement(module.default), {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
  });
  expect(
    await screen.findByText(/This record does not exist/, {}, { timeout: 15_000 }),
  ).toBeVisible();
});
