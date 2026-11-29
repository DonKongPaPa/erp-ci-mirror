import { defineCompositeResource } from '@nocobase/authorization/core';
import { defineDatabasePermission } from '@nocobase/app-plugin-authorization/server';

/**
 * R-091：看板只有一个只读动作，不复用任何整项读授权、不授予任何业务表。
 *
 * 框架的 composite action 至少要挂一条数据库权限，所以这里挂 workOrders 的
 * id 一列：调用方拿到的是「能进看板」这一个动作，不是工单的整项读。
 * 看板数据本身由 providers/production-dashboard.ts 用 SQL 聚合后窄列返回。
 */
const NAMESPACE = 'app-local';
const title = (key: string) => ({ key, ns: NAMESPACE }) as const;

export const PRODUCTION_DASHBOARD_RESOURCE = 'productionDashboards';
export const PRODUCTION_DASHBOARD_ACTIONS = ['view'] as const;

const minimalRead = defineDatabasePermission((permission) =>
  permission.collection('workOrders').read(['id']));

export const productionDashboards = defineCompositeResource(
  PRODUCTION_DASHBOARD_RESOURCE,
  (resource) =>
    resource
      .title(title('authorization.productionDashboards.title'))
      .action('view', (action) =>
        action
          .title(title('authorization.productionDashboards.actions.view'))
          .grant('workOrders', minimalRead)),
);
