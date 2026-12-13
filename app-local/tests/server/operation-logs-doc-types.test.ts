// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken, type AppAuthorization } from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

import {
  OPERATION_LOG_DOC_TYPES,
  type OperationLogDocType,
} from '../../server/operation-logs-resources.js';
import { createAppTest } from '../helpers/test-app.js';
import {
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createVerifyServer } from './operation-logs-fixture.js';

/**
 * R-079 单据类型登记片：逐类验证读取端点按该单据自己的详情端点判定。
 * 真 Postgres；单据行直接写进测试库物理表，不用种子、不连开发库。
 *
 * 审批（approval）在表里只作登记标记：它的详情端点要同时跑 submit / review 两个动作，
 * 分别绑 approvals 与 approvalRecords 两张表的「仅本人」范围，由专门的读取范围计算处理。
 */
const it = createAppTest({
  createServer: createVerifyServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 40_000;
const PASSWORD = 'R079-doctype-test-123!';

interface DocCase {
  readonly docType: string;
  readonly resource: string;
  readonly action: string;
  readonly collection: string;
  readonly table: string;
  readonly useRecordAccess: boolean;
  readonly notFoundReason: string;
  readonly priceResource?: string;
  readonly priceActions: readonly string[];
}

/** 期望值逐项从各单据自己的详情端点与授权资源读出来，不照抄实现。 */
const CASES: readonly DocCase[] = [
  { docType: 'inspectionOrders', resource: 'inspectionOrders', action: 'view', collection: 'inspectionOrders', table: 'inspection_orders', useRecordAccess: false, notFoundReason: 'IQC_NOT_FOUND', priceActions: [] },
  { docType: 'expenses', resource: 'expenses', action: 'view', collection: 'expenseRecords', table: 'expense_records', useRecordAccess: false, notFoundReason: 'FINANCE_NOT_FOUND', priceActions: [] },
  { docType: 'invoiceReceipts', resource: 'invoiceReceipts', action: 'view', collection: 'invoiceReceiptRecords', table: 'invoice_receipt_records', useRecordAccess: false, notFoundReason: 'FINANCE_NOT_FOUND', priceActions: [] },
  { docType: 'incomeRecords', resource: 'incomeRecords', action: 'view', collection: 'incomeRecords', table: 'income_records', useRecordAccess: false, notFoundReason: 'FINANCE_NOT_FOUND', priceActions: [] },
  { docType: 'saleInvoiceRecords', resource: 'saleInvoiceRecords', action: 'view', collection: 'saleInvoiceRecords', table: 'sale_invoice_records', useRecordAccess: false, notFoundReason: 'FINANCE_NOT_FOUND', priceActions: [] },
  { docType: 'receivableRecons', resource: 'receivableRecons', action: 'view', collection: 'receivableRecons', table: 'receivable_recons', useRecordAccess: false, notFoundReason: 'RECON_NOT_FOUND', priceActions: [] },
  { docType: 'payableRecons', resource: 'payableRecons', action: 'view', collection: 'payableRecons', table: 'payable_recons', useRecordAccess: false, notFoundReason: 'RECON_NOT_FOUND', priceActions: [] },
  { docType: 'financeRequests', resource: 'financeRequests', action: 'view', collection: 'financeRequestDocs', table: 'finance_request_docs', useRecordAccess: true, notFoundReason: 'FINANCE_REQUEST_NOT_FOUND', priceActions: [] },
  { docType: 'stockDocs', resource: 'inventory', action: 'stockView', collection: 'stockDocs', table: 'stock_docs', useRecordAccess: false, notFoundReason: 'STOCK_DOC_NOT_FOUND', priceResource: 'inventory', priceActions: ['stockPriceView'] },
  { docType: 'stocktakings', resource: 'stocktakings', action: 'view', collection: 'stocktakingDocs', table: 'stocktaking_docs', useRecordAccess: false, notFoundReason: 'STOCKTAKE_NOT_FOUND', priceActions: [] },
  { docType: 'transfers', resource: 'transfers', action: 'view', collection: 'transferDocs', table: 'transfer_docs', useRecordAccess: false, notFoundReason: 'TRANSFER_NOT_FOUND', priceActions: [] },
  { docType: 'purchaseReturns', resource: 'purchaseReturns', action: 'view', collection: 'returnDocs', table: 'return_docs', useRecordAccess: false, notFoundReason: 'RETURN_NOT_FOUND', priceActions: [] },
  { docType: 'salesReturns', resource: 'salesReturns', action: 'view', collection: 'returnDocs', table: 'return_docs', useRecordAccess: false, notFoundReason: 'RETURN_NOT_FOUND', priceActions: [] },
  { docType: 'productionIssues', resource: 'productionIssues', action: 'view', collection: 'productionIssueDocs', table: 'production_issue_docs', useRecordAccess: false, notFoundReason: 'ISSUE_NOT_FOUND', priceActions: [] },
  { docType: 'materialReturns', resource: 'materialReturns', action: 'view', collection: 'materialReturnDocs', table: 'material_return_docs', useRecordAccess: false, notFoundReason: 'ISSUE_NOT_FOUND', priceActions: [] },
  { docType: 'quotations', resource: 'quotations', action: 'view', collection: 'quotations', table: 'quotations', useRecordAccess: false, notFoundReason: 'QUOTATION_NOT_FOUND', priceActions: [] },
  { docType: 'orderReviews', resource: 'orderReviews', action: 'view', collection: 'orderReviews', table: 'order_reviews', useRecordAccess: false, notFoundReason: 'REVIEW_NOT_FOUND', priceActions: [] },
  { docType: 'internalProductionOrders', resource: 'internalProductionOrders', action: 'view', collection: 'internalProductionOrders', table: 'internal_production_orders', useRecordAccess: false, notFoundReason: 'WO_NOT_FOUND', priceActions: [] },
  { docType: 'boms', resource: 'boms', action: 'view', collection: 'boms', table: 'boms', useRecordAccess: false, notFoundReason: 'BOM_NOT_FOUND', priceActions: [] },
  { docType: 'itemCategories', resource: 'items', action: 'view', collection: 'itemCategories', table: 'item_categories', useRecordAccess: false, notFoundReason: 'CATEGORY_NOT_FOUND', priceActions: [] },
  { docType: 'workOrders', resource: 'workOrders', action: 'view', collection: 'workOrders', table: 'work_orders', useRecordAccess: false, notFoundReason: 'WO_NOT_FOUND', priceActions: [] },
  { docType: 'workReports', resource: 'workReports', action: 'view', collection: 'workReports', table: 'work_reports', useRecordAccess: false, notFoundReason: 'REPORT_NOT_FOUND', priceActions: [] },
  { docType: 'outsourcingOrders', resource: 'outsourcingOrders', action: 'view', collection: 'outsourcingOrders', table: 'outsourcing_orders', useRecordAccess: false, notFoundReason: 'OUTSOURCE_NOT_FOUND', priceResource: 'outsourcingOrders', priceActions: ['feeView'] },
  { docType: 'materialShortages', resource: 'materialShortages', action: 'view', collection: 'materialShortageQueries', table: 'material_shortage_queries', useRecordAccess: true, notFoundReason: 'SHORTAGE_NOT_FOUND', priceActions: [] },
];

const EXISTING = ['items', 'purchaseOrders', 'purchaseRequests', 'salesOrders'];

/**
 * 读取侧收口新增的登记：普通单据沿用既有读取路径，审批与往来单位在范围计算里走专门分支。
 * 这里把键集合钉死，新增或删除登记都要同步改这一份。
 */
const ADDED = [
  'employees', 'departments', 'shifts', 'positions', 'jobGrades',
  'fqc', 'bizDict', 'processDocuments', 'productUnits', 'reports', 'mesSettings',
  'warehouses', 'workCenters', 'operations', 'processRoutes', 'processRouteSteps',
  'defectItems', 'operationPrices', 'approval', 'partners', 'documentCorrections',
  'customers', 'suppliers',
  // R-023 复刻补齐 第 4 条：工作时间设置只有写登记（创建 / 更新），没有单据详情端点。
  'workTimeSetting',
  // R-022 复刻补齐第 7 条：报价参数与公式只有写登记，读取按 quotationConfigs.view 判。
  'quotationParams', 'quotationFormulas',
  // R-071 条目 10 / R-015：供应商报价有读取登记（docType supplierQuotations，读走 supplierQuotations.view）。
  'supplierQuotations',
  // R019-07：标签模板的写端点记 labelTemplate，读详情按 labelTemplates.view。
  'labelTemplate',
];

interface ColumnInfo {
  readonly column_name: string;
  readonly data_type: string;
  readonly character_maximum_length: number | null;
  readonly is_nullable: string;
  readonly column_default: unknown;
  readonly is_generated: string;
  readonly is_identity: string;
}

/** 非空、无默认、非生成的列填一个合法占位值；唯一列用同一个短 id，避免互相撞。 */
function placeholder(column: ColumnInfo, id: string): unknown {
  switch (column.data_type) {
    case 'smallint': case 'integer': case 'bigint':
    case 'decimal': case 'numeric': case 'real': case 'double precision':
      return 0;
    case 'boolean':
      return false;
    case 'date': case 'timestamp without time zone': case 'timestamp with time zone':
      return new Date().toISOString();
    case 'json': case 'jsonb':
      return '{}';
    case 'uuid':
      return '00000000-0000-4000-8000-000000000001';
    default:
      return column.character_maximum_length === null
        ? id
        : id.slice(0, column.character_maximum_length);
  }
}

/** 只写一张真实单据行：id 用短值，并按列宽截断占位，避免塞爆 varchar(8) 这类列。 */
async function seedDoc(
  connection: DatabaseConnection,
  table: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const id = `d${randomUUID().replaceAll('-', '').slice(0, 7)}`;
  const knex = await connection.client<Knex>();
  const result = await knex.raw(
    `select column_name, data_type, character_maximum_length, is_nullable,
            column_default, is_generated, is_identity
       from information_schema.columns
      where table_schema = current_schema() and table_name = ?`,
    [table],
  );
  const columns = result.rows as ColumnInfo[];
  expect(columns.length, `${table} 的表结构应存在`).toBeGreaterThan(0);
  const row: Record<string, unknown> = { id, ...overrides };
  for (const column of columns) {
    if (Object.hasOwn(row, column.column_name)) continue;
    if (column.is_nullable === 'YES' || column.column_default !== null) continue;
    if (column.is_generated === 'ALWAYS' || column.is_identity === 'YES') continue;
    row[column.column_name] = placeholder(column, id);
  }
  await knex(table).insert(row);
  return id;
}

interface Grant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  grants: readonly Grant[],
): Promise<TestSession> {
  const app = (testApp as unknown as { application: Application }).application;
  const authz = app.container.resolve(authorizationToken) as AppAuthorization;
  const key = unique(prefix);
  await authz.permissionSets.create({ key, grants: [...grants] });
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  const userId = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  expect(userId, '用户 id').not.toBe('');
  await authz.permissionSets.assign({ subject: { type: 'user', id: userId }, permissionSet: key });
  // 建用户会自动补 staff 基线；staff 自带 financeRequests.view 等读动作。
  // 撤掉它，「没有读动作」的会话才真的是没有读动作。
  for (const assignment of await authz.permissionSets.listAssignments('staff')) {
    if (assignment.subject.type === 'user' && assignment.subject.id === userId) {
      await authz.permissionSets.revoke(assignment.id);
    }
  }
  return await signIn(testApp, { username, password: PASSWORD });
}

const viewGrant = (id: string, actions: readonly string[], policy?: unknown): Grant => ({
  resource: { type: 'composite', id },
  actions: actions.map((action) => ({ action, ...(policy === undefined ? {} : { policy }) })),
});

async function addLog(
  session: TestSession,
  docType: string,
  docId: string,
  changed: readonly { field: string; before?: unknown; after?: unknown }[],
): Promise<string> {
  const requestId = `r079-doctype-${randomUUID()}`;
  const response = await session.fetch('/oplog-verify/write', write({
    docType, docId, action: 'update', requestId,
    whitelist: changed.map((entry) => entry.field),
    changeSummary: { changed: [...changed] },
  }));
  expect(response.status, `写日志失败：${await response.clone().text()}`).toBe(201);
  return requestId;
}

const summaryOf = (body: Row, requestId: string) => {
  const item = (body.items as Row[]).find((entry) => entry.requestId === requestId);
  expect(item, `找到 requestId=${requestId} 的那条记录`).toBeDefined();
  const changed = (item!.changeSummary as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
  }).changed;
  return Object.fromEntries(changed.map((entry) => [entry.field, entry]));
};

