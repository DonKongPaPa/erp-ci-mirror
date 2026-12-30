import {
  defineAppRoutes,
  resolveAppClientContributions,
  type AppClientRegisteredRoute,
} from '@nocobase/app-client/plugins';
import { describe, expect, it } from 'vitest';
import foundation from '@nocobase/app-plugin-foundation/client/routes';
import settings from '../../client/pages/settings/routes.js';
import shell from '../../client/pages/settings/shell-routes.js';
import { createApplicationRoutes } from '../../client/routes.js';
import {
  buildRouteNavigation,
  buildSettingsCatalog,
  filterRouteTree,
  selectedNavigationId,
  routeKey,
} from '../../client/routing/route-navigation.js';

const componentLoader = async () => ({ default: () => null });
const app = '@nocobase/app-template-default';

function resolve(...extra: ReturnType<typeof defineAppRoutes>[]) {
  return resolveAppClientContributions([
    {
      packageName: app,
      source: 'application',
      routes: [shell, settings, ...extra],
    },
  ]).routes;
}

function find(
  routes: readonly AppClientRegisteredRoute[],
  name: string,
): AppClientRegisteredRoute {
  for (const route of routes) {
    if (route.name === name) return route;
    const nested = route.children && find(route.children, name);
    if (nested) return nested;
  }
  return undefined as unknown as AppClientRegisteredRoute;
}

const catalog = (
  routes: readonly AppClientRegisteredRoute[],
  denied = new Set<string>(),
) =>
  buildSettingsCatalog(routes, denied).map((category) => [
    category.route.name,
    category.modules.map((module) => [module.route.name, module.target.path]),
  ]);

