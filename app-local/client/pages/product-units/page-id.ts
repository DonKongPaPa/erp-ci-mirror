import { TABLE_URL_KEYS } from '#hooks/use-table-url-state';

/**
 * R-092：页面授权直接用业务资源 `productUnits` 的 view，不写页面授权种子；
 * 侧栏把它收进「生产」分组，路由名与登记表的 id 都是 `productUnits`。
 */
export const PRODUCT_UNITS_PATH = '/product-units';

export const PRODUCT_UNITS_RESOURCE = {
  type: 'composite',
  id: 'productUnits',
} as const;

/** 列表端点只认工单、状态与码文本；其余是表格自己的分页参数。 */
export const PRODUCT_UNITS_LIST_KEYS = [
  'workOrderId',
  'status',
  ...TABLE_URL_KEYS,
] as const;
