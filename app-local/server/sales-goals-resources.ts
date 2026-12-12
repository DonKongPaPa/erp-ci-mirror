import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R-086 第 8 条：销售目标与流程的资源声明（只声明、不赋权；赋权归种子）。
 *
 * 两张业务资源，各 view / create / update 三个动作，不提供删除：
 * - salesFlowStages 流程阶段，停用走 status；
 * - salesTargets 员工目标，重复期间由服务端规则拒绝。
 * 读响应不回 createdById；员工只回 { userId, name }，不回邮箱手机号。
 * /sales-targets/progress 仍走 salesTargets.view，金额列另受 salesOrders.viewPrice 管。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const STAGE_FIELDS = [
  'id', 'code', 'name', 'sort', 'status', 'updatedAt',
] as const;
const TARGET_FIELDS = [
  'id', 'userId', 'period', 'periodKey', 'targetAmount', 'targetQty',
  'createdById', 'createdAt', 'updatedAt',
] as const;

const readStages = defineDatabasePermission((permission) =>
  permission
    .collection('salesFlowStages')
    .title(title('authorization.salesFlowStages.tables.records'))
    .read(STAGE_FIELDS),
);
const writeStages = defineDatabasePermission((permission) =>
  permission
    .collection('salesFlowStages')
    .title(title('authorization.salesFlowStages.tables.records'))
    .read(STAGE_FIELDS)
    .create(STAGE_FIELDS)
    .update(STAGE_FIELDS),
);
const readTargets = defineDatabasePermission((permission) =>
  permission
    .collection('salesTargets')
    .title(title('authorization.salesTargets.tables.records'))
    .read(TARGET_FIELDS),
);
const writeTargets = defineDatabasePermission((permission) =>
  permission
    .collection('salesTargets')
    .title(title('authorization.salesTargets.tables.records'))
    .read(TARGET_FIELDS)
    .create(TARGET_FIELDS)
    .update(TARGET_FIELDS),
);

export const SALES_GOAL_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  {
    name: 'salesFlowStages',
    title: title('authorization.salesFlowStages.tables.records'),
    actions: ['read', 'create', 'update'],
  },
  {
    name: 'salesTargets',
    title: title('authorization.salesTargets.tables.records'),
    actions: ['read', 'create', 'update'],
  },
  {
    name: 'salesTargetProgress',
    title: title('authorization.salesTargets.tables.progress'),
    actions: ['read'],
  },
];

export const salesFlowStages = defineCompositeResource(
  'salesFlowStages',
  (resource) =>
    resource
      .title(title('authorization.salesFlowStages.title'))
      .action('view', (action) =>
        action
          .title(title('authorization.salesFlowStages.actions.view'))
          .grant('salesFlowStages', readStages),
      )
      .action('create', (action) =>
        action
          .title(title('authorization.salesFlowStages.actions.create'))
          .grant('salesFlowStages', writeStages),
      )
      .action('update', (action) =>
        action
          .title(title('authorization.salesFlowStages.actions.update'))
          .grant('salesFlowStages', writeStages),
      ),
);

export const salesTargets = defineCompositeResource(
  'salesTargets',
  (resource) =>
    resource
      .title(title('authorization.salesTargets.title'))
      .action('view', (action) =>
        action
          .title(title('authorization.salesTargets.actions.view'))
          .grant('salesTargets', readTargets),
      )
      .action('create', (action) =>
        action
          .title(title('authorization.salesTargets.actions.create'))
          .grant('salesTargets', writeTargets),
      )
      .action('update', (action) =>
        action
          .title(title('authorization.salesTargets.actions.update'))
          .grant('salesTargets', writeTargets),
      )
      // root 天然全通，不给任何权限集；sales / dept_manager 只有自身范围。
      .action('viewAll', (action) =>
        action
          .title(title('authorization.salesTargets.actions.viewAll'))
          .grant('salesTargets', readTargets),
      ),
);
