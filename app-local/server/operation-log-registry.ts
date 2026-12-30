import type { ApiRouteDeclaration } from '@nocobase/app-server/router';

/**
 * R-079 写端点登记表。每一行 = 应用运行时登记的一个写端点（方法 + 路径模式）。
 * 由守门测试遍历 inspectApiRoutes(app) 逐一核对：没有行的红，新增端点必须先补行。
 *
 * docType / action / whitelist / sensitiveFields 由接入批次逐端点填写；底座片全部
 * pending（登录类除外），动作与单据类型按路径派生为占位值，接入时改成业务语义；
 * whitelist / sensitiveFields 在接入片按登记表逐端点填写，底座一律空数组。
 * pending 条数钉在 PINNED_PENDING_COUNT，只减不增；减少要有提交说明。
 *
 * 接入批次不直接改 RAW_ENDPOINTS：一批一张 `<批名>_WIRED` 表（键是「方法 + 路径模式」，见 keyOf），
 * 在 WIRED_BATCHES 末尾添成单独一行（一张表一行，各批互不覆盖）；构造时用表里的行覆盖派生的占位值。
 * 同一个端点出现在两张表里 → 守门测试红。
 */
export type WriteMethod = 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface WriteEndpointRegistration {
  readonly method: WriteMethod;
  readonly pathPattern: string;
  readonly docType: string;
  readonly action: string;
  readonly whitelist: readonly string[];
  readonly sensitiveFields: readonly string[];
  readonly status: 'pending' | 'wired';
  /** 接入方式：显式接入走 recordOperation；兜底走路由层中间件。未标的是别的批次待接。 */
  readonly via?: 'fallback' | 'explicit';
  /** 兜底行的 docId 取哪个路径参数；没写或请求没带就是 null，绝不读请求体。 */
  readonly docIdParam?: string;
}

export interface RegistryExemption {
  readonly method: WriteMethod;
  readonly pathPattern: string;
  readonly reason: string;
}

/** 只有登录类豁免，逐条写明理由；其余写端点一律要登记。 */
export const REGISTRY_EXEMPTIONS: readonly RegistryExemption[] = [
  {
    method: 'POST',
    pathPattern: '/api/auth/*',
    reason: '登录 / 登出 / 会话类框架端点，不是业务写操作；不记操作记录。',
  },
];

