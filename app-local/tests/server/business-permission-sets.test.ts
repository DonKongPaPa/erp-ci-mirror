import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { createAppTest } from '../helpers/test-app.js';
import { expect } from 'vitest';

import inventoryCostViewSeed, {
  inventoryCostViewGrant,
} from '../../database/main/seeds/202612010020_seed_inventory_cost_view.js';
import purchaseFromSalesSeed, {
  purchaseOptionsGrant,
} from '../../database/main/seeds/202612010021_seed_purchase_from_sales.js';
import partnerOptionsSeed, {
  PARTNER_OPTIONS_GRANTS,
  PARTNER_OPTIONS_TARGETS,
  persistPartnerOptionsGrants,
} from '../../database/main/seeds/202612130002_seed_partner_options_grants.js';
import labelTemplateGrantsSeed, {
  LABEL_TEMPLATE_ROLES,
  labelTemplatePermissionSets,
  labelTemplateViewGrant,
  persistLabelTemplateGrants,
} from '../../database/main/seeds/202612130003_seed_label_template_grants.js';
import type { QueryAdapter } from '@nocobase/db';

import businessPermissionSetsSeed, {
  businessPermissionSets,
  ensureBusinessPermissionSets,
  persistBusinessPermissionSets,
} from '../../database/main/seeds/202611240001_seed_business_permission_sets.js';
import { APPROVAL_GRANT } from '../../database/main/seeds/202611280002_seed_staff_approval_grants.js';
import catchupSeed from '../../database/main/seeds/202611280001_seed_business_permission_sets_catchup.js';
import orderReviewGrantsSeed, {
  orderReviewPermissionSets,
  persistOrderReviewGrants,
  planningPermissionSet,
  salesReviewPermissionSet,
} from '../../database/main/seeds/202611280003_seed_order_review_grants.js';
import orderReviewPageGrantsSeed, {
  persistOrderReviewPageGrants,
  planningPageGrants as expectedPlanningPageGrants,
  salesPageGrants as expectedSalesPageGrants,
} from '../../database/main/seeds/202611280015_seed_order_review_page_grants.js';
import docPrintSeed, {
  docPrintPermissionSets,
  persistDocPrintGrants,
  purchaseDocPrintGrants,
  salesDocPrintGrants,
  warehouseDocPrintGrants,
} from '../../database/main/seeds/202611280006_seed_doc_print_grants.js';
import { salesCustomerDocPrintGrants } from '../../database/main/seeds/202612220003_seed_doc_print_customer_grants.js';
import { planningStockBalanceViewGrants } from '../../database/main/seeds/202612230001_seed_planning_stock_balance_view_grants.js';
import { qualitySourceViewGrants } from '../../database/main/seeds/202612230002_seed_quality_source_view_grants.js';
import { warehouseFqcAndReceiveGrant } from '../../database/main/seeds/202612230004_seed_warehouse_fqc_and_receive_grants.js';
import {
  wechatGroupGrantsFor,
} from '../../database/main/seeds/202612230005_seed_wechat_group_grants.js';
import {
  bomExplodeGrant as issueBomExplodeGrant,
  inventoryWarehouseViewGrant as issueInventoryWarehouseViewGrant,
  warehouseIssueViewGrant,
} from '../../database/main/seeds/202612310001_seed_production_issue_grants.js';
import { financePageGrants as expectedFinancePageGrants } from '../../database/main/seeds/202611280004_seed_finance_page_grants.js';
import financeRequestGrantsSeed, {
  financeFinanceRequestGrant,
  financeRequestPermissionSets,
  persistFinanceRequestGrants,
  staffFinanceRequestGrant,
} from '../../database/main/seeds/202611280017_seed_finance_request_grants.js';
import financeReconciliationGrantsSeed, {
  financeReconciliationGrants as expectedReconciliationGrants,
  financeReconciliationPermissionSets,
  persistFinanceReconciliationGrants,
} from '../../database/main/seeds/202611280019_seed_finance_reconciliation_grants.js';
import financeRequestPageGrantsSeed, {
  financeRequestPageGrant,
  financeRequestPagePermissionSets,
  persistFinanceRequestPageGrants,
} from '../../database/main/seeds/202611280018_seed_finance_request_page_grants.js';
import {
  financeReconciliationPageGrants as expectedReconciliationPageGrants,
} from '../../database/main/seeds/202611280028_seed_finance_reconciliation_page_grants.js';
import bomGrantsSeed, {
  bomPermissionSets,
  bomReadGrant as expectedBomReadGrant,
  craftPermissionSet,
  persistBomGrants,
  planningBomPermissionSet,
} from '../../database/main/seeds/202611280022_seed_bom_grants.js';
import bomPageGrantsSeed, {
  bomPageGrant as expectedBomPageGrant,
  bomPagePermissionSets,
  persistBomPageGrants,
} from '../../database/main/seeds/202611280026_seed_bom_page_grants.js';
import shortageGrantsSeed, {
  materialShortagePermissionSets,
  persistMaterialShortageGrants,
  planningShortageGrant,
  readerShortageGrant,
  staffShortageGrant,
} from '../../database/main/seeds/202611280033_seed_material_shortage_grants.js';
import iqcGrantsSeed, {
  iqcPermissionSets,
  inspectorIqcGrant,
  managerIqcGrant,
  persistIqcGrants,
  purchaseIqcGrant,
  warehouseIqcGrant,
} from '../../database/main/seeds/202611280021_seed_iqc_grants.js';
import iqcPageGrantsSeed, {
  IQC_PAGE_TARGETS,
  inspectionsPageGrant,
  iqcPagePermissionSets,
  persistIqcPageGrants,
} from '../../database/main/seeds/202611280025_seed_iqc_page_grants.js';
import {
  INSPECTION_RESULTS_PAGE_TARGETS,
  inspectionResultsPageGrant,
} from '../../database/main/seeds/202612020001_seed_inspection_results_page_grants.js';
import mesGrantsSeed, {
  MES_ROLES,
  mesGrant as expectedMesGrant,
  mesPermissionSets,
  persistMesGrants,
  productionPermissionSet,
} from '../../database/main/seeds/202611280031_seed_mes_grants.js';
import reportRulesSeed, {
  persistReportRules,
  REPORT_RULE_DEFAULTS,
} from '../../database/main/seeds/202611280032_seed_mes_report_rules.js';
import workOrderGrantsSeed, {
  persistWorkOrderGrants,
  WORK_ORDER_ROLES,
  workOrderGrantsFor,
} from '../../database/main/seeds/202611280034_seed_work_order_grants.js';
import {
  INTERNAL_COMPLETE_ROLES,
  internalCompleteGrantsFor,
} from '../../database/main/seeds/202612010022_seed_internal_production_complete_grant.js';
import {
  supplierQuotationGrants,
} from '../../database/main/seeds/202612010023_seed_supplier_quotation_grants.js';
import { DELIVERY_TRACKING_PAGE_GRANT } from '../../database/main/seeds/202612020002_seed_delivery_tracking_page_grant.js';
import { productUnitGrantsFor } from '../../database/main/seeds/202611280036_seed_product_unit_grants.js';
import {
  PRODUCTION_MATERIAL_ROLES,
  productionMaterialGrantsFor,
} from '../../database/main/seeds/202611280037_seed_work_order_material_grants.js';
import ipqcFqcGrantsSeed, {
  IPQC_FQC_ACTIONS,
  ipqcFqcPermissionSets,
  persistIpqcFqcGrants,
  productionIpqcFqcGrant,
  warehouseIpqcFqcGrant,
} from '../../database/main/seeds/202611280038_seed_ipqc_fqc_grants.js';
import dashboardGrantsSeed, {
  dashboardGrantsFor,
  DASHBOARD_ROLES,
  persistDashboardGrants,
} from '../../database/main/seeds/202611280040_seed_production_dashboard_grants.js';
import {
  correctionGrant,
  TARGET_ROLES as CORRECTION_ROLES,
} from '../../database/main/seeds/202611280042_seed_document_correction_grants.js';
import { planningBizDictShortageGrants } from '../../database/main/seeds/202612200001_seed_planning_bizdict_shortage_grants.js';
import { craftBomCreateItemsPageGrants } from '../../database/main/seeds/202612210001_seed_craft_bom_create_items_page_grants.js';
import { craftItemsCreateGrants } from '../../database/main/seeds/202612220001_seed_craft_items_create_grant.js';
import { planningGapGrants } from '../../database/main/seeds/202611280041_seed_planning_gap_grants.js';
import { planningReviewGrants } from '../../database/main/seeds/202611280044_seed_planning_review_grants.js';
import itemViewGrantsSeed, {
  itemViewGrantsFor,
  ITEM_VIEW_ROLES,
} from '../../database/main/seeds/202611280043_seed_item_view_for_warehouse_production_grants.js';
import purchaseRequestGrantsSeed, {
  planningPurchaseRequestGrant,
  purchasePurchaseRequestGrant,
  purchaseRequestPermissionSets,
  staffPurchaseRequestGrant,
} from '../../database/main/seeds/202611280007_seed_purchase_request_grants.js';
import purchaseRequestPageGrantsSeed, {
  persistPurchaseRequestPageGrants,
  purchaseRequestPageGrant,
  purchaseRequestPagePermissionSets,
} from '../../database/main/seeds/202611280012_seed_purchase_request_page_grants.js';
import { qualityAskPageGrant } from '../../database/main/seeds/202611290001_seed_quality_ask_page.js';
import customerFinanceLedgerSeed, {
  CUSTOMER_FINANCE_LEDGER_TARGETS,
  customerFinanceLedgerGrant,
  persistCustomerFinanceLedgerGrant,
} from '../../database/main/seeds/202612010001_seed_customer_finance_ledger_grant.js';
import {
  contactRecordGrants,
} from '../../database/main/seeds/202611300013_seed_contact_record_grants.js';
import {
  quotationConfigGrants,
} from '../../database/main/seeds/202612010021_seed_quotation_config_grants.js';
import customersPageGrantsSeed, {
  CUSTOMERS_PAGE_TARGETS,
  customersPageGrant,
  persistCustomersPageGrants,
} from '../../database/main/seeds/202611300002_seed_customers_page_grants.js';
import suppliersPageGrantsSeed, {
  SUPPLIERS_PAGE_TARGETS,
  suppliersPageGrant,
  persistSuppliersPageGrants,
} from '../../database/main/seeds/202611300003_seed_suppliers_page_grants.js';
import initiatorScopeSeed, {
  grantPurchaseShortageConvert,
  purchaseShortageConvertGrant,
  revokeInitiatorGrants,
  staffPurchaseRequestViewGrant,
  staffShortageWritableGrant,
} from '../../database/main/seeds/202611300001_seed_initiator_scope_revocation.js';
import partnersPageRevocationSeed, {
  revokePartnersPageGrant,
} from '../../database/main/seeds/202611300004_seed_partners_page_revocation.js';
import deptManagerRequestsSeed, {
  DEPT_MANAGER_GRANTS,
  deptManagerPurchaseRequestGrant,
} from '../../database/main/seeds/202611300005_seed_dept_manager_request_grants.js';
import followupSeed, {
  deptManagerFullGrant,
  followupItemViewGrant,
  FOLLOWUP_TARGETS,
  purchaseWritesGrant,
} from '../../database/main/seeds/202611300006_seed_followup_grants.js';
import changesItemViewSeed, {
  ITEM_VIEW_ROLES_FOR_CHANGES,
  itemViewGrantForChanges,
} from '../../database/main/seeds/202611300007_seed_process_doc_changes_item_view_grants.js';
import inspectorRulesViewSeed, {
  QUALITY_INSPECTOR_TARGET,
  routingRulesViewGrant,
} from '../../database/main/seeds/202611300008_seed_quality_inspector_routing_rules_view.js';
import financeSalesReturnsRevocationSeed, {
  revokeFinanceSalesReturnsPageGrant,
  salesReturnsPageGrant,
} from '../../database/main/seeds/202611300009_seed_finance_sales_returns_page_revocation.js';
import managerRulesViewSeed, {
  MANAGER_ROUTING_RULES_VIEW_SCOPES,
  managerRoutingRulesViewGrant,
  QUALITY_MANAGER_TARGET,
} from '../../database/main/seeds/202611300011_seed_quality_manager_routing_rules_view.js';
import stocktakingTransferSeed, {
  financeStocktakingGrant,
  persistStocktakingTransferGrants,
  stocktakingTransferPermissionSets,
  warehouseStocktakingTransferGrants,
} from '../../database/main/seeds/202611280010_seed_stocktaking_transfer_grants.js';
import stocktakingTransferPageSeed, {
  persistStocktakingTransferPageGrants,
  stocktakingPageGrant,
  stocktakingTransferPagePermissionSets,
  transferPageGrant,
} from '../../database/main/seeds/202611280013_seed_stocktaking_transfer_page_grants.js';
import quotationGrantsSeed, {
  persistQuotationGrants,
  salesQuotationGrant,
  salesQuotationPermissionSet,
} from '../../database/main/seeds/202611280009_seed_quotation_grants.js';
import quotationPageGrantsSeed, {
  persistQuotationPageGrants,
  quotationPageGrant,
  quotationPagePermissionSet,
} from '../../database/main/seeds/202611280016_seed_quotation_page_grants.js';
import {
  quotationViewCostGrant,
  quotationViewCostRoles,
} from '../../database/main/seeds/202612220002_seed_quotation_view_cost_grants.js';
import returnsSeed, {
  financeSalesReturnGrant,
  persistReturnGrants,
  purchaseReturnsGrant,
  returnPermissionSets,
  salesReturnsGrant,
  warehousePurchasePostGrant,
  warehousePurchasePostViewGrant,
  warehouseSalesPostGrant,
  warehouseSalesPostViewGrant,
} from '../../database/main/seeds/202611280020_seed_returns_grants.js';
import returnsPageSeed, {
  persistReturnsPageGrants,
  purchaseReturnsPageGrant,
  returnsPagePermissionSets,
  salesReturnsPageGrant,
} from '../../database/main/seeds/202611280027_seed_returns_page_grants.js';
import { reportEntryGrant, REPORT_ROLES } from '../../database/main/seeds/202611280023_seed_reports_grants.js';
import {
  outsourcingGrant,
  OUTSOURCE_ROLES,
} from '../../database/main/seeds/202611280035_seed_outsourcing_grants.js';
import reportsPageGrantsSeed, {
  hasReportsPageGrant,
  persistReportsPageGrants,
  reportsPageGrant,
  reportsPagePermissionSets,
} from '../../database/main/seeds/202611280029_seed_reports_page_grants.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-013 四个业务角色的 seed（验收标准第 1 条与第 11 条的前一半）。
 *
 * 角色的定义写在 seed 文件里，先在这里断言它的形状与设计一致（key、名称、授权、
 * 数据范围全部填 allRecords、没有「用户」资源的任何动作），再让 seed 写进库。
 * seed 的行为另测三件：重复执行不重复建、管理员改过的角色不被覆盖、已有的角色
 * 被跳过之后其余的角色仍要建出来（循环里用 continue，不是 return）。
 */
/** 两个质量角色持有确认记录表的全量范围：确认要读要写这张表。 */
const qualityFqcScopes = {
  fqcMessages: 'allRecords',
  fqcScreenings: 'allRecords',
  fqcTickets: 'allRecords',
  fqcScreeningReviews: 'allRecords',
};

/** R-003 S2：部门主管的「查看」只配工单表的「本部门及下级」。 */
const deptFqcScopes = { fqcTickets: 'org.myDepartmentsAndBelow' };

/** R-026「提交反馈」：两张表都只有「仅本人」。 */
const submitFqcScopes = {
  fqcMessages: 'recordsIOwn',
  fqcScreenings: 'recordsIOwn',
};

/** R-026「维护反馈单」：三张表都是「全部」。 */
const maintainFqcScopes = {
  fqcMessages: 'allRecords',
  fqcScreenings: 'allRecords',
  fqcTickets: 'allRecords',
};

const pageGrant = {
  resource: { type: 'page', id: 'quality' },
  actions: [{ action: 'access' }],
};

/** R-026：反馈单页的页面授权。 */
const feedbackPageGrant = {
  resource: { type: 'page', id: 'feedback' },
  actions: [{ action: 'access' }],
};

const knowledgePageGrant = {
  resource: { type: 'page', id: 'knowledge' },
  actions: [{ action: 'access' }],
};

/** R-014 页面片：客户与供应商页的页面授权，销售与采购各一条。 */
const partnersPageGrant = {
  resource: { type: 'page', id: 'partners' },
  actions: [{ action: 'access' }],
};

const pageGrantOf = (id: string) => ({
  resource: { type: 'page', id },
  actions: [{ action: 'access' }],
});
/** R-020 页面片：仓库页给仓管、采购、销售；库存查询、入库单、出库单只给仓管。 */
const warehousesPageGrant = pageGrantOf('warehouses');
const stockPageGrant = pageGrantOf('stock');
const inboundOrdersPageGrant = pageGrantOf('inboundOrders');
const outboundOrdersPageGrant = pageGrantOf('outboundOrders');
/** R-019 页面片：物料页的页面授权，销售与采购各一条；写（items.manage）不给任何业务角色。 */
const itemsPageGrant = {
  resource: { type: 'page', id: 'items' },
  actions: [{ action: 'access' }],
};
/** R-021 / R-022 页面片：采购只进采购订单页，销售只进销售订单页。 */
const purchaseOrdersPageGrant = {
  resource: { type: 'page', id: 'purchaseOrders' },
  actions: [{ action: 'access' }],
};
const salesOrdersPageGrant = {
  resource: { type: 'page', id: 'salesOrders' },
  actions: [{ action: 'access' }],
};

/** R-002：知识库的业务键是 `{ type: 'kb', id: 'kb.knowledge' }`，动作名带档位。 */
const knowledgeGrant = (action: 'manage.related' | 'propose.related') => ({
  resource: { type: 'kb', id: 'kb.knowledge' },
  actions: [{ action }],
});

const qualityViewScopes = {
  ...qualityFqcScopes,
  fqcRoutingRules: 'allRecords',
};
const qualityHandleScopes = {
  ...qualityFqcScopes,
  fqcRoutingRules: 'allRecords',
};
const ticketScopes = { fqcTickets: 'allRecords' };
const configureScopes = { fqcRoutingRules: 'allRecords' };

const fqcTicket = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    { action: 'ticket', policy: { type: 'composite', scopes: ticketScopes } },
  ],
};

const fqcConfigure = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    {
      action: 'configure',
      policy: { type: 'composite', scopes: configureScopes },
    },
  ],
};

const fqcView = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    {
      action: 'view',
      policy: { type: 'composite', scopes: qualityViewScopes },
    },
  ],
};

const fqcInspectorView = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    { action: 'view', policy: { type: 'composite', scopes: qualityFqcScopes } },
  ],
};

const fqcHandle = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    {
      action: 'handle',
      policy: { type: 'composite', scopes: qualityHandleScopes },
    },
  ],
};

const fqcViewOnly = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    { action: 'view', policy: { type: 'composite', scopes: deptFqcScopes } },
  ],
};

/** R-026：两个新动作各自成一条授权，不并进上面那条「查看、处理」。 */
const fqcSubmit = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    {
      action: 'submit',
      policy: { type: 'composite', scopes: submitFqcScopes },
    },
  ],
};

const fqcMaintain = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    {
      action: 'maintain',
      policy: { type: 'composite', scopes: maintainFqcScopes },
    },
  ],
};

/** R-025：班次定义不是人员信息，独立资源；staff 只读，没有 policy、没有页面授权。 */
const shiftsViewGrant = {
  resource: { type: 'composite', id: 'shifts' },
  actions: [{ action: 'view' }],
};

