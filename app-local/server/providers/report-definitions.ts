/**
 * R-078 第一批 23 张报表的定义（代码常量，种子写入 reportDefinitions 表）。
 *
 * 定义不是用户对象：没有建改端点，加第二批时改这里并加一条幂等种子/升级命令。
 * dimensions 是筛选与分组的白名单；measures 是度量白名单；columns 的
 * requiredActions 是「同时持有哪些动作才出现这一列」，`resource.action` 形式。
 *
 * R-078 补节：维度可声明 `filter`（筛选项类型），列可声明 `ref`（标识→名称）。
 * 两者都是可选字段；没写的维度照旧按 `text` 精确匹配，没写的列不解析。
 * 成本类 9 张、生产类 17 张明确不在这一批 —— 没定义就没有端点，猜 key 得 404。
 */

export type ReportCategory = 'purchase' | 'sales' | 'stock' | 'finance' | 'production';
export type ReportColumnType = 'text' | 'number' | 'date';

/** 筛选项的值域类型。页面据此给控件，取数层据此匹配；默认 `text`。 */
export type ReportFilterType =
  | 'text' | 'date' | 'enum' | 'dict' | 'minimum'
  | 'partner' | 'item' | 'itemCategory' | 'warehouse' | 'user' | 'project';

export interface ReportFilterOption {
  readonly value: string;
  /** 语言包 key，页面用 t() 取词；不直接存中文原文。 */
  readonly label: string;
}

export interface ReportFilterSpec {
  readonly type: ReportFilterType;
  /** `enum` 的选项。 */
  readonly options?: readonly ReportFilterOption[];
  /** `dict` 的字典类型，值用字典 code。 */
  readonly dictType?: string;
  /** `date` 单日 `day` / 区间 `range`；默认单日。 */
  readonly dateMode?: 'day' | 'range';
  /** `partner` 只列客户 / 只列供应商；不传两类都列。 */
  readonly kind?: 'customer' | 'supplier';
}

/** 列值存的是标识，出结果前解析成名称；`dict` 按 code 查字典。 */
export type ReportRefType =
  | 'item' | 'itemCategory' | 'partner' | 'warehouse' | 'user' | 'project' | 'dict';

export interface ReportColumnRef {
  readonly type: ReportRefType;
  readonly dictType?: string;
}

export interface ReportColumn {
  readonly key: string;
  readonly labelKey: string;
  readonly type: ReportColumnType;
  readonly requiredActions?: readonly string[];
  /** 维度列才有：这个筛选项该画什么控件。 */
  readonly filter?: ReportFilterSpec;
  /** 列值存的是标识，取数层换成名称；原始标识另给 `${key}Raw`。 */
  readonly ref?: ReportColumnRef;
  /** 附加列：只显示、不参与筛选 / 分组，分组后取该组第一行；不算维度或度量。 */
  readonly extra?: boolean;
  /** 金额列：页面在数字前加货币符号；数量、百分比、天数、次数不带。 */
  readonly money?: boolean;
}

export interface ReportDefinition {
  readonly id: string;
  readonly key: string;
  readonly titleKey: string;
  readonly category: ReportCategory;
  readonly dimensions: readonly string[];
  readonly measures: readonly string[];
  readonly columns: readonly ReportColumn[];
  readonly baseActions: readonly string[];
  readonly source: string;
  readonly status: 'active' | 'inactive';
}

const PURCHASE_VIEW = 'purchaseOrders.view';
const PURCHASE_PRICE = 'purchaseOrders.viewPrice';
const SALES_VIEW = 'salesOrders.view';
const SALES_LEDGER = 'salesOrders.ledgerView';
const SALES_PRICE = 'salesOrders.viewPrice';
const SALES_TARGET_VIEW = 'salesTargets.view';
const STOCK_VIEW = 'inventory.stockView';
const STOCK_PRICE = 'inventory.stockPriceView';
const INSPECTION_VIEW = 'inspectionOrders.view';
const QUOTATION_VIEW = 'quotations.view';
const EXPENSE_VIEW = 'expenses.view';
const INCOME_VIEW = 'incomeRecords.view';
const INVOICE_RECEIPT_VIEW = 'invoiceReceipts.view';
const SALE_INVOICE_VIEW = 'saleInvoiceRecords.view';