describe('System settings navigation', () => {
  it('keeps the existing URLs and authorization of the settings pages', () => {
    const routes = resolve();
    expect(
      [
        'settingsHome',
        'settingsUsers',
        'settingsRoles',
        'settingsDefaultAccess',
      ].map((name) => {
        const route = find(routes, name);
        return [name, route.path, route.authz];
      }),
    ).toEqual([
      ['settingsHome', '/settings', 'skip'],
      [
        'settingsUsers',
        '/settings/users',
        { resource: { type: 'user', id: '*' }, action: 'read' },
      ],
      [
        'settingsRoles',
        '/settings/roles',
        {
          resource: { type: 'settings', id: 'authorization.permission-sets' },
          action: 'read',
        },
      ],
      [
        'settingsDefaultAccess',
        '/settings/default-access',
        {
          resource: { type: 'settings', id: 'authorization.default-access' },
          action: 'read',
        },
      ],
    ]);
    expect(find(routes, 'settingsUsers').id).toBe(`${app}:settingsUsers`);
  });

  it('shows one sidebar entry that opens the home and stays selected on every settings page', () => {
    const routes = resolve();
    const menu = buildRouteNavigation(routes, new Set());
    expect(menu.map(({ route }) => [route.name, route.path])).toEqual([
      ['settingsHome', '/settings'],
    ]);
    expect(menu[0].children).toEqual([]);
    expect(menu[0].route.navigation?.title).toBe('settings.title');
    const entry = routeKey(menu[0].route);
    for (const path of [
      '/settings',
      '/settings/users',
      '/settings/users/create',
      '/settings/roles/member/edit',
      '/settings/default-access',
    ])
      expect(selectedNavigationId(routes, path)).toBe(entry);
  });

  it('groups modules into categories, opens a tabbed module on its first readable tab and hides empty categories', () => {
    const routes = resolve();
    expect(catalog(routes)).toEqual([
      [
        'settingsAccount',
        [
          ['settingsUsers', '/settings/users'],
          ['settingsDepartments', '/settings/departments'],
          ['settingsEmployees', '/settings/employees'],
          ['settingsEmployeeDictionaries', '/settings/employees/dictionaries'],
          ['permissionManagement', '/settings/roles'],
          ['applicationApiKeysManagement', '/settings/api-keys'],
        ],
      ],
      [
        'settingsBusiness',
        [
          ['salesFlowStages', '/settings/sales-flow-stages'],
        ],
      ],
      [
        'settingsSystem',
        [
          ['reminderDays', '/settings/reminder-days'],
          ['notificationRules', '/settings/notification-rules'],
          ['precisionSettings', '/settings/precision'],
          ['docPrintTemplates', '/settings/doc-print-templates'],
          ['labelTemplates', '/settings/label-templates'],
          ['companyInfo', '/settings/company-info'],
          ['downloadCenter', '/settings/download-center'],
        ],
      ],
    ]);
    const roles = find(routes, 'settingsRoles');
    expect(catalog(routes, new Set([routeKey(roles)]))).toEqual([
      [
        'settingsAccount',
        [
          ['settingsUsers', '/settings/users'],
          ['settingsDepartments', '/settings/departments'],
          ['settingsEmployees', '/settings/employees'],
          ['settingsEmployeeDictionaries', '/settings/employees/dictionaries'],
          ['permissionManagement', '/settings/default-access'],
          ['applicationApiKeysManagement', '/settings/api-keys'],
        ],
      ],
      [
        'settingsBusiness',
        [
          ['salesFlowStages', '/settings/sales-flow-stages'],
        ],
      ],
      [
        'settingsSystem',
        [
          ['reminderDays', '/settings/reminder-days'],
          ['notificationRules', '/settings/notification-rules'],
          ['precisionSettings', '/settings/precision'],
          ['docPrintTemplates', '/settings/doc-print-templates'],
          ['labelTemplates', '/settings/label-templates'],
          ['companyInfo', '/settings/company-info'],
          ['downloadCenter', '/settings/download-center'],
        ],
      ],
    ]);
    const denied = new Set(
      [
        'settingsUsers',
        'settingsDepartments',
        'settingsRoles',
        'settingsDefaultAccess',
      ].map((name) => routeKey(find(routes, name))),
    );
    expect(catalog(routes, denied)).toEqual([
      [
        'settingsAccount',
        [
          ['settingsEmployees', '/settings/employees'],
          ['settingsEmployeeDictionaries', '/settings/employees/dictionaries'],
          ['applicationApiKeysManagement', '/settings/api-keys'],
        ],
      ],
      [
        'settingsBusiness',
        [
          ['salesFlowStages', '/settings/sales-flow-stages'],
        ],
      ],
      [
        'settingsSystem',
        [
          ['reminderDays', '/settings/reminder-days'],
          ['notificationRules', '/settings/notification-rules'],
          ['precisionSettings', '/settings/precision'],
          ['docPrintTemplates', '/settings/doc-print-templates'],
          ['labelTemplates', '/settings/label-templates'],
          ['companyInfo', '/settings/company-info'],
          ['downloadCenter', '/settings/download-center'],
        ],
      ],
    ]);
    // The settings entry stays while the viewer may open one module in it.
    expect(buildRouteNavigation(routes, denied)).toHaveLength(1);
  });

  it('adds a later module with several views to its category without another sidebar entry', () => {
    const routes = resolve(
      defineAppRoutes([
        {
          parent: 'settingsSystem',
          name: 'notificationManagement',
          navigation: {
            title: 'Notifications',
            description: 'Channels and delivery records.',
          },
          breadcrumb: { title: 'Notifications' },
          children: [
            {
              name: 'notificationLogs',
              path: '/notifications/logs',
              authz: {
                resource: { type: 'page', id: 'notification.logs' },
                action: 'access',
              },
              navigation: { title: 'Delivery logs' },
              componentLoader,
            },
          ],
        },
      ]),
    );
    expect(find(routes, 'notificationLogs').path).toBe(
      '/settings/notifications/logs',
    );
    expect(catalog(routes).at(-1)).toEqual([
      'settingsSystem',
      [
        ['reminderDays', '/settings/reminder-days'],
        ['notificationRules', '/settings/notification-rules'],
        ['precisionSettings', '/settings/precision'],
        ['docPrintTemplates', '/settings/doc-print-templates'],
        ['labelTemplates', '/settings/label-templates'],
        ['companyInfo', '/settings/company-info'],
        ['downloadCenter', '/settings/download-center'],
        ['notificationManagement', '/settings/notifications/logs'],
      ],
    ]);
    expect(buildRouteNavigation(routes, new Set())).toHaveLength(1);
    expect(selectedNavigationId(routes, '/settings/notifications/logs')).toBe(
      routeKey(buildRouteNavigation(routes, new Set())[0].route),
    );
  });

  it('places a plugin module registered outside the categories under System', () => {
    const routes = resolveAppClientContributions([
      { packageName: app, source: 'application', routes: [shell] },
      {
        packageName: '@nocobase/app-plugin-foundation',
        source: 'plugin',
        routes: foundation,
      },
    ]).routes;
    // The bare shell: only App Foundation, which only an unrestricted administrator may open.
    const menu = buildRouteNavigation(routes, new Set());
    expect(menu.map(({ route }) => route.name)).toEqual(['settingsHome']);
    expect(catalog(routes)).toEqual([
      ['settingsSystem', [['foundation', '/foundation']]],
    ]);
    // The signed-in shell receives the tree filtered to its pages; empty categories keep their titles there.
    const signedIn = filterRouteTree(
      routes,
      (route) => route.auth === 'required',
    );
    expect(catalog(signedIn)).toEqual([
      ['settingsSystem', [['foundation', '/foundation']]],
    ]);
    const page = find(routes, 'foundation');
    expect(page.navigation?.description).toBe('nav.foundationDescription');
    expect(buildRouteNavigation(routes, new Set([routeKey(page)]))).toEqual([]);
  });

  it('shows the notification template view as a System card once an invitation mailer is configured', () => {
    const routes = resolveAppClientContributions([
      {
        packageName: app,
        source: 'application',
        routes: createApplicationRoutes({
          notificationTemplates: { invitationConfigured: true },
        }),
      },
    ]).routes;
    expect(catalog(routes)).toEqual([
      [
        'settingsAccount',
        [
          ['settingsUsers', '/settings/users'],
          ['settingsDepartments', '/settings/departments'],
          ['settingsEmployees', '/settings/employees'],
          ['settingsEmployeeDictionaries', '/settings/employees/dictionaries'],
          ['permissionManagement', '/settings/roles'],
          ['applicationApiKeysManagement', '/settings/api-keys'],
        ],
      ],
      [
        'settingsBusiness',
        [
          ['salesFlowStages', '/settings/sales-flow-stages'],
        ],
      ],
      [
        'settingsAi',
        [
          ['models', '/models'],
          ['agents', '/agents'],
          ['runtimes', '/runtimes'],
          ['skills', '/skills'],
          ['usage', '/usage'],
        ],
      ],
      [
        'settingsSystem',
        [
          ['reminderDays', '/settings/reminder-days'],
          ['notificationRules', '/settings/notification-rules'],
          ['precisionSettings', '/settings/precision'],
          ['docPrintTemplates', '/settings/doc-print-templates'],
          ['labelTemplates', '/settings/label-templates'],
          ['companyInfo', '/settings/company-info'],
          ['downloadCenter', '/settings/download-center'],
        ['notificationManagement', '/settings/notifications/logs'],
        ['operationLogs', '/settings/operation-logs'],
          ['imports', '/settings/imports'],
          ['databaseExplorer', '/settings/database-explorer'],
        ],
      ],
    ]);
    expect(
      buildRouteNavigation(routes, new Set()).map(({ route }) => route.name),
      // R-085 加片：顶层只留首页与业务组；AI 五页挪进系统设置。
    ).toEqual([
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
      // 主会话决定（R-078）：报表中心是跨模块工具，保留在侧栏顶层，与 inventory、approvals 同级，不并入业务组。
      'reports',
      'settingsHome',
    ]);
    const production = buildRouteNavigation(routes, new Set()).find(
      ({ route }) => route.name === 'businessProduction',
    );
    expect(production?.children.map(({ route }) => route.name)).toEqual([
      'mesWorkCenters',
      'mesOperations',
      'mesProcessRoutes',
      'mesDefectItems',
      'mesReportRules',
      'processDocChanges',
      'mesOperationPrices',
      'mesWorkTimes',
      'internalProductionOrders',
      'workOrders',
      'workReports',
      'productionBoard',
      'productionStats',
      'outsourcingOrders',
      'productionIssueDocs',
      'materialReturnDocs',
      'productUnits',
    ]);
  });
});

