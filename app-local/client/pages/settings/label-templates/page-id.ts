/**
 * R019-07：标签模板维护页的页面授权 id（只给 root，与打印模板页同一批人）。
 * 维护的写入口再按业务字典的 manage 动作判定。
 */
export const LABEL_TEMPLATES_PAGE_ID = 'labelTemplates' as const;

export const LABEL_TEMPLATES_SCOPE = 'labelTemplates' as const;

export const BIZ_DICT_RESOURCE = {
  type: 'composite',
  id: 'bizDict',
} as const;
