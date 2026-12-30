import type { Application } from '@nocobase/app-server/application';
import type { AppRouteContribution } from '@nocobase/app-server/router';

import { apiRoutes as approvalRoutes } from './approvals.js';
import { apiRoutes as applicationApiKeyRoutes } from './application-api-keys.js';
import { apiRoutes as bizDictRoutes } from './biz-dict.js';
import { apiRoutes as codeAvailabilityRoutes } from './code-availability.js';
import { apiRoutes as docFileRoutes } from './doc-files.js';
import { apiRoutes as docPrintRoutes } from './doc-print.js';
import { apiRoutes as labelTemplateRoutes } from './label-templates.js';
import { apiRoutes as financeRoutes } from './finance.js';
import { apiRoutes as homeRoutes } from './home.js';
import { apiRoutes as reconciliationRoutes } from './reconciliation.js';
import { apiRoutes as reportRoutes } from './reports.js';
import { apiRoutes as settingsRoutes } from './settings.js';
import { apiRoutes as productionDashboardRoutes } from './production-dashboard.js';
import { apiRoutes as qualityRoutes } from './quality.js';
import { apiRoutes as departmentRoutes } from './departments.js';
import { apiRoutes as employeeRoutes } from './employees.js';
import { apiRoutes as contactRecordRoutes } from './contact-records.js';
import { apiRoutes as customerRoutes } from './customers.js';
import { apiRoutes as supplierRoutes } from './suppliers.js';
import { apiRoutes as supplierQuotationRoutes } from './supplier-quotations.js';
import { apiRoutes as shiftRoutes } from './shifts.js';
import { apiRoutes as inventoryRoutes } from './inventory.js';
import { apiRoutes as stockReportRoutes } from './stock-reports.js';
import { apiRoutes as purchaseOrderRoutes } from './purchase-orders.js';
import { apiRoutes as purchaseRequestRoutes } from './purchase-requests.js';
import { apiRoutes as financeRequestRoutes } from './finance-requests.js';
import { apiRoutes as orderReviewRoutes } from './order-reviews.js';
import { apiRoutes as salesOrderRoutes } from './sales-orders.js';
import { apiRoutes as quotationRoutes } from './quotations.js';
import { apiRoutes as quotationConfigRoutes } from './quotation-configs.js';
import { apiRoutes as salesGoalRoutes } from './sales-goals.js';
import { apiRoutes as itemRoutes } from './items.js';
import { apiRoutes as bomRoutes } from './boms.js';
import { apiRoutes as materialShortageRoutes } from './material-shortages.js';
import { apiRoutes as processDocumentRoutes } from './process-documents.js';
import { apiRoutes as iqcRoutes } from './iqc.js';
import { apiRoutes as mesSettingsRoutes } from './mes-settings.js';
import { apiRoutes as workOrderRoutes } from './work-orders.js';
import { apiRoutes as workReportRoutes } from './work-reports.js';
import { apiRoutes as productUnitRoutes } from './product-units.js';
import { apiRoutes as productionMaterialRoutes } from './production-materials.js';
import { apiRoutes as stocktakingRoutes } from './stocktaking.js';
import { apiRoutes as transferRoutes } from './transfer.js';
import { apiRoutes as returnsRoutes } from './returns.js';
import { apiRoutes as outsourcingRoutes } from './outsourcing.js';
import { apiRoutes as unitRoutes } from './units.js';
import { apiRoutes as itemCategoryRoutes } from './item-categories.js';
import { apiRoutes as importRoutes } from './import-tool.js';
import { apiRoutes as operationLogRoutes } from './operation-logs.js';
import { apiRoutes as documentCorrectionRoutes } from './document-corrections.js';
import { apiRoutes as wechatGroupRoutes } from './wechat-groups.js';

