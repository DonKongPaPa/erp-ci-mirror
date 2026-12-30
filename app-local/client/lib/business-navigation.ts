import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';
import {
  Building2,
  Gauge,
  Handshake,
  Layers3,
  ShieldAlert,
  ShoppingBasket,
  UsersRound,
  Wallet,
  type LucideIcon,
} from 'lucide-react';

import packageMetadata from '../../package.json' with { type: 'json' };

import type { RouteNavigationItem } from '../routing/route-navigation.js';

/**
 * R-085 加片：侧栏只放公司事务。管理员顶层散着的业务页按业务归组；
 * 非事务的 AI 五页挪进系统设置。路径与页面授权都不变，这里只改权限过滤之后的导航树。
 */
interface BusinessGroup {
  readonly name: string;
  readonly titleKey: string;
  readonly icon: LucideIcon;
  readonly pages: readonly string[];
}

export const BUSINESS_GROUPS: readonly BusinessGroup[] = [
  {
    name: 'businessMasterData',
    titleKey: 'navigation.businessMasterData',
    // R-096 第四片起往来单位入口已从侧栏移除，本组只剩业务字典。
    icon: Layers3,
    pages: ['bizDict'],
  },
  {
    name: 'businessPurchase',
    titleKey: 'navigation.businessPurchase',
    // 不与首个子页「采购订单」的 ShoppingCart 重复，也不与盘点单的 ClipboardList 重复。
    icon: ShoppingBasket,
    // 缺料查询（R-019 W3-5）是计划用的查询，当前没有「计划」分组，先归「采购」；
    // 它的请购下游就在同组，将来有「计划」分组时再挪，路由与页面授权 id 不变。
    // R-071 条目 10 / R-015：供应商报价是采购比价的进价来源，归进本组末尾。
    pages: ['purchaseOrders', 'purchaseRequests', 'materialShortages', 'supplierQuotations'],
  },
  {
    name: 'businessSales',
    titleKey: 'navigation.businessSales',
    // 首选 ReceiptText 与第一个子页「销售订单」重复；取调研给的备选。
    icon: Handshake,
    // RS-SAL-037：员工目标管理紧跟销售订单，仍收在销售分组。
    pages: ['salesOrders', 'salesTargets', 'quotations', 'quotationParams', 'quotationFormulas', 'orderLedger', 'contactRecords', 'followUps', 'contactRecordReports'],
  },
  {
    name: 'businessFinance',
    titleKey: 'navigation.businessFinance',
    icon: Wallet,
    // R-065 第二片的四张财务页（收入、销项发票、应收对账、应付对账）排在到票记录后。
    // RS-FIN-019：到货追踪是财务域只读页，按路由次序放在支出与到票之间。
    pages: [
      'financeRequests',
      'expenses',
      'deliveryTracking',
      'invoiceReceipts',
      'incomeRecords',
      'saleInvoiceRecords',
      'receivableRecons',
      'payableRecons',
    ],
  },
  {
    name: 'businessQuality',
    titleKey: 'navigation.businessQuality',
    // 第一个子页按路由顺序是「来料检验」(ShieldCheck)，不与组的 ShieldAlert 重复。
    icon: ShieldAlert,
    // 来料检验（R-070）是质量业务页：按 R-085 归进可收起的组，不占侧栏顶层。
    // R-004：问答页紧跟质量页，仍收在质量组里，不占侧栏顶层。
    pages: ['quality', 'qualityAsk', 'wechatSettings', 'inspections', 'feedbacks'],
  },
  {
    name: 'businessProduction',
    titleKey: 'navigation.businessProduction',
    // 第一个子页「工作中心」用 Factory，组图标取 Gauge，避免重复。
    icon: Gauge,
    // 六个 MES 设置页之后依次是 W3-3 工单、W3-4 报工、R-091 的两个只读看板、R-094 的委外加工单；
    // 工价页的窄读授权与各入口的显隐都由路由的动作决定，无权的会话看不到入口。
    pages: [
      'mesWorkCenters',
      'mesOperations',
      'mesProcessRoutes',
      'mesDefectItems',
      'mesReportRules',
      // R-067：近期变更排在五个 MES 设置页之后、窄读的工价页之前。
      'processDocChanges',
      'mesOperationPrices',
      'mesWorkTimes',
      // RS-MFG-015：内部生产单是工单的上游，排在工单之前。
      'internalProductionOrders',
      // W3-3 工单与 W3-4 报工：排在 MES 设置页之后，先工单后报工。
      'workOrders',
      'workReports',
      // R-091：两个只读看板。
      'productionBoard',
      'productionStats',
      // R-094：整单委外加工单。
      'outsourcingOrders',
      // R-020 W3-2：领料单与退料单接在 MES 设置页之后。
      'productionIssueDocs',
      'materialReturnDocs',
      // R-092：单台码（含追溯查询）排在生产分组最后。
      'productUnits',
    ],
  },
  {
    // R-096 第三片：CRM 分组下挂客户。排在已有业务分组之后。
    name: 'crm',
    titleKey: 'navigation.crm',
    // 首个子页「客户」用 Contact，组图标取 UsersRound，避免重复。
    icon: UsersRound,
    pages: ['customers'],
  },
  {
    // R-096 第四片：供应商管理分组下挂供应商，排在 CRM 之后；往来单位入口已移除。
    name: 'supplierManagement',
    titleKey: 'navigation.supplierManagement',
    // 首个子页「供应商」用 Store，组图标取 Building2，避免重复。
    icon: Building2,
    pages: ['suppliers'],
  },
];

