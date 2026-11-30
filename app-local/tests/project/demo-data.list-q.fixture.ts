/**
 * 假接口用的「各列表端点 q 到底搜哪些字段」表。
 *
 * 逐项照 app-local/server/providers/*.ts 里的列表实现填写，出处写到文件与函数。
 * 假接口的 q 只在下列字段上做不区分大小写的子串匹配 —— 真服务搜不到的字段，假接口也搜不到。
 * 改了服务端的搜索实现时这张表必须跟着改，否则假接口又会比真服务宽，回查缺陷会再次假绿。
 */
export type FixtureRow = Record<string, unknown>;

export const LIST_Q_FIELDS: Readonly<Record<string, readonly string[]>> = {
  // providers/boms.ts · matches()（DatabaseBomsReader.list）——只搜编号与版本，不搜 remark。
  boms: ['docNo', 'version'],

  // providers/items.ts · matches()，被 DatabaseItemsReader 的 list / listUnits / listCategories 共用。
  units: ['code', 'name', 'spec', 'legacyCode'],
  'item-categories': ['code', 'name', 'spec', 'legacyCode'],
  items: ['code', 'name', 'spec', 'legacyCode'],

  // providers/biz-dict.ts · DatabaseBizDictReader.list()（dictType 是独立精确过滤，不是 q）。
  'biz-dict/entries': ['code', 'name'],

  // 拆表后按侧分别走 customers / suppliers 的列表读取（kind 是独立精确过滤）。
  partners: ['name', 'code'],
  // providers/party-profiles.ts · CustomerService.options() / SupplierService.options()：q 搜实体名称与档案编码。
  customers: ['name', 'code'],
  suppliers: ['name', 'code'],

  // providers/inventory.ts · DatabaseStockReader.listWarehouses() / listDocs()。
  warehouses: ['code', 'name'],
  'stock-docs': ['docNo', 'remark'],

  // providers/orders.ts · DatabaseOrderReader.list()，采购与销售共用同一实现（partner 名走子查询）。
  'purchase-orders': ['orderNo', 'remark', 'partnerName'],
  'sales-orders': ['orderNo', 'remark', 'partnerName'],

  // providers/iqc.ts · DatabaseInspectionReader.list()。
  inspections: ['docNo', 'remark'],

  // providers/finance.ts · DatabaseFinanceReader.list()，两类共用；invoiceReceipt 额外搜单号。
  expenses: ['docNo', 'payeeName', 'remark'],
  'invoice-receipts': ['docNo', 'issuerName', 'remark', 'invoiceNo'],

  // providers/reconciliation.ts · listRecons()：q 搜单号、备注与往来单位名（供应商名走子查询）。
  'payable-recons': ['docNo', 'remark'],

  // providers/mes-settings.ts · DatabaseMesSettingsService.list()：搜 code/docNo 与 name。
  'work-centers': ['code', 'docNo', 'name'],
  operations: ['code', 'docNo', 'name'],
  'process-routes': ['code', 'docNo', 'name'],
  'defect-items': ['code', 'docNo', 'name'],
  'report-rules': ['code', 'docNo', 'name'],

  // providers/mes-settings.ts · DatabaseMesSettingsService.listPrices()：不认 q，只按 itemId/operationId 精确过滤。
  'operation-prices': [],

  // 波 3 的新端点，出处逐个核对服务端列表实现：
  // providers/production-orders.ts · listWorkOrders()：只按 status/salesOrderId/productId/from/to 过滤，没有 q。
  'work-orders': [],
  // providers/work-reports.ts · list()：只按 workOrderId/shiftId/employeeUserId/from/to 过滤，没有 q。
  'work-reports': [],
  // providers/outsourcing.ts · DatabaseOutsourcingReader.list() / routes/outsourcing-schemas.ts OutsourceListQuery：
  // 只按 status/partnerId/from/to 过滤，没有 q（回查按 remark 拉全量表头）。
  'outsourcing-orders': [],
  // providers/production-materials.ts · paged()（listIssues 共用）：q 搜 doc_no 与 remark。
  'production-issues': ['docNo', 'remark'],
  // providers/material-shortage.ts · list()：ShortageListQuery 只有 status/from/to，没有 q。
  'material-shortages': [],
  // routes/shifts.ts · ShiftListQuery：只有 includeInactive/page/pageSize，没有 q。
  shifts: [],
};

/**
 * 假接口的 q 过滤：只在表中声明的字段上匹配。
 * 未登记的端点视为没有可搜字段 —— 带 q 查询时返回空，和真服务一致。
 */
export function matchesListQ(
  endpoint: string,
  row: FixtureRow,
  params: URLSearchParams,
): boolean {
  const q = params.get('q');
  if (q === null || q === '') return true;
  const fields = LIST_Q_FIELDS[endpoint];
  if (fields === undefined) return false;
  const term = q.toLowerCase();
  return fields.some((field) => {
    const value = row[field];
    return typeof value === 'string' && value.toLowerCase().includes(term);
  });
}
