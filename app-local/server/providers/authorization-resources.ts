import type { AppPluginApplication } from '@nocobase/app-server/plugins';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { ServiceProvider } from '@nocobase/service-provider';

import {
  APPROVAL_COLLECTIONS,
  APPROVAL_RECORD_ACCESS,
  APPROVAL_RESOURCE,
} from '../approvals-resources.js';
import {
  CONTACT_RECORD_COLLECTIONS,
  customerContactRecords as customerContactRecordsResource,
} from '../contact-records-resources.js';
import {
  SUPPLIER_QUOTATION_COLLECTIONS,
  supplierQuotations as supplierQuotationsResource,
} from '../supplier-quotation-resources.js';
import {
  SALES_GOAL_COLLECTIONS,
  salesFlowStages as salesFlowStagesResource,
  salesTargets as salesTargetsResource,
} from '../sales-goals-resources.js';
import {
  BIZ_DICT_COLLECTIONS,
  bizDict as bizDictResource,
  bizOptions as bizOptionsResource,
} from '../biz-dict-resources.js';
import {
  DEPARTMENT_COLLECTIONS,
  departments as departmentsResource,
} from '../department-resources.js';
import { DOC_PRINT_RESOURCES } from '../doc-print-resources.js';
import { DOC_FILE_COLLECTIONS } from '../doc-files-resources.js';
import {
  LABEL_TEMPLATE_COLLECTIONS,
  labelTemplates as labelTemplatesResource,
} from '../label-template-resources.js';
import {
  expenses as expenseRecordsResource,
  FINANCE_COLLECTIONS,
  invoiceReceipts as invoiceReceiptsResource,
} from '../finance-resources.js';
import {
  incomeRecords as incomeRecordsResource,
  payableRecons as payableReconsResource,
  RECONCILIATION_COLLECTIONS,
  receivableRecons as receivableReconsResource,
  saleInvoiceRecords as saleInvoiceRecordsResource,
} from '../reconciliation-resources.js';
import { defineDepartmentRecordAccess } from '../department-record-access.js';
import {
  EMPLOYEE_COLLECTIONS,
  employees as employeesResource,
} from '../employees-resources.js';
import { FQC_COLLECTIONS, fqc } from '../fqc-resources.js';
import {
  WECHAT_GROUP_COLLECTIONS,
  fqcWechatGroupChanges as fqcWechatGroupChangesResource,
  fqcWechatGroups as fqcWechatGroupsResource,
} from '../wechat-groups-resources.js';
import {
  INVENTORY_COLLECTIONS,
  inventory as inventoryResource,
} from '../inventory-resources.js';
import {
  PARTNER_COLLECTIONS,
  customers as customersResource,
  suppliers as suppliersResource,
} from '../partner-resources.js';
import { IQC_COLLECTIONS, inspectionOrders as inspectionOrdersResource } from '../iqc-resources.js';
import { ITEM_COLLECTIONS, items as itemsResource } from '../items-resources.js';
import { BOM_COLLECTIONS, boms as bomsResource } from '../bom-resources.js';
import {
  MATERIAL_SHORTAGE_COLLECTIONS,
  materialShortages as materialShortagesResource,
} from '../material-shortage-resources.js';
import { MATERIAL_SHORTAGE_RECORD_ACCESS } from '../material-shortage-record-access.js';
import {
  PROCESS_DOC_COLLECTIONS,
  processDocuments as processDocumentsResource,
} from '../process-docs-resources.js';
import { REPORT_COLLECTIONS, reports as reportsResource } from '../reports-resources.js';
import {
  ORDER_COLLECTIONS,
  purchaseOrders as purchaseOrdersResource,
  salesOrders as salesOrdersResource,
} from '../orders-resources.js';
import {
  QUOTATION_COLLECTIONS,
  quotations as quotationsResource,
} from '../quotation-resources.js';
import {
  QUOTATION_CONFIG_COLLECTIONS,
  quotationConfigs as quotationConfigsResource,
} from '../quotation-config-resources.js';
import {
  ORDER_REVIEW_COLLECTIONS,
  orderReviews as orderReviewsResource,
} from '../order-review-resources.js';
import { SHIFT_COLLECTIONS, shifts as shiftsResource } from '../shift-resources.js';
import { MES_COLLECTIONS, mesSettings as mesSettingsResource } from '../mes-resources.js';
import {
  OUTSOURCING_COLLECTIONS,
  outsourcingOrders as outsourcingOrdersResource,
} from '../outsourcing-resources.js';
import {
  PRODUCTION_COLLECTIONS,
  PRODUCTION_RESOURCES,
} from '../production-resources.js';
import { productionDashboards } from '../production-dashboard-resources.js';
import {
  PRODUCT_UNIT_COLLECTIONS,
  PRODUCT_UNIT_RESOURCES,
} from '../product-units-resources.js';
import {
  PRODUCTION_MATERIAL_COLLECTIONS,
  PRODUCTION_MATERIAL_RESOURCES,
} from '../production-material-resources.js';
import {
  STOCKTAKING_COLLECTIONS,
  stocktakings as stocktakingsResource,
} from '../stocktaking-resources.js';
import {
  TRANSFER_COLLECTIONS,
  transfers as transfersResource,
} from '../transfer-resources.js';
import {
  RETURN_COLLECTIONS,
  purchaseReturns as purchaseReturnsResource,
  salesReturns as salesReturnsResource,
} from '../returns-resources.js';
import {
  PURCHASE_REQUEST_COLLECTIONS,
  purchaseRequests as purchaseRequestsResource,
} from '../purchase-request-resources.js';
import { PURCHASE_REQUEST_RECORD_ACCESS } from '../purchase-request-record-access.js';
import {
  FINANCE_REQUEST_COLLECTIONS,
  financeRequests as financeRequestsResource,
} from '../finance-request-resources.js';
import { FINANCE_REQUEST_RECORD_ACCESS } from '../finance-request-record-access.js';
import {
  OPERATION_LOG_COLLECTIONS,
  operationLogs as operationLogsResource,
} from '../operation-logs-resources.js';
import {
  DOCUMENT_CORRECTION_COLLECTIONS,
  documentCorrections as documentCorrectionsResource,
} from '../document-corrections-resources.js';
import { DOCUMENT_CORRECTION_RECORD_ACCESS } from '../document-correction-record-access.js';
import { departmentServiceToken } from './departments.js';