/** 方法 + 路径模式；按 inspectApiRoutes 的原样路径登记。 */
const RAW_ENDPOINTS: readonly (readonly [WriteMethod, string])[] = [
  ['DELETE', '/api/agents/chatAttachments/:attachmentId'],
  ['DELETE', '/api/agents/conversations/:conversationId'],
  ['DELETE', '/api/agents/conversations/:conversationId/links/:linkId'],
  ['DELETE', '/api/agents/conversations/:conversationId/shares/:userId'],
  ['DELETE', '/api/agents/runners/:runnerId'],
  ['DELETE', '/api/agents/services/:serviceName'],
  ['DELETE', '/api/agents/skills/:skillId'],
  ['DELETE', '/api/agents/variables/:scopeKind/:scopeId/:variableName'],
  ['DELETE', '/api/apiKeys/:keyId'],
  ['DELETE', '/api/application-api-keys/accounts/:userId/keys/:keyId'],
  ['DELETE', '/api/authorization/defaultAccess/:key'],
  ['DELETE', '/api/authorization/permissionSets/:key'],
  ['DELETE', '/api/authorization/permissionSets/:key/assignments/:assignmentId'],
  ['DELETE', '/api/authorization/restrictionRules/:key'],
  ['DELETE', '/api/authorization/sharingRules/:key'],
  ['DELETE', '/api/customers/:id/addresses/:addressId'],
  ['DELETE', '/api/customers/:id/contacts/:contactId'],
  ['DELETE', '/api/departments/:id/members/:userId'],
  ['DELETE', '/api/label-templates/:id'],
  ['DELETE', '/api/mail/accounts/:accountId'],
  ['DELETE', '/api/mail/accounts/:accountId/messages/:messageId'],
  ['DELETE', '/api/mail/accounts/:accountId/signatures/:signatureId'],
  ['DELETE', '/api/mail/labels/:labelId'],
  ['DELETE', '/api/mail/templates/:templateId'],
  ['DELETE', '/api/notificationInApp/messages/:messageId'],
  ['DELETE', '/api/reports/:key/favorite'],
  ['DELETE', '/api/sales-orders/:id/customer-confirmation'],
  ['DELETE', '/api/suppliers/:id/contacts/:contactId'],
  ['DELETE', '/api/users/:userId'],
  ['DELETE', '/api/users/invitations/:invitationId'],
  ['DELETE', '/api/users/me/preferences/:key'],
  ['PATCH', '/api/agents/:agentId'],
  ['PATCH', '/api/agents/chatPreferences'],
  ['PATCH', '/api/agents/chatSettings'],
  ['PATCH', '/api/agents/conversations/:conversationId'],
  ['PATCH', '/api/agents/conversations/:conversationId/config'],
  ['PATCH', '/api/agents/runners/:runnerId'],
  ['PATCH', '/api/agents/runs/current/conversation'],
  ['PATCH', '/api/agents/services/:serviceName'],
  ['PATCH', '/api/agents/skills/:skillId'],
  ['PATCH', '/api/approvals/:id'],
  ['PATCH', '/api/authorization/defaultAccess/:key'],
  ['PATCH', '/api/authorization/permissionSets/:key'],
  ['PATCH', '/api/authorization/restrictionRules/:key'],
  ['PATCH', '/api/authorization/sharingRules/:key'],
  ['PATCH', '/api/biz-dict/entries/:id'],
  ['PATCH', '/api/boms/:id'],
  ['PATCH', '/api/customers/:id'],
  ['PATCH', '/api/customers/:id/addresses/:addressId'],
  ['PATCH', '/api/customers/:id/contacts/:contactId'],
  ['PATCH', '/api/defect-items/:id'],
  ['PATCH', '/api/doc-print/templates/default'],
  ['PATCH', '/api/work-time-settings/:id'],
  ['PATCH', '/api/departments/:id'],
  ['PATCH', '/api/employees/:userId'],
  ['PATCH', '/api/expenses/:id'],
  ['PATCH', '/api/finance-requests/:id'],
  ['PATCH', '/api/income-records/:id'],
  ['PATCH', '/api/inspections/:id'],
  ['PATCH', '/api/internal-production-orders/:id'],
  ['PATCH', '/api/invoice-receipts/:id'],
  ['PATCH', '/api/item-categories/:id'],
  ['PATCH', '/api/items/:id'],
  ['PATCH', '/api/job-grades/:id'],
  ['PATCH', '/api/label-templates/:id'],
  ['PATCH', '/api/knowledge/docs/:docId'],
  ['PATCH', '/api/mail/accounts/:accountId'],
  ['PATCH', '/api/mail/accounts/:accountId/identities/:identityId'],
  ['PATCH', '/api/mail/accounts/:accountId/messages/:messageId'],
  ['PATCH', '/api/mail/accounts/:accountId/signatures/:signatureId'],
  ['PATCH', '/api/mail/labels/:labelId'],
  ['PATCH', '/api/mail/templates/:templateId'],
  ['PATCH', '/api/material-shortages/:id'],
  ['PATCH', '/api/operations/:id'],
  ['PATCH', '/api/order-reviews/:id'],
  ['PATCH', '/api/outsourcing-orders/:id'],
  ['PATCH', '/api/payable-recons/:id'],
  ['PATCH', '/api/positions/:id'],
  ['PATCH', '/api/process-routes/:id'],
  ['PATCH', '/api/process-routes/:routeId/steps'],
  ['PATCH', '/api/production-issues/:id'],
  ['PATCH', '/api/purchase-orders/:id'],
  ['PATCH', '/api/purchase-requests/:id'],
  ['PATCH', '/api/purchase-returns/:id'],
  ['PATCH', '/api/quality/feedbacks/:feedbackId'],
  ['PATCH', '/api/quality/wechat-groups/:id'],
  ['PATCH', '/api/quotation-formulas/:id'],
  ['PATCH', '/api/quotation-params/:id'],
  ['PATCH', '/api/quotations/:id'],
  ['PATCH', '/api/receivable-recons/:id'],
  ['PATCH', '/api/report-rules/:code'],
  ['PATCH', '/api/settings/notification-rules/:id'],
  ['PATCH', '/api/settings/precision'],
  ['PATCH', '/api/settings/reminder-days'],
  ['PATCH', '/api/settings/company-info'],
  ['PATCH', '/api/sale-invoice-records/:id'],
  ['PATCH', '/api/sales-flow-stages/:id'],
  ['PATCH', '/api/sales-orders/:id'],
  ['PATCH', '/api/sales-targets/:id'],
  ['PATCH', '/api/sales-returns/:id'],
  ['PATCH', '/api/shifts/:id'],
  ['PATCH', '/api/stock-docs/:id'],
  ['PATCH', '/api/stocktakings/:id'],
  ['PATCH', '/api/suppliers/:id'],
  ['PATCH', '/api/suppliers/:id/contacts/:contactId'],
  ['PATCH', '/api/supplier-quotations/:id'],
  ['PATCH', '/api/transfers/:id'],
  ['PATCH', '/api/units/:code'],
  ['PATCH', '/api/users/:userId'],
  ['PATCH', '/api/users/me/preferences'],
  ['PATCH', '/api/warehouses/:id'],
  ['PATCH', '/api/work-centers/:id'],
  ['PATCH', '/api/work-reports/:id'],
  ['POST', '/api/agents/chatAttachments'],
  ['POST', '/api/agents/checkConnection'],
  ['POST', '/api/agents/checkModel'],
  ['POST', '/api/agents/conversations'],
  ['POST', '/api/agents/conversations/:conversationId/approval'],
  ['POST', '/api/agents/conversations/:conversationId/finalize'],
  ['POST', '/api/agents/conversations/:conversationId/links'],
  ['POST', '/api/agents/conversations/:conversationId/markRead'],
  ['POST', '/api/agents/conversations/:conversationId/markSeen'],
  ['POST', '/api/agents/conversations/:conversationId/messages'],
  ['POST', '/api/agents/conversations/:conversationId/messages/:messageId/withdraw'],
  ['POST', '/api/agents/conversations/:conversationId/queue'],
  ['POST', '/api/agents/conversations/:conversationId/resend'],
  ['POST', '/api/agents/conversations/:conversationId/stop'],
  ['POST', '/api/agents/conversations/:conversationId/switchAgent'],
  ['POST', '/api/agents/conversations/:conversationId/switchRunner'],
  ['POST', '/api/agents/discoverModels'],
  ['POST', '/api/agents/dist/downloadTokens'],
  ['POST', '/api/agents/runRequests/:requestId/confirm'],
  ['POST', '/api/agents/runRequests/:requestId/reject'],
  ['POST', '/api/agents/runRequests/:requestId/runAsMe'],
  ['POST', '/api/agents/runRequests/:requestId/withdraw'],
  ['POST', '/api/agents/runnerAgents'],
  ['POST', '/api/agents/runners/:runnerId/quota/clear'],
  ['POST', '/api/agents/runners/:runnerId/revoke'],
  ['POST', '/api/agents/runners/claim'],
  ['POST', '/api/agents/runners/diagnostics/:requestId'],
  ['POST', '/api/agents/runners/heartbeat'],
  ['POST', '/api/agents/runners/jobs/:jobId/cancelAck'],
  ['POST', '/api/agents/runners/jobs/:jobId/complete'],
  ['POST', '/api/agents/runners/jobs/:jobId/events'],
  ['POST', '/api/agents/runners/jobs/:jobId/fail'],
  ['POST', '/api/agents/runners/jobs/:jobId/lease'],
  ['POST', '/api/agents/runners/jobs/:jobId/start'],
  ['POST', '/api/agents/runners/register'],
  ['POST', '/api/agents/runners/registrationTokens'],
  ['POST', '/api/agents/runners/runs/:runId/cancelAck'],
  ['POST', '/api/agents/runners/runs/:runId/complete'],
  ['POST', '/api/agents/runners/runs/:runId/events'],
  ['POST', '/api/agents/runners/runs/:runId/fail'],
  ['POST', '/api/agents/runners/runs/:runId/gitCredentials'],
  ['POST', '/api/agents/runners/runs/:runId/lease'],
  ['POST', '/api/agents/runners/runs/:runId/npmCredentials'],
  ['POST', '/api/agents/runners/runs/:runId/start'],
  ['POST', '/api/agents/runners/workspaces'],
  ['POST', '/api/agents/runs/:runId/cancel'],
  ['POST', '/api/agents/runs/:runId/retry'],
  ['POST', '/api/agents/runs/current/conversation/askOwner'],
  ['POST', '/api/agents/services'],
  ['POST', '/api/agents/skills'],
  ['POST', '/api/agents/skills/:skillId/versions/:version/restore'],
  ['POST', '/api/agents/skills/import'],
  ['POST', '/api/agents/skills/uploads'],
  ['POST', '/api/agents/variables/:scopeKind/:scopeId/reveal'],
  ['POST', '/api/agents/workspaces/:subjectKind/:subjectId/reset'],
  ['POST', '/api/apiKeys'],
  ['POST', '/api/apiKeys/:keyId/rotate'],
  ['POST', '/api/application-api-keys/accounts'],
  ['POST', '/api/application-api-keys/accounts/:userId/keys'],
  ['POST', '/api/application-api-keys/accounts/:userId/keys/:keyId/rotate'],
  ['POST', '/api/approvals'],
  ['POST', '/api/approvals/:id/abort'],
  ['POST', '/api/approvals/:id/assign'],
  ['POST', '/api/approvals/:id/withdraw'],
  ['POST', '/api/approvals/tasks/:id/add-sign'],
  ['POST', '/api/approvals/tasks/:id/approve'],
  ['POST', '/api/approvals/tasks/:id/delegate'],
  ['POST', '/api/approvals/tasks/:id/reject'],
  ['POST', '/api/approvals/tasks/:id/return'],
  ['POST', '/api/authorization/defaultAccess'],
  ['POST', '/api/authorization/defaultAccess/subjects/:type/resolve'],
  ['POST', '/api/authorization/inspector/batchDecide'],
  ['POST', '/api/authorization/inspector/decide'],
  ['POST', '/api/authorization/inspector/subjects/:type/resolve'],
  ['POST', '/api/authorization/permissionSets'],
  ['POST', '/api/authorization/permissionSets/:key/assignments'],
  ['POST', '/api/authorization/permissionSets/subjects/:type/resolve'],
  ['POST', '/api/authorization/restrictionRules'],
  ['POST', '/api/authorization/restrictionRules/subjects/:type/resolve'],
  ['POST', '/api/authorization/sharingRules'],
  ['POST', '/api/authorization/sharingRules/subjects/:type/resolve'],
  ['POST', '/api/biz-dict/entries'],
  ['POST', '/api/biz-dict/entries/reorder'],
  ['POST', '/api/boms'],
  ['POST', '/api/boms/:id/copy'],
  ['POST', '/api/boms/:id/void'],
  ['POST', '/api/customers'],
  ['POST', '/api/customers/:id/addresses'],
  ['POST', '/api/customers/:id/contacts'],
  ['POST', '/api/customers/:id/contact-records'],
  ['POST', '/api/defect-items'],
  ['POST', '/api/work-time-settings'],
  ['POST', '/api/departments'],
  ['POST', '/api/departments/:id/activate'],
  ['POST', '/api/departments/:id/deactivate'],
  ['POST', '/api/departments/:id/members'],
  ['POST', '/api/departments/:id/members/:userId/primary'],
  ['POST', '/api/departments/:id/merge'],
  ['POST', '/api/departments/members/transfer'],
  ['POST', '/api/doc-files'],
  ['POST', '/api/doc-print/:docType/:docNo/print-mark'],
  // R-080 一期第二片：更正申请发起与撤回，两个写端点各一行。
  ['POST', '/api/document-corrections'],
  ['POST', '/api/document-corrections/:id/withdraw'],
  ['POST', '/api/employees'],
  ['POST', '/api/employees/:userId/leave'],
  ['POST', '/api/employees/:userId/rehire'],
  ['POST', '/api/employees/link'],
  ['POST', '/api/expenses'],
  ['POST', '/api/expenses/:id/confirm'],
  ['POST', '/api/expenses/:id/void'],
  ['POST', '/api/finance-requests'],
  ['POST', '/api/finance-requests/:id/create-expense'],
  ['POST', '/api/finance-requests/:id/submit'],
  ['POST', '/api/finance-requests/:id/void'],
  ['POST', '/api/foundation/countRecords'],
  ['POST', '/api/foundation/ensureScan'],
  ['POST', '/api/foundation/refresh'],
  ['POST', '/api/imports/:kind/commit'],
  ['POST', '/api/imports/:kind/dry-run'],
  ['POST', '/api/imports/:kind/parse'],
  ['POST', '/api/income-records'],
  ['POST', '/api/income-records/:id/confirm'],
  ['POST', '/api/income-records/:id/void'],
  ['POST', '/api/inspections'],
  ['POST', '/api/inspections/:id/complete'],
  ['POST', '/api/inspections/:id/revoke-complete'],
  ['POST', '/api/inspections/:id/void'],
  ['POST', '/api/internal-production-orders'],
  ['POST', '/api/internal-production-orders/:id/complete'],
  ['POST', '/api/internal-production-orders/:id/issue'],
  ['POST', '/api/invoice-receipts'],
  ['POST', '/api/invoice-receipts/:id/confirm'],
  ['POST', '/api/invoice-receipts/:id/void'],
  ['POST', '/api/item-categories'],
  ['POST', '/api/items'],
  // RS-ITM-006：行末「复制」新端点，单独接操作记录。
  ['POST', '/api/items/:id/copy'],
  ['POST', '/api/job-grades'],
  ['POST', '/api/knowledge/docs'],
  ['POST', '/api/knowledge/docs/:docId/archive'],
  ['POST', '/api/knowledge/docs/:docId/move'],
  ['POST', '/api/knowledge/docs/:docId/reparse'],
  ['POST', '/api/knowledge/docs/:docId/replaceFile'],
  ['POST', '/api/knowledge/docs/:docId/restore'],
  ['POST', '/api/knowledge/docs/:docId/verify'],
  ['POST', '/api/knowledge/docs/upload'],
  ['POST', '/api/knowledge/proposals'],
  ['POST', '/api/knowledge/proposals/:proposalId/accept'],
  ['POST', '/api/knowledge/proposals/:proposalId/reject'],
  ['POST', '/api/knowledge/proposals/:proposalId/withdraw'],
  ['POST', '/api/knowledge/proposals/upload'],
  ['POST', '/api/knowledge/tickets/:ticketId/redeem'],
  ['POST', '/api/label-templates'],
  ['POST', '/api/label-templates/:id/default'],
  ['POST', '/api/mail/accounts/:accountId/messages/:messageId/modifyLabels'],
  ['POST', '/api/mail/accounts/:accountId/messages/:messageId/move'],
  ['POST', '/api/mail/accounts/:accountId/messages/:messageId/resolveDraftConflict'],
  ['POST', '/api/mail/accounts/:accountId/messages/:messageId/retryContent'],
  ['POST', '/api/mail/accounts/:accountId/signatures'],
  ['POST', '/api/mail/accounts/:accountId/sync'],
  ['POST', '/api/mail/accounts/connect'],
  ['POST', '/api/mail/attachments'],
  ['POST', '/api/mail/authorizations'],
  ['POST', '/api/mail/labels'],
  ['POST', '/api/mail/management/messages/batchApply'],
  ['POST', '/api/mail/messages/saveDraft'],
  ['POST', '/api/mail/messages/send'],
  ['POST', '/api/mail/messages/sendBulk'],
  ['POST', '/api/mail/submissions/:submissionId/cancel'],
  ['POST', '/api/mail/submissions/:submissionId/retry'],
  ['POST', '/api/mail/syncRuns/:syncRunId/cancel'],
  ['POST', '/api/mail/syncRuns/:syncRunId/retry'],
  ['POST', '/api/mail/templates'],
  ['POST', '/api/material-returns'],
  ['POST', '/api/material-returns/:id/post'],
  ['POST', '/api/material-returns/:id/void'],
  ['POST', '/api/material-shortages'],
  ['POST', '/api/material-shortages/:id/convert'],
  ['POST', '/api/material-shortages/:id/void'],
  ['POST', '/api/notificationInApp/messages/:messageId/markRead'],
  ['POST', '/api/notificationInApp/messages/:messageId/markUnread'],
  ['POST', '/api/notificationInApp/messages/markAllRead'],
  ['POST', '/api/notifications/templates/:templateId/preview'],
  ['POST', '/api/operation-prices'],
  ['POST', '/api/operations'],
  ['POST', '/api/operations/bulk-update'],
  ['POST', '/api/operations/import'],
  ['POST', '/api/operations/reorder'],
  ['POST', '/api/order-reviews'],
  ['POST', '/api/order-reviews/:id/confirm'],
  ['POST', '/api/order-reviews/:id/submit'],
  ['POST', '/api/order-reviews/:id/void'],
  ['POST', '/api/outsourcing-orders'],
  ['POST', '/api/outsourcing-orders/:id/complete'],
  ['POST', '/api/outsourcing-orders/:id/void'],
  ['POST', '/api/payable-recons'],
  ['POST', '/api/payable-recons/:id/confirm'],
  ['POST', '/api/payable-recons/:id/void'],
  ['POST', '/api/positions'],
  ['POST', '/api/process-documents'],
  ['POST', '/api/process-documents/:id/changes'],
  ['POST', '/api/process-documents/:id/disable'],
  ['POST', '/api/process-routes'],
  ['POST', '/api/product-units/:id/void'],
  ['POST', '/api/production-issues'],
  ['POST', '/api/production-issues/:id/post'],
  ['POST', '/api/production-issues/:id/void'],
  ['POST', '/api/purchase-orders'],
  ['POST', '/api/purchase-orders/:id/cancel'],
  ['POST', '/api/purchase-orders/:id/create-receipt'],
  ['POST', '/api/purchase-orders/:id/mark-printed'],
  ['POST', '/api/purchase-orders/:id/submit'],
  ['POST', '/api/purchase-requests'],
  ['POST', '/api/purchase-requests/:id/create-order'],
  ['POST', '/api/purchase-requests/:id/lines'],
  ['POST', '/api/purchase-requests/:id/submit'],
  ['POST', '/api/purchase-requests/:id/void'],
  ['POST', '/api/purchase-requests/:id/withdraw'],
  ['POST', '/api/purchase-returns'],
  ['POST', '/api/purchase-returns/:id/post'],
  ['POST', '/api/purchase-returns/:id/void'],
  ['POST', '/api/quality/ask'],
  ['POST', '/api/quality/feedback-files'],
  ['POST', '/api/quality/feedbacks'],
  ['POST', '/api/quality/wechat-groups'],
  ['POST', '/api/quality/feedbacks/:feedbackId/discard'],
  ['POST', '/api/quality/intake'],
  ['POST', '/api/quality/screenings/:screeningId/dispatch'],
  ['POST', '/api/quality/screenings/:screeningId/review'],
  ['POST', '/api/quality/screenings/:screeningId/triage'],
  ['POST', '/api/quality/tickets/:ticketId/assignee'],
  ['POST', '/api/quality/tickets/:ticketId/transitions'],
  ['POST', '/api/quotation-formulas'],
  ['POST', '/api/quotation-params'],
  ['POST', '/api/quotations'],
  ['POST', '/api/quotations/:id/confirm'],
  ['POST', '/api/quotations/:id/create-sales-order'],
  ['POST', '/api/quotations/:id/void'],
  ['POST', '/api/receivable-recons'],
  ['POST', '/api/receivable-recons/:id/append-returns'],
  ['POST', '/api/receivable-recons/:id/confirm'],
  ['POST', '/api/receivable-recons/:id/void'],
  ['POST', '/api/reports/:key/export'],
  ['POST', '/api/reports/:key/favorite'],
  ['POST', '/api/reports/:key/run'],
  ['POST', '/api/settings/notification-rules'],
  ['POST', '/api/sale-invoice-records'],
  ['POST', '/api/sale-invoice-records/:id/confirm'],
  ['POST', '/api/sale-invoice-records/:id/void'],
  ['POST', '/api/sales-flow-stages'],
  ['POST', '/api/sales-orders'],
  ['POST', '/api/sales-orders/:id/cancel'],
  ['POST', '/api/sales-orders/:id/copy'],
  ['POST', '/api/sales-orders/:id/create-issue'],
  ['POST', '/api/sales-orders/:id/customer-confirmation'],
  ['POST', '/api/sales-orders/:id/submit'],
  ['POST', '/api/sales-orders/:id/withdraw-submit'],
  ['POST', '/api/sales-returns'],
  ['POST', '/api/sales-returns/:id/post'],
  ['POST', '/api/sales-returns/:id/void'],
  ['POST', '/api/sales-targets'],
  ['POST', '/api/scheduler/schedules/:scheduleId/disable'],
  ['POST', '/api/scheduler/schedules/:scheduleId/enable'],
  ['POST', '/api/shifts'],
  ['POST', '/api/shifts/:id/copy'],
  ['POST', '/api/shifts/:id/activate'],
  ['POST', '/api/shifts/:id/deactivate'],
  ['POST', '/api/stock-docs'],
  ['POST', '/api/stock-docs/:id/oqc-waive'],
  ['POST', '/api/stock-docs/:id/post'],
  ['POST', '/api/stock-docs/:id/submit-approval'],
  ['POST', '/api/stock-docs/:id/void'],
  ['POST', '/api/stocktakings'],
  ['POST', '/api/stocktakings/:id/finish'],
  ['POST', '/api/stocktakings/:id/void'],
  ['POST', '/api/suppliers'],
  ['POST', '/api/suppliers/:id/contacts'],
  ['POST', '/api/supplier-quotations'],
  ['POST', '/api/supplier-quotations/:id/void'],
  ['POST', '/api/transfers'],
  ['POST', '/api/transfers/:id/post'],
  ['POST', '/api/transfers/:id/void'],
  ['POST', '/api/units'],
  ['POST', '/api/users'],
  ['POST', '/api/users/:userId/disable'],
  ['POST', '/api/users/:userId/enable'],
  ['POST', '/api/users/:userId/resetPassword'],
  ['POST', '/api/users/:userId/revokeSessions'],
  ['POST', '/api/users/invitations'],
  ['POST', '/api/users/invitations/:invitationId/resend'],
  ['POST', '/api/users/invitations/accept'],
  ['POST', '/api/users/invitations/lookup'],
  ['POST', '/api/warehouses'],
  ['POST', '/api/work-centers'],
  ['POST', '/api/work-orders'],
  ['POST', '/api/work-orders/:id/close'],
  ['POST', '/api/work-orders/:id/complete'],
  ['POST', '/api/work-orders/:id/copy'],
  ['POST', '/api/work-orders/:id/fqc-and-receive'],
  ['POST', '/api/work-orders/:id/online'],
  ['POST', '/api/work-orders/:id/operations/:operationId/reopen'],
  ['POST', '/api/work-orders/:id/product-units'],
  ['POST', '/api/work-reports'],
  ['POST', '/api/work-reports/:id/post'],
  ['PUT', '/api/agents/conversations/:conversationId/shares/:userId'],
  ['PUT', '/api/agents/prices'],
  ['PUT', '/api/agents/skillAttachments/:scopeKind/:scopeId'],
  ['PUT', '/api/agents/variables/:scopeKind/:scopeId/:variableName'],
  ['PUT', '/api/application-api-keys/accounts/:userId/roles'],
  ['PUT', '/api/i18n/locale'],
  ['PUT', '/api/knowledge/docs/:docId/permissions'],
  ['PUT', '/api/quality/routing-rules'],
  ['PUT', '/api/users/:userId/roleScopes/:scope'],
  ['PUT', '/api/users/me/preferences/:key'],
];