/** R-072：字典与两个收窄选项端点的只读授权；维护只给 root，不进任何业务角色。 */
const bizDictGrant = {
  resource: { type: 'composite', id: 'bizDict' },
  actions: [{ action: 'view' }],
};
const bizOptionsGrant = {
  resource: { type: 'composite', id: 'bizOptions' },
  actions: [{ action: 'view' }],
};

/** R-014：销售只拿 customers，采购只拿 suppliers，各三个动作。 */
const customerGrant = {
  resource: { type: 'composite', id: 'customers' },
  actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }],
};
const supplierGrant = {
  resource: { type: 'composite', id: 'suppliers' },
  actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }],
};

/** R-021/R-022：订单六动作各一条，另给物料与仓库只读；动作清单无删除。 */
const purchaseOrderGrant = {
  resource: { type: 'composite', id: 'purchaseOrders' },
  actions: [
    'view',
    'create',
    'update',
    'submit',
    'cancel',
    'createReceipt',
  ].map((action) => ({ action })),
};
const salesOrderGrant = {
  resource: { type: 'composite', id: 'salesOrders' },
  actions: ['view', 'create', 'update', 'submit', 'cancel', 'createIssue'].map(
    (action) => ({ action }),
  ),
};
const orderItemRead = {
  resource: { type: 'composite', id: 'items' },
  actions: [{ action: 'view' }],
};
const orderWarehouseRead = {
  resource: { type: 'composite', id: 'inventory' },
  actions: [{ action: 'warehouseView' }],
};

/** R-019 加片：采购拿采购价、销售拿销售价；两个动作互不交叉，仓管两个都不给。 */
const purchasePriceGrant = {
  resource: { type: 'composite', id: 'items' },
  actions: [{ action: 'viewPurchasePrice' }],
};
const salesPriceGrant = {
  resource: { type: 'composite', id: 'items' },
  actions: [{ action: 'viewSalesPrice' }],
};

/** R-021/R-022 加片：订单价格管控，采购与销售各一份。 */
const purchaseOrderPriceGrant = {
  resource: { type: 'composite', id: 'purchaseOrders' },
  actions: [{ action: 'viewPrice' }],
};
const salesOrderPriceGrant = {
  resource: { type: 'composite', id: 'salesOrders' },
  actions: [{ action: 'viewPrice' }],
};

/** R-020：仓管五个库存动作，不含 warehouseManage。 */
const inventoryGrant = {
  resource: { type: 'composite', id: 'inventory' },
  actions: [
    { action: 'warehouseView' },
    { action: 'stockView' },
    { action: 'stockWrite' },
    { action: 'stockPost' },
    { action: 'stockVoid' },
  ],
};

const stockPriceViewGrant = {
  resource: { type: 'composite', id: 'inventory' },
  actions: [{ action: 'stockPriceView' }],
};
const purchaseReceiveGrant = {
  resource: { type: 'composite', id: 'purchaseOrders' },
  actions: [{ action: 'receive' }],
};
const salesShipGrant = {
  resource: { type: 'composite', id: 'salesOrders' },
  actions: [{ action: 'ship' }],
};
const reviewGrant = {
  resource: { type: 'composite', id: 'orderReviews' },
  actions: ['view', 'create', 'update', 'submit', 'confirm', 'void'].map((action) => ({ action })),
};
const reviewViewGrant = {
  resource: { type: 'composite', id: 'orderReviews' },
  actions: [{ action: 'view' }],
};
const ledgerViewGrant = {
  resource: { type: 'composite', id: 'salesOrders' },
  actions: [{ action: 'ledgerView' }],
};

const expectedRoles = {
  quality_manager: {
    title: { key: 'permissionSets.business.qualityManager', ns: 'app-local' },
    grants: [
      pageGrant,
      fqcView,
      fqcHandle,
      fqcTicket,
      fqcConfigure,
      feedbackPageGrant,
      fqcSubmit,
      fqcMaintain,
      knowledgePageGrant,
      knowledgeGrant('manage.related'),
    ],
  },
  quality_inspector: {
    title: { key: 'permissionSets.business.qualityInspector', ns: 'app-local' },
    grants: [
      pageGrant,
      fqcInspectorView,
      fqcHandle,
      fqcTicket,
      feedbackPageGrant,
      fqcSubmit,
      fqcMaintain,
      knowledgePageGrant,
      knowledgeGrant('propose.related'),
    ],
  },
  dept_manager: {
    title: { key: 'permissionSets.business.deptManager', ns: 'app-local' },
    grants: [pageGrant, fqcViewOnly],
  },
  staff: {
    title: { key: 'permissionSets.business.staff', ns: 'app-local' },
    grants: [feedbackPageGrant, fqcSubmit, shiftsViewGrant],
  },
  warehouse: {
    title: { key: 'permissionSets.business.warehouse', ns: 'app-local' },
    grants: [
      warehousesPageGrant,
      stockPageGrant,
      inboundOrdersPageGrant,
      outboundOrdersPageGrant,
      inventoryGrant,
      stockPriceViewGrant,
      purchaseReceiveGrant,
      salesShipGrant,
      bizDictGrant,
      bizOptionsGrant,
    ],
  },
  sales: {
    title: { key: 'permissionSets.business.sales', ns: 'app-local' },
    grants: [
      partnersPageGrant,
      salesOrdersPageGrant,
      warehousesPageGrant,
      customerGrant,
      salesOrderGrant,
      orderItemRead,
      orderWarehouseRead,
      itemsPageGrant,
      bizDictGrant,
      bizOptionsGrant,
      salesPriceGrant,
      salesOrderPriceGrant,
    ],
  },
  finance: {
    title: { key: 'permissionSets.business.finance', ns: 'app-local' },
    grants: [
      {
        resource: { type: 'composite', id: 'expenses' },
        actions: ['view', 'create', 'update', 'confirm', 'void'].map((action) => ({ action })),
      },
      {
        resource: { type: 'composite', id: 'invoiceReceipts' },
        actions: ['view', 'create', 'update', 'confirm', 'void'].map((action) => ({ action })),
      },
      {
        resource: { type: 'composite', id: 'purchaseOrders' },
        actions: [{ action: 'financeView' }],
      },
      bizDictGrant,
      bizOptionsGrant,
    ],
  },
  purchase: {
    title: { key: 'permissionSets.business.purchase', ns: 'app-local' },
    grants: [
      partnersPageGrant,
      purchaseOrdersPageGrant,
      warehousesPageGrant,
      supplierGrant,
      purchaseOrderGrant,
      orderItemRead,
      orderWarehouseRead,
      itemsPageGrant,
      bizDictGrant,
      bizOptionsGrant,
      purchasePriceGrant,
      purchaseOrderPriceGrant,
    ],
  },
  // R-019 波 2：新角色 craft 只由 022 号新种子建，原种子一份都不带。
  craft: {
    title: { key: 'permissionSets.business.craft', ns: 'app-local' },
    grants: [expectedBomReadGrant],
  },
} as const;

/** R-020 波 2：退货授权只在补丁种子里声明，原种子一份都不带。 */
const expectedReturnsGrantsByRole = {
  purchase: [purchaseReturnsGrant],
  sales: [salesReturnsGrant],
  warehouse: [
    {
      resource: warehousePurchasePostGrant.resource,
      actions: [...warehousePurchasePostGrant.actions, ...warehousePurchasePostViewGrant.actions],
    },
    {
      resource: warehouseSalesPostGrant.resource,
      actions: [...warehouseSalesPostGrant.actions, ...warehouseSalesPostViewGrant.actions],
    },
  ],
  finance: [financeSalesReturnGrant],
} as const;

/** R-064：planning 与给 sales 的两条补丁授权从新种子取，断言照旧逐项钉住。 */
const expectedNewRoles = {
  planning: {
    title: { key: 'permissionSets.business.planning', ns: 'app-local' },
    grants: [reviewGrant, ledgerViewGrant],
  },
} as const;
const expectedSalesAdditions = [reviewViewGrant, ledgerViewGrant] as const;

/** R-021 波 1 加片：新种子给三个现成角色各追加一条请购单授权。 */
const expectedPurchaseRequestAdditions = {
  planning: [planningPurchaseRequestGrant],
  staff: [staffPurchaseRequestGrant],
  purchase: [purchasePurchaseRequestGrant],
} as const;
/** R-019 波 3 加片二：新种子给四个现成角色各追加一条缺料授权（033 排在最后）。 */
const expectedShortageAdditions = {
  planning: [planningShortageGrant],
  staff: [staffShortageGrant],
  craft: [readerShortageGrant],
  purchase: [readerShortageGrant],
} as const;

/** R-021 波 2：三个角色各补一条请购单页面授权，root 天然全通、不写进任何权限集。 */
const expectedPurchaseRequestPageGrants = {
  planning: [purchaseRequestPageGrant],
  staff: [purchaseRequestPageGrant],
  purchase: [purchaseRequestPageGrant],
} as const;
/** R-076：三颗打印补丁按角色钉住；仓管只有 print，没有 printPrice。 */
const expectedDocPrintGrants = {
  warehouse: warehouseDocPrintGrants,
  purchase: purchaseDocPrintGrants,
  sales: salesDocPrintGrants,
} as const;

/** R-066：新种子给 staff 与 finance 各追加一条请款单授权。 */
const expectedFinanceRequestAdditions = {
  staff: [staffFinanceRequestGrant],
  finance: [financeFinanceRequestGrant],
} as const;
/** R-066 页面片：新种子给 staff 与 finance 各追加一条页面授权，root 天然全通、不写进权限集。 */
const expectedFinanceRequestPageGrants = {
  staff: [financeRequestPageGrant],
  finance: [financeRequestPageGrant],
} as const;
/** R-070：021 排在 018 之后，四个现成角色各追加一条检验授权；别的角色一份没有。 */
/** R-023 W3-1：031 种子给五个角色 view、给 finance priceView；maintain 只给 root。 */
const mesViewGrant = {
  resource: { type: 'composite', id: 'mesSettings' },
  actions: [{ action: 'view' }],
};
const mesPriceViewGrant = {
  resource: { type: 'composite', id: 'mesSettings' },
  actions: [{ action: 'priceView' }],
};
const expectedMesAdditions = {
  craft: [mesViewGrant],
  planning: [mesViewGrant],
  production: [mesViewGrant],
  warehouse: [mesViewGrant],
  quality_inspector: [mesViewGrant],
  finance: [mesPriceViewGrant],
} as const;

/** R-067：039 种子给五个角色补 processDocuments 动作，craft 另多一个 maintain。 */
const processDocReadGrant = {
  resource: { type: 'composite', id: 'processDocuments' },
  actions: [{ action: 'view' }, { action: 'download' }],
};
const processDocCraftGrant = {
  resource: { type: 'composite', id: 'processDocuments' },
  actions: [{ action: 'view' }, { action: 'maintain' }, { action: 'download' }],
};
const expectedProcessDocAdditions = {
  craft: [processDocCraftGrant],
  planning: [processDocReadGrant],
  quality_manager: [processDocReadGrant],
  quality_inspector: [processDocReadGrant],
  production: [processDocReadGrant],
} as const;

/** R-023 W3-3/4：034 种子给六个角色追加工单与报工授权，排在 032 之后。 */
/** R-091：040 种子给七个现成岗位各补一个看板只读动作，见 SEED_ADDITIONS。 */
const expectedWorkOrderAdditions: Readonly<Record<string, readonly unknown[]>> =
  Object.fromEntries(WORK_ORDER_ROLES.map((role) => [role, workOrderGrantsFor(role)]));

/** R-023 复刻补齐（第三批）：022 种子只给两个能下达内部生产单的角色追加 complete。 */
const expectedInternalCompleteAdditions: Readonly<Record<string, readonly unknown[]>> =
  Object.fromEntries(
    INTERNAL_COMPLETE_ROLES.map((role) => [role, internalCompleteGrantsFor(role)]),
  );

/** R-020 复刻波 3：037 种子给五个角色追加领料、退料与可入库窄读授权，排在 034 之后。 */
const expectedProductionMaterialAdditions: Readonly<Record<string, readonly unknown[]>> =
  Object.fromEntries(PRODUCTION_MATERIAL_ROLES.map((role) => [role, productionMaterialGrantsFor(role)]));

const expectedIqcAdditions = {
  quality_inspector: [inspectorIqcGrant],
  quality_manager: [managerIqcGrant],
  purchase: [purchaseIqcGrant],
  warehouse: [warehouseIqcGrant],
} as const;

/** R-070 复刻波 3 加片二：038 种子给车间 view、给仓管 FQC 窄读，排在 037 之后。 */
const expectedIpqcFqcAdditions: Readonly<Record<string, readonly unknown[]>> = {
  production: [productionIpqcFqcGrant],
  warehouse: [warehouseIpqcFqcGrant],
};
/** R-020 波 1：盘点与调拨授权只在补丁种子里声明，原种子一份都不带。 */
const warehouseStocktakingGrants = warehouseStocktakingTransferGrants;
const expectedStocktakingGrantsByRole = {
  warehouse: warehouseStocktakingGrants,
  finance: [financeStocktakingGrant],
} as const;
/** R-020 波 2：仓库两页给仓管，盘点单页给财务；root 天然全通，不写进权限集。 */
const expectedStocktakingPageGrants = {
  warehouse: [stocktakingPageGrant, transferPageGrant],
  finance: [stocktakingPageGrant],
} as const;
/** R-020 波 2 加片二页面片：采购/销售各一页，仓管两页，财务只销售退货页。 */
const expectedReturnsPageGrants = {
  purchase: [purchaseReturnsPageGrant],
  sales: [salesReturnsPageGrant],
  warehouse: [purchaseReturnsPageGrant, salesReturnsPageGrant],
  finance: [salesReturnsPageGrant],
} as const;
/** R-022 复刻波 1：报价六个动作只追加给 sales，别的角色一份没有。 */
const expectedQuotationGrants = [salesQuotationGrant] as const;
/** R-022 波 2：报价单页面授权也只给 sales；root 天然全通，不写进权限集。 */
const expectedQuotationPageGrants = [quotationPageGrant] as const;
/** R-064 页面片：planning 多两条页面授权与选人的 bizOptions.view，sales 只多台账页。 */
const expectedPageGrantsByRole = {
  planning: expectedPlanningPageGrants,
  sales: expectedSalesPageGrants,
} as const;
/** R-078 页面片：029 只给五个岗位各补一条报表中心页面授权；root 天然全通，不写权限集。 */
const expectedReportsPageGrantByRole = Object.fromEntries(
  REPORT_ROLES.map((role) => [role, [reportsPageGrant]]),
) as Readonly<Record<string, readonly typeof reportsPageGrant[]>>;

// craft 是新种子建的角色，不在原种子里：查旧种子时不能把它算进去。
const roleKeys = Object.keys(expectedRoles).filter((key) => key !== 'craft');
const newRoleKeys = Object.keys(expectedNewRoles);
const allRoleKeys = [...roleKeys, ...newRoleKeys, 'craft', 'production'];

/** R-019 波 2：022 号种子只给 craft 与 planning 追加 BOM 的两个读动作。 */
const expectedBomAdditions = {
  craft: [expectedBomReadGrant],
  planning: [expectedBomReadGrant],
} as const;
/** R-019 波 2 页面片：026 号种子只给 craft 与 planning 各补一条 BOM 页授权。 */
const expectedBomPageGrants = {
  craft: [expectedBomPageGrant],
  planning: [expectedBomPageGrant],
} as const;

/**
 * D-086：每颗种子给各角色追加的授权只在这一处声明。
 *
 * 键是种子文件名（去掉 .ts），前缀的日期序号即执行顺序 —— 框架的种子加载器按
 * seed.name 排序执行，而 seed.name 必须等于文件名，所以字典序就是执行顺序。
 * 001 基础种子的授权仍放在 expectedRoles 里；003 的 planning、022 的 craft、
 * 031 的 production 是新角色，它们的第一份授权写在建角色的那颗种子条目里。
 * 新种子只往这张映射加一项，不再去改几处长长的展开清单。
 */
type RoleGrants = Readonly<Record<string, readonly PermissionGrant[]>>;

