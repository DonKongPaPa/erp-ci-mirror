import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-001 S1 的两个业务资源声明（只声明、不查库、不赋权）：
 * - `fqcWechatGroups`：群→客户对应表。`view` 读列表；`manage` 增改对应表并追加变更记录。
 * - `fqcWechatGroupChanges`：只追加的变更记录表。只公开 `view`。
 *
 * 读列按对外接口逐字列出：对应表不回 `channel`、`createdBy`、`createdAt`，
 * 变更记录对外只回 `field` / `oldValue` / `newValue` / `changedBy` / `changedAt`；
 * 人员只出现内部标识（`updatedBy` / `changedBy`），不出现姓名、邮箱或手机号。
 * 两张表都没有删除动作；变更记录只登记读与建，没有改、删。
 *
 * 注册在 `providers/authorization-resources.ts`；默认授权由种子
 * `202612230005_seed_wechat_group_grants.ts` 写。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const groupsTableTitle = title('authorization.wechatGroups.tables.groups');
const changesTableTitle = title('authorization.wechatGroups.tables.changes');

/** 对应表列表返回的列（与接口契约逐项一致）。 */
const GROUP_READ_FIELDS = [
  'id',
  'groupExternalId',
  'customerName',
  'status',
  'note',
  'updatedBy',
  'updatedAt',
] as const;

/** 新建时写入的列：`channel` 固定 `wechat`，登记人与时间由服务端写。 */
const GROUP_CREATE_FIELDS = [
  'id',
  'channel',
  'groupExternalId',
  'customerName',
  'status',
  'note',
  'createdBy',
  'createdAt',
  'updatedBy',
  'updatedAt',
] as const;

/** 修改时只允许改客户名、备注、状态与维护人/时间；群标识与渠道不可改。 */
const GROUP_UPDATE_FIELDS = [
  'customerName',
  'note',
  'status',
  'updatedBy',
  'updatedAt',
] as const;

/** 变更记录对外只回五项；`id` 与 `groupId` 只用于排序与筛选，不进响应。 */
const CHANGE_READ_FIELDS = [
  'id',
  'groupId',
  'field',
  'oldValue',
  'newValue',
  'changedBy',
  'changedAt',
] as const;

const CHANGE_CREATE_FIELDS = [
  'id',
  'groupId',
  'field',
  'oldValue',
  'newValue',
  'changedBy',
  'changedAt',
] as const;

const readGroups = defineDatabasePermission((permission) =>
  permission
    .collection('fqcWechatGroups')
    .title(groupsTableTitle)
    .read(GROUP_READ_FIELDS),
);

const manageGroups = defineDatabasePermission((permission) =>
  permission
    .collection('fqcWechatGroups')
    .title(groupsTableTitle)
    .read(GROUP_READ_FIELDS)
    .create(GROUP_CREATE_FIELDS)
    .update(GROUP_UPDATE_FIELDS),
);

/** 变更记录只追加：管理动作只给建行权限，没有改、删。 */
const appendChanges = defineDatabasePermission((permission) =>
  permission
    .collection('fqcWechatGroupChanges')
    .title(changesTableTitle)
    .create(CHANGE_CREATE_FIELDS),
);

const readChanges = defineDatabasePermission((permission) =>
  permission
    .collection('fqcWechatGroupChanges')
    .title(changesTableTitle)
    .read(CHANGE_READ_FIELDS),
);

/** 动作清单写全；变更记录表只登记读与建，没有改、删。 */
export const WECHAT_GROUP_COLLECTIONS: readonly DatabaseCollectionDefinition[] =
  [
    {
      name: 'fqcWechatGroups',
      title: groupsTableTitle,
      actions: ['read', 'create', 'update'],
    },
    {
      name: 'fqcWechatGroupChanges',
      title: changesTableTitle,
      actions: ['read', 'create'],
    },
  ];

export const fqcWechatGroups = defineCompositeResource(
  'fqcWechatGroups',
  (resource) =>
    resource
      .title(title('authorization.wechatGroups.title'))
      .action('view', (action) =>
        action
          .title(title('authorization.wechatGroups.actions.view'))
          .grant('fqcWechatGroups', readGroups),
      )
      .action('manage', (action) =>
        action
          .title(title('authorization.wechatGroups.actions.manage'))
          .grant('fqcWechatGroups', manageGroups)
          .grant('fqcWechatGroupChanges', appendChanges),
      ),
);

export const fqcWechatGroupChanges = defineCompositeResource(
  'fqcWechatGroupChanges',
  (resource) =>
    resource
      .title(title('authorization.wechatGroupChanges.title'))
      .action('view', (action) =>
        action
          .title(title('authorization.wechatGroupChanges.actions.view'))
          .grant('fqcWechatGroupChanges', readChanges),
      ),
);