it('hides the notification module and the application API keys card when their page is denied', () => {
  // R-032 / R-034 验收第 3、4 条：没有页面授权的人看不到这两个入口。
  const routes = resolveAppClientContributions([
    {
      packageName: app,
      source: 'application',
      routes: createApplicationRoutes({}),
    },
  ]).routes;
  const logs = find(routes, 'notificationLogs');
  expect(logs.authz).toEqual({
    resource: { type: 'page', id: 'notification.logs' },
    action: 'access',
  });
  // 记录页被拒时，模块仍由可读的模板视图撑着，但入口指向模板页 —— 记录页自己的标签不出现。
  expect(catalog(routes, new Set([routeKey(logs)]))).toEqual([
    [
      'settingsAccount',
      [
        ['settingsUsers', '/settings/users'],
        ['settingsDepartments', '/settings/departments'],
        ['settingsEmployees', '/settings/employees'],
        ['settingsEmployeeDictionaries', '/settings/employees/dictionaries'],
        ['permissionManagement', '/settings/roles'],
        ['applicationApiKeysManagement', '/settings/api-keys'],
      ],
    ],
    [
      'settingsBusiness',
      [
        ['salesFlowStages', '/settings/sales-flow-stages'],
      ],
    ],
    [
      'settingsAi',
      [
        ['models', '/models'],
        ['agents', '/agents'],
        ['runtimes', '/runtimes'],
        ['skills', '/skills'],
        ['usage', '/usage'],
      ],
    ],
    [
      'settingsSystem',
      [
          ['reminderDays', '/settings/reminder-days'],
          ['notificationRules', '/settings/notification-rules'],
          ['precisionSettings', '/settings/precision'],
          ['docPrintTemplates', '/settings/doc-print-templates'],
          ['labelTemplates', '/settings/label-templates'],
          ['companyInfo', '/settings/company-info'],
          ['downloadCenter', '/settings/download-center'],
        ['notificationManagement', '/settings/notifications/templates'],
        ['operationLogs', '/settings/operation-logs'],
        ['imports', '/settings/imports'],
        ['databaseExplorer', '/settings/database-explorer'],
      ],
    ],
  ]);

  // 记录页与模板页都没有授权时，「定时任务」仍撑着模块，入口指向它。
  const templates = find(routes, 'notificationTemplates');
  expect(
    catalog(routes, new Set([routeKey(logs), routeKey(templates)])),
  ).toEqual([
    [
      'settingsAccount',
      [
        ['settingsUsers', '/settings/users'],
        ['settingsDepartments', '/settings/departments'],
        ['settingsEmployees', '/settings/employees'],
        ['settingsEmployeeDictionaries', '/settings/employees/dictionaries'],
        ['permissionManagement', '/settings/roles'],
        ['applicationApiKeysManagement', '/settings/api-keys'],
      ],
    ],
    [
      'settingsBusiness',
      [
        ['salesFlowStages', '/settings/sales-flow-stages'],
      ],
    ],
    [
      'settingsAi',
      [
        ['models', '/models'],
        ['agents', '/agents'],
        ['runtimes', '/runtimes'],
        ['skills', '/skills'],
        ['usage', '/usage'],
      ],
    ],
    [
      'settingsSystem',
      [
          ['reminderDays', '/settings/reminder-days'],
          ['notificationRules', '/settings/notification-rules'],
          ['precisionSettings', '/settings/precision'],
          ['docPrintTemplates', '/settings/doc-print-templates'],
          ['labelTemplates', '/settings/label-templates'],
          ['companyInfo', '/settings/company-info'],
          ['downloadCenter', '/settings/download-center'],
        ['notificationManagement', '/settings/notifications/schedules'],
        ['operationLogs', '/settings/operation-logs'],
        ['imports', '/settings/imports'],
        ['databaseExplorer', '/settings/database-explorer'],
      ],
    ],
  ]);

  // 三个视图都没有授权时，整个「通知管理」模块都不出现。
  const schedules = find(routes, 'schedulerSchedules');
  expect(
    catalog(
      routes,
      new Set([routeKey(logs), routeKey(templates), routeKey(schedules)]),
    )
      .flatMap(([, modules]) => modules)
      .map(([name]) => name),
  ).not.toContain('notificationManagement');

  const applicationKeys = find(routes, 'applicationApiKeysManagement');
  expect(applicationKeys.authz).toEqual({
    resource: { type: 'page', id: 'application.api-keys' },
    action: 'access',
  });
  expect(
    catalog(routes, new Set([routeKey(applicationKeys)]))
      .flatMap(([, modules]) => modules)
      .map(([name]) => name),
  ).not.toContain('applicationApiKeysManagement');
});

