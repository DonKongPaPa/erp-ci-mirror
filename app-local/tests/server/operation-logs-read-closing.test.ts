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
  APPROVAL_APPLICANT_OWN,
  APPROVAL_ASSIGNEE_OWN,
} from '../../server/approval-record-access.js';
import { OPERATION_LOG_DOC_TYPES } from '../../server/operation-logs-resources.js';
import { createAppTest } from '../helpers/test-app.js';
import {
  createPartner,
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createVerifyServer } from './operation-logs-fixture.js';

/**
 * R-079 读取侧收口：验收标准 2–5。
 * 真 Postgres，单据行直接写测试库物理表；数据全部编造，不连开发库。
 * 守门断言（验收 1，不连库）在 operation-logs-guard.test.ts，本文件不重复。
 */
const it = createAppTest({
  createServer: createVerifyServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 40_000;
const PASSWORD = 'R079-read-test-123!';
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);

interface Grant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}

const grant = (id: string, actions: readonly string[], policy?: unknown): Grant => ({
  resource: { type: 'composite', id },
  actions: actions.map((action) => ({ action, ...(policy === undefined ? {} : { policy }) })),
});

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
  expect(userId).not.toBe('');
  await authz.permissionSets.assign({ subject: { type: 'user', id: userId }, permissionSet: key });
  // staff 基线自带一部分读动作，撤掉之后「没有查看权限」的会话才真的没有。
  for (const assignment of await authz.permissionSets.listAssignments('staff')) {
    if (assignment.subject.type === 'user' && assignment.subject.id === userId) {
      await authz.permissionSets.revoke(assignment.id);
    }
  }
  return await signIn(testApp, { username, password: PASSWORD });
}

interface ColumnInfo {
  readonly column_name: string;
  readonly data_type: string;
  readonly character_maximum_length: number | null;
  readonly is_nullable: string;
  readonly column_default: unknown;
  readonly is_generated: string;
  readonly is_identity: string;
}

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