const STATUS_DIMS = ['receiveStatus', 'payStatus', 'invoiceStatus'] as const;
const SALES_STATUS_DIMS = ['shipStatus', 'payStatus', 'invoiceStatus'] as const;

/**
 * 报表度量里哪些是金额：金额列在页面上带货币符号。键名逐一登记而不是按后缀猜 ——
 * `qty` / `taxRate` / `qualifiedRate` / `costShare` / `deliveryDays` / `orderCount`
 * 这些同名段结尾的都不是钱，猜错会把百分比画成 ¥。
 */
const MONEY_MEASURES: ReadonlySet<string> = new Set([
  'amount',
  'avgPrice',
  'expenseAmount',
  'expenseAmountLocal',
  'incomeAmount',
  'incomeAmountLocal',
  'invoiceAmount',
  'invoicedAmount',
  'materialCost',
  'orderTaxIncludedAmount',
  'paidAmount',
  'postDiscountAmount',
  'preDiscountAmount',
  'price',
  'purchaseAmount',
  'receivedAmount',
  'receivedInvoiceAmount',
  'taxExcludedAmount',
  'taxExcludedPrice',
  'taxIncludedAmount',
  'taxIncludedPrice',
  'totalExpenseAmount',
  'totalIncomeAmount',
  'totalInvoiceAmount',
  'uninvoicedAmount',
  'unpaidAmount',
  'unreceivedAmount',
  'receivedStockAmount',
  'returnAmount',
  'unreceivedStockAmount',
  'totalReceivedInvoiceAmount',
  'salesOrderTaxIncludedAmount',
]);

const enumSpec = (values: readonly string[]): ReportFilterSpec => ({
  type: 'enum',
  options: values.map((value) => ({ value, label: `reporting.filterOptions.${value}` })),
});

/**
 * 26 个筛选项的值域（清单见调研报告）。维度键跨报表语义一致，所以放在这一张表；
 * `handler` 存的是姓名而不是 userId（调研点），按文本精确匹配才不会改变既有行为。
 * `docType` / `status` 不在 UI 抽查的 26 项内，保持默认 text，不在这里登记。
 */
export const REPORT_FILTER_SPECS: Readonly<Record<string, ReportFilterSpec>> = {
  date: { type: 'date', dateMode: 'day' },
  purchaseOrderNo: { type: 'text' },
  salesOrder: { type: 'text' },
  salesOrderNo: { type: 'text' },
  invoiceNo: { type: 'text' },
  payee: { type: 'text' },
  payer: { type: 'text' },
  item: { type: 'item' },
  itemCategory: { type: 'itemCategory' },
  warehouse: { type: 'warehouse' },
  supplier: { type: 'partner', kind: 'supplier' },
  customer: { type: 'partner', kind: 'customer' },
  partner: { type: 'partner' },
  salesperson: { type: 'user' },
  handler: { type: 'text' },
  project: { type: 'project' },
  // RS-SAL-039：员工目标是月度 / 季度两种期间；期间键本身沿用文本精确匹配。
  period: enumSpec(['month', 'quarter']),
  receiveStatus: enumSpec(['received', 'partial', 'none']),
  payStatus: enumSpec(['paid', 'partial', 'none']),
  invoiceStatus: enumSpec(['invoiced', 'partial', 'none']),
  shipStatus: enumSpec(['shipped', 'partial', 'none']),
  deliveryStatus: enumSpec(['shipped', 'partial', 'none']),
  overdue: enumSpec(['true', 'false']),
  expenseType: { type: 'dict', dictType: 'expense_type' },
  fundAccount: { type: 'dict', dictType: 'fund_account' },
  incomeExpenseType: { type: 'dict', dictType: 'income_type' },
  incomeType: { type: 'dict', dictType: 'income_type' },
  invoiceType: { type: 'dict', dictType: 'invoice_type' },
  // RS-RPT-019 客户流失预警：客户级别与跟进状态沿用 R-096 已建字典，天数做「至少 N 天」阈值。
  customerLevel: { type: 'dict', dictType: 'customer_level' },
  followUpStatus: { type: 'dict', dictType: 'follow_up_status' },
  churnDays: { type: 'minimum' },
  // RS-RPT-025 生产类三张的列头在旧系统读到，筛选项照清单登记；其余 14 张没有列头，不定义。
  defectItem: { type: 'item' },
};

