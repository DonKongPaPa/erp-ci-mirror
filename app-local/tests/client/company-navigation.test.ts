import {
  resolveAppClientContributions,
  type AppClientRegisteredRoute,
} from '@nocobase/app-client/plugins';
import { describe, expect, it } from 'vitest';

import applicationRoutes from '../../client/routes.js';
import {
  buildRouteNavigation,
  buildSettingsCatalog,
  routeKey,
  selectedNavigationId,
} from '../../client/routing/route-navigation.js';

const app = '@nocobase/app-template-default';
const routes = resolveAppClientContributions([
  { packageName: app, source: 'application', routes: applicationRoutes },
]).routes;

function denyPagesExcept(allowed: readonly string[]): ReadonlySet<string> {
  const allow = new Set(allowed);
  const denied = new Set<string>();
  const visit = (nodes: readonly AppClientRegisteredRoute[]): void => {
    for (const route of nodes) {
      if (
        route.componentLoader &&
        route.authz !== 'skip' &&
        route.authz !== 'unrestricted' &&
        !allow.has(route.authz.resource.id)
      )
        denied.add(routeKey(route));
      visit(route.children ?? []);
    }
  };
  visit(routes);
  return denied;
}

const none = new Set<string>();
const pages = (items: readonly { route: AppClientRegisteredRoute }[]) =>
  items.filter(({ route }) => route.componentLoader).length;

