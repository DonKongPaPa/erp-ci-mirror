import { TABLE_URL_KEYS } from '#hooks/use-table-url-state';

/**
 * 报价参数页的页面授权 id（R-022 复刻补齐第 7 条）。路由的 `authz.resource.id`、
 * 页面授权种子共用这一个值；它只管「能不能打开这一页」，打开之后读写由
 * `quotationConfigs` 业务资源的三个动作决定。存量授权记的是这个 id。
 */
export const QUOTATION_PARAMS_PAGE_ID = 'quotationParams' as const;

/** 业务资源（R-022 复刻补齐第 7 条）：view / create / update，没有删除。 */
export const QUOTATION_CONFIGS_RESOURCE = {
  type: 'composite',
  id: 'quotationConfigs',
} as const;

/** 列表端点支持的筛选；端点没有创建时间参数，不写 from/to。 */
export const QUOTATION_PARAMS_LIST_KEYS = [
  'inputMode',
  ...TABLE_URL_KEYS,
] as const;