it('登记表：两批共二十四类逐项与单据详情端点一致；新增读取登记另列', () => {
  expect(Object.keys(OPERATION_LOG_DOC_TYPES).sort()).toEqual(
    [...EXISTING, ...CASES.map((entry) => entry.docType), ...ADDED].sort(),
  );
  for (const expected of CASES) {
    const actual: OperationLogDocType | undefined = OPERATION_LOG_DOC_TYPES[expected.docType];
    expect(actual, `${expected.docType} 已登记`).toBeDefined();
    expect({ ...actual }).toEqual(expected);
  }
  expect(OPERATION_LOG_DOC_TYPES.approval?.readMapping).toBe('approval');
  // 旧读取映射保留；新档案详情在服务端只读合并同 id 的 partners 行。
  expect(OPERATION_LOG_DOC_TYPES.partners?.readMapping).toBe('partners');
  expect(OPERATION_LOG_DOC_TYPES.customers?.legacyDocType).toBe('partners');
  expect(OPERATION_LOG_DOC_TYPES.suppliers?.legacyDocType).toBe('partners');
});

describe.each(CASES)('$docType', (config) => {
  it('持读动作 200，不持读动作 403 且不回记录内容', async ({ testApp, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const docId = await seedDoc(connection, config.table);
    await addLog(admin, config.docType, docId, [{ field: 'remark', before: '旧值', after: '新值' }]);

    const reader = await makeUser(admin, testApp, 'r079r', [viewGrant(config.resource, [config.action])]);
    const allowed = await reader.fetch(`/operation-logs/doc/${config.docType}/${docId}`, { method: 'GET' });
    expect(allowed.status, `持 ${config.resource}.${config.action} 应能读：${await allowed.clone().text()}`).toBe(200);
    const allowedBody = await jsonOf(allowed);
    expect(allowedBody.items).toHaveLength(1);

    // 分类与单位的详情端点与 items 共用 items.view；给「陌生人」授 items.view 就不再是「无读动作」。
    const strangerGrant = config.resource === 'items'
      ? viewGrant('operationLogs', ['query'])
      : viewGrant('items', ['view']);
    const stranger = await makeUser(admin, testApp, 'r079s', [strangerGrant]);
    const denied = await stranger.fetch(`/operation-logs/doc/${config.docType}/${docId}`, { method: 'GET' });
    expect(denied.status, '无读动作应被挡在内容之前').toBe(403);
    const deniedBody = await jsonOf(denied);
    expect(deniedBody.error?.reason).toBe('OPLOG_DOC_FORBIDDEN');
    const text = JSON.stringify(deniedBody);
    for (const key of ['items', 'changeSummary', 'remark', docId]) {
      expect(text, `403 不应回 ${key}`).not.toContain(String(key));
    }
  }, TIMEOUT);
});

it('financeRequests：仅本人范围外回 404，规则码与详情端点一致', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const scope = { type: 'composite', scopes: { financeRequestDocs: 'financeRequest.creatorOwn' } };
  const a = await makeUser(admin, testApp, 'r079oa', [viewGrant('financeRequests', ['view'], scope)]);
  const b = await makeUser(admin, testApp, 'r079ob', [viewGrant('financeRequests', ['view'], scope)]);
  const docId = await seedDoc(connection, 'finance_request_docs', { created_by_id: a.user.id });
  await addLog(admin, 'financeRequests', docId, [{ field: 'amount', before: 10, after: 20 }]);

  const own = await a.fetch(`/operation-logs/doc/financeRequests/${docId}`, { method: 'GET' });
  expect(own.status, '本人可读').toBe(200);
  expect((await jsonOf(own)).items).toHaveLength(1);

  const detail = await b.fetch(`/finance-requests/${docId}`, { method: 'GET' });
  const detailBody = await jsonOf(detail);
  const foreign = await b.fetch(`/operation-logs/doc/financeRequests/${docId}`, { method: 'GET' });
  expect(detail.status, '详情端点本身也是 404').toBe(404);
  expect(foreign.status, '范围外回 404').toBe(404);
  expect((await jsonOf(foreign)).error?.reason).toBe(detailBody.error?.reason);
}, TIMEOUT);

