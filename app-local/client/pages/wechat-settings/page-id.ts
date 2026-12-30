/** 「微信接入设置」页的页面授权 id；路由、种子与测试共用同一个值。 */
export const WECHAT_SETTINGS_PAGE_ID = 'wechatSettings' as const;

export const WECHAT_GROUPS_RESOURCE = {
  type: 'composite',
  id: 'fqcWechatGroups',
} as const;

export const WECHAT_GROUP_CHANGES_RESOURCE = {
  type: 'composite',
  id: 'fqcWechatGroupChanges',
} as const;

/** 写成功之后通知列表刷新用的数据范围。 */
export const WECHAT_GROUPS_SCOPE = 'wechat-groups';