it('places database browsing in System and hides its card when access is denied', () => {
  const routes = resolveAppClientContributions([
    {
      packageName: app,
      source: 'application',
      routes: createApplicationRoutes({}),
    },
  ]).routes;
  const page = find(routes, 'databaseExplorer');
  expect(page.path).toBe('/settings/database-explorer');
  expect(page.auth).toBe('required');
  expect(page.authz).toEqual({
    resource: { type: 'page', id: 'database-explorer' },
    action: 'access',
  });
  expect(catalog(routes)).toEqual([
    [
      'settingsAccount',
      [
        ['settingsUsers', '/settings/users'],
        ['settingsDepartments', '/settings/departments'],
        ['settingsEmployees', '/settings/employees'],
        ['settingsEmployeeDictionaries', '/settings/employees/dictionaries'],
        ['permissionManagement', '/settings/roles'],
        ['applicationApiKeysManagement', '/settings/api-keys'],
      ],
    ],
    [
      'settingsBusiness',
      [
        ['salesFlowStages', '/settings/sales-flow-stages'],
      ],
    ],
    [
      'settingsAi',
      [
        ['models', '/models'],
        ['agents', '/agents'],
        ['runtimes', '/runtimes'],
        ['skills', '/skills'],
        ['usage', '/usage'],
      ],
    ],
    [
      'settingsSystem',
      [
          ['reminderDays', '/settings/reminder-days'],
          ['notificationRules', '/settings/notification-rules'],
          ['precisionSettings', '/settings/precision'],
          ['docPrintTemplates', '/settings/doc-print-templates'],
          ['labelTemplates', '/settings/label-templates'],
          ['companyInfo', '/settings/company-info'],
          ['downloadCenter', '/settings/download-center'],
        ['notificationManagement', '/settings/notifications/logs'],
        ['operationLogs', '/settings/operation-logs'],
        ['imports', '/settings/imports'],
        ['databaseExplorer', '/settings/database-explorer'],
      ],
    ],
  ]);
  expect(catalog(routes, new Set([routeKey(page)]))).toEqual([
    [
      'settingsAccount',
      [
        ['settingsUsers', '/settings/users'],
        ['settingsDepartments', '/settings/departments'],
        ['settingsEmployees', '/settings/employees'],
        ['settingsEmployeeDictionaries', '/settings/employees/dictionaries'],
        ['permissionManagement', '/settings/roles'],
        ['applicationApiKeysManagement', '/settings/api-keys'],
      ],
    ],
    [
      'settingsBusiness',
      [
        ['salesFlowStages', '/settings/sales-flow-stages'],
      ],
    ],
    [
      'settingsAi',
      [
        ['models', '/models'],
        ['agents', '/agents'],
        ['runtimes', '/runtimes'],
        ['skills', '/skills'],
        ['usage', '/usage'],
      ],
    ],
    [
      'settingsSystem',
      [
          ['reminderDays', '/settings/reminder-days'],
          ['notificationRules', '/settings/notification-rules'],
          ['precisionSettings', '/settings/precision'],
          ['docPrintTemplates', '/settings/doc-print-templates'],
          ['labelTemplates', '/settings/label-templates'],
          ['companyInfo', '/settings/company-info'],
          ['downloadCenter', '/settings/download-center'],
        ['notificationManagement', '/settings/notifications/logs'],
        ['operationLogs', '/settings/operation-logs'],
        ['imports', '/settings/imports'],
      ],
    ],
  ]);
});