function deriveDocType(path: string): string {
  const parts = path.replace(/^\/api\//u, '').split('/');
  return parts[0] ?? '';
}

function deriveAction(method: WriteMethod, path: string): string {
  if (method === 'DELETE') return 'delete';
  if (method === 'PUT') return 'replace';
  const tail = path.split('/').filter(Boolean).at(-1);
  if (tail && !tail.startsWith(':') && tail !== 'api') return tail.replaceAll('-', '_');
  return method === 'POST' ? 'create' : 'update';
}

/** 已接入的一行：动作码按业务语义，白名单与敏感字段逐端点填。 */
type WiredRow = Pick<
  WriteEndpointRegistration,
  'docType' | 'action' | 'whitelist' | 'sensitiveFields' | 'via' | 'docIdParam'
>;
const wiredRow = (
  docType: string, action: string,
  whitelist: readonly string[], sensitiveFields: readonly string[],
  via?: 'fallback' | 'explicit', docIdParam?: string,
): WiredRow => ({
  docType, action, whitelist, sensitiveFields,
  ...(via === undefined ? {} : { via }),
  ...(docIdParam === undefined ? {} : { docIdParam }),
});

const FINANCE_DOC_WHITELIST = [
  'expenseDate', 'invoiceDate', 'incomeDate', 'amount', 'totalAmount', 'typeCode',
  'fundAccountCode', 'projectCode', 'remark', 'status', 'bindMode',
] as const;
const EXPENSE_SENSITIVE_FIELDS = [
  'payeeName', 'payeeAccountNo', 'payeeBankName', 'payeeBankCode',
  'issuerName', 'invoiceNo', 'handlerUserId',
] as const;
const DOC_SENSITIVE_FIELDS = ['payerName', 'invoiceToName', 'invoiceNo', 'handlerUserId'] as const;
const RECON_WHITE_FIELDS = ['reconDate', 'expectedPayDate', 'periodAmount', 'remark', 'status', 'projectCode'] as const;
const RECON_SENSITIVE_FIELDS = ['contactName', 'phone', 'handlerUserId'] as const;
const REPORT_WHITE_FIELDS = ['reportKey', 'favorite', 'rowCount'] as const;

/** 接入批次④（财务类）：29 行（R-138 加 append-returns）。其他批次各建各的表，不要往这张里加。 */
const FINANCE_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['DELETE /api/reports/:key/favorite', wiredRow('reports', 'unfavorite', REPORT_WHITE_FIELDS, [])],
  ['PATCH /api/expenses/:id', wiredRow('expenses', 'update', FINANCE_DOC_WHITELIST, EXPENSE_SENSITIVE_FIELDS)],
  ['PATCH /api/income-records/:id', wiredRow('incomeRecords', 'update', FINANCE_DOC_WHITELIST, DOC_SENSITIVE_FIELDS)],
  ['PATCH /api/invoice-receipts/:id', wiredRow('invoiceReceipts', 'update', FINANCE_DOC_WHITELIST, EXPENSE_SENSITIVE_FIELDS)],
  ['PATCH /api/payable-recons/:id', wiredRow('payableRecons', 'update', RECON_WHITE_FIELDS, RECON_SENSITIVE_FIELDS)],
  ['PATCH /api/receivable-recons/:id', wiredRow('receivableRecons', 'update', RECON_WHITE_FIELDS, RECON_SENSITIVE_FIELDS)],
  ['PATCH /api/sale-invoice-records/:id', wiredRow('saleInvoiceRecords', 'update', FINANCE_DOC_WHITELIST, DOC_SENSITIVE_FIELDS)],
  ['POST /api/expenses', wiredRow('expenses', 'create', FINANCE_DOC_WHITELIST, EXPENSE_SENSITIVE_FIELDS)],
  ['POST /api/expenses/:id/confirm', wiredRow('expenses', 'confirm', FINANCE_DOC_WHITELIST, EXPENSE_SENSITIVE_FIELDS)],
  ['POST /api/expenses/:id/void', wiredRow('expenses', 'void', FINANCE_DOC_WHITELIST, EXPENSE_SENSITIVE_FIELDS)],
  ['POST /api/income-records', wiredRow('incomeRecords', 'create', FINANCE_DOC_WHITELIST, DOC_SENSITIVE_FIELDS)],
  ['POST /api/income-records/:id/confirm', wiredRow('incomeRecords', 'confirm', FINANCE_DOC_WHITELIST, DOC_SENSITIVE_FIELDS)],
  ['POST /api/income-records/:id/void', wiredRow('incomeRecords', 'void', FINANCE_DOC_WHITELIST, DOC_SENSITIVE_FIELDS)],
  ['POST /api/invoice-receipts', wiredRow('invoiceReceipts', 'create', FINANCE_DOC_WHITELIST, EXPENSE_SENSITIVE_FIELDS)],
  ['POST /api/invoice-receipts/:id/confirm', wiredRow('invoiceReceipts', 'confirm', FINANCE_DOC_WHITELIST, EXPENSE_SENSITIVE_FIELDS)],
  ['POST /api/invoice-receipts/:id/void', wiredRow('invoiceReceipts', 'void', FINANCE_DOC_WHITELIST, EXPENSE_SENSITIVE_FIELDS)],
  ['POST /api/payable-recons', wiredRow('payableRecons', 'create', RECON_WHITE_FIELDS, RECON_SENSITIVE_FIELDS)],
  ['POST /api/payable-recons/:id/confirm', wiredRow('payableRecons', 'confirm', RECON_WHITE_FIELDS, RECON_SENSITIVE_FIELDS)],
  ['POST /api/payable-recons/:id/void', wiredRow('payableRecons', 'void', RECON_WHITE_FIELDS, RECON_SENSITIVE_FIELDS)],
  ['POST /api/receivable-recons', wiredRow('receivableRecons', 'create', RECON_WHITE_FIELDS, RECON_SENSITIVE_FIELDS)],
  ['POST /api/receivable-recons/:id/append-returns', wiredRow('receivableRecons', 'append-return', [...RECON_WHITE_FIELDS, 'returnDocNos', 'returnAmount'], RECON_SENSITIVE_FIELDS)],
  ['POST /api/receivable-recons/:id/confirm', wiredRow('receivableRecons', 'confirm', RECON_WHITE_FIELDS, RECON_SENSITIVE_FIELDS)],
  ['POST /api/receivable-recons/:id/void', wiredRow('receivableRecons', 'void', RECON_WHITE_FIELDS, RECON_SENSITIVE_FIELDS)],
  ['POST /api/reports/:key/export', wiredRow('reports', 'export', REPORT_WHITE_FIELDS, [])],
  ['POST /api/reports/:key/favorite', wiredRow('reports', 'favorite', REPORT_WHITE_FIELDS, [])],
  ['POST /api/reports/:key/run', wiredRow('reports', 'run', REPORT_WHITE_FIELDS, [])],
  ['POST /api/sale-invoice-records', wiredRow('saleInvoiceRecords', 'create', FINANCE_DOC_WHITELIST, DOC_SENSITIVE_FIELDS)],
  ['POST /api/sale-invoice-records/:id/confirm', wiredRow('saleInvoiceRecords', 'confirm', FINANCE_DOC_WHITELIST, DOC_SENSITIVE_FIELDS)],
  ['POST /api/sale-invoice-records/:id/void', wiredRow('saleInvoiceRecords', 'void', FINANCE_DOC_WHITELIST, DOC_SENSITIVE_FIELDS)],
]);


const ORDERS_DOC_WHITELIST = [
  'quoteDate', 'validUntil', 'warehouseId', 'customerId', 'projectCode',
  'settlementCode', 'customerOrderNo', 'discountAmount',
] as const;
const ORDERS_LINE_WHITELIST = [...ORDERS_DOC_WHITELIST, 'lineCount'] as const;
const ORDER_HEADER_WHITELIST = [
  'orderDate', 'remark', 'warehouseId', 'projectCode',
  'settlementCode', 'customerOrderNo', 'discountAmount',
] as const;
const ORDER_CREATE_WHITELIST = [...ORDER_HEADER_WHITELIST, 'lineCount'] as const;
/** G21：订单修改记录明细行改动与重算后的合计；价格列仍按读取时的价格动作裁剪。 */
const ORDER_UPDATE_LINE_WHITELIST = [
  'lineCount',
  'lines',
  'totalQty',
  'taxIncludedTotal',
  'taxExcludedTotal',
  'taxTotal',
  'payableTotal',
] as const;
const ORDER_SENSITIVE_FIELDS = [
  'contactPhone', 'deliveryAddress', 'contactName', 'handlerUserId',
] as const;
const STATUS_WHITELIST = ['status'] as const;
const SUBMIT_WHITELIST = ['status', 'submittedAt'] as const;
const INTERNAL_WHITELIST = ['demandDate', 'remark', 'plannedQty', 'note', 'status'] as const;
const INTERNAL_SENSITIVE_FIELDS = ['productionDepartmentId', 'productionUserId'] as const;
const REVIEW_WHITELIST = ['status', 'confirmedDeliveryDate', 'note'] as const;

/**
 * 接入批次①（订单类）：报价单、采购/销售订单、订单评审、内部生产单，共 23 行。
 * 订单取消端点按单据状态分两个动作码：草稿放弃记 abandonDraft（不要原因），
 * 已提交订单取消记 cancel（必填原因，由 recordOperation 守）；登记行记终态动作 cancel。
 * 报价单 / 订单评审的 void 现已接 reason 入参，不再是固定串。
 */
const ORDERS_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['PATCH /api/quotations/:id', wiredRow('quotations', 'update', ORDERS_DOC_WHITELIST, ORDER_SENSITIVE_FIELDS)],
  ['POST /api/quotations', wiredRow('quotations', 'create', ORDERS_LINE_WHITELIST, ORDER_SENSITIVE_FIELDS)],
  ['POST /api/quotations/:id/confirm', wiredRow('quotations', 'confirm', ['status', 'lineCosts'], [])],
  ['POST /api/quotations/:id/create-sales-order', wiredRow('quotations', 'convert', ['status', 'convertedOrderId'], [])],
  ['POST /api/quotations/:id/void', wiredRow('quotations', 'void', STATUS_WHITELIST, [])],
  ['PATCH /api/purchase-orders/:id', wiredRow('purchaseOrders', 'update', [...ORDER_HEADER_WHITELIST, ...ORDER_UPDATE_LINE_WHITELIST, 'supplierId'], ORDER_SENSITIVE_FIELDS)],
  ['POST /api/purchase-orders', wiredRow('purchaseOrders', 'create', [...ORDER_CREATE_WHITELIST, 'supplierId'], ORDER_SENSITIVE_FIELDS)],
  // 草稿放弃走 abandonDraft（不要求原因）；这里登记的是已提交订单取消的终态动作。
  ['POST /api/purchase-orders/:id/cancel', wiredRow('purchaseOrders', 'cancel', STATUS_WHITELIST, [])],
  ['POST /api/purchase-orders/:id/create-receipt', wiredRow('purchaseOrders', 'create', ['stockDocId'], [])],
  // RS-PUR-023（#805）：只改 printStatus 一列，不接任何打印功能。
  ['POST /api/purchase-orders/:id/mark-printed', wiredRow('purchaseOrders', 'update', ['printStatus'], [])],
  ['POST /api/purchase-orders/:id/submit', wiredRow('purchaseOrders', 'submit', SUBMIT_WHITELIST, [])],
  ['PATCH /api/sales-orders/:id', wiredRow('salesOrders', 'update', [...ORDER_HEADER_WHITELIST, ...ORDER_UPDATE_LINE_WHITELIST, 'customerId'], ORDER_SENSITIVE_FIELDS)],
  ['POST /api/sales-orders', wiredRow('salesOrders', 'create', [...ORDER_CREATE_WHITELIST, 'customerId'], ORDER_SENSITIVE_FIELDS)],
  // 草稿放弃走 abandonDraft（不要求原因）；这里登记的是已提交订单取消的终态动作。
  ['POST /api/sales-orders/:id/cancel', wiredRow('salesOrders', 'cancel', STATUS_WHITELIST, [])],
  ['POST /api/sales-orders/:id/create-issue', wiredRow('salesOrders', 'create', ['stockDocId'], [])],
  ['POST /api/sales-orders/:id/submit', wiredRow('salesOrders', 'submit', SUBMIT_WHITELIST, [])],
  ['PATCH /api/order-reviews/:id', wiredRow('orderReviews', 'update', REVIEW_WHITELIST, ['reviewerUserId'])],
  ['POST /api/order-reviews', wiredRow('orderReviews', 'create', REVIEW_WHITELIST, ['reviewerUserId'])],
  ['POST /api/order-reviews/:id/confirm', wiredRow('orderReviews', 'confirm', ['status', 'confirmedDeliveryDate'], [])],
  ['POST /api/order-reviews/:id/submit', wiredRow('orderReviews', 'submit', STATUS_WHITELIST, [])],
  ['POST /api/order-reviews/:id/void', wiredRow('orderReviews', 'void', STATUS_WHITELIST, [])],
  ['PATCH /api/internal-production-orders/:id', wiredRow('internalProductionOrders', 'update', INTERNAL_WHITELIST, INTERNAL_SENSITIVE_FIELDS)],
  ['POST /api/internal-production-orders', wiredRow('internalProductionOrders', 'create', INTERNAL_WHITELIST, INTERNAL_SENSITIVE_FIELDS)],
  ['POST /api/internal-production-orders/:id/issue', wiredRow('internalProductionOrders', 'issue', ['status', 'workOrderCount'], [])],
  // R-023 复刻补齐第三批：生产完成的动作码独立于下达。
  ['POST /api/internal-production-orders/:id/complete', wiredRow('internalProductionOrders', 'complete', ['status', 'workOrderCount'], [])],
]);


