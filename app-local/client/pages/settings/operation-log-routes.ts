import {
  defineAppRoutes,
  type AppClientRouteContribution,
} from '@nocobase/app-client/plugins';
import { ScrollText } from 'lucide-react';

/**
 * R-079 全局操作记录查询：挂在系统设置的「系统」分类下，和其它管理员页同一条路子。
 * 路由授权直接用业务资源 `operationLogs.query`，不写页面授权、不写种子；
 * 没有这个动作的人连侧栏入口与页面都拿不到。
 */
const operationLogRoutes: AppClientRouteContribution = defineAppRoutes([
  {
    parent: 'settingsSystem',
    name: 'operationLogs',
    path: '/operation-logs',
    auth: 'required' as const,
    authz: {
      resource: { type: 'composite', id: 'operationLogs' },
      action: 'query',
    },
    navigation: {
      title: 'navigation.operationLogs',
      icon: ScrollText,
    },
    breadcrumb: { title: 'navigation.operationLogs' },
    componentLoader: () => import('./operation-logs.js'),
  },
]);

export default operationLogRoutes;