/** AI 五页以及继承父页授权的对话框：设置入口在它们上面保持选中。 */
export const AI_ROUTE_NAMES: readonly string[] = [
  'models',
  'agents',
  'runtimes',
  'runtimes-connect',
  'skills',
  'skills-new',
  'skills-detail',
  'usage',
];

const AI_GROUP = 'ai';
const SETTINGS_GROUP = 'settings';
const SETTINGS_AI_CATEGORY = 'settingsAi';
const SETTINGS_SYSTEM_CATEGORY = 'settingsSystem';

function isSettings(item: RouteNavigationItem): boolean {
  return (
    item.route.name === SETTINGS_GROUP &&
    item.route.children?.some((child) => child.name === 'settingsHome') === true
  );
}

function groupRoute(group: BusinessGroup): AppClientRegisteredRoute {
  return {
    name: group.name,
    id: group.name,
    path: `/business/${group.name}`,
    // 标题词条按路由的包名去查（navigation-menu 里 useTranslation(route.packageName)）：
    // 写成占位的 'application' 会在外壳测试的词条表里查不到（2026-11-28 起主线上八个外壳测试因此红）。
    packageName: packageMetadata.name,
    source: 'application',
    auth: 'required',
    authz: 'skip',
    navigation: { title: group.titleKey, icon: group.icon },
    children: [],
  };
}

function findRoute(
  routes: readonly AppClientRegisteredRoute[],
  name: string,
): AppClientRegisteredRoute | undefined {
  for (const route of routes) {
    if (route.name === name) return route;
    const nested = findRoute(route.children ?? [], name);
    if (nested) return nested;
  }
  return undefined;
}

/** 把 AI 组从侧栏摘掉，五页挂到系统设置已有的 AI 分类里；授权过滤在前，没权限的页不会进来。 */
function moveAiIntoSettings(
  items: readonly RouteNavigationItem[],
  routes: readonly AppClientRegisteredRoute[],
): readonly RouteNavigationItem[] {
  const ai = items.find((item) => item.route.name === AI_GROUP);
  if (!ai || ai.children.length === 0) return items;
  const settings = items.find(isSettings);
  if (!settings) return items;
  const categoryRoute = findRoute(routes, SETTINGS_AI_CATEGORY) ?? {
    name: SETTINGS_AI_CATEGORY,
    id: SETTINGS_AI_CATEGORY,
    path: '/settings/ai',
    packageName: 'application',
    source: 'application',
    auth: 'required',
    authz: 'skip',
    navigation: { title: 'settings.categories.ai' },
    children: [],
  };
  const category: RouteNavigationItem = {
    route: categoryRoute,
    children: ai.children,
  };
  const children = [...settings.children, category].sort((left, right) => {
    const order = [
      'settingsAccount',
      'settingsBusiness',
      SETTINGS_AI_CATEGORY,
      SETTINGS_SYSTEM_CATEGORY,
    ];
    return order.indexOf(left.route.name) - order.indexOf(right.route.name);
  });
  return items.flatMap((item) => {
    if (item === ai) return [];
    if (item === settings) return [{ ...settings, children }];
    return [item];
  });
}

/** 业务页归组，顶层只剩首页与组；业务角色仍是全部展开的节，链接数不变。 */
function groupBusinessPages(
  items: readonly RouteNavigationItem[],
): readonly RouteNavigationItem[] {
  const buckets = new Map<string, RouteNavigationItem[]>();
  const others: RouteNavigationItem[] = [];
  for (const item of items) {
    const group = BUSINESS_GROUPS.find((entry) =>
      entry.pages.includes(item.route.name),
    );
    if (!group) {
      others.push(item);
      continue;
    }
    buckets.set(group.name, [...(buckets.get(group.name) ?? []), item]);
  }
  const grouped = BUSINESS_GROUPS.flatMap((group) => {
    const children = buckets.get(group.name) ?? [];
    return children.length ? [{ route: groupRoute(group), children }] : [];
  });
  const first = others.filter((item) => item.route.name === 'home');
  const hr = others.filter((item) => item.route.name === 'hr');
  const tailGroups = ['inventory', 'approvals'].flatMap((name) =>
    others.filter((item) => item.route.name === name),
  );
  const settings = others.filter(isSettings);
  const used = [...first, ...hr, ...tailGroups, ...settings];
  const rest = others.filter((item) => !used.includes(item));
  return [...first, ...hr, ...grouped, ...tailGroups, ...rest, ...settings];
}

/**
 * 没有自己页面的分组只有一个可读子页时，展开它要点两次、子项也只有一条：
 * 直接换成那条有权限的页面入口。权限过滤在前，这里只看过滤后剩下的孩子。
 * 有多个子页的分组仍保留分组，不改分组结构和顺序。
 */
function flattenSinglePageGroups(
  items: readonly RouteNavigationItem[],
): readonly RouteNavigationItem[] {
  return items.flatMap((item) => {
    // 只处理审计点名的「物料与库存」：只有一个可读子页时白点一次。
    // 其它分组的既有结构由导航测试钉住，不跟着改。
    if (
      item.route.name !== 'inventory' ||
      item.route.componentLoader ||
      item.children.length !== 1
    )
      return [item];
    const only = item.children[0];
    return only.route.componentLoader ? [only] : [item];
  });
}

export function organizeCompanyNavigation(
  items: readonly RouteNavigationItem[],
  routes: readonly AppClientRegisteredRoute[],
): readonly RouteNavigationItem[] {
  return flattenSinglePageGroups(groupBusinessPages(moveAiIntoSettings(items, routes)));
}
