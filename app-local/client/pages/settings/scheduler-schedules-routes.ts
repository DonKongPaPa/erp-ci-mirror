import { Timer } from 'lucide-react';
import { defineAppRoutes } from '@nocobase/app-client/plugins';

/**
 * R034-01「定时任务」：系统设置「通知管理」模块的第二个标签，与通知记录页同一个模块。
 *
 * 只读，守在页面授权 `scheduler.schedules` 后面；这个授权不授给任何业务角色，
 * 默认只有 root 能进。数据来自调度插件自己的 `GET /api/scheduler/schedules`。
 */
export const schedulerSchedulesRoute = {
  name: 'schedulerSchedules',
  // 注册后的地址是 /settings/notifications/schedules：设置外壳提供 /settings，
  // 通知管理模块再提供 /notifications。
  path: '/notifications/schedules',
  auth: 'required' as const,
  authz: {
    resource: { type: 'page', id: 'scheduler.schedules' },
    action: 'access',
  },
  navigation: { title: 'settings.schedulerSchedules', icon: Timer },
  breadcrumb: { title: 'settings.schedulerSchedules' },
  componentLoader: () => import('./scheduler-schedules.js'),
};

export default defineAppRoutes([
  { parent: 'notificationManagement', ...schedulerSchedulesRoute },
]);