const SEED_ADDITIONS: Readonly<Record<string, RoleGrants>> = {
  // R-086 第 8 条：新种子给 sales 补流程阶段与目标动作，给 dept_manager 补目标动作（各带页面）。
  '202612020002_seed_sales_goals_grants': {
    sales: [
      { resource: { type: 'composite', id: 'salesFlowStages' }, actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }] },
      { resource: { type: 'page', id: 'salesFlowStages' }, actions: [{ action: 'access' }] },
      { resource: { type: 'composite', id: 'salesTargets' }, actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }] },
      { resource: { type: 'page', id: 'salesTargets' }, actions: [{ action: 'access' }] },
    ],
    dept_manager: [
      { resource: { type: 'composite', id: 'salesTargets' }, actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }] },
      { resource: { type: 'page', id: 'salesTargets' }, actions: [{ action: 'access' }] },
    ],
  },
  '202611280001_seed_business_permission_sets': {},
  '202611280002_seed_staff_approval_grants': {
    staff: [APPROVAL_GRANT],
  },
  '202611280003_seed_order_review_grants': {
    planning: expectedNewRoles.planning.grants,
    sales: expectedSalesAdditions,
  },
  '202611280004_seed_finance_page_grants': {
    finance: expectedFinancePageGrants,
  },
  '202611280006_seed_doc_print_grants': expectedDocPrintGrants,
  '202611280007_seed_purchase_request_grants': expectedPurchaseRequestAdditions,
  '202611280009_seed_quotation_grants': {
    sales: expectedQuotationGrants,
  },
  '202611280010_seed_stocktaking_transfer_grants': expectedStocktakingGrantsByRole,
  '202611280012_seed_purchase_request_page_grants': expectedPurchaseRequestPageGrants,
  '202611280013_seed_stocktaking_transfer_page_grants': expectedStocktakingPageGrants,
  '202611280015_seed_order_review_page_grants': expectedPageGrantsByRole,
  '202611280016_seed_quotation_page_grants': {
    sales: expectedQuotationPageGrants,
  },
  '202611280017_seed_finance_request_grants': expectedFinanceRequestAdditions,
  '202611280018_seed_finance_request_page_grants': expectedFinanceRequestPageGrants,
  '202612010020_seed_inventory_cost_view': {
    finance: [inventoryCostViewGrant],
  },
  '202612010021_seed_purchase_from_sales': {
    purchase: [purchaseOptionsGrant],
  },
  '202611280019_seed_finance_reconciliation_grants': {
    finance: expectedReconciliationGrants,
  },
  '202611280020_seed_returns_grants': expectedReturnsGrantsByRole,
  '202611280021_seed_iqc_grants': expectedIqcAdditions,
  '202611280022_seed_bom_grants': expectedBomAdditions,
  '202611280023_seed_reports_grants': Object.fromEntries(
    REPORT_ROLES.map((role) => [role, [reportEntryGrant]]),
  ),
  '202611280025_seed_iqc_page_grants': Object.fromEntries(
    IQC_PAGE_TARGETS.map((role) => [role, [inspectionsPageGrant]]),
  ),
  '202611280026_seed_bom_page_grants': expectedBomPageGrants,
  '202611280027_seed_returns_page_grants': expectedReturnsPageGrants,
  '202611280028_seed_finance_reconciliation_page_grants': {
    finance: expectedReconciliationPageGrants,
  },
  '202611280029_seed_reports_page_grants': expectedReportsPageGrantByRole,
  '202611280031_seed_mes_grants': expectedMesAdditions,
  '202611280033_seed_material_shortage_grants': expectedShortageAdditions,
  '202611280034_seed_work_order_grants': expectedWorkOrderAdditions,
  '202611280035_seed_outsourcing_grants': Object.fromEntries(
    OUTSOURCE_ROLES.map((role) => [role, [outsourcingGrant(role)]]),
  ),
  '202611280036_seed_product_unit_grants': Object.fromEntries(
    allRoleKeys.map((role) => [role, productUnitGrantsFor(role)]),
  ),
  '202611280037_seed_work_order_material_grants': expectedProductionMaterialAdditions,
  '202611280038_seed_ipqc_fqc_grants': expectedIpqcFqcAdditions,
  '202611280039_seed_process_document_grants': expectedProcessDocAdditions,
  '202611280040_seed_production_dashboard_grants': Object.fromEntries(
    DASHBOARD_ROLES.map((role) => [role, dashboardGrantsFor(role)]),
  ),
  // R-080 一期第二片：042 种子给业务角色补 request / view（仅本人），staff 另补 review。
  '202611280042_seed_document_correction_grants': Object.fromEntries(
    CORRECTION_ROLES.map((role) => [role, [correctionGrant(role)]]),
  ),
  '202611280041_seed_planning_gap_grants': {
    planning: planningGapGrants,
  },
  // R-004：新种子只给质量主管补这一条页面授权；其余角色原样。
  '202611290001_seed_quality_ask_page': { quality_manager: [qualityAskPageGrant] },
  '202611280043_seed_item_view_for_warehouse_production_grants': Object.fromEntries(
    ITEM_VIEW_ROLES.map((role) => [role, itemViewGrantsFor(role)]),
  ),
  // R-077 P-4：新种子只给 planning 补 salesOrders.view，其余角色一行不动。
  '202611280044_seed_planning_review_grants': {
    planning: planningReviewGrants,
  },
  // 发起范围收窄种子排在最后：staff 做撤销、purchase 补一条缺料 convert，见 expectedGrantsFor。
  '202611300001_seed_initiator_scope_revocation': {
    purchase: [purchaseShortageConvertGrant],
  },
  // R-096 第三片：新种子只给销售补客户页的页面授权。
  '202611300002_seed_customers_page_grants': {
    sales: [customersPageGrant],
  },
  // R-096 第四片：新种子只给采购补供应商页的页面授权。
  '202611300003_seed_suppliers_page_grants': {
    purchase: [suppliersPageGrant],
  },
  // R-096 第五片之二：新种子撤销旧页面的历史授权，期望形状由同一纯函数收窄。
  '202611300004_seed_partners_page_revocation': {},
  // R017-07：新种子只给部门主管补请购写动作（仅本人）与请购单页面授权。
  '202611300005_seed_dept_manager_request_grants': {
    dept_manager: [...DEPT_MANAGER_GRANTS],
  },
  // R017-07 后续：部门主管详情只读、采购写动作、三个角色物料下拉只读。
  '202611300006_seed_followup_grants': {
    dept_manager: [deptManagerFullGrant, followupItemViewGrant],
    purchase: [purchaseWritesGrant],
    planning: [followupItemViewGrant],
    staff: [followupItemViewGrant],
  },
  // 2026-11-30 界面审计：近期变更角色各补一条 items.view 窄读（planning 已由上一颗补过）。
  '202611300007_seed_process_doc_changes_item_view_grants': Object.fromEntries(
    ITEM_VIEW_ROLES_FOR_CHANGES.map((role) => [role, [itemViewGrantForChanges]]),
  ),
  // 2026-11-30 界面审计：质量员补一条 fqc.view(fqcRoutingRules) 窄读。
  '202611300008_seed_quality_inspector_routing_rules_view': {
    [QUALITY_INSPECTOR_TARGET]: [routingRulesViewGrant],
  },
  // 2026-11-30 界面审计：撤销财务的销售退货页面授权（只撤这一条）。
  '202611300009_seed_finance_sales_returns_page_revocation': {},
  // R017-07 撤回：010 只撤 staff 的 items.view，期望形状由上面的收窄处理。
  '202611300010_seed_staff_item_view_revocation': {},
  // 2026-11-30 夜间复核：质量主管补一条 fqc.view(fqcRoutingRules) 窄读。
  '202611300011_seed_quality_manager_routing_rules_view': {
    [QUALITY_MANAGER_TARGET]: [managerRoutingRulesViewGrant],
  },
  // R-096 复刻补齐（第二批）：销售补一条客户详情的开票 / 收款窄读，别的角色不碰。
  '202612010001_seed_customer_finance_ledger_grant': {
    sales: [customerFinanceLedgerGrant],
  },
  // R-071 第 3 条：新种子只给销售补联系记录资源与三个页面授权。
  '202611300013_seed_contact_record_grants': {
    sales: [...contactRecordGrants],
  },
  // R-022 复刻补齐第 7 条：新种子只给销售补报价参数与公式资源与两页授权。
  '202612010021_seed_quotation_config_grants': {
    sales: [...quotationConfigGrants],
  },
  // R-023 复刻补齐（第三批）：新种子只给能下达内部生产单的两个角色补 complete。
  '202612010022_seed_internal_production_complete_grant':
    expectedInternalCompleteAdditions,
  // R-071 条目 10 / R-015：新种子只给采购补供应商报价四动作与页面授权。
  '202612010023_seed_supplier_quotation_grants': {
    purchase: [...supplierQuotationGrants],
  },
  // R-071 检验侧条目 6：新种子只给质量员、质量主管与采购补检验结果页的页面授权（仓管不补）。
  // RS-FIN-019：财务侧采购物品入库追踪表只给 finance 补一条页面授权。
  '202612020002_seed_delivery_tracking_page_grant': {
    finance: [DELIVERY_TRACKING_PAGE_GRANT],
  },
  '202612020001_seed_inspection_results_page_grants': Object.fromEntries(
    INSPECTION_RESULTS_PAGE_TARGETS.map((role) => [role, [inspectionResultsPageGrant]]),
  ),
  // 2026-12-13：空值窗口的仓管选往来单位，只补两个 options 窄读；别的角色一行不动。
  '202612130002_seed_partner_options_grants': {
    warehouse: [...PARTNER_OPTIONS_GRANTS],
  },
  // R019-07：标签模板读授权只给持 items.view 的业务角色，每个角色一条。
  '202612130003_seed_label_template_grants': Object.fromEntries(
    LABEL_TEMPLATE_ROLES.map((role) => [role, [labelTemplateViewGrant]]),
  ),
  // 2026-12-20 流程体验官 A2-F04 / A2-F01：新种子只给 planning 补 bizDict.view 与缺料页 access。
  '202612200001_seed_planning_bizdict_shortage_grants': {
    planning: planningBizDictShortageGrants,
  },
  // 2026-12-21 体验官小修片 B：新种子只给 craft 补 boms.create 与 items 页 access。
  '202612210001_seed_craft_bom_create_items_page_grants': {
    craft: craftBomCreateItemsPageGrants,
  },
  // 2026-12-22 待确认页 R133-02：新种子只给 craft 补 items.create（只能新建、不带价格）。
  '202612220001_seed_craft_items_create_grant': {
    craft: craftItemsCreateGrants,
  },
  // R-133：新种子只给销售（演示角色里唯一持有 quotations.view 的）补 quotations.viewCost。
  '202612220002_seed_quotation_view_cost_grants': Object.fromEntries(
    quotationViewCostRoles.map((role) => [role, [quotationViewCostGrant]]),
  ),
  // R-132：面向客户的报价单与销售订单打印动作，只给销售。
  '202612220003_seed_doc_print_customer_grants': {
    sales: salesCustomerDocPrintGrants,
  },
  // R-022 R022-02：只给 planning 补 inventory.balanceView（按物料汇总的现存量只读）。
  '202612230001_seed_planning_stock_balance_view_grants': {
    planning: planningStockBalanceViewGrants,
  },
  // R-003：质量工单只读来源单据的三个窄读动作，只给两个质量角色。
  '202612230002_seed_quality_source_view_grants': {
    quality_manager: qualitySourceViewGrants,
    quality_inspector: qualitySourceViewGrants,
  },
  // R-099 设计更正：一步完工检验并入库的窄动作 workOrders.fqcAndReceive，只给仓管。
  '202612230004_seed_warehouse_fqc_and_receive_grants': {
    warehouse: [warehouseFqcAndReceiveGrant],
  },
  // R-001 S1：群客户对应表、变更记录与微信接入设置页；质量主管增改与查、质量员只读。
  '202612230005_seed_wechat_group_grants': {
    quality_manager: wechatGroupGrantsFor('quality_manager'),
    quality_inspector: wechatGroupGrantsFor('quality_inspector'),
  },
  // R-155 S3：领料走通补仓管 productionIssues.view、production/planning 的
  // inventory.warehouseView 与 boms.explode；planning 的 explode 在 022 已有，期望只加 warehouseView。
  '202612310001_seed_production_issue_grants': {
    warehouse: [warehouseIssueViewGrant],
    production: [issueInventoryWarehouseViewGrant, issueBomExplodeGrant],
    planning: [issueInventoryWarehouseViewGrant],
  },
};

/** 基础种子里已有的角色取 expectedRoles；craft 由 022 建、planning 由 003 建、production 由 031 建。 */
const BASE_GRANTS: RoleGrants = Object.fromEntries(
  roleKeys.map((key) => [key, expectedRoles[key as keyof typeof expectedRoles].grants]),
);

/** 种子文件名顺序：日期序号等长，字典序就是执行顺序。 */
const seedNamesInOrder = Object.keys(SEED_ADDITIONS).sort();

/** 期望清单由映射生成：基础一份 + 按种子顺序把各段依次接上。 */
const expectedGrantsFor = (role: string): PermissionGrant[] => {
  const grants: PermissionGrant[] = [...(BASE_GRANTS[role] ?? [])];
  for (const seedName of seedNamesInOrder) {
    grants.push(...(SEED_ADDITIONS[seedName]![role] ?? []));
  }
  // R017-07 后续：006 把 005 的四动作授权整条换成五动作，期望清单也要去掉旧形状。
  if (role === 'dept_manager') {
    const old = grants.findIndex((grant) =>
      stableJson(grant.actions) === stableJson(deptManagerPurchaseRequestGrant.actions));
    if (old >= 0) grants.splice(old, 1);
  }
  // R017-07 撤回：010 只撤 staff 的 items.view，其余角色照旧。
  if (role === 'staff') {
    const itemView = grants.findIndex((grant) =>
      stableJson(grant) === stableJson(followupItemViewGrant));
    if (itemView >= 0) grants.splice(itemView, 1);
  }
  // 最后两颗是撤销种子：staff 的发起范围、所有角色的旧页面授权按同一纯函数收窄。
  const narrowed = revokePartnersPageGrant(grants).grants;
  const final = role === 'finance'
    ? revokeFinanceSalesReturnsPageGrant(narrowed).grants
    : narrowed;
  return role === 'staff' ? revokeInitiatorGrants(final).grants : final;
};

/** 键排序的稳定序列化：比较结构，不受对象字面量里键的先后影响。 */
const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${stableJson(nested)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
};

/**
 * 把授权拍平成「资源类型、资源 id、动作、范围」四元组的多重集合再排序。
 * 每一条动作（连同它的 policy）都参与比较，顺序与分组不参与 —— 两颗种子的
 * 先后即使与清单行序不一致，也不会因为行序而红。
 */
const normalizeGrants = (grants: readonly PermissionGrant[]): string[] =>
  grants
    .flatMap((grant) =>
      grant.actions.map((entry) =>
        stableJson([
          grant.resource.type,
          grant.resource.id,
          entry.action,
          entry.policy ?? null,
        ]),
      ),
    )
    .sort();

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

test('R-013: declares the keys, titles and grants of the designed roles', () => {
  expect(inventoryCostViewSeed.name).toBe('202612010020_seed_inventory_cost_view');
  expect(purchaseFromSalesSeed.name).toBe('202612010021_seed_purchase_from_sales');
  expect(businessPermissionSets.map((set) => set.key)).toEqual(roleKeys);
  for (const set of businessPermissionSets) {
    const expected = expectedRoles[set.key as keyof typeof expectedRoles];
    expect(set.title).toEqual(expected.title);
    expect(set.grants).toEqual(expected.grants);
  }
});

/** 2026-12-13：仓管选往来单位的两个窄读只由新种子声明，别的角色一份都不带。 */
test('2026-12-13: the partner options seed declares two picker reads for warehouse only', () => {
  expect(partnerOptionsSeed.name).toBe('202612130002_seed_partner_options_grants');
  expect(PARTNER_OPTIONS_TARGETS).toEqual(['warehouse']);
  expect(PARTNER_OPTIONS_GRANTS).toEqual([
    { resource: { type: 'composite', id: 'suppliers' }, actions: [{ action: 'options' }] },
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'options' }] },
  ]);
  // 原种子与别的补丁都不该声明 options：只有这一颗补选单位窄读。
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      for (const action of grant.actions) expect(action.action).not.toBe('options');
    }
  }
});

test('2026-12-13: the partner options seed fills only the missing picker action and re-runs write nothing', async ({
  connection,
}) => {
  // 启动时已按种子补过：重跑不写。
  expect(await persistPartnerOptionsGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['warehouse'],
  });
  // 只拿掉 suppliers.options，customers.options 留着：再跑只补缺的那一条。
  const row = await connection.query
    .selectFrom('authorizationPermissionSets')
    .select(['grants'])
    .where('key', '=', 'warehouse')
    .executeTakeFirst();
  const stored = JSON.parse(String(row?.grants)) as PermissionGrant[];
  const withoutSupplierOptions = stored
    .map((grant) => ({
      ...grant,
      actions: grant.resource.id === 'suppliers'
        ? grant.actions.filter((action) => action.action !== 'options')
        : grant.actions,
    }))
    .filter((grant) => grant.actions.length > 0);
  await connection.query
    .updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(withoutSupplierOptions), updatedAt: new Date() })
    .where('key', '=', 'warehouse')
    .execute();
  expect(await persistPartnerOptionsGrants(connection.query)).toEqual({
    granted: ['warehouse'],
    skipped: [],
  });
  const after = await connection.query
    .selectFrom('authorizationPermissionSets')
    .select(['grants'])
    .where('key', '=', 'warehouse')
    .executeTakeFirst();
  const pickers = (JSON.parse(String(after?.grants)) as PermissionGrant[])
    .filter((grant) => grant.resource.type === 'composite')
    .flatMap((grant) => grant.actions.filter((action) => action.action === 'options'));
  expect(pickers, '缺的那一条补回来即可，不重复追加').toHaveLength(2);
  expect(await persistPartnerOptionsGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['warehouse'],
  });
});

/** R-064：原种子恢复成主线样子后，planning 与 sales 补丁只由新种子声明。 */
test('R-064: the new seed declares planning and the sales additions', () => {
  expect(planningPermissionSet.key).toBe('planning');
  expect(planningPermissionSet.title).toEqual(
    expectedNewRoles.planning.title,
  );
  expect(planningPermissionSet.grants).toEqual(
    expectedNewRoles.planning.grants,
  );
  expect(salesReviewPermissionSet.key).toBe('sales');
  expect(salesReviewPermissionSet.grants).toEqual(expectedSalesAdditions);
  expect(orderReviewPermissionSets.map((set) => set.key)).toEqual([
    'planning',
    'sales',
  ]);
  // 原种子里不该再有 R-064 的任何授权；否则老环境校验和警告不会带来新角色。
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到评审授权`).not.toBe(
        'orderReviews',
      );
    }
  }
});

/** R-019 波 2：新种子只建 craft，并只给 craft / planning 追加 BOM 两个读动作。 */
test('R-019 波2: the BOM seed declares craft and two read grants only', () => {
  expect(bomGrantsSeed.name).toBe('202611280022_seed_bom_grants');
  expect(typeof bomGrantsSeed.run).toBe('function');
  expect(bomPermissionSets.map((set) => set.key)).toEqual(['craft', 'planning']);
  expect(craftPermissionSet.title).toEqual(expectedRoles.craft.title);
  expect(craftPermissionSet.grants).toEqual([expectedBomReadGrant]);
  expect(planningBomPermissionSet.grants).toEqual([expectedBomAdditions.planning[0]]);
  expect(expectedBomReadGrant.actions.map((action) => action.action)).toEqual([
    'view', 'explode',
  ]);
  // 原种子里不该有 BOM 授权：新角色与新动作都只能由 022 带进来。
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到 BOM 授权`).not.toBe('boms');
    }
  }
});

test('R-019 波2: fresh database has craft read grants plus later boms.create; rerun writes nothing', async ({
  app,
  connection,
}) => {
  const stored = app.container.resolve(authorizationToken).permissionSets;
  const craft = await stored.get('craft');
  expect(craft?.title).toEqual(expectedRoles.craft.title);
  const grants = JSON.parse(JSON.stringify(craft?.grants ?? [])) as {
    resource: { type: string; id: string };
    actions: { action: string }[];
  }[];
  const bomActions = (rows: typeof grants): string[] =>
    rows
      .filter(
        (grant) => grant.resource.type === 'composite' && grant.resource.id === 'boms',
      )
      .flatMap((grant) => grant.actions.map((action) => action.action))
      .sort();
  expect(bomActions(grants), 'craft 缺 BOM 业务授权').toEqual([
    'create', 'explode', 'view',
  ]);
  // craft 多出的 create 来自 202612210001 小修片 B 种子；planning 仍只有两个读动作，
  // update / void 两个维护动作只给 root。
  for (const key of ['craft', 'planning'] as const) {
    const set = await stored.get(key);
    const rows = JSON.parse(JSON.stringify(set?.grants ?? [])) as typeof grants;
    const actions = bomActions(rows);
    expect(actions).toContain('explode');
    expect(actions).toContain('view');
    expect(actions).not.toContain('update');
    expect(actions).not.toContain('void');
    if (key === 'planning') expect(actions).toEqual(['explode', 'view']);
  }
  expect(await persistBomGrants(connection.query)).toEqual({
    created: [],
    granted: [],
    skipped: ['craft', 'planning'],
  });
});

/** R-019 波 2 页面片：026 只声明 craft / planning 的 BOM 页授权，维护入口不在页面授权里。 */
test('R-019 波2 页面片: the BOM page seed declares only craft and planning access', () => {
  expect(bomPageGrantsSeed.name).toBe('202611280026_seed_bom_page_grants');
  expect(typeof bomPageGrantsSeed.run).toBe('function');
  expect(bomPagePermissionSets.map((set) => set.key)).toEqual(['craft', 'planning']);
  for (const set of bomPagePermissionSets) {
    expect(set.grants).toEqual([expectedBomPageGrant]);
  }
  expect(expectedBomPageGrant.resource).toEqual({ type: 'page', id: 'boms' });
  expect(expectedBomPageGrant.actions.map((action) => action.action)).toEqual(['access']);
});

test('R-019 波2 页面片: fresh database gives craft and planning the BOM page; rerun writes nothing', async ({
  app,
  connection,
}) => {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const stored = new Map((await sets.list()).map((set) => [set.key, set]));
  for (const key of ['craft', 'planning'] as const) {
    const grants = JSON.parse(JSON.stringify(stored.get(key)?.grants ?? [])) as {
      resource: { type: string; id: string };
      actions: { action: string; policy?: unknown }[];
    }[];
    const page = grants.find(
      (grant) => grant.resource.type === 'page' && grant.resource.id === 'boms',
    );
    expect(page, `${key} 缺 BOM 页授权`).toBeDefined();
    expect(page?.actions).toEqual([{ action: 'access' }]);
  }
  // 别的角色一行不动；root 天然全通，不写进任何权限集。
  for (const key of ['purchase', 'sales', 'warehouse', 'staff', 'quality_manager']) {
    const grants = JSON.parse(JSON.stringify(stored.get(key)?.grants ?? [])) as {
      resource: { type: string; id: string };
    }[];
    expect(
      grants.some((grant) => grant.resource.type === 'page' && grant.resource.id === 'boms'),
      `${key} 不该拿到 BOM 页授权`,
    ).toBe(false);
  }
  expect(await persistBomPageGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['craft', 'planning'],
  });
});

