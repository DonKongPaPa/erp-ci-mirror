import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-079 的授权声明（只声明，不查库、不赋权）。
 *
 * 全局查询只有新窄动作 `operationLogs.query`；默认只给管理员，业务角色一律不给，
 * 由此不提供任何改、删记录的入口。`operationLogs` 表只登记 `read` 一个动作，
 * 没有 create / update / delete —— 角色编辑器里选不出「改操作记录」。
 *
 * service 内部作业自己追加记录，不经过这些授权（见 recordOperation）。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

/** 只回 OperationLog 里列出的键；没有邮箱、手机、部门、工号、IP、设备。 */
const operationLogRead = defineDatabasePermission((permission) =>
  permission.collection('operationLogs').title(title('authorization.operationLogs.tables.logs')).read([
    'id', 'at', 'actorId', 'actorName', 'docType', 'docId', 'docNo',
    'action', 'changeSummary', 'reason', 'requestId',
  ]),
);

export const OPERATION_LOG_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  {
    name: 'operationLogs',
    title: title('authorization.operationLogs.tables.logs'),
    // 只有 read：不给业务角色任何改、删记录的授权入口。
    actions: ['read'],
  },
];

export const operationLogs = defineCompositeResource('operationLogs', (resource) =>
  resource
    .title(title('authorization.operationLogs.title'))
    .action('query', (action) =>
      action
        .title(title('authorization.operationLogs.actions.query'))
        .grant('operationLogs', operationLogRead),
    ),
);

/**
 * 单据详情「操作记录」页签的 docType → 判定依据。
 *
 * 每个 docType 用它自己的读动作先授权，再用同一个决策里的数据库范围
 * （`decision.conditions.database[collection]`）判这张单在不在范围内；范围外的单与
 * 不存在的单一律回同一个 404，形状与该单据自己的详情端点一致。
 *
 * 底座只登记需要验证的几种单据；接入批次给更多单据补行，不改判定机制。
 */
export interface OperationLogDocType {
  readonly docType: string;
  readonly resource: string;
  readonly action: string;
  readonly collection: string;
  /** 详情端点用的物理表名；无记录范围的单据直接按 id 查这一张表。 */
  readonly table: string;
  /** 该单据详情是否绑授权决策里的记录范围（有「仅本人」等范围键时为 true）。 */
  readonly useRecordAccess: boolean;
  readonly notFoundReason: string;
  /**
   * 价格 / 金额字段的裁剪动作：持有这里全部动作的会话才回改前改后值；
   * 缺任意一个只回 `{ field, changed: true }`。空数组表示这类单据没有价格动作，一律裁。
   */
  readonly priceResource?: string;
  readonly priceActions: readonly string[];
  /**
   * 两种单据不能套单一 view 形状：审批是申请人 ∪ 各轮审批人，往来单位按记录的
   * 客户 / 供应商类别选查看动作。判定统一在 operation-log-read-access.ts 里做。
   */
  readonly readMapping?: 'approval' | 'partners';
  /**
   * 迁移前的旧操作记录仍是 `doc_type='partners'`，新档案详情要把同 id 的旧行一起读。
   * 只在读取时合并，不迁数据、不改旧行；授权仍按新档案自己的 view。
   */
  readonly legacyDocType?: string;
  /** 一个 docType 横跨多张物理表时，逐张查存在性（如 fqc 的反馈/初筛/工单）。 */
  readonly tables?: readonly string[];
}

