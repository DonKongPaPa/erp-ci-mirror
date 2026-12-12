/**
 * RS-SAL-036 销售流程设置页的授权标识。
 *
 * 页面授权 id 与服务端业务资源同名但类型不同：进页要 `page/salesFlowStages.access`，
 * 读阶段要 `composite/salesFlowStages.view`，建、改、停用分别要 `create` 与 `update`。
 * 页面授权默认只有 root，不写进业务角色的种子。
 */
export const SALES_FLOW_STAGES_PAGE_ID = 'salesFlowStages' as const;

/** 服务端 `defineCompositeResource('salesFlowStages')` 声明的资源。 */
export const SALES_FLOW_STAGES_RESOURCE = {
  type: 'composite',
  id: 'salesFlowStages',
} as const;

/** 列表读的 scope；写成功后广播它让已挂载的列表重新读服务端。 */
export const SALES_FLOW_STAGES_SCOPE = 'sales-flow-stages' as const;