describe('R-085 加片：侧栏只放公司事务', () => {
  it('leaves only home and groups at the top level, and no AI group', () => {
    const menu = buildRouteNavigation(routes, none);
    expect(menu.map(({ route }) => route.name)).toEqual([
      'home',
      'hr',
      'businessMasterData',
      'businessPurchase',
      'businessSales',
      'businessFinance',
      'businessQuality',
      // R-023 W3-1：生产设置作为质量之后的新分组。
      'businessProduction',
      // R-096 第三片：新增 CRM 分组，排在已有业务分组之后。
      'crm',
      // R-096 第四片：新增供应商管理分组；往来单位入口已从侧栏移除。
      'supplierManagement',
      'inventory',
      'approvals',
      // R-078 报表中心按主会话决定保留在侧栏顶层，与 inventory、approvals 同级。
      'reports',
      'settingsHome',
    ]);
    expect(menu.some(({ route }) => route.name === 'ai')).toBe(false);
    // R-023 W3-3：工单入口在生产组里，排在六个 MES 设置页之后，不占侧栏顶层。
    const production = menu.find(
      ({ route }) => route.name === 'businessProduction',
    );
    expect(production?.children.map(({ route }) => route.name)).toEqual([
      'mesWorkCenters',
      'mesOperations',
      'mesProcessRoutes',
      'mesDefectItems',
      'mesReportRules',
      // R-067：近期变更紧接五个 MES 设置页，排在窄读的工价页之前。
      'processDocChanges',
      'mesOperationPrices',
      // R-023 复刻补齐：工作时间页签排在生产设置页之后。
      'mesWorkTimes',
      // RS-MFG-015：内部生产单是工单的上游，排在工单之前。
      'internalProductionOrders',
      // 侧栏按路由登记次序排列：两个只读看板在工单与报工之前，委外与两张单据收在最后。
      'workOrders',
      'workReports',
      'productionBoard',
      'productionStats',
      'outsourcingOrders',
      'productionIssueDocs',
      'materialReturnDocs',
      // R-092：单台码（含追溯查询）收在生产分组最后。
      'productUnits',
    ]);
  });

  // RS-FIN-019：到货追踪是财务域页，收在财务分组里，不占侧栏顶层入口。
  it('groups deliveryTracking with the other finance pages', () => {
    const menu = buildRouteNavigation(routes, none);
    const finance = menu.find(
      ({ route }) => route.name === 'businessFinance',
    );
    expect(finance?.children.map(({ route }) => route.name)).toEqual([
      'financeRequests',
      'expenses',
      'deliveryTracking',
      'invoiceReceipts',
      'incomeRecords',
      'saleInvoiceRecords',
      'receivableRecons',
      'payableRecons',
    ]);
    expect(menu.some(({ route }) => route.name === 'deliveryTracking')).toBe(
      false,
    );
  });

  it('puts the five AI pages in the settings AI category and keeps settings selected there', () => {
    const catalog = buildSettingsCatalog(routes, none);
    const ai = catalog.find((category) => category.route.name === 'settingsAi');
    expect(ai?.modules.map(({ route }) => route.name)).toEqual([
      'models',
      'agents',
      'runtimes',
      'skills',
      'usage',
    ]);
    const settings = buildRouteNavigation(routes, none).find(
      ({ route }) => route.name === 'settingsHome',
    );
    const findRoute = (
      list: readonly AppClientRegisteredRoute[],
    ): AppClientRegisteredRoute | undefined => {
      for (const route of list) {
        if (route.name === 'skills') return route;
        const nested = findRoute(route.children ?? []);
        if (nested) return nested;
      }
      return undefined;
    };
    const skills = findRoute(routes)!;
    // 设置入口的代表键里要含 AI 页面，否则打开 /skills 时侧栏没有选中项。
    expect(settings?.activeRouteKeys).toEqual(
      expect.arrayContaining([
        `${skills.packageName}:${skills.path}:${skills.id}`,
      ]),
    );
    for (const path of ['/models', '/agents', '/runtimes', '/skills', '/usage'])
      expect(selectedNavigationId(routes, path)).toBe(
        routeKey(settings!.route),
      );
  });

  it('hides AI modules with their page grants while keeping the settings entry', () => {
    const denied = denyPagesExcept(['partners']);
    const catalog = buildSettingsCatalog(routes, denied);
    expect(
      catalog.some((category) => category.route.name === 'settingsAi'),
    ).toBe(false);
    const menu = buildRouteNavigation(routes, denied);
    expect(menu.some(({ route }) => route.name === 'ai')).toBe(false);
    expect(menu.some(({ route }) => route.name === 'ai')).toBe(false);
  });

  it.each([
    {
      role: 'purchase',
      allowed: [
        // R-096 第四片：往来单位换成供应商管理页。
        'suppliers',
        'warehouses',
        'items',
        'purchaseOrders',
        'purchaseRequests',
        // R-071 条目 10 / R-015：供应商报价页归采购分组，采购角色多一条侧栏链接。
        'supplierQuotations',
        'financeRequests',
        'feedback',
      ],
      links: 11,
      direct: 1,
    },
    {
      role: 'sales',
      allowed: [
        // R-096 第四片：往来单位入口已移除；销售看不到供应商页。
        'warehouses',
        'items',
        'purchaseRequests',
        'salesOrders',
        'quotations',
        'quotationParams',
        'quotationFormulas',
        'orderLedger',
        'financeRequests',
        'feedback',
      ],
      links: 13,
      direct: 1,
    },
    {
      role: 'warehouse',
      allowed: [
        'stock',
        'inboundOrders',
        'outboundOrders',
        'warehouses',
        'stocktakings',
        'transfers',
        'purchaseRequests',
        'financeRequests',
        'feedback',
      ],
      links: 12,
      direct: 1,
    },
    {
      role: 'finance',
      allowed: [
        'stocktakings',
        'financeRequests',
        'expenses',
        'invoiceReceipts',
      ],
      links: 7,
      // 只有盘点单可读：物料与库存收成一个直达入口，不再白点一次分组。
      direct: 2,
    },
  ])(
    'keeps the $role sidebar fully expanded with $links links',
    ({ allowed, links, direct = 1 }) => {
      const menu = buildRouteNavigation(routes, denyPagesExcept(allowed));
      const all = menu.flatMap(function flatten(item): readonly {
        route: AppClientRegisteredRoute;
      }[] {
        return [item, ...item.children.flatMap(flatten)];
      });
      expect(pages(all)).toBe(links);
      // 业务角色没有可折叠组：所有一级组作为节直接展开，页面一下可达。
      expect(menu.filter(({ route }) => route.componentLoader).length).toBe(direct);
    },
  );

  it('gives finance a direct stocktake link instead of an inventory group with one child', () => {
    const finance = [
      'stocktakings',
      'financeRequests',
      'expenses',
      'invoiceReceipts',
    ];
    const menu = buildRouteNavigation(routes, denyPagesExcept(finance));
    expect(menu.some(({ route }) => route.name === 'inventory')).toBe(false);
    const stocktake = menu.find(({ route }) => route.name === 'stocktakings');
    expect(stocktake?.route.path).toBe('/stocktakings');
    expect(stocktake?.children).toEqual([]);
  });

  it('puts the two read-only dashboards after work orders and work reports', () => {
    const production = buildRouteNavigation(routes, none).find(
      ({ route }) => route.name === 'businessProduction',
    );
    expect(production?.children.map(({ route }) => route.name)).toEqual([
      'mesWorkCenters',
      'mesOperations',
      'mesProcessRoutes',
      'mesDefectItems',
      'mesReportRules',
      // R-067：近期变更紧接五个 MES 设置页，排在窄读的工价页之前。
      'processDocChanges',
      'mesOperationPrices',
      'mesWorkTimes',
      // RS-MFG-015：内部生产单是工单的上游，排在工单之前。
      'internalProductionOrders',
      'workOrders',
      'workReports',
      'productionBoard',
      'productionStats',
      'outsourcingOrders',
      'productionIssueDocs',
      'materialReturnDocs',
      // R-092：单台码（含追溯查询）收在生产分组最后。
      'productUnits',
    ]);
  });

  it('groups the issue and return documents under production after MES settings', () => {
    const menu = buildRouteNavigation(
      routes,
      denyPagesExcept(['productionIssues', 'materialReturns']),
    );
    const group = menu.find((item) => item.route.name === 'businessProduction');
    expect(group?.children.map((item) => item.route.name)).toEqual([
      'productionIssueDocs',
      'materialReturnDocs',
    ]);
  });

  // R-096 第四片：供应商管理分组只挂供应商；往来单位入口不再出现在侧栏。
  it('groups the supplier page under supplierManagement and drops the partners entry', () => {
    const menu = buildRouteNavigation(routes, none);
    const group = menu.find((item) => item.route.name === 'supplierManagement');
    expect(group?.children.map((item) => item.route.name)).toEqual(['suppliers']);
    const names = menu.flatMap((item) => [
      item.route.name,
      ...item.children.map((child) => child.route.name),
    ]);
    expect(names).not.toContain('partners');
  });

  it('hides the supplier page from roles without its page grant', () => {
    const menu = buildRouteNavigation(routes, denyPagesExcept(['customers']));
    const supplierGroup = menu.find(
      (item) => item.route.name === 'supplierManagement',
    );
    expect(supplierGroup).toBeUndefined();
    expect(
      menu
        .find((item) => item.route.name === 'crm')
        ?.children.some((child) => child.route.name === 'customers'),
    ).toBe(true);
  });
});
