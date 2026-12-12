/**
 * R-071 检验侧条目 6（RS-IQC-007）：采购检验结果列表的授权键。
 * 数据复用 GET /inspections（走 inspectionOrders.view），页面授权单独一发；
 * 路由的 `authz.resource.id`、页面授权种子与升级命令共用这个值，
 * 存量授权记的是这个 id，改名是数据迁移，不是重构。
 */
export const INSPECTION_RESULTS_PAGE_ID = 'inspectionResults' as const;

/** 数据动作与检验单列表同一个：有 view 才有入口与列表。 */
export const INSPECTION_RESULTS_RESOURCE = {
  type: 'composite',
  id: 'inspectionOrders',
} as const;