/** 按集合名推物理表；非空无默认列塞编造占位值，id 用短值。 */
async function seedDoc(
  connection: DatabaseConnection,
  collection: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const table = collection.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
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

async function addLog(
  session: TestSession,
  docType: string,
  docId: string,
  changed: readonly { field: string; before?: unknown; after?: unknown }[],
  sensitiveFields: readonly string[] = [],
): Promise<string> {
  const requestId = `r079-read-${randomUUID()}`;
  const response = await session.fetch('/oplog-verify/write', write({
    docType, docId, action: 'update', requestId,
    whitelist: changed.map((entry) => entry.field),
    sensitiveFields,
    changeSummary: { changed: [...changed] },
  }));
  expect(response.status, `写日志失败：${await response.clone().text()}`).toBe(201);
  return requestId;
}

const itemsOf = async (response: Response): Promise<Row[]> => {
  const body = await jsonOf(response);
  return (body.items ?? []) as Row[];
};

// ---------------------------------------------------------------------------

it('数据模型：设计表里的登记逐项存在，docPrint / docFiles 不登记', () => {
  const expected: readonly (readonly [string, string, string])[] = [
    ['employees', 'employees', 'view'],
    ['departments', 'departments', 'view'],
    ['shifts', 'shifts', 'view'],
    ['positions', 'employees', 'view'],
    ['jobGrades', 'employees', 'view'],
    ['fqc', 'fqc', 'view'],
    ['bizDict', 'bizDict', 'view'],
    ['processDocuments', 'processDocuments', 'view'],
    ['productUnits', 'productUnits', 'view'],
    ['reports', 'reports', 'view'],
    ['mesSettings', 'mesSettings', 'view'],
    ['partners', 'customers', 'view'],
  ];
  for (const [docType, resource, action] of expected) {
    const config = OPERATION_LOG_DOC_TYPES[docType];
    expect(config, `${docType} 已登记`).toBeDefined();
    expect(config!.resource, `${docType} 的读资源`).toBe(resource);
    expect(config!.action, `${docType} 的读动作`).toBe(action);
  }
  expect(OPERATION_LOG_DOC_TYPES.approval?.readMapping, '审批走专门分支，不挂单一 view').toBe('approval');
  expect(OPERATION_LOG_DOC_TYPES.partners?.readMapping, '往来单位走专门分支').toBe('partners');
  expect(OPERATION_LOG_DOC_TYPES.docPrint, '打印没有通用 view').toBeUndefined();
  expect(OPERATION_LOG_DOC_TYPES.docFiles, '附件没有通用 view').toBeUndefined();
});

interface ReadCase {
  readonly docType: string;
  readonly resource: string;
  readonly action: string;
  readonly collection: string;
}

/** 按读资源分组：同资源的是同一条路径，逐类各取一行登记/端点行为。 */
const READ_CASES: readonly ReadCase[] = [
  { docType: 'employees', resource: 'employees', action: 'view', collection: 'employees' },
  { docType: 'departments', resource: 'departments', action: 'view', collection: 'departments' },
  { docType: 'shifts', resource: 'shifts', action: 'view', collection: 'shifts' },
  { docType: 'positions', resource: 'employees', action: 'view', collection: 'positions' },
  { docType: 'jobGrades', resource: 'employees', action: 'view', collection: 'jobGrades' },
  { docType: 'fqc', resource: 'fqc', action: 'view', collection: 'fqcMessages' },
  { docType: 'bizDict', resource: 'bizDict', action: 'view', collection: 'bizDictEntries' },
  { docType: 'processDocuments', resource: 'processDocuments', action: 'view', collection: 'processDocuments' },
  { docType: 'productUnits', resource: 'productUnits', action: 'view', collection: 'productUnits' },
  { docType: 'reports', resource: 'reports', action: 'view', collection: 'reportDefinitions' },
  { docType: 'mesSettings', resource: 'mesSettings', action: 'view', collection: 'workCenters' },
  { docType: 'warehouses', resource: 'inventory', action: 'warehouseView', collection: 'warehouses' },
  { docType: 'workCenters', resource: 'mesSettings', action: 'view', collection: 'workCenters' },
  { docType: 'operations', resource: 'mesSettings', action: 'view', collection: 'operations' },
  { docType: 'processRoutes', resource: 'mesSettings', action: 'view', collection: 'processRoutes' },
  { docType: 'processRouteSteps', resource: 'mesSettings', action: 'view', collection: 'processRouteSteps' },
  { docType: 'defectItems', resource: 'mesSettings', action: 'view', collection: 'defectItems' },
  { docType: 'operationPrices', resource: 'mesSettings', action: 'priceView', collection: 'operationPrices' },
];

describe.each(READ_CASES)('$docType', (config) => {
  it('持读动作 200 拿到记录；无读动作 403 且不回内容', async ({ testApp, connection }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const docId = await seedDoc(connection, config.collection);
    const requestId = await addLog(admin, config.docType, docId, [
      { field: 'remark', before: '旧值', after: '新值' },
    ]);

    const reader = await makeUser(admin, testApp, 'r079rd', [grant(config.resource, [config.action])]);
    const allowed = await reader.fetch(`/operation-logs/doc/${config.docType}/${docId}`, { method: 'GET' });
    expect(allowed.status, `持 ${config.resource}.${config.action} 应能读：${await allowed.clone().text()}`).toBe(200);
    const mine = await itemsOf(allowed);
    expect(mine, `找到 ${config.docType}/${docId} 的记录`).toHaveLength(1);
    expect(mine[0]!.requestId).toBe(requestId);

    // 普通单据沿用既有读取路径：无本单读动作保持 403 OPLOG_DOC_FORBIDDEN。
    const stranger = await makeUser(admin, testApp, 'r079rs', [grant('operationLogs', ['query'])]);
    const denied = await stranger.fetch(`/operation-logs/doc/${config.docType}/${docId}`, { method: 'GET' });
    expect(denied.status, '无读动作应被挡在内容之前').toBe(403);
    const body = await jsonOf(denied);
    expect(body.error?.reason).toBe('OPLOG_DOC_FORBIDDEN');
    const text = JSON.stringify(body);
    for (const key of ['items', 'changeSummary', '新值', docId]) {
      expect(text, `403 不应回 ${key}`).not.toContain(String(key));
    }
  }, TIMEOUT);
});

it('审批：申请人 200、任一轮审批人 200、无关的人 404、管理员全局查询照常', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const applicant = await makeUser(admin, testApp, 'r079ap', [
    grant('approval', ['submit'], { type: 'composite', scopes: { approvals: APPROVAL_APPLICANT_OWN } }),
  ]);
  const reviewer = await makeUser(admin, testApp, 'r079rv', [
    grant('approval', ['review'], { type: 'composite', scopes: { approvalRecords: APPROVAL_ASSIGNEE_OWN } }),
  ]);
  const stranger = await makeUser(admin, testApp, 'r079as', [grant('operationLogs', ['query'])]);

  const approvalId = await seedDoc(connection, 'approvals', { applicant_id: applicant.user.id });
  const roundId = await seedDoc(connection, 'approvalRounds', { approval_id: approvalId });
  await seedDoc(connection, 'approvalRecords', { round_id: roundId, assignee_id: reviewer.user.id });
  const requestId = await addLog(admin, 'approval', approvalId, [
    { field: 'status', before: 'draft', after: 'submitted' },
  ]);

  const asApplicant = await applicant.fetch(`/operation-logs/doc/approval/${approvalId}`, { method: 'GET' });
  expect(asApplicant.status, `申请人可读：${await asApplicant.clone().text()}`).toBe(200);
  expect((await itemsOf(asApplicant)).map((row) => row.requestId)).toContain(requestId);

  const asReviewer = await reviewer.fetch(`/operation-logs/doc/approval/${approvalId}`, { method: 'GET' });
  expect(asReviewer.status, `审批人可读：${await asReviewer.clone().text()}`).toBe(200);
  expect((await itemsOf(asReviewer)).map((row) => row.requestId)).toContain(requestId);

  const asStranger = await stranger.fetch(`/operation-logs/doc/approval/${approvalId}`, { method: 'GET' });
  expect(asStranger.status, '无关的人 404').toBe(404);
  const denied = await jsonOf(asStranger);
  expect(denied.error?.reason).toBe('OPLOG_NOT_FOUND');
  expect(JSON.stringify(denied)).not.toContain(requestId);
  expect(denied).not.toHaveProperty('items');

  const global = await admin.fetch('/operation-logs/query?docType=approval', { method: 'GET' });
  expect(global.status).toBe(200);
  expect((await itemsOf(global)).map((row) => row.requestId)).toContain(requestId);
}, TIMEOUT);