/**
 * R-013 的启动注册：把 FQC 接进授权模型；R-012 的部门资源、R-011 的员工资源
 * 也在这里登记。R-017 S1 只登记三张审批表，没有业务资源与业务动作（设计把
 * 授权放在端点自己身上，seed 默认不给业务角色审批授权）。
 *
 * 声明在 server/fqc-resources.ts、server/department-resources.ts、
 * server/employees-resources.ts、server/shift-resources.ts、
 * server/approvals-resources.ts 与 server/department-record-access.ts，这里只做注册：
 * FQC、部门、员工、班次、物料、往来单位、审批、库存的表，以及 `fqc`、`departments`、`employees`、
 * `shifts`、`items`、`customers`、`suppliers` 与 `inventory` 业务资源、两把部门范围键、工作区分节。
 * R-019 的物料三张表与 `items` 资源在这里登记；读、建、改默认只给 root，
 * 加片拆出的 `viewPurchasePrice` / `viewSalesPrice` 由 seed 各给一个业务角色。
 * 注册只描述能做什么，不给任何人授权；初始角色由 seed 建。
 */
export default class AuthorizationResourcesProvider extends ServiceProvider<AppPluginApplication> {
  readonly name = 'app.authorization-resources';

  private registered = false;

  override boot(): Promise<void> {
    // 授权插件可以不在：模板允许把它从组合里去掉，那时没有任何东西可注册。
    // 已经注册过就直接返回：`boot()` 可以被调用两次，而 `compositeResources.define`
    // 对同名资源一律抛「already defined」。框架自带的 provider 也都做了这个守卫。
    if (!this.app.container.has(authorizationToken) || this.registered) {
      return Promise.resolve();
    }
    const authz = this.app.container.resolve(authorizationToken);
    for (const collection of [
      ...FQC_COLLECTIONS,
      // R-001 S1：群客户对应表与只追加的变更记录表。
      ...WECHAT_GROUP_COLLECTIONS,
      ...DEPARTMENT_COLLECTIONS,
      ...EMPLOYEE_COLLECTIONS,
      ...APPROVAL_COLLECTIONS,
      ...SHIFT_COLLECTIONS,
      ...PARTNER_COLLECTIONS,
      ...ITEM_COLLECTIONS,
      ...BOM_COLLECTIONS,
      // R-019 波 3 加片二：缺料查询单头、成品行与计算行三张表。
      ...MATERIAL_SHORTAGE_COLLECTIONS,
      // R-067 第一片：工艺文件两表（一行一版本 + 只追加的变更记录）。
      ...PROCESS_DOC_COLLECTIONS,
      ...INVENTORY_COLLECTIONS,
      ...ORDER_COLLECTIONS,
      // R-022 复刻波 1：报价单头与明细两张表。
      ...QUOTATION_COLLECTIONS,
      // R-022 复刻补齐第 7 条：报价参数与报价公式两张表。
      ...QUOTATION_CONFIG_COLLECTIONS,
      ...DOC_FILE_COLLECTIONS,
      ...FINANCE_COLLECTIONS,
      ...RECONCILIATION_COLLECTIONS,
      ...BIZ_DICT_COLLECTIONS,
      ...ORDER_REVIEW_COLLECTIONS,
      ...FINANCE_REQUEST_COLLECTIONS,
      ...STOCKTAKING_COLLECTIONS,
      ...TRANSFER_COLLECTIONS,
      ...RETURN_COLLECTIONS,
      ...PURCHASE_REQUEST_COLLECTIONS,
      // R-079：操作记录表只登记 read；不给任何角色改、删记录的授权入口。
      ...OPERATION_LOG_COLLECTIONS,
      // R-080 一期第二片：更正申请表，动作只有 request / view / review。
      ...DOCUMENT_CORRECTION_COLLECTIONS,
      // R-070：采购检验单头与明细。
      ...IQC_COLLECTIONS,
      // R-023 W3-1：七张基础设置表。
      ...MES_COLLECTIONS,
      // R-094 第一片：整单委外单头与两区明细。
      ...OUTSOURCING_COLLECTIONS,
      // R-023 W3-3/4：内部生产单、工单、工单工序与报工五张表。
      ...PRODUCTION_COLLECTIONS,
      // R-092：单台产品码一张表。
      ...PRODUCT_UNIT_COLLECTIONS,
      // R-020 复刻波 3：领料单与退料单四张表。
      ...PRODUCTION_MATERIAL_COLLECTIONS,
      // R019-07：标签模板一张表；只开放读动作，维护沿用 bizDict.manage。
      ...LABEL_TEMPLATE_COLLECTIONS,
      // R-078：报表定义表只读（四个入口动作各挂同一条窄读）。
      ...REPORT_COLLECTIONS,
      // R-071 第 3 条：客户联系记录表，动作只有 read / create。
      ...CONTACT_RECORD_COLLECTIONS,
      // R-071 条目 10 / R-015：供应商报价表，动作 read / create / update。
      ...SUPPLIER_QUOTATION_COLLECTIONS,
      // R-086 第 8 条：销售目标与流程三张表（进度表只读）。
      ...SALES_GOAL_COLLECTIONS,
    ]) {
      authz.database.collections.add(collection);
    }
    const reference = authz.compositeResources.define(fqc);
    // R-001 S1：群客户对应表与变更记录两个资源；不 ui.place（页面走页面授权）。
    authz.compositeResources.define(fqcWechatGroupsResource);
    authz.compositeResources.define(fqcWechatGroupChangesResource);
    const departmentsReference = authz.compositeResources.define(
      departmentsResource,
    );
    const employeesReference = authz.compositeResources.define(
      employeesResource,
    );
    const shiftsReference = authz.compositeResources.define(shiftsResource);
    const customersReference = authz.compositeResources.define(customersResource);
    const suppliersReference = authz.compositeResources.define(suppliersResource);
    const itemsReference = authz.compositeResources.define(itemsResource);
    // R-019 波 2：BOM 资源只声明，不 ui.place —— 本片没有页面。
    authz.compositeResources.define(bomsResource);
    // R-019 波 3 加片二：缺料资源只声明，不 ui.place —— 本片没有页面。
    authz.compositeResources.define(materialShortagesResource);
    // R-067 第一片：工艺文件三个动作只声明，不做 ui.place —— 本片不做页面。
    authz.compositeResources.define(processDocumentsResource);
    // R-020：库存资源只声明，不 ui.place —— 本片没有页面，也不改角色编辑器目录。
    authz.compositeResources.define(inventoryResource);
    // R-021/R-022：采购与销售订单各一份资源，同样不做页面目录。
    authz.compositeResources.define(purchaseOrdersResource);
    authz.compositeResources.define(salesOrdersResource);
    // R-022 复刻波 1：报价单资源六个动作，只声明、不做页面目录。
    authz.compositeResources.define(quotationsResource);
    // R-022 复刻补齐第 7 条：报价参数与公式三个动作，只声明、不做页面目录。
    authz.compositeResources.define(quotationConfigsResource);
    // R-072：字典与两个收窄的选项资源只声明，不做 ui.place —— 本片没有页面。
    authz.compositeResources.define(bizDictResource);
    authz.compositeResources.define(bizOptionsResource);
    authz.compositeResources.define(expenseRecordsResource);
    authz.compositeResources.define(invoiceReceiptsResource);
    // R-065 复刻波 2：四份财务单据资源只声明、不 ui.place，授权只给 finance 与 root。
    authz.compositeResources.define(incomeRecordsResource);
    authz.compositeResources.define(saleInvoiceRecordsResource);
    authz.compositeResources.define(receivableReconsResource);
    authz.compositeResources.define(payableReconsResource);
    // R-017 M3：审批的业务动作与两把「仅本人」范围键。资源 id 用单数 approval，
    // 与 S1 守门测试里「不注册 approvals composite」不冲突；三张表仍是裸数据库资源。
    authz.compositeResources.define(APPROVAL_RESOURCE);
    // R-064：评审资源只声明，不做 ui.place —— 本片没有页面；销售订单的 ledgerView
    // 动作已在 orders-resources.ts 的销售资源上追加。
    authz.compositeResources.define(orderReviewsResource);
    // R-020 波 1：盘点与调拨只声明资源与动作，不做页面目录（页面随波 2）。
    authz.compositeResources.define(stocktakingsResource);
    authz.compositeResources.define(transfersResource);
    // R-020 波 2：退货单资源只声明动作，不做页面目录。
    authz.compositeResources.define(purchaseReturnsResource);
    authz.compositeResources.define(salesReturnsResource);
    // R-021 波 1 加片：请购单资源只声明、不 ui.place；staff 通过「仅本人」范围键收窄。
    authz.compositeResources.define(purchaseRequestsResource);
    // R-066：请款单资源只声明、不 ui.place；staff 通过「仅本人」范围键收窄。
    authz.compositeResources.define(financeRequestsResource);
    // R-079：全局查询的新窄动作，默认只有管理员；资源正常放在角色编辑器里，
    // 管理员可以在后续按用户裁决把 query 授给别的角色（本片不给）。
    const operationLogsReference = authz.compositeResources.define(operationLogsResource);
    // R-080 一期第二片：更正申请三个动作，view 通过「仅本人」记录范围收窄。
    authz.compositeResources.define(documentCorrectionsResource);
    // R-070 IQC：只声明资源与六个动作，不做 ui.place（本片没有页面）。
    authz.compositeResources.define(inspectionOrdersResource);
    // R-023 W3-1：mesSettings 只有 view / maintain / priceView 三个动作，不做 ui.place。
    authz.compositeResources.define(mesSettingsResource);
    // R-094 第一片：委外单六个动作（含 feeView 窄读），不做 ui.place（页面另片）。
    authz.compositeResources.define(outsourcingOrdersResource);
    // R-023 W3-3/4：内部生产单、工单、报工三份资源只声明动作，不做 ui.place。
    for (const resource of PRODUCTION_RESOURCES) authz.compositeResources.define(resource);
    // R-092：单台码四个动作只声明、不做 ui.place（本片没有页面）。
    for (const resource of PRODUCT_UNIT_RESOURCES) authz.compositeResources.define(resource);
    // R-020 复刻波 3：领料与退料两份资源只声明动作，不做 ui.place（本片没有页面）。
    for (const resource of PRODUCTION_MATERIAL_RESOURCES) authz.compositeResources.define(resource);
    // R-076：三类打印单据各两个动作（print / printPrice）；表沿用 inventory 已登记的
    // stockDocs / stockDocLines，不重复登记，也不做页面目录（打印视图按 docType 自检动作）。
    for (const resource of DOC_PRINT_RESOURCES) authz.compositeResources.define(resource);
    // R-078：报表只声明四个入口动作，不做 ui.place；每张报表再按自己的 baseActions 二次判定。
    authz.compositeResources.define(reportsResource);
    // R-091：看板只有一个只读动作，不做 ui.place —— 本片没有页面。
    authz.compositeResources.define(productionDashboards);
    // R-071 第 3 条：客户联系记录只声明 view / create，不做 ui.place（页面走页面授权）。
    authz.compositeResources.define(customerContactRecordsResource);
    // R-071 条目 10 / R-015：供应商报价四个动作只声明，不做 ui.place（页面走页面授权）。
    authz.compositeResources.define(supplierQuotationsResource);
    // R-086 第 8 条：销售目标与流程各三个动作只声明，不做 ui.place（页面走页面授权）。
    authz.compositeResources.define(salesFlowStagesResource);
    authz.compositeResources.define(salesTargetsResource);
    // R019-07：标签模板只声明 view，不做 ui.place；维护沿用 bizDict.manage。
    authz.compositeResources.define(labelTemplatesResource);
    const departmentService = this.app.container.resolve(
      departmentServiceToken,
    );
    for (const access of defineDepartmentRecordAccess(departmentService)) {
      authz.recordAccess.define(access);
    }
    for (const access of APPROVAL_RECORD_ACCESS) {
      authz.recordAccess.define(access);
    }
    for (const access of PURCHASE_REQUEST_RECORD_ACCESS) {
      authz.recordAccess.define(access);
    }
    for (const access of MATERIAL_SHORTAGE_RECORD_ACCESS) {
      authz.recordAccess.define(access);
    }
    for (const access of FINANCE_REQUEST_RECORD_ACCESS) {
      authz.recordAccess.define(access);
    }
    for (const access of DOCUMENT_CORRECTION_RECORD_ACCESS) {
      authz.recordAccess.define(access);
    }
    authz.ui.sections.add({
      name: 'quality',
      title: { key: 'authorization.sections.quality', ns: 'app-local' },
      parent: 'business',
    });
    authz.ui.sections.add({
      name: 'organization',
      title: { key: 'authorization.sections.organization', ns: 'app-local' },
      parent: 'business',
    });
    authz.ui.sections.add({
      name: 'materials',
      title: { key: 'authorization.sections.materials', ns: 'app-local' },
      parent: 'business',
    });
    authz.ui.sections.add({
      name: 'audit',
      title: { key: 'authorization.sections.audit', ns: 'app-local' },
      parent: 'business',
    });
    authz.ui.place(reference, { section: 'quality' });
    authz.ui.place(departmentsReference, { section: 'organization' });
    authz.ui.place(employeesReference, { section: 'organization' });
    authz.ui.place(shiftsReference, { section: 'organization' });
    authz.ui.place(customersReference, { section: 'organization' });
    authz.ui.place(suppliersReference, { section: 'organization' });
    authz.ui.place(itemsReference, { section: 'materials' });
    authz.ui.place(operationLogsReference, { section: 'audit' });
    this.registered = true;
    return Promise.resolve();
  }
}
