/**
 * 供应商报价页的页面授权 id 与业务资源（R-071 条目 10 / R-015）。
 * 页面 id 与种子、升级命令、侧栏登记共用；业务资源沿用服务端端点鉴权的复合资源。
 */
export const SUPPLIER_QUOTATIONS_PAGE_ID = 'supplierQuotations' as const;

export const SUPPLIER_QUOTATIONS_RESOURCE = {
  type: 'composite',
  id: 'supplierQuotations',
} as const;

/** 列表地址栏里服务端认识、刷新可恢复的筛选项；`q` 走搜索框，不在这里。 */
export const SUPPLIER_QUOTATIONS_LIST_KEYS = [
  'supplierId',
  'itemId',
  'quoteMethod',
  'from',
  'to',
  'validOn',
] as const;
