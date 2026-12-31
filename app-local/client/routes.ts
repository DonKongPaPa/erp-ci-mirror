import databaseExplorerRoutes from './pages/settings/database-explorer/routes.js';
import { createAppClientConfig } from '@nocobase/app-client';
import { readAppClientRuntimeConfig } from '@nocobase/app-client/runtime';
import { includeNotificationTemplateRoutes } from './pages/settings/notification-routes.js';
import notificationLogRoutes from './pages/settings/notification-log-routes.js';
import schedulerScheduleRoutes from './pages/settings/scheduler-schedules-routes.js';
import operationLogRoutes from './pages/settings/operation-log-routes.js';
import { ITEMS_PAGE_ID } from './pages/items/page-id.js';
import { BOMS_PAGE_ID } from './pages/boms/page-id.js';
import { BIZ_DICT_PAGE_ID } from './pages/biz-dict/page-id.js';
import { PURCHASE_ORDERS_PAGE_ID } from './pages/purchase-orders/page-id.js';
import { PURCHASE_REQUESTS_PAGE_ID } from './pages/purchase-requests/page-id.js';
import { INSPECTIONS_PAGE_ID } from './pages/inspections/page-id.js';
import { INSPECTION_RESULTS_PAGE_ID } from './pages/inspection-results/page-id.js';
import { MATERIAL_SHORTAGES_PAGE_ID } from './pages/material-shortages/page-id.js';
import { PRODUCT_UNITS_PATH } from './pages/product-units/page-id.js';
import { FINANCE_REQUESTS_PAGE_ID } from './pages/finance-requests/page-id.js';
import { REPORTS_PAGE_ID } from './pages/reports/page-id.js';
import { OUTSOURCING_ORDERS_PAGE_ID } from './pages/outsourcing-orders/page-id.js';
import { SALES_ORDERS_PAGE_ID } from './pages/sales-orders/page-id.js';
import { SALES_TARGETS_PAGE_ID } from './pages/sales-targets/page-id.js';
import { QUOTATIONS_PAGE_ID } from './pages/quotations/page-id.js';
import { QUOTATION_PARAMS_PAGE_ID } from './pages/quotation-params/page-id.js';
import { QUOTATION_FORMULAS_PAGE_ID } from './pages/quotation-formulas/page-id.js';
import { ORDER_LEDGER_PAGE_ID } from './pages/order-ledger/page-id.js';
import { CUSTOMERS_PAGE_ID } from './pages/customers/page-id.js';
import {
  CONTACT_RECORD_REPORTS_PAGE_ID,
  CONTACT_RECORDS_PAGE_ID,
  FOLLOW_UPS_PAGE_ID,
} from './pages/contact-records/page-id.js';
import { SUPPLIERS_PAGE_ID } from './pages/suppliers/page-id.js';
import { SUPPLIER_QUOTATIONS_PAGE_ID } from './pages/supplier-quotations/page-id.js';
import { SHIFTS_PAGE_ID } from './pages/shifts/page-id.js';
import {
  INBOUND_ORDERS_PAGE_ID,
  OUTBOUND_ORDERS_PAGE_ID,
  STOCK_PAGE_ID,
} from './pages/stock-docs/page-id.js';
import {
  BATCH_QUERY_PAGE_ID,
  SLOW_MOVING_PAGE_ID,
} from './pages/stock/page-id.js';
import { WAREHOUSES_PAGE_ID } from './pages/warehouses/page-id.js';
import { STOCKTAKINGS_PAGE_ID } from './pages/stocktaking/page-id.js';
import { TRANSFERS_PAGE_ID } from './pages/transfer/page-id.js';
import { PURCHASE_RETURNS, SALES_RETURNS } from './pages/returns/page-id.js';
import {
  DELIVERY_TRACKING_PAGE_ID,
  EXPENSES_PAGE_ID,
  INVOICE_RECEIPTS_PAGE_ID,
} from './pages/finance/page-id.js';
import {
  INCOME_RECORDS_PAGE_ID,
  SALE_INVOICE_RECORDS_PAGE_ID,
  RECEIVABLE_RECONS_PAGE_ID,
  PAYABLE_RECONS_PAGE_ID,
} from './pages/reconciliation/page-id.js';
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  Archive,
  BookOpen,
  Banknote,
  Barcode,
  BadgePercent,
  Boxes,
  Coins,
  FileCheck2,
  Bot,
  ChartColumn,
  ChartGantt,
  ChartNoAxesCombined,
  ChartPie,
  ClipboardCheck,
  ClipboardList,
  Contact,
  ListOrdered,
  ClipboardPenLine,
  Clock,
  Hourglass,
  CalendarClock,
  Cog,
  Cpu,
  CircleDollarSign,
  Factory,
  FilePenLine,
  FilePlus2,
  HardHat,
  Hammer,
  HandCoins,
  History,
  Home,
  IdCard,
  Inbox,
  ListChecks,
  MessageSquareText,
  MessageSquareWarning,
  MessagesSquare,
  MonitorSmartphone,
  Network,
  Package,
  PackageCheck,
  PackageMinus,
  Receipt,
  PackageSearch,
  ReceiptText,
  RotateCcw,
  Route,
  Ruler,
  ScanLine,
  Sigma,
  Sparkles,
  ShieldAlert,
  SlidersHorizontal,
  ShieldCheck,
  ShoppingCart,
  Store,
  Table2,
  Tags,
  TableProperties,
  Target,
  Undo2,
  Users,
  WalletCards,
  Warehouse,
  Wrench,
  Wallet,
  TriangleAlert,
  Truck,
} from 'lucide-react';
import {
  agentsRoute,
  modelsRoute,
  runtimesRoute,
  skillsRoute,
  usageRoute,
} from '@nocobase/app-plugin-agents/client/routes';
import {
  loadFeedbackDetailModule,
  loadFeedbackNewModule,
} from './pages/feedbacks/preload.js';
import { FEEDBACK_PAGE_ID } from './pages/feedbacks/page-id.js';
import { WECHAT_SETTINGS_PAGE_ID } from './pages/wechat-settings/page-id.js';
import settingsShellRoutes from './pages/settings/shell-routes.js';
import systemSettingsRoutes from './pages/settings/routes.js';
import importRoutes from './pages/settings/imports/routes.js';
import {
  defineAppRoutes,
  type AppClientRouteContribution,
} from '@nocobase/app-client/plugins';