it('materialShortages：仅本人范围外回 404，规则码与详情端点一致', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const scope = { type: 'composite', scopes: { materialShortageQueries: 'materialShortage.creatorOwn' } };
  const a = await makeUser(admin, testApp, 'r079ma', [viewGrant('materialShortages', ['view'], scope)]);
  const b = await makeUser(admin, testApp, 'r079mb', [viewGrant('materialShortages', ['view'], scope)]);
  const docId = await seedDoc(connection, 'material_shortage_queries', { created_by_id: a.user.id });
  await addLog(admin, 'materialShortages', docId, [{ field: 'status', before: 'draft', after: 'void' }]);

  const own = await a.fetch(`/operation-logs/doc/materialShortages/${docId}`, { method: 'GET' });
  expect(own.status, '本人可读').toBe(200);
  expect((await jsonOf(own)).items).toHaveLength(1);

  const detail = await b.fetch(`/material-shortages/${docId}`, { method: 'GET' });
  const detailBody = await jsonOf(detail);
  const foreign = await b.fetch(`/operation-logs/doc/materialShortages/${docId}`, { method: 'GET' });
  expect(detail.status, '详情端点本身也是 404').toBe(404);
  expect(foreign.status, '范围外回 404').toBe(404);
  expect((await jsonOf(foreign)).error?.reason).toBe(detailBody.error?.reason);
}, TIMEOUT);

