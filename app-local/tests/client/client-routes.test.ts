import {
  resolveAppClientContributions,
  type AppClientRegisteredRoute,
  type AppClientRouteComponentLoader,
} from '@nocobase/app-client/plugins';
import { describe, expect, it } from 'vitest';

import applicationRoutes, {
  createApplicationRoutes,
} from '../../client/routes.ts';
import { includeNotificationTemplateRoutes } from '../../client/pages/settings/notification-routes.js';
import { defineAppRoutes } from '@nocobase/app-client/plugins';

describe('app client routes', () => {
  it('the retired partners address has one explicit not-found route, not a redirect', () => {
    const paths = pagePaths(resolveRoutes().routes);
    expect(paths.filter((path) => path === '/partners')).toEqual(['/partners']);
    const walk = (routes: readonly any[]): any[] =>
      routes.flatMap((route) => [route, ...walk(route.children ?? [])]);
    const route = walk(resolveRoutes().routes).find((item) => item.path === '/partners');
    expect(route?.name).toBe('retiredPartners');
    expect(route?.authz).toBe('skip');
  });

  it('serves the print view without the deployment base path and redirects the old double-prefixed address', () => {
    const walk = (routes: readonly any[]): any[] =>
      routes.flatMap((route) => [route, ...walk(route.children ?? [])]);
    const byPath = new Map(
      walk(resolveRoutes().routes)
        .filter((route) => route.componentLoader)
        .map((route) => [route.path, route.name]),
    );
    // 路由不写 /main：basename 已经负责这一层，再写就是 /main/main/…。
    expect(byPath.get('/doc-print/:docType/:docNo')).toBe('docPrintView');
    // R-132：两张客户单据的打印视图路径独立、同样不写 base path。
    expect(byPath.get('/doc-print/quotation/:quotationId')).toBe('docPrintQuotationView');
    expect(byPath.get('/doc-print/sales-order/:salesOrderId')).toBe('docPrintSalesOrderView');
    // R019-07：标签打印视图同样不写部署的 base path。
    expect(byPath.get('/label-print/:itemId')).toBe('labelPrintView');
    expect(byPath.get('/main/doc-print/:docType/:docNo')).toBe(
      'docPrintLegacyRedirect',
    );
  });

  it('joins the settings system category across contributions without moving the log URL', () => {
    const shell = defineAppRoutes([
      {
        name: 'settings',
        path: '/settings',
        navigation: { title: 'Settings' },
        children: [
          {
            name: 'settingsSystem',
            navigation: { title: 'System' },
            children: [],
          },
        ],
      },
    ]);
    const logs = defineAppRoutes([
      {
        name: 'notificationManagement',
        parent: 'settingsSystem',
        navigation: { title: 'Notifications' },
        children: [
          {
            name: 'notificationLogs',
            path: '/notifications/logs',
            auth: 'required',
            authz: {
              resource: { type: 'page', id: 'notification.logs' },
              action: 'access',
            },
            componentLoader: () =>
              import('../../client/pages/settings/notification-templates.js'),
          },
        ],
      },
    ]);
    const routes = includeNotificationTemplateRoutes([shell, logs], true);
    const built = resolveAppClientContributions([
      {
        packageName: '@nocobase/app-template-default',
        source: 'application',
        routes,
      },
    ]);
    expect(pagePaths(built.routes)).toEqual([
      '/settings/notifications/logs',
      '/settings/notifications/templates',
      '/settings/notifications/templates/:templateId',
    ]);
    expect(built.routes[0].children[0].children).toHaveLength(1);
    const created = includeNotificationTemplateRoutes([shell], true);
    expect(
      created
        .flatMap((part) => part.routes)
        .find((route) => route.name === 'notificationManagement')?.parent,
    ).toBe('settingsSystem');
  });

  it('exposes configured invitation templates through the real application route factory', async () => {
    const built = resolveAppClientContributions([
      {
        packageName: '@nocobase/app-template-default',
        source: 'application',
        routes: createApplicationRoutes({
          notificationTemplates: { invitationConfigured: true },
        }),
      },
    ]);
    expect(pagePaths(built.routes)).toContain(
      '/settings/notifications/templates',
    );
    expect(pageAuthorizations(built.routes)).toContainEqual({
      name: 'notificationTemplates',
      authorizedAs: 'notification.templates',
    });
    for (const loader of componentLoadersIn(built.routes))
      await expect(loader()).resolves.toMatchObject({
        default: expect.any(Function),
      });
  });

  it('reuses the notification module and preserves its logs and existing grants', () => {
    const existing = defineAppRoutes([
      {
        name: 'settings',
        path: '/settings',
        navigation: { title: 'Settings' },
        children: [
          {
            name: 'notificationManagement',
            navigation: { title: 'Notifications' },
            children: [
              {
                name: 'notificationLogs',
                path: '/notification-logs',
                auth: 'required',
                authz: {
                  resource: { type: 'page', id: 'existing.notification.logs' },
                  action: 'access',
                },
                componentLoader: () =>
                  import('../../client/pages/settings/notification-templates.js'),
              },
            ],
          },
        ],
      },
    ]);
    const once = includeNotificationTemplateRoutes([existing], false);
    expect(includeNotificationTemplateRoutes(once, true)).toBe(once);
    const built = resolveAppClientContributions([
      {
        packageName: '@nocobase/app-template-default',
        source: 'application',
        routes: once,
      },
    ]);
    expect(pagePaths(built.routes)).toEqual([
      '/settings/notification-logs',
      '/settings/notifications/templates',
      '/settings/notifications/templates/:templateId',
    ]);
    expect(pageAuthorizations(built.routes)).toEqual([
      { name: 'notificationLogs', authorizedAs: 'existing.notification.logs' },
      { name: 'notificationTemplates', authorizedAs: 'notification.templates' },
      // A template's own address keeps the list page's grant.
      { name: 'notificationTemplate', authorizedAs: 'notification.templates' },
    ]);
    expect(built.routes[0].children).toHaveLength(1);
  });

  it('keeps the landing page and the authentication pages', () => {
    // The authentication plugin and this application have to agree on these paths: it sends an unknown visitor to
    // /login, sends a signed-in user who opens a guest page back to /, and mails a reset link to /reset-password,
    // while the sign-in form links to /register and /forgot-password. Only their presence is asserted, so a page the
    // application adds is not a defect. Whether these four are guest pages is not checked here either: app-client
    // refuses any route that claims one of those paths without `auth: 'guest'`.
    expect(pagePaths(resolveRoutes().routes)).toEqual(
      expect.arrayContaining([
        '/',
        '/login',
        '/register',
        '/forgot-password',
        '/reset-password',
        // The page `deviceAuthorization()`'s verificationUri names, where a CLI's sign-in is approved.
        '/device',
      ]),
    );
  });

  it('loads every page component', async () => {
    const resolved = resolveRoutes();
    const loaders = componentLoadersIn(resolved.routes);
    // The tree above is filtered by loader, so an empty list would make the loop below pass without loading
    // anything at all.
    expect(loaders).not.toHaveLength(0);

    for (const componentLoader of loaders) {
      // The registered loader is already the wrapped one, so awaiting it holds every page to the contract that its
      // module default-exports a component. A page that moved or lost its default export fails here.
      await expect(componentLoader()).resolves.toMatchObject({
        default: expect.any(Function),
      });
    }
  });

  it('pins the page authorization of every signed-in page', () => {
    // A stored page grant records the page's `authz` resource id (`authorizedAs`), not its route `name`: changing an
    // id is a data change that has to migrate the grants that reference it, not a refactor — so changing this list
    // deliberately is the point. A new page that requires sign-in adds an entry here, because a page that checks
    // access is a new grant somebody has to be given.
    const resolved = resolveRoutes();

    // The landing page and the inbox opted out of page authorization, so they are reachable by every signed-in user.
    expect(pageAuthorizations(resolved.routes)).toEqual([
      { name: 'home', authorizedAs: null },
      { name: 'retiredPartners', authorizedAs: null },
      { name: 'inbox', authorizedAs: null },
      // 人事的班次定义（R-025）与客户与供应商（R-014）：页面授权 id 见《基座ERP前端设计》1.3，
      // 各自的路由对话框与抽屉继承列表页的授权。
      { name: 'shifts', authorizedAs: 'shifts' },
      { name: 'shiftNew', authorizedAs: 'shifts' },
      { name: 'shiftEdit', authorizedAs: 'shifts' },
      { name: 'shiftCopy', authorizedAs: 'shifts' },
      // R-096 第三片：CRM 客户页；新建与详情对话框继承列表页的页面授权。
      { name: 'customers', authorizedAs: 'customers' },
      { name: 'customerNew', authorizedAs: 'customers' },
      { name: 'customerDetail', authorizedAs: 'customers' },
      { name: 'customerEdit', authorizedAs: 'customers' },
      // R-071 第 3 条：联系记录、客户跟进与报表三张页面，各一条页面授权。
      { name: 'contactRecords', authorizedAs: 'customerContacts' },
      { name: 'followUps', authorizedAs: 'followUps' },
      { name: 'contactRecordReports', authorizedAs: 'contactRecordReports' },
      // R-096 第四片：供应商管理页；新建与详情对话框继承列表页的页面授权。
      { name: 'suppliers', authorizedAs: 'suppliers' },
      { name: 'supplierNew', authorizedAs: 'suppliers' },
      { name: 'supplierDetail', authorizedAs: 'suppliers' },
      { name: 'supplierEdit', authorizedAs: 'suppliers' },
      // 物料与库存（《基座ERP前端设计》1.3，R-020 页面片）：库存查询、入库单、出库单、仓库各一个页面授权 id；
      // 入库单、出库单的新建、详情、编辑是盖在列表上的子页，仓库的新建、编辑是对话框，都继承列表页的授权。
      { name: 'stock', authorizedAs: 'stock' },
      // RS-INV-029 / 030：两张查询页各自有页面授权 id，沿用 inventory.stockView 读数据。
      { name: 'batchQuery', authorizedAs: 'batchQuery' },
      { name: 'slowMoving', authorizedAs: 'slowMoving' },
      { name: 'inboundOrders', authorizedAs: 'inboundOrders' },
      { name: 'inboundOrderNew', authorizedAs: 'inboundOrders' },
      { name: 'inboundOrderDetail', authorizedAs: 'inboundOrders' },
      { name: 'inboundOrderEdit', authorizedAs: 'inboundOrders' },
      { name: 'outboundOrders', authorizedAs: 'outboundOrders' },
      { name: 'outboundOrderNew', authorizedAs: 'outboundOrders' },
      { name: 'outboundOrderDetail', authorizedAs: 'outboundOrders' },
      { name: 'outboundOrderEdit', authorizedAs: 'outboundOrders' },
      { name: 'warehouses', authorizedAs: 'warehouses' },
      { name: 'warehouseNew', authorizedAs: 'warehouses' },
      { name: 'warehouseEdit', authorizedAs: 'warehouses' },
      // R-020 波 2：盘点单与调拨单的子页继承各自列表页的页面授权。
      { name: 'stocktakings', authorizedAs: 'stocktakings' },
      { name: 'stocktakingNew', authorizedAs: 'stocktakings' },
      { name: 'stocktaking', authorizedAs: 'stocktakings' },
      { name: 'stocktakingEdit', authorizedAs: 'stocktakings' },
      { name: 'transfers', authorizedAs: 'transfers' },
      { name: 'transferNew', authorizedAs: 'transfers' },
      { name: 'transfer', authorizedAs: 'transfers' },
      { name: 'transferEdit', authorizedAs: 'transfers' },
      // R-020 波 2 加片二：退货单的新建、详情是盖在列表上的子页，继承各自列表页的授权。
      { name: 'purchaseReturns', authorizedAs: 'purchaseReturns' },
      { name: 'purchaseReturnNew', authorizedAs: 'purchaseReturns' },
      { name: 'purchaseReturn', authorizedAs: 'purchaseReturns' },
      { name: 'salesReturns', authorizedAs: 'salesReturns' },
      { name: 'salesReturnNew', authorizedAs: 'salesReturns' },
      { name: 'salesReturn', authorizedAs: 'salesReturns' },
      // 物料与库存的物料（R-019）：三个标签共用一条路由，页面授权 `items`，对话框与抽屉继承列表页的授权。
      { name: 'items', authorizedAs: 'items' },
      { name: 'itemNew', authorizedAs: 'items' },
      { name: 'itemDetail', authorizedAs: 'items' },
      { name: 'itemEdit', authorizedAs: 'items' },
      { name: 'processDocumentNew', authorizedAs: 'items' },
      { name: 'unitNew', authorizedAs: 'items' },
      { name: 'unitEdit', authorizedAs: 'items' },
      { name: 'categoryNew', authorizedAs: 'items' },
      { name: 'categoryEdit', authorizedAs: 'items' },
      // R-019 波 2：BOM 页，页面授权 `boms`；新建、详情、编辑的子页继承列表页的授权。
      { name: 'boms', authorizedAs: 'boms' },
      { name: 'bomNew', authorizedAs: 'boms' },
      { name: 'bom', authorizedAs: 'boms' },
      { name: 'bomEdit', authorizedAs: 'boms' },
      // R-071 条目 10 / R-015：供应商报价页，页面授权 `supplierQuotations`；
      // 新建弹窗继承列表页的授权。
      { name: 'supplierQuotations', authorizedAs: 'supplierQuotations' },
      { name: 'supplierQuotationNew', authorizedAs: 'supplierQuotations' },
      // 采购订单（R-021）与销售订单（R-022）：页面授权 id 见《基座ERP前端设计》1.3，
      // 新建、详情、编辑的子页与生成出入库单的对话框继承列表页的授权。
      { name: 'purchaseOrders', authorizedAs: 'purchaseOrders' },
      { name: 'purchaseOrderNew', authorizedAs: 'purchaseOrders' },
      { name: 'purchaseOrder', authorizedAs: 'purchaseOrders' },
      { name: 'purchaseOrderEdit', authorizedAs: 'purchaseOrders' },
      { name: 'purchaseOrderReceipt', authorizedAs: 'purchaseOrders' },
      { name: 'purchaseRequests', authorizedAs: 'purchaseRequests' },
      { name: 'purchaseRequestNew', authorizedAs: 'purchaseRequests' },
      { name: 'purchaseRequest', authorizedAs: 'purchaseRequests' },
      { name: 'purchaseRequestEdit', authorizedAs: 'purchaseRequests' },
      // R-019 波 3 加片二：缺料查询页面授权 `materialShortages`；新建与详情子页继承它。
      { name: 'materialShortages', authorizedAs: 'materialShortages' },
      { name: 'materialShortageNew', authorizedAs: 'materialShortages' },
      { name: 'materialShortage', authorizedAs: 'materialShortages' },
      // R-070 来料检验：新建、详情、编辑继承列表页的页面授权。
      { name: 'inspections', authorizedAs: 'inspectionOrders' },
      { name: 'inspectionNew', authorizedAs: 'inspectionOrders' },
      { name: 'inspection', authorizedAs: 'inspectionOrders' },
      { name: 'inspectionEdit', authorizedAs: 'inspectionOrders' },
      // R-071 检验侧条目 6：检验结果列表是独立页面授权，不继承检验单页。
      { name: 'inspectionResults', authorizedAs: 'inspectionResults' },
      { name: 'salesOrders', authorizedAs: 'salesOrders' },
      { name: 'salesOrderNew', authorizedAs: 'salesOrders' },
      { name: 'salesOrder', authorizedAs: 'salesOrders' },
      { name: 'salesOrderEdit', authorizedAs: 'salesOrders' },
      { name: 'salesOrderIssue', authorizedAs: 'salesOrders' },
      // RS-SAL-037 / 038：员工目标管理页；新建弹窗继承列表页授权。
      { name: 'salesTargets', authorizedAs: 'salesTargets' },
      { name: 'salesTargetNew', authorizedAs: 'salesTargets' },
      { name: 'salesTargetEdit', authorizedAs: 'salesTargets' },
      // R-022 波 2：报价单一页，新建、详情、编辑的子页继承列表页的页面授权。
      { name: 'quotations', authorizedAs: 'quotations' },
      { name: 'quotationNew', authorizedAs: 'quotations' },
      { name: 'quotation', authorizedAs: 'quotations' },
      { name: 'quotationEdit', authorizedAs: 'quotations' },
      // R-022 复刻补齐第 7 条：报价参数与报价公式各一页，弹窗继承各自的页面授权。
      { name: 'quotationParams', authorizedAs: 'quotationParams' },
      { name: 'quotationParamNew', authorizedAs: 'quotationParams' },
      { name: 'quotationParamEdit', authorizedAs: 'quotationParams' },
      { name: 'quotationFormulas', authorizedAs: 'quotationFormulas' },
      { name: 'quotationFormulaNew', authorizedAs: 'quotationFormulas' },
      { name: 'quotationFormulaEdit', authorizedAs: 'quotationFormulas' },
      // R-064：订单总台账是一张独立的页面，页面授权 id 固定为 orderLedger。
      { name: 'orderLedger', authorizedAs: 'orderLedger' },
      // R-072：业务字典维护页，页面授权 `bizDict` 只给 root；两个对话框继承它。
      { name: 'bizDict', authorizedAs: 'bizDict' },
      { name: 'bizDictNew', authorizedAs: 'bizDict' },
      { name: 'bizDictEdit', authorizedAs: 'bizDict' },
      // R-066：请款单与报销单一页，新建、详情、编辑的子页继承列表页的页面授权。
      { name: 'financeRequests', authorizedAs: 'financeRequests' },
      { name: 'financeRequestNew', authorizedAs: 'financeRequests' },
      { name: 'financeRequest', authorizedAs: 'financeRequests' },
      { name: 'financeRequestEdit', authorizedAs: 'financeRequests' },
      // R-065：支出记录、到票记录两个财务页面，子路由继承各自的页面授权。
      { name: 'expenses', authorizedAs: 'expenses' },
      { name: 'expenseNew', authorizedAs: 'expenses' },
      { name: 'expense', authorizedAs: 'expenses' },
      { name: 'expenseEdit', authorizedAs: 'expenses' },
      // R-065 FIN-019：财务侧入库追踪表（只读）。
      { name: 'deliveryTracking', authorizedAs: 'deliveryTracking' },
      { name: 'invoiceReceipts', authorizedAs: 'invoiceReceipts' },
      { name: 'invoiceReceiptNew', authorizedAs: 'invoiceReceipts' },
      { name: 'invoiceReceipt', authorizedAs: 'invoiceReceipts' },
      { name: 'invoiceReceiptEdit', authorizedAs: 'invoiceReceipts' },
      // R-065 第二片：收入、开票、应收应付对账四页，子路由继承各自的页面授权。
      { name: 'incomeRecords', authorizedAs: 'incomeRecords' },
      { name: 'incomeRecordNew', authorizedAs: 'incomeRecords' },
      { name: 'incomeRecord', authorizedAs: 'incomeRecords' },
      { name: 'incomeRecordEdit', authorizedAs: 'incomeRecords' },
      { name: 'saleInvoiceRecords', authorizedAs: 'saleInvoiceRecords' },
      { name: 'saleInvoiceRecordNew', authorizedAs: 'saleInvoiceRecords' },
      { name: 'saleInvoiceRecord', authorizedAs: 'saleInvoiceRecords' },
      { name: 'saleInvoiceRecordEdit', authorizedAs: 'saleInvoiceRecords' },
      { name: 'receivableRecons', authorizedAs: 'receivableRecons' },
      { name: 'receivableReconNew', authorizedAs: 'receivableRecons' },
      { name: 'receivableRecon', authorizedAs: 'receivableRecons' },
      { name: 'receivableReconEdit', authorizedAs: 'receivableRecons' },
      { name: 'payableRecons', authorizedAs: 'payableRecons' },
      { name: 'payableReconNew', authorizedAs: 'payableRecons' },
      { name: 'payableRecon', authorizedAs: 'payableRecons' },
      { name: 'payableReconEdit', authorizedAs: 'payableRecons' },
      { name: 'quality', authorizedAs: 'quality' },
      // R-004：独立问答页有自己的页面授权，不挂在质量页之下。
      { name: 'qualityAsk', authorizedAs: 'qualityAsk' },
      // R-001 S1：微信接入设置页，页面授权 id 固定为 wechatSettings；新建、修改与变更记录继承它。
      { name: 'wechatSettings', authorizedAs: 'wechatSettings' },
      { name: 'wechatSettingsNew', authorizedAs: 'wechatSettings' },
      { name: 'wechatSettingsEdit', authorizedAs: 'wechatSettings' },
      { name: 'wechatSettingsChanges', authorizedAs: 'wechatSettings' },
      { name: 'feedbacks', authorizedAs: 'feedback' },
      { name: 'feedbackNew', authorizedAs: 'feedback' },
      { name: 'feedbackDetail', authorizedAs: 'feedback' },
      // R-017 M5：三个审批页取 authz: 'skip'，和收件箱一样对所有登录用户开放。
      { name: 'approvalMine', authorizedAs: null },
      { name: 'approvalTasks', authorizedAs: null },
      // R-080 一期第二片：更正列表与详情继承 documentCorrections.view 页面授权，不写页面授权种子。
      { name: 'documentCorrections', authorizedAs: 'composite:documentCorrections' },
      { name: 'documentCorrectionDetail', authorizedAs: 'composite:documentCorrections' },
      { name: 'approvalDetail', authorizedAs: null },
      // 「打开单据」的预览抽屉是审批详情的子路由，同样 authz: 'skip'。
      { name: 'approvalDocumentPreview', authorizedAs: null },
      // R-023 W3-1：六个设置页用业务资源 mesSettings 授权，子路由继承；工价页另要 priceView。
      { name: 'mesWorkCenters', authorizedAs: 'composite:mesSettings' },
      { name: 'mesWorkCenterNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesWorkCenterEdit', authorizedAs: 'composite:mesSettings' },
      { name: 'mesOperations', authorizedAs: 'composite:mesSettings' },
      { name: 'mesOperationNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesOperationEdit', authorizedAs: 'composite:mesSettings' },
      { name: 'mesProcessRoutes', authorizedAs: 'composite:mesSettings' },
      { name: 'mesProcessRouteNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesProcessRouteEdit', authorizedAs: 'composite:mesSettings' },
      { name: 'mesProcessRouteSteps', authorizedAs: 'composite:mesSettings' },
      { name: 'mesDefectItems', authorizedAs: 'composite:mesSettings' },
      { name: 'mesDefectItemNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesDefectItemEdit', authorizedAs: 'composite:mesSettings' },
      { name: 'mesReportRules', authorizedAs: 'composite:mesSettings' },
      { name: 'mesReportRuleEdit', authorizedAs: 'composite:mesSettings' },
      { name: 'processDocChanges', authorizedAs: 'composite:processDocuments' },
      { name: 'mesOperationPrices', authorizedAs: 'composite:mesSettings' },
      { name: 'mesOperationPriceNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesWorkTimes', authorizedAs: 'composite:mesSettings' },
      { name: 'mesWorkTimeNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesWorkTimeEdit', authorizedAs: 'composite:mesSettings' },
      // RS-MFG-015：内部生产单是工单的上游，路由排在工单之前。
      { name: 'internalProductionOrders', authorizedAs: 'composite:internalProductionOrders' },
      { name: 'internalProductionOrderNew', authorizedAs: 'composite:internalProductionOrders' },
      { name: 'internalProductionOrder', authorizedAs: 'composite:internalProductionOrders' },
      // R-091：两个只读看板复用服务端那一个只读动作，没有单独的页面授权 id。
      // R-023 W3-4：报工列表与三个子页继承同一个业务资源授权。
      { name: 'workOrders', authorizedAs: 'composite:workOrders' },
      { name: 'workOrderNew', authorizedAs: 'composite:workOrders' },
      { name: 'workOrder', authorizedAs: 'composite:workOrders' },
      { name: 'workReports', authorizedAs: 'composite:workReports' },
      { name: 'workReportNew', authorizedAs: 'composite:workReports' },
      { name: 'workReport', authorizedAs: 'composite:workReports' },
      { name: 'workReportEdit', authorizedAs: 'composite:workReports' },
      { name: 'productionBoard', authorizedAs: 'composite:productionDashboards' },
      { name: 'productionStats', authorizedAs: 'composite:productionDashboards' },
      // R-023 W3-3：工单页进入要 workOrders.view，新建与详情子页继承同一授权。
      // R-094 整单委外：列表与新建、详情、编辑的子页继承 outsourcingOrders.view 页面授权。
      { name: 'outsourcingOrders', authorizedAs: 'composite:outsourcingOrders' },
      { name: 'outsourcingOrderNew', authorizedAs: 'composite:outsourcingOrders' },
      { name: 'outsourcingOrder', authorizedAs: 'composite:outsourcingOrders' },
      { name: 'outsourcingOrderEdit', authorizedAs: 'composite:outsourcingOrders' },
      // R-020 W3-2：领料单与退料单的子页继承各自业务资源的 view 授权。
      { name: 'productionIssueDocs', authorizedAs: 'composite:productionIssues' },
      { name: 'productionIssueDocNew', authorizedAs: 'composite:productionIssues' },
      { name: 'productionIssueDoc', authorizedAs: 'composite:productionIssues' },
      { name: 'materialReturnDocs', authorizedAs: 'composite:materialReturns' },
      { name: 'materialReturnDocNew', authorizedAs: 'composite:materialReturns' },
      { name: 'materialReturnDoc', authorizedAs: 'composite:materialReturns' },
      // R-092：单台码页直接用业务资源 productUnits 的 view，不写页面授权种子。
      { name: 'productUnits', authorizedAs: 'composite:productUnits' },
      // R-078：报表中心按主会话决定留在侧栏顶层，审批之后、系统设置之前；页面授权 id 为 reports。
      { name: 'reports', authorizedAs: 'reports' },
      // 账户安全：和「我的 API 密钥」一样只作用于当前登录人，不需要页面授权。
      { name: 'accountSecurity', authorizedAs: null },
      { name: 'apiKeysManagement', authorizedAs: null },
      // R-076：打印视图不登记页面授权，进入时按 docType 检查 print 动作。
      { name: 'docPrintQuotationView', authorizedAs: null },
      { name: 'docPrintSalesOrderView', authorizedAs: null },
      { name: 'docPrintView', authorizedAs: null },
      // 旧的双前缀打印地址只做重定向，同样不登记页面授权。
      { name: 'docPrintLegacyRedirect', authorizedAs: null },
      // R019-07：标签打印视图不登记页面授权，进入时按 items.view 与 labelTemplates.view 自检。
      { name: 'labelPrintView', authorizedAs: null },
      // The AI Agent plugin's pages, in the order the application registers them. Each child route inherits its
      // parent page's grant, so `runtimes-connect`, `skills-new` and `skills-detail` share it.
      { name: 'models', authorizedAs: 'settings:agents.services' },
      { name: 'agents', authorizedAs: 'agents' },
      { name: 'runtimes', authorizedAs: 'runtimes' },
      { name: 'runtimes-connect', authorizedAs: 'runtimes' },
      { name: 'skills', authorizedAs: 'skills' },
      { name: 'skills-new', authorizedAs: 'skills' },
      { name: 'skills-detail', authorizedAs: 'skills' },
      { name: 'usage', authorizedAs: 'usage' },
      { name: 'settingsHome', authorizedAs: null },
      { name: 'settingsUsers', authorizedAs: 'user:*' },
      { name: 'settingsUserCreate', authorizedAs: 'user:*' },
      { name: 'settingsUser', authorizedAs: 'user:*' },
      { name: 'settingsUserEdit', authorizedAs: 'user:*' },
      { name: 'settingsDepartments', authorizedAs: 'departments' },
      { name: 'settingsEmployees', authorizedAs: 'employees' },
      { name: 'settingsEmployeeDictionaries', authorizedAs: 'employeeDictionaries' },
      {
        name: 'settingsRoles',
        authorizedAs: 'settings:authorization.permission-sets',
      },
      {
        name: 'settingsRoleCreate',
        authorizedAs: 'settings:authorization.permission-sets',
      },
      {
        name: 'settingsRoleEdit',
        authorizedAs: 'settings:authorization.permission-sets',
      },
      ...[
        'settingsDefaultAccess',
        'settingsDefaultAccessCreate',
        'settingsDefaultAccessEdit',
      ].map((name) => ({
        name,
        authorizedAs: 'settings:authorization.default-access',
      })),
      {
        name: 'applicationApiKeysManagement',
        authorizedAs: 'application.api-keys',
      },
      { name: 'salesFlowStages', authorizedAs: 'salesFlowStages' },
      { name: 'salesFlowStageNew', authorizedAs: 'salesFlowStages' },
      { name: 'salesFlowStageEdit', authorizedAs: 'salesFlowStages' },
      { name: 'reminderDays', authorizedAs: 'reminderDays' },
      { name: 'notificationRules', authorizedAs: 'notificationRules' },
      { name: 'precisionSettings', authorizedAs: 'precisionSettings' },
      { name: 'docPrintTemplates', authorizedAs: 'docPrintTemplates' },
      // R019-07：标签模板维护页与两个对话框共用同一个页面授权 id。
      { name: 'labelTemplates', authorizedAs: 'labelTemplates' },
      { name: 'labelTemplateNew', authorizedAs: 'labelTemplates' },
      { name: 'labelTemplateEdit', authorizedAs: 'labelTemplates' },
      // R-132：公司信息设置页，页面授权默认只有 root。
      { name: 'companyInfo', authorizedAs: 'companyInfo' },
      { name: 'downloadCenter', authorizedAs: 'composite:reports' },
      { name: 'notificationLogs', authorizedAs: 'notification.logs' },
      { name: 'notificationTemplates', authorizedAs: 'notification.templates' },
      // A template's own address keeps the list page's grant.
      { name: 'notificationTemplate', authorizedAs: 'notification.templates' },
      // R034-01：定时任务页的页面授权 id 与插件路由的权限资源相同。
      { name: 'schedulerSchedules', authorizedAs: 'scheduler.schedules' },
      // R-079：全局操作记录查询页直接用业务资源 operationLogs.query，没有页面授权种子。
      { name: 'operationLogs', authorizedAs: 'composite:operationLogs' },
      // R-068：导入工具只在系统设置露出，页面授权 `imports` 默认只有 root。
      { name: 'imports', authorizedAs: 'imports' },
      { name: 'databaseExplorer', authorizedAs: 'database-explorer' },
    ]);
  });

  it('includes database browsing and supports business settings registration', async () => {
    // The built-in database browser and the prepared business administration join the settings home.
    expect(
      pagePaths(resolveRoutes().routes).filter((path) =>
        path.startsWith('/settings'),
      ),
    ).toEqual([
      '/settings',
      '/settings/users',
      '/settings/users/create',
      '/settings/users/:userId',
      '/settings/users/:userId/edit',
      '/settings/departments',
      '/settings/employees',
      '/settings/employees/dictionaries',
      '/settings/roles',
      '/settings/roles/create',
      '/settings/roles/:key/edit',
      '/settings/default-access',
      '/settings/default-access/create',
      '/settings/default-access/:key/edit',
      '/settings/api-keys',
      '/settings/sales-flow-stages',
      '/settings/sales-flow-stages/new',
      '/settings/sales-flow-stages/:stageId/edit',
      '/settings/reminder-days',
      '/settings/notification-rules',
      '/settings/precision',
      '/settings/doc-print-templates',
      '/settings/label-templates',
      '/settings/label-templates/new',
      '/settings/label-templates/:templateId/edit',
      '/settings/company-info',
      '/settings/download-center',
      '/settings/notifications/logs',
      '/settings/notifications/templates',
      '/settings/notifications/templates/:templateId',
      '/settings/notifications/schedules',
      '/settings/operation-logs',
      '/settings/imports',
      '/settings/database-explorer',
    ]);
    const built = resolveAppClientContributions([
      {
        packageName: '@nocobase/app-template-default',
        routes: applicationRoutes,
        source: 'application',
      },
    ]);
    expect(pageAuthorizations(built.routes)).toEqual([
      { name: 'home', authorizedAs: null },
      { name: 'retiredPartners', authorizedAs: null },
      { name: 'inbox', authorizedAs: null },
      // 人事的班次定义（R-025）与客户与供应商（R-014）：页面授权 id 见《基座ERP前端设计》1.3，
      // 各自的路由对话框与抽屉继承列表页的授权。
      { name: 'shifts', authorizedAs: 'shifts' },
      { name: 'shiftNew', authorizedAs: 'shifts' },
      { name: 'shiftEdit', authorizedAs: 'shifts' },
      { name: 'shiftCopy', authorizedAs: 'shifts' },
      // R-096 第三片：CRM 客户页；新建与详情对话框继承列表页的页面授权。
      { name: 'customers', authorizedAs: 'customers' },
      { name: 'customerNew', authorizedAs: 'customers' },
      { name: 'customerDetail', authorizedAs: 'customers' },
      { name: 'customerEdit', authorizedAs: 'customers' },
      // R-071 第 3 条：联系记录、客户跟进与报表三张页面，各一条页面授权。
      { name: 'contactRecords', authorizedAs: 'customerContacts' },
      { name: 'followUps', authorizedAs: 'followUps' },
      { name: 'contactRecordReports', authorizedAs: 'contactRecordReports' },
      // R-096 第四片：供应商管理页；新建与详情对话框继承列表页的页面授权。
      { name: 'suppliers', authorizedAs: 'suppliers' },
      { name: 'supplierNew', authorizedAs: 'suppliers' },
      { name: 'supplierDetail', authorizedAs: 'suppliers' },
      { name: 'supplierEdit', authorizedAs: 'suppliers' },
      // 物料与库存（《基座ERP前端设计》1.3，R-020 页面片）：库存查询、入库单、出库单、仓库各一个页面授权 id；
      // 入库单、出库单的新建、详情、编辑是盖在列表上的子页，仓库的新建、编辑是对话框，都继承列表页的授权。
      { name: 'stock', authorizedAs: 'stock' },
      // RS-INV-029 / 030：两张查询页各自有页面授权 id，沿用 inventory.stockView 读数据。
      { name: 'batchQuery', authorizedAs: 'batchQuery' },
      { name: 'slowMoving', authorizedAs: 'slowMoving' },
      { name: 'inboundOrders', authorizedAs: 'inboundOrders' },
      { name: 'inboundOrderNew', authorizedAs: 'inboundOrders' },
      { name: 'inboundOrderDetail', authorizedAs: 'inboundOrders' },
      { name: 'inboundOrderEdit', authorizedAs: 'inboundOrders' },
      { name: 'outboundOrders', authorizedAs: 'outboundOrders' },
      { name: 'outboundOrderNew', authorizedAs: 'outboundOrders' },
      { name: 'outboundOrderDetail', authorizedAs: 'outboundOrders' },
      { name: 'outboundOrderEdit', authorizedAs: 'outboundOrders' },
      { name: 'warehouses', authorizedAs: 'warehouses' },
      { name: 'warehouseNew', authorizedAs: 'warehouses' },
      { name: 'warehouseEdit', authorizedAs: 'warehouses' },
      // R-020 波 2：盘点单与调拨单的子页继承各自列表页的页面授权。
      { name: 'stocktakings', authorizedAs: 'stocktakings' },
      { name: 'stocktakingNew', authorizedAs: 'stocktakings' },
      { name: 'stocktaking', authorizedAs: 'stocktakings' },
      { name: 'stocktakingEdit', authorizedAs: 'stocktakings' },
      { name: 'transfers', authorizedAs: 'transfers' },
      { name: 'transferNew', authorizedAs: 'transfers' },
      { name: 'transfer', authorizedAs: 'transfers' },
      { name: 'transferEdit', authorizedAs: 'transfers' },
      // R-020 波 2 加片二：退货单的新建、详情是盖在列表上的子页，继承各自列表页的授权。
      { name: 'purchaseReturns', authorizedAs: 'purchaseReturns' },
      { name: 'purchaseReturnNew', authorizedAs: 'purchaseReturns' },
      { name: 'purchaseReturn', authorizedAs: 'purchaseReturns' },
      { name: 'salesReturns', authorizedAs: 'salesReturns' },
      { name: 'salesReturnNew', authorizedAs: 'salesReturns' },
      { name: 'salesReturn', authorizedAs: 'salesReturns' },
      // 物料与库存的物料（R-019）：三个标签共用一条路由，页面授权 `items`，对话框与抽屉继承列表页的授权。
      { name: 'items', authorizedAs: 'items' },
      { name: 'itemNew', authorizedAs: 'items' },
      { name: 'itemDetail', authorizedAs: 'items' },
      { name: 'itemEdit', authorizedAs: 'items' },
      { name: 'processDocumentNew', authorizedAs: 'items' },
      { name: 'unitNew', authorizedAs: 'items' },
      { name: 'unitEdit', authorizedAs: 'items' },
      { name: 'categoryNew', authorizedAs: 'items' },
      { name: 'categoryEdit', authorizedAs: 'items' },
      // R-019 波 2：BOM 页，页面授权 `boms`；新建、详情、编辑的子页继承列表页的授权。
      { name: 'boms', authorizedAs: 'boms' },
      { name: 'bomNew', authorizedAs: 'boms' },
      { name: 'bom', authorizedAs: 'boms' },
      { name: 'bomEdit', authorizedAs: 'boms' },
      // R-071 条目 10 / R-015：供应商报价页，页面授权 `supplierQuotations`；
      // 新建弹窗继承列表页的授权。
      { name: 'supplierQuotations', authorizedAs: 'supplierQuotations' },
      { name: 'supplierQuotationNew', authorizedAs: 'supplierQuotations' },
      // 采购订单（R-021）与销售订单（R-022）：页面授权 id 见《基座ERP前端设计》1.3，
      // 新建、详情、编辑的子页与生成出入库单的对话框继承列表页的授权。
      { name: 'purchaseOrders', authorizedAs: 'purchaseOrders' },
      { name: 'purchaseOrderNew', authorizedAs: 'purchaseOrders' },
      { name: 'purchaseOrder', authorizedAs: 'purchaseOrders' },
      { name: 'purchaseOrderEdit', authorizedAs: 'purchaseOrders' },
      { name: 'purchaseOrderReceipt', authorizedAs: 'purchaseOrders' },
      { name: 'purchaseRequests', authorizedAs: 'purchaseRequests' },
      { name: 'purchaseRequestNew', authorizedAs: 'purchaseRequests' },
      { name: 'purchaseRequest', authorizedAs: 'purchaseRequests' },
      { name: 'purchaseRequestEdit', authorizedAs: 'purchaseRequests' },
      // R-019 波 3 加片二：缺料查询页面授权 `materialShortages`；新建与详情子页继承它。
      { name: 'materialShortages', authorizedAs: 'materialShortages' },
      { name: 'materialShortageNew', authorizedAs: 'materialShortages' },
      { name: 'materialShortage', authorizedAs: 'materialShortages' },
      // R-070 来料检验：新建、详情、编辑继承列表页的页面授权。
      { name: 'inspections', authorizedAs: 'inspectionOrders' },
      { name: 'inspectionNew', authorizedAs: 'inspectionOrders' },
      { name: 'inspection', authorizedAs: 'inspectionOrders' },
      { name: 'inspectionEdit', authorizedAs: 'inspectionOrders' },
      // R-071 检验侧条目 6：检验结果列表是独立页面授权，不继承检验单页。
      { name: 'inspectionResults', authorizedAs: 'inspectionResults' },
      { name: 'salesOrders', authorizedAs: 'salesOrders' },
      { name: 'salesOrderNew', authorizedAs: 'salesOrders' },
      { name: 'salesOrder', authorizedAs: 'salesOrders' },
      { name: 'salesOrderEdit', authorizedAs: 'salesOrders' },
      { name: 'salesOrderIssue', authorizedAs: 'salesOrders' },
      // RS-SAL-037 / 038：员工目标管理页；新建弹窗继承列表页授权。
      { name: 'salesTargets', authorizedAs: 'salesTargets' },
      { name: 'salesTargetNew', authorizedAs: 'salesTargets' },
      { name: 'salesTargetEdit', authorizedAs: 'salesTargets' },
      // R-022 波 2：报价单一页，新建、详情、编辑的子页继承列表页的页面授权。
      { name: 'quotations', authorizedAs: 'quotations' },
      { name: 'quotationNew', authorizedAs: 'quotations' },
      { name: 'quotation', authorizedAs: 'quotations' },
      { name: 'quotationEdit', authorizedAs: 'quotations' },
      // R-022 复刻补齐第 7 条：报价参数与报价公式各一页，弹窗继承各自的页面授权。
      { name: 'quotationParams', authorizedAs: 'quotationParams' },
      { name: 'quotationParamNew', authorizedAs: 'quotationParams' },
      { name: 'quotationParamEdit', authorizedAs: 'quotationParams' },
      { name: 'quotationFormulas', authorizedAs: 'quotationFormulas' },
      { name: 'quotationFormulaNew', authorizedAs: 'quotationFormulas' },
      { name: 'quotationFormulaEdit', authorizedAs: 'quotationFormulas' },
      // R-064：订单总台账是一张独立的页面，页面授权 id 固定为 orderLedger。
      { name: 'orderLedger', authorizedAs: 'orderLedger' },
      // R-072：业务字典维护页，页面授权 `bizDict` 只给 root；两个对话框继承它。
      { name: 'bizDict', authorizedAs: 'bizDict' },
      { name: 'bizDictNew', authorizedAs: 'bizDict' },
      { name: 'bizDictEdit', authorizedAs: 'bizDict' },
      // R-066：请款单与报销单一页，新建、详情、编辑的子页继承列表页的页面授权。
      { name: 'financeRequests', authorizedAs: 'financeRequests' },
      { name: 'financeRequestNew', authorizedAs: 'financeRequests' },
      { name: 'financeRequest', authorizedAs: 'financeRequests' },
      { name: 'financeRequestEdit', authorizedAs: 'financeRequests' },
      // R-065：支出记录、到票记录两个财务页面，子路由继承各自的页面授权。
      { name: 'expenses', authorizedAs: 'expenses' },
      { name: 'expenseNew', authorizedAs: 'expenses' },
      { name: 'expense', authorizedAs: 'expenses' },
      { name: 'expenseEdit', authorizedAs: 'expenses' },
      // R-065 FIN-019：财务侧入库追踪表（只读）。
      { name: 'deliveryTracking', authorizedAs: 'deliveryTracking' },
      { name: 'invoiceReceipts', authorizedAs: 'invoiceReceipts' },
      { name: 'invoiceReceiptNew', authorizedAs: 'invoiceReceipts' },
      { name: 'invoiceReceipt', authorizedAs: 'invoiceReceipts' },
      { name: 'invoiceReceiptEdit', authorizedAs: 'invoiceReceipts' },
      // R-065 第二片：收入、开票、应收应付对账四页，子路由继承各自的页面授权。
      { name: 'incomeRecords', authorizedAs: 'incomeRecords' },
      { name: 'incomeRecordNew', authorizedAs: 'incomeRecords' },
      { name: 'incomeRecord', authorizedAs: 'incomeRecords' },
      { name: 'incomeRecordEdit', authorizedAs: 'incomeRecords' },
      { name: 'saleInvoiceRecords', authorizedAs: 'saleInvoiceRecords' },
      { name: 'saleInvoiceRecordNew', authorizedAs: 'saleInvoiceRecords' },
      { name: 'saleInvoiceRecord', authorizedAs: 'saleInvoiceRecords' },
      { name: 'saleInvoiceRecordEdit', authorizedAs: 'saleInvoiceRecords' },
      { name: 'receivableRecons', authorizedAs: 'receivableRecons' },
      { name: 'receivableReconNew', authorizedAs: 'receivableRecons' },
      { name: 'receivableRecon', authorizedAs: 'receivableRecons' },
      { name: 'receivableReconEdit', authorizedAs: 'receivableRecons' },
      { name: 'payableRecons', authorizedAs: 'payableRecons' },
      { name: 'payableReconNew', authorizedAs: 'payableRecons' },
      { name: 'payableRecon', authorizedAs: 'payableRecons' },
      { name: 'payableReconEdit', authorizedAs: 'payableRecons' },
      { name: 'quality', authorizedAs: 'quality' },
      // R-004：独立问答页有自己的页面授权，不挂在质量页之下。
      { name: 'qualityAsk', authorizedAs: 'qualityAsk' },
      // R-001 S1：微信接入设置页，页面授权 id 固定为 wechatSettings；新建、修改与变更记录继承它。
      { name: 'wechatSettings', authorizedAs: 'wechatSettings' },
      { name: 'wechatSettingsNew', authorizedAs: 'wechatSettings' },
      { name: 'wechatSettingsEdit', authorizedAs: 'wechatSettings' },
      { name: 'wechatSettingsChanges', authorizedAs: 'wechatSettings' },
      { name: 'feedbacks', authorizedAs: 'feedback' },
      { name: 'feedbackNew', authorizedAs: 'feedback' },
      { name: 'feedbackDetail', authorizedAs: 'feedback' },
      // R-017 M5：三个审批页取 authz: 'skip'，和收件箱一样对所有登录用户开放。
      { name: 'approvalMine', authorizedAs: null },
      { name: 'approvalTasks', authorizedAs: null },
      // R-080 一期第二片：更正列表与详情继承 documentCorrections.view 页面授权，不写页面授权种子。
      { name: 'documentCorrections', authorizedAs: 'composite:documentCorrections' },
      { name: 'documentCorrectionDetail', authorizedAs: 'composite:documentCorrections' },
      { name: 'approvalDetail', authorizedAs: null },
      // 「打开单据」的预览抽屉是审批详情的子路由，同样 authz: 'skip'。
      { name: 'approvalDocumentPreview', authorizedAs: null },
      // R-023 W3-1：六个设置页用业务资源 mesSettings 授权，子路由继承；工价页另要 priceView。
      { name: 'mesWorkCenters', authorizedAs: 'composite:mesSettings' },
      { name: 'mesWorkCenterNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesWorkCenterEdit', authorizedAs: 'composite:mesSettings' },
      { name: 'mesOperations', authorizedAs: 'composite:mesSettings' },
      { name: 'mesOperationNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesOperationEdit', authorizedAs: 'composite:mesSettings' },
      { name: 'mesProcessRoutes', authorizedAs: 'composite:mesSettings' },
      { name: 'mesProcessRouteNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesProcessRouteEdit', authorizedAs: 'composite:mesSettings' },
      { name: 'mesProcessRouteSteps', authorizedAs: 'composite:mesSettings' },
      { name: 'mesDefectItems', authorizedAs: 'composite:mesSettings' },
      { name: 'mesDefectItemNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesDefectItemEdit', authorizedAs: 'composite:mesSettings' },
      { name: 'mesReportRules', authorizedAs: 'composite:mesSettings' },
      { name: 'mesReportRuleEdit', authorizedAs: 'composite:mesSettings' },
      { name: 'processDocChanges', authorizedAs: 'composite:processDocuments' },
      { name: 'mesOperationPrices', authorizedAs: 'composite:mesSettings' },
      { name: 'mesOperationPriceNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesWorkTimes', authorizedAs: 'composite:mesSettings' },
      { name: 'mesWorkTimeNew', authorizedAs: 'composite:mesSettings' },
      { name: 'mesWorkTimeEdit', authorizedAs: 'composite:mesSettings' },
      // RS-MFG-015：内部生产单是工单的上游，路由排在工单之前。
      { name: 'internalProductionOrders', authorizedAs: 'composite:internalProductionOrders' },
      { name: 'internalProductionOrderNew', authorizedAs: 'composite:internalProductionOrders' },
      { name: 'internalProductionOrder', authorizedAs: 'composite:internalProductionOrders' },
      // R-091：两个只读看板复用服务端那一个只读动作，没有单独的页面授权 id。
      // R-023 W3-4：报工列表与三个子页继承同一个业务资源授权。
      { name: 'workOrders', authorizedAs: 'composite:workOrders' },
      { name: 'workOrderNew', authorizedAs: 'composite:workOrders' },
      { name: 'workOrder', authorizedAs: 'composite:workOrders' },
      { name: 'workReports', authorizedAs: 'composite:workReports' },
      { name: 'workReportNew', authorizedAs: 'composite:workReports' },
      { name: 'workReport', authorizedAs: 'composite:workReports' },
      { name: 'workReportEdit', authorizedAs: 'composite:workReports' },
      { name: 'productionBoard', authorizedAs: 'composite:productionDashboards' },
      { name: 'productionStats', authorizedAs: 'composite:productionDashboards' },
      // R-023 W3-3：工单页进入要 workOrders.view，新建与详情子页继承同一授权。
      // R-094 整单委外：列表与新建、详情、编辑的子页继承 outsourcingOrders.view 页面授权。
      { name: 'outsourcingOrders', authorizedAs: 'composite:outsourcingOrders' },
      { name: 'outsourcingOrderNew', authorizedAs: 'composite:outsourcingOrders' },
      { name: 'outsourcingOrder', authorizedAs: 'composite:outsourcingOrders' },
      { name: 'outsourcingOrderEdit', authorizedAs: 'composite:outsourcingOrders' },
      // R-020 W3-2：领料单与退料单的子页继承各自业务资源的 view 授权。
      { name: 'productionIssueDocs', authorizedAs: 'composite:productionIssues' },
      { name: 'productionIssueDocNew', authorizedAs: 'composite:productionIssues' },
      { name: 'productionIssueDoc', authorizedAs: 'composite:productionIssues' },
      { name: 'materialReturnDocs', authorizedAs: 'composite:materialReturns' },
      { name: 'materialReturnDocNew', authorizedAs: 'composite:materialReturns' },
      { name: 'materialReturnDoc', authorizedAs: 'composite:materialReturns' },
      // R-092：单台码页直接用业务资源 productUnits 的 view，不写页面授权种子。
      { name: 'productUnits', authorizedAs: 'composite:productUnits' },
      // R-078：报表中心按主会话决定留在侧栏顶层，审批之后、系统设置之前；页面授权 id 为 reports。
      { name: 'reports', authorizedAs: 'reports' },
      // 账户安全：和「我的 API 密钥」一样只作用于当前登录人，不需要页面授权。
      { name: 'accountSecurity', authorizedAs: null },
      { name: 'apiKeysManagement', authorizedAs: null },
      // R-076：打印视图不登记页面授权，进入时按 docType 检查 print 动作。
      { name: 'docPrintQuotationView', authorizedAs: null },
      { name: 'docPrintSalesOrderView', authorizedAs: null },
      { name: 'docPrintView', authorizedAs: null },
      // 旧的双前缀打印地址只做重定向，同样不登记页面授权。
      { name: 'docPrintLegacyRedirect', authorizedAs: null },
      // R019-07：标签打印视图不登记页面授权，进入时按 items.view 与 labelTemplates.view 自检。
      { name: 'labelPrintView', authorizedAs: null },
      { name: 'models', authorizedAs: 'settings:agents.services' },
      { name: 'agents', authorizedAs: 'agents' },
      { name: 'runtimes', authorizedAs: 'runtimes' },
      { name: 'runtimes-connect', authorizedAs: 'runtimes' },
      { name: 'skills', authorizedAs: 'skills' },
      { name: 'skills-new', authorizedAs: 'skills' },
      { name: 'skills-detail', authorizedAs: 'skills' },
      { name: 'usage', authorizedAs: 'usage' },
      { name: 'settingsHome', authorizedAs: null },
      { name: 'settingsUsers', authorizedAs: 'user:*' },
      { name: 'settingsUserCreate', authorizedAs: 'user:*' },
      { name: 'settingsUser', authorizedAs: 'user:*' },
      { name: 'settingsUserEdit', authorizedAs: 'user:*' },
      { name: 'settingsDepartments', authorizedAs: 'departments' },
      { name: 'settingsEmployees', authorizedAs: 'employees' },
      { name: 'settingsEmployeeDictionaries', authorizedAs: 'employeeDictionaries' },
      {
        name: 'settingsRoles',
        authorizedAs: 'settings:authorization.permission-sets',
      },
      {
        name: 'settingsRoleCreate',
        authorizedAs: 'settings:authorization.permission-sets',
      },
      {
        name: 'settingsRoleEdit',
        authorizedAs: 'settings:authorization.permission-sets',
      },
      ...[
        'settingsDefaultAccess',
        'settingsDefaultAccessCreate',
        'settingsDefaultAccessEdit',
      ].map((name) => ({
        name,
        authorizedAs: 'settings:authorization.default-access',
      })),
      {
        name: 'applicationApiKeysManagement',
        authorizedAs: 'application.api-keys',
      },
      { name: 'salesFlowStages', authorizedAs: 'salesFlowStages' },
      { name: 'salesFlowStageNew', authorizedAs: 'salesFlowStages' },
      { name: 'salesFlowStageEdit', authorizedAs: 'salesFlowStages' },
      { name: 'reminderDays', authorizedAs: 'reminderDays' },
      { name: 'notificationRules', authorizedAs: 'notificationRules' },
      { name: 'precisionSettings', authorizedAs: 'precisionSettings' },
      { name: 'docPrintTemplates', authorizedAs: 'docPrintTemplates' },
      // R019-07：标签模板维护页与两个对话框共用同一个页面授权 id。
      { name: 'labelTemplates', authorizedAs: 'labelTemplates' },
      { name: 'labelTemplateNew', authorizedAs: 'labelTemplates' },
      { name: 'labelTemplateEdit', authorizedAs: 'labelTemplates' },
      // R-132：公司信息设置页，页面授权默认只有 root。
      { name: 'companyInfo', authorizedAs: 'companyInfo' },
      { name: 'downloadCenter', authorizedAs: 'composite:reports' },
      { name: 'notificationLogs', authorizedAs: 'notification.logs' },
      { name: 'notificationTemplates', authorizedAs: 'notification.templates' },
      // A template's own address keeps the list page's grant.
      { name: 'notificationTemplate', authorizedAs: 'notification.templates' },
      // R034-01：定时任务页的页面授权 id 与插件路由的权限资源相同。
      { name: 'schedulerSchedules', authorizedAs: 'scheduler.schedules' },
      // R-079：全局操作记录查询页直接用业务资源 operationLogs.query，没有页面授权种子。
      { name: 'operationLogs', authorizedAs: 'composite:operationLogs' },
      // R-068：导入工具只在系统设置露出，页面授权 `imports` 默认只有 root。
      { name: 'imports', authorizedAs: 'imports' },
      { name: 'databaseExplorer', authorizedAs: 'database-explorer' },
    ]);
    for (const loader of componentLoadersIn(built.routes))
      await expect(loader()).resolves.toMatchObject({
        default: expect.any(Function),
      });
  });

  it('keeps the inbox out of the application navigation', () => {
    // The inbox is reached from the header's inbox button, so it deliberately declares no menu entry.
    expect(
      applicationRoutes[0].routes.find((route) => route.name === 'inbox'),
    ).not.toHaveProperty('navigation');
  });
});

