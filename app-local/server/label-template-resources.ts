import { defineCompositeResource } from '@nocobase/authorization/core';
import {
  defineDatabasePermission,
  type DatabaseCollectionDefinition,
} from '@nocobase/app-plugin-authorization/server';

/**
 * R019-07 的标签模板资源（只声明，不查库、不赋权）。注册在
 * providers/authorization-resources.ts；默认授权由种子 202612130003 写。
 *
 * 模板的维护沿用 `bizDict.manage`（与维护单据打印模板的同一批人，默认只有 root），
 * 所以这里只声明一个只读动作 `view`：它只授给持 `items.view`、能打印的销售与采购。
 * 读列逐项列出，`createdById` 是审计列，不进任何读授权；动作清单写全，但没有任何
 * 复合动作会授予 create / update / delete —— 写端点在路由里按 bizDict.manage 判定。
 */
const NAMESPACE = 'app-local';

const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

const templateTitle = title('authorization.labelTemplates.tables.labelTemplates');

/** 响应会回的列；不回 createdById。 */
const TEMPLATE_READ = [
  'id', 'name', 'widthMm', 'heightMm', 'fields', 'fontSize', 'isDefault',
  'createdAt', 'updatedAt',
] as const;

const readTemplates = defineDatabasePermission((permission) =>
  permission.collection('labelTemplates').title(templateTitle).read(TEMPLATE_READ),
);

/** 动作清单写全；复合资源只公开 view。 */
export const LABEL_TEMPLATE_COLLECTIONS: readonly DatabaseCollectionDefinition[] = [
  {
    name: 'labelTemplates',
    title: templateTitle,
    actions: ['read', 'create', 'update', 'delete'],
  },
];

export const labelTemplates = defineCompositeResource('labelTemplates', (resource) =>
  resource
    .title(title('authorization.labelTemplates.title'))
    .action('view', (action) =>
      action
        .title(title('authorization.labelTemplates.actions.view'))
        .grant('labelTemplates', readTemplates),
    ),
);