it('审批：范围只许收窄——两个动作都没有或范围外的人一律 404', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const someone = await makeUser(admin, testApp, 'r079an', [grant('approval', ['submit'])]);
  const approvalId = await seedDoc(connection, 'approvals', { applicant_id: admin.user.id });
  await addLog(admin, 'approval', approvalId, [{ field: 'status', before: 'draft', after: 'submitted' }]);

  const response = await someone.fetch(`/operation-logs/doc/approval/${approvalId}`, { method: 'GET' });
  expect(response.status, '不是申请人也不是审批人').toBe(404);
  expect((await jsonOf(response)).error?.reason).toBe('OPLOG_NOT_FOUND');
}, TIMEOUT);

it('审批：不受限管理员没有范围键，作为申请人兼审批人也读得到 200', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approvalId = await seedDoc(connection, 'approvals', { applicant_id: admin.user.id });
  const roundId = await seedDoc(connection, 'approvalRounds', { approval_id: approvalId });
  await seedDoc(connection, 'approvalRecords', { round_id: roundId, assignee_id: admin.user.id });
  const requestId = await addLog(admin, 'approval', approvalId, [
    { field: 'status', before: 'draft', after: 'submitted' },
  ]);

  const response = await admin.fetch(`/operation-logs/doc/approval/${approvalId}`, { method: 'GET' });
  expect(response.status, `管理员是申请人兼审批人应可读：${await response.clone().text()}`).toBe(200);
  expect((await itemsOf(response)).map((row) => row.requestId)).toContain(requestId);
}, TIMEOUT);

it('审批：只有审批权限（带仅本人范围键）的业务角色 200', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const reviewer = await makeUser(admin, testApp, 'r079onlyrv', [
    grant('approval', ['review'], { type: 'composite', scopes: { approvalRecords: APPROVAL_ASSIGNEE_OWN } }),
  ]);
  const approvalId = await seedDoc(connection, 'approvals', { applicant_id: admin.user.id });
  const roundId = await seedDoc(connection, 'approvalRounds', { approval_id: approvalId });
  await seedDoc(connection, 'approvalRecords', { round_id: roundId, assignee_id: reviewer.user.id });
  const requestId = await addLog(admin, 'approval', approvalId, [
    { field: 'status', before: 'draft', after: 'submitted' },
  ]);

  const response = await reviewer.fetch(`/operation-logs/doc/approval/${approvalId}`, { method: 'GET' });
  expect(response.status, `只有审批权限的业务角色应可读：${await response.clone().text()}`).toBe(200);
  expect((await itemsOf(response)).map((row) => row.requestId)).toContain(requestId);
}, TIMEOUT);