it('价格裁剪：有 stockPriceView 读到前后值，没有的只回「改过」；无价格动作的类型谁看都裁', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const stockId = await seedDoc(connection, 'stock_docs');
  const changed = [
    { field: 'totalAmount', before: 100, after: 120 },
    { field: 'remark', before: '旧备注', after: '新备注' },
  ];
  const stockRequest = await addLog(admin, 'stockDocs', stockId, changed);
  const plain = await makeUser(admin, testApp, 'r079np', [viewGrant('inventory', ['stockView'])]);
  const priced = await makeUser(admin, testApp, 'r079wp', [viewGrant('inventory', ['stockView', 'stockPriceView'])]);

  const without = summaryOf(await jsonOf(await plain.fetch(`/operation-logs/doc/stockDocs/${stockId}`, { method: 'GET' })), stockRequest);
  expect(without.totalAmount).toEqual({ field: 'totalAmount', changed: true });
  expect(without.remark).toEqual({ field: 'remark', before: '旧备注', after: '新备注' });
  const withPrice = summaryOf(await jsonOf(await priced.fetch(`/operation-logs/doc/stockDocs/${stockId}`, { method: 'GET' })), stockRequest);
  expect(withPrice.totalAmount).toEqual({ field: 'totalAmount', before: 100, after: 120 });

  const expenseId = await seedDoc(connection, 'expense_records');
  const expenseRequest = await addLog(admin, 'expenses', expenseId, changed);
  const asAdmin = summaryOf(await jsonOf(await admin.fetch(`/operation-logs/doc/expenses/${expenseId}`, { method: 'GET' })), expenseRequest);
  expect(asAdmin.totalAmount, '没有价格动作的类型，管理员也只看到「改过」').toEqual({ field: 'totalAmount', changed: true });
}, TIMEOUT);

