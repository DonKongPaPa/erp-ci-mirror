/**
 * RS-INV-029 / RS-INV-030 两张查询页的页面授权 id。
 * 路由 `authz.resource.id` 与页面授权清单共用；读数据的业务动作仍是 inventory.stockView。
 * 改名属于存量授权的数据迁移，不是重构。
 */
export const BATCH_QUERY_PAGE_ID = 'batchQuery' as const;
export const SLOW_MOVING_PAGE_ID = 'slowMoving' as const;