const STOCK_WHITELIST = [
  'itemId', 'qty', 'batchNo', 'warehouseId', 'remark', 'status',
] as const;
const STOCK_SENSITIVE_FIELDS = [
  'handlerUserId', 'takerUserId', 'takerDepartmentId', 'supervisorUserId',
  'handlerName', 'takerName', 'supervisorName', 'partnerName',
  'contactName', 'contactPhone', 'contactEmail', 'email', 'phone', 'mobile',
  'address', 'password', 'token', 'apiKey', 'idNumber', 'departmentId', 'jobNo',
] as const;

/** 接入批次③（库存类）：27 行。其他批次各建各的表，不要往这张里加。 */
const STOCK_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['PATCH /api/production-issues/:id', wiredRow('productionIssues', 'update', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['PATCH /api/purchase-returns/:id', wiredRow('purchaseReturns', 'update', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['PATCH /api/sales-returns/:id', wiredRow('salesReturns', 'update', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['PATCH /api/stock-docs/:id', wiredRow('stockDocs', 'update', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['PATCH /api/stocktakings/:id', wiredRow('stocktakings', 'update', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['PATCH /api/transfers/:id', wiredRow('transfers', 'update', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/material-returns', wiredRow('materialReturns', 'create', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/material-returns/:id/post', wiredRow('materialReturns', 'post', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/material-returns/:id/void', wiredRow('materialReturns', 'void', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/production-issues', wiredRow('productionIssues', 'create', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/production-issues/:id/post', wiredRow('productionIssues', 'post', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/production-issues/:id/void', wiredRow('productionIssues', 'void', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/purchase-returns', wiredRow('purchaseReturns', 'create', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/purchase-returns/:id/post', wiredRow('purchaseReturns', 'post', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/purchase-returns/:id/void', wiredRow('purchaseReturns', 'void', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/sales-returns', wiredRow('salesReturns', 'create', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/sales-returns/:id/post', wiredRow('salesReturns', 'post', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/sales-returns/:id/void', wiredRow('salesReturns', 'void', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/stock-docs', wiredRow('stockDocs', 'create', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/stock-docs/:id/post', wiredRow('stockDocs', 'post', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/stock-docs/:id/void', wiredRow('stockDocs', 'void', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/stocktakings', wiredRow('stocktakings', 'create', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/stocktakings/:id/finish', wiredRow('stocktakings', 'finish', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/stocktakings/:id/void', wiredRow('stocktakings', 'void', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/transfers', wiredRow('transfers', 'create', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/transfers/:id/post', wiredRow('transfers', 'post', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
  ['POST /api/transfers/:id/void', wiredRow('transfers', 'void', STOCK_WHITELIST, STOCK_SENSITIVE_FIELDS)],
]);


const ITEM_WHITELIST = [
  'code', 'name', 'spec', 'itemType', 'categoryCode', 'unitCode', 'status',
  'legacyCode', 'note', 'englishName', 'stockMin', 'stockMax', 'barcode',
  'brand', 'manufacturerModel', 'auxUnitCode', 'unitRatio', 'purchaseLeadDays',
  'description', 'imageFileIds', 'fileIds',
] as const;
const ITEM_SENSITIVE = ['basePurchasePrice', 'baseSalesPrice'] as const;
const CATEGORY_WHITELIST = ['id', 'code', 'name', 'parentId', 'sort', 'status'] as const;
const UNIT_WHITELIST = ['code', 'name', 'decimals', 'status'] as const;
const WAREHOUSE_WHITELIST = ['code', 'name', 'status', 'note'] as const;
const DICT_WHITELIST = ['dictType', 'code', 'name', 'sort', 'status', 'isDefault'] as const;
const BOM_WHITELIST = [
  'docNo', 'version', 'productId', 'isDefault', 'effectiveFrom',
  'effectiveTo', 'dailyOutput', 'status', 'remark',
] as const;
const DEFECT_WHITELIST = ['code', 'name', 'active'] as const;

/** 接入批次⑤（主数据）：22 行。其他批次各建各的表，不要往这张里加。 */
const MASTER_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['PATCH /api/biz-dict/entries/:id', wiredRow('bizDict', 'update', DICT_WHITELIST, [])],
  ['PATCH /api/boms/:id', wiredRow('boms', 'update', BOM_WHITELIST, [])],
  ['PATCH /api/defect-items/:id', wiredRow('defectItems', 'update', DEFECT_WHITELIST, [])],
  ['PATCH /api/item-categories/:id', wiredRow('itemCategories', 'update', CATEGORY_WHITELIST, [])],
  ['PATCH /api/items/:id', wiredRow('items', 'update', ITEM_WHITELIST, ITEM_SENSITIVE)],
  ['PATCH /api/units/:code', wiredRow('units', 'update', UNIT_WHITELIST, [])],
  ['PATCH /api/warehouses/:id', wiredRow('warehouses', 'update', WAREHOUSE_WHITELIST, [])],
  ['POST /api/biz-dict/entries', wiredRow('bizDict', 'create', DICT_WHITELIST, [])],
  ['POST /api/biz-dict/entries/reorder', wiredRow('bizDict', 'reorder', DICT_WHITELIST, [])],
  ['POST /api/boms', wiredRow('boms', 'create', BOM_WHITELIST, [])],
  ['POST /api/boms/:id/void', wiredRow('boms', 'void', BOM_WHITELIST, [])],
  ['POST /api/defect-items', wiredRow('defectItems', 'create', DEFECT_WHITELIST, [])],
  ['POST /api/item-categories', wiredRow('itemCategories', 'create', CATEGORY_WHITELIST, [])],
  ['POST /api/items', wiredRow('items', 'create', ITEM_WHITELIST, ITEM_SENSITIVE)],
  ['POST /api/units', wiredRow('units', 'create', UNIT_WHITELIST, [])],
  ['POST /api/warehouses', wiredRow('warehouses', 'create', WAREHOUSE_WHITELIST, [])],
]);

/** 接入批次⑥b（生产单据）：21 行。其他批次各建各的表，不要往这张里加。 */
const PRODUCTION_DOCS_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/work-orders', wiredRow('workOrders', 'create', ['planQty', 'demandDate', 'status', 'priority', 'remark'], [])],
  // R-023 复刻补齐第三批：复制的摘要只记数量、日期与状态；来源写在 reason 里。
  ['POST /api/work-orders/:id/copy', wiredRow('workOrders', 'copy', ['planQty', 'demandDate', 'status', 'priority', 'remark'], [])],
  ['POST /api/work-orders/:id/online', wiredRow('workOrders', 'online', ['planQty', 'demandDate', 'status', 'priority', 'remark'], [])],
  ['POST /api/work-orders/:id/complete', wiredRow('workOrders', 'complete', ['planQty', 'demandDate', 'status', 'priority', 'remark'], [])],
  ['POST /api/work-orders/:id/close', wiredRow('workOrders', 'close', ['planQty', 'demandDate', 'status', 'priority', 'remark'], [])],
  ['POST /api/work-orders/:id/operations/:operationId/reopen', wiredRow('workOrders', 'reopen', ['planQty', 'demandDate', 'status', 'priority', 'remark'], [])],
  ['POST /api/work-orders/:id/product-units', wiredRow('workOrders', 'generate', ['qty', 'status', 'unitCode', 'workOrderId'], [])],
  ['POST /api/work-reports', wiredRow('workReports', 'create', ['goodQty', 'badQty', 'reportedAt', 'status', 'shiftId'], ['employeeUserId'])],
  ['PATCH /api/work-reports/:id', wiredRow('workReports', 'update', ['goodQty', 'badQty', 'reportedAt', 'status', 'shiftId'], ['employeeUserId'])],
  ['POST /api/work-reports/:id/post', wiredRow('workReports', 'post', ['goodQty', 'badQty', 'reportedAt', 'status', 'shiftId'], ['employeeUserId'])],
  ['POST /api/outsourcing-orders', wiredRow('outsourcingOrders', 'create', ['recordDate', 'status', 'remark', 'sourceWarehouseId', 'targetWarehouseId'], ['processingFee', 'partnerId'])],
  ['PATCH /api/outsourcing-orders/:id', wiredRow('outsourcingOrders', 'update', ['recordDate', 'status', 'remark', 'sourceWarehouseId', 'targetWarehouseId'], ['processingFee', 'partnerId'])],
  ['POST /api/outsourcing-orders/:id/complete', wiredRow('outsourcingOrders', 'complete', ['recordDate', 'status', 'remark', 'sourceWarehouseId', 'targetWarehouseId'], ['processingFee', 'partnerId'])],
  ['POST /api/outsourcing-orders/:id/void', wiredRow('outsourcingOrders', 'void', ['recordDate', 'status', 'remark', 'sourceWarehouseId', 'targetWarehouseId'], ['processingFee', 'partnerId'])],
  ['POST /api/material-shortages', wiredRow('materialShortages', 'create', ['queryDate', 'status', 'sets'], [])],
  ['PATCH /api/material-shortages/:id', wiredRow('materialShortages', 'update', ['queryDate', 'status', 'sets'], [])],
  ['POST /api/material-shortages/:id/convert', wiredRow('materialShortages', 'convert', ['queryDate', 'status', 'sets'], [])],
  ['POST /api/material-shortages/:id/void', wiredRow('materialShortages', 'void', ['queryDate', 'status', 'sets'], [])],
  ['POST /api/product-units/:id/void', wiredRow('productUnits', 'void', ['status'], [])],
  ['PATCH /api/report-rules/:code', wiredRow('mesSettings', 'update', ['value'], [])],
  ['POST /api/doc-print/:docType/:docNo/print-mark', wiredRow('docPrint', 'printMark', ['printCount', 'lastPrintedAt'], ['lastPrintedBy'])],
  ['POST /api/doc-files', wiredRow('docFiles', 'upload', ['size', 'contentType'], ['name'])],
]);

/** 所有接入批次的表，按并入的先后排；新批次添在最后。 */

/** 接入批次⑦b/⑧（路由层兜底）：181 行，动作码和对象标识路径参数逐行写死。 */
const FALLBACK_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['DELETE /api/agents/chatAttachments/:attachmentId', wiredRow('agents', 'delete', [], [], 'fallback', 'attachmentId')],
  ['DELETE /api/agents/conversations/:conversationId', wiredRow('agents', 'delete', [], [], 'fallback', 'conversationId')],
  ['DELETE /api/agents/conversations/:conversationId/links/:linkId', wiredRow('agents', 'delete', [], [], 'fallback', 'linkId')],
  ['DELETE /api/agents/conversations/:conversationId/shares/:userId', wiredRow('agents', 'delete', [], [], 'fallback', 'userId')],
  ['DELETE /api/agents/runners/:runnerId', wiredRow('agents', 'delete', [], [], 'fallback', 'runnerId')],
  ['DELETE /api/agents/services/:serviceName', wiredRow('agents', 'delete', [], [], 'fallback', 'serviceName')],
  ['DELETE /api/agents/skills/:skillId', wiredRow('agents', 'delete', [], [], 'fallback', 'skillId')],
  ['DELETE /api/agents/variables/:scopeKind/:scopeId/:variableName', wiredRow('agents', 'delete', [], [], 'fallback', 'variableName')],
  ['DELETE /api/apiKeys/:keyId', wiredRow('apiKeys', 'deleteApiKey', [], [], 'fallback', 'keyId')],
  ['DELETE /api/application-api-keys/accounts/:userId/keys/:keyId', wiredRow('application-api-keys', 'deleteApiKey', [], [], 'fallback', 'keyId')],
  ['DELETE /api/authorization/defaultAccess/:key', wiredRow('authorization', 'deleteDefaultAccess', [], [], 'fallback', 'key')],
  ['DELETE /api/authorization/permissionSets/:key', wiredRow('authorization', 'deletePermissionSet', [], [], 'fallback', 'key')],
  ['DELETE /api/authorization/permissionSets/:key/assignments/:assignmentId', wiredRow('authorization', 'deletePermissionSetAssignment', [], [], 'fallback', 'assignmentId')],
  ['DELETE /api/authorization/restrictionRules/:key', wiredRow('authorization', 'deleteRestrictionRule', [], [], 'fallback', 'key')],
  ['DELETE /api/authorization/sharingRules/:key', wiredRow('authorization', 'deleteSharingRule', [], [], 'fallback', 'key')],
  ['DELETE /api/mail/accounts/:accountId', wiredRow('mail', 'delete', [], [], 'fallback', 'accountId')],
  ['DELETE /api/mail/accounts/:accountId/messages/:messageId', wiredRow('mail', 'delete', [], [], 'fallback', 'messageId')],
  ['DELETE /api/mail/accounts/:accountId/signatures/:signatureId', wiredRow('mail', 'delete', [], [], 'fallback', 'signatureId')],
  ['DELETE /api/mail/labels/:labelId', wiredRow('mail', 'delete', [], [], 'fallback', 'labelId')],
  ['DELETE /api/mail/templates/:templateId', wiredRow('mail', 'delete', [], [], 'fallback', 'templateId')],
  ['DELETE /api/notificationInApp/messages/:messageId', wiredRow('notificationInApp', 'delete', [], [], 'fallback', 'messageId')],
  ['DELETE /api/users/:userId', wiredRow('users', 'delete', [], [], 'fallback', 'userId')],
  ['DELETE /api/users/invitations/:invitationId', wiredRow('users', 'delete', [], [], 'fallback', 'invitationId')],
  ['DELETE /api/users/me/preferences/:key', wiredRow('users', 'delete', [], [], 'fallback', 'key')],
  ['PATCH /api/agents/:agentId', wiredRow('agents', 'update', [], [], 'fallback', 'agentId')],
  ['PATCH /api/agents/chatPreferences', wiredRow('agents', 'update', [], [], 'fallback')],
  ['PATCH /api/agents/chatSettings', wiredRow('agents', 'update', [], [], 'fallback')],
  ['PATCH /api/agents/conversations/:conversationId', wiredRow('agents', 'update', [], [], 'fallback', 'conversationId')],
  ['PATCH /api/agents/conversations/:conversationId/config', wiredRow('agents', 'update', [], [], 'fallback', 'conversationId')],
  ['PATCH /api/agents/runners/:runnerId', wiredRow('agents', 'update', [], [], 'fallback', 'runnerId')],
  ['PATCH /api/agents/runs/current/conversation', wiredRow('agents', 'update', [], [], 'fallback')],
  ['PATCH /api/agents/services/:serviceName', wiredRow('agents', 'update', [], [], 'fallback', 'serviceName')],
  ['PATCH /api/agents/skills/:skillId', wiredRow('agents', 'update', [], [], 'fallback', 'skillId')],
  ['PATCH /api/authorization/defaultAccess/:key', wiredRow('authorization', 'updateDefaultAccess', [], [], 'fallback', 'key')],
  ['PATCH /api/authorization/permissionSets/:key', wiredRow('authorization', 'updatePermissionSet', [], [], 'fallback', 'key')],
  ['PATCH /api/authorization/restrictionRules/:key', wiredRow('authorization', 'updateRestrictionRule', [], [], 'fallback', 'key')],
  ['PATCH /api/authorization/sharingRules/:key', wiredRow('authorization', 'updateSharingRule', [], [], 'fallback', 'key')],
  ['PATCH /api/knowledge/docs/:docId', wiredRow('knowledge', 'update', [], [], 'fallback', 'docId')],
  ['PATCH /api/mail/accounts/:accountId', wiredRow('mail', 'update', [], [], 'fallback', 'accountId')],
  ['PATCH /api/mail/accounts/:accountId/identities/:identityId', wiredRow('mail', 'update', [], [], 'fallback', 'identityId')],
  ['PATCH /api/mail/accounts/:accountId/messages/:messageId', wiredRow('mail', 'update', [], [], 'fallback', 'messageId')],
  ['PATCH /api/mail/accounts/:accountId/signatures/:signatureId', wiredRow('mail', 'update', [], [], 'fallback', 'signatureId')],
  ['PATCH /api/mail/labels/:labelId', wiredRow('mail', 'update', [], [], 'fallback', 'labelId')],
  ['PATCH /api/mail/templates/:templateId', wiredRow('mail', 'update', [], [], 'fallback', 'templateId')],
  ['PATCH /api/users/:userId', wiredRow('users', 'update', [], [], 'fallback', 'userId')],
  ['PATCH /api/users/me/preferences', wiredRow('users', 'update', [], [], 'fallback')],
  ['POST /api/agents/chatAttachments', wiredRow('agents', 'create', [], [], 'fallback')],
  ['POST /api/agents/checkConnection', wiredRow('agents', 'checkConnection', [], [], 'fallback')],
  ['POST /api/agents/checkModel', wiredRow('agents', 'checkModel', [], [], 'fallback')],
  ['POST /api/agents/conversations', wiredRow('agents', 'create', [], [], 'fallback')],
  ['POST /api/agents/conversations/:conversationId/approval', wiredRow('agents', 'create', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/conversations/:conversationId/finalize', wiredRow('agents', 'finalize', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/conversations/:conversationId/links', wiredRow('agents', 'create', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/conversations/:conversationId/markRead', wiredRow('agents', 'markRead', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/conversations/:conversationId/markSeen', wiredRow('agents', 'markSeen', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/conversations/:conversationId/messages', wiredRow('agents', 'create', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/conversations/:conversationId/messages/:messageId/withdraw', wiredRow('agents', 'withdraw', [], [], 'fallback', 'messageId')],
  ['POST /api/agents/conversations/:conversationId/queue', wiredRow('agents', 'create', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/conversations/:conversationId/resend', wiredRow('agents', 'resend', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/conversations/:conversationId/stop', wiredRow('agents', 'stop', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/conversations/:conversationId/switchAgent', wiredRow('agents', 'switchAgent', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/conversations/:conversationId/switchRunner', wiredRow('agents', 'switchRunner', [], [], 'fallback', 'conversationId')],
  ['POST /api/agents/discoverModels', wiredRow('agents', 'discoverModels', [], [], 'fallback')],
  ['POST /api/agents/dist/downloadTokens', wiredRow('agents', 'downloadTokens', [], [], 'fallback')],
  ['POST /api/agents/runRequests/:requestId/confirm', wiredRow('agents', 'confirm', [], [], 'fallback', 'requestId')],
  ['POST /api/agents/runRequests/:requestId/reject', wiredRow('agents', 'reject', [], [], 'fallback', 'requestId')],
  ['POST /api/agents/runRequests/:requestId/runAsMe', wiredRow('agents', 'runAsMe', [], [], 'fallback', 'requestId')],
  ['POST /api/agents/runRequests/:requestId/withdraw', wiredRow('agents', 'withdraw', [], [], 'fallback', 'requestId')],
  ['POST /api/agents/runnerAgents', wiredRow('agents', 'create', [], [], 'fallback')],
  ['POST /api/agents/runners/:runnerId/quota/clear', wiredRow('agents', 'clear', [], [], 'fallback', 'runnerId')],
  ['POST /api/agents/runners/:runnerId/revoke', wiredRow('agents', 'revoke', [], [], 'fallback', 'runnerId')],
  ['POST /api/agents/runners/claim', wiredRow('agents', 'claim', [], [], 'fallback')],
  ['POST /api/agents/runners/diagnostics/:requestId', wiredRow('agents', 'create', [], [], 'fallback', 'requestId')],
  ['POST /api/agents/runners/heartbeat', wiredRow('agents', 'heartbeat', [], [], 'fallback')],
  ['POST /api/agents/runners/jobs/:jobId/cancelAck', wiredRow('agents', 'cancelAck', [], [], 'fallback', 'jobId')],
  ['POST /api/agents/runners/jobs/:jobId/complete', wiredRow('agents', 'complete', [], [], 'fallback', 'jobId')],
  ['POST /api/agents/runners/jobs/:jobId/events', wiredRow('agents', 'create', [], [], 'fallback', 'jobId')],
  ['POST /api/agents/runners/jobs/:jobId/fail', wiredRow('agents', 'fail', [], [], 'fallback', 'jobId')],
  ['POST /api/agents/runners/jobs/:jobId/lease', wiredRow('agents', 'lease', [], [], 'fallback', 'jobId')],
  ['POST /api/agents/runners/jobs/:jobId/start', wiredRow('agents', 'start', [], [], 'fallback', 'jobId')],
  ['POST /api/agents/runners/register', wiredRow('agents', 'register', [], [], 'fallback')],
  ['POST /api/agents/runners/registrationTokens', wiredRow('agents', 'create', [], [], 'fallback')],
  ['POST /api/agents/runners/runs/:runId/cancelAck', wiredRow('agents', 'cancelAck', [], [], 'fallback', 'runId')],
  ['POST /api/agents/runners/runs/:runId/complete', wiredRow('agents', 'complete', [], [], 'fallback', 'runId')],
  ['POST /api/agents/runners/runs/:runId/events', wiredRow('agents', 'create', [], [], 'fallback', 'runId')],
  ['POST /api/agents/runners/runs/:runId/fail', wiredRow('agents', 'fail', [], [], 'fallback', 'runId')],
  ['POST /api/agents/runners/runs/:runId/gitCredentials', wiredRow('agents', 'create', [], [], 'fallback', 'runId')],
  ['POST /api/agents/runners/runs/:runId/lease', wiredRow('agents', 'lease', [], [], 'fallback', 'runId')],
  ['POST /api/agents/runners/runs/:runId/npmCredentials', wiredRow('agents', 'create', [], [], 'fallback', 'runId')],
  ['POST /api/agents/runners/runs/:runId/start', wiredRow('agents', 'start', [], [], 'fallback', 'runId')],
  ['POST /api/agents/runners/workspaces', wiredRow('agents', 'create', [], [], 'fallback')],
  ['POST /api/agents/runs/:runId/cancel', wiredRow('agents', 'cancel', [], [], 'fallback', 'runId')],
  ['POST /api/agents/runs/:runId/retry', wiredRow('agents', 'retry', [], [], 'fallback', 'runId')],
  ['POST /api/agents/runs/current/conversation/askOwner', wiredRow('agents', 'askOwner', [], [], 'fallback')],
  ['POST /api/agents/services', wiredRow('agents', 'create', [], [], 'fallback')],
  ['POST /api/agents/skills', wiredRow('agents', 'create', [], [], 'fallback')],
  ['POST /api/agents/skills/:skillId/versions/:version/restore', wiredRow('agents', 'restore', [], [], 'fallback', 'skillId')],
  ['POST /api/agents/skills/import', wiredRow('agents', 'import', [], [], 'fallback')],
  ['POST /api/agents/skills/uploads', wiredRow('agents', 'create', [], [], 'fallback')],
  ['POST /api/agents/variables/:scopeKind/:scopeId/reveal', wiredRow('agents', 'reveal', [], [], 'fallback', 'scopeId')],
  ['POST /api/agents/workspaces/:subjectKind/:subjectId/reset', wiredRow('agents', 'reset', [], [], 'fallback', 'subjectId')],
  ['POST /api/apiKeys', wiredRow('apiKeys', 'createApiKey', [], [], 'fallback')],
  ['POST /api/apiKeys/:keyId/rotate', wiredRow('apiKeys', 'rotateApiKey', [], [], 'fallback', 'keyId')],
  ['POST /api/application-api-keys/accounts', wiredRow('application-api-keys', 'createApiKeyAccount', [], [], 'fallback')],
  ['POST /api/application-api-keys/accounts/:userId/keys', wiredRow('application-api-keys', 'createApiKey', [], [], 'fallback', 'userId')],
  ['POST /api/application-api-keys/accounts/:userId/keys/:keyId/rotate', wiredRow('application-api-keys', 'rotateApiKey', [], [], 'fallback', 'keyId')],
  ['POST /api/authorization/defaultAccess', wiredRow('authorization', 'createDefaultAccess', [], [], 'fallback')],
  ['POST /api/authorization/defaultAccess/subjects/:type/resolve', wiredRow('authorization', 'resolveDefaultAccessSubjects', [], [], 'fallback', 'type')],
  ['POST /api/authorization/inspector/batchDecide', wiredRow('authorization', 'batchDecideAuthorization', [], [], 'fallback')],
  ['POST /api/authorization/inspector/decide', wiredRow('authorization', 'decideAuthorization', [], [], 'fallback')],
  ['POST /api/authorization/inspector/subjects/:type/resolve', wiredRow('authorization', 'resolveAuthorizationSubjects', [], [], 'fallback', 'type')],
  ['POST /api/authorization/permissionSets', wiredRow('authorization', 'createPermissionSet', [], [], 'fallback')],
  ['POST /api/authorization/permissionSets/:key/assignments', wiredRow('authorization', 'assignPermissionSet', [], [], 'fallback', 'key')],
  ['POST /api/authorization/permissionSets/subjects/:type/resolve', wiredRow('authorization', 'resolvePermissionSetSubjects', [], [], 'fallback', 'type')],
  ['POST /api/authorization/restrictionRules', wiredRow('authorization', 'createRestrictionRule', [], [], 'fallback')],
  ['POST /api/authorization/restrictionRules/subjects/:type/resolve', wiredRow('authorization', 'resolveRestrictionRuleSubjects', [], [], 'fallback', 'type')],
  ['POST /api/authorization/sharingRules', wiredRow('authorization', 'createSharingRule', [], [], 'fallback')],
  ['POST /api/authorization/sharingRules/subjects/:type/resolve', wiredRow('authorization', 'resolveSharingRuleSubjects', [], [], 'fallback', 'type')],
  ['POST /api/foundation/countRecords', wiredRow('foundation', 'countRecords', [], [], 'fallback')],
  ['POST /api/foundation/ensureScan', wiredRow('foundation', 'ensureScan', [], [], 'fallback')],
  ['POST /api/foundation/refresh', wiredRow('foundation', 'refresh', [], [], 'fallback')],
  ['POST /api/imports/:kind/commit', wiredRow('imports', 'commit', [], [], 'fallback', 'kind')],
  ['POST /api/imports/:kind/dry-run', wiredRow('imports', 'dry_run', [], [], 'fallback', 'kind')],
  ['POST /api/imports/:kind/parse', wiredRow('imports', 'parse', [], [], 'fallback', 'kind')],
  ['POST /api/knowledge/docs', wiredRow('knowledge', 'create', [], [], 'fallback')],
  ['POST /api/knowledge/docs/:docId/archive', wiredRow('knowledge', 'archive', [], [], 'fallback', 'docId')],
  ['POST /api/knowledge/docs/:docId/move', wiredRow('knowledge', 'move', [], [], 'fallback', 'docId')],
  ['POST /api/knowledge/docs/:docId/reparse', wiredRow('knowledge', 'reparse', [], [], 'fallback', 'docId')],
  ['POST /api/knowledge/docs/:docId/replaceFile', wiredRow('knowledge', 'replaceFile', [], [], 'fallback', 'docId')],
  ['POST /api/knowledge/docs/:docId/restore', wiredRow('knowledge', 'restore', [], [], 'fallback', 'docId')],
  ['POST /api/knowledge/docs/:docId/verify', wiredRow('knowledge', 'verify', [], [], 'fallback', 'docId')],
  ['POST /api/knowledge/docs/upload', wiredRow('knowledge', 'upload', [], [], 'fallback')],
  ['POST /api/knowledge/proposals', wiredRow('knowledge', 'create', [], [], 'fallback')],
  ['POST /api/knowledge/proposals/:proposalId/accept', wiredRow('knowledge', 'accept', [], [], 'fallback', 'proposalId')],
  ['POST /api/knowledge/proposals/:proposalId/reject', wiredRow('knowledge', 'reject', [], [], 'fallback', 'proposalId')],
  ['POST /api/knowledge/proposals/:proposalId/withdraw', wiredRow('knowledge', 'withdraw', [], [], 'fallback', 'proposalId')],
  ['POST /api/knowledge/proposals/upload', wiredRow('knowledge', 'upload', [], [], 'fallback')],
  ['POST /api/knowledge/tickets/:ticketId/redeem', wiredRow('knowledge', 'redeem', [], [], 'fallback', 'ticketId')],
  ['POST /api/mail/accounts/:accountId/messages/:messageId/modifyLabels', wiredRow('mail', 'modifyLabels', [], [], 'fallback', 'messageId')],
  ['POST /api/mail/accounts/:accountId/messages/:messageId/move', wiredRow('mail', 'move', [], [], 'fallback', 'messageId')],
  ['POST /api/mail/accounts/:accountId/messages/:messageId/resolveDraftConflict', wiredRow('mail', 'resolveDraftConflict', [], [], 'fallback', 'messageId')],
  ['POST /api/mail/accounts/:accountId/messages/:messageId/retryContent', wiredRow('mail', 'retryContent', [], [], 'fallback', 'messageId')],
  ['POST /api/mail/accounts/:accountId/signatures', wiredRow('mail', 'create', [], [], 'fallback', 'accountId')],
  ['POST /api/mail/accounts/:accountId/sync', wiredRow('mail', 'sync', [], [], 'fallback', 'accountId')],
  ['POST /api/mail/accounts/connect', wiredRow('mail', 'connect', [], [], 'fallback')],
  ['POST /api/mail/attachments', wiredRow('mail', 'create', [], [], 'fallback')],
  ['POST /api/mail/authorizations', wiredRow('mail', 'create', [], [], 'fallback')],
  ['POST /api/mail/labels', wiredRow('mail', 'create', [], [], 'fallback')],
  ['POST /api/mail/management/messages/batchApply', wiredRow('mail', 'batchApply', [], [], 'fallback')],
  ['POST /api/mail/messages/saveDraft', wiredRow('mail', 'saveDraft', [], [], 'fallback')],
  ['POST /api/mail/messages/send', wiredRow('mail', 'send', [], [], 'fallback')],
  ['POST /api/mail/messages/sendBulk', wiredRow('mail', 'sendBulk', [], [], 'fallback')],
  ['POST /api/mail/submissions/:submissionId/cancel', wiredRow('mail', 'cancel', [], [], 'fallback', 'submissionId')],
  ['POST /api/mail/submissions/:submissionId/retry', wiredRow('mail', 'retry', [], [], 'fallback', 'submissionId')],
  ['POST /api/mail/syncRuns/:syncRunId/cancel', wiredRow('mail', 'cancel', [], [], 'fallback', 'syncRunId')],
  ['POST /api/mail/syncRuns/:syncRunId/retry', wiredRow('mail', 'retry', [], [], 'fallback', 'syncRunId')],
  ['POST /api/mail/templates', wiredRow('mail', 'create', [], [], 'fallback')],
  ['POST /api/notificationInApp/messages/:messageId/markRead', wiredRow('notificationInApp', 'markRead', [], [], 'fallback', 'messageId')],
  ['POST /api/notificationInApp/messages/:messageId/markUnread', wiredRow('notificationInApp', 'markUnread', [], [], 'fallback', 'messageId')],
  ['POST /api/notificationInApp/messages/markAllRead', wiredRow('notificationInApp', 'markAllRead', [], [], 'fallback')],
  ['POST /api/notifications/templates/:templateId/preview', wiredRow('notifications', 'preview', [], [], 'fallback', 'templateId')],
  ['POST /api/scheduler/schedules/:scheduleId/disable', wiredRow('scheduler', 'disable', [], [], 'fallback', 'scheduleId')],
  ['POST /api/scheduler/schedules/:scheduleId/enable', wiredRow('scheduler', 'enable', [], [], 'fallback', 'scheduleId')],
  ['POST /api/users', wiredRow('users', 'create', [], [], 'fallback')],
  ['POST /api/users/:userId/disable', wiredRow('users', 'disable', [], [], 'fallback', 'userId')],
  ['POST /api/users/:userId/enable', wiredRow('users', 'enable', [], [], 'fallback', 'userId')],
  ['POST /api/users/:userId/resetPassword', wiredRow('users', 'resetPassword', [], [], 'fallback', 'userId')],
  ['POST /api/users/:userId/revokeSessions', wiredRow('users', 'revokeSessions', [], [], 'fallback', 'userId')],
  ['POST /api/users/invitations', wiredRow('users', 'create', [], [], 'fallback')],
  ['POST /api/users/invitations/:invitationId/resend', wiredRow('users', 'resend', [], [], 'fallback', 'invitationId')],
  ['POST /api/users/invitations/accept', wiredRow('users', 'accept', [], [], 'fallback')],
  ['POST /api/users/invitations/lookup', wiredRow('users', 'lookup', [], [], 'fallback')],
  ['PUT /api/agents/conversations/:conversationId/shares/:userId', wiredRow('agents', 'replace', [], [], 'fallback', 'userId')],
  ['PUT /api/agents/prices', wiredRow('agents', 'replace', [], [], 'fallback')],
  ['PUT /api/agents/skillAttachments/:scopeKind/:scopeId', wiredRow('agents', 'replace', [], [], 'fallback', 'scopeId')],
  ['PUT /api/agents/variables/:scopeKind/:scopeId/:variableName', wiredRow('agents', 'replace', [], [], 'fallback', 'variableName')],
  ['PUT /api/application-api-keys/accounts/:userId/roles', wiredRow('application-api-keys', 'replaceApiKeyRoles', [], [], 'fallback', 'userId')],
  ['PUT /api/i18n/locale', wiredRow('i18n', 'replace', [], [], 'fallback')],
  ['PUT /api/knowledge/docs/:docId/permissions', wiredRow('knowledge', 'replace', [], [], 'fallback', 'docId')],
  ['PUT /api/users/:userId/roleScopes/:scope', wiredRow('users', 'replace', [], [], 'fallback', 'userId')],
  ['PUT /api/users/me/preferences/:key', wiredRow('users', 'replace', [], [], 'fallback', 'key')],
]);

/** 所有接入批次的表，按并入的先后排；一张表一行，新批次添在最后。 */
// R-109：requesterUserId 是审批必需信息，改记真实前后值；deptName 是部门名旁证。
// departmentId 仍由 record-operation 的全局 /department/ 兜底裁成「已修改」。
const REQUEST_FIELDS = [
  'requestDate', 'requiredDate', 'requesterUserId', 'projectCode', 'customText1', 'customText2',
  'description', 'deptName',
] as const;
const REQUEST_SENSITIVE = [] as const;
const FINANCE_REQUEST_FIELDS = ['requestDate', 'expenseTypeCode', 'amount', 'reason', 'projectCode', 'handlerUserId'] as const;
const FINANCE_REQUEST_SENSITIVE = ['handlerUserId', 'payeeAccountNo', 'payeeBankName', 'payeeBankCode', 'contactPhone'] as const;
const APPROVAL_SENSITIVE = ['data', 'approvers', 'candidates', 'financeApprovers'] as const;
const APPROVAL_PERSONS = ['assigneeId', 'toUserId', 'userIds'] as const;

/** 接入批次②（请购、请款报销与审批）：20 行。其他批次各建各的表，不要往这张里加。 */
const REQUESTS_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['PATCH /api/purchase-requests/:id', wiredRow('purchaseRequests', 'update', REQUEST_FIELDS, REQUEST_SENSITIVE)],
  ['POST /api/purchase-requests', wiredRow('purchaseRequests', 'create', REQUEST_FIELDS, REQUEST_SENSITIVE)],
  ['POST /api/purchase-requests/:id/create-order', wiredRow('purchaseRequests', 'convert', ['status'], [])],
  ['POST /api/purchase-requests/:id/lines', wiredRow('purchaseRequests', 'set_lines', ['totalQty', 'estimatedTotal'], [])],
  ['POST /api/purchase-requests/:id/submit', wiredRow('purchaseRequests', 'submit', ['status'], [])],
  ['POST /api/purchase-requests/:id/void', wiredRow('purchaseRequests', 'void', ['status'], [])],
  ['PATCH /api/finance-requests/:id', wiredRow('financeRequests', 'update', FINANCE_REQUEST_FIELDS, FINANCE_REQUEST_SENSITIVE)],
  ['POST /api/finance-requests', wiredRow('financeRequests', 'create', FINANCE_REQUEST_FIELDS, FINANCE_REQUEST_SENSITIVE)],
  ['POST /api/finance-requests/:id/create-expense', wiredRow('financeRequests', 'convert', ['status'], [])],
  ['POST /api/finance-requests/:id/submit', wiredRow('financeRequests', 'submit', ['status'], [])],
  ['POST /api/finance-requests/:id/void', wiredRow('financeRequests', 'void', ['status'], [])],
  ['PATCH /api/approvals/:id', wiredRow('approval', 'update', ['status'], APPROVAL_SENSITIVE)],
  // SIMU-F17 复核：这一端点提交时写 submit（只有 submit=false 的草稿才写 create）。
  // 登记表每端点恰好一行、一个动作码，按裁决登记 submit，不另造端点。
  ['POST /api/approvals', wiredRow('approval', 'submit', ['status'], APPROVAL_SENSITIVE)],
  ['POST /api/approvals/:id/abort', wiredRow('approval', 'abort', ['status'], [])],
  ['POST /api/approvals/:id/withdraw', wiredRow('approval', 'withdraw', ['status'], [])],
  ['POST /api/approvals/tasks/:id/add-sign', wiredRow('approval', 'add_sign', ['status'], APPROVAL_PERSONS)],
  ['POST /api/approvals/tasks/:id/approve', wiredRow('approval', 'approve', ['status', 'comment'], [])],
  ['POST /api/approvals/tasks/:id/delegate', wiredRow('approval', 'delegate', ['status', 'comment'], APPROVAL_PERSONS)],
  ['POST /api/approvals/tasks/:id/reject', wiredRow('approval', 'reject', ['status', 'comment'], [])],
  ['POST /api/approvals/tasks/:id/return', wiredRow('approval', 'return', ['status', 'comment'], ['returnToNodeKey'])],
]);

const FQC_CONTACT_SENSITIVE = ['senderContact', 'senderName'] as const;
const FQC_DISPATCH_WHITE = ['category', 'severity', 'departmentId', 'assigneeId'] as const;
const MES_OPERATION_WHITE = [
  'code', 'name', 'defaultWorkCenterId', 'sortOrder', 'unitHourlyCapacity',
  'equipmentRequired', 'handoverConfirm', 'inspectionFree', 'autoComplete',
  'currentReportLimit', 'previousReportLimit', 'displayStatus', 'active',
] as const;
const MES_OPERATION_UPDATE_WHITE = [
  'name', 'defaultWorkCenterId', 'sortOrder', 'equipmentRequired', 'handoverConfirm',
  'inspectionFree', 'autoComplete', 'currentReportLimit', 'previousReportLimit',
  'displayStatus', 'active',
] as const;

/** 接入批次⑥a（质量与 MES 设置）：29 行。动作码按业务语义，作废类理由由端点透传或固定串。 */
const QUALITY_MES_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['PATCH /api/inspections/:id', wiredRow('inspectionOrders', 'update', ['inspectionDate', 'verdict', 'remark', 'lineCount'], [])],
  ['PATCH /api/operations/:id', wiredRow('operations', 'update', MES_OPERATION_UPDATE_WHITE, ['unitHourlyCapacity'])],
  ['PATCH /api/process-routes/:id', wiredRow('processRoutes', 'update', ['name', 'productId', 'active'], [])],
  ['PATCH /api/process-routes/:routeId/steps', wiredRow('processRouteSteps', 'replace', ['stepCount', 'steps'], [])],
  ['PATCH /api/quality/feedbacks/:feedbackId', wiredRow('fqc', 'update', ['customerName', 'productName', 'model', 'batchNo', 'bizDocType', 'bizDocNo', 'note'], [])],
  ['PATCH /api/work-centers/:id', wiredRow('workCenters', 'update', ['name', 'workerCount', 'active'], ['managerUserId'])],
  ['POST /api/inspections', wiredRow('inspectionOrders', 'create', ['scene', 'inspectionDate', 'remark', 'verdict', 'lineCount'], [])],
  ['POST /api/inspections/:id/complete', wiredRow('inspectionOrders', 'complete', ['status', 'verdict'], [])],
  ['POST /api/inspections/:id/revoke-complete', wiredRow('inspectionOrders', 'revokeComplete', ['status', 'verdict'], [])],
  ['POST /api/inspections/:id/void', wiredRow('inspectionOrders', 'void', ['status'], [])],
  ['POST /api/operation-prices', wiredRow('operationPrices', 'upsert', ['itemId', 'operationId', 'note'], ['unitPrice'])],
  ['POST /api/operations', wiredRow('operations', 'create', MES_OPERATION_WHITE, ['unitHourlyCapacity'])],
  // R-023 复刻补齐第三批：统一配置与保存排序的批量写；口径与单行 update 相同。
  ['POST /api/operations/bulk-update', wiredRow('operations', 'bulkUpdate', MES_OPERATION_UPDATE_WHITE, ['unitHourlyCapacity'])],
  // RS-MFG-004：导入逐行记 import；白名单与单行 update 相同。
  ['POST /api/operations/import', wiredRow('operations', 'import', MES_OPERATION_UPDATE_WHITE, ['unitHourlyCapacity'])],
  ['POST /api/operations/reorder', wiredRow('operations', 'reorder', ['sortOrder'], [])],
  ['POST /api/process-documents', wiredRow('processDocuments', 'create', ['itemId', 'docKey', 'category', 'name', 'version', 'description'], [])],
  ['POST /api/process-documents/:id/changes', wiredRow('processDocuments', 'append', ['reason', 'fromVersion', 'toVersion'], [])],
  ['POST /api/process-documents/:id/disable', wiredRow('processDocuments', 'disable', ['status'], [])],
  ['POST /api/process-routes', wiredRow('processRoutes', 'create', ['docNo', 'name', 'productId'], [])],
  ['POST /api/quality/feedback-files', wiredRow('fqc', 'upload', ['filename', 'mimeType', 'size'], [])],
  ['POST /api/quality/feedbacks', wiredRow('fqc', 'submit', ['channel', 'customerName', 'productName', 'model', 'batchNo', 'bizDocType', 'bizDocNo', 'content'], FQC_CONTACT_SENSITIVE)],
  ['POST /api/quality/feedbacks/:feedbackId/discard', wiredRow('fqc', 'discard', ['status', 'reason'], [])],
  ['POST /api/quality/intake', wiredRow('fqc', 'intake', ['channel', 'externalId', 'content', 'customerName', 'productName', 'model', 'batchNo', 'bizDocType', 'bizDocNo'], FQC_CONTACT_SENSITIVE)],
  ['POST /api/quality/screenings/:screeningId/dispatch', wiredRow('fqc', 'dispatch', FQC_DISPATCH_WHITE, [])],
  ['POST /api/quality/screenings/:screeningId/review', wiredRow('fqc', 'review', ['kind', 'category', 'severity', 'departmentId'], [])],
  ['POST /api/quality/tickets/:ticketId/assignee', wiredRow('fqc', 'assign', ['assigneeId'], [])],
  ['POST /api/quality/tickets/:ticketId/transitions', wiredRow('fqc', 'transition', ['name', 'state'], [])],
  ['POST /api/work-centers', wiredRow('workCenters', 'create', ['code', 'name', 'workerCount'], ['managerUserId'])],
  ['PUT /api/quality/routing-rules', wiredRow('fqc', 'replace', ['ruleCount'], [])],
]);

/**
 * 接入批次 ⑦a（人事）：22 行。docType 取授权资源名 —— 员工 / 部门 / 班次用 composite
 * resource 的 id；岗位与职级在 `EMPLOYEE_COLLECTIONS` 里按授权集合名登记（路径上的
 * `job-grades` 不是资源名）。动作码只用动词，页面词条可直接映射。白名单只放岗位、
 * 部门、职级、班次时间、入职日期这类非个人敏感字段；工号、姓名、联系方式、口令、
 * 人员与成员标识只记「改过」。
 */
const HR_HIRE_FIELDS = ['hiredOn', 'positionId', 'gradeId', 'primaryDepartmentId'] as const;
const HR_HIRE_SENSITIVE = [
  'employeeNo', 'name', 'username', 'email', 'password', 'reportsToUserId', 'userId', 'note',
] as const;
const HR_DEPT_FIELDS = [
  'title', 'code', 'kind', 'parentId', 'sortOrder', 'active', 'successorId',
] as const;
const HR_MEMBER_SENSITIVE = ['userId', 'userIds'] as const;
const HR_SHIFT_FIELDS = [
  'id', 'title', 'startMinute', 'endMinute', 'breakStartMinute', 'breakEndMinute', 'sortOrder', 'active',
] as const;
const HR_DICT_FIELDS = ['title', 'sortOrder', 'rank', 'active'] as const;

const HR_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/employees', wiredRow('employees', 'create', HR_HIRE_FIELDS, HR_HIRE_SENSITIVE)],
  ['PATCH /api/employees/:userId', wiredRow('employees', 'update', ['positionId', 'gradeId'], ['reportsToUserId'])],
  ['POST /api/employees/:userId/leave', wiredRow('employees', 'leave', ['leftOn', 'status'], ['note'])],
  ['POST /api/employees/:userId/rehire', wiredRow('employees', 'rehire', HR_HIRE_FIELDS, HR_HIRE_SENSITIVE)],
  ['POST /api/employees/link', wiredRow('employees', 'link', HR_HIRE_FIELDS, HR_HIRE_SENSITIVE)],
  ['POST /api/departments', wiredRow('departments', 'create', HR_DEPT_FIELDS, ['managerId'])],
  ['PATCH /api/departments/:id', wiredRow('departments', 'update', HR_DEPT_FIELDS, ['managerId'])],
  ['POST /api/departments/:id/activate', wiredRow('departments', 'activate', HR_DEPT_FIELDS, [])],
  ['POST /api/departments/:id/deactivate', wiredRow('departments', 'deactivate', HR_DEPT_FIELDS, [])],
  ['POST /api/departments/:id/members', wiredRow('departments', 'addMembers', ['departmentId'], HR_MEMBER_SENSITIVE)],
  ['POST /api/departments/:id/members/:userId/primary', wiredRow('departments', 'setPrimary', ['departmentId'], HR_MEMBER_SENSITIVE)],
  ['POST /api/departments/:id/merge', wiredRow('departments', 'merge', [...HR_DEPT_FIELDS, 'targetId', 'moved', 'removed'], [])],
  ['POST /api/departments/members/transfer', wiredRow('departments', 'transferMembers', ['fromDepartmentId', 'toDepartmentId', 'moved', 'removed'], HR_MEMBER_SENSITIVE)],
  ['DELETE /api/departments/:id/members/:userId', wiredRow('departments', 'removeMember', [], HR_MEMBER_SENSITIVE)],
  ['POST /api/shifts', wiredRow('shifts', 'create', HR_SHIFT_FIELDS, [])],
  // D-050：同一请求动两张单据，一条 copy 记新班次、一条 deactivate 记旧班次。
  ['POST /api/shifts/:id/copy', wiredRow('shifts', 'copy', HR_SHIFT_FIELDS, [])],
  ['PATCH /api/shifts/:id', wiredRow('shifts', 'update', ['title', 'sortOrder'], [])],
  ['POST /api/shifts/:id/activate', wiredRow('shifts', 'activate', ['active'], [])],
  ['POST /api/shifts/:id/deactivate', wiredRow('shifts', 'deactivate', ['active'], [])],
  ['POST /api/positions', wiredRow('positions', 'create', HR_DICT_FIELDS, [])],
  ['PATCH /api/positions/:id', wiredRow('positions', 'update', HR_DICT_FIELDS, [])],
  ['POST /api/job-grades', wiredRow('jobGrades', 'create', HR_DICT_FIELDS, [])],
  ['PATCH /api/job-grades/:id', wiredRow('jobGrades', 'update', HR_DICT_FIELDS, [])],
]);

/**
 * 接入批次（R-080 一期第二片）：两行。动作码 create / withdraw；发起那行在业务服务里
 * 显式记一条申请单自己的 create，撤回那行的必填原因由 recordOperation 的 withdraw 守。
 * 一张表一行，放在 WIRED_BATCHES 末尾，不并进别人的表。
 */
const DOCUMENT_CORRECTION_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/document-corrections', wiredRow('documentCorrections', 'create', ['docType', 'docId', 'reason', 'status'], ['details'])],
  ['POST /api/document-corrections/:id/withdraw', wiredRow('documentCorrections', 'withdraw', ['status'], [])],
]);

/** 接入批次⑨（R-017 管理员指派）：一行一张表，不改批次②的表。 */
const APPROVAL_ASSIGN_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/approvals/:id/assign', wiredRow('approval', 'assign', ['assigneeId'], [])],
]);

/** R-004 接入批次：只有一行，新批次添在最后；一问一答不写业务表、不记操作记录。 */
const ASK_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/quality/ask', wiredRow('qualityAsk', 'ask', ['question'], [])],
]);

/**
 * 接入批次（R-096 第二片）：客户与供应商两组新端点，各一张表，放在末尾。
 * docType 用 customers / suppliers；动作码只用动词，联系人 / 地址沿用旧的动词组合。
 * 敏感字段（联系方式、税号、收款三列、销售员 / 采购员）只记「改过」。
 */
const CUSTOMER_CONTACT_WHITELIST = ['title', 'isPrimary'] as const;
const CUSTOMER_CONTACT_SENSITIVE = ['name', 'phone', 'email'] as const;
const CUSTOMER_ADDRESS_WHITELIST = ['isDefault', 'status'] as const;
const CUSTOMER_ADDRESS_SENSITIVE = ['address'] as const;
const CUSTOMER_WHITELIST = [
  'name', 'group', 'note', 'hiddenFromMall', 'isRecommended',
] as const;
const CUSTOMER_SENSITIVE = [
  'phone', 'email', 'address', 'taxId', 'salespersonUserId', 'legacyAccount',
] as const;
const SUPPLIER_WHITELIST = [
  'name', 'group', 'note', 'status', 'hiddenFromMall', 'isRecommended',
] as const;
const SUPPLIER_SENSITIVE = [
  'phone', 'email', 'address', 'taxId', 'buyerUserId',
  'payeeAccountNo', 'payeeBankName', 'payeeBankCode', 'legacyAccount',
] as const;

const CUSTOMERS_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/customers', wiredRow('customers', 'create', CUSTOMER_WHITELIST, CUSTOMER_SENSITIVE)],
  ['PATCH /api/customers/:id', wiredRow('customers', 'update', CUSTOMER_WHITELIST, CUSTOMER_SENSITIVE)],
  ['POST /api/customers/:id/contacts', wiredRow('customers', 'add_contact', CUSTOMER_CONTACT_WHITELIST, CUSTOMER_CONTACT_SENSITIVE)],
  ['PATCH /api/customers/:id/contacts/:contactId', wiredRow('customers', 'update_contact', CUSTOMER_CONTACT_WHITELIST, CUSTOMER_CONTACT_SENSITIVE)],
  ['POST /api/customers/:id/addresses', wiredRow('customers', 'add_address', CUSTOMER_ADDRESS_WHITELIST, CUSTOMER_ADDRESS_SENSITIVE)],
  ['PATCH /api/customers/:id/addresses/:addressId', wiredRow('customers', 'update_address', CUSTOMER_ADDRESS_WHITELIST, CUSTOMER_ADDRESS_SENSITIVE)],
  // P0：删联系人 / 地址，沿用各自的字段白名单与敏感字段。
  ['DELETE /api/customers/:id/contacts/:contactId', wiredRow('customers', 'remove_contact', CUSTOMER_CONTACT_WHITELIST, CUSTOMER_CONTACT_SENSITIVE)],
  ['DELETE /api/customers/:id/addresses/:addressId', wiredRow('customers', 'remove_address', CUSTOMER_ADDRESS_WHITELIST, CUSTOMER_ADDRESS_SENSITIVE)],
]);

/** 供应商没有交货地址；停用是 PATCH 的一个字段，动作码仍是 update，不另开一行。 */
const SUPPLIERS_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/suppliers', wiredRow('suppliers', 'create', SUPPLIER_WHITELIST, SUPPLIER_SENSITIVE)],
  ['PATCH /api/suppliers/:id', wiredRow('suppliers', 'update', SUPPLIER_WHITELIST, SUPPLIER_SENSITIVE)],
  ['POST /api/suppliers/:id/contacts', wiredRow('suppliers', 'add_contact', CUSTOMER_CONTACT_WHITELIST, CUSTOMER_CONTACT_SENSITIVE)],
  ['PATCH /api/suppliers/:id/contacts/:contactId', wiredRow('suppliers', 'update_contact', CUSTOMER_CONTACT_WHITELIST, CUSTOMER_CONTACT_SENSITIVE)],
  // P0：删供应商联系人，与客户侧同形。
  ['DELETE /api/suppliers/:id/contacts/:contactId', wiredRow('suppliers', 'remove_contact', CUSTOMER_CONTACT_WHITELIST, CUSTOMER_CONTACT_SENSITIVE)],
]);

/** 复刻补齐第 4 条：工作时间设置的两条写端点。 */
const REPL_WORK_TIME_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['PATCH /api/work-time-settings/:id', wiredRow('workTimeSetting', 'update', ['code', 'workdays', 'workTime', 'active'], [])],
  ['POST /api/work-time-settings', wiredRow('workTimeSetting', 'create', ['code', 'workdays', 'workTime', 'active'], [])],
]);

/** R-071 第 3 条：联系记录一条写端点，记在客户名下（docType 沿用 customers）。 */
const CUSTOMER_CONTACT_RECORD_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/customers/:id/contact-records', wiredRow(
    'customers', 'add_contact_record',
    ['contactAt', 'nextContactAt', 'methodCode', 'contactPerson', 'content'],
    ['contactPerson'],
  )],
]);