/** This application's own contribution, registered the way the client runtime registers it. */
function resolveRoutes() {
  return resolveAppClientContributions([
    {
      packageName: '@nocobase/app-template-default',
      routes: applicationRoutes,
      source: 'application',
    },
  ]);
}

/**
 * The paths of the pages a route tree registers. A menu group names no component, so it carries no path of its own
 * and inherits its parent's — filtering on `componentLoader` is what keeps that inherited path out of the list.
 */
function pagePaths(routes: readonly AppClientRegisteredRoute[]): string[] {
  return routes.flatMap((route) => [
    ...(route.componentLoader ? [route.path] : []),
    ...pagePaths(route.children ?? []),
  ]);
}

/** Every page loader in a tree, at any depth. */
function componentLoadersIn(
  routes: readonly AppClientRegisteredRoute[],
): AppClientRouteComponentLoader[] {
  return routes.flatMap((route) => [
    ...(route.componentLoader ? [route.componentLoader] : []),
    ...componentLoadersIn(route.children ?? []),
  ]);
}

/** Page authorization comes directly from the registered tree. */
function pageAuthorizations(
  routes: readonly AppClientRegisteredRoute[],
): { name: string; authorizedAs: string | null }[] {
  return routes.flatMap((route) => [
    ...(route.componentLoader && route.auth === 'required'
      ? [
          {
            name: route.name,
            authorizedAs:
              route.authz === 'skip'
                ? null
                : route.authz === 'unrestricted'
                  ? 'unrestricted'
                  : route.authz.resource.type === 'page'
                    ? route.authz.resource.id
                    : `${route.authz.resource.type}:${route.authz.resource.id}`,
          },
        ]
      : []),
    ...pageAuthorizations(route.children ?? []),
  ]);
}

