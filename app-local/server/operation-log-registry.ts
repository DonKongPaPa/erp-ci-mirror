import type { ApiRouteDeclaration } from '@nocobase/app-server/router';

/**
 * R-079 写端点登记表。每一行 = 应用运行时登记的一个写端点（方法 + 路径模式）。
 * 由守门测试遍历 inspectApiRoutes(app) 逐一核对：没有行的红，新增端点必须先补行。
 *
 * docType / action / whitelist / sensitiveFields 由接入批次逐端点填写；底座片全部
 * pending（登录类除外），动作与单据类型按路径派生为占位值，接入时改成业务语义；
 * whitelist / sensitiveFields 在接入片按登记表逐端点填写，底座一律空数组。
 * pending 条数钉在 PINNED_PENDING_COUNT，只减不增；减少要有提交说明。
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
  ['DELETE', '/api/departments/:id/members/:userId'],
  ['DELETE', '/api/mail/accounts/:accountId'],
  ['DELETE', '/api/mail/accounts/:accountId/messages/:messageId'],
  ['DELETE', '/api/mail/accounts/:accountId/signatures/:signatureId'],
  ['DELETE', '/api/mail/labels/:labelId'],
  ['DELETE', '/api/mail/templates/:templateId'],
  ['DELETE', '/api/notificationInApp/messages/:messageId'],
  ['DELETE', '/api/reports/:key/favorite'],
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
  ['PATCH', '/api/defect-items/:id'],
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
  ['PATCH', '/api/partners/:id'],
  ['PATCH', '/api/partners/:id/addresses/:addressId'],
  ['PATCH', '/api/partners/:id/contacts/:contactId'],
  ['PATCH', '/api/payable-recons/:id'],
  ['PATCH', '/api/positions/:id'],
  ['PATCH', '/api/process-routes/:id'],
  ['PATCH', '/api/process-routes/:routeId/steps'],
  ['PATCH', '/api/production-issues/:id'],
  ['PATCH', '/api/purchase-orders/:id'],
  ['PATCH', '/api/purchase-requests/:id'],
  ['PATCH', '/api/purchase-returns/:id'],
  ['PATCH', '/api/quality/feedbacks/:feedbackId'],
  ['PATCH', '/api/quotations/:id'],
  ['PATCH', '/api/receivable-recons/:id'],
  ['PATCH', '/api/report-rules/:code'],
  ['PATCH', '/api/sale-invoice-records/:id'],
  ['PATCH', '/api/sales-orders/:id'],
  ['PATCH', '/api/sales-returns/:id'],
  ['PATCH', '/api/shifts/:id'],
  ['PATCH', '/api/stock-docs/:id'],
  ['PATCH', '/api/stocktakings/:id'],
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
  ['POST', '/api/boms/:id/void'],
  ['POST', '/api/defect-items'],
  ['POST', '/api/departments'],
  ['POST', '/api/departments/:id/activate'],
  ['POST', '/api/departments/:id/deactivate'],
  ['POST', '/api/departments/:id/members'],
  ['POST', '/api/departments/:id/members/:userId/primary'],
  ['POST', '/api/departments/:id/merge'],
  ['POST', '/api/departments/members/transfer'],
  ['POST', '/api/doc-files'],
  ['POST', '/api/doc-print/:docType/:docNo/print-mark'],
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
  ['POST', '/api/inspections/:id/void'],
  ['POST', '/api/internal-production-orders'],
  ['POST', '/api/internal-production-orders/:id/issue'],
  ['POST', '/api/invoice-receipts'],
  ['POST', '/api/invoice-receipts/:id/confirm'],
  ['POST', '/api/invoice-receipts/:id/void'],
  ['POST', '/api/item-categories'],
  ['POST', '/api/items'],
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
  ['POST', '/api/order-reviews'],
  ['POST', '/api/order-reviews/:id/confirm'],
  ['POST', '/api/order-reviews/:id/submit'],
  ['POST', '/api/order-reviews/:id/void'],
  ['POST', '/api/outsourcing-orders'],
  ['POST', '/api/outsourcing-orders/:id/complete'],
  ['POST', '/api/outsourcing-orders/:id/void'],
  ['POST', '/api/partners'],
  ['POST', '/api/partners/:id/addresses'],
  ['POST', '/api/partners/:id/contacts'],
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
  ['POST', '/api/purchase-orders/:id/submit'],
  ['POST', '/api/purchase-requests'],
  ['POST', '/api/purchase-requests/:id/create-order'],
  ['POST', '/api/purchase-requests/:id/lines'],
  ['POST', '/api/purchase-requests/:id/submit'],
  ['POST', '/api/purchase-requests/:id/void'],
  ['POST', '/api/purchase-returns'],
  ['POST', '/api/purchase-returns/:id/post'],
  ['POST', '/api/purchase-returns/:id/void'],
  ['POST', '/api/quality/feedback-files'],
  ['POST', '/api/quality/feedbacks'],
  ['POST', '/api/quality/feedbacks/:feedbackId/discard'],
  ['POST', '/api/quality/intake'],
  ['POST', '/api/quality/screenings/:screeningId/dispatch'],
  ['POST', '/api/quality/screenings/:screeningId/review'],
  ['POST', '/api/quality/tickets/:ticketId/assignee'],
  ['POST', '/api/quality/tickets/:ticketId/transitions'],
  ['POST', '/api/quotations'],
  ['POST', '/api/quotations/:id/confirm'],
  ['POST', '/api/quotations/:id/create-sales-order'],
  ['POST', '/api/quotations/:id/void'],
  ['POST', '/api/receivable-recons'],
  ['POST', '/api/receivable-recons/:id/confirm'],
  ['POST', '/api/receivable-recons/:id/void'],
  ['POST', '/api/reports/:key/export'],
  ['POST', '/api/reports/:key/favorite'],
  ['POST', '/api/reports/:key/run'],
  ['POST', '/api/sale-invoice-records'],
  ['POST', '/api/sale-invoice-records/:id/confirm'],
  ['POST', '/api/sale-invoice-records/:id/void'],
  ['POST', '/api/sales-orders'],
  ['POST', '/api/sales-orders/:id/cancel'],
  ['POST', '/api/sales-orders/:id/create-issue'],
  ['POST', '/api/sales-orders/:id/submit'],
  ['POST', '/api/sales-returns'],
  ['POST', '/api/sales-returns/:id/post'],
  ['POST', '/api/sales-returns/:id/void'],
  ['POST', '/api/scheduler/schedules/:scheduleId/disable'],
  ['POST', '/api/scheduler/schedules/:scheduleId/enable'],
  ['POST', '/api/shifts'],
  ['POST', '/api/shifts/:id/activate'],
  ['POST', '/api/shifts/:id/deactivate'],
  ['POST', '/api/stock-docs'],
  ['POST', '/api/stock-docs/:id/post'],
  ['POST', '/api/stock-docs/:id/void'],
  ['POST', '/api/stocktakings'],
  ['POST', '/api/stocktakings/:id/finish'],
  ['POST', '/api/stocktakings/:id/void'],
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

export const WRITE_ENDPOINT_REGISTRY: readonly WriteEndpointRegistration[] =
  RAW_ENDPOINTS.map(([method, pathPattern]) => ({
    method,
    pathPattern,
    docType: deriveDocType(pathPattern),
    action: deriveAction(method, pathPattern),
    whitelist: [],
    sensitiveFields: [],
    status: 'pending',
  }));

/** 底座交付时全部 pending；钉死条数，只减不增。 */
export const PINNED_PENDING_COUNT = 369;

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