interface DefInput {
  readonly key: string;
  readonly title: string;
  readonly category: ReportCategory;
  readonly source: string;
  readonly baseActions: readonly string[];
  readonly dimensions: readonly string[];
  readonly measures: readonly string[];
  /** 度量码 → 同时需要的动作；没有声明的列不需要额外动作。 */
  readonly gated?: Readonly<Record<string, readonly string[]>>;
  /** 输出标识的列 → 名称解析方式；没写的列不解析。 */
  readonly refs?: Readonly<Record<string, ReportColumnRef>>;
  /** 附加列：不进 dimensions / measures，只作为输出列；分组后取第一行。 */
  readonly extras?: readonly string[];
}

function define(input: DefInput): ReportDefinition {
  const columns: ReportColumn[] = [
    ...input.dimensions.map((key) => {
      const filter = REPORT_FILTER_SPECS[key];
      const ref = input.refs?.[key];
      return {
        key, labelKey: `reporting.columns.${key}`, type: 'text' as const,
        ...(filter === undefined ? {} : { filter }),
        ...(ref === undefined ? {} : { ref }),
      };
    }),
    ...input.measures.map((key) => {
      const requiredActions = input.gated?.[key];
      return {
        key,
        labelKey: `reporting.columns.${key}`,
        type: 'number' as const,
        ...(requiredActions === undefined ? {} : { requiredActions }),
        ...(MONEY_MEASURES.has(key) ? { money: true } : {}),
      };
    }),
    ...(input.extras ?? []).map((key) => ({
      key, labelKey: `reporting.columns.${key}`, type: 'text' as const, extra: true,
    })),
  ];
  return {
    id: `report-def-${input.key}`.slice(0, 64),
    key: input.key,
    titleKey: `reporting.titles.${input.key}`,
    category: input.category,
    dimensions: [...input.dimensions],
    measures: [...input.measures],
    columns,
    baseActions: [...input.baseActions],
    source: input.source,
    status: 'active',
  };
}

const ITEM: ReportColumnRef = { type: 'item' };
const ITEM_CATEGORY: ReportColumnRef = { type: 'itemCategory' };
const PARTNER: ReportColumnRef = { type: 'partner' };
const WAREHOUSE: ReportColumnRef = { type: 'warehouse' };
const USER: ReportColumnRef = { type: 'user' };

