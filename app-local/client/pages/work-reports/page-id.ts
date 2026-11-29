/** R-023 W3-4：报工页与服务端共用的资源、路径和规则码。 */

export const WORK_REPORTS_RESOURCE = {
  type: 'composite',
  id: 'workReports',
} as const;

export const WORK_REPORTS_PATH = '/work-reports';

export const WORK_REPORT_ENDPOINTS = {
  list: 'work-reports',
  workOrders: 'work-orders',
  shifts: 'shifts',
  defectItems: 'defect-items',
  employees: 'employees',
} as const;

/**
 * 服务端 `error.reason` 的全集。W3-4 的规则码逐条给出中文文案；工单的设置码与辅助码
 * 也收在这里，选工单、报工、过账任一步失败都能给出人话，不把英文原话端给用户。
 */
export const WORK_REPORT_RULE_REASONS = [
  'REPORT_NOT_FOUND',
  'REPORT_QTY_INVALID',
  'REPORT_EXCEED_PLAN',
  'REPORT_NOT_DRAFT',
  'REPORT_DEFECT_REQUIRED',
  'REPORT_DEFECT_INVALID',
  'REPORT_INVALID_INPUT',
  'REPORT_EMPLOYEE_MISMATCH',
  'WO_NOT_FOUND',
  'WO_STATE_INVALID',
  'WO_BOM_NOT_EFFECTIVE',
  'WO_NOT_EDITABLE',
  'WO_OPERATION_NOT_IN_ROUTE',
  'MES_SETTING_IN_USE',
  'MES_PRICE_FORBIDDEN',
] as const;

export type WorkReportRuleReason = (typeof WORK_REPORT_RULE_REASONS)[number];
