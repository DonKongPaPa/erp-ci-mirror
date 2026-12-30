import type { PagePermissionTitles } from './page-permissions.js';

/** Permission labels for application pages without navigation/breadcrumb titles (including overlays).
 * Keys are existing route names; values are application translation keys.
 * Do not add navigation/breadcrumbs or change authorization ids just to name a permission.
 */
export const pagePermissionTitles: PagePermissionTitles = {
  // The template detail drawer shares the list page grant.
  notificationTemplate: 'settings.notificationTemplates',
  // R019-07：标签模板的新建、编辑对话框继承列表页的页面授权。
  labelTemplateNew: 'labelTemplates.form.newTitle',
  labelTemplateEdit: 'labelTemplates.form.editTitle',
  // The AI Agent plugin's child routes inherit their parent's page grant and declare no navigation of their own.
  'runtimes-connect': 'settings.aiRuntimesConnect',
  'skills-new': 'settings.aiSkillsNew',
  'skills-detail': 'settings.aiSkillsDetail',
  // R-026：两个覆盖在反馈单列表上的子路由继承父页授权，权限清单里要有可读的名字。
  feedbackNew: 'feedbacks.form.titleNew',
  feedbackDetail: 'feedbacks.form.titleEdit',
  // R-001 S1：微信接入设置的新建、修改对话框与变更记录抽屉继承列表页的页面授权。
  wechatSettingsNew: 'wechatSettings.form.newTitle',
  wechatSettingsEdit: 'wechatSettings.form.editTitle',
  wechatSettingsChanges: 'wechatSettings.changes.title',
  // R-014 / R-025：路由上的对话框与抽屉继承列表页的页面授权，权限清单里要有可读的名字。
  shiftNew: 'shifts.form.newTitle',
  shiftEdit: 'shifts.form.editTitle',
  shiftCopy: 'shifts.form.copyTitle',
  // R-065 FIN-019：财务侧入库追踪表（无导航子路由，页面授权独立）。
  deliveryTracking: 'deliveryTracking.title',
  // R-096 第三片：客户页的新建对话框与详情抽屉、编辑对话框继承列表页的页面授权。
  customerNew: 'customers.newTitle',
  customerDetail: 'customers.detailTitle',
  customerEdit: 'customers.form.editTitle',
  supplierNew: 'suppliers.newTitle',
  supplierDetail: 'suppliers.detailTitle',
  supplierEdit: 'suppliers.form.editTitle',
  // R-071 条目 10 / R-015：供应商报价列表的新建弹窗继承列表页的页面授权。
  supplierQuotationNew: 'supplierQuotations.newTitle',
  // R-020：仓库的新建、编辑是对话框，继承列表页的页面授权；单据的子页有自己的面包屑标题。
  warehouseNew: 'warehouses.form.newTitle',
  warehouseEdit: 'warehouses.form.editTitle',
  // R-019：物料页的路由对话框与抽屉继承列表页的页面授权，权限清单里要有可读的名字。
  itemNew: 'items.form.newTitle',
  itemDetail: 'items.detailTitle',
  itemEdit: 'items.form.editTitle',
  // R-067：工艺文件上传叠在物料详情上，继承物料页的页面授权，权限清单里要有可读的名字。
  processDocumentNew: 'processDocs.upload.newTitle',
  unitNew: 'items.units.newTitle',
  unitEdit: 'items.units.editTitle',
  categoryNew: 'items.categories.newTitle',
  categoryEdit: 'items.categories.editTitle',
  // R-072：业务字典的新建、编辑对话框继承列表页的页面授权，权限清单里要有可读的名字。
  bizDictNew: 'bizDict.form.newTitle',
  bizDictEdit: 'bizDict.form.editTitle',
  // RS-SAL-036：阶段的新建、编辑对话框继承列表页的页面授权。
  salesFlowStageNew: 'salesFlowStages.form.newTitle',
  salesFlowStageEdit: 'salesFlowStages.form.editTitle',
  // RS-SAL-038：业绩目标的新建、编辑弹窗继承列表页的页面授权。
  salesTargetNew: 'salesTargets.form.newTitle',
  salesTargetEdit: 'salesTargets.form.editTitle',
  // R-021 / R-022：采购订单、销售订单的子页与对话框继承列表页的页面授权，权限清单里要有可读的名字。
  purchaseOrderReceipt: 'purchaseOrders.receiptTitle',
  salesOrderIssue: 'salesOrders.receiptTitle',
  // R-022 复刻补齐第 7 条：报价参数与公式的新建、编辑对话框继承列表页的页面授权。
  quotationParamNew: 'quotationParams.form.newTitle',
  quotationParamEdit: 'quotationParams.form.editTitle',
  quotationFormulaNew: 'quotationFormulas.form.newTitle',
  quotationFormulaEdit: 'quotationFormulas.form.editTitle',
  // R-068：导入工具只在设置区露出，权限清单沿用它的导航标题。
  imports: 'settings.imports',
  // R-071 检验侧条目 6：检验结果列表不进侧栏，没有导航标题，权限清单里要有可读的名字。
  inspectionResults: 'inspectionResults.title',
  // RS-INV-029 / 030：两张查询页虽有自己的导航标题，仍显式登记权限清单的名字。
  batchQuery: 'batchQuery.title',
  slowMoving: 'slowMoving.title',
  // 岗位与职级字典独立子页：权限清单沿用它的导航标题。
  settingsEmployeeDictionaries: 'settings.employeeDictionaries',
  // R-132 公司信息设置页：权限清单沿用导航标题。
  companyInfo: 'companyInfo.title',
};