/** R-066：新种子只声明两个现成角色的请款单授权，staff 按建单人收窄。 */
test('R-066: the new seed declares only finance-request grants for staff and finance', () => {
  expect(financeRequestGrantsSeed.name).toBe('202611280017_seed_finance_request_grants');
  expect(financeRequestPermissionSets.map((set) => set.key)).toEqual(['staff', 'finance']);
  expect(financeRequestPermissionSets.map((set) => set.grants)).toEqual([
    [staffFinanceRequestGrant],
    [financeFinanceRequestGrant],
  ]);
  expect(staffFinanceRequestGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'create', 'update', 'submit', 'void',
  ]);
  expect(
    staffFinanceRequestGrant.actions.every(
      (entry) => entry.policy?.scopes?.financeRequestDocs === 'financeRequest.creatorOwn',
    ),
  ).toBe(true);
  expect(financeFinanceRequestGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'convert',
  ]);
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到请款单授权`).not.toBe('financeRequests');
    }
  }
});

/** R-070：021 只声明四个角色的本片授权，原种子一份不带；动作按角色收窄。 */
test('R-070: the new seed declares only IQC grants for the four roles', () => {
  expect(iqcGrantsSeed.name).toBe('202611280021_seed_iqc_grants');
  expect(typeof iqcGrantsSeed.run).toBe('function');
  expect(iqcPermissionSets.map((set) => set.key)).toEqual([
    'quality_inspector', 'quality_manager', 'purchase', 'warehouse',
  ]);
  expect(iqcPermissionSets.map((set) => set.grants)).toEqual([
    [inspectorIqcGrant], [managerIqcGrant], [purchaseIqcGrant], [warehouseIqcGrant],
  ]);
  expect(inspectorIqcGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'create', 'update', 'complete',
  ]);
  expect(managerIqcGrant.actions.map((entry) => entry.action)).toEqual(['view', 'void']);
  expect(purchaseIqcGrant.actions.map((entry) => entry.action)).toEqual(['view']);
  expect(warehouseIqcGrant.actions.map((entry) => entry.action)).toEqual(['receiveView']);
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到检验授权`).not.toBe('inspectionOrders');
    }
  }
});

/** R-070：幂等只看本条授权在不在；带着别的种子加的授权也照常补，重跑不写。 */
test('R-070: the IQC seed fills its own grants beside other grants and re-runs write nothing', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: { key: string; grants: string }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push({ key, grants: value.grants });
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };
  const otherGrant: PermissionGrant = {
    resource: { type: 'page', id: 'quotations' },
    actions: [{ action: 'access' }],
  };
  const partial: PermissionGrant = {
    resource: { type: 'composite', id: 'inspectionOrders' },
    actions: [inspectorIqcGrant.actions[0]!],
  };
  const state = makeQuery(new Map([
    ['quality_inspector', JSON.stringify([otherGrant, partial])],
    ['quality_manager', JSON.stringify([otherGrant])],
    ['purchase', JSON.stringify([otherGrant])],
    ['warehouse', JSON.stringify([otherGrant])],
  ]));
  expect(await persistIqcGrants(state.query)).toEqual({
    granted: ['quality_inspector', 'quality_manager', 'purchase', 'warehouse'],
    skipped: [],
  });
  const inspectorGrants = JSON.parse(state.stored.get('quality_inspector') ?? '[]') as PermissionGrant[];
  expect(inspectorGrants.slice(0, 2)).toEqual([otherGrant, partial]);
  const inspectorActions = inspectorGrants
    .filter((grant) => grant.resource.id === 'inspectionOrders')
    .flatMap((grant) => grant.actions.map((entry) => entry.action));
  expect(inspectorActions).toEqual(['view', 'create', 'update', 'complete']);
  expect(await persistIqcGrants(state.query)).toEqual({
    granted: [],
    skipped: ['quality_inspector', 'quality_manager', 'purchase', 'warehouse'],
  });
  expect(state.writes, '重跑不写').toHaveLength(4);
  const missing = makeQuery(new Map());
  expect(await persistIqcGrants(missing.query)).toEqual({
    granted: [],
    skipped: ['quality_inspector', 'quality_manager', 'purchase', 'warehouse'],
  });
  expect(missing.writes, '不建新角色').toHaveLength(0);
});

/** R-070 页面片：025 只给三个角色补检验单页面授权；仓管刻意不拿页面。 */
test('R-070 pages: the new seed declares only the inspection page grant for three roles', () => {
  expect(iqcPageGrantsSeed.name).toBe('202611280025_seed_iqc_page_grants');
  expect(typeof iqcPageGrantsSeed.run).toBe('function');
  expect(IQC_PAGE_TARGETS).toEqual([
    'quality_inspector', 'quality_manager', 'purchase',
  ]);
  expect(iqcPagePermissionSets.map((set) => set.key)).toEqual([...IQC_PAGE_TARGETS]);
  for (const set of iqcPagePermissionSets) {
    expect(set.grants).toEqual([inspectionsPageGrant]);
  }
  expect(inspectionsPageGrant).toEqual({
    resource: { type: 'page', id: 'inspectionOrders' },
    actions: [{ action: 'access' }],
  });
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到检验页`).not.toBe(
        'inspectionOrders',
      );
    }
  }
});

/** R-070 页面片：幂等只看本条授权，不比对整份；重跑不写、不建角色。 */
test('R-070 pages: the page seed fills its grant beside other grants and re-runs write nothing', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: { key: string; grants: string }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push({ key, grants: value.grants });
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };
  const otherGrant: PermissionGrant = {
    resource: { type: 'composite', id: 'inspectionOrders' },
    actions: [{ action: 'view' }],
  };
  const state = makeQuery(new Map([
    ['quality_inspector', JSON.stringify([otherGrant])],
    ['quality_manager', JSON.stringify([otherGrant])],
    ['purchase', JSON.stringify([])],
    ['warehouse', JSON.stringify([])],
  ]));
  expect(await persistIqcPageGrants(state.query)).toEqual({
    granted: ['quality_inspector', 'quality_manager', 'purchase'],
    skipped: [],
  });
  expect(state.writes).toHaveLength(3);
  const inspector = JSON.parse(state.stored.get('quality_inspector') ?? '[]') as PermissionGrant[];
  expect(inspector).toEqual([otherGrant, inspectionsPageGrant]);
  expect(await persistIqcPageGrants(state.query)).toEqual({
    granted: [],
    skipped: [...IQC_PAGE_TARGETS],
  });
  expect(state.writes, '重跑不写').toHaveLength(3);
  expect(state.stored.has('warehouse'), '仓管不建授权').toBe(true);
  expect(state.stored.get('warehouse')).toBe('[]');
  const missing = makeQuery(new Map());
  expect(await persistIqcPageGrants(missing.query)).toEqual({
    granted: [],
    skipped: [...IQC_PAGE_TARGETS],
  });
  expect(missing.writes, '不建新角色').toHaveLength(0);
});

/**
 * 2026-11-28 定的规矩：幂等只看本条授权在不在，不比对角色的整份授权。
 * 两个角色先带着别的种子加的授权，种子照常补；已有动作不重复，落库必须带仅本人范围。
 */
test('R-066: the seed fills its own grants beside grants added by other seeds', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: { key: string; grants: string }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push({ key, grants: value.grants });
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };

  /** 模拟别的种子后来加的同形状授权，以及 staff 上只补了一半的请款单授权。 */
  const otherGrant: PermissionGrant = {
    resource: { type: 'page', id: 'quotations' },
    actions: [{ action: 'access' }],
  };
  const partialStaffGrant: PermissionGrant = {
    resource: { type: 'composite', id: 'financeRequests' },
    actions: [staffFinanceRequestGrant.actions[0]!],
  };
  const state = makeQuery(
    new Map([
      ['staff', JSON.stringify([otherGrant, partialStaffGrant])],
      ['finance', JSON.stringify([otherGrant])],
    ]),
  );

  expect(await persistFinanceRequestGrants(state.query)).toEqual({
    granted: ['staff', 'finance'],
    skipped: [],
  });
  expect(state.writes.map((write) => write.key)).toEqual(['staff', 'finance']);
  const storedStaff = JSON.parse(state.stored.get('staff') ?? '[]') as PermissionGrant[];
  const storedFinance = JSON.parse(state.stored.get('finance') ?? '[]') as PermissionGrant[];
  // 已有授权一份不改、不重排；别的种子加的授权也留在原处。
  expect(storedStaff.slice(0, 2)).toEqual([otherGrant, partialStaffGrant]);
  expect(storedFinance[0]).toEqual(otherGrant);

  const staffActions = storedStaff
    .filter((grant) => grant.resource.id === 'financeRequests')
    .flatMap((grant) => grant.actions);
  expect(staffActions.map((entry) => entry.action)).toEqual([
    'view', 'create', 'update', 'submit', 'void',
  ]);
  // 范围键必须是「仅本人」，不能写成不带范围的更宽授权。
  expect(
    staffActions.every(
      (entry) => entry.policy?.scopes?.financeRequestDocs === 'financeRequest.creatorOwn',
    ),
  ).toBe(true);
  const financeActions = storedFinance
    .filter((grant) => grant.resource.id === 'financeRequests')
    .flatMap((grant) => grant.actions);
  expect(financeActions.map((entry) => entry.action)).toEqual(['view', 'convert']);
  expect(financeActions.every((entry) => entry.policy === undefined)).toBe(true);

  // 都已在：重跑什么都不写。
  expect(await persistFinanceRequestGrants(state.query)).toEqual({
    granted: [],
    skipped: ['staff', 'finance'],
  });
  expect(state.writes, '重跑不写').toHaveLength(2);

  // 角色不存在：跳过、不建新角色、不写。
  const absent = makeQuery(new Map());
  expect(await persistFinanceRequestGrants(absent.query)).toEqual({
    granted: [],
    skipped: ['staff', 'finance'],
  });
  expect(absent.writes, '不建新角色').toHaveLength(0);
});

/** R-066 页面片：018 只声明两个现成角色的页面授权，root 天然全通、不写进权限集。 */
test('R-066 页面片: the page seed declares only the finance request page grant for staff and finance', () => {
  expect(financeRequestPageGrantsSeed.name).toBe(
    '202611280018_seed_finance_request_page_grants',
  );
  expect(typeof financeRequestPageGrantsSeed.run).toBe('function');
  expect(financeRequestPageGrant).toEqual({
    resource: { type: 'page', id: 'financeRequests' },
    actions: [{ action: 'access' }],
  });
  expect(financeRequestPagePermissionSets.map((set) => set.key)).toEqual([
    'staff',
    'finance',
  ]);
  expect(financeRequestPagePermissionSets.map((set) => set.grants)).toEqual([
    [financeRequestPageGrant],
    [financeRequestPageGrant],
  ]);
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(
        grant.resource.id,
        `${set.key} 不该在原种子拿到请款页面授权`,
      ).not.toBe('financeRequests');
    }
  }
});

/** 018 排在 017 之后：按本条授权判幂等，staff/finance 带着 017 的业务动作也照常补。 */
test('R-066 页面片: the page seed fills its grant beside other grants and re-runs write nothing', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: { key: string; grants: string }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push({ key, grants: value.grants });
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };

  const otherGrant: PermissionGrant = {
    resource: { type: 'page', id: 'quotations' },
    actions: [{ action: 'access' }],
  };
  const state = makeQuery(
    new Map([
      ['staff', JSON.stringify([otherGrant])],
      ['finance', JSON.stringify([otherGrant, financeFinanceRequestGrant])],
    ]),
  );
  expect(await persistFinanceRequestPageGrants(state.query)).toEqual({
    granted: ['staff', 'finance'],
    skipped: [],
  });
  expect(state.writes.map((write) => write.key)).toEqual(['staff', 'finance']);
  expect(JSON.parse(state.stored.get('staff') ?? '[]')).toEqual([
    otherGrant,
    financeRequestPageGrant,
  ]);
  expect(JSON.parse(state.stored.get('finance') ?? '[]')).toEqual([
    otherGrant,
    financeFinanceRequestGrant,
    financeRequestPageGrant,
  ]);

  // 都已在：重跑什么都不写；角色不存在：跳过、不建新角色。
  expect(await persistFinanceRequestPageGrants(state.query)).toEqual({
    granted: [],
    skipped: ['staff', 'finance'],
  });
  expect(state.writes, '重跑不写').toHaveLength(2);
  const absent = makeQuery(new Map());
  expect(await persistFinanceRequestPageGrants(absent.query)).toEqual({
    granted: [],
    skipped: ['staff', 'finance'],
  });
  expect(absent.writes, '不建新角色').toHaveLength(0);
});

/** R-064 页面片：原种子与 003 都不带页面授权；页面授权只在 011 里声明。 */
test('R-064 pages: the new seed grants only the page access the pages need', () => {
  expect(orderReviewPageGrantsSeed.name).toBe(
    '202611280015_seed_order_review_page_grants',
  );
  expect(typeof orderReviewPageGrantsSeed.run).toBe('function');
  expect(expectedPlanningPageGrants).toEqual([
    {
      resource: { type: 'page', id: 'salesOrders' },
      actions: [{ action: 'access' }],
    },
    {
      resource: { type: 'page', id: 'orderLedger' },
      actions: [{ action: 'access' }],
    },
    {
      resource: { type: 'composite', id: 'bizOptions' },
      actions: [{ action: 'view' }],
    },
  ]);
  // sales 原种子已有销售订单页 access；这里只补台账页。
  expect(expectedSalesPageGrants).toEqual([
    {
      resource: { type: 'page', id: 'orderLedger' },
      actions: [{ action: 'access' }],
    },
  ]);
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到台账页授权`).not.toBe(
        'orderLedger',
      );
    }
  }
});

test('R-064 pages: an administrator-changed role is skipped without writing', async () => {
  // 纯函数验证幂等分支：角色授权里出现未知形状就整条跳过，不碰库、不污染后续用例。
  const changed = {
    resource: { type: 'composite', id: 'someOtherResource' },
    actions: [{ action: 'view' }],
  };
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: () => ({
          executeTakeFirst: async () => ({ key: 'sales', grants: JSON.stringify([changed]) }),
        }),
      }),
    }),
    updateTable: () => {
      throw new Error('管理员改过的角色不应被写入');
    },
  } as unknown as QueryAdapter;
  expect(await persistOrderReviewPageGrants(query)).toEqual({
    granted: [],
    skipped: ['planning', 'sales'],
  });
});

test('R-021 波 1：新种子只声明三个角色的请购单授权，staff 按建单人收窄', () => {
  expect(purchaseRequestGrantsSeed.name).toBe('202611280007_seed_purchase_request_grants');
  expect(purchaseRequestPermissionSets.map((set) => set.key)).toEqual([
    'planning', 'staff', 'purchase',
  ]);
  expect(purchaseRequestPermissionSets.map((set) => set.grants)).toEqual([
    [planningPurchaseRequestGrant],
    [staffPurchaseRequestGrant],
    [purchasePurchaseRequestGrant],
  ]);
  expect(planningPurchaseRequestGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'create', 'update', 'submit', 'void',
  ]);
  expect(staffPurchaseRequestGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'create', 'update', 'submit', 'void',
  ]);
  expect(
    staffPurchaseRequestGrant.actions.every(
      (entry) => entry.policy?.scopes?.purchaseRequests === 'purchaseRequest.creatorOwn',
    ),
  ).toBe(true);
  expect(purchasePurchaseRequestGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'convert',
  ]);
});

/** 发起范围收窄：新种子只撤 staff 的三条，已装环境起到的授权形状在这里钉住。 */
test('发起范围收窄种子声明三条撤销，应用里 staff 只剩旧单只读与缺料记改', async ({ app }) => {
  expect(initiatorScopeSeed.name).toBe('202611300001_seed_initiator_scope_revocation');
  expect(staffPurchaseRequestViewGrant.actions.map((entry) => entry.action)).toEqual(['view']);
  expect(staffShortageWritableGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'create', 'update', 'void',
  ]);
  const result = revokeInitiatorGrants([
    staffPurchaseRequestGrant, staffShortageGrant, purchaseRequestPageGrant,
  ]);
  expect(result.removed).toEqual([
    'purchaseRequests.write', 'materialShortages.convert', 'purchaseRequests.page.access',
  ]);
  expect(revokeInitiatorGrants(result.grants).changed).toBe(false);
  // purchase 只补 convert，已有 view 原样留着；重跑不写。
  const purchaseGrant = grantPurchaseShortageConvert([readerShortageGrant]);
  expect(purchaseGrant.changed).toBe(true);
  expect(purchaseGrant.grants).toEqual([readerShortageGrant, purchaseShortageConvertGrant]);
  expect(grantPurchaseShortageConvert(purchaseGrant.grants).changed).toBe(false);

  const authz = app.container.resolve(authorizationToken);
  type Row = {
    resource: { type: string; id: string };
    actions: { action: string }[];
  };
  const grantsOf = async (key: string): Promise<readonly Row[]> =>
    JSON.parse(JSON.stringify((await authz.permissionSets.get(key))?.grants ?? [])) as Row[];
  const actionsOf = (grants: readonly Row[], type: string, id: string): readonly string[] =>
    grants.filter((grant) => grant.resource.type === type && grant.resource.id === id)
      .flatMap((grant) => grant.actions.map((action) => action.action)).sort();

  const staff = await grantsOf('staff');
  expect(actionsOf(staff, 'composite', 'purchaseRequests')).toEqual(['view']);
  expect(actionsOf(staff, 'composite', 'materialShortages')).toEqual([
    'create', 'update', 'view', 'void',
  ]);
  expect(actionsOf(staff, 'page', 'purchaseRequests')).toEqual([]);
  // planning / purchase 都能提请购；采购原有的看全部与转订单仍在。
  expect(actionsOf(await grantsOf('planning'), 'composite', 'purchaseRequests')).toEqual([
    'create', 'submit', 'update', 'view', 'void',
  ]);
  expect(actionsOf(await grantsOf('purchase'), 'composite', 'purchaseRequests')).toEqual([
    'convert', 'create', 'submit', 'update', 'view', 'void',
  ]);
  expect(actionsOf(await grantsOf('purchase'), 'composite', 'materialShortages')).toEqual([
    'convert', 'view',
  ]);
});