export const OPERATION_LOG_DOC_TYPES: Readonly<Record<string, OperationLogDocType>> = {
  purchaseOrders: {
    docType: 'purchaseOrders',
    resource: 'purchaseOrders',
    action: 'view',
    collection: 'purchaseOrders',
    table: 'purchase_orders',
    useRecordAccess: false,
    notFoundReason: 'ORDER_NOT_FOUND',
    priceResource: 'purchaseOrders',
    priceActions: ['viewPrice'],
  },
  salesOrders: {
    docType: 'salesOrders',
    resource: 'salesOrders',
    action: 'view',
    collection: 'salesOrders',
    table: 'sales_orders',
    useRecordAccess: false,
    notFoundReason: 'ORDER_NOT_FOUND',
    priceResource: 'salesOrders',
    priceActions: ['viewPrice'],
  },
  purchaseRequests: {
    docType: 'purchaseRequests',
    resource: 'purchaseRequests',
    action: 'view',
    collection: 'purchaseRequests',
    table: 'purchase_requests',
    useRecordAccess: true,
    notFoundReason: 'PURCHASE_REQUEST_NOT_FOUND',
    // 请购单没有单独的价格动作，价格 / 金额一律只回「改过」。
    priceActions: [],
  },
  items: {
    docType: 'items',
    resource: 'items',
    action: 'view',
    collection: 'items',
    table: 'items',
    useRecordAccess: false,
    notFoundReason: 'ITEM_NOT_FOUND',
    priceResource: 'items',
    priceActions: ['viewPurchasePrice', 'viewSalesPrice'],
  },
  // R019-07：标签模板的写端点记 labelTemplate；读详情按 labelTemplates.view。
  labelTemplate: {
    docType: 'labelTemplate',
    resource: 'labelTemplates',
    action: 'view',
    collection: 'labelTemplates',
    table: 'label_templates',
    useRecordAccess: false,
    notFoundReason: 'LABEL_TEMPLATE_NOT_FOUND',
    priceActions: [],
  },

  // 以下各行按各单据自己的详情端点填写：资源 / 动作来自端点的 authorize，
  // 集合 / 表 / 404 规则码来自端点的 reader 与规则表；没有单独价格动作的一律裁金额。
  inspectionOrders: {
    docType: 'inspectionOrders',
    resource: 'inspectionOrders',
    action: 'view',
    collection: 'inspectionOrders',
    table: 'inspection_orders',
    useRecordAccess: false,
    notFoundReason: 'IQC_NOT_FOUND',
    priceActions: [],
  },
  expenses: {
    docType: 'expenses',
    resource: 'expenses',
    action: 'view',
    collection: 'expenseRecords',
    table: 'expense_records',
    useRecordAccess: false,
    notFoundReason: 'FINANCE_NOT_FOUND',
    priceActions: [],
  },
  invoiceReceipts: {
    docType: 'invoiceReceipts',
    resource: 'invoiceReceipts',
    action: 'view',
    collection: 'invoiceReceiptRecords',
    table: 'invoice_receipt_records',
    useRecordAccess: false,
    notFoundReason: 'FINANCE_NOT_FOUND',
    priceActions: [],
  },
  incomeRecords: {
    docType: 'incomeRecords',
    resource: 'incomeRecords',
    action: 'view',
    collection: 'incomeRecords',
    table: 'income_records',
    useRecordAccess: false,
    notFoundReason: 'FINANCE_NOT_FOUND',
    priceActions: [],
  },
  saleInvoiceRecords: {
    docType: 'saleInvoiceRecords',
    resource: 'saleInvoiceRecords',
    action: 'view',
    collection: 'saleInvoiceRecords',
    table: 'sale_invoice_records',
    useRecordAccess: false,
    notFoundReason: 'FINANCE_NOT_FOUND',
    priceActions: [],
  },
  receivableRecons: {
    docType: 'receivableRecons',
    resource: 'receivableRecons',
    action: 'view',
    collection: 'receivableRecons',
    table: 'receivable_recons',
    useRecordAccess: false,
    notFoundReason: 'RECON_NOT_FOUND',
    priceActions: [],
  },
  payableRecons: {
    docType: 'payableRecons',
    resource: 'payableRecons',
    action: 'view',
    collection: 'payableRecons',
    table: 'payable_recons',
    useRecordAccess: false,
    notFoundReason: 'RECON_NOT_FOUND',
    priceActions: [],
  },
  financeRequests: {
    docType: 'financeRequests',
    resource: 'financeRequests',
    action: 'view',
    collection: 'financeRequestDocs',
    table: 'finance_request_docs',
    useRecordAccess: true,
    notFoundReason: 'FINANCE_REQUEST_NOT_FOUND',
    priceActions: [],
  },
  // 库存单据的详情端点按 stockView 授权，金额按单独的 stockPriceView 裁。
  stockDocs: {
    docType: 'stockDocs',
    resource: 'inventory',
    action: 'stockView',
    collection: 'stockDocs',
    table: 'stock_docs',
    useRecordAccess: false,
    notFoundReason: 'STOCK_DOC_NOT_FOUND',
    priceResource: 'inventory',
    priceActions: ['stockPriceView'],
  },
  stocktakings: {
    docType: 'stocktakings',
    resource: 'stocktakings',
    action: 'view',
    collection: 'stocktakingDocs',
    table: 'stocktaking_docs',
    useRecordAccess: false,
    notFoundReason: 'STOCKTAKE_NOT_FOUND',
    priceActions: [],
  },
  transfers: {
    docType: 'transfers',
    resource: 'transfers',
    action: 'view',
    collection: 'transferDocs',
    table: 'transfer_docs',
    useRecordAccess: false,
    notFoundReason: 'TRANSFER_NOT_FOUND',
    priceActions: [],
  },
  purchaseReturns: {
    docType: 'purchaseReturns',
    resource: 'purchaseReturns',
    action: 'view',
    collection: 'returnDocs',
    table: 'return_docs',
    useRecordAccess: false,
    notFoundReason: 'RETURN_NOT_FOUND',
    priceActions: [],
  },
  salesReturns: {
    docType: 'salesReturns',
    resource: 'salesReturns',
    action: 'view',
    collection: 'returnDocs',
    table: 'return_docs',
    useRecordAccess: false,
    notFoundReason: 'RETURN_NOT_FOUND',
    priceActions: [],
  },
  productionIssues: {
    docType: 'productionIssues',
    resource: 'productionIssues',
    action: 'view',
    collection: 'productionIssueDocs',
    table: 'production_issue_docs',
    useRecordAccess: false,
    notFoundReason: 'ISSUE_NOT_FOUND',
    priceActions: [],
  },
  materialReturns: {
    docType: 'materialReturns',
    resource: 'materialReturns',
    action: 'view',
    collection: 'materialReturnDocs',
    table: 'material_return_docs',
    useRecordAccess: false,
    notFoundReason: 'ISSUE_NOT_FOUND',
    priceActions: [],
  },
  // 订单类：报价单没有单独的价格动作（价格本就对客户公开）；评审与内部生产单也没有。
  quotations: {
    docType: 'quotations',
    resource: 'quotations',
    action: 'view',
    collection: 'quotations',
    table: 'quotations',
    useRecordAccess: false,
    notFoundReason: 'QUOTATION_NOT_FOUND',
    priceActions: [],
  },
  // R-071 条目 10 / R-015：供应商报价的读取登记——操作记录详情按 suppliers 的 view
  // 之外单独走报价自己的读动作；价格沿用销售报价口径只回「改过」（宁可少报）。
  supplierQuotations: {
    docType: 'supplierQuotations',
    resource: 'supplierQuotations',
    action: 'view',
    collection: 'supplierQuotations',
    table: 'supplier_quotations',
    useRecordAccess: false,
    notFoundReason: 'QUOTATION_NOT_FOUND',
    priceActions: [],
  },
  orderReviews: {
    docType: 'orderReviews',
    resource: 'orderReviews',
    action: 'view',
    collection: 'orderReviews',
    table: 'order_reviews',
    useRecordAccess: false,
    notFoundReason: 'REVIEW_NOT_FOUND',
    priceActions: [],
  },
  internalProductionOrders: {
    docType: 'internalProductionOrders',
    resource: 'internalProductionOrders',
    action: 'view',
    collection: 'internalProductionOrders',
    table: 'internal_production_orders',
    useRecordAccess: false,
    notFoundReason: 'WO_NOT_FOUND',
    priceActions: [],
  },

  // 主数据批（第二批）：BOM 按 boms.view；物料分类沿用 items.view，
  // 但按各自的详情端点查自己的表、回自己的 404 规则码；两类都没有单独的价格动作。
  // 计量单位 units 详情按 code 查、表主键就是 code 没有 id 列，读取端点按 docId=id 直查的形状装不下，不登。
  boms: {
    docType: 'boms',
    resource: 'boms',
    action: 'view',
    collection: 'boms',
    table: 'boms',
    useRecordAccess: false,
    notFoundReason: 'BOM_NOT_FOUND',
    priceActions: [],
  },
  itemCategories: {
    docType: 'itemCategories',
    resource: 'items',
    action: 'view',
    collection: 'itemCategories',
    table: 'item_categories',
    useRecordAccess: false,
    notFoundReason: 'CATEGORY_NOT_FOUND',
    priceActions: [],
  },

  // 生产单据批（第二批）：工单、报工按各自 view；委外单的加工费由 feeView 窄读裁；
  // 缺料查询单头带「仅本人」范围，按决策里的范围绑仓储，规则码与详情端点一致。
  workOrders: {
    docType: 'workOrders',
    resource: 'workOrders',
    action: 'view',
    collection: 'workOrders',
    table: 'work_orders',
    useRecordAccess: false,
    notFoundReason: 'WO_NOT_FOUND',
    priceActions: [],
  },
  workReports: {
    docType: 'workReports',
    resource: 'workReports',
    action: 'view',
    collection: 'workReports',
    table: 'work_reports',
    useRecordAccess: false,
    notFoundReason: 'REPORT_NOT_FOUND',
    priceActions: [],
  },
  outsourcingOrders: {
    docType: 'outsourcingOrders',
    resource: 'outsourcingOrders',
    action: 'view',
    collection: 'outsourcingOrders',
    table: 'outsourcing_orders',
    useRecordAccess: false,
    notFoundReason: 'OUTSOURCE_NOT_FOUND',
    priceResource: 'outsourcingOrders',
    priceActions: ['feeView'],
  },
  materialShortages: {
    docType: 'materialShortages',
    resource: 'materialShortages',
    action: 'view',
    collection: 'materialShortageQueries',
    table: 'material_shortage_queries',
    useRecordAccess: true,
    notFoundReason: 'SHORTAGE_NOT_FOUND',
    priceActions: [],
  },

  // ---- 读取侧收口（R-079）：按各单据详情端点自己的读动作登记 ----
  // 人事五类：岗位与职级没有独立 composite，归 employees.view。
  employees: {
    docType: 'employees', resource: 'employees', action: 'view',
    collection: 'employees', table: 'employees', useRecordAccess: false,
    notFoundReason: 'EMPLOYEE_NOT_FOUND', priceActions: [],
  },
  departments: {
    docType: 'departments', resource: 'departments', action: 'view',
    collection: 'departments', table: 'departments', useRecordAccess: false,
    notFoundReason: 'DEPARTMENT_NOT_FOUND', priceActions: [],
  },
  shifts: {
    docType: 'shifts', resource: 'shifts', action: 'view',
    collection: 'shifts', table: 'shifts', useRecordAccess: false,
    notFoundReason: 'SHIFT_NOT_FOUND', priceActions: [],
  },
  positions: {
    docType: 'positions', resource: 'employees', action: 'view',
    collection: 'positions', table: 'positions', useRecordAccess: false,
    notFoundReason: 'EMPLOYEE_NOT_FOUND', priceActions: [],
  },
  jobGrades: {
    docType: 'jobGrades', resource: 'employees', action: 'view',
    collection: 'jobGrades', table: 'job_grades', useRecordAccess: false,
    notFoundReason: 'EMPLOYEE_NOT_FOUND', priceActions: [],
  },
  // 质量工单横跨反馈/初筛/工单/路由规则四张表，逐张查存在性。
  fqc: {
    docType: 'fqc', resource: 'fqc', action: 'view',
    collection: 'fqcMessages', table: 'fqc_messages', useRecordAccess: false,
    tables: ['fqc_messages', 'fqc_screenings', 'fqc_tickets', 'fqc_routing_rules'],
    notFoundReason: 'FEEDBACK_NOT_FOUND', priceActions: [],
  },
  bizDict: {
    docType: 'bizDict', resource: 'bizDict', action: 'view',
    collection: 'bizDictEntries', table: 'biz_dict_entries', useRecordAccess: false,
    notFoundReason: 'BIZ_DICT_NOT_FOUND', priceActions: [],
  },
  // R-022 复刻补齐第 7 条：报价参数与公式的写记录按 quotationConfigs.view 判读。
  quotationParams: {
    docType: 'quotationParams', resource: 'quotationConfigs', action: 'view',
    collection: 'quotationParams', table: 'quotation_params', useRecordAccess: false,
    notFoundReason: 'QUOTATION_PARAM_NOT_FOUND', priceActions: [],
  },
  quotationFormulas: {
    docType: 'quotationFormulas', resource: 'quotationConfigs', action: 'view',
    collection: 'quotationFormulas', table: 'quotation_formulas', useRecordAccess: false,
    notFoundReason: 'QUOTATION_FORMULA_NOT_FOUND', priceActions: [],
  },
  processDocuments: {
    docType: 'processDocuments', resource: 'processDocuments', action: 'view',
    collection: 'processDocuments', table: 'process_documents', useRecordAccess: false,
    notFoundReason: 'PROCESS_DOC_NOT_FOUND', priceActions: [],
  },
  productUnits: {
    docType: 'productUnits', resource: 'productUnits', action: 'view',
    collection: 'productUnits', table: 'product_units', useRecordAccess: false,
    notFoundReason: 'PRODUCT_UNIT_NOT_FOUND', priceActions: [],
  },
  reports: {
    docType: 'reports', resource: 'reports', action: 'view',
    collection: 'reportDefinitions', table: 'report_definitions', useRecordAccess: false,
    notFoundReason: 'REPORT_NOT_FOUND', priceActions: [],
  },
  // 设置详情按 mesSettings.view；docId 落在多张 MES 基础表的任意一张上。
  mesSettings: {
    docType: 'mesSettings', resource: 'mesSettings', action: 'view',
    collection: 'workCenters', table: 'work_centers', useRecordAccess: false,
    tables: ['work_centers', 'operations', 'process_routes', 'process_route_steps', 'defect_items', 'operation_prices', 'work_time_settings'],
    notFoundReason: 'MES_NOT_FOUND', priceActions: [],
  },
  // 下面七类写在既有 composite 的 view 之下，按其详情端点所用读动作登记，
  // 否则守门断言「有写登记 ⇒ 有读登记或带理由豁免」过不去。
  warehouses: {
    docType: 'warehouses', resource: 'inventory', action: 'warehouseView',
    collection: 'warehouses', table: 'warehouses', useRecordAccess: false,
    notFoundReason: 'WAREHOUSE_NOT_FOUND', priceActions: [],
  },
  workCenters: {
    docType: 'workCenters', resource: 'mesSettings', action: 'view',
    collection: 'workCenters', table: 'work_centers', useRecordAccess: false,
    notFoundReason: 'MES_NOT_FOUND', priceActions: [],
  },
  operations: {
    docType: 'operations', resource: 'mesSettings', action: 'view',
    collection: 'operations', table: 'operations', useRecordAccess: false,
    notFoundReason: 'MES_NOT_FOUND', priceActions: [],
  },
  processRoutes: {
    docType: 'processRoutes', resource: 'mesSettings', action: 'view',
    collection: 'processRoutes', table: 'process_routes', useRecordAccess: false,
    notFoundReason: 'MES_NOT_FOUND', priceActions: [],
  },
  processRouteSteps: {
    docType: 'processRouteSteps', resource: 'mesSettings', action: 'view',
    collection: 'processRouteSteps', table: 'process_route_steps', useRecordAccess: false,
    notFoundReason: 'MES_NOT_FOUND', priceActions: [],
  },
  defectItems: {
    docType: 'defectItems', resource: 'mesSettings', action: 'view',
    collection: 'defectItems', table: 'defect_items', useRecordAccess: false,
    notFoundReason: 'MES_NOT_FOUND', priceActions: [],
  },
  workTimeSetting: {
    docType: 'workTimeSetting', resource: 'mesSettings', action: 'view',
    collection: 'workTimeSettings', table: 'work_time_settings', useRecordAccess: false,
    notFoundReason: 'MES_NOT_FOUND', priceActions: [],
  },
  operationPrices: {
    docType: 'operationPrices', resource: 'mesSettings', action: 'priceView',
    collection: 'operationPrices', table: 'operation_prices', useRecordAccess: false,
    notFoundReason: 'MES_NOT_FOUND', priceActions: [],
  },
  // 两处专门映射：这里只是登记，真正的「谁可以读」在 operation-log-read-access.ts。
  approval: {
    docType: 'approval', resource: 'approval', action: 'submit',
    collection: 'approvals', table: 'approvals', useRecordAccess: false,
    notFoundReason: 'OPLOG_NOT_FOUND', priceActions: [], readMapping: 'approval',
  },
  partners: {
    docType: 'partners', resource: 'customers', action: 'view',
    collection: 'partners', table: 'partners', useRecordAccess: false,
    notFoundReason: 'OPLOG_NOT_FOUND', priceActions: [], readMapping: 'partners',
  },
  // R-096 第二片：新端点按各自档案的 view 授权与自己的表判存在性；
  // 客户与供应商可能是同一个 id（两张表各一行），各查各的表，不按另一侧的类别分支。
  customers: {
    docType: 'customers', resource: 'customers', action: 'view',
    collection: 'customers', table: 'customers', useRecordAccess: false,
    notFoundReason: 'CUSTOMER_NOT_FOUND', priceActions: [], legacyDocType: 'partners',
  },
  suppliers: {
    docType: 'suppliers', resource: 'suppliers', action: 'view',
    collection: 'suppliers', table: 'suppliers', useRecordAccess: false,
    notFoundReason: 'SUPPLIER_NOT_FOUND', priceActions: [], legacyDocType: 'partners',
  },
  // R-080：更正申请详情按 documentCorrections.view 授权，集合、「仅本人」范围键
  // 与 404 规则码都照 /document-corrections/:id；details 已属写登记的敏感列，不回原值。
  documentCorrections: {
    docType: 'documentCorrections', resource: 'documentCorrections', action: 'view',
    collection: 'documentCorrections', table: 'document_corrections', useRecordAccess: true,
    notFoundReason: 'CORRECTION_NOT_FOUND', priceActions: [],
  },
};

