import { TABLE_URL_KEYS } from '#hooks/use-table-url-state';

/**
 * 报价公式页的页面授权 id（R-022 复刻补齐第 7 条）。路由的 `authz.resource.id`、
 * 页面授权种子共用这一个值；`quotationConfigs` 业务资源管打开之后的读写。
 */
export const QUOTATION_FORMULAS_PAGE_ID = 'quotationFormulas' as const;

/** 业务资源（R-022 复刻补齐第 7 条）：view / create / update，没有删除。 */
export const QUOTATION_CONFIGS_RESOURCE = {
  type: 'composite',
  id: 'quotationConfigs',
} as const;

/** 列表端点支持的筛选；端点没有创建时间参数，不写 from/to。 */
export const QUOTATION_FORMULAS_LIST_KEYS = [
  'itemId',
  ...TABLE_URL_KEYS,
] as const;