export const REPORT_DEFINITIONS: readonly ReportDefinition[] = [
  define({
    key: 'purchase_detail', title: '采1 采购明细表', category: 'purchase',
    source: 'purchaseOrderLines', baseActions: [PURCHASE_VIEW],
    dimensions: ['date', 'warehouse', 'itemCategory', 'item', 'supplier', 'project'],
    measures: ['qty', 'taxExcludedPrice', 'taxIncludedPrice', 'taxRate', 'taxIncludedAmount'],
    refs: { warehouse: WAREHOUSE, itemCategory: ITEM_CATEGORY, item: ITEM, supplier: PARTNER },
    gated: {
      taxExcludedPrice: [PURCHASE_PRICE], taxIncludedPrice: [PURCHASE_PRICE],
      taxRate: [PURCHASE_PRICE], taxIncludedAmount: [PURCHASE_PRICE],
    },
  }),
  define({
    key: 'purchase_tracking', title: '采2 采购订单跟踪汇总表', category: 'purchase',
    source: 'purchaseTracking', baseActions: [PURCHASE_VIEW],
    dimensions: ['date', 'supplier', 'project', ...STATUS_DIMS],
    // R-078.md:119：已入库、退货、未入库在数量之外另有金额列；金额按含税单价 × 数量，
    // 退货金额同时受 purchaseReturns.view 管。数量列保留，金额另起键，不覆盖。
    measures: [
      'receivedQty', 'receivedStockAmount', 'returnQty', 'returnAmount',
      'unreceivedQty', 'unreceivedStockAmount',
      'paidAmount', 'unpaidAmount', 'invoicedAmount', 'uninvoicedAmount',
    ],
    refs: { supplier: PARTNER },
    // RS-FIN-019：交付日期与超期天数只显示，不参与筛选 / 分组。
    extras: ['deliveryDate', 'overdueDays'],
    gated: {
      returnQty: ['purchaseReturns.view'], returnAmount: [PURCHASE_PRICE, 'purchaseReturns.view'],
      receivedStockAmount: [PURCHASE_PRICE], unreceivedStockAmount: [PURCHASE_PRICE],
      paidAmount: [PURCHASE_PRICE], unpaidAmount: [PURCHASE_PRICE],
      invoicedAmount: [PURCHASE_PRICE], uninvoicedAmount: [PURCHASE_PRICE],
    },
  }),
  define({
    key: 'purchase_summary_by_supplier', title: '采4 采购汇总表（按供应商）', category: 'purchase',
    source: 'purchaseOrderLines', baseActions: [PURCHASE_VIEW],
    dimensions: ['date', 'warehouse', 'supplier'],
    measures: ['orderCount', 'purchaseAmount', 'paidAmount', 'unpaidAmount'],
    refs: { warehouse: WAREHOUSE, supplier: PARTNER },
    gated: { purchaseAmount: [PURCHASE_PRICE], paidAmount: [PURCHASE_PRICE], unpaidAmount: [PURCHASE_PRICE] },
  }),
  define({
    key: 'purchase_return_stats', title: '采5 采购及退货统计表', category: 'purchase',
    source: 'purchaseOrderLines', baseActions: [PURCHASE_VIEW],
    dimensions: ['date', 'itemCategory', 'item', 'supplier'],
    measures: ['purchaseQty', 'receivedQty', 'returnQty', 'actualQty', 'pendingQty', 'qualifiedRate', 'amount'],
    refs: { itemCategory: ITEM_CATEGORY, item: ITEM, supplier: PARTNER },
    gated: { amount: [PURCHASE_PRICE] },
  }),
  define({
    key: 'inspection_records', title: '采8 检验记录明细表', category: 'purchase',
    source: 'inspectionRecords', baseActions: [INSPECTION_VIEW],
    dimensions: ['date', 'purchaseOrderNo', 'item', 'supplier'],
    measures: ['receivedQty', 'inspectionQty', 'qualifiedQty', 'releasableQty', 'returnQty', 'samplingQty'],
    refs: { item: ITEM, supplier: PARTNER },
  }),
  define({
    key: 'purchase_reconciliation', title: '采9 采购订单对账表', category: 'purchase',
    source: 'purchaseTracking', baseActions: [PURCHASE_VIEW],
    dimensions: ['date', 'supplier', 'project', ...STATUS_DIMS],
    measures: ['preDiscountAmount', 'postDiscountAmount', 'receivedQty', 'receivedAmount', 'unpaidAmount', 'invoicedQty', 'invoicedAmount', 'uninvoicedAmount'],
    refs: { supplier: PARTNER },
    gated: {
      preDiscountAmount: [PURCHASE_PRICE], postDiscountAmount: [PURCHASE_PRICE],
      receivedAmount: [PURCHASE_PRICE], unpaidAmount: [PURCHASE_PRICE],
      invoicedAmount: [PURCHASE_PRICE], uninvoicedAmount: [PURCHASE_PRICE],
    },
  }),
  define({
    key: 'sales_detail', title: '销1 销售明细表', category: 'sales',
    source: 'salesOrderLines', baseActions: [SALES_VIEW],
    dimensions: ['date', 'itemCategory', 'item', 'customer', 'salesperson', 'project'],
    measures: ['qty', 'taxIncludedPrice', 'taxRate', 'taxIncludedAmount'],
    refs: {
      itemCategory: ITEM_CATEGORY, item: ITEM, customer: PARTNER,
      salesperson: USER, warehouse: WAREHOUSE,
    },
    gated: {
      taxIncludedPrice: [SALES_PRICE], taxRate: [SALES_PRICE], taxIncludedAmount: [SALES_PRICE],
    },
  }),
  define({
    key: 'sales_tracking', title: '销2 销售订单跟踪汇总表', category: 'sales',
    source: 'salesTracking', baseActions: [SALES_VIEW, SALES_LEDGER],
    dimensions: ['date', 'customer', 'project', 'salesperson', ...SALES_STATUS_DIMS],
    measures: ['shippedQty', 'returnQty', 'unshippedQty', 'receivedAmount', 'unreceivedAmount', 'invoicedAmount', 'uninvoicedAmount'],
    refs: { customer: PARTNER, salesperson: USER },
    gated: {
      receivedAmount: [SALES_PRICE], unreceivedAmount: [SALES_PRICE],
      invoicedAmount: [SALES_PRICE], uninvoicedAmount: [SALES_PRICE],
    },
  }),
  define({
    key: 'sales_summary_by_customer', title: '销4 销售汇总表（按客户）', category: 'sales',
    source: 'salesOrderLines', baseActions: [SALES_VIEW],
    dimensions: ['date', 'customer', 'salesperson', 'warehouse'],
    measures: ['orderCount', 'amount', 'receivedAmount', 'unreceivedAmount'],
    refs: { customer: PARTNER, salesperson: USER, warehouse: WAREHOUSE },
    gated: {
      amount: [SALES_PRICE], receivedAmount: [SALES_PRICE], unreceivedAmount: [SALES_PRICE],
    },
  }),
  // R-078 复刻补齐：第二批 4 张（RPT 域）。extras 只显示，不筛选、不分组。
  define({
    key: 'purchase_summary_by_item', title: '采3 采购汇总表（按物品）', category: 'purchase',
    source: 'purchaseOrderLines', baseActions: [PURCHASE_VIEW],
    dimensions: ['date', 'warehouse', 'itemCategory', 'item', 'itemSpec', 'itemBrand'],
    measures: ['orderCount', 'purchaseQty', 'avgPrice', 'purchaseAmount'],
    refs: { warehouse: WAREHOUSE, itemCategory: ITEM_CATEGORY, item: ITEM },
    extras: ['itemCode', 'itemUnit'],
    gated: { avgPrice: [PURCHASE_PRICE], purchaseAmount: [PURCHASE_PRICE] },
  }),
  define({
    key: 'purchase_price_trend', title: '采6 采购价格走势表', category: 'purchase',
    source: 'purchaseOrderLines', baseActions: [PURCHASE_VIEW],
    dimensions: ['date', 'itemCategory', 'item', 'supplier'],
    measures: ['qty', 'avgPrice'],
    refs: { itemCategory: ITEM_CATEGORY, item: ITEM, supplier: PARTNER },
    extras: ['itemCode', 'itemSpec', 'itemUnit', 'itemBrand', 'itemManufacturerModel', 'orderNo'],
    gated: { avgPrice: [PURCHASE_PRICE] },
  }),
  define({
    key: 'sales_summary_by_item', title: '销3 销售汇总表（按物品）', category: 'sales',
    source: 'salesOrderLines', baseActions: [SALES_VIEW],
    dimensions: ['date', 'warehouse', 'itemCategory', 'item', 'itemSpec', 'itemBrand'],
    measures: ['orderCount', 'salesQty', 'avgPrice', 'amount'],
    refs: { warehouse: WAREHOUSE, itemCategory: ITEM_CATEGORY, item: ITEM },
    extras: ['itemCode', 'itemUnit'],
    gated: { avgPrice: [SALES_PRICE], amount: [SALES_PRICE] },
  }),
  define({
    key: 'sales_summary_by_salesperson', title: '销5 销售汇总表（按销售员）', category: 'sales',
    source: 'salesTracking', baseActions: [SALES_VIEW],
    dimensions: ['date', 'salesperson', 'warehouse'],
    measures: ['orderCount', 'qty', 'preDiscountAmount', 'postDiscountAmount', 'avgPrice', 'receivedAmount'],
    refs: { salesperson: USER, warehouse: WAREHOUSE },
    extras: ['department'],
    gated: {
      preDiscountAmount: [SALES_PRICE], postDiscountAmount: [SALES_PRICE],
      avgPrice: [SALES_PRICE], receivedAmount: [SALES_PRICE],
    },
  }),
  define({
    key: 'sales_return_stats', title: '销9 销售及退货统计表', category: 'sales',
    source: 'salesOrderLines', baseActions: [SALES_VIEW],
    dimensions: ['date', 'customer', 'salesperson', 'itemCategory', 'item'],
    measures: ['salesQty', 'shippedQty', 'returnQty', 'actualQty', 'pendingQty', 'amount'],
    refs: { customer: PARTNER, salesperson: USER, itemCategory: ITEM_CATEGORY, item: ITEM },
    gated: { amount: [SALES_PRICE] },
  }),
  define({
    key: 'quotation_detail', title: '销10 报价明细表', category: 'sales',
    source: 'quotations', baseActions: [QUOTATION_VIEW],
    dimensions: ['date', 'customer', 'item', 'salesperson', 'project'],
    measures: ['qty', 'price', 'amount'],
    refs: { customer: PARTNER, item: ITEM, salesperson: USER },
    gated: { price: [SALES_PRICE], amount: [SALES_PRICE] },
  }),
  define({
    key: 'sales_reconciliation', title: '销12 销售订单对账表', category: 'sales',
    source: 'salesTracking', baseActions: [SALES_VIEW],
    dimensions: ['date', 'customer', 'project', ...SALES_STATUS_DIMS],
    measures: ['preDiscountAmount', 'postDiscountAmount', 'shippedQty', 'receivedAmount', 'unreceivedAmount', 'invoicedQty', 'invoicedAmount', 'uninvoicedAmount'],
    refs: { customer: PARTNER },
    gated: {
      preDiscountAmount: [SALES_PRICE], postDiscountAmount: [SALES_PRICE],
      receivedAmount: [SALES_PRICE], unreceivedAmount: [SALES_PRICE],
      invoicedAmount: [SALES_PRICE], uninvoicedAmount: [SALES_PRICE],
    },
  }),
  define({
    key: 'sales_income_expense', title: '销15 销售收支明细表', category: 'sales',
    source: 'financeRecords', baseActions: [INCOME_VIEW, EXPENSE_VIEW],
    dimensions: ['salesOrder'],
    measures: ['preDiscountAmount', 'postDiscountAmount', 'incomeAmount', 'expenseAmount'],
  }),
  define({
    key: 'sales_delivery', title: '销16 销售交付查询表', category: 'sales',
    source: 'salesLedger', baseActions: [SALES_LEDGER],
    dimensions: ['date', 'salesOrder', 'project', 'item', 'deliveryStatus', 'overdue'],
    measures: ['baseQty', 'shippedQty', 'deliveryDays', 'overdueDays'],
  }),
  // RS-SAL-039 目标完成情况表：定义标题不用旧系统目录编号（销17 已由客户流失预警表占用）。
  // 取数复用 GET /sales-targets/progress 的同一套服务：完成率只算金额，金额列受 viewPrice 管。
  define({
    key: 'sales_target_completion', title: '目标完成情况表', category: 'sales',
    source: 'salesTargetProgress', baseActions: [SALES_TARGET_VIEW],
    // 年度 / 期间 / 员工三档维度；期间用 period + periodKey 区分月度与季度。
    dimensions: ['year', 'periodKey', 'salesperson', 'period'],
    measures: ['targetAmount', 'actualAmount', 'completionRate', 'actualQty'],
    refs: { salesperson: USER },
    gated: { targetAmount: [SALES_PRICE], actualAmount: [SALES_PRICE] },
  }),
  define({
    key: 'stock_movement_detail', title: '入1 出入库明细表', category: 'stock',
    source: 'stockDocs', baseActions: [STOCK_VIEW],
    dimensions: ['date', 'item', 'partner', 'docType', 'warehouse', 'project'],
    measures: ['inQty', 'outQty', 'taxIncludedPrice', 'taxExcludedAmount', 'preDiscountAmount'],
    refs: { item: ITEM, partner: PARTNER, warehouse: WAREHOUSE },
    gated: {
      taxIncludedPrice: [STOCK_PRICE], taxExcludedAmount: [STOCK_PRICE], preDiscountAmount: [STOCK_PRICE],
    },
  }),
  define({
    key: 'sales_issue_detail', title: '入2 销售出库明细表', category: 'stock',
    source: 'stockDocs', baseActions: [STOCK_VIEW],
    dimensions: ['date', 'itemCategory', 'item', 'customer', 'warehouse', 'salesOrderNo'],
    measures: ['outQty', 'taxIncludedPrice', 'preDiscountAmount'],
    refs: { itemCategory: ITEM_CATEGORY, item: ITEM, customer: PARTNER, warehouse: WAREHOUSE },
    gated: { taxIncludedPrice: [STOCK_PRICE], preDiscountAmount: [STOCK_PRICE] },
  }),
  define({
    key: 'purchase_receipt_detail', title: '入3 采购入库明细表', category: 'stock',
    source: 'stockDocs', baseActions: [STOCK_VIEW],
    dimensions: ['date', 'itemCategory', 'item', 'supplier', 'warehouse', 'purchaseOrderNo'],
    measures: ['inQty', 'taxIncludedPrice', 'preDiscountAmount'],
    refs: { itemCategory: ITEM_CATEGORY, item: ITEM, supplier: PARTNER, warehouse: WAREHOUSE },
    gated: { taxIncludedPrice: [STOCK_PRICE], preDiscountAmount: [STOCK_PRICE] },
  }),
  define({
    key: 'stock_summary', title: '入4 出入库汇总表', category: 'stock',
    source: 'stockDocs', baseActions: [STOCK_VIEW],
    dimensions: ['date', 'itemCategory', 'item', 'project', 'warehouse', 'status'],
    measures: ['openingQty', 'closingQty', 'inCount', 'outCount', 'inQty', 'outQty', 'avgPrice', 'amount'],
    refs: { itemCategory: ITEM_CATEGORY, item: ITEM, warehouse: WAREHOUSE },
    gated: { avgPrice: [STOCK_PRICE], amount: [STOCK_PRICE] },
  }),
  // RS-RPT-026 库存查询类：报表中心只登记定义，取数复用 INV 独立页的
  // DatabaseStockReports.listBatches / listSlowMoving，不在报表侧另写 SQL。
  define({
    key: 'stock_batch_query', title: '批次查询表', category: 'stock',
    source: 'stockBatchQuery', baseActions: [STOCK_VIEW],
    dimensions: ['item', 'warehouse', 'batchNo'],
    measures: ['qty'],
    refs: { item: ITEM, warehouse: WAREHOUSE },
    extras: ['itemCode', 'itemSpec', 'itemUnit'],
  }),
  define({
    key: 'stock_slow_moving_query', title: '呆滞料查询表', category: 'stock',
    source: 'stockSlowMovingQuery', baseActions: [STOCK_VIEW],
    dimensions: ['item', 'warehouse', 'batchNo', 'agingTier'],
    measures: ['qty', 'idleDays'],
    refs: { item: ITEM, warehouse: WAREHOUSE },
    extras: ['itemCode', 'itemSpec', 'lastOutboundAt'],
  }),
  define({
    key: 'income_expense_detail', title: '财1 收支明细表', category: 'finance',
    source: 'financeRecords', baseActions: [EXPENSE_VIEW, INCOME_VIEW],
    dimensions: [
      'date', 'incomeExpenseType', 'customer', 'supplier', 'project', 'handler',
      'fundAccount', 'payer', 'payee',
    ],
    measures: ['receivedAmount', 'expenseAmount', 'incomeAmountLocal', 'expenseAmountLocal'],
    refs: { customer: PARTNER, supplier: PARTNER },
    extras: ['docNo'],
  }),
  define({
    key: 'invoice_receipt_detail', title: '财2 到票记录明细表', category: 'finance',
    source: 'financeRecords', baseActions: [INVOICE_RECEIPT_VIEW],
    dimensions: ['date', 'purchaseOrderNo', 'supplier', 'handler', 'invoiceType', 'invoiceNo', 'project'],
    measures: ['orderTaxIncludedAmount', 'postDiscountAmount', 'receivedInvoiceAmount', 'totalReceivedInvoiceAmount'],
    refs: { supplier: PARTNER },
    extras: ['invoiceReceiptNo'],
  }),
  define({
    key: 'sale_invoice_detail', title: '财3 开票记录明细表', category: 'finance',
    source: 'financeRecords', baseActions: [SALE_INVOICE_VIEW],
    dimensions: ['date', 'salesOrderNo', 'customer', 'handler', 'invoiceType', 'invoiceNo', 'project'],
    measures: ['salesOrderTaxIncludedAmount', 'postDiscountAmount', 'invoiceAmount', 'totalInvoiceAmount'],
    refs: { customer: PARTNER },
    extras: ['saleInvoiceNo'],
  }),
  define({
    key: 'income_record_detail', title: '财4 收入记录明细表', category: 'finance',
    source: 'financeRecords', baseActions: [INCOME_VIEW],
    dimensions: ['date', 'incomeType', 'fundAccount', 'project', 'handler', 'payer', 'salesOrder'],
    measures: ['postDiscountAmount', 'incomeAmount', 'totalIncomeAmount'],
    refs: {},
    extras: ['incomeRecordNo'],
  }),
  define({
    key: 'expense_record_detail', title: '财5 支出记录明细表', category: 'finance',
    source: 'financeRecords', baseActions: [EXPENSE_VIEW],
    dimensions: ['date', 'expenseType', 'fundAccount', 'project', 'handler', 'payee', 'salesOrder'],
    measures: ['postDiscountAmount', 'expenseAmount', 'totalExpenseAmount'],
    refs: {},
    extras: ['expenseRecordNo'],
  }),
  // RS-RPT-019 客户流失预警表：R-096 的 customer_level / follow_up_status 已建；
  // 「上次交易」按任务书口径取最近一笔销售订单日期，不引入出库或收款口径。
  define({
    key: 'customer_churn_warning', title: '销17 客户流失预警表', category: 'sales',
    source: 'customerChurn', baseActions: [SALES_VIEW],
    dimensions: ['customer', 'customerLevel', 'followUpStatus', 'salesperson', 'churnDays'],
    measures: ['lastTransactionDays'],
    refs: {
      customer: PARTNER, salesperson: USER,
      customerLevel: { type: 'dict', dictType: 'customer_level' },
      followUpStatus: { type: 'dict', dictType: 'follow_up_status' },
    },
  }),
  // RS-RPT-025 生产类：只做旧系统列头读到的 3 张。生15 取数层按检验不良行算；
  // 生8 依赖本应用没有的维保任务、生9 依赖 R-105 未定案的成本，先给列骨架、不发明数据。
  define({
    key: 'defect_analysis', title: '生15 不良记录分析表', category: 'production',
    source: 'defectAnalysis', baseActions: [INSPECTION_VIEW],
    dimensions: ['date', 'defectItem'],
    measures: ['defectQty', 'defectRate', 'cumulativeRate'],
    refs: { defectItem: ITEM },
  }),
  define({
    key: 'maintenance_task_detail', title: '生8 维保任务明细表', category: 'production',
    source: 'emptySkeleton', baseActions: [STOCK_VIEW],
    dimensions: [
      'maintenanceTaskNo', 'maintenanceTaskName', 'maintenanceStatus',
      'equipmentNo', 'maintenanceProjectStatus', 'maintenanceTime', 'maintenancePerson',
    ],
    measures: [],
  }),
  define({
    key: 'production_cost_analysis', title: '生9 生产成本分析表', category: 'production',
    source: 'emptySkeleton', baseActions: [PURCHASE_VIEW],
    dimensions: ['item', 'itemCategory'],
    measures: ['issueQty', 'returnMaterialQty', 'materialCost', 'costShare'],
    refs: { item: ITEM, itemCategory: ITEM_CATEGORY },
  }),
];

