import {
  Building2,
  ContactRound,
  Users,
  ShieldCheck,
  KeyRound,
  ListFilter,
  GitBranch,
  Clock,
  BellRing,
  Download,
  Hash,
  Printer,
  Tags,
} from 'lucide-react';
import {
  defineAppRoutes,
  type AppClientRouteContribution,
} from '@nocobase/app-client/plugins';

import {
  EMPLOYEE_DICTIONARIES_PAGE_ID,
  EMPLOYEES_PAGE_ID,
} from './employees/page-id.js';
import { SALES_FLOW_STAGES_PAGE_ID } from './sales-flow-stages/page-id.js';

/**
 * Users and Permission management, in the Accounts and permissions category of the System settings shell
 * (`shell-routes.ts`). Register this contribution as business capabilities are developed; a bare application stays
 * without them.
 */
const systemSettingsRoutes: AppClientRouteContribution = defineAppRoutes([
  {
    parent: 'settingsAccount',
    name: 'settingsUsers',
    path: '/users',
    auth: 'required',
    authz: { resource: { type: 'user', id: '*' }, action: 'read' },
    navigation: {
      title: 'settings.users',
      description: 'settings.usersDescription',
      icon: Users,
    },
    breadcrumb: { title: 'settings.users' },
    componentLoader: () => import('./users.js'),
    children: [
      // The forms declare their presentation, so the dialog or drawer opens at once and the wait for the form's module,
      // its authorization and its data stays inside it instead of under the list.
      {
        name: 'settingsUserCreate',
        path: 'create',
        authz: { resource: { type: 'user', id: '*' }, action: 'create' },
        presentation: { kind: 'dialog', title: 'settings.newUser' },
        componentLoader: () => import('./user-form.js'),
      },
      // A sibling rather than the parent of the editor, so closing the drawer returns to the list instead of to this
      // route, which only forwards older detail links to the editor.
      {
        name: 'settingsUser',
        path: ':userId',
        componentLoader: () => import('./user-detail.js'),
      },
      {
        name: 'settingsUserEdit',
        path: ':userId/edit',
        presentation: { kind: 'drawer', title: 'settings.editUser' },
        componentLoader: () => import('./user-form.js'),
      },
    ],
  },
  {
    parent: 'settingsAccount',
    name: 'settingsDepartments',
    path: '/departments',
    auth: 'required',
    // R-013 七步里的「页面声明」：页面本身是一份授权；读写部门另由业务资源
    // `departments` 的 view / manage 两个动作控制（R-012）。
    authz: { resource: { type: 'page', id: 'departments' }, action: 'access' },
    navigation: {
      title: 'settings.departments',
      description: 'settings.departmentsDescription',
      icon: Building2,
    },
    breadcrumb: { title: 'settings.departments' },
    componentLoader: () => import('./departments/index.js'),
  },
  {
    // R-011 员工管理页：页面授权 `employees` 不写进任何业务角色的 seed，默认只有 root 能进。
    // 页面里的读、写再分别要 `employees` 的 view / manage 两个动作。
    parent: 'settingsAccount',
    name: 'settingsEmployees',
    path: '/employees',
    auth: 'required',
    authz: { resource: { type: 'page', id: EMPLOYEES_PAGE_ID }, action: 'access' },
    navigation: {
      title: 'settings.employees',
      description: 'settings.employeesDescription',
      icon: ContactRound,
    },
    breadcrumb: { title: 'settings.employees' },
    componentLoader: () => import('./employees/index.js'),
  },
  {
    // 用户反馈：岗位与职级字典是低频维护，不该和高频查看的员工列表并排占位。
    // 独立设置子页，两个页签共用一套字典面板；页面授权与员工页同口径，默认只有 root。
    parent: 'settingsAccount',
    name: 'settingsEmployeeDictionaries',
    path: '/employees/dictionaries',
    auth: 'required',
    authz: {
      resource: { type: 'page', id: EMPLOYEE_DICTIONARIES_PAGE_ID },
      action: 'access',
    },
    navigation: {
      title: 'settings.employeeDictionaries',
      description: 'settings.employeeDictionariesDescription',
      icon: ListFilter,
    },
    breadcrumb: { title: 'settings.employeeDictionaries' },
    componentLoader: () => import('./employees/dictionaries.js'),
  },
  {
    // RS-SAL-036：销售流程设置。页面授权默认只有 root；读、建、改停用分别再要
    // salesFlowStages 资源的 view / create / update 动作。
    parent: 'settingsBusiness',
    name: 'salesFlowStages',
    path: '/sales-flow-stages',
    auth: 'required',
    authz: {
      resource: { type: 'page', id: SALES_FLOW_STAGES_PAGE_ID },
      action: 'access',
    },
    navigation: {
      title: 'settings.salesFlowStages',
      description: 'settings.salesFlowStagesDescription',
      icon: GitBranch,
    },
    breadcrumb: { title: 'settings.salesFlowStages' },
    componentLoader: () => import('./sales-flow-stages/index.js'),
    children: [
      {
        name: 'salesFlowStageNew',
        path: 'new',
        presentation: { kind: 'dialog', title: 'salesFlowStages.form.newTitle' },
        componentLoader: () => import('./sales-flow-stages/new.js'),
      },
      {
        name: 'salesFlowStageEdit',
        path: ':stageId/edit',
        presentation: { kind: 'dialog', title: 'salesFlowStages.form.editTitle' },
        componentLoader: () => import('./sales-flow-stages/edit.js'),
      },
    ],
  },
  {
    parent: 'settingsAccount',
    name: 'permissionManagement',
    navigation: {
      title: 'settings.permissionManagement',
      description: 'settings.permissionManagementDescription',
      icon: ShieldCheck,
    },
    breadcrumb: { title: 'settings.permissionManagement' },
    children: [
      {
        name: 'settingsRoles',
        path: '/roles',
        auth: 'required',
        authz: {
          resource: {
            type: 'settings',
            id: 'authorization.permission-sets',
          },
          action: 'read',
        },
        navigation: { title: 'settings.roles', icon: KeyRound },
        breadcrumb: { title: 'settings.roles' },
        componentLoader: () => import('./roles.js'),
        children: [
          {
            name: 'settingsRoleCreate',
            path: 'create',
            authz: {
              resource: {
                type: 'settings',
                id: 'authorization.permission-sets',
              },
              action: 'create',
            },
            breadcrumb: { title: 'settings.newRole' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./role-form.js'),
          },
          {
            name: 'settingsRoleEdit',
            path: ':key/edit',
            breadcrumb: { title: 'settings.editRole' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./role-form.js'),
          },
        ],
      },
      {
        name: 'settingsDefaultAccess',
        path: '/default-access',
        auth: 'required',
        authz: {
          resource: {
            type: 'settings',
            id: 'authorization.default-access',
          },
          action: 'read',
        },
        navigation: {
          title: 'settings.defaultAccess.title',
          icon: ListFilter,
        },
        breadcrumb: { title: 'settings.defaultAccess.title' },
        componentLoader: () => import('./default-access.js'),
        children: [
          {
            name: 'settingsDefaultAccessCreate',
            path: 'create',
            authz: {
              resource: {
                type: 'settings',
                id: 'authorization.default-access',
              },
              action: 'create',
            },
            breadcrumb: { title: 'settings.defaultAccess.new' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./default-access-form.js'),
          },
          // Read permission opens the full rule even when the viewer may not update it.
          {
            name: 'settingsDefaultAccessEdit',
            path: ':key/edit',
            breadcrumb: { title: 'settings.defaultAccess.edit' },
            presentation: { kind: 'child-page' },
            componentLoader: () => import('./default-access-form.js'),
          },
        ],
      },
    ],
  },
  {
    // R-032「应用 API 密钥」：给服务账号签发密钥。页面授权 `application.api-keys`
    // 不写进任何角色的 seed，所以默认只有 root 能进；业务角色连卡片都看不到。
    parent: 'settingsAccount',
    name: 'applicationApiKeysManagement',
    // 注册后的地址是 /settings/api-keys：设置外壳已经提供 /settings 这一段。
    path: '/api-keys',
    auth: 'required',
    authz: {
      resource: { type: 'page', id: 'application.api-keys' },
      action: 'access',
    },
    navigation: {
      title: 'settings.applicationApiKeys',
      description: 'settings.applicationApiKeysDescription',
      icon: KeyRound,
    },
    breadcrumb: { title: 'settings.applicationApiKeys' },
    componentLoader: () => import('./application-api-keys.js'),
  },
  {
    // RS-SET-026：全局提醒天数。页面授权不写进业务角色 seed，默认只有 root 能进。
    parent: 'settingsSystem',
    name: 'reminderDays',
    path: '/reminder-days',
    auth: 'required',
    authz: { resource: { type: 'page', id: 'reminderDays' }, action: 'access' },
    navigation: {
      title: 'reminderDays.title',
      description: 'reminderDays.description',
      icon: Clock,
    },
    breadcrumb: { title: 'reminderDays.title' },
    componentLoader: () => import('./reminder-days/index.js'),
  },
  {
    // RS-SET-025：业务通知规则。可配单据类型、触发条件，通知人固定为审批人。
    parent: 'settingsSystem',
    name: 'notificationRules',
    path: '/notification-rules',
    auth: 'required',
    authz: { resource: { type: 'page', id: 'notificationRules' }, action: 'access' },
    navigation: {
      title: 'notificationRules.title',
      description: 'notificationRules.description',
      icon: BellRing,
    },
    breadcrumb: { title: 'notificationRules.title' },
    componentLoader: () => import('./notification-rules/index.js'),
  },
  {
    // RS-SET-019：全局数据精度；页面授权不写进业务角色 seed，默认只有 root 能进。
    parent: 'settingsSystem',
    name: 'precisionSettings',
    path: '/precision',
    auth: 'required',
    authz: { resource: { type: 'page', id: 'precisionSettings' }, action: 'access' },
    navigation: {
      title: 'precisionSettings.title',
      description: 'precisionSettings.description',
      icon: Hash,
    },
    breadcrumb: { title: 'precisionSettings.title' },
    componentLoader: () => import('./precision/index.js'),
  },
  {
    // RS-SET-027：三张内置打印模板的列表与默认设置；没有设计器入口。
    parent: 'settingsSystem',
    name: 'docPrintTemplates',
    path: '/doc-print-templates',
    auth: 'required',
    authz: { resource: { type: 'page', id: 'docPrintTemplates' }, action: 'access' },
    navigation: {
      title: 'docPrintTemplates.title',
      description: 'docPrintTemplates.description',
      icon: Printer,
    },
    breadcrumb: { title: 'docPrintTemplates.title' },
    componentLoader: () => import('./doc-print-templates/index.js'),
  },
  {
    // R019-07：物品标签模板维护页；页面授权只给 root（与打印模板页同一批人），
    // 新建与编辑是盖在列表上的路由对话框，继承列表页的页面授权。
    parent: 'settingsSystem',
    name: 'labelTemplates',
    path: '/label-templates',
    auth: 'required',
    authz: {
      resource: { type: 'page', id: 'labelTemplates' },
      action: 'access',
    },
    navigation: {
      title: 'labelTemplates.title',
      description: 'labelTemplates.description',
      icon: Tags,
    },
    breadcrumb: { title: 'labelTemplates.title' },
    componentLoader: () => import('./label-templates/index.js'),
    children: [
      {
        name: 'labelTemplateNew',
        path: 'new',
        presentation: { kind: 'dialog', title: 'labelTemplates.form.newTitle' },
        componentLoader: () => import('./label-templates/new.js'),
      },
      {
        name: 'labelTemplateEdit',
        path: ':templateId/edit',
        presentation: { kind: 'dialog', title: 'labelTemplates.form.editTitle' },
        componentLoader: () => import('./label-templates/edit.js'),
      },
    ],
  },
  {
    // R-132：公司信息（客户单据抬头与落款），页面授权不写进业务角色种子，默认只有 root 能进。
    parent: 'settingsSystem',
    name: 'companyInfo',
    path: '/company-info',
    auth: 'required',
    authz: { resource: { type: 'page', id: 'companyInfo' }, action: 'access' },
    navigation: {
      title: 'companyInfo.title',
      description: 'companyInfo.description',
      icon: Building2,
    },
    breadcrumb: { title: 'companyInfo.title' },
    componentLoader: () => import('./company-info/index.js'),
  },
  {
    // RS-SET-030：下载中心，只读现成的报表导出留痕端点。
    // 权限按「能导出报表的人」收窄：复用 reports.export，不另设页面授权。
    parent: 'settingsSystem',
    name: 'downloadCenter',
    path: '/download-center',
    auth: 'required',
    authz: { resource: { type: 'composite', id: 'reports' }, action: 'export' },
    navigation: {
      title: 'downloadCenter.title',
      description: 'downloadCenter.description',
      icon: Download,
    },
    breadcrumb: { title: 'downloadCenter.title' },
    componentLoader: () => import('./download-center/index.js'),
  },
]);
export default systemSettingsRoutes;