/** R-022 复刻补齐第 7 条：报价参数与公式四条写端点，各用自己的 docType。 */
const QUOTATION_CONFIG_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/quotation-params', wiredRow(
    'quotationParams', 'create', ['name', 'unit', 'inputMode', 'minValue', 'maxValue'], [],
  )],
  ['PATCH /api/quotation-params/:id', wiredRow(
    'quotationParams', 'update', ['name', 'unit', 'inputMode', 'minValue', 'maxValue'], [],
  )],
  ['POST /api/quotation-formulas', wiredRow(
    'quotationFormulas', 'create',
    ['name', 'itemId', 'resultCode', 'decimalPlaces', 'expression', 'remark'], [],
  )],
  ['PATCH /api/quotation-formulas/:id', wiredRow(
    'quotationFormulas', 'update',
    ['name', 'itemId', 'resultCode', 'decimalPlaces', 'expression', 'remark'], [],
  )],
]);

/** R-019 第三批 RS-ITM-006：物品复制端点单独一张表，不改别人的批次。 */
const ITEMS_COPY_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/items/:id/copy', wiredRow(
    'items', 'copy', ['name', 'itemType', 'unitCode', 'description', 'imageFileIds'], [],
  )],
]);

/** R-071 条目 10 / R-015：供应商报价三条写端点，一张表；sourceKey 是导入稳定键，无敏感信息。 */
const SUPPLIER_QUOTATION_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/supplier-quotations', wiredRow(
    'supplierQuotations', 'create',
    ['sourceKey', 'itemId', 'quoteMethod', 'quoteDate', 'validFrom', 'validUntil', 'taxIncludedPrice', 'remark'],
    [],
  )],
  ['PATCH /api/supplier-quotations/:id', wiredRow(
    'supplierQuotations', 'update',
    ['sourceKey', 'supplierId', 'itemId', 'quoteMethod', 'quoteDate', 'validFrom', 'validUntil', 'taxIncludedPrice', 'remark'],
    [],
  )],
  ['POST /api/supplier-quotations/:id/void', wiredRow('supplierQuotations', 'void', [], [])],
]);