/**
 * RS-RPT-024 成本类的列骨架。R-105 四要素按推荐方案写了，但仍有 6 道待确认题、
 * 成本层两张表还没迁移，故只登记列名、不进 REPORT_DEFINITIONS、不写计价算法。
 * 列名逐字来自旧系统功能清单入5–入11 / 销6 / 销18 / 销19 的列头。
 */
export const COST_REPORT_SKELETONS = [
  { key: 'inventory_amount_summary', title: '入5 库存金额汇总表', columns: [
    'itemNo', 'itemName', 'spec', 'unit', 'openingQty', 'openingAmount',
    'inQty', 'inAmount', 'outQty', 'outCostAmount', 'closingQty', 'closingAmount',
  ] },
  { key: 'gross_margin', title: '入10 毛利润统计表', columns: [
    'itemNo', 'itemName', 'salesQty', 'salesAmount', 'costAmount', 'grossMargin',
  ] },
  { key: 'cost_custom', title: '入11 毛利润统计表（成本自选）', columns: [
    'itemNo', 'itemName', 'salesQty', 'salesAmount', 'costAmount', 'grossMargin',
  ] },
] as const;

export const REPORT_DEFINITION_BY_KEY = new Map(
  REPORT_DEFINITIONS.map((definition) => [definition.key, definition]),
);

/**
 * RS-RPT-024：用户 2026-12-02 裁定了 R068-07 的移动加权平均，成本类不再「设计明确拒绝」，
 * 原排除清单清空。R-105 还有 6 道待确认题、成本层两张表未迁移，故列名登记在
 * COST_REPORT_SKELETONS，但不进定义、不写计价算法 —— 猜 key 仍是 404 REPORT_NOT_FOUND。
 */
export const EXCLUDED_REPORT_KEYS = [] as const;