/** R-021 波 2：页面授权只由新种子声明，三个角色各一条；重跑不写，改过的角色跳过。 */
test('R-021 波 2: the page-grant seed gives planning, staff and purchase access and is idempotent', async ({
  app,
  connection,
}) => {
  expect(purchaseRequestPageGrantsSeed.name).toBe(
    '202611280012_seed_purchase_request_page_grants',
  );
  expect(purchaseRequestPageGrant).toEqual({
    resource: { type: 'page', id: 'purchaseRequests' },
    actions: [{ action: 'access' }],
  });
  expect(purchaseRequestPagePermissionSets.map((set) => set.key)).toEqual([
    'planning',
    'staff',
    'purchase',
  ]);
  for (const set of purchaseRequestPagePermissionSets) {
    expect(set.grants).toEqual([purchaseRequestPageGrant]);
  }
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到请购单页面授权`).not.toBe(
        'purchaseRequests',
      );
    }
  }

  const sets = app.container.resolve(authorizationToken).permissionSets;
  // staff 的页面 access 已被发起范围收窄种子撤掉，提不了单也不该看到「新建」入口。
  for (const key of ['planning', 'purchase']) {
    expect((await sets.get(key))?.grants ?? []).toContainEqual(
      purchaseRequestPageGrant,
    );
  }
  expect((await sets.get('staff'))?.grants ?? []).not.toContainEqual(purchaseRequestPageGrant);
  for (const key of ['warehouse', 'sales', 'finance']) {
    expect((await sets.get(key))?.grants ?? []).not.toContainEqual(
      purchaseRequestPageGrant,
    );
  }
  expect(await persistPurchaseRequestPageGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['planning', 'staff', 'purchase'],
  });

});

test('R-013: the seed creates the designed roles', async ({ app }) => {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const stored = await sets.list();
  for (const [key, expected] of Object.entries(expectedRoles)) {
    const set = stored.find((entry) => entry.key === key);
    expect(set, `seed 没有建出角色 ${key}`).toBeDefined();
    expect(set?.title).toEqual(expected.title);
    // 全面库：基础一份 + 映射里每颗种子给这个角色的追加，逐条比到（见 SEED_ADDITIONS）。
    expect(normalizeGrants(set?.grants ?? [])).toEqual(
      normalizeGrants(expectedGrantsFor(key)),
    );
  }
});

/** 全新库：两颗种子都跑，planning 落库，sales 恰好多出两条只读授权。 */
test('R-064: the new seed creates planning and adds the two sales grants on a fresh database', async ({
  app,
  connection,
}) => {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const stored = await sets.list();
  const planning = stored.find((entry) => entry.key === 'planning');
  expect(planning, '新种子没有建出 planning').toBeDefined();
  expect(planning?.title).toEqual(expectedNewRoles.planning.title);
  expect(normalizeGrants(planning?.grants ?? [])).toEqual(
    normalizeGrants(expectedGrantsFor('planning')),
  );

  const sales = stored.find((entry) => entry.key === 'sales');
  expect(normalizeGrants(sales?.grants ?? [])).toEqual(
    normalizeGrants(expectedGrantsFor('sales')),
  );

  // 重跑什么都不写：角色与授权都已经存在。
  expect(await persistOrderReviewGrants(connection.query)).toEqual({
    created: [],
    granted: [],
  });
});

/**
 * 全新库按文件名次序执行：012（请购单页面）、015（评审页签与总台账页面）、016（报价单页面）。
 * 015 在 016 之前跑，不必认识报价单页授权；016 只看本条授权在不在，sales 因此同时拿到
 * 总台账页与报价单页。逐角色钉住最终授权：planning 两份都在、sales 多一张总台账页与
 * 一张报价单页、别的角色不变。017 的请款单授权排在页面种子之后，也是这里的既有基线。
 */
test('R-064 页面片 / R-021 波 2 / R-022 波 2: 015 先于 016 执行，sales 同时拿到两份页面授权', async ({
  app,
  connection,
}) => {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const stored = new Map((await sets.list()).map((set) => [set.key, set]));

  // 顺序不靠下面清单的行序证明，单独查应用记录的种子执行表：id 就是执行先后。
  const seedHistory = await connection.query
    .selectFrom<{ id: number; name: string }>('__nocobase_seeds')
    .select(['id', 'name'])
    .execute();
  const seedId = (name: string) => {
    const row = seedHistory.find((entry) => entry.name === name);
    expect(row, `${name} 没有执行记录`).toBeDefined();
    return Number(row!.id);
  };
  expect(seedId(orderReviewPageGrantsSeed.name), '015 必须早于 016 执行').toBeLessThan(
    seedId(quotationPageGrantsSeed.name),
  );

  expect(
    normalizeGrants(stored.get('planning')?.grants ?? []),
    'planning 同时拿到 012 与 015 的授权',
  ).toEqual(normalizeGrants(expectedGrantsFor('planning')));

  expect(
    normalizeGrants(stored.get('sales')?.grants ?? []),
    'sales 同时拿到 015 的总台账页与 016 的报价单页',
  ).toEqual(normalizeGrants(expectedGrantsFor('sales')));

  for (const key of [
    'quality_manager',
    'quality_inspector',
    'dept_manager',
    'staff',
    'warehouse',
    'purchase',
    'finance',
  ] as const) {
    expect(
      normalizeGrants(stored.get(key)?.grants ?? []),
      `${key} 不该被页面种子改动`,
    ).toEqual(normalizeGrants(expectedGrantsFor(key)));
  }
});

test('R-064 pages: the page-grant seed is idempotent on a fresh database', async ({
  connection,
}) => {
  // 全新库里 015 已经跑过：planning 与 sales 的目标授权都在，重跑什么都不写。
  // 这里不改角色授权 —— 同文件的后续用例共用这个库，改了会污染它们的基线。
  expect(await persistOrderReviewPageGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['planning', 'sales'],
  });
});

/** R-078 页面片：029 只声明五个岗位的页面授权，重跑不写，别的角色一份没有。 */
test('R-078 pages: the new seed declares only the reports page grant for five roles', () => {
  expect(reportsPageGrantsSeed.name).toBe('202611280029_seed_reports_page_grants');
  expect(typeof reportsPageGrantsSeed.run).toBe('function');
  expect(reportsPagePermissionSets.map((set) => set.key)).toEqual([...REPORT_ROLES]);
  expect(reportsPagePermissionSets.map((set) => set.grants)).toEqual(
    REPORT_ROLES.map(() => [reportsPageGrant]),
  );
  expect(reportsPageGrant).toEqual({
    resource: { type: 'page', id: 'reports' },
    actions: [{ action: 'access' }],
  });
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(
        grant.resource.id,
        `${set.key} 不该在原种子拿到报表中心页面授权`,
      ).not.toBe('reports');
    }
  }
});

/** R-078 页面片：幂等只看本条授权在不在；已有别的授权不覆盖，重跑不写。 */
test('R-078 pages: the seed fills its own grant beside other grants and re-runs write nothing', async () => {
  const stored = new Map<string, string>();
  const writes: { key: string; grants: string }[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: (value: { grants: string }) => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            writes.push({ key, grants: value.grants });
            stored.set(key, value.grants);
          },
        }),
      }),
    }),
  };
  const other = { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'view' }] };
  stored.set('sales', JSON.stringify([other]));
  stored.set('purchase', JSON.stringify([reportsPageGrant]));
  expect(
    await persistReportsPageGrants(query as never),
  ).toEqual({ granted: ['sales'], skipped: [...REPORT_ROLES.filter((role) => role !== 'sales')] });
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0]!.grants)).toEqual([other, reportsPageGrant]);
  expect(hasReportsPageGrant(JSON.parse(stored.get('sales')!))).toBe(true);
  expect(await persistReportsPageGrants(query as never)).toEqual({
    granted: [], skipped: [...REPORT_ROLES],
  });
  expect(writes).toHaveLength(1);
});

/** R-076：打印授权只在补丁种子里声明，原种子一份都不带。 */
test('R-076: the new seed declares three roles print grants and the base seed has none', () => {
  expect(docPrintSeed.name).toBe('202611280006_seed_doc_print_grants');
  expect(docPrintPermissionSets.map((set) => set.key)).toEqual([
    'warehouse',
    'purchase',
    'sales',
  ]);
  for (const set of docPrintPermissionSets) {
    expect(set.grants).toEqual(
      expectedDocPrintGrants[set.key as keyof typeof expectedDocPrintGrants],
    );
  }
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到打印授权`).not.toMatch(
        /^docPrint/u,
      );
    }
  }
});

/** 全新库三份都补上；管理员改过的角色整条跳过，重跑不写。 */
test('R-076: fresh database gets the print grants, a changed role is never overwritten', async ({
  app,
  connection,
}) => {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  for (const [key, expected] of Object.entries(expectedDocPrintGrants)) {
    const stored = (await sets.get(key))?.grants ?? [];
    for (const grant of expected) {
      expect(stored, `${key} 缺少打印授权`).toContainEqual(grant);
    }
  }
  expect(await persistDocPrintGrants(connection.query)).toEqual({
    created: [],
    granted: [],
    skipped: ['warehouse', 'purchase', 'sales'],
  });

  const changedGrants = [
    {
      resource: { type: 'page', id: 'quality' },
      actions: [{ action: 'access' }],
    },
  ];
  await sets.update('warehouse', { key: 'warehouse', grants: changedGrants });
  expect(await persistDocPrintGrants(connection.query)).toEqual({
    created: [],
    granted: [],
    skipped: ['warehouse', 'purchase', 'sales'],
  });
  expect((await sets.get('warehouse'))?.grants, '管理员改过的仓管不被覆盖').toEqual(
    changedGrants,
  );
});

/** R-022 复刻波 1：新种子只声明 sales 的六个报价动作，原种子一份不带。 */
test('R-022: the quotation seed declares six actions for sales only and is idempotent', async ({
  app,
  connection,
}) => {
  expect(quotationGrantsSeed.name).toBe('202611280009_seed_quotation_grants');
  expect(salesQuotationPermissionSet.key).toBe('sales');
  expect(salesQuotationPermissionSet.grants).toEqual(expectedQuotationGrants);
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到报价授权`).not.toBe('quotations');
    }
  }
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const sales = (await sets.get('sales'))?.grants ?? [];
  expect(sales).toContainEqual(salesQuotationGrant);
  for (const key of ['purchase', 'warehouse', 'finance', 'staff']) {
    expect((await sets.get(key))?.grants ?? [], `${key} 不该拿到报价授权`).not.toContainEqual(
      salesQuotationGrant,
    );
  }
  expect(await persistQuotationGrants(connection.query)).toEqual({
    created: [], granted: [], skipped: ['sales'],
  });
});

/**
 * R-022 波 2：016 排在 015 之后，幂等只看报价单页这一条授权在不在 —— sales 带着
 * 015 给的总台账页（以及别的授权）时照常补上；在就跳过，不建新角色、不补用户指派。
 */
test('R-022 波 2: 016 grants the quotation page beside other grants and re-runs write nothing', async ({
  app,
}) => {
  expect(quotationPageGrantsSeed.name).toBe(
    '202611280016_seed_quotation_page_grants',
  );
  expect(quotationPageGrant).toEqual({
    resource: { type: 'page', id: 'quotations' },
    actions: [{ action: 'access' }],
  });
  expect(quotationPagePermissionSet.key).toBe('sales');
  expect(quotationPagePermissionSet.grants).toEqual(expectedQuotationPageGrants);
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到报价单页面授权`).not.toBe(
        'quotations',
      );
    }
  }

  const sets = app.container.resolve(authorizationToken).permissionSets;
  expect((await sets.get('sales'))?.grants ?? []).toContainEqual(
    quotationPageGrant,
  );
  for (const key of ['purchase', 'warehouse', 'finance', 'staff', 'planning']) {
    expect(
      (await sets.get(key))?.grants ?? [],
      `${key} 不该拿到报价单页面授权`,
    ).not.toContainEqual(quotationPageGrant);
  }

  // 假查询只记录写入：sales 已带 015 的总台账页与别的授权，016 仍只追加报价单页。
  const makeQuery = (storedGrants: readonly PermissionGrant[] | undefined) => {
    let stored: string | undefined = storedGrants
      ? JSON.stringify(storedGrants)
      : undefined;
    const writes: string[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: () => ({
            executeTakeFirst: async () =>
              stored === undefined ? undefined : { key: 'sales', grants: stored },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: () => ({
            execute: async () => {
              writes.push(value.grants);
              stored = value.grants;
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, current: () => stored };
  };

  const otherGrant: PermissionGrant = {
    resource: { type: 'page', id: 'quality' },
    actions: [{ action: 'access' }],
  };
  const salesWithOtherGrants = [...expectedSalesPageGrants, otherGrant];
  const state = makeQuery(salesWithOtherGrants);
  expect(await persistQuotationPageGrants(state.query)).toEqual({
    granted: ['sales'],
    skipped: [],
  });
  expect(JSON.parse(state.current() ?? '[]')).toEqual([
    ...salesWithOtherGrants,
    quotationPageGrant,
  ]);
  expect(state.writes).toHaveLength(1);
  expect(await persistQuotationPageGrants(state.query)).toEqual({
    granted: [],
    skipped: ['sales'],
  });
  expect(state.writes, '重跑不写').toHaveLength(1);

  // 角色不存在：跳过、不建新角色、不写。
  const missing = makeQuery(undefined);
  expect(await persistQuotationPageGrants(missing.query)).toEqual({
    granted: [],
    skipped: ['sales'],
  });
  expect(missing.writes, '不建新角色').toHaveLength(0);
});

/** 建一个持有所给角色的用户；用户名只收字母数字。 */
const createRoleUser = async (
  admin: Awaited<ReturnType<typeof signIn>>,
  name: string,
  role: string,
): Promise<string> => {
  const username = name.replace(/-/gu, '');
  const response = await admin.fetch('/users', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost',
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify({
      name,
      username,
      email: `${username}@example.test`,
      password: 'R026-seed-test-123!',
      roleScopes: { app: [role] },
    }),
  });
  expect(response.status, `建用户 ${name} 失败`).toBe(201);
  return ((await response.json()).data as { id: string }).id;
};

/** R-017 S1：审批三张表，seed 里没有任何业务角色拿到授权。 */
const APPROVAL_TABLES = ['approvals', 'approvalRounds', 'approvalRecords'];

/**
 * R-017 S1 的默认拒绝形状在 M3 被新种子延伸。原文保留：
 * 「staff 与零角色用户对三表的读、建、改都必须 deny」。M3 的新种子给 staff
 * 挂了 `approval.submit`（approvals 按 applicantId 仅本人）与 `approval.review`
 * （approvalRecords 按 assigneeId 仅本人），这两张表因此变成 conditional；
 * approvalRounds 与零角色用户仍默认拒绝。
 *
 * > Status: Outdated（2026-11-28，R-017 M3）上面那句 staff 全 deny 只适用于 S1。
 */
test('R-017 S1: with the seed applied, staff and a roleless user are denied on approval tables', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const authz = app.container.resolve(authorizationToken);
  const staff = await createRoleUser(admin, 'r017-seed-staff', 'staff');
  const nobody = await createRoleUser(admin, 'r017-seed-nobody', 'staff');
  await authz.permissionSets.revoke(`user:${nobody}:staff`);

  const decision = (userId: string, table: string, action: string) =>
    authz.for({ principal: { type: 'user', id: userId } }).authorize({
      resource: { type: 'database.collection', id: table },
      action,
    });
  const codes = (d: { reasons: readonly { code: string }[] }) =>
    d.reasons.map((reason) => reason.code);

  for (const table of APPROVAL_TABLES) {
    for (const action of ['read', 'create', 'update'] as const) {
      const staffDecision = await decision(staff, table, action);
      if (table === 'approvalRounds') {
        expect(staffDecision.effect, `approvalRounds 不该放开 ${action}`).toBe('deny');
        expect(codes(staffDecision)).toContain('NO_OBJECT_PERMISSION');
      } else {
        expect(staffDecision.effect, `staff 只能有仅本人的 ${action} ${table}`).toBe(
          'conditional',
        );
      }
      const denied = await decision(nobody, table, action);
      expect(denied.effect, `零角色用户不该能 ${action} ${table}`).toBe('deny');
      expect(codes(denied), `零角色用户 ${action} ${table} 的拒绝原因`).toContain(
        'NO_OBJECT_PERMISSION',
      );
      const rootDecision = await decision(String(admin.user.id), table, action);
      expect(rootDecision.effect, `root 不能 ${action} ${table}`).not.toBe(
        'deny',
      );
    }
    const remove = await decision(String(admin.user.id), table, 'delete');
    expect(remove.effect, `delete 没有登记，root 也删得了 ${table}`).toBe(
      'deny',
    );
    expect(codes(remove)).toContain('RESOURCE_ACTION_NOT_SUPPORTED');
  }
});

// 这一条要在「管理员改过的角色不被覆盖」之前跑：那条测试会把 quality_manager 的
// 授权改成只剩页面授权，后面的测试看到的不再是 seed 的初始状态。
test('R-026 25: seed 的五个动作逐条展开，该放行的没有 NO_MATCHING_GRANT', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const authz = app.container.resolve(authorizationToken);
  const cases = [
    {
      role: 'staff',
      allowed: ['submit'],
      denied: ['view', 'handle', 'intake', 'maintain'],
    },
    {
      role: 'quality_manager',
      allowed: ['view', 'handle', 'submit', 'maintain'],
      denied: ['intake'],
    },
    {
      role: 'quality_inspector',
      allowed: ['view', 'handle', 'submit', 'maintain'],
      denied: ['intake'],
    },
    {
      role: 'dept_manager',
      allowed: ['view'],
      denied: ['handle', 'intake', 'submit', 'maintain'],
    },
  ] as const;

  for (const entry of cases) {
    const userId = await createRoleUser(
      admin,
      `r026seed${entry.role.replace(/_/gu, '')}`,
      entry.role,
    );
    const context = authz.for({ principal: { type: 'user', id: userId } });
    const allowed = new Set<string>(entry.allowed);
    // R-026 的建人初始化器会给每个「人」补基线 staff。这条用例验的是 seed 里
    // 各角色自己的授权，所以把基线撤掉（staff 本身就是要验的角色，不撤），
    // 让测试用户只持有被验的那一个角色。
    if (entry.role !== 'staff') {
      await authz.permissionSets.revoke(`user:${userId}:staff`);
    }
    for (const action of [...entry.allowed, ...entry.denied]) {
      const decision = await context.authorize({
        resource: { type: 'composite', id: 'fqc' },
        action,
      });
      const reasons = decision.reasons.map((reason) => reason.code);
      if (allowed.has(action)) {
        expect(decision.effect, `${entry.role} 应当能 ${action}`).not.toBe(
          'deny',
        );
        // 质量主管的「查看」「处理」没有因为加了新动作而丢。
        expect(
          reasons,
          `${entry.role} ${action} 返回 NO_MATCHING_GRANT`,
        ).not.toContain('NO_MATCHING_GRANT');
      } else {
        expect(decision.effect, `${entry.role} 不应当能 ${action}`).toBe(
          'deny',
        );
        expect(reasons, `${entry.role} ${action} 不是没有授权`).toContain(
          'NO_MATCHING_GRANT',
        );
      }
    }
  }
});

test('R-013: does not create the same role twice and keeps administrator changes', async ({
  app,
  connection,
}) => {
  const sets = app.container.resolve(authorizationToken).permissionSets;

  // 重复执行：除了 seed 的历史表，seed 自己也不重复建。
  expect(await persistBusinessPermissionSets(connection.query)).toEqual([]);

  const rowsFor = async () =>
    connection.query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', 'in', roleKeys)
      .execute();
  expect((await rowsFor()).length).toBe(roleKeys.length);

  // 管理员改了 quality_manager 的授权，删掉另外两个角色，模拟“一部分已存在”。
  const changedGrants = [
    {
      resource: { type: 'page', id: 'quality' },
      actions: [{ action: 'access' }],
    },
  ];
  await sets.update('quality_manager', {
    key: 'quality_manager',
    grants: changedGrants,
  });
  await sets.delete('quality_inspector');
  await sets.delete('dept_manager');

  // 循环里跳过已存在的角色要用 continue：改了的不覆盖，缺的要补回来。
  expect(
    (await persistBusinessPermissionSets(connection.query)).sort(),
  ).toEqual(['dept_manager', 'quality_inspector']);

  const rows = await rowsFor();
  expect(rows.length).toBe(roleKeys.length);
  expect(rows.filter((row) => row.key === 'quality_manager').length).toBe(1);
  const stored = await sets.list();
  expect(stored.find((set) => set.key === 'quality_manager')?.grants).toEqual(
    changedGrants,
  );
  for (const key of ['quality_inspector', 'dept_manager']) {
    expect(stored.find((set) => set.key === key)?.grants).toEqual(
      expectedRoles[key as keyof typeof expectedRoles].grants,
    );
  }
});

/**
 * 存量环境：planning 还没建，sales 已被管理员改过。新种子只补出缺的角色，
 * 改过的 sales 一份不动；第二次执行也什么都不写。
 */