/** RS-SET-025 / 026：三条设置写端点；只记设置键与规则字段，没有人员与客户信息。 */
const SETTINGS_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['PATCH /api/settings/reminder-days', wiredRow(
    'appSettings', 'updateReminderDays',
    ['salesDelivery', 'purchaseDelivery', 'productionDelivery', 'workOrder', 'operation'], [],
  )],
  ['POST /api/settings/notification-rules', wiredRow(
    'appSettings', 'createNotificationRule', ['docType', 'trigger', 'recipient'], [],
  )],
  ['PATCH /api/settings/notification-rules/:id', wiredRow(
    'appSettings', 'updateNotificationRule', ['active', 'recipient'], [],
  )],
]);

/**
 * R-022 复刻补齐（第三批）RS-SAL-016：销售订单复制。
 * 服务端复用 create 写这条新单自己的操作记录，所以单据类型 / 动作 / 白名单
 * 与 POST /api/sales-orders 一致；源单里的操作记录不跟着复制。
 */
const SALES_ORDER_COPY_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/sales-orders/:id/copy', wiredRow(
    'salesOrders', 'create', [...ORDER_CREATE_WHITELIST, 'customerId'], ORDER_SENSITIVE_FIELDS,
  )],
]);

/**
 * RS-ITM-023：BOM 详情复制。服务端复用 create 写新单自己的操作记录，
 * 因此单据类型 / 动作 / 白名单与 POST /api/boms 一致；源单的操作记录不跟着复制。
 */