const routes: readonly AppRouteContribution<Application>[] = [
  // R-017 M3：静态段（mine / tasks / :id/candidates）要在 /approvals/:id 之前。
  approvalRoutes,
  bizDictRoutes,
  // RS-SET-025 / 026：全局设置端点，静态段，无动态路径冲突。
  settingsRoutes,
  // 编码查重是只读端点，路径是静态段，不与任何 `/:id` 冲突。
  codeAvailabilityRoutes,
  docFileRoutes,
  // R-065：先于订单路由注册，避免 /purchase-orders/payable 被 /:id 抢先匹配。
  financeRoutes,
  // R-065 复刻波 2：同样先于订单路由，避免 /sales-orders/receivable 被 /:id 抢先匹配。
  reconciliationRoutes,
  // R-078：报表端点；/reports/favorites 与 /reports/export-traces 是静态段，先登记。
  reportRoutes,
  qualityRoutes,
  departmentRoutes,
  employeeRoutes,
  // R-071 第 3 条：联系记录端点；/customers/follow-ups 必须在 customers 的 /:id 之前。
  contactRecordRoutes,
  // R-096 第二片：CRM 与供应商管理两组新端点。
  customerRoutes,
  supplierRoutes,
  // R-071 条目 10 / R-015：供应商报价五条端点；路径独立，不与 suppliers 冲突。
  supplierQuotationRoutes,
  shiftRoutes,
  inventoryRoutes,
  stockReportRoutes,
  stocktakingRoutes,
  transferRoutes,
  // R-020 波 2：退货单的静态段（source-options / finance-options）由 Hono 区分。
  returnsRoutes,
  // R-094 第一片：委外单六条端点；/:id/complete 与 /:id/void 是子段。
  outsourcingRoutes,
  docPrintRoutes,
  // R019-07：标签模板六条端点；路径独立，不与 items / doc-print 冲突。
  labelTemplateRoutes,
  purchaseOrderRoutes,
  // R-021 波 1 加片：请购单自己的路由，静态段在 /purchase-requests/:id 之前由 Hono 区分。
  purchaseRequestRoutes,
  // R-066：请款单与报销单自己的路由，静态段在 /finance-requests/:id 之前由 Hono 区分。
  financeRequestRoutes,
  // R-064：/sales-orders/ledger 必须先于 /sales-orders/:id 注册，否则会被当成订单 id。
  orderReviewRoutes,
  salesOrderRoutes,
  // R-022 复刻波 1：报价单七条端点；路径不与订单冲突。
  quotationRoutes,
  // R-022 复刻补齐第 7 条：报价参数与公式的七条端点；路径不与报价单冲突。
  quotationConfigRoutes,
  // R-086 第 8 条：销售流程与员工目标七条端点；progress 是静态段。
  salesGoalRoutes,
  itemRoutes,
  bomRoutes,
  // R-019 波 3 加片二：缺料查询六条端点；静态段由 Hono 先于 /:id 区分。
  materialShortageRoutes,
  // R-067：工艺文件五条端点，路径不与物料 / BOM 冲突。
  processDocumentRoutes,
  // R-070：/inspections/receivable-options 是静态段，Hono 会先于 /inspections/:id 匹配。
  iqcRoutes,
  // R-023 W3-1：五组设置端点 + 工价，路径不与现有模块冲突。
  mesSettingsRoutes,
  // R-020 复刻波 3：/work-orders/receivable-options 是静态段，必须先于工单的 /work-orders/:id 注册。
  productionMaterialRoutes,
  // R-023 W3-3/4：内部生产单、工单与报工端点，静态段由 Hono 先于 /:id 匹配。
  workOrderRoutes,
  workReportRoutes,
  // R-092：单台码端点；/product-units/lookup 是静态段，Hono 先于 /:code/trace 匹配。
  productUnitRoutes,
  // R-091：两个只读看板端点，路径不与生产模块冲突。
  productionDashboardRoutes,
  unitRoutes,
  itemCategoryRoutes,
  // R-068：/imports/:kind/* 是工程工具，放在业务路由之后；没有删除端点。
  importRoutes,
  // R-086 复刻补齐：/home/finance-stats 是首页统计的只读端点，路径不与任何 /:id 冲突。
  homeRoutes,
  operationLogRoutes,
  // R-080 一期第二片：更正申请四条端点；路径不与其它模块冲突。
  documentCorrectionRoutes,
  // R-001 S1：群客户对应表的增改查与变更记录；路径独立，不与质量反馈冲突。
  wechatGroupRoutes,
  applicationApiKeyRoutes,
];

export default routes;
