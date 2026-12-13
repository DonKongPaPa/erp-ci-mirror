/**
 * R-076：打印视图的路径段到资源 id 与动作的映射，与服务端 `PRINT_DOC_TYPES` 一致。
 * RS-MFG-012：工单打印只是只读版式，沿用 workOrders.view，不另开打印授权。
 */
export const DOC_PRINT_PATHS = {
  'internal-use': { resource: 'docPrintInternalIssue', action: 'print' },
  'sales-issue': { resource: 'docPrintSalesIssue', action: 'print' },
  'purchase-receipt': { resource: 'docPrintPurchaseReceipt', action: 'print' },
  'work-order': { resource: 'workOrders', action: 'view' },
} as const;

export type DocPrintPath = keyof typeof DOC_PRINT_PATHS;

/** 单据 reason → 打印路径段；三种库存单据进打印第一版，工单走单独版式。 */
export const DOC_PRINT_REASON_PATHS = {
  internal_use: 'internal-use',
  sales_issue: 'sales-issue',
  purchase_receipt: 'purchase-receipt',
  work_order: 'work-order',
} as const;

/** 应用内的打印地址模板；不写部署的 base path（/main 由路由的 basename 补上）。 */
export const DOC_PRINT_ROUTE_PATH = '/doc-print/:docType/:docNo';