const BOM_COPY_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/boms/:id/copy', wiredRow('boms', 'create', [...BOM_WHITELIST, 'lineCount'], [])],
]);

/** R-086 第 8 条：销售流程与员工目标四条写端点；员工只回标识与姓名，金额不是敏感字段。 */
const SALES_GOALS_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/sales-flow-stages', wiredRow(
    'salesFlowStages', 'create', ['code', 'name', 'sort'], [],
  )],
  ['PATCH /api/sales-flow-stages/:id', wiredRow(
    'salesFlowStages', 'update', ['name', 'sort', 'status'], [], 'fallback', 'id',
  )],
  ['POST /api/sales-targets', wiredRow(
    'salesTargets', 'create', ['userId', 'period', 'periodKey', 'targetAmount', 'targetQty'], [],
  )],
  ['PATCH /api/sales-targets/:id', wiredRow(
    'salesTargets', 'update', ['targetAmount', 'targetQty'], [], 'fallback', 'id',
  )],
]);

/** R-109 一片一张表：请购单撤回，动作码 withdraw，状态记前后值，理由必填。 */
const PURCHASE_WITHDRAW_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/purchase-requests/:id/withdraw', wiredRow('purchaseRequests', 'withdraw', ['status'], [])],
]);

/**
 * 合并 2026-12-04 主线（精度设置 / 打印模板默认值）后补登的两条写端点。
 * 主线自身没有把它们登记进本表；本片合并后守门测试遍历到它们，按设置类既有口径补行。
 * 不属 R-117 业务改动，合并时一并保留，避免闸门因主线缺行而红。
 */
