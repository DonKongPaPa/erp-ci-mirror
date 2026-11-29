/** R-023 W3-3：生产工单页面用的业务资源与端点名。路由授权、页面内动作判定都取这一个资源。 */
export const WORK_ORDERS_RESOURCE = { type: 'composite', id: 'workOrders' } as const;

export const WORK_ORDERS_PATH = '/work-orders';
export const WORK_ORDERS_ENDPOINT = 'work-orders';

/** 工单四态与工序三态：徽标、操作显隐都只认这些值，不认角色名。 */
export const WORK_ORDER_STATUSES = [
  'issued',
  'online',
  'completed',
  'closed',
] as const;
export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];

export const OPERATION_STATUSES = ['issued', 'online', 'completed'] as const;
export type OperationStatus = (typeof OPERATION_STATUSES)[number];

/** 列表地址栏里除分页外服务端认识的筛选项。 */
export const WORK_ORDERS_LIST_KEYS = [
  'status',
  'salesOrderId',
  'productId',
  'from',
  'to',
] as const;