test('R-064: the new seed rebuilds planning but never overwrites a changed sales', async ({
  app,
  connection,
}) => {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  await sets.delete('planning');
  const changedGrants = [
    {
      resource: { type: 'composite', id: 'orderReviews' },
      actions: [{ action: 'view' }],
    },
  ];
  await sets.update('sales', { key: 'sales', grants: changedGrants });

  expect(await persistOrderReviewGrants(connection.query)).toEqual({
    created: ['planning'],
    granted: [],
  });
  const stored = new Map((await sets.list()).map((set) => [set.key, set]));
  expect(stored.get('planning')?.title).toEqual(expectedNewRoles.planning.title);
  expect(stored.get('planning')?.grants).toEqual(
    expectedNewRoles.planning.grants,
  );
  expect(stored.get('sales')?.grants, '管理员改过的 sales 不被覆盖').toEqual(
    changedGrants,
  );

  expect(await persistOrderReviewGrants(connection.query)).toEqual({
    created: [],
    granted: [],
  });
  expect(
    (await sets.get('sales'))?.grants,
    '重跑也不覆盖管理员改过的 sales',
  ).toEqual(changedGrants);
});

test('R-013: writes no grant on the user resource for any business role', async ({
  connection,
}) => {
  const rows = await connection.query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'grants'])
    .where('key', 'in', allRoleKeys)
    .execute();
  expect(rows.length).toBe(allRoleKeys.length);
  for (const row of rows) {
    const grants = JSON.parse(String(row.grants)) as {
      resource: { type: string; id: string };
      actions: { action: string }[];
    }[];
    for (const grant of grants) {
      expect(
        grant.resource.type,
        `角色 ${String(row.key)} 授予了「用户」资源：${JSON.stringify(grant)}`,
      ).not.toBe('user');
    }
  }
});

/**
 * R-017 S1：审批的「默认授权」是默认拒绝。
 *
 * R-017.md 把审批授权放在端点自己身上、页面取 authz='skip'，没有定义 composite
 * 资源与业务动作；seed 因此不给任何业务角色审批表的授权，也不给「用户 · 读」
 * （R-028）。后续片在端点与页面落地时按实际读写列补声明与授权，本测试守住
 * 「没有在 seed 里先放开」这一条；谁加了一条宽授权这里就红。
 */
test('R-017 S1: the seed grants no approval table and no user resource to business roles', () => {
  for (const set of [...businessPermissionSets, ...orderReviewPermissionSets]) {
    for (const grant of set.grants) {
      expect(
        grant.resource.type,
        `角色 ${set.key} 被授了「用户」资源`,
      ).not.toBe('user');
      if (grant.resource.type === 'database.collection') {
        expect(
          APPROVAL_TABLES,
          `角色 ${set.key} 被授了审批表 ${grant.resource.id}`,
        ).not.toContain(grant.resource.id);
      }
      const scopes = grant.actions.flatMap((action) =>
        action.policy?.type === 'composite' && action.policy.scopes
          ? Object.keys(action.policy.scopes)
          : [],
      );
      for (const table of APPROVAL_TABLES) {
        expect(
          scopes,
          `角色 ${set.key} 的授权里出现了审批表 ${table}`,
        ).not.toContain(table);
      }
    }
  }
});

test('R-002: only the two quality roles get the confirmation-record scope in the seed', () => {
  // 确认记录表是「人的判断」。seed 只把它给两个质量角色；部门主管等角色没有这个
  // 范围键，底层就是拒绝 —— R-003 的收窄靠的就是这一点。
  for (const set of businessPermissionSets) {
    const actions = set.grants
      .filter((grant) => grant.resource.type === 'composite')
      .filter((grant) => grant.resource.id === 'fqc')
      .flatMap((grant) => grant.actions);
    const scoped = actions.some(
      (action) =>
        action.policy?.type === 'composite' &&
        action.policy.scopes !== undefined &&
        'fqcScreeningReviews' in action.policy.scopes,
    );
    expect(scoped, `角色 ${set.key} 的确认记录范围与设计不一致`).toBe(
      set.key === 'quality_manager' || set.key === 'quality_inspector',
    );
  }
});

test('R-002: the seed grants the knowledge actions the plugin registers, related not all', async ({
  app,
}) => {
  // 插件登记到授权模型的动作才是 `manage.related` / `propose.related` 这样的档位；
  // `kb.knowledge/manage` 是业务键，登记不出来。写成业务键时这里会红，角色编辑器里
  // 那一项也永远勾不上。
  const item = app.container
    .resolve(authorizationToken)
    .resourceTypes.get('kb')
    .items?.get('kb.knowledge');
  const registered = new Set(item?.actions.map((action) => action.name) ?? []);

  const knowledgeGrants = businessPermissionSets.flatMap((set) =>
    set.grants
      .filter((grant) => grant.resource.type === 'kb')
      .flatMap((grant) =>
        grant.actions.map((entry) => ({
          role: set.key,
          resourceId: grant.resource.id,
          action: entry.action,
        })),
      ),
  );
  expect(knowledgeGrants).toEqual([
    {
      role: 'quality_manager',
      resourceId: 'kb.knowledge',
      action: 'manage.related',
    },
    {
      role: 'quality_inspector',
      resourceId: 'kb.knowledge',
      action: 'propose.related',
    },
  ]);
  for (const grant of knowledgeGrants) {
    expect(
      registered.has(grant.action),
      `知识库动作 ${grant.action} 没有被插件登记`,
    ).toBe(true);
    expect(
      grant.action.endsWith('.all'),
      'seed 用 .related，不用 .all：.all 会覆盖以后新加的空间',
    ).toBe(false);
  }
  // 投递的服务账号也要有 read.related（管理员建它时的一步）：动作本身必须先被登记。
  expect(registered.has('read.related')).toBe(true);
});

test('R-013: names the seed after its file so the loader can find it', () => {
  expect(businessPermissionSetsSeed.name).toBe(
    '202611240001_seed_business_permission_sets',
  );
  expect(typeof businessPermissionSetsSeed.run).toBe('function');
});

test('R-064: names the new seed after its file so the loader can find it', () => {
  expect(orderReviewGrantsSeed.name).toBe(
    '202611280003_seed_order_review_grants',
  );
  expect(typeof orderReviewGrantsSeed.run).toBe('function');
});

test('R-075: the catchup seed is named after its file', () => {
  expect(catchupSeed.name).toBe(
    '202611280001_seed_business_permission_sets_catchup',
  );
  expect(typeof catchupSeed.run).toBe('function');
});

/**
 * R-075：老环境里先跑过原种子、后来它又被追加了角色，所以缺 warehouse 与 finance。
 * 新种子只补这两个；sales 被管理员改过的授权保持原样；重跑一次什么也不写。
 */
test('R-075: catchup rebuilds missing sets and keeps administrator changes', async ({
  app,
  connection,
}) => {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const rowsFor = () =>
    connection.query
      .selectFrom('authorizationPermissionSets')
      .select('key')
      .where('key', 'in', roleKeys)
      .execute();

  // 模拟存量环境：两个后来加的角色不在，管理员改过另一个角色的授权。
  await sets.delete('warehouse');
  await sets.delete('finance');
  const changedGrants = [
    {
      resource: { type: 'page', id: 'quality' },
      actions: [{ action: 'access' }],
    },
  ];
  await sets.update('sales', { key: 'sales', grants: changedGrants });

  expect((await rowsFor()).map((row) => String(row.key)).sort()).toEqual(
    roleKeys.filter((key) => key !== 'warehouse' && key !== 'finance').sort(),
  );

  // 种子 run 拿到的就是这个 query；只建缺的，不碰已经存在的。
  expect((await ensureBusinessPermissionSets(connection.query)).sort()).toEqual(
    ['finance', 'warehouse'],
  );

  const stored = new Map((await sets.list()).map((set) => [set.key, set]));
  for (const key of ['warehouse', 'finance'] as const) {
    expect(stored.get(key)?.title, `${key} 的名称`).toEqual(
      expectedRoles[key].title,
    );
    expect(stored.get(key)?.grants, `${key} 的授权`).toEqual(
      expectedRoles[key].grants,
    );
  }
  expect(stored.get('sales')?.grants, '管理员改过的 sales 不被覆盖').toEqual(
    changedGrants,
  );

  // 第二次执行全部跳过：管理员改过的 sales 与刚补出的两个都不动。
  expect(await ensureBusinessPermissionSets(connection.query)).toEqual([]);
  const after = new Map((await sets.list()).map((set) => [set.key, set]));
  expect(after.get('sales')?.grants).toEqual(changedGrants);
  expect(after.get('warehouse')?.grants).toEqual(expectedRoles.warehouse.grants);
  expect(after.get('finance')?.grants).toEqual(expectedRoles.finance.grants);
});


test('R-020 波 1: the new seed declares only the warehouse and finance stocktaking grants', () => {
  expect(stocktakingTransferSeed.name).toBe('202611280010_seed_stocktaking_transfer_grants');
  expect(stocktakingTransferPermissionSets.map((set) => set.key)).toEqual(['warehouse', 'finance']);
  expect(stocktakingTransferPermissionSets[0]?.grants).toEqual(warehouseStocktakingGrants);
  expect(stocktakingTransferPermissionSets[1]?.grants).toEqual(expectedStocktakingGrantsByRole.finance);
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到盘点或调拨授权`).not.toMatch(
        /^(stocktakings|transfers)$/u,
      );
    }
  }
});

test('R-020 波 1: fresh database gets the stocktaking grants; a changed role is never overwritten', async ({
  app, connection,
}) => {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  // 同文件前面的用例删掉并重建过 warehouse/finance，所以这里先跑一次 apply 补出授权。
  await persistStocktakingTransferGrants(connection.query);
  for (const [key, expected] of Object.entries(expectedStocktakingGrantsByRole)) {
    const stored = (await sets.get(key))?.grants ?? [];
    for (const grant of expected) expect(stored, `${key} 缺少盘点/调拨授权`).toContainEqual(grant);
  }
  expect(await persistStocktakingTransferGrants(connection.query)).toEqual({
    created: [], granted: [], skipped: ['warehouse', 'finance'],
  });

  const changedGrants = [
    { resource: { type: 'page', id: 'quality' }, actions: [{ action: 'access' }] },
  ];
  await sets.update('finance', { key: 'finance', grants: changedGrants });
  expect(await persistStocktakingTransferGrants(connection.query)).toEqual({
    created: [], granted: [], skipped: ['warehouse', 'finance'],
  });
  expect((await sets.get('finance'))?.grants, '管理员改过的财务角色不被覆盖').toEqual(changedGrants);
});

/** R-020 波 2：页面授权只由新种子声明，仓管两页、财务一页；重跑不写，两页都在就跳过。 */
test('R-020 波 2: the page-grant seed gives warehouse both pages and finance only stocktaking', async ({
  app,
  connection,
}) => {
  expect(stocktakingTransferPageSeed.name).toBe(
    '202611280013_seed_stocktaking_transfer_page_grants',
  );
  expect(stocktakingPageGrant).toEqual({
    resource: { type: 'page', id: 'stocktakings' },
    actions: [{ action: 'access' }],
  });
  expect(transferPageGrant).toEqual({
    resource: { type: 'page', id: 'transfers' },
    actions: [{ action: 'access' }],
  });
  expect(stocktakingTransferPagePermissionSets.map((set) => set.key)).toEqual([
    'warehouse',
    'finance',
  ]);
  expect(stocktakingTransferPagePermissionSets[0]?.grants).toEqual(
    expectedStocktakingPageGrants.warehouse,
  );
  expect(stocktakingTransferPagePermissionSets[1]?.grants).toEqual(
    expectedStocktakingPageGrants.finance,
  );
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到盘点/调拨页面授权`).not.toMatch(
        /^(stocktakings|transfers)$/u,
      );
    }
  }

  const sets = app.container.resolve(authorizationToken).permissionSets;
  // 同文件前面的用例删掉并重建过这两个角色、还改过 finance；先恢复一份确定的授权，
  // 再让种子补出页面授权（带着别的授权也能补的情形在下面的假查询用例里覆盖）。
  await sets.update('finance', {
    key: 'finance',
    grants: [
      ...expectedRoles.finance.grants,
      ...expectedFinancePageGrants,
      ...expectedStocktakingGrantsByRole.finance,
    ],
  });
  await persistStocktakingTransferPageGrants(connection.query);
  const warehouseGrants = (await sets.get('warehouse'))?.grants ?? [];
  expect(warehouseGrants).toContainEqual(stocktakingPageGrant);
  expect(warehouseGrants).toContainEqual(transferPageGrant);
  const financeGrants = (await sets.get('finance'))?.grants ?? [];
  expect(financeGrants).toContainEqual(stocktakingPageGrant);
  expect(financeGrants).not.toContainEqual(transferPageGrant);
  expect(await persistStocktakingTransferPageGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['warehouse', 'finance'],
  });

  // 幂等只看两条页面授权在不在：带着别的授权也跳过，原样保留、不重排。
  const changedGrants = [
    { resource: { type: 'page', id: 'quality' }, actions: [{ action: 'access' }] },
    ...expectedStocktakingPageGrants.warehouse,
  ];
  await sets.update('warehouse', { key: 'warehouse', grants: changedGrants });
  expect(await persistStocktakingTransferPageGrants(connection.query)).toEqual({
    granted: [],
    skipped: ['warehouse', 'finance'],
  });
  expect((await sets.get('warehouse'))?.grants, '带着别的授权也不覆盖、不重排').toEqual(
    changedGrants,
  );
});

/**
 * R-020 波 2（幂等口径改为按本条授权）：013 排在 011（请款报销业务动作）之后，
 * 幂等只看本条页面授权在不在 —— finance/warehouse 带着别的授权也照常补；
 * 在就跳过，不在就加；不建新角色、不补指派、不重排已有授权、重跑不写。
 */
test('R-020 波 2: 013 grants pages beside other grants and re-runs write nothing', async () => {
  const makeQuery = (stored: Readonly<Record<string, readonly PermissionGrant[]>>) => {
    const rows = new Map(
      Object.entries(stored).map(([key, grants]) => [key, JSON.stringify(grants)]),
    );
    const writes: { key: string; grants: PermissionGrant[]; updatedAt: unknown }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (...args: unknown[]) => ({
            executeTakeFirst: async () => {
              const key = args[args.length - 1] as string;
              const grants = rows.get(key);
              return grants === undefined ? undefined : { key, grants };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string; updatedAt: unknown }) => ({
          where: (...args: unknown[]) => ({
            execute: async () => {
              const key = args[args.length - 1] as string;
              writes.push({
                key,
                grants: JSON.parse(value.grants) as PermissionGrant[],
                updatedAt: value.updatedAt,
              });
              rows.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return {
      query,
      writes,
      current: (key: string) => JSON.parse(rows.get(key) ?? '[]') as PermissionGrant[],
    };
  };

  // 模拟 011 先跑给 finance 加的业务动作：形状相同，但不属于 013 的已知授权。
  const expenseClaimGrant: PermissionGrant = {
    resource: { type: 'collection', id: 'expenseClaims' },
    actions: [{ action: 'create' }],
  };
  const financeStored = [...expectedFinancePageGrants, expenseClaimGrant];
  const financeState = makeQuery({ finance: financeStored });
  expect(await persistStocktakingTransferPageGrants(financeState.query)).toEqual({
    granted: ['finance'],
    skipped: ['warehouse'],
  });
  expect(financeState.current('finance')).toEqual([
    ...financeStored,
    stocktakingPageGrant,
  ]);
  expect(financeState.writes, '只写缺的那一条').toHaveLength(1);
  expect(financeState.writes[0]?.updatedAt).toBeInstanceOf(Date);
  expect(await persistStocktakingTransferPageGrants(financeState.query)).toEqual({
    granted: [],
    skipped: ['warehouse', 'finance'],
  });
  expect(financeState.writes, '重跑不写（revision 不动）').toHaveLength(1);

  // 仓管已带打印与盘点/调拨业务动作，两页照常补齐，已有授权不重排。
  const warehouseStored = [
    ...warehouseDocPrintGrants,
    ...warehouseStocktakingGrants,
    expenseClaimGrant,
  ];
  const warehouseState = makeQuery({ warehouse: warehouseStored });
  expect(await persistStocktakingTransferPageGrants(warehouseState.query)).toEqual({
    granted: ['warehouse'],
    skipped: ['finance'],
  });
  expect(warehouseState.current('warehouse')).toEqual([
    ...warehouseStored,
    stocktakingPageGrant,
    transferPageGrant,
  ]);
  expect(warehouseState.writes).toHaveLength(1);
  expect(await persistStocktakingTransferPageGrants(warehouseState.query)).toEqual({
    granted: [],
    skipped: ['warehouse', 'finance'],
  });
  expect(warehouseState.writes, '重跑不写').toHaveLength(1);

  // 两页都在时整条跳过；角色不存在时也跳过、不建新角色。
  const complete = makeQuery({
    warehouse: [...warehouseStored, ...expectedStocktakingPageGrants.warehouse],
    finance: [...financeStored, stocktakingPageGrant],
  });
  expect(await persistStocktakingTransferPageGrants(complete.query)).toEqual({
    granted: [],
    skipped: ['warehouse', 'finance'],
  });
  expect(complete.writes).toHaveLength(0);
  const missing = makeQuery({});
  expect(await persistStocktakingTransferPageGrants(missing.query)).toEqual({
    granted: [],
    skipped: ['warehouse', 'finance'],
  });
  expect(missing.writes, '不建新角色').toHaveLength(0);
});


/**
 * R-065 复刻波 2：019 排在 018 之后，只给 finance 补本片的五份授权。
 * 只逐条断言本片的条目、明确禁止的宽授权与别的角色不含本片资源；
 * 整份角色的授权清单由本文件前面的按片声明测试钉住，这里不对整份数组做 toEqual。
 */
test('R-065 复刻波 2: the new seed declares only reconciliation grants for finance', async ({
  app, connection,
}) => {
  expect(financeReconciliationGrantsSeed.name).toBe(
    '202611280019_seed_finance_reconciliation_grants',
  );
  expect(financeReconciliationPermissionSets.map((set) => set.key)).toEqual(['finance']);
  const declared = financeReconciliationPermissionSets[0]!.grants as PermissionGrant[];
  expect(declared.map((grant) => grant.resource.id)).toEqual([
    'incomeRecords', 'saleInvoiceRecords', 'receivableRecons', 'payableRecons', 'salesOrders',
  ]);
  for (const id of ['incomeRecords', 'saleInvoiceRecords', 'receivableRecons', 'payableRecons']) {
    expect(
      declared.find((grant) => grant.resource.id === id)?.actions.map((action) => action.action),
      `${id} 的五个动作`,
    ).toEqual(['view', 'create', 'update', 'confirm', 'void']);
  }
  expect(declared.find((grant) => grant.resource.id === 'salesOrders')?.actions.map((action) => action.action))
    .toEqual(['financeView']);
  // 原种子不该带本片的任何资源，也不该给财务更宽的订单 view。
  const sliceIds = new Set(expectedReconciliationGrants.map((grant) => grant.resource.id));
  sliceIds.delete('salesOrders'); // 这是既有资源，本片只新增一个动作。
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(sliceIds.has(grant.resource.id), `${set.key} 不该在原种子拿到 ${grant.resource.id}`).toBe(false);
      expect(
        grant.resource.id === 'salesOrders' && grant.actions.some((action) => action.action === 'financeView'),
        `${set.key} 不该在原种子拿到 salesOrders.financeView`,
      ).toBe(false);
    }
  }
  expect(expectedRoles.finance.grants).not.toContainEqual(
    expect.objectContaining({ resource: { type: 'composite', id: 'salesOrders' } }),
  );

  // 同文件前面的用例删过/改过 finance，这里先按种子把本片授权补齐再断言。
  await persistFinanceReconciliationGrants(connection.query);
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const stored = (await sets.get('finance'))?.grants ?? [];
  const actionsIn = (id: string): readonly string[] => stored
    .filter((grant) => grant.resource.type === 'composite' && grant.resource.id === id)
    .flatMap((grant) => grant.actions.map((action: { action: string }) => action.action));
  for (const grant of expectedReconciliationGrants) {
    const actions = actionsIn(grant.resource.id);
    for (const action of grant.actions) {
      expect(actions, `finance 缺 ${grant.resource.id}.${action.action}`).toContain(action.action);
    }
  }
  // 明确禁止：别的角色没有本片任何资源，财务也没有采购订单的 view（只 financeView）。
  for (const key of allRoleKeys) {
    if (key === 'finance') continue;
    const grants = (await sets.get(key))?.grants ?? [];
    for (const grant of grants) {
      expect(sliceIds.has(grant.resource.id), `${key} 不该有 ${grant.resource.id}`).toBe(false);
      expect(
        grant.resource.id === 'salesOrders' && grant.actions.some((action) => action.action === 'financeView'),
        `${key} 不该有 salesOrders.financeView`,
      ).toBe(false);
    }
  }
  expect(stored).not.toContainEqual(
    expect.objectContaining({ resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }] }),
  );
  expect(await persistFinanceReconciliationGrants(connection.query)).toEqual({
    granted: [], skipped: ['finance'],
  });
});

/** 019 的幂等只看本条授权在不在：带着别的种子加的授权照常补，已有动作不重复、不重排。 */
test('R-065 复刻波 2: 019 fills its grants beside other grants and re-runs write nothing', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: { key: string; grants: string }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push({ key, grants: value.grants });
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };

  const otherGrant: PermissionGrant = {
    resource: { type: 'composite', id: 'expenses' },
    actions: [{ action: 'view' }],
  };
  const partial: PermissionGrant = {
    resource: { type: 'composite', id: 'incomeRecords' },
    actions: [{ action: 'view' }],
  };
  const state = makeQuery(new Map([['finance', JSON.stringify([otherGrant, partial])]]));
  expect(await persistFinanceReconciliationGrants(state.query)).toEqual({
    granted: ['finance'], skipped: [],
  });
  expect(state.writes).toHaveLength(1);
  const stored = JSON.parse(state.stored.get('finance') ?? '[]') as PermissionGrant[];
  expect(stored.slice(0, 2)).toEqual([otherGrant, partial]);
  const of = (id: string) => stored
    .filter((grant) => grant.resource.id === id)
    .flatMap((grant) => grant.actions.map((action) => action.action));
  expect(of('incomeRecords')).toEqual(['view', 'create', 'update', 'confirm', 'void']);
  expect(of('salesOrders')).toEqual(['financeView']);
  expect(await persistFinanceReconciliationGrants(state.query)).toEqual({
    granted: [], skipped: ['finance'],
  });
  expect(state.writes, '重跑不写').toHaveLength(1);

  const absent = makeQuery(new Map());
  expect(await persistFinanceReconciliationGrants(absent.query)).toEqual({
    granted: [], skipped: ['finance'],
  });
  expect(absent.writes, '不建新角色').toHaveLength(0);
});