const appRoutes: AppClientRouteContribution = defineAppRoutes([
  {
    // Every signed-in user reaches the landing page. `authz: 'skip'` takes it out of page authorization entirely, so
    // no permission change can leave a user signed in with nowhere to land.
    authz: 'skip',
    auth: 'required',
    componentLoader: () => import('./pages/home/index.js'),
    name: 'home',
    navigation: { title: 'navigation.home', icon: Home },
    path: '/',
  },
  {
    // R-014 的旧往来单位页已删：显式命中旧地址并渲染 NotFound，
    // 不交给框架的通配路由把 /partners 重定向到首页。
    authz: 'skip',
    auth: 'required',
    componentLoader: () => import('./pages/not-found.js'),
    name: 'retiredPartners',
    path: '/partners',
  },
  {
    // Declares no navigation, so the application decides where its entry goes (for example a sidebar item with an
    // unread badge). The plugin's API answers each person's own messages only, so the page needs no authorization of
    // its own.
    authz: 'skip',
    auth: 'required',
    componentLoader: () => import('./pages/inbox.js'),
    name: 'inbox',
    path: '/inbox',
  },
  {
    // 人事（《基座ERP前端设计》第一节）：可折叠的分组。现在只有班次定义一页；员工、部门从系统设置
    // 挪进来是另一片（设计 1.4），到时直接加进这个分组，路径与页面授权 id 都不变。
    auth: 'required',
    name: 'hr',
    navigation: { title: 'navigation.hr', icon: IdCard },
    children: [
      {
        // R-025 班次定义：页面授权 `shifts` 默认只给 root；打开之后读、写再分 shifts 的 view / manage。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: SHIFTS_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.shifts' },
        componentLoader: () => import('./pages/shifts/index.js'),
        name: 'shifts',
        navigation: { title: 'navigation.shifts', icon: Clock },
        path: '/shifts',
        // 新建、编辑、复制新建都是路由上的对话框，从这一页继承授权。
        children: [
          {
            componentLoader: () => import('./pages/shifts/new.js'),
            name: 'shiftNew',
            path: 'new',
            presentation: { kind: 'dialog', title: 'shifts.form.newTitle' },
          },
          {
            componentLoader: () => import('./pages/shifts/edit.js'),
            name: 'shiftEdit',
            path: ':shiftId/edit',
            presentation: { kind: 'dialog', title: 'shifts.form.editTitle' },
          },
          {
            componentLoader: () => import('./pages/shifts/copy.js'),
            name: 'shiftCopy',
            path: ':shiftId/copy',
            presentation: { kind: 'dialog', title: 'shifts.form.copyTitle' },
          },
        ],
      },
    ],
  },
  {
    // R-096 第三片：CRM 的客户页。旧的「往来单位」入口保留到第四片替换、第五片下线。
    // 页面授权 `customers` 默认只给销售；打开之后读、写再按 customers 业务资源的动作决定。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: CUSTOMERS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.customers' },
    componentLoader: () => import('./pages/customers/index.js'),
    name: 'customers',
    navigation: { title: 'navigation.customers', icon: Contact },
    path: '/customers',
    children: [
      {
        componentLoader: () => import('./pages/customers/new.js'),
        name: 'customerNew',
        path: 'new',
        presentation: { kind: 'dialog', title: 'customers.newTitle' },
      },
      {
        // 详情是抽屉，编辑对话框叠在它上面、从它继承授权。
        componentLoader: () => import('./pages/customers/detail.js'),
        name: 'customerDetail',
        path: ':customerId',
        presentation: { kind: 'drawer', title: 'customers.title' },
        children: [
          {
            componentLoader: () => import('./pages/customers/edit.js'),
            name: 'customerEdit',
            path: 'edit',
            presentation: { kind: 'dialog', title: 'customers.form.editTitle' },
          },
        ],
      },
    ],
  },
  {
    // R-071 第 3 条：客户联系记录。页面授权单独一轮种子（customerContacts），
    // 列表用 customerContactRecords.view；新增入口在客户详情页签里。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: CONTACT_RECORDS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.contactRecords' },
    componentLoader: () => import('./pages/contact-records/index.js'),
    name: 'contactRecords',
    navigation: { title: 'navigation.contactRecords', icon: MessageSquareText },
    path: '/contact-records',
  },
  {
    // R-071 第 3 条：今日拟跟进 / 今日已跟进。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: FOLLOW_UPS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.followUps' },
    componentLoader: () => import('./pages/contact-records/follow-ups.js'),
    name: 'followUps',
    navigation: { title: 'navigation.followUps', icon: ClipboardCheck },
    path: '/follow-ups',
  },
  {
    // R-071 第 3 条：客户联系记录报表（十列，添加人 / 销售员只回姓名）。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: CONTACT_RECORD_REPORTS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.contactRecordReports' },
    componentLoader: () => import('./pages/contact-records/report.js'),
    name: 'contactRecordReports',
    navigation: { title: 'navigation.contactRecordReports', icon: Table2 },
    path: '/contact-record-reports',
  },
  {
    // R-096 第四片：供应商管理的供应商页。页面授权 `suppliers` 默认只给采购；
    // 打开之后读、写再按 suppliers 业务资源的动作决定，关联订单另看 purchaseOrders.view。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: SUPPLIERS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.suppliers' },
    componentLoader: () => import('./pages/suppliers/index.js'),
    name: 'suppliers',
    navigation: { title: 'navigation.suppliers', icon: Store },
    path: '/suppliers',
    children: [
      {
        componentLoader: () => import('./pages/suppliers/new.js'),
        name: 'supplierNew',
        path: 'new',
        presentation: { kind: 'dialog', title: 'suppliers.newTitle' },
      },
      {
        // 详情是抽屉，编辑对话框叠在它上面、从它继承授权。
        componentLoader: () => import('./pages/suppliers/detail.js'),
        name: 'supplierDetail',
        path: ':supplierId',
        presentation: { kind: 'drawer', title: 'suppliers.title' },
        children: [
          {
            componentLoader: () => import('./pages/suppliers/edit.js'),
            name: 'supplierEdit',
            path: 'edit',
            presentation: { kind: 'dialog', title: 'suppliers.form.editTitle' },
          },
        ],
      },
    ],
  },
  {
    // 物料与库存（《基座ERP前端设计》第一节）：可折叠的分组。这一片是库存查询、入库单、出库单、仓库四页；
    // 物料（R-019）由另一片加进这个分组，常用的在前、主数据在后。
    auth: 'required',
    name: 'inventory',
    navigation: { title: 'navigation.inventory', icon: Archive },
    children: [
      {
        // R-020 库存查询：页面授权 `stock` 默认只给仓管；打开之后读要 inventory.stockView，只读。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: STOCK_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.stock' },
        componentLoader: () => import('./pages/stock/index.js'),
        name: 'stock',
        navigation: { title: 'navigation.stock', icon: Boxes },
        path: '/stock',
      },
      {
        // RS-INV-029 批次查询：只读查询页，六项筛选；读数据沿用 inventory.stockView。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: BATCH_QUERY_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'batchQuery.title' },
        componentLoader: () => import('./pages/stock/batch-query.js'),
        name: 'batchQuery',
        navigation: { title: 'batchQuery.title', icon: Barcode },
        path: '/batch-query',
      },
      {
        // RS-INV-030 呆滞料查询：只读查询页，按呆滞天数档位筛；读数据沿用 inventory.stockView。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: SLOW_MOVING_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'slowMoving.title' },
        componentLoader: () => import('./pages/stock/slow-moving.js'),
        name: 'slowMoving',
        navigation: { title: 'slowMoving.title', icon: Hourglass },
        path: '/slow-moving',
      },
      {
        // R-020 入库单：读要 stockView，建改草稿要 stockWrite，过账要 stockPost，作废要 stockVoid。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: INBOUND_ORDERS_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.inboundOrders' },
        componentLoader: () => import('./pages/inbound-orders/index.js'),
        name: 'inboundOrders',
        navigation: {
          title: 'navigation.inboundOrders',
          icon: ArrowDownToLine,
        },
        path: '/inbound-orders',
        // 新建、详情、编辑都是盖在列表上的子页，从这一页继承授权。
        children: [
          {
            componentLoader: () => import('./pages/inbound-orders/new.js'),
            name: 'inboundOrderNew',
            path: 'new',
            breadcrumb: { title: 'stockDocs.in.newTitle' },
            presentation: { kind: 'child-page' },
          },
          {
            componentLoader: () => import('./pages/inbound-orders/detail.js'),
            name: 'inboundOrderDetail',
            path: ':docId',
            breadcrumb: { title: 'stockDocs.detail' },
            presentation: { kind: 'child-page' },
            children: [
              {
                componentLoader: () => import('./pages/inbound-orders/edit.js'),
                name: 'inboundOrderEdit',
                path: 'edit',
                breadcrumb: { title: 'stockDocs.in.editTitle' },
                presentation: { kind: 'child-page' },
              },
            ],
          },
        ],
      },
      {
        // R-020 出库单：授权与入库单一样。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: OUTBOUND_ORDERS_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.outboundOrders' },
        componentLoader: () => import('./pages/outbound-orders/index.js'),
        name: 'outboundOrders',
        navigation: {
          title: 'navigation.outboundOrders',
          icon: ArrowUpFromLine,
        },
        path: '/outbound-orders',
        children: [
          {
            componentLoader: () => import('./pages/outbound-orders/new.js'),
            name: 'outboundOrderNew',
            path: 'new',
            breadcrumb: { title: 'stockDocs.out.newTitle' },
            presentation: { kind: 'child-page' },
          },
          {
            componentLoader: () => import('./pages/outbound-orders/detail.js'),
            name: 'outboundOrderDetail',
            path: ':docId',
            breadcrumb: { title: 'stockDocs.detail' },
            presentation: { kind: 'child-page' },
            children: [
              {
                componentLoader: () =>
                  import('./pages/outbound-orders/edit.js'),
                name: 'outboundOrderEdit',
                path: 'edit',
                breadcrumb: { title: 'stockDocs.out.editTitle' },
                presentation: { kind: 'child-page' },
              },
            ],
          },
        ],
      },
      {
        // R-020 仓库：页面授权 `warehouses` 给仓管、采购、销售；读要 warehouseView，建改要 warehouseManage（只有 root）。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: WAREHOUSES_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.warehouses' },
        componentLoader: () => import('./pages/warehouses/index.js'),
        name: 'warehouses',
        navigation: { title: 'navigation.warehouses', icon: Warehouse },
        path: '/warehouses',
        // 新建、编辑是路由上的对话框，从这一页继承授权。
        children: [
          {
            componentLoader: () => import('./pages/warehouses/new.js'),
            name: 'warehouseNew',
            path: 'new',
            presentation: { kind: 'dialog', title: 'warehouses.form.newTitle' },
          },
          {
            componentLoader: () => import('./pages/warehouses/edit.js'),
            name: 'warehouseEdit',
            path: ':warehouseId/edit',
            presentation: {
              kind: 'dialog',
              title: 'warehouses.form.editTitle',
            },
          },
        ],
      },
      {
        // R-020 波 2 盘点单：页面授权 `stocktakings` 给仓管与财务；建、改、暂存、作废按业务动作决定，
        // 「结束盘点」单独按 stocktakings.finish 显隐。新建、详情、编辑是盖在列表上的子页。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: STOCKTAKINGS_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.stocktakings' },
        componentLoader: () => import('./pages/stocktaking/index.js'),
        name: 'stocktakings',
        navigation: { title: 'navigation.stocktakings', icon: ClipboardList },
        path: '/stocktakings',
        children: [
          {
            componentLoader: () => import('./pages/stocktaking/new.js'),
            name: 'stocktakingNew',
            path: 'new',
            breadcrumb: { title: 'stocktaking.newTitle' },
            presentation: { kind: 'child-page' },
          },
          {
            componentLoader: () => import('./pages/stocktaking/detail.js'),
            name: 'stocktaking',
            path: ':stocktakingId',
            breadcrumb: { title: 'stocktaking.detailTitle' },
            presentation: { kind: 'child-page' },
            children: [
              {
                componentLoader: () => import('./pages/stocktaking/edit.js'),
                name: 'stocktakingEdit',
                path: 'edit',
                breadcrumb: { title: 'stocktaking.editTitle' },
                presentation: { kind: 'child-page' },
              },
            ],
          },
        ],
      },
      {
        // R-020 波 2 调拨单：页面授权 `transfers` 给仓管；建、改、过账、作废按业务动作决定，
        // 过账才改库存，详情里先确认再发请求。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: TRANSFERS_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.transfers' },
        componentLoader: () => import('./pages/transfer/index.js'),
        name: 'transfers',
        navigation: { title: 'navigation.transfers', icon: ArrowLeftRight },
        path: '/transfers',
        children: [
          {
            componentLoader: () => import('./pages/transfer/new.js'),
            name: 'transferNew',
            path: 'new',
            breadcrumb: { title: 'transfer.newTitle' },
            presentation: { kind: 'child-page' },
          },
          {
            componentLoader: () => import('./pages/transfer/detail.js'),
            name: 'transfer',
            path: ':transferId',
            breadcrumb: { title: 'transfer.detailTitle' },
            presentation: { kind: 'child-page' },
            children: [
              {
                componentLoader: () => import('./pages/transfer/edit.js'),
                name: 'transferEdit',
                path: 'edit',
                breadcrumb: { title: 'transfer.editTitle' },
                presentation: { kind: 'child-page' },
              },
            ],
          },
        ],
      },
      {
        // R-020 波 2 加片二：采购退货。采购发起，仓管只在「待我过账」里读与过账；页面授权与业务动作分开。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: PURCHASE_RETURNS.pageId },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.purchaseReturns' },
        componentLoader: () => import('./pages/purchase-returns/index.js'),
        name: 'purchaseReturns',
        navigation: { title: 'navigation.purchaseReturns', icon: Undo2 },
        path: '/purchase-returns',
        children: [
          {
            componentLoader: () => import('./pages/purchase-returns/new.js'),
            name: 'purchaseReturnNew',
            path: 'new',
            breadcrumb: { title: 'returns.newTitle' },
            presentation: { kind: 'child-page' },
          },
          {
            componentLoader: () => import('./pages/purchase-returns/detail.js'),
            name: 'purchaseReturn',
            path: ':returnId',
            breadcrumb: { title: 'returns.detailTitle' },
            presentation: { kind: 'child-page' },
          },
        ],
      },
      {
        // R-020 波 2 加片二：销售退货。同形；财务只有 financeView 的窄读，不进写动作。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: SALES_RETURNS.pageId },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.salesReturns' },
        componentLoader: () => import('./pages/sales-returns/index.js'),
        name: 'salesReturns',
        navigation: { title: 'navigation.salesReturns', icon: RotateCcw },
        path: '/sales-returns',
        children: [
          {
            componentLoader: () => import('./pages/sales-returns/new.js'),
            name: 'salesReturnNew',
            path: 'new',
            breadcrumb: { title: 'returns.newTitle' },
            presentation: { kind: 'child-page' },
          },
          {
            componentLoader: () => import('./pages/sales-returns/detail.js'),
            name: 'salesReturn',
            path: ':returnId',
            breadcrumb: { title: 'returns.detailTitle' },
            presentation: { kind: 'child-page' },
          },
        ],
      },
      {
        // R-019 物料：物料清单、计量单位、物料分类三个标签共用这一条路由（标签记在地址栏的 view 上）。
        // 页面授权 `items` 给销售、采购、工艺（2026-12-21 小修片 B 种子）与 root；打开之后读、写再分 items 的 view / manage。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: ITEMS_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.items' },
        componentLoader: () => import('./pages/items/index.js'),
        name: 'items',
        navigation: { title: 'navigation.items', icon: Package },
        path: '/items',
        // 新建、编辑的路由对话框与详情抽屉都从这一页继承授权。
        children: [
          {
            componentLoader: () => import('./pages/items/new.js'),
            name: 'itemNew',
            path: 'new',
            presentation: { kind: 'dialog', title: 'items.form.newTitle' },
          },
          {
            // 详情是抽屉；编辑的对话框叠在抽屉上。
            componentLoader: () => import('./pages/items/detail.js'),
            name: 'itemDetail',
            path: ':itemId',
            presentation: { kind: 'drawer', title: 'items.detailTitle' },
            children: [
              {
                componentLoader: () => import('./pages/items/edit.js'),
                name: 'itemEdit',
                path: 'edit',
                presentation: {
                  kind: 'dialog',
                  title: 'items.form.editTitle',
                },
              },
              {
                // R-067：工艺文件上传叠在物料详情抽屉上，docKey 写在地址栏里，刷新能回到同一份文件。
                componentLoader: () =>
                  import('./pages/items/process-document-upload.js'),
                name: 'processDocumentNew',
                path: 'process-documents/new',
                presentation: {
                  kind: 'dialog',
                  title: 'processDocs.upload.newTitle',
                },
              },
            ],
          },
          {
            componentLoader: () => import('./pages/items/unit-new.js'),
            name: 'unitNew',
            path: 'units/new',
            presentation: { kind: 'dialog', title: 'items.units.newTitle' },
          },
          {
            componentLoader: () => import('./pages/items/unit-edit.js'),
            name: 'unitEdit',
            path: 'units/:unitCode/edit',
            presentation: { kind: 'dialog', title: 'items.units.editTitle' },
          },
          {
            componentLoader: () => import('./pages/items/category-new.js'),
            name: 'categoryNew',
            path: 'categories/new',
            presentation: {
              kind: 'dialog',
              title: 'items.categories.newTitle',
            },
          },
          {
            componentLoader: () => import('./pages/items/category-edit.js'),
            name: 'categoryEdit',
            path: 'categories/:categoryId/edit',
            presentation: {
              kind: 'dialog',
              title: 'items.categories.editTitle',
            },
          },
        ],
      },
      {
        // R-019 波 2 BOM：页面授权 `boms` 给工艺与计划经理；打开之后读、展开、建、改、作废
        // 分别按 `boms` 业务资源的动作决定 —— 维护动作只有管理员有，没有动作就不画入口。
        auth: 'required',
        authz: {
          resource: { type: 'page', id: BOMS_PAGE_ID },
          action: 'access',
        },
        breadcrumb: { title: 'navigation.boms' },
        componentLoader: () => import('./pages/boms/index.js'),
        name: 'boms',
        navigation: { title: 'navigation.boms', icon: Network },
        path: '/boms',
        children: [
          {
            componentLoader: () => import('./pages/boms/new.js'),
            name: 'bomNew',
            path: 'new',
            breadcrumb: { title: 'boms.newTitle' },
            presentation: { kind: 'child-page' },
          },
          {
            componentLoader: () => import('./pages/boms/detail.js'),
            name: 'bom',
            path: ':bomId',
            breadcrumb: { title: 'boms.detailTitle' },
            presentation: { kind: 'child-page' },
            children: [
              {
                componentLoader: () => import('./pages/boms/edit.js'),
                name: 'bomEdit',
                path: 'edit',
                breadcrumb: { title: 'boms.editTitle' },
                presentation: { kind: 'child-page' },
              },
            ],
          },
        ],
      },
    ],
  },
  {
    // R-071 条目 10 / R-015：供应商报价列表。页面授权 `supplierQuotations` 只给采购与 root；
    // 打开之后读写作废再按 supplierQuotations 业务资源的动作决定。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: SUPPLIER_QUOTATIONS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.supplierQuotations' },
    componentLoader: () => import('./pages/supplier-quotations/index.js'),
    name: 'supplierQuotations',
    navigation: { title: 'navigation.supplierQuotations', icon: Tags },
    path: '/supplier-quotations',
    children: [
      {
        // 新建弹窗盖在列表上；从供应商详情「新建报价」跳进来时带 ?supplierId= 预选。
        componentLoader: () => import('./pages/supplier-quotations/new.js'),
        name: 'supplierQuotationNew',
        path: 'new',
        presentation: { kind: 'dialog', title: 'supplierQuotations.newTitle' },
      },
    ],
  },
  {
    // R-021 采购订单：一页，入口直接进页面（《基座ERP前端设计》1.1）。页面授权 `purchaseOrders` 只给采购与 root；
    // 打开之后读、写再分 `purchaseOrders` 资源的各动作。另一类订单的角色一个动作都没有，也进不了这一页。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: PURCHASE_ORDERS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.purchaseOrders' },
    componentLoader: () => import('./pages/purchase-orders/index.js'),
    name: 'purchaseOrders',
    navigation: { title: 'navigation.purchaseOrders', icon: ShoppingCart },
    path: '/purchase-orders',
    children: [
      {
        // 新建是盖在列表上的子页。
        name: 'purchaseOrderNew',
        path: 'new',
        breadcrumb: { title: 'purchaseOrders.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/purchase-orders/new.js'),
      },
      {
        // 一张单的子页；编辑的子页与「生成入库单」的对话框叠在它上面，都从这一页继承授权。
        name: 'purchaseOrder',
        path: ':purchaseOrderId',
        breadcrumb: { title: 'purchaseOrders.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () =>
          import('./pages/purchase-orders/detail/index.js'),
        children: [
          {
            name: 'purchaseOrderEdit',
            path: 'edit',
            breadcrumb: { title: 'purchaseOrders.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/purchase-orders/edit.js'),
          },
          {
            name: 'purchaseOrderReceipt',
            path: 'create-receipt',
            presentation: {
              kind: 'dialog',
              title: 'purchaseOrders.receiptTitle',
            },
            componentLoader: () => import('./pages/purchase-orders/receipt.js'),
          },
        ],
      },
    ],
  },
  {
    // R-021 波 2 请购单：一页，页面授权 `purchaseRequests` 给请购人（planning / staff）与采购；
    // 打开之后读、写、提交、作废、转订单分别按业务资源的动作决定，没有动作就不画入口。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: PURCHASE_REQUESTS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.purchaseRequests' },
    componentLoader: () => import('./pages/purchase-requests/index.js'),
    name: 'purchaseRequests',
    navigation: { title: 'navigation.purchaseRequests', icon: FilePlus2 },
    path: '/purchase-requests',
    children: [
      {
        name: 'purchaseRequestNew',
        path: 'new',
        breadcrumb: { title: 'purchaseRequests.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/purchase-requests/new.js'),
      },
      {
        name: 'purchaseRequest',
        path: ':purchaseRequestId',
        breadcrumb: { title: 'purchaseRequests.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/purchase-requests/detail.js'),
        children: [
          {
            name: 'purchaseRequestEdit',
            path: 'edit',
            breadcrumb: { title: 'purchaseRequests.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/purchase-requests/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // R-019 波 3 加片二缺料查询：列表一页，新建与详情是盖在列表上的子页。页面授权 `materialShortages`
    // 给计划、经办与采购只读等角色（种子另补）；打开之后读、建、改、转请购、作废按业务资源动作分。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: MATERIAL_SHORTAGES_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.materialShortages' },
    componentLoader: () => import('./pages/material-shortages/index.js'),
    name: 'materialShortages',
    navigation: { title: 'navigation.materialShortages', icon: PackageSearch },
    path: '/material-shortages',
    children: [
      {
        name: 'materialShortageNew',
        path: 'new',
        breadcrumb: { title: 'materialShortages.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/material-shortages/new.js'),
      },
      {
        name: 'materialShortage',
        path: ':shortageId',
        breadcrumb: { title: 'materialShortages.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/material-shortages/detail.js'),
      },
    ],
  },
  {
    // R-070 来料检验：列表一页，新建、详情、编辑是盖在列表上的子页。页面授权 `inspectionOrders`
    // 给质量员、质量主管与采购；打开之后建、改、完成、作废按业务动作分别显隐，仓管不拿这一页。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: INSPECTIONS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.inspections' },
    componentLoader: () => import('./pages/inspections/index.js'),
    name: 'inspections',
    navigation: { title: 'navigation.inspections', icon: ShieldCheck },
    path: '/inspections',
    children: [
      {
        name: 'inspectionNew',
        path: 'new',
        breadcrumb: { title: 'inspections.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/inspections/new.js'),
      },
      {
        name: 'inspection',
        path: ':inspectionId',
        breadcrumb: { title: 'inspections.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/inspections/detail.js'),
        children: [
          {
            name: 'inspectionEdit',
            path: 'edit',
            breadcrumb: { title: 'inspections.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/inspections/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // R-071 检验侧条目 6（RS-IQC-007）：采购检验结果只读列表，数据复用 GET /inspections。
    // 不进侧栏：入口在检验单列表页头；页面授权单独一发，种子与升级命令给持有
    // inspectionOrders.view 的三个角色。没有导航标题，权限清单的名字在 page-permission-titles。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: INSPECTION_RESULTS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'inspectionResults.title' },
    componentLoader: () => import('./pages/inspection-results/index.js'),
    name: 'inspectionResults',
    path: '/inspection-results',
  },
  {
    // R-022 销售订单：一页，入口直接进页面（《基座ERP前端设计》1.1）。页面授权 `salesOrders` 只给销售与 root；
    // 打开之后读、写再分 `salesOrders` 资源的各动作。另一类订单的角色一个动作都没有，也进不了这一页。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: SALES_ORDERS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.salesOrders' },
    componentLoader: () => import('./pages/sales-orders/index.js'),
    name: 'salesOrders',
    navigation: { title: 'navigation.salesOrders', icon: ReceiptText },
    path: '/sales-orders',
    children: [
      {
        // 新建是盖在列表上的子页。
        name: 'salesOrderNew',
        path: 'new',
        breadcrumb: { title: 'salesOrders.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/sales-orders/new.js'),
      },
      {
        // 一张单的子页；编辑的子页与「生成出库单」的对话框叠在它上面，都从这一页继承授权。
        name: 'salesOrder',
        path: ':salesOrderId',
        breadcrumb: { title: 'salesOrders.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/sales-orders/detail/index.js'),
        children: [
          {
            name: 'salesOrderEdit',
            path: 'edit',
            breadcrumb: { title: 'salesOrders.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/sales-orders/edit.js'),
          },
          {
            name: 'salesOrderIssue',
            path: 'create-issue',
            presentation: { kind: 'dialog', title: 'salesOrders.receiptTitle' },
            componentLoader: () => import('./pages/sales-orders/receipt.js'),
          },
        ],
      },
    ],
  },
  {
    // RS-SAL-037 / 038：员工目标管理与新建业绩目标弹窗。页面授权 `salesTargets` 由
    // 202612020002_seed_sales_goals_grants 给 sales 与 dept_manager；弹窗继承列表页授权，
    // 实际能不能建再按 salesTargets.create 判定。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: SALES_TARGETS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.salesTargets' },
    componentLoader: () => import('./pages/sales-targets/index.js'),
    name: 'salesTargets',
    navigation: { title: 'navigation.salesTargets', icon: Target },
    path: '/sales-targets',
    children: [
      {
        name: 'salesTargetNew',
        path: 'new',
        presentation: { kind: 'dialog', title: 'salesTargets.form.newTitle' },
        componentLoader: () => import('./pages/sales-targets/new.js'),
      },
      {
        // 按员工 + 年份编辑：复用新建表单的 12 个月/季度字段，保存走既有 PATCH。
        name: 'salesTargetEdit',
        path: ':userId/:year/edit',
        presentation: { kind: 'dialog', title: 'salesTargets.form.editTitle' },
        componentLoader: () => import('./pages/sales-targets/edit.js'),
      },
    ],
  },
  {
    // R-022 波 2 报价单：一页，页面授权 `quotations` 只给销售与 root；打开之后读、写、
    // 确定、转单、作废分别按 `quotations` 业务资源的动作决定，没有动作就不画入口。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: QUOTATIONS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.quotations' },
    componentLoader: () => import('./pages/quotations/index.js'),
    name: 'quotations',
    navigation: { title: 'navigation.quotations', icon: BadgePercent },
    path: '/quotations',
    children: [
      {
        name: 'quotationNew',
        path: 'new',
        breadcrumb: { title: 'quotations.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/quotations/new.js'),
      },
      {
        name: 'quotation',
        path: ':quotationId',
        breadcrumb: { title: 'quotations.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/quotations/detail/index.js'),
        children: [
          {
            name: 'quotationEdit',
            path: 'edit',
            breadcrumb: { title: 'quotations.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/quotations/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // R-022 复刻补齐第 7 条：报价参数与报价公式各一页，页面授权分别给销售与 root；
    // 打开之后读写由 `quotationConfigs` 业务资源的三个动作决定。两个新建 / 编辑弹窗继承各页授权。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: QUOTATION_PARAMS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.quotationParams' },
    componentLoader: () => import('./pages/quotation-params/index.js'),
    name: 'quotationParams',
    navigation: { title: 'navigation.quotationParams', icon: Ruler },
    path: '/quotation-params',
    children: [
      {
        componentLoader: () => import('./pages/quotation-params/new.js'),
        name: 'quotationParamNew',
        path: 'new',
        presentation: {
          kind: 'dialog',
          title: 'quotationParams.form.newTitle',
        },
      },
      {
        componentLoader: () => import('./pages/quotation-params/edit.js'),
        name: 'quotationParamEdit',
        path: ':paramId/edit',
        presentation: {
          kind: 'dialog',
          title: 'quotationParams.form.editTitle',
        },
      },
    ],
  },
  {
    // R-022 复刻补齐第 7 条：报价公式页；编辑弹窗里同时给出只读的公式预览与附件。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: QUOTATION_FORMULAS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.quotationFormulas' },
    componentLoader: () => import('./pages/quotation-formulas/index.js'),
    name: 'quotationFormulas',
    navigation: { title: 'navigation.quotationFormulas', icon: Sigma },
    path: '/quotation-formulas',
    children: [
      {
        componentLoader: () => import('./pages/quotation-formulas/new.js'),
        name: 'quotationFormulaNew',
        path: 'new',
        presentation: {
          kind: 'dialog',
          title: 'quotationFormulas.form.newTitle',
        },
      },
      {
        componentLoader: () => import('./pages/quotation-formulas/edit.js'),
        name: 'quotationFormulaEdit',
        path: ':formulaId/edit',
        presentation: {
          kind: 'dialog',
          title: 'quotationFormulas.form.editTitle',
        },
      },
    ],
  },
  {
    // R-064 订单总台账：计划与销售的只读入口。页面授权 `orderLedger` 只管能不能打开这一页，
    // 读数据再要 salesOrders.ledgerView；六段与超期都来自窄端点，端点没有价格与联系方式。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: ORDER_LEDGER_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.orderLedger' },
    componentLoader: () => import('./pages/order-ledger/index.js'),
    name: 'orderLedger',
    navigation: { title: 'navigation.orderLedger', icon: TableProperties },
    path: '/order-ledger',
  },
  {
    // R-072 业务字典：多个类型一页，标签记在地址栏的 type 上。页面授权 `bizDict` 只给 root
    // （维护入口）；采购、销售、仓管持 bizDict.view 在单据里用下拉选值，默认不进这一页。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: BIZ_DICT_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.bizDict' },
    componentLoader: () => import('./pages/biz-dict/index.js'),
    name: 'bizDict',
    navigation: { title: 'navigation.bizDict', icon: BookOpen },
    path: '/biz-dict',
    children: [
      {
        componentLoader: () => import('./pages/biz-dict/new.js'),
        name: 'bizDictNew',
        path: 'new',
        presentation: { kind: 'dialog', title: 'bizDict.form.newTitle' },
      },
      {
        componentLoader: () => import('./pages/biz-dict/edit.js'),
        name: 'bizDictEdit',
        path: ':entryId/edit',
        presentation: { kind: 'dialog', title: 'bizDict.form.editTitle' },
      },
    ],
  },
  {
    // R-066 请款单与报销单：一张表用 docType 分型，一页承载两种单。页面授权 `financeRequests`
    // 给 staff 与 finance；打开之后读、写、提交、作废、转支出分别按业务资源的动作决定。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: FINANCE_REQUESTS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.financeRequests' },
    componentLoader: () => import('./pages/finance-requests/index.js'),
    name: 'financeRequests',
    navigation: { title: 'navigation.financeRequests', icon: WalletCards },
    path: '/finance-requests',
    children: [
      {
        name: 'financeRequestNew',
        path: 'new',
        breadcrumb: { title: 'financeRequestDocs.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/finance-requests/new.js'),
      },
      {
        name: 'financeRequest',
        path: ':financeRequestId',
        breadcrumb: { title: 'financeRequestDocs.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/finance-requests/detail.js'),
        children: [
          {
            name: 'financeRequestEdit',
            path: 'edit',
            breadcrumb: { title: 'financeRequestDocs.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/finance-requests/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // R-065 支出记录：页面授权只给财务与 root；打开之后读、写再分 `expenses` 资源的动作。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: EXPENSES_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.expenses' },
    componentLoader: () => import('./pages/expenses/index.js'),
    name: 'expenses',
    navigation: { title: 'navigation.expenses', icon: Wallet },
    path: '/expenses',
    children: [
      {
        name: 'expenseNew',
        path: 'new',
        breadcrumb: { title: 'expenses.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/expenses/new.js'),
      },
      {
        name: 'expense',
        path: ':expenseId',
        breadcrumb: { title: 'expenses.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/expenses/detail/index.js'),
        children: [
          {
            name: 'expenseEdit',
            path: 'edit',
            breadcrumb: { title: 'expenses.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/expenses/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // RS-FIN-019：财务侧采购物品入库追踪表（只读）。页面授权只给财务与 root，
    // 数据端点沿用 purchaseOrders.financeView；报表中心的同类定义由 RPT 片负责。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: DELIVERY_TRACKING_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'deliveryTracking.title' },
    componentLoader: () => import('./pages/finance/delivery-tracking.js'),
    name: 'deliveryTracking',
    navigation: { title: 'deliveryTracking.title', icon: PackageCheck },
    path: '/finance/delivery-tracking',
  },
  {
    // R-065 到票记录：与支出记录同一骨架，页面授权只给财务与 root。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: INVOICE_RECEIPTS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.invoiceReceipts' },
    componentLoader: () => import('./pages/invoice-receipts/index.js'),
    name: 'invoiceReceipts',
    navigation: { title: 'navigation.invoiceReceipts', icon: Receipt },
    path: '/invoice-receipts',
    children: [
      {
        name: 'invoiceReceiptNew',
        path: 'new',
        breadcrumb: { title: 'invoiceReceipts.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/invoice-receipts/new.js'),
      },
      {
        name: 'invoiceReceipt',
        path: ':invoiceReceiptId',
        breadcrumb: { title: 'invoiceReceipts.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () =>
          import('./pages/invoice-receipts/detail/index.js'),
        children: [
          {
            name: 'invoiceReceiptEdit',
            path: 'edit',
            breadcrumb: { title: 'invoiceReceipts.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/invoice-receipts/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // R-065 第二片：incomeRecords，页面授权只给财务与 root；子路由继承列表页授权。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: INCOME_RECORDS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.incomeRecords' },
    componentLoader: () => import('./pages/income-records/index.js'),
    name: 'incomeRecords',
    navigation: { title: 'navigation.incomeRecords', icon: Banknote },
    path: '/income-records',
    children: [
      {
        name: 'incomeRecordNew',
        path: 'new',
        breadcrumb: { title: 'incomeRecords.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/income-records/new.js'),
      },
      {
        name: 'incomeRecord',
        path: ':incomeRecordId',
        breadcrumb: { title: 'incomeRecords.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/income-records/detail/index.js'),
        children: [
          {
            name: 'incomeRecordEdit',
            path: 'edit',
            breadcrumb: { title: 'incomeRecords.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/income-records/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // R-065 第二片：saleInvoiceRecords，页面授权只给财务与 root；子路由继承列表页授权。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: SALE_INVOICE_RECORDS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.saleInvoiceRecords' },
    componentLoader: () => import('./pages/sale-invoice-records/index.js'),
    name: 'saleInvoiceRecords',
    navigation: { title: 'navigation.saleInvoiceRecords', icon: FileCheck2 },
    path: '/sale-invoice-records',
    children: [
      {
        name: 'saleInvoiceRecordNew',
        path: 'new',
        breadcrumb: { title: 'saleInvoiceRecords.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/sale-invoice-records/new.js'),
      },
      {
        name: 'saleInvoiceRecord',
        path: ':saleInvoiceRecordId',
        breadcrumb: { title: 'saleInvoiceRecords.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () =>
          import('./pages/sale-invoice-records/detail/index.js'),
        children: [
          {
            name: 'saleInvoiceRecordEdit',
            path: 'edit',
            breadcrumb: { title: 'saleInvoiceRecords.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () =>
              import('./pages/sale-invoice-records/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // R-065 第二片：receivableRecons，页面授权只给财务与 root；子路由继承列表页授权。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: RECEIVABLE_RECONS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.receivableRecons' },
    componentLoader: () => import('./pages/receivable-recons/index.js'),
    name: 'receivableRecons',
    navigation: { title: 'navigation.receivableRecons', icon: HandCoins },
    path: '/receivable-recons',
    children: [
      {
        name: 'receivableReconNew',
        path: 'new',
        breadcrumb: { title: 'receivableRecons.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/receivable-recons/new.js'),
      },
      {
        name: 'receivableRecon',
        path: ':receivableReconId',
        breadcrumb: { title: 'receivableRecons.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () =>
          import('./pages/receivable-recons/detail/index.js'),
        children: [
          {
            name: 'receivableReconEdit',
            path: 'edit',
            breadcrumb: { title: 'receivableRecons.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/receivable-recons/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // R-065 第二片：payableRecons，页面授权只给财务与 root；子路由继承列表页授权。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: PAYABLE_RECONS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.payableRecons' },
    componentLoader: () => import('./pages/payable-recons/index.js'),
    name: 'payableRecons',
    navigation: { title: 'navigation.payableRecons', icon: Coins },
    path: '/payable-recons',
    children: [
      {
        name: 'payableReconNew',
        path: 'new',
        breadcrumb: { title: 'payableRecons.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/payable-recons/new.js'),
      },
      {
        name: 'payableRecon',
        path: ':payableReconId',
        breadcrumb: { title: 'payableRecons.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/payable-recons/detail/index.js'),
        children: [
          {
            name: 'payableReconEdit',
            path: 'edit',
            breadcrumb: { title: 'payableRecons.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/payable-recons/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // 质量工单看板：客户反馈初筛与分流。
    // authz 声明在路径首个页面上，page id 用于存储页面授权，改名需要迁移引用它的授权。
    auth: 'required',
    authz: { resource: { type: 'page', id: 'quality' }, action: 'access' },
    componentLoader: () => import('./pages/quality/index.js'),
    name: 'quality',
    navigation: { title: 'navigation.quality', icon: ShieldAlert },
    path: '/quality',
  },
  {
    // R-004：独立的问答页。页面授权 qualityAsk 与质量页分开，没授权的人连导航入口都没有。
    auth: 'required',
    authz: { resource: { type: 'page', id: 'qualityAsk' }, action: 'access' },
    componentLoader: () => import('./pages/quality/ask.js'),
    name: 'qualityAsk',
    navigation: { title: 'navigation.qualityAsk', icon: Sparkles },
    path: '/quality/ask',
  },
  {
    // R-001 S1：「微信接入设置」页，挂在质量分组下；增改给质量主管与 root，查与变更记录给质量员。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: WECHAT_SETTINGS_PAGE_ID },
      action: 'access',
    },
    componentLoader: () => import('./pages/wechat-settings/index.js'),
    name: 'wechatSettings',
    navigation: { title: 'navigation.wechatSettings', icon: MessagesSquare },
    path: '/wechat-settings',
    children: [
      {
        componentLoader: () => import('./pages/wechat-settings/new.js'),
        name: 'wechatSettingsNew',
        path: 'new',
        presentation: { kind: 'dialog', title: 'wechatSettings.form.newTitle' },
      },
      {
        componentLoader: () => import('./pages/wechat-settings/edit.js'),
        name: 'wechatSettingsEdit',
        path: ':groupId/edit',
        presentation: { kind: 'dialog', title: 'wechatSettings.form.editTitle' },
      },
      {
        componentLoader: () => import('./pages/wechat-settings/changes.js'),
        name: 'wechatSettingsChanges',
        path: ':groupId/changes',
        presentation: {
          kind: 'drawer',
          title: 'wechatSettings.changes.title',
        },
      },
    ],
  },
  {
    // R-026：反馈单。另设页面授权（两个动作任一都能进来），能做什么在页面里按动作分；
    // 不挂在质量页下面，否则普通员工会连质量页一起打得开。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: FEEDBACK_PAGE_ID },
      action: 'access',
    },
    componentLoader: () => import('./pages/feedbacks/index.js'),
    name: 'feedbacks',
    navigation: { title: 'navigation.feedbacks', icon: MessageSquareWarning },
    path: '/feedbacks',
    children: [
      {
        name: 'feedbackNew',
        path: 'new',
        presentation: { kind: 'dialog', title: 'feedbacks.form.titleNew' },
        componentLoader: loadFeedbackNewModule,
      },
      {
        name: 'feedbackDetail',
        path: ':feedbackId',
        presentation: { kind: 'dialog', title: 'feedbacks.form.titleEdit' },
        componentLoader: loadFeedbackDetailModule,
      },
    ],
  },
  {
    // R-017 M5：审批的三个页面。个人数据页取 authz: 'skip'（同 inbox），入口对所有登录用户可见，
    // 行级资格由端点按申请人/审批人过滤。列表的页签与筛选记在地址栏查询参数里。
    auth: 'required',
    name: 'approvals',
    navigation: { title: 'navigation.approvals', icon: ClipboardCheck },
    children: [
      {
        auth: 'required',
        authz: 'skip',
        breadcrumb: { title: 'navigation.approvalMine' },
        componentLoader: () => import('./pages/approvals/mine.js'),
        name: 'approvalMine',
        navigation: { title: 'navigation.approvalMine', icon: Inbox },
        path: '/approvals/mine',
      },
      {
        auth: 'required',
        authz: 'skip',
        breadcrumb: { title: 'navigation.approvalTasks' },
        componentLoader: () => import('./pages/approvals/tasks.js'),
        name: 'approvalTasks',
        navigation: { title: 'navigation.approvalTasks', icon: ListChecks },
        path: '/approvals/tasks',
      },
      {
        // R-080 一期第二片：更正申请列表与详情。页面授权直接用业务资源 view，
        // 不写页面授权种子；「待我审批」页签另按 review 显隐，审批动作仍去审批页做。
        auth: 'required',
        authz: {
          resource: { type: 'composite', id: 'documentCorrections' },
          action: 'view',
        },
        breadcrumb: { title: 'navigation.documentCorrections' },
        componentLoader: () => import('./pages/document-corrections/list.js'),
        name: 'documentCorrections',
        navigation: {
          title: 'navigation.documentCorrections',
          icon: FilePenLine,
        },
        path: '/document-corrections',
        children: [
          {
            auth: 'required',
            breadcrumb: { title: 'documentCorrections.detail.title' },
            componentLoader: () =>
              import('./pages/document-corrections/detail.js'),
            name: 'documentCorrectionDetail',
            path: ':id',
            presentation: { kind: 'child-page' },
          },
        ],
      },
      {
        auth: 'required',
        authz: 'skip',
        breadcrumb: { title: 'approvals.detail.title' },
        componentLoader: () => import('./pages/approvals/detail.js'),
        name: 'approvalDetail',
        path: '/approvals/:id',
        children: [
          {
            // 「打开单据」的预览抽屉：审批详情的子路由浮层，URL 直达、刷新可恢复；
            // 关闭回到审批详情，页签与滚动都在。授权继承详情页的 authz: 'skip'，
            // 单据内容由抽屉页面按各单据自己的读授权再取。
            auth: 'required',
            authz: 'skip',
            breadcrumb: { title: 'approvals.preview.title' },
            componentLoader: () =>
              import('./pages/approvals/document-preview.js'),
            name: 'approvalDocumentPreview',
            path: 'preview',
            presentation: { kind: 'drawer', title: 'approvals.preview.title' },
          },
        ],
      },
    ],
  },
  // R-023 W3-1：六个 MES 基础设置页。路由授权直接用业务资源 mesSettings 的动作，
  // 与设计授权表同一判定：五个设置页要 view，工价页另要窄读 priceView；页面授权没有单独种子。
  // 六页在侧栏由 business-navigation.ts 的「生产」组收拢，和其余业务组同一机制。
  {
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'mesSettings' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.mesWorkCenters' },
    componentLoader: () => import('./pages/mes/work-centers/index.js'),
    name: 'mesWorkCenters',
    navigation: { title: 'navigation.mesWorkCenters', icon: Factory },
    path: '/mes/work-centers',
    children: [
      {
        componentLoader: () => import('./pages/mes/work-centers/new.js'),
        name: 'mesWorkCenterNew',
        path: 'new',
        presentation: {
          kind: 'dialog',
          title: 'mesSettings.workCenters.form.newTitle',
        },
      },
      {
        componentLoader: () => import('./pages/mes/work-centers/edit.js'),
        name: 'mesWorkCenterEdit',
        path: ':entryId/edit',
        presentation: {
          kind: 'dialog',
          title: 'mesSettings.workCenters.form.editTitle',
        },
      },
    ],
  },
  {
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'mesSettings' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.mesOperations' },
    componentLoader: () => import('./pages/mes/operations/index.js'),
    name: 'mesOperations',
    navigation: { title: 'navigation.mesOperations', icon: Cog },
    path: '/mes/operations',
    children: [
      {
        componentLoader: () => import('./pages/mes/operations/new.js'),
        name: 'mesOperationNew',
        path: 'new',
        presentation: {
          kind: 'dialog',
          title: 'mesSettings.operations.form.newTitle',
        },
      },
      {
        componentLoader: () => import('./pages/mes/operations/edit.js'),
        name: 'mesOperationEdit',
        path: ':entryId/edit',
        presentation: {
          kind: 'dialog',
          title: 'mesSettings.operations.form.editTitle',
        },
      },
    ],
  },
  {
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'mesSettings' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.mesProcessRoutes' },
    componentLoader: () => import('./pages/mes/process-routes/index.js'),
    name: 'mesProcessRoutes',
    navigation: { title: 'navigation.mesProcessRoutes', icon: Route },
    path: '/mes/process-routes',
    children: [
      {
        componentLoader: () => import('./pages/mes/process-routes/new.js'),
        name: 'mesProcessRouteNew',
        path: 'new',
        presentation: {
          kind: 'dialog',
          title: 'mesSettings.processRoutes.form.newTitle',
        },
      },
      {
        componentLoader: () => import('./pages/mes/process-routes/edit.js'),
        name: 'mesProcessRouteEdit',
        path: ':entryId/edit',
        presentation: {
          kind: 'dialog',
          title: 'mesSettings.processRoutes.form.editTitle',
        },
      },
      {
        componentLoader: () => import('./pages/mes/process-routes/steps.js'),
        name: 'mesProcessRouteSteps',
        path: ':routeId/steps',
        breadcrumb: { title: 'mesSettings.steps.title' },
        presentation: { kind: 'child-page' },
      },
    ],
  },
  {
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'mesSettings' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.mesDefectItems' },
    componentLoader: () => import('./pages/mes/defect-items/index.js'),
    name: 'mesDefectItems',
    navigation: { title: 'navigation.mesDefectItems', icon: TriangleAlert },
    path: '/mes/defect-items',
    children: [
      {
        componentLoader: () => import('./pages/mes/defect-items/new.js'),
        name: 'mesDefectItemNew',
        path: 'new',
        presentation: {
          kind: 'dialog',
          title: 'mesSettings.defectItems.form.newTitle',
        },
      },
      {
        componentLoader: () => import('./pages/mes/defect-items/edit.js'),
        name: 'mesDefectItemEdit',
        path: ':entryId/edit',
        presentation: {
          kind: 'dialog',
          title: 'mesSettings.defectItems.form.editTitle',
        },
      },
    ],
  },
  {
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'mesSettings' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.mesReportRules' },
    componentLoader: () => import('./pages/mes/report-rules/index.js'),
    name: 'mesReportRules',
    navigation: { title: 'navigation.mesReportRules', icon: SlidersHorizontal },
    path: '/mes/report-rules',
    children: [
      {
        componentLoader: () => import('./pages/mes/report-rules/edit.js'),
        name: 'mesReportRuleEdit',
        path: ':code/edit',
        presentation: {
          kind: 'dialog',
          title: 'mesSettings.reportRules.form.editTitle',
        },
      },
    ],
  },
  {
    // R-067：近期变更只给工艺与计划看；页面授权直接用业务资源 processDocuments.view，
    // 与六个设置页一样不写页面授权种子。只读，不挂新建或编辑子路由。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'processDocuments' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.processDocChanges' },
    componentLoader: () => import('./pages/process-document-changes/index.js'),
    name: 'processDocChanges',
    navigation: { title: 'navigation.processDocChanges', icon: History },
    path: '/process-documents/changes',
  },
  {
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'mesSettings' },
      action: 'priceView',
    },
    breadcrumb: { title: 'navigation.mesOperationPrices' },
    componentLoader: () => import('./pages/mes/operation-prices/index.js'),
    name: 'mesOperationPrices',
    navigation: {
      title: 'navigation.mesOperationPrices',
      icon: CircleDollarSign,
    },
    path: '/mes/operation-prices',
    children: [
      {
        componentLoader: () => import('./pages/mes/operation-prices/new.js'),
        name: 'mesOperationPriceNew',
        path: 'new',
        presentation: {
          kind: 'dialog',
          title: 'mesSettings.operationPrices.form.newTitle',
        },
      },
    ],
  },
  {
    // 复刻补齐 第 4 条：轻MES 工作时间设置页，沿用 mesSettings.view 的只读授权。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'mesSettings' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.mesWorkTimes' },
    componentLoader: () => import('./pages/mes/work-times/index.js'),
    name: 'mesWorkTimes',
    navigation: { title: 'navigation.mesWorkTimes', icon: CalendarClock },
    path: '/mes/work-times',
    children: [
      {
        componentLoader: () => import('./pages/mes/work-times/new.js'),
        name: 'mesWorkTimeNew',
        path: 'new',
        presentation: { kind: 'dialog', title: 'workTimes.form.newTitle' },
      },
      {
        componentLoader: () => import('./pages/mes/work-times/edit.js'),
        name: 'mesWorkTimeEdit',
        path: ':entryId/edit',
        presentation: { kind: 'dialog', title: 'workTimes.form.editTitle' },
      },
    ],
  },
  {
    // RS-MFG-015：内部生产单的客户端入口。表与端点（下达 / 生产完成 / 领料 / 退料 / 入库）
    // 在 R-023 W3-3 已落地；这里只补列表与详情，详情里的物料动作跳到现成的单据页。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'internalProductionOrders' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.internalProductionOrders' },
    componentLoader: () => import('./pages/internal-production/index.js'),
    name: 'internalProductionOrders',
    navigation: {
      title: 'navigation.internalProductionOrders',
      icon: ListOrdered,
    },
    path: '/internal-production-orders',
    children: [
      {
        componentLoader: () => import('./pages/internal-production/new.js'),
        name: 'internalProductionOrderNew',
        path: 'new',
        breadcrumb: { title: 'internalProduction.newTitle' },
        presentation: { kind: 'child-page' },
      },
      {
        componentLoader: () => import('./pages/internal-production/detail.js'),
        name: 'internalProductionOrder',
        path: ':orderId',
        breadcrumb: { title: 'internalProduction.detailTitle' },
        presentation: { kind: 'child-page' },
      },
    ],
  },
  {
    // R-023 W3-3：生产工单。页面进入要 workOrders.view；建单与四个流转动作在页面内按各自动作再判。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'workOrders' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.workOrders' },
    componentLoader: () => import('./pages/work-orders/index.js'),
    name: 'workOrders',
    navigation: { title: 'navigation.workOrders', icon: Hammer },
    path: '/work-orders',
    children: [
      {
        componentLoader: () => import('./pages/work-orders/new.js'),
        name: 'workOrderNew',
        path: 'new',
        breadcrumb: { title: 'workOrders.newTitle' },
        presentation: { kind: 'child-page' },
      },
      {
        componentLoader: () => import('./pages/work-orders/detail.js'),
        name: 'workOrder',
        path: ':workOrderId',
        breadcrumb: { title: 'workOrders.detailTitle' },
        presentation: { kind: 'child-page' },
      },
    ],
  },
  {
    // R-023 W3-4 电脑端报工：列表一页，新建、详情、草稿编辑是盖在列表上的子页，
    // 都继承这一页的业务资源授权（view 进列表，create / post 决定页面里的按钮）。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'workReports' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.workReports' },
    componentLoader: () => import('./pages/work-reports/index.js'),
    name: 'workReports',
    navigation: { title: 'navigation.workReports', icon: HardHat },
    path: '/work-reports',
    children: [
      {
        name: 'workReportNew',
        path: 'new',
        breadcrumb: { title: 'workReports.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/work-reports/new.js'),
      },
      {
        name: 'workReport',
        path: ':reportId',
        breadcrumb: { title: 'workReports.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/work-reports/detail.js'),
        children: [
          {
            name: 'workReportEdit',
            path: 'edit',
            breadcrumb: { title: 'workReports.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/work-reports/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // R-091 工单进度板：只读看板，授权复用服务端那一个只读动作；
    // 没有动作的角色既看不到侧栏入口，直接调端点也被服务端先 403。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'productionDashboards' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.productionBoard' },
    componentLoader: () => import('./pages/production/board.js'),
    name: 'productionBoard',
    navigation: { title: 'navigation.productionBoard', icon: ChartGantt },
    path: '/production/board',
  },
  {
    // R-091 生产统计看板：同样只读，维度、日期是页面内的必填前置，服务端另做规则码校验。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'productionDashboards' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.productionStats' },
    componentLoader: () => import('./pages/production/stats.js'),
    name: 'productionStats',
    navigation: { title: 'navigation.productionStats', icon: ChartPie },
    path: '/production/stats',
  },
  {
    // R-094 整单委外：页面授权用业务资源 outsourcingOrders 的 view 动作；建、改、完成、作废、
    // 加工费窄读再按同一资源的各动作在页面里显隐。列表与新建、详情、编辑都是盖在列表上的子页。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: OUTSOURCING_ORDERS_PAGE_ID },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.outsourcingOrders' },
    componentLoader: () => import('./pages/outsourcing-orders/index.js'),
    name: 'outsourcingOrders',
    navigation: { title: 'navigation.outsourcingOrders', icon: Truck },
    path: '/outsourcing-orders',
    children: [
      {
        name: 'outsourcingOrderNew',
        path: 'new',
        breadcrumb: { title: 'outsourcing.newTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/outsourcing-orders/new.js'),
      },
      {
        name: 'outsourcingOrder',
        path: ':orderId',
        breadcrumb: { title: 'outsourcing.detailTitle' },
        presentation: { kind: 'child-page' },
        componentLoader: () => import('./pages/outsourcing-orders/detail.js'),
        children: [
          {
            name: 'outsourcingOrderEdit',
            path: 'edit',
            breadcrumb: { title: 'outsourcing.editTitle' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./pages/outsourcing-orders/edit.js'),
          },
        ],
      },
    ],
  },
  {
    // R-020 W3-2：按工单领料单。页面授权直接取业务资源 view，不依赖本片没有登记的页面授权种子。
    // 新建与详情是盖在列表上的子页；过账不在本片，详情只给出去向。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'productionIssues' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.productionIssueDocs' },
    componentLoader: () => import('./pages/production-issue-docs/index.js'),
    name: 'productionIssueDocs',
    navigation: {
      title: 'navigation.productionIssueDocs',
      icon: ClipboardPenLine,
    },
    path: '/production-issue-docs',
    children: [
      {
        componentLoader: () => import('./pages/production-issue-docs/new.js'),
        name: 'productionIssueDocNew',
        path: 'new',
        breadcrumb: { title: 'productionMaterials.newIssueTitle' },
        presentation: { kind: 'child-page' },
      },
      {
        componentLoader: () =>
          import('./pages/production-issue-docs/detail.js'),
        name: 'productionIssueDoc',
        path: ':issueId',
        breadcrumb: { title: 'productionMaterials.detailTitle.issue' },
        presentation: { kind: 'child-page' },
      },
    ],
  },
  {
    // R-020 W3-2：退料单。退的是已领的物料，必须指向原领料行且不超过未退余额。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'materialReturns' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.materialReturnDocs' },
    componentLoader: () => import('./pages/material-return-docs/index.js'),
    name: 'materialReturnDocs',
    navigation: { title: 'navigation.materialReturnDocs', icon: PackageMinus },
    path: '/material-return-docs',
    children: [
      {
        componentLoader: () => import('./pages/material-return-docs/new.js'),
        name: 'materialReturnDocNew',
        path: 'new',
        breadcrumb: { title: 'productionMaterials.newReturnTitle' },
        presentation: { kind: 'child-page' },
      },
      {
        componentLoader: () => import('./pages/material-return-docs/detail.js'),
        name: 'materialReturnDoc',
        path: ':returnId',
        breadcrumb: { title: 'productionMaterials.detailTitle.return' },
        presentation: { kind: 'child-page' },
      },
    ],
  },
  {
    // R-092 单台码与追溯：页面授权直接用业务资源 productUnits 的 view，不写页面授权种子。
    // 侧栏由 business-navigation.ts 收进「生产」分组，排在退料单之后。
    auth: 'required',
    authz: {
      resource: { type: 'composite', id: 'productUnits' },
      action: 'view',
    },
    breadcrumb: { title: 'navigation.productUnits' },
    componentLoader: () => import('./pages/product-units/index.js'),
    name: 'productUnits',
    navigation: { title: 'navigation.productUnits', icon: ScanLine },
    path: PRODUCT_UNITS_PATH,
  },
  {
    // R-078 报表中心：跨模块工具，按主会话决定保留在侧栏顶层，与 inventory、approvals 同级。
    // 页面授权只管能不能进来；列表、出数与导出再按每张报表的 baseActions 与列动作逐次判定。
    auth: 'required',
    authz: {
      resource: { type: 'page', id: REPORTS_PAGE_ID },
      action: 'access',
    },
    breadcrumb: { title: 'navigation.reports' },
    componentLoader: () => import('./pages/reports/index.js'),
    name: 'reports',
    navigation: { title: 'navigation.reports', icon: ChartNoAxesCombined },
    path: '/reports',
  },
  {
    // 每个登录用户自己改口令。接口是框架的 POST /api/auth/change-password，只作用于
    // 当前会话，所以像 inbox 一样不需要页面授权；入口在右上角账号菜单，不声明 navigation。
    auth: 'required',
    authz: 'skip',
    componentLoader: () => import('./pages/account/security.js'),
    name: 'accountSecurity',
    path: '/account/security',
  },
  {
    // R-032「我的 API 密钥」：每个登录用户只管自己的密钥，接口只作用于本人。
    // 所以页面像 inbox 一样不需要页面授权；入口在右上角账号菜单，不声明 navigation。
    auth: 'required',
    authz: 'skip',
    componentLoader: () => import('./pages/account/api-keys.js'),
    name: 'apiKeysManagement',
    path: '/account/api-keys',
  },
  {
    // R-132：给客户看的报价单打印视图。不进侧栏，也不登记页面授权——进入时按
    // docPrintQuotation.print 自检；没有就显示 403 且不发取数请求。
    auth: 'required',
    authz: 'skip',
    componentLoader: () => import('./pages/doc-print/quotation-print.js'),
    name: 'docPrintQuotationView',
    path: '/doc-print/quotation/:quotationId',
  },
  {
    // R-132：给客户看的销售订单打印视图；进入时按 docPrintSalesOrder.print 自检。
    auth: 'required',
    authz: 'skip',
    componentLoader: () => import('./pages/doc-print/sales-order-print.js'),
    name: 'docPrintSalesOrderView',
    path: '/doc-print/sales-order/:salesOrderId',
  },
  {
    // R-076：浏览器打印视图。不进侧栏，也不登记页面授权——进入时由视图按 docType
    // 检查对应的 print 动作；没有就显示 403，且不发取数请求。
    // 路由不写部署的 base path（/main 由运行时还原），否则地址会多一层 /main。
    auth: 'required',
    authz: 'skip',
    componentLoader: () => import('./pages/doc-print/index.js'),
    name: 'docPrintView',
    path: '/doc-print/:docType/:docNo',
  },
  {
    // R-076：旧地址 `/main/main/doc-print/:docType/:docNo`（路由里多写过一层 /main，
    // 经 basename 拼成双前缀）兼容跳转。查过二维码、导出、通知与打印版式，没有引用这个
    // 地址；保留一条重定向，避免旧书签与旧链接跳回首页。
    auth: 'required',
    authz: 'skip',
    componentLoader: () => import('./pages/doc-print/legacy-redirect.js'),
    name: 'docPrintLegacyRedirect',
    path: '/main/doc-print/:docType/:docNo',
  },
  {
    // R019-07：物品标签的浏览器打印视图。不进侧栏，也不登记页面授权——进入时按
    // items.view 与 labelTemplates.view 自检；没有就显示 403，且不发取数请求。
    // 模板、份数与数量都在地址栏上，刷新能回到同一份打印。
    auth: 'required',
    authz: 'skip',
    componentLoader: () => import('./pages/label-print/index.js'),
    name: 'labelPrintView',
    path: '/label-print/:itemId',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/login.js'),
    name: 'login',
    path: '/login',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/register.js'),
    name: 'register',
    path: '/register',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/forgot-password.js'),
    name: 'forgot-password',
    path: '/forgot-password',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/reset-password.js'),
    name: 'reset-password',
    path: '/reset-password',
  },
  {
    // Where a command line's sign-in sends the person to approve it (`pages/auth/device.tsx`). Optional rather than
    // required so it renders outside the shell, like the sign-in pages; the page sends a guest to sign in and back.
    auth: 'optional',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/device.js'),
    name: 'device',
    path: '/device',
  },
  {
    // The AI Agent plugin's five pages are routed by this application (`@nocobase/app-plugin-agents/client/routes`
    // exports them without navigation). They keep the plugin's own top-level paths: its skills pages link to `/skills`
    // directly, so moving them under `/settings` would break those links.
    auth: 'required',
    navigation: { title: 'navigation.ai', icon: Bot },
    name: 'ai',
    children: [
      // `agents.services` read rather than a page grant: the model services are a settings item.
      {
        ...modelsRoute,
        navigation: { title: 'navigation.aiModels', icon: Cpu },
      },
      {
        ...agentsRoute,
        navigation: { title: 'navigation.aiAgents', icon: Users },
      },
      {
        ...runtimesRoute,
        navigation: { title: 'navigation.aiRuntimes', icon: MonitorSmartphone },
      },
      {
        ...skillsRoute,
        navigation: { title: 'navigation.aiSkills', icon: Wrench },
      },
      {
        ...usageRoute,
        navigation: { title: 'navigation.aiUsage', icon: ChartColumn },
      },
    ],
  },
]);

// The System settings shell stays registered: it shows only the modules a viewer may open, and none until the
// application or its plugins contribute one. Business administration such as `./pages/settings/routes.js` joins it.
export function createApplicationRoutes(
  rawConfig: unknown = readAppClientRuntimeConfig(),
): readonly AppClientRouteContribution[] {
  const config = createAppClientConfig({ rawConfig });
  return includeNotificationTemplateRoutes(
    [
      appRoutes,
      settingsShellRoutes,
      systemSettingsRoutes,
      databaseExplorerRoutes,
      notificationLogRoutes,
      schedulerScheduleRoutes,
      operationLogRoutes,
      importRoutes,
    ],
    config.get<boolean>('notificationTemplates.invitationConfigured') === true,
  );
}

const routes: readonly AppClientRouteContribution[] = createApplicationRoutes();

export default routes;
