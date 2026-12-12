/**
 * 员工目标管理页的页面授权 id。服务端种子 202612020002_seed_sales_goals_grants
 * 给 sales 与 dept_manager 写的页面授权就是这一个值；改名属于数据迁移，不是重构。
 * 打开页面后能读、建、改仍分别按 `salesTargets` 业务资源的动作判定。
 */
export const SALES_TARGETS_PAGE_ID = 'salesTargets' as const;

/** 员工目标业务资源：view / create / update，没有删除。 */
export const SALES_TARGETS_RESOURCE = {
  type: 'composite',
  id: 'salesTargets',
} as const;

/** 写入后通知本页与看板重读的客户端作用域。 */
export const SALES_TARGETS_SCOPE = 'salesTargets' as const;
