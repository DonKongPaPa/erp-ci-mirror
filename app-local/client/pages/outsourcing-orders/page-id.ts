/**
 * 委外加工单的页面授权 id 与业务资源 id。路由用 composite 资源的 view 动作开门，
 * 页面里的建、改、完成、作废、加工费窄读再按同一资源的各动作显隐。
 */
export const OUTSOURCING_ORDERS_PAGE_ID = 'outsourcingOrders' as const;
export const OUTSOURCING_RESOURCE = {
  type: 'composite',
  id: OUTSOURCING_ORDERS_PAGE_ID,
} as const;
export const OUTSOURCING_LIST_KEYS = [
  'status',
  'partnerId',
  'from',
  'to',
] as const;