it('审批：无关的人仍 404，错误形状不变', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const stranger = await makeUser(admin, testApp, 'r079out', [grant('operationLogs', ['query'])]);
  const approvalId = await seedDoc(connection, 'approvals', { applicant_id: admin.user.id });
  const requestId = await addLog(admin, 'approval', approvalId, [
    { field: 'status', before: 'draft', after: 'submitted' },
  ]);

  const response = await stranger.fetch(`/operation-logs/doc/approval/${approvalId}`, { method: 'GET' });
  expect(response.status, '无关的人 404').toBe(404);
  const body = await jsonOf(response);
  expect(body.error?.reason).toBe('OPLOG_NOT_FOUND');
  expect(JSON.stringify(body)).not.toContain(requestId);
  expect(body).not.toHaveProperty('items');
}, TIMEOUT);

it('往来单位：客户查看者读客户记录 200，读供应商记录 404', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customerReader = await makeUser(admin, testApp, 'r079cu', [grant('customers', ['view'])]);
  const supplierReader = await makeUser(admin, testApp, 'r079su', [grant('suppliers', ['view'])]);

  // R-096 之后新建的单位只写新档案表；旧 partners 冻结不再写。这里走真端点建，
  // 断言旧表确实没有这两行 —— 读取侧不能再从旧表取 is_customer / is_supplier。
  const customerId = String((await createPartner(admin, { isCustomer: true })).id);
  const supplierId = String((await createPartner(admin, { isSupplier: true })).id);
  const knex = await connection.client<Knex>();
  const oldRows = await knex('partners').select('id').whereIn('id', [customerId, supplierId]);
  expect(oldRows, '旧 partners 里不该有这两个新单位').toHaveLength(0);
  const customerRequest = await addLog(admin, 'partners', customerId, [{ field: 'name', before: '甲', after: '乙' }]);
  const supplierRequest = await addLog(admin, 'partners', supplierId, [{ field: 'name', before: '丙', after: '丁' }]);

  const own = await customerReader.fetch(`/operation-logs/doc/partners/${customerId}`, { method: 'GET' });
  expect(own.status, `客户查看者读客户：${await own.clone().text()}`).toBe(200);
  expect((await itemsOf(own)).map((row) => row.requestId)).toContain(customerRequest);

  const foreign = await customerReader.fetch(`/operation-logs/doc/partners/${supplierId}`, { method: 'GET' });
  expect(foreign.status, '客户查看者读供应商 404').toBe(404);
  const body = await jsonOf(foreign);
  expect(body.error?.reason).toBe('OPLOG_NOT_FOUND');
  expect(JSON.stringify(body)).not.toContain(supplierRequest);

  const otherSide = await supplierReader.fetch(`/operation-logs/doc/partners/${supplierId}`, { method: 'GET' });
  expect(otherSide.status, `供应商查看者读供应商：${await otherSide.clone().text()}`).toBe(200);
  expect((await itemsOf(otherSide)).map((row) => row.requestId)).toContain(supplierRequest);

  // 第一片之后新建的客户：只有 suppliers.view 的人读它的记录必须是 404（不是 200、也不是空列表）。
  const supplierOnly = await supplierReader.fetch(`/operation-logs/doc/partners/${customerId}`, { method: 'GET' });
  expect(supplierOnly.status, '只有供应商查看动作的人读客户记录 404').toBe(404);
  const supplierOnlyBody = await jsonOf(supplierOnly);
  expect(supplierOnlyBody.error?.reason).toBe('OPLOG_NOT_FOUND');
  expect(JSON.stringify(supplierOnlyBody)).not.toContain(customerRequest);
}, TIMEOUT);

