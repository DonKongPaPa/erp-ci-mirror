import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveAppClientContributions } from '@nocobase/app-client/plugins';
import { describe, expect, it } from 'vitest';

import { BUSINESS_GROUPS } from '../../client/lib/business-navigation.js';
import { PAGE_ICONS } from '../../client/lib/page-icons.js';
import applicationRoutes from '../../client/routes.js';

/**
 * 缺料查询的登记三处必须一致：路由（路径、页面授权、子页）、侧栏分组与图标映射、
 * 功能登记表（页面行与功能行）。变异任一处，本文件都要红。
 */
const appRoot = path.resolve(import.meta.dirname, '../..');
const routes = resolveAppClientContributions([
  {
    packageName: '@nocobase/app-template-default',
    source: 'application',
    routes: applicationRoutes,
  },
]).routes;
const flatten = (items: readonly any[]): any[] =>
  items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
const all = flatten(routes);
const page = all.find((route) => route.name === 'materialShortages');
const registry = JSON.parse(
  readFileSync(
    path.join(appRoot, '..', 'HANDOFF', 'tasks', 'feature-registry.json'),
    'utf8',
  ),
) as readonly {
  id: string;
  page?: string;
  route?: string;
  source: string;
}[];

describe('缺料查询的路由、导航与登记', () => {
  it('路由名、路径与页面授权固定，新建和详情是它的子页', () => {
    expect(page).toMatchObject({
      path: '/material-shortages',
      authz: {
        resource: { type: 'page', id: 'materialShortages' },
        action: 'access',
      },
    });
    expect(
      page?.children.map((child: any) => ({
        name: child.name,
        path: child.path,
        presentation: child.presentation?.kind,
      })),
    ).toEqual([
      { name: 'materialShortageNew', path: '/material-shortages/new', presentation: 'child-page' },
      {
        name: 'materialShortage',
        path: '/material-shortages/:shortageId',
        presentation: 'child-page',
      },
    ]);
  });

  it('入口归在采购分组，图标来自映射表且与路由一致', () => {
    expect(
      BUSINESS_GROUPS.find((group) => group.name === 'businessPurchase')?.pages,
    ).toContain('materialShortages');
    expect(PAGE_ICONS.materialShortages).toBeDefined();
    expect(PAGE_ICONS.materialShortages).toBe(page?.navigation?.icon);
  });

  it('功能登记表有一行页面、两行功能，source 都指得到文件', () => {
    const pageRow = registry.find((row) => row.id === 'materialShortages');
    expect(pageRow).toMatchObject({ route: '/material-shortages' });
    expect(pageRow?.page).toBe('materialShortages');
    const features = registry.filter((row) => row.page === 'materialShortages');
    expect(features.map((row) => row.id).sort()).toEqual([
      'F-materialShortages-materialShortage',
      'F-materialShortages-materialShortageNew',
      'materialShortages',
    ]);
    for (const row of features) {
      const source = path.join(appRoot, row.source);
      expect(existsSync(source)).toBe(true);
    }
  });
});