/**
 * 有写登记但不开放单据详情入口的 docType，每一项带理由。
 * 平台类型按 R-079.md 路由层兜底一节只走管理员全局查询；units 主键是 code；
 * 打印与附件没有通用 view，读动作随被打印/归属的单据类型走。
 */
export const OPERATION_LOG_READ_EXEMPT_DOC_TYPES: Readonly<Record<string, string>> = {
  // R-086 第 8 条：销售流程与员工目标没有单据详情读端点，操作记录只走管理员全局查询。
  salesFlowStages: '销售流程阶段是设置项，没有单据详情读端点，只走管理员全局查询。',
  salesTargets: '员工目标是设置项，没有单据详情读端点，只走管理员全局查询。',
  agents: '平台智能体资源，没有单据详情读动作，按 R-079 兜底一节只走管理员全局查询。',
  apiKeys: '平台密钥资源，没有业务单据详情读动作，只走管理员全局查询。',
  'application-api-keys': '平台应用密钥资源，没有业务单据详情读动作，只走管理员全局查询。',
  authorization: '平台授权资源，没有业务单据详情读动作，只走管理员全局查询。',
  foundation: '平台基础资源，没有业务单据详情读动作，只走管理员全局查询。',
  i18n: '平台多语言资源，没有业务单据详情读动作，只走管理员全局查询。',
  imports: '平台导入资源，没有业务单据详情读动作，只走管理员全局查询。',
  appSettings: '全局设置键值表，没有单据详情读端点；设置页用 bizDict.view 另判，操作记录只走管理员全局查询。',
  knowledge: '平台知识库资源，没有业务单据详情读动作，只走管理员全局查询。',
  mail: '平台邮件资源，没有业务单据详情读动作，只走管理员全局查询。',
  notificationInApp: '平台站内通知资源，没有业务单据详情读动作，只走管理员全局查询。',
  notifications: '平台通知资源，没有业务单据详情读动作，只走管理员全局查询。',
  scheduler: '平台调度资源，没有业务单据详情读动作，只走管理员全局查询。',
  users: '平台账号资源，没有业务单据详情读动作，只走管理员全局查询。',
  units: '主键是 code 没有 id 列，读取端点按 docId=id 直查的形状装不下（原设计已注明）。',
  docPrint: '打印端点按被打印单据判 docPrint*Issue 的 print / printPrice，没有通用 docPrint.view。',
  docFiles: '附件内容端点按 ownerType 判 purchaseOrders.view 等，没有通用 docFiles.view。',
  qualityAsk: 'R-004「问数据」聚合出网问答的留痕，不对应任何单据，没有详情可读；管理员经全局查询可见。',
  wechatGroups: '群客户对应表是接入设置项，没有单据详情读端点；操作记录只走管理员全局查询。',
};
