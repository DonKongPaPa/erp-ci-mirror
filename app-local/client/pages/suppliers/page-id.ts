/**
 * 供应商页的页面授权 id 与业务资源（R-096 第四片）。
 * 页面 id 与 `cli/authz` 的种子、升级命令、侧栏登记共用；业务资源沿用第二片端点鉴权的复合资源。
 */
export const SUPPLIERS_PAGE_ID = 'suppliers' as const;

export const SUPPLIERS_RESOURCE = {
  type: 'composite',
  id: 'suppliers',
} as const;

/** 复刻补齐（第三批，R-015）：列表地址栏里服务端认识、刷新可恢复的筛选项。 */
export const SUPPLIERS_LIST_KEYS = [
  'displayStatus',
  'customFieldName',
  'customFieldValue',
] as const;