describe('MES settings route actions', () => {
  it('gates the five setting pages on mesSettings.view and the price page on priceView', () => {
    const walk = (routes: readonly any[]): any[] =>
      routes.flatMap((route) => [route, ...walk(route.children ?? [])]);
    const flattened = walk(resolveRoutes().routes);
    const find = (name: string) => {
      const route = flattened.find((item) => item.name === name);
      expect(route, `${name} is missing`).toBeDefined();
      return route!;
    };
    for (const name of [
      'mesWorkCenters',
      'mesOperations',
      'mesProcessRoutes',
      'mesDefectItems',
      'mesReportRules',
    ])
      expect(find(name).authz).toEqual({
        resource: { type: 'composite', id: 'mesSettings' },
        action: 'view',
      });
    expect(find('mesOperationPrices').authz).toEqual({
      resource: { type: 'composite', id: 'mesSettings' },
      action: 'priceView',
    });
    // R-067 近期变更页直接用业务资源授权，不写页面授权种子。
    expect(find('processDocChanges').authz).toEqual({
      resource: { type: 'composite', id: 'processDocuments' },
      action: 'view',
    });
  });
});

describe('R-080 correction pages route', () => {
  it('puts the correction list beside approvals and gates it on documentCorrections.view', () => {
    const walk = (routes: readonly any[]): any[] =>
      routes.flatMap((route) => [route, ...walk(route.children ?? [])]);
    const flattened = walk(resolveRoutes().routes);
    const group = flattened.find((route) => route.name === 'approvals');
    const page = flattened.find((route) => route.name === 'documentCorrections');
    const detail = flattened.find(
      (route) => route.name === 'documentCorrectionDetail',
    );
    expect(page).toBeDefined();
    expect(page?.authz).toEqual({
      resource: { type: 'composite', id: 'documentCorrections' },
      action: 'view',
    });
    expect(page?.path).toBe('/document-corrections');
    expect(page?.navigation?.title).toBe('navigation.documentCorrections');
    expect(group?.children?.map((child: any) => child.name)).toContain(
      'documentCorrections',
    );
    expect(detail?.path).toBe('/document-corrections/:id');
  });
});

describe('R-079 operation log route', () => {
  it('gates the global query page on operationLogs.query and places it in system settings', () => {
    const walk = (routes: readonly any[]): any[] =>
      routes.flatMap((route) => [route, ...walk(route.children ?? [])]);
    const flattened = walk(resolveRoutes().routes);
    const page = flattened.find((route) => route.name === 'operationLogs');
    expect(page).toBeDefined();
    expect(page?.authz).toEqual({
      resource: { type: 'composite', id: 'operationLogs' },
      action: 'query',
    });
    // 路由自己声明 /operation-logs，设置外壳补上 /settings 这一段。
    expect(page?.path).toBe('/settings/operation-logs');
    // 解析后 parent 已经被设置外壳收进树里，直接核对它在 settingsSystem 分类下。
    const settings = flattened.find(
      (route) => route.name === 'settingsSystem',
    );
    expect(settings?.children?.map((child: any) => child.name)).toContain(
      'operationLogs',
    );
    expect(page?.navigation?.title).toBe('navigation.operationLogs');
  });
});