const MAIN_20261204_SETTINGS_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['PATCH /api/doc-print/templates/default', wiredRow('appSettings', 'setDefaultTemplate', ['docType', 'templateCode'], [])],
  // 入参是 { qty, price }（PrecisionSchema），不是 { precision }：白名单按真实字段名写。
  ['PATCH /api/settings/precision', wiredRow('appSettings', 'updatePrecision', ['qty', 'price'], [])],
]);

/**
 * R-117 一片一张表：OQC 特批放行与质量反馈第一道分流各自的显式操作记录。
 * 两条端点各自只写业务必要列，理由由 recordOperation 的 REASON_REQUIRED_ACTIONS 守。
 */
const R117_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/quality/screenings/:screeningId/triage', wiredRow('fqc', 'triage', ['kind', 'category', 'severity', 'departmentId'], [])],
  ['POST /api/stock-docs/:id/oqc-waive', wiredRow('stockDocs', 'oqc-waive', ['oqcInspectionId'], [])],
]);

/**
 * R019-07 一片一张表：标签模板四个写端点。模板没有联系人、价格或人员信息，
 * 白名单只列六个模板列，敏感字段为空。
 */
const LABEL_TEMPLATE_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['DELETE /api/label-templates/:id', wiredRow('labelTemplate', 'delete', ['name'], [])],
  ['PATCH /api/label-templates/:id', wiredRow('labelTemplate', 'update', ['name', 'widthMm', 'heightMm', 'fields', 'fontSize', 'isDefault'], [])],
  ['POST /api/label-templates', wiredRow('labelTemplate', 'create', ['name', 'widthMm', 'heightMm', 'fields', 'fontSize', 'isDefault'], [])],
  ['POST /api/label-templates/:id/default', wiredRow('labelTemplate', 'setDefault', ['isDefault'], [])],
]);

/** R-134 一片一张表：客户确认的登记 / 清除与撤回提交。凭据文件名不算敏感。 */
const SALES_ORDER_CUSTOMER_CONFIRM_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['DELETE /api/sales-orders/:id/customer-confirmation', wiredRow(
    'salesOrders', 'clearCustomerConfirm',
    ['customerConfirmedAt', 'customerConfirmMethod', 'customerConfirmNote', 'customerConfirmFiles'],
    [],
  )],
  ['POST /api/sales-orders/:id/customer-confirmation', wiredRow(
    'salesOrders', 'registerCustomerConfirm',
    ['customerConfirmedAt', 'customerConfirmMethod', 'customerConfirmNote', 'customerConfirmFiles'],
    [],
  )],
  ['POST /api/sales-orders/:id/withdraw-submit', wiredRow(
    'salesOrders', 'withdrawSubmit', ['status', 'submittedAt'], [],
  )],
]);

/** R-132：公司信息设置写端点，与其余设置项同口径（字段白名单，没有人员与客户信息）。 */
const COMPANY_INFO_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['PATCH /api/settings/company-info', wiredRow(
    'appSettings', 'updateCompanyInfo',
    ['name', 'address', 'phone', 'bankName', 'accountNo'], [],
  )],
]);

/** R-119 第二片：手工其他出库提交审批；只记审批单标识，没有人员与客户信息。 */
const R119B_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/stock-docs/:id/submit-approval', wiredRow(
    'stockDocs', 'submit-approval', ['approvalId'], [],
  )],
]);

/** R-099：一步完工检验并入库。显式写两条记录（FQC 创建、入库过账），登记行按首个动作记。 */
const R099_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['POST /api/work-orders/:id/fqc-and-receive', wiredRow(
    'inspectionOrders', 'create',
    ['scene', 'inspectionDate', 'remark', 'verdict', 'lineCount'], [],
  )],
]);

/** R-001 S1 一片一张表：群客户对应表的两个写端点（新建、改客户名 / 备注 / 停用）。 */
const WECHAT_GROUPS_WIRED: ReadonlyMap<string, WiredRow> = new Map([
  ['PATCH /api/quality/wechat-groups/:id', wiredRow(
    'wechatGroups', 'update', ['customerName', 'note', 'status'], [],
  )],
  ['POST /api/quality/wechat-groups', wiredRow(
    'wechatGroups', 'create',
    ['channel', 'groupExternalId', 'customerName', 'status', 'note'], [],
  )],
]);

const WIRED_BATCHES: readonly ReadonlyMap<string, WiredRow>[] = [
  FINANCE_WIRED,
  STOCK_WIRED,
  FALLBACK_WIRED,
  REQUESTS_WIRED,
  MASTER_WIRED,
  PRODUCTION_DOCS_WIRED,
  ORDERS_WIRED,
  QUALITY_MES_WIRED,
  HR_WIRED,
  DOCUMENT_CORRECTION_WIRED,
  APPROVAL_ASSIGN_WIRED,
  ASK_WIRED,
  CUSTOMERS_WIRED,
  SUPPLIERS_WIRED,
  REPL_WORK_TIME_WIRED,
  CUSTOMER_CONTACT_RECORD_WIRED,
  QUOTATION_CONFIG_WIRED,
  ITEMS_COPY_WIRED,
  SUPPLIER_QUOTATION_WIRED,
  SETTINGS_WIRED,
  SALES_ORDER_COPY_WIRED,
  BOM_COPY_WIRED,
  SALES_GOALS_WIRED,
  PURCHASE_WITHDRAW_WIRED,
  R117_WIRED,
  MAIN_20261204_SETTINGS_WIRED,
  LABEL_TEMPLATE_WIRED,
  COMPANY_INFO_WIRED,
  SALES_ORDER_CUSTOMER_CONFIRM_WIRED,
  R119B_WIRED,
  R099_WIRED,
  WECHAT_GROUPS_WIRED,
];

/** 各批次表的行数，顺序同 WIRED_BATCHES；守门测试用它查同一个端点被两批接入。 */
export const WIRED_BATCH_ROW_COUNTS: readonly number[] = WIRED_BATCHES.map(
  (batch) => batch.size,
);

export const WRITE_ENDPOINT_REGISTRY: readonly WriteEndpointRegistration[] =
  RAW_ENDPOINTS.map(([method, pathPattern]) => {
    const key = keyOf(method, pathPattern);
    const entry = WIRED_BATCHES.map((batch) => batch.get(key)).find(
      (row) => row !== undefined,
    );
    return {
      method,
      pathPattern,
      ...(entry ?? {
        docType: deriveDocType(pathPattern),
        action: deriveAction(method, pathPattern),
        whitelist: [],
        sensitiveFields: [],
      }),
      status: entry === undefined ? 'pending' : 'wired',
    };
  });

/** 底座交付时全部 pending；钉死条数，只减不增。 */
/** 369 - 28（接入批次④财务类：支出/到票/收入/开票/两张对账/报表） */
/** 341 - 27（接入批次③库存类：出入库/盘点/调拨/退货/领料/退料） */
/** 113 - 22（接入批次⑤主数据：往来单位 / 物料 / 分类 / 单位 / 仓库 / 字典 / BOM / 不良品项） */
/** 91 - 21（接入批次⑥b：生产单据 21 个写端点） */
/** 70 - 23（接入批次①订单类：报价/采购/销售/评审/内部生产单） */
/** 47 - 22（接入批次⑦a人事：员工/部门/班次/岗位/职级） */
/** 25 - 25（接入批次⑥a 质量与 MES 设置：质量反馈/工单、检验单、MES 设置、工艺文件）—— 待接入清零 */
/**
 * R-004：新增 `POST /api/quality/ask` 一行，但它已由末批 ASK_WIRED 接入（wired），
 * 所以 pending 不增，主线现值 0 保持不变。任务书提示「按主线现值加 1」与守门测试冲突：
 * assertRegistryCovers 逐行数 pending，改成 1 会立刻红；这里按守门测试取 0。
 */
export const PINNED_PENDING_COUNT = 0;

function keyOf(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`;
}

function isExempt(method: string, path: string): RegistryExemption | undefined {
  return REGISTRY_EXEMPTIONS.find((entry) => {
    if (entry.method !== method.toUpperCase()) return false;
    if (entry.pathPattern.endsWith('/*')) {
      return path.startsWith(entry.pathPattern.slice(0, -1));
    }
    return path === entry.pathPattern;
  });
}

export interface RegistryCoverage {
  readonly covered: number;
  readonly exempted: number;
  readonly pending: number;
}

/**
 * 纯函数：每个运行时写端点恰好一行登记；登记条数不足、重复、或 pending 数对不上都抛错。
 * 变异自检（删一行 / 加一个没登记的端点）靠传入改过的 registry / endpoints 完成。
 */
export function assertRegistryCovers(
  endpoints: readonly Pick<ApiRouteDeclaration, 'method' | 'path'>[],
  registry: readonly WriteEndpointRegistration[] = WRITE_ENDPOINT_REGISTRY,
  pinnedPending: number = PINNED_PENDING_COUNT,
): RegistryCoverage {
  const writes = endpoints.filter((entry) =>
    ['POST', 'PATCH', 'PUT', 'DELETE'].includes(entry.method.toUpperCase()),
  );
  const byKey = new Map<string, WriteEndpointRegistration>();
  for (const row of registry) {
    const key = keyOf(row.method, row.pathPattern);
    if (byKey.has(key)) throw new Error(`[r079] 登记行重复：${key}`);
    byKey.set(key, row);
  }
  let exempted = 0;
  const seen = new Set<string>();
  for (const endpoint of writes) {
    const key = keyOf(endpoint.method, endpoint.path);
    if (isExempt(endpoint.method, endpoint.path)) {
      exempted += 1;
      continue;
    }
    if (!byKey.has(key)) {
      throw new Error(`[r079] 写端点没有登记行：${key}`);
    }
    seen.add(key);
  }
  const pending = registry.filter((row) => row.status === 'pending').length;
  if (pending !== pinnedPending) {
    throw new Error(
      `[r079] pending 条数与钉住的数不一致：期望 ${pinnedPending}，实际 ${pending}`,
    );
  }
  return { covered: seen.size, exempted, pending };
}