it('未登记的类型：读取端点行为不变，404 OPLOG_NOT_FOUND', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const response = await admin.fetch('/operation-logs/doc/docPrint/any', { method: 'GET' });
  expect(response.status).toBe(404);
  const body = await jsonOf(response);
  expect(body.error?.reason).toBe('OPLOG_NOT_FOUND');
  expect(body).not.toHaveProperty('items');
}, TIMEOUT);

it('documentCorrections：持 view 的申请人可读自己的更正申请记录，范围外与无动作都读不到内容', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const scope = {
    type: 'composite',
    scopes: { documentCorrections: 'documentCorrections.creatorOwn' },
  };
  const owner = await makeUser(admin, testApp, 'r080co', [viewGrant('documentCorrections', ['view'], scope)]);
  const other = await makeUser(admin, testApp, 'r080cn', [viewGrant('documentCorrections', ['view'], scope)]);
  const docId = await seedDoc(connection, 'document_corrections', {
    doc_type: 'purchaseOrders', doc_id: 'po-r080', doc_no: 'PO-R080',
    reason: '数量填错需要更正', details: '[]', status: 'requested',
    requested_by_user_id: owner.user.id, request_id: `r080-doc-${randomUUID()}`,
    created_at: new Date().toISOString(),
  });
  const requestId = await addLog(admin, 'documentCorrections', docId, [
    { field: 'status', before: 'requested', after: 'withdrawn' },
  ]);
  const path = `/operation-logs/doc/documentCorrections/${docId}`;

  const own = await owner.fetch(path, { method: 'GET' });
  expect(own.status, '更正申请的 view 能读自己的日志').toBe(200);
  expect(summaryOf(await jsonOf(own), requestId).status).toEqual({
    field: 'status', before: 'requested', after: 'withdrawn',
  });

  const detail = await other.fetch(`/document-corrections/${docId}`, { method: 'GET' });
  const detailBody = await jsonOf(detail);
  const foreign = await other.fetch(path, { method: 'GET' });
  expect(foreign.status, '仅本人范围外与详情端点一样回 404').toBe(404);
  const foreignBody = await jsonOf(foreign);
  expect(foreignBody.error?.reason).toBe(detailBody.error?.reason);
  for (const key of ['items', 'changeSummary', requestId, docId]) {
    expect(JSON.stringify(foreignBody), `404 不应回 ${key}`).not.toContain(String(key));
  }

  const noView = await makeUser(admin, testApp, 'r080cz', []);
  const denied = await noView.fetch(path, { method: 'GET' });
  expect(denied.status, '没有 documentCorrections.view 应被挡在内容之前').toBe(403);
  const deniedBody = await jsonOf(denied);
  expect(deniedBody.error?.reason).toBe('OPLOG_DOC_FORBIDDEN');
  for (const key of ['items', 'changeSummary', requestId, docId]) {
    expect(JSON.stringify(deniedBody), `403 不应回 ${key}`).not.toContain(String(key));
  }
}, TIMEOUT);