it('人事五类：读回的记录行不出现邮箱、手机号、证件号的值，只回「改过」', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const cases = [
    { docType: 'employees', collection: 'employees', resource: 'employees' },
    { docType: 'departments', collection: 'departments', resource: 'departments' },
    { docType: 'shifts', collection: 'shifts', resource: 'shifts' },
    { docType: 'positions', collection: 'positions', resource: 'employees' },
    { docType: 'jobGrades', collection: 'jobGrades', resource: 'employees' },
  ] as const;
  for (const entry of cases) {
    const reader = await makeUser(admin, testApp, 'r079hr', [grant(entry.resource, ['view'])]);
    const secret = `${entry.docType}-${marker()}`;
    const email = `${secret}@example.test`;
    const phone = `139${secret.slice(0, 8)}`;
    const idNo = `ID${secret.slice(0, 9)}`;
    const docId = await seedDoc(connection, entry.collection);
    await addLog(admin, entry.docType, docId, [
      { field: 'email', before: 'old', after: email },
      { field: 'phone', before: 'old', after: phone },
      { field: 'idNumber', before: 'old', after: idNo },
    ], ['email', 'phone', 'idNumber']);

    const response = await reader.fetch(`/operation-logs/doc/${entry.docType}/${docId}`, { method: 'GET' });
    expect(response.status, `${entry.docType} 可读`).toBe(200);
    const text = await response.clone().text();
    for (const value of [email, phone, idNo]) {
      expect(text, `${entry.docType} 读端点不该出现 ${value}`).not.toContain(value);
    }
    const items = await itemsOf(response);
    const changed = (items[0]!.changeSummary as { changed: { field: string; changed?: boolean; after?: unknown }[] }).changed;
    for (const field of ['email', 'phone', 'idNumber']) {
      expect(changed.find((row) => row.field === field), `${entry.docType}.${field}`).toEqual({ field, changed: true });
    }
  }
  const knex = await connection.client<Knex>();
  const stored = JSON.stringify(await knex('operation_logs').select('change_summary'));
  expect(stored).not.toContain('@example.test');
}, TIMEOUT);

it('旧往来单位行并入新客户详情：同 id 的 partners 行与 customers 行一起读，越权 404', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customerId = String((await createPartner(admin, { isCustomer: true })).id);
  const oldRequest = await addLog(admin, 'partners', customerId, [
    { field: 'name', before: '甲', after: '乙' },
  ]);
  const newRequest = await addLog(admin, 'customers', customerId, [
    { field: 'note', before: null, after: '编造备注' },
  ]);
  const reader = await makeUser(admin, testApp, 'r079mergecu', [grant('customers', ['view'])]);

  const allowed = await reader.fetch(`/operation-logs/doc/customers/${customerId}`, { method: 'GET' });
  expect(allowed.status, `客户详情读旧记录：${await allowed.clone().text()}`).toBe(200);
  const body = await jsonOf(allowed);
  const rows = body.items as Row[];
  // 夹具建客户自己也会留一行 create；这里只钉住「旧 partners 行 + 新 customers 行都能读到」。
  expect(rows.map((row) => row.requestId)).toEqual(expect.arrayContaining([oldRequest, newRequest]));
  expect(rows.every((row) => ['partners', 'customers'].includes(String(row.docType)))).toBe(true);

  const outsider = await makeUser(admin, testApp, 'r079mergecuout', [grant('suppliers', ['view'])]);
  // 新端点的无读动作仍是既有 403 契约；旧 partners 读取映射保持 404，两边都不回旧行内容。
  const denied = await outsider.fetch(`/operation-logs/doc/customers/${customerId}`, { method: 'GET' });
  expect(denied.status).toBe(403);
  expect(JSON.stringify(await jsonOf(denied))).not.toContain(oldRequest);
  const legacyDenied = await outsider.fetch(`/operation-logs/doc/partners/${customerId}`, { method: 'GET' });
  expect(legacyDenied.status, '旧读取映射仍按同侧授权回 404').toBe(404);
  expect(JSON.stringify(await jsonOf(legacyDenied))).not.toContain(oldRequest);
}, TIMEOUT);

it('旧往来单位行并入新供应商详情：同 id 的 partners 行与 suppliers 行一起读', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplierId = String((await createPartner(admin, { isSupplier: true })).id);
  const oldRequest = await addLog(admin, 'partners', supplierId, [
    { field: 'name', before: '丙', after: '丁' },
  ]);
  const newRequest = await addLog(admin, 'suppliers', supplierId, [
    { field: 'note', before: null, after: '编造备注' },
  ]);
  const reader = await makeUser(admin, testApp, 'r079mergesu', [grant('suppliers', ['view'])]);
  const allowed = await reader.fetch(`/operation-logs/doc/suppliers/${supplierId}`, { method: 'GET' });
  expect(allowed.status, `供应商详情读旧记录：${await allowed.clone().text()}`).toBe(200);
  const body = await jsonOf(allowed);
  const rows = body.items as Row[];
  expect(rows.map((row) => row.requestId)).toEqual(expect.arrayContaining([oldRequest, newRequest]));
  expect(rows.every((row) => ['partners', 'suppliers'].includes(String(row.docType)))).toBe(true);
}, TIMEOUT);
