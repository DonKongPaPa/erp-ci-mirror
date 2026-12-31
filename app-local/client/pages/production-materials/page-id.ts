import { TABLE_URL_KEYS } from '#hooks/use-table-url-state';

/**
 * R-020 复刻波 3 加片三（W3-2）：按工单领料单与退料单页面。
 * 路由授权直接用业务资源动作（与 MES 设置页同形），不依赖本片没有登记的业务页面授权种子。
 */
export const PRODUCTION_ISSUE_DOCS_PAGE_ID = 'productionIssueDocs';
export const MATERIAL_RETURN_DOCS_PAGE_ID = 'materialReturnDocs';

export const ISSUE_RESOURCE = { type: 'composite', id: 'productionIssues' } as const;
export const RETURN_RESOURCE = { type: 'composite', id: 'materialReturns' } as const;
export const WORK_ORDERS_RESOURCE = { type: 'composite', id: 'workOrders' } as const;
export const BOMS_RESOURCE = { type: 'composite', id: 'boms' } as const;
export const INVENTORY_RESOURCE = { type: 'composite', id: 'inventory' } as const;
export const ITEMS_RESOURCE = { type: 'composite', id: 'items' } as const;

/** 只有这两个状态的工单能领料；服务端 ISSUE_WORK_ORDER_INVALID 是同一口径。 */
export const ISSUEABLE_WORK_ORDER_STATUSES = ['online', 'completed'] as const;

/** 列表筛选写进地址栏。from / to 服务端 DocListQuery 没有，页面按单据日期在本地收窄。 */
export const ISSUE_LIST_KEYS = [
  'status',
  'workOrderId',
  'from',
  'to',
  ...TABLE_URL_KEYS,
] as const;
export const RETURN_LIST_KEYS = ISSUE_LIST_KEYS;

/** R-155 S3：仓管在领料单详情过账；过账后生成的库存单据在库存单据页查看。 */
export const DOC_BASE = { in: '/inbound-orders', out: '/outbound-orders' } as const;