test('R-020 退货: the new seed declares only the four roles return actions', () => {
  expect(returnsSeed.name).toBe('202611280020_seed_returns_grants');
  expect(returnPermissionSets.map((set) => set.key)).toEqual(['purchase', 'sales', 'warehouse', 'finance']);
  for (const set of returnPermissionSets) {
    expect(set.grants).toEqual(expectedReturnsGrantsByRole[set.key as keyof typeof expectedReturnsGrantsByRole]);
  }
  expect(purchaseReturnsGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'create', 'update', 'void',
  ]);
  expect(salesReturnsGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'create', 'update', 'void',
  ]);
  expect(warehousePurchasePostGrant.actions.map((entry) => entry.action)).toEqual(['post']);
  expect(warehouseSalesPostGrant.actions.map((entry) => entry.action)).toEqual(['post']);
  expect(financeSalesReturnGrant.actions.map((entry) => entry.action)).toEqual(['financeView']);
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到退货授权`).not.toBe('purchaseReturns');
      expect(grant.resource.id, `${set.key} 不该在原种子拿到退货授权`).not.toBe('salesReturns');
    }
  }
});

/** 幂等只看本条授权：别的种子加的授权不影响判断；缺哪条补哪条，不重排已有授权。 */
test('R-020 退货: the seed fills missing actions beside grants added by other seeds', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: { key: string; grants: string }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push({ key, grants: value.grants });
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };
  const otherGrant: PermissionGrant = {
    resource: { type: 'page', id: 'quotations' },
    actions: [{ action: 'access' }],
  };
  const partialSalesGrant: PermissionGrant = {
    resource: { type: 'composite', id: 'salesReturns' },
    actions: [{ action: 'view' }],
  };
  const state = makeQuery(new Map([
    ['purchase', JSON.stringify([otherGrant])],
    ['sales', JSON.stringify([otherGrant, partialSalesGrant])],
    ['warehouse', JSON.stringify([otherGrant])],
    ['finance', JSON.stringify([otherGrant])],
  ]));
  expect(await persistReturnGrants(state.query)).toEqual({
    granted: ['purchase', 'sales', 'warehouse', 'finance'], skipped: [],
  });
  const storedSales = JSON.parse(state.stored.get('sales') ?? '[]') as PermissionGrant[];
  expect(storedSales.slice(0, 2)).toEqual([otherGrant, partialSalesGrant]);
  const salesActions = storedSales.filter((grant) => grant.resource.id === 'salesReturns')
    .flatMap((grant) => grant.actions).map((entry) => entry.action);
  expect(salesActions).toEqual(['view', 'create', 'update', 'void']);
  expect(await persistReturnGrants(state.query)).toEqual({
    granted: [], skipped: ['purchase', 'sales', 'warehouse', 'finance'],
  });
  expect(state.writes, '重跑不写').toHaveLength(4);
  const absent = makeQuery(new Map());
  expect((await persistReturnGrants(absent.query)).granted).toEqual([]);
  expect(absent.writes, '不建新角色').toHaveLength(0);
});

/** R-023 W3-1：031 只声明 production 与六个角色的本片授权，动作按角色收窄。 */
test('R-023 W3-1: the new seed declares production and only the designed MES grants', () => {
  expect(mesGrantsSeed.name).toBe('202611280031_seed_mes_grants');
  expect(typeof mesGrantsSeed.run).toBe('function');
  expect(MES_ROLES).toEqual([
    'craft', 'planning', 'production', 'warehouse', 'quality_inspector', 'finance',
  ]);
  expect(mesPermissionSets.map((set) => set.key)).toEqual([...MES_ROLES]);
  expect(productionPermissionSet.title).toEqual({
    key: 'permissionSets.business.production', ns: 'app-local',
  });
  expect(productionPermissionSet.grants).toEqual([expectedMesGrant('production')]);
  expect(expectedMesGrant('finance').actions.map((entry) => entry.action)).toEqual(['priceView']);
  for (const role of MES_ROLES) {
    const actions = expectedMesGrant(role).actions.map((entry) => entry.action);
    expect(actions).toEqual(expectedMesAdditions[role].map((grant) => grant.actions[0]!.action));
    expect(actions, 'maintain 只给 root，不写进任何权限集').not.toContain('maintain');
  }
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到 MES 授权`).not.toBe('mesSettings');
    }
  }
});

/** R-023 W3-1：幂等只看本条授权在不在；production 不存在时建，重跑不写。 */
test('R-023 W3-1: the MES seed fills its own grants beside other grants and re-runs write nothing', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: { key: string; grants: string }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      insertInto: () => ({
        values: (value: { key: string; grants: string }) => ({
          execute: async () => {
            writes.push({ key: value.key, grants: value.grants });
            stored.set(value.key, value.grants);
          },
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push({ key, grants: value.grants });
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };
  const otherGrant: PermissionGrant = {
    resource: { type: 'page', id: 'quotations' },
    actions: [{ action: 'access' }],
  };
  const partial: PermissionGrant = {
    resource: { type: 'composite', id: 'mesSettings' },
    actions: [{ action: 'priceView' }],
  };
  const state = makeQuery(new Map([
    ['craft', JSON.stringify([otherGrant])],
    ['planning', JSON.stringify([otherGrant, partial])],
    ['warehouse', JSON.stringify([otherGrant])],
    ['quality_inspector', JSON.stringify([otherGrant])],
    ['finance', JSON.stringify([otherGrant])],
  ]));
  expect(await persistMesGrants(state.query)).toEqual({
    created: ['production'],
    granted: ['craft', 'planning', 'warehouse', 'quality_inspector', 'finance'],
    skipped: [],
  });
  expect(state.writes.map((write) => write.key).sort()).toEqual([...MES_ROLES].sort());
  const planning = JSON.parse(state.stored.get('planning') ?? '[]') as PermissionGrant[];
  expect(planning.slice(0, 2)).toEqual([otherGrant, partial]);
  expect(planning.filter((grant) => grant.resource.id === 'mesSettings'))
    .toHaveLength(2);
  expect(await persistMesGrants(state.query)).toEqual({
    created: [], granted: [], skipped: [...MES_ROLES],
  });
  expect(state.writes, '重跑不写').toHaveLength(MES_ROLES.length);
});


/** R-023 W3-1：032 只声明四行报工规则默认值，值逐项钉住。 */
test('R-023 W3-1: the report-rule seed declares exactly the four designed defaults', () => {
  expect(reportRulesSeed.name).toBe('202611280032_seed_mes_report_rules');
  expect(typeof reportRulesSeed.run).toBe('function');
  expect(REPORT_RULE_DEFAULTS).toEqual([
    { code: 'scanReportLimit', value: 'unrestricted' },
    { code: 'reportOrderLimit', value: 'none' },
    { code: 'miniProgramPriceDisplay', value: 'hidden' },
    { code: 'autoReport', value: 'no' },
  ]);
});

/** R-023 W3-1：按 code 判幂等，缺哪行补哪行；已有的值不改；重跑不写。 */
test('R-023 W3-1: the report-rule seed inserts only missing codes and re-runs write nothing', async () => {
  const stored = new Map<string, string>([
    ['autoReport', 'custom-by-admin'],
  ]);
  const writes: string[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, code: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(code);
            return value === undefined ? undefined : { code, value };
          },
        }),
      }),
    }),
    insertInto: () => ({
      values: (value: { code: string; value: string }) => ({
        execute: async () => {
          writes.push(value.code);
          stored.set(value.code, value.value);
        },
      }),
    }),
  } as unknown as QueryAdapter;

  const report = await persistReportRules(query);
  expect(report.inserted).toEqual([
    'scanReportLimit', 'reportOrderLimit', 'miniProgramPriceDisplay',
  ]);
  expect(report.skipped).toEqual(['autoReport']);
  expect(stored.get('autoReport'), '管理员改过的行不被覆盖').toBe('custom-by-admin');
  expect(stored.get('reportOrderLimit')).toBe('none');

  expect(await persistReportRules(query)).toEqual({
    inserted: [], skipped: REPORT_RULE_DEFAULTS.map((rule) => rule.code),
  });
  expect(writes, '重跑不写').toHaveLength(3);
});

test('R-020 退货页面片: the new seed declares only the four roles page grants', () => {
  expect(returnsPageSeed.name).toBe('202611280027_seed_returns_page_grants');
  expect(returnsPagePermissionSets.map((set) => set.key)).toEqual([
    'purchase', 'sales', 'warehouse', 'finance',
  ]);
  for (const set of returnsPagePermissionSets) {
    expect(set.grants).toEqual(expectedReturnsPageGrants[set.key as keyof typeof expectedReturnsPageGrants]);
  }
  expect(purchaseReturnsPageGrant).toEqual({
    resource: { type: 'page', id: 'purchaseReturns' },
    actions: [{ action: 'access' }],
  });
  expect(salesReturnsPageGrant).toEqual({
    resource: { type: 'page', id: 'salesReturns' },
    actions: [{ action: 'access' }],
  });
  for (const set of businessPermissionSets) {
    for (const grant of set.grants) {
      expect(grant.resource.id, `${set.key} 不该在原种子拿到退货页面`).not.toBe('purchaseReturns');
      expect(grant.resource.id, `${set.key} 不该在原种子拿到退货页面`).not.toBe('salesReturns');
    }
  }
});

test('R-020 退货页面片: idempotent per page grant, no rewrite of existing grants', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: { key: string; grants: string }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string; updatedAt: Date }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push({ key, grants: value.grants });
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };
  const otherGrant: PermissionGrant = {
    resource: { type: 'collection', id: 'expenseClaims' },
    actions: [{ action: 'create' }],
  };
  // 每个角色只缺自己的页；已有的别的种子授权原样保留在最前面。
  const state = makeQuery(new Map([
    ['purchase', JSON.stringify([otherGrant])],
    ['sales', JSON.stringify([otherGrant])],
    ['warehouse', JSON.stringify([otherGrant, purchaseReturnsPageGrant])],
    ['finance', JSON.stringify([otherGrant])],
  ]));
  expect(await persistReturnsPageGrants(state.query)).toEqual({
    granted: ['purchase', 'sales', 'warehouse', 'finance'], skipped: [],
  });
  expect(JSON.parse(state.stored.get('warehouse') ?? '[]')).toEqual([
    otherGrant, purchaseReturnsPageGrant, salesReturnsPageGrant,
  ]);
  expect(state.writes, '每个角色只写一次').toHaveLength(4);
  expect(await persistReturnsPageGrants(state.query)).toEqual({
    granted: [], skipped: ['purchase', 'sales', 'warehouse', 'finance'],
  });
  expect(state.writes, '重跑不写').toHaveLength(4);
  const absent = makeQuery(new Map());
  expect((await persistReturnsPageGrants(absent.query)).granted).toEqual([]);
  expect(absent.writes, '不建新角色').toHaveLength(0);
});

/** R-019 加片二：033 新种子只补本条授权，四个角色只对缺料资源多一条，重跑不写。 */
test('R-019 加片二: the shortage seed declares four grants and is idempotent', async () => {
  expect(shortageGrantsSeed.name).toBe('202611280033_seed_material_shortage_grants');
  expect(typeof shortageGrantsSeed.run).toBe('function');
  expect(materialShortagePermissionSets.map((set) => set.key)).toEqual([
    'planning', 'staff', 'craft', 'purchase',
  ]);
  expect(planningShortageGrant.actions.map((action) => action.action)).toEqual([
    'view', 'create', 'update', 'convert', 'void',
  ]);
  expect(staffShortageGrant.actions.every((action) =>
    action.policy?.scopes?.materialShortageQueries === 'materialShortage.creatorOwn',
  )).toBe(true);
  expect(readerShortageGrant.actions.map((action) => action.action)).toEqual(['view']);

  const stored = new Map(materialShortagePermissionSets.map((set) => [
    set.key, JSON.stringify(set.grants),
  ]));
  const writes: string[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: (value: { grants: string; updatedAt: Date }) => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            writes.push(key);
            stored.set(key, value.grants);
          },
        }),
      }),
    }),
  } as unknown as QueryAdapter;

  expect(await persistMaterialShortageGrants(query)).toEqual({
    granted: [],
    skipped: ['planning', 'staff', 'craft', 'purchase'],
  });
  expect(writes).toHaveLength(0);

  // 删掉 craft 的那条读授权：只补 craft，别的角色一行不写，重跑不写。
  stored.set('craft', '[]');
  expect(await persistMaterialShortageGrants(query)).toEqual({
    granted: ['craft'],
    skipped: ['planning', 'staff', 'purchase'],
  });
  expect(writes).toEqual(['craft']);
  expect(JSON.parse(stored.get('craft') ?? '[]')).toEqual([readerShortageGrant]);
  expect(await persistMaterialShortageGrants(query)).toEqual({
    granted: [],
    skipped: ['planning', 'staff', 'craft', 'purchase'],
  });
  expect(writes).toHaveLength(1);
});

/** R-023 W3-3/4：034 只声明六个现成角色的工单与报工授权，动作逐角色收窄。 */
test('R-023 W3-3/4: the new seed declares only the designed work-order grants', () => {
  expect(workOrderGrantsSeed.name).toBe('202611280034_seed_work_order_grants');
  expect(typeof workOrderGrantsSeed.run).toBe('function');
  expect(WORK_ORDER_ROLES).toEqual([
    'craft', 'planning', 'production', 'warehouse', 'quality_inspector', 'quality_manager',
  ]);
  const grants = (role: string) =>
    workOrderGrantsFor(role).map((grant) => ({
      id: grant.resource.id,
      actions: grant.actions.map((entry) => entry.action).sort(),
    }));
  expect(grants('craft')).toEqual([{ id: 'workOrders', actions: ['view'] }]);
  expect(grants('warehouse')).toEqual([{ id: 'workOrders', actions: ['view'] }]);
  expect(grants('quality_manager')).toEqual([{ id: 'workReports', actions: ['view'] }]);
  expect(grants('quality_inspector')).toEqual([
    { id: 'workOrders', actions: ['view'] },
    { id: 'workReports', actions: ['view'] },
  ]);
  expect(grants('planning')).toEqual([
    { id: 'internalProductionOrders', actions: ['create', 'issue', 'update', 'view'] },
    { id: 'workOrders', actions: ['create', 'view'] },
    { id: 'workReports', actions: ['view'] },
  ]);
  expect(grants('production')).toEqual([
    { id: 'internalProductionOrders', actions: ['create', 'issue', 'update', 'view'] },
    { id: 'workOrders', actions: ['operate', 'view'] },
    { id: 'workReports', actions: ['create', 'post', 'view'] },
  ]);
  for (const role of WORK_ORDER_ROLES) {
    for (const grant of workOrderGrantsFor(role)) {
      expect(grant.actions.map((entry) => entry.action), `${role} 不该拿到删除`).not.toContain('delete');
    }
  }
});

/** R-023 W3-3/4：幂等只看本条授权；缺的补、已有不动、重跑不写、不建角色。 */
test('R-023 W3-3/4: the work-order seed fills its own grants and re-runs write nothing', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: string[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push(key);
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };
  const otherGrant: PermissionGrant = {
    resource: { type: 'page', id: 'quotations' },
    actions: [{ action: 'access' }],
  };
  const partial: PermissionGrant = {
    resource: { type: 'composite', id: 'workOrders' },
    actions: [{ action: 'view' }],
  };
  const state = makeQuery(new Map([
    ['craft', JSON.stringify([otherGrant, partial])],
    ['planning', JSON.stringify([otherGrant])],
    ['production', JSON.stringify([otherGrant])],
    ['warehouse', JSON.stringify([otherGrant])],
    ['quality_inspector', JSON.stringify([otherGrant])],
    ['quality_manager', JSON.stringify([otherGrant])],
  ]));
  // craft 只拿 workOrders.view，提交时已经在了：本条授权判在就跳过，不写它。
  const expectedGranted = WORK_ORDER_ROLES.filter((role) => role !== 'craft');
  expect(await persistWorkOrderGrants(state.query)).toEqual({
    granted: expectedGranted, skipped: ['craft'], missing: [],
  });
  // 别的种子加的授权留在原位；craft 已有的 workOrders.view 不重复补。
  const craft = JSON.parse(state.stored.get('craft') ?? '[]') as PermissionGrant[];
  expect(craft.slice(0, 2)).toEqual([otherGrant, partial]);
  expect(craft.filter((grant) => grant.resource.id === 'workOrders')).toHaveLength(1);
  expect(await persistWorkOrderGrants(state.query)).toEqual({
    granted: [], skipped: [...WORK_ORDER_ROLES], missing: [],
  });
  expect(state.writes, '重跑不写').toHaveLength(expectedGranted.length);
  const absent = makeQuery(new Map());
  expect((await persistWorkOrderGrants(absent.query)).missing).toEqual([...WORK_ORDER_ROLES]);
  expect(absent.writes, '不建角色').toHaveLength(0);
});

