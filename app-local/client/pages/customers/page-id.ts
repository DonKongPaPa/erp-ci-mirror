/**
 * 客户页的页面授权 id 与业务资源（R-096 第三片）。
 * 页面 id 与 `cli/authz` 的种子、升级命令、侧栏登记共用；业务资源沿用第二片端点鉴权的复合资源。
 */
export const CUSTOMERS_PAGE_ID = 'customers' as const;

export const CUSTOMERS_RESOURCE = {
  type: 'composite',
  id: 'customers',
} as const;

/** 复刻补齐第 2 条：列表地址栏里服务端认识、刷新可恢复的筛选项。 */
export const CUSTOMERS_LIST_KEYS = [
  'sourceCode',
  'levelCode',
  'followUpStatusCode',
  'contactFrom',
  'contactTo',
  'nextContactFrom',
  'nextContactTo',
  'group',
  'salesperson',
] as const;