it('keeps the work-orders page in production and out of the settings catalog', () => {
  const routes = resolveAppClientContributions([
    {
      packageName: app,
      source: 'application',
      routes: createApplicationRoutes({}),
    },
  ]).routes;
  const page = find(routes, 'workOrders');
  expect(page.path).toBe('/work-orders');
  expect(page.authz).toEqual({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'view',
  });
  const modules = catalog(routes).flatMap(([, items]) =>
    items.map(([name]) => name),
  );
  const paths = catalog(routes).flatMap(([, items]) =>
    items.map(([, path]) => path),
  );
  expect(modules).not.toContain('workOrders');
  expect(paths).not.toContain('/work-orders');
});

it('R-020 W3-2: 领料单与退料单排在生产分组末尾，接在工单、看板与委外加工单之后', () => {
  const routes = resolveAppClientContributions([
    { packageName: app, source: 'application', routes: createApplicationRoutes({}) },
  ]).routes;
  const production = buildRouteNavigation(routes, new Set()).find(
    (item) => item.route.name === 'businessProduction',
  );
  expect(production?.children.map((item) => item.route.name)).toEqual([
    'mesWorkCenters',
    'mesOperations',
    'mesProcessRoutes',
    'mesDefectItems',
    'mesReportRules',
    'processDocChanges',
    'mesOperationPrices',
    'mesWorkTimes',
    'internalProductionOrders',
    'workOrders',
    'workReports',
    'productionBoard',
    'productionStats',
    'outsourcingOrders',
    'productionIssueDocs',
    'materialReturnDocs',
    'productUnits',
  ]);
});

it('RS-FIN-019: 到货追踪收在财务分组内，不占侧栏顶层', () => {
  const routes = resolveAppClientContributions([
    { packageName: app, source: 'application', routes: createApplicationRoutes({}) },
  ]).routes;
  const menu = buildRouteNavigation(routes, new Set());
  const finance = menu.find((item) => item.route.name === 'businessFinance');
  expect(finance?.children.map((item) => item.route.name)).toEqual([
    'financeRequests',
    'expenses',
    'deliveryTracking',
    'invoiceReceipts',
    'incomeRecords',
    'saleInvoiceRecords',
    'receivableRecons',
    'payableRecons',
  ]);
  expect(menu.map((item) => item.route.name)).not.toContain('deliveryTracking');
});