/** R-070 复刻波 3 加片二：038 只声明两条追加授权，幂等只看本条授权在不在。 */
test('R-070 ipqc-fqc: the new seed adds only production view and warehouse fqcReceiveView', () => {
  expect(ipqcFqcGrantsSeed.name).toBe('202611280038_seed_ipqc_fqc_grants');
  expect(typeof ipqcFqcGrantsSeed.run).toBe('function');
  expect(IPQC_FQC_ACTIONS).toEqual({
    production: ['view'],
    warehouse: ['fqcReceiveView'],
  });
  expect(ipqcFqcPermissionSets.map((set) => set.key)).toEqual(['production', 'warehouse']);
  expect(ipqcFqcPermissionSets.map((set) => set.grants)).toEqual([
    [productionIpqcFqcGrant], [warehouseIpqcFqcGrant],
  ]);
});

test('R-070 ipqc-fqc: the seed fills missing grants beside existing ones and re-runs write nothing', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: { key: string; grants: string }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push({ key, grants: value.grants });
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };
  const iqcGrant: PermissionGrant = {
    resource: { type: 'composite', id: 'inspectionOrders' },
    actions: [{ action: 'receiveView' }],
  };
  const state = makeQuery(new Map([
    ['production', JSON.stringify([iqcGrant])],
    ['warehouse', JSON.stringify([iqcGrant])],
  ]));
  expect(await persistIpqcFqcGrants(state.query)).toEqual({
    granted: ['production', 'warehouse'], skipped: [],
  });
  for (const role of ['production', 'warehouse']) {
    const grants = JSON.parse(state.stored.get(role) ?? '[]') as PermissionGrant[];
    const actions = grants
      .filter((grant) => grant.resource.id === 'inspectionOrders')
      .flatMap((grant) => grant.actions.map((action) => action.action));
    if (role === 'production') expect(actions).toContain('view');
    else {
      expect(actions).toContain('receiveView');
      expect(actions).toContain('fqcReceiveView');
    }
  }
  expect(await persistIpqcFqcGrants(state.query)).toEqual({
    granted: [], skipped: ['production', 'warehouse'],
  });
  expect(state.writes, '重跑不写').toHaveLength(2);
  const absent = makeQuery(new Map());
  expect(await persistIpqcFqcGrants(absent.query)).toEqual({
    granted: [], skipped: ['production', 'warehouse'],
  });
  expect(absent.writes, '不建角色').toHaveLength(0);
});

/** R-091：040 只给七个现成岗位一个看板只读动作，排在 034 之后。 */
test('R-091: the new seed declares only the dashboard view grant', () => {
  expect(dashboardGrantsSeed.name).toBe('202611280040_seed_production_dashboard_grants');
  expect(typeof dashboardGrantsSeed.run).toBe('function');
  expect(DASHBOARD_ROLES).toEqual([
    'planning', 'production', 'warehouse', 'quality_manager',
    'quality_inspector', 'finance', 'craft',
  ]);
  for (const role of DASHBOARD_ROLES) {
    expect(dashboardGrantsFor(role)).toEqual([{
      resource: { type: 'composite', id: 'productionDashboards' },
      actions: [{ action: 'view' }],
    }]);
  }
});

/** R-091：幂等只看本条授权；别的种子写的授权原样留着，重跑不写。 */
test('R-091: the dashboard seed fills only its own grant and re-runs write nothing', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: string[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string }) => ({
          where: (_column: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push(key);
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as QueryAdapter;
    return { query, writes, stored };
  };
  const otherGrant: PermissionGrant = {
    resource: { type: 'page', id: 'quotations' },
    actions: [{ action: 'access' }],
  };
  const own = dashboardGrantsFor('planning')[0]!;
  const state = makeQuery(new Map([
    ['planning', JSON.stringify([otherGrant])],
    ['production', JSON.stringify([otherGrant, own])],
    ['warehouse', JSON.stringify([otherGrant])],
    ['quality_manager', JSON.stringify([otherGrant])],
    ['quality_inspector', JSON.stringify([otherGrant])],
    ['finance', JSON.stringify([otherGrant])],
    ['craft', JSON.stringify([otherGrant])],
  ]));
  expect(await persistDashboardGrants(state.query)).toEqual({
    granted: DASHBOARD_ROLES.filter((role) => role !== 'production'),
    skipped: ['production'], missing: [],
  });
  const planning = JSON.parse(state.stored.get('planning') ?? '[]') as PermissionGrant[];
  expect(planning[0]).toEqual(otherGrant);
  expect(planning[1]).toEqual(own);
  expect(await persistDashboardGrants(state.query)).toEqual({
    granted: [], skipped: [...DASHBOARD_ROLES], missing: [],
  });
  expect(state.writes, '重跑不写').toHaveLength(DASHBOARD_ROLES.length - 1);
  const absent = makeQuery(new Map());
  expect((await persistDashboardGrants(absent.query)).missing).toEqual([...DASHBOARD_ROLES]);
  expect(absent.writes, '不建角色').toHaveLength(0);
});

/** R-004：页面授权只由新种子声明，且只给质量主管；重跑不写、不覆盖管理员改过的角色。 */
test('R-004: the qualityAsk page grant is seeded only for quality_manager, idempotently', async () => {
  const { QUALITY_ASK_PAGE_TARGETS, persistQualityAskPageGrants } =
    await import('../../database/main/seeds/202611290001_seed_quality_ask_page.js');
  expect(QUALITY_ASK_PAGE_TARGETS).toEqual(['quality_manager']);
  expect(qualityAskPageGrant).toEqual({
    resource: { type: 'page', id: 'qualityAsk' },
    actions: [{ action: 'access' }],
  });
  const stored = new Map<string, string>([
    ['quality_manager', JSON.stringify([])],
    ['quality_inspector', JSON.stringify([])],
  ]);
  const writes: string[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: (value: { grants: string }) => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            writes.push(key);
            stored.set(key, value.grants);
          },
        }),
      }),
    }),
  } as unknown as QueryAdapter;
  expect(await persistQualityAskPageGrants(query)).toEqual({
    granted: ['quality_manager'],
    skipped: [],
  });
  expect(JSON.parse(stored.get('quality_manager') ?? '[]')).toEqual([qualityAskPageGrant]);
  expect(writes).toEqual(['quality_manager']);
  expect(await persistQualityAskPageGrants(query)).toEqual({
    granted: [],
    skipped: ['quality_manager'],
  });
  expect(writes, '重跑不写').toHaveLength(1);
  expect(stored.has('dept_manager'), '不为不存在的角色建权限集').toBe(false);
});

/** R017-07：部门主管的请购权只由新种子声明，四个写动作按仅本人收窄，不给 convert。 */
test('R017-07: the dept-manager purchase-request seed grants only own-record writes and the page', () => {
  expect(deptManagerRequestsSeed.name).toBe('202611300005_seed_dept_manager_request_grants');
  expect(deptManagerPurchaseRequestGrant.actions.map((entry) => entry.action)).toEqual([
    'create', 'update', 'submit', 'void',
  ]);
  expect(DEPT_MANAGER_GRANTS).toHaveLength(2);
  expect(DEPT_MANAGER_GRANTS.some((grant) => grant.resource.id === 'materialShortages')).toBe(false);
});

/** 2026-11-30 界面审计：两颗新种子各自只补一条窄读，不扩价格、写动作或其他角色。 */
test('审计补片: the two new seeds declare only the narrow reads, on the expected roles', () => {
  expect(changesItemViewSeed.name).toBe(
    '202611300007_seed_process_doc_changes_item_view_grants',
  );
  expect(ITEM_VIEW_ROLES_FOR_CHANGES).toEqual([
    'craft', 'quality_manager', 'quality_inspector',
  ]);
  expect(itemViewGrantForChanges).toEqual({
    resource: { type: 'composite', id: 'items' },
    actions: [{ action: 'view' }],
  });
  expect(inspectorRulesViewSeed.name).toBe(
    '202611300008_seed_quality_inspector_routing_rules_view',
  );
  expect(QUALITY_INSPECTOR_TARGET).toBe('quality_inspector');
  expect(routingRulesViewGrant).toEqual({
    resource: { type: 'composite', id: 'fqc' },
    actions: [{
      action: 'view',
      policy: { type: 'composite', scopes: { fqcRoutingRules: 'allRecords' } },
    }],
  });
  expect(financeSalesReturnsRevocationSeed.name).toBe(
    '202611300009_seed_finance_sales_returns_page_revocation',
  );
  expect(salesReturnsPageGrant).toEqual({
    resource: { type: 'page', id: 'salesReturns' },
    actions: [{ action: 'access' }],
  });
  expect(revokeFinanceSalesReturnsPageGrant([salesReturnsPageGrant]).changed).toBe(true);
  expect(managerRulesViewSeed.name).toBe(
    '202611300011_seed_quality_manager_routing_rules_view',
  );
  expect(MANAGER_ROUTING_RULES_VIEW_SCOPES).toEqual({
    fqcRoutingRules: 'allRecords',
    fqcScreeningReviews: 'allRecords',
  });
  expect(managerRoutingRulesViewGrant.actions.map((entry) => entry.action)).toEqual(['view']);
});

/** R017-07 后续：新种子只补四处缺的授权，价格动作与页面 access 一行不碰。 */
test('R017-07 followup: the seed grants own-record view, purchase writes and items view only', () => {
  expect(followupSeed.name).toBe('202611300006_seed_followup_grants');
  // view 必须并进同一条授权：另起一条会让上一片命令误判为「同资源不同形状」并整条跳过。
  expect(deptManagerFullGrant.actions.map((entry) => entry.action)).toEqual([
    'view', 'create', 'update', 'submit', 'void',
  ]);
  expect(purchaseWritesGrant.actions.map((entry) => entry.action)).toEqual([
    'create', 'update', 'submit', 'void',
  ]);
  expect(followupItemViewGrant.actions).toEqual([{ action: 'view' }]);
  expect(FOLLOWUP_TARGETS.map((target) => target.key)).toEqual([
    'dept_manager', 'purchase', 'planning', 'staff',
  ]);
  expect(FOLLOWUP_TARGETS.some((target) =>
    target.grants.some((grant) => grant.resource.type === 'page'))).toBe(false);
  expect(FOLLOWUP_TARGETS.some((target) =>
    target.grants.some((grant) => grant.resource.id === 'materialShortages'))).toBe(false);
});

/** R-096 第五片之二：撤销种子声明旧页面 id 与两个目标角色，重跑不写。 */
test('R-096 第五片之二: the partners page revocation seed is declared for both roles', () => {
  expect(partnersPageRevocationSeed.name).toBe('202611300004_seed_partners_page_revocation');
  expect(typeof partnersPageRevocationSeed.run).toBe('function');
  expect(revokePartnersPageGrant([
    { resource: { type: 'page', id: 'partners' }, actions: [{ action: 'access' }] },
    { resource: { type: 'page', id: 'customers' }, actions: [{ action: 'access' }] },
  ]).changed).toBe(true);
});

/** R-096 第三片：客户页授权只由新种子声明且只给销售；重跑不写、不覆盖管理员改过的角色。 */
test('R-096 第三片: the customers page grant is seeded only for sales, idempotently', async () => {
  expect(customersPageGrantsSeed.name).toBe('202611300002_seed_customers_page_grants');
  expect(typeof customersPageGrantsSeed.run).toBe('function');
  expect(CUSTOMERS_PAGE_TARGETS).toEqual(['sales']);
  expect(customersPageGrant).toEqual({
    resource: { type: 'page', id: 'customers' },
    actions: [{ action: 'access' }],
  });
  const stored = new Map<string, string>([
    ['sales', JSON.stringify([])],
    ['purchase', JSON.stringify([])],
  ]);
  const writes: string[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: (value: { grants: string }) => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            writes.push(key);
            stored.set(key, value.grants);
          },
        }),
      }),
    }),
  } as unknown as QueryAdapter;
  expect(await persistCustomersPageGrants(query)).toEqual({
    granted: ['sales'],
    skipped: [],
  });
  expect(JSON.parse(stored.get('sales') ?? '[]')).toEqual([customersPageGrant]);
  expect(writes).toEqual(['sales']);
  expect(await persistCustomersPageGrants(query)).toEqual({
    granted: [],
    skipped: ['sales'],
  });
  expect(writes, '重跑不写').toHaveLength(1);
  expect(JSON.parse(stored.get('purchase') ?? '[]')).toEqual([]);
});

/** R-096 第四片：供应商页授权只由新种子声明且只给采购；重跑不写、不覆盖管理员改过的角色。 */
test('R-096 第四片: the suppliers page grant is seeded only for purchase, idempotently', async () => {
  expect(suppliersPageGrantsSeed.name).toBe('202611300003_seed_suppliers_page_grants');
  expect(typeof suppliersPageGrantsSeed.run).toBe('function');
  expect(SUPPLIERS_PAGE_TARGETS).toEqual(['purchase']);
  expect(suppliersPageGrant).toEqual({
    resource: { type: 'page', id: 'suppliers' },
    actions: [{ action: 'access' }],
  });
  const stored = new Map<string, string>([
    ['purchase', JSON.stringify([])],
    ['sales', JSON.stringify([])],
  ]);
  const writes: string[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: (value: { grants: string }) => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            writes.push(key);
            stored.set(key, value.grants);
          },
        }),
      }),
    }),
  } as unknown as QueryAdapter;
  expect(await persistSuppliersPageGrants(query)).toEqual({
    granted: ['purchase'],
    skipped: [],
  });
  expect(JSON.parse(stored.get('purchase') ?? '[]')).toEqual([suppliersPageGrant]);
  expect(writes).toEqual(['purchase']);
  expect(await persistSuppliersPageGrants(query)).toEqual({
    granted: [],
    skipped: ['purchase'],
  });
  expect(writes, '重跑不写').toHaveLength(1);
  expect(JSON.parse(stored.get('sales') ?? '[]')).toEqual([]);
});
/** 本片：043 只给仓管与车间补 items.view 一个动作，不带价格、也不带写。 */
test('本片: the new seed declares only items.view for warehouse and production', () => {
  expect(itemViewGrantsSeed.name).toBe(
    '202611280043_seed_item_view_for_warehouse_production_grants',
  );
  expect(typeof itemViewGrantsSeed.run).toBe('function');
  expect(ITEM_VIEW_ROLES).toEqual(['warehouse', 'production']);
  for (const role of ITEM_VIEW_ROLES) {
    expect(itemViewGrantsFor(role)).toEqual([{
      resource: { type: 'composite', id: 'items' },
      actions: [{ action: 'view' }],
    }]);
  }
  for (const set of businessPermissionSets) {
    const hasItemView = set.grants.some((grant) =>
      grant.resource.type === 'composite' && grant.resource.id === 'items' &&
      grant.actions.some((entry) => entry.action === 'view'));
    expect(hasItemView, `${set.key} 的 items.view 只该由采购/销售原种子自带`).toBe(
      set.key === 'purchase' || set.key === 'sales',
    );
  }
});

/** R-096 复刻补齐（第二批）：客户详情窄读只由新种子声明且只给销售；重跑不写、角色不存在就跳过。 */
test('R-096 第二批: the customer finance ledger grant is seeded only for sales, idempotently', async () => {
  expect(customerFinanceLedgerSeed.name).toBe('202612010001_seed_customer_finance_ledger_grant');
  expect(typeof customerFinanceLedgerSeed.run).toBe('function');
  expect(CUSTOMER_FINANCE_LEDGER_TARGETS).toEqual(['sales']);
  expect(customerFinanceLedgerGrant).toEqual({
    resource: { type: 'composite', id: 'customers' },
    actions: [{ action: 'financeLedgerView' }],
  });
  // 窄读只授两张单据表的四列：没有经办人、付款方、发票号码、明细与客户。
  expect(customerFinanceLedgerGrant).not.toHaveProperty('actions.0.policy');
  const stored = new Map<string, string>([
    ['sales', JSON.stringify([{ resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'view' }] }])],
  ]);
  const writes: string[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: (value: { grants: string }) => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            writes.push(key);
            stored.set(key, value.grants);
          },
        }),
      }),
    }),
  } as unknown as QueryAdapter;
  expect(await persistCustomerFinanceLedgerGrant(query)).toEqual({ granted: ['sales'], skipped: [] });
  // 已有的授权留在前面、不重排；新的一条追加在后面。
  expect(JSON.parse(stored.get('sales') ?? '[]')).toEqual([
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'view' }] },
    customerFinanceLedgerGrant,
  ]);
  expect(writes).toEqual(['sales']);
  expect(await persistCustomerFinanceLedgerGrant(query)).toEqual({ granted: [], skipped: ['sales'] });
  expect(writes, '重跑不写').toHaveLength(1);
  // 角色不存在（fresh 库里没有这个 key）就跳过，不建角色。
  stored.delete('sales');
  expect(await persistCustomerFinanceLedgerGrant(query)).toEqual({ granted: [], skipped: ['sales'] });
  expect(writes).toHaveLength(1);
});

/** R019-07：模板读授权只给持 items.view 的业务角色，不建角色、不给维护动作。 */
test('R019-07: the label template seed declares only labelTemplates.view on items readers', () => {
  expect(labelTemplateGrantsSeed.name).toBe('202612130003_seed_label_template_grants');
  expect(typeof labelTemplateGrantsSeed.run).toBe('function');
  expect(LABEL_TEMPLATE_ROLES).toEqual([
    'sales', 'purchase', 'warehouse', 'production', 'planning',
    'dept_manager', 'craft', 'quality_manager', 'quality_inspector',
  ]);
  expect(labelTemplateViewGrant).toEqual({
    resource: { type: 'composite', id: 'labelTemplates' },
    actions: [{ action: 'view' }],
  });
  expect(labelTemplatePermissionSets.map((set) => set.key))
    .toEqual([...LABEL_TEMPLATE_ROLES]);
  for (const set of labelTemplatePermissionSets) {
    expect(set.grants).toEqual([labelTemplateViewGrant]);
  }
});

/** R019-07：幂等只看本条授权；别的种子写的授权原样留着，重跑不写，不建角色。 */
test('R019-07: the label template seed fills only its own grant and re-runs write nothing', async () => {
  const stored = new Map<string, string>();
  const writes: string[] = [];
  const otherGrant: PermissionGrant = {
    resource: { type: 'composite', id: 'items' },
    actions: [{ action: 'view' }],
  };
  stored.set('sales', JSON.stringify([otherGrant]));
  stored.set('purchase', JSON.stringify([otherGrant, labelTemplateViewGrant]));
  stored.set('warehouse', JSON.stringify([otherGrant]));
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: (value: { grants: string }) => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            writes.push(key);
            stored.set(key, value.grants);
          },
        }),
      }),
    }),
  } as unknown as QueryAdapter;

  expect(await persistLabelTemplateGrants(query)).toEqual({
    granted: ['sales', 'warehouse'],
    skipped: LABEL_TEMPLATE_ROLES.filter(
      (role) => role !== 'sales' && role !== 'warehouse',
    ),
  });
  // 别的授权留在前面、不重排；新的一条追加在后面。
  expect(JSON.parse(stored.get('sales') ?? '[]')).toEqual([
    otherGrant,
    labelTemplateViewGrant,
  ]);
  expect(writes).toEqual(['sales', 'warehouse']);

  expect(await persistLabelTemplateGrants(query)).toEqual({
    granted: [],
    skipped: [...LABEL_TEMPLATE_ROLES],
  });
  expect(writes, '重跑不写').toHaveLength(2);

  // 角色不存在就跳过，不建角色。
  const absent = new Map<string, string>();
  expect(await persistLabelTemplateGrants({
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = absent.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
  } as unknown as QueryAdapter)).toEqual({
    granted: [],
    skipped: [...LABEL_TEMPLATE_ROLES],
  });
});
