/**
 * 客户页的页面授权 id 与业务资源（R-096 第三片）。
 * 页面 id 与 `cli/authz` 的种子、升级命令、侧栏登记共用；业务资源沿用第二片端点鉴权的复合资源。
 */
export const CUSTOMERS_PAGE_ID = 'customers' as const;

export const CUSTOMERS_RESOURCE = {
  type: 'composite',
  id: 'customers',
} as const;
