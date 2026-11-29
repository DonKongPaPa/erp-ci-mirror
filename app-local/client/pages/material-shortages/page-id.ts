import { TABLE_URL_KEYS } from '#hooks/use-table-url-state';

/**
 * 缺料查询（R-019 波 3 加片二）的页面授权 id 与业务资源。
 * 路由的 `authz.resource.id`、页面授权与侧栏共用这一个值；它只管「能不能打开这一页」，
 * 打开之后的读、建、改、转请购、作废由 `materialShortages` 业务资源的动作决定。
 */
export const MATERIAL_SHORTAGES_PAGE_ID = 'materialShortages' as const;

/** 业务资源：view / create / update / convert / void，没有删除（作废进终态）。 */
export const MATERIAL_SHORTAGES_RESOURCE = {
  type: 'composite',
  id: 'materialShortages',
} as const;

/** 列表端点只认状态与日期区间；没有关键字搜索。 */
export const MATERIAL_SHORTAGES_LIST_KEYS = [
  'status',
  'from',
  'to',
  ...TABLE_URL_KEYS,
] as const;
