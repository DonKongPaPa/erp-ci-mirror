// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken, type AppAuthorization } from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import { expect } from 'vitest';

import { WRITE_ENDPOINT_REGISTRY } from '../../server/operation-log-registry.js';
import { OPERATION_LOG_DOC_TYPES } from '../../server/operation-logs-resources.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createVerifyServer } from './operation-logs-fixture.js';

/**
 * R-079 验收第 6、8、9 条：价格 / 金额按价格动作读取时裁剪；单据详情按本单读动作
 * 与记录范围判定；全局查询按新窄动作。改口令 / 令牌 / 联系方式等在写入侧已断言。
 */
const it = createAppTest({
  createServer: createVerifyServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R079-authz-test-123!';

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
  const id = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  expect(id, '用户 id').not.toBe('');
  await authz.permissionSets.assign({ subject: { type: 'user', id }, permissionSet: key });
  return await signIn(testApp, { username, password: PASSWORD });
}

const viewGrant = (id: string, actions: readonly string[]): Grant => ({
  resource: { type: 'composite', id },
  actions: actions.map((action) => ({ action })),
});

/** 订单至少一行明细；价格也顺便给仓储服务一个真实字段。 */
async function makeOrder(
  admin: TestSession,
  connection: Parameters<typeof createItem>[0],
): Promise<string> {
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'purchase', {
    lines: [{ itemId, qty: 2, price: 10 }],
  });
  return String(order.id);
}

async function addLog(
  session: TestSession,
  docType: string,
  docId: string,
  changed: readonly { field: string; before?: unknown; after?: unknown }[],
  requestId: string,
): Promise<void> {
  const response = await session.fetch('/oplog-verify/write', write({
    docType, docId, action: 'update', requestId,
    whitelist: [...changed.map((entry) => entry.field)],
    changeSummary: { changed: [...changed] },
  }));
  expect(response.status, `写日志失败：${await response.clone().text()}`).toBe(201);
}

const CHANGES = [
  { field: 'price', before: 100, after: 120 },
  { field: 'taxAmount', before: 13, after: 15.6 },
  { field: 'remark', before: '旧备注', after: '新备注' },
  { field: 'handlerUserId', before: 'old', after: 'new' },
];

function summaryOf(
  body: Row,
  requestId?: string,
): Record<string, { before?: unknown; after?: unknown; changed?: boolean }> {
  const items = body.items as Row[];
  const item = requestId === undefined
    ? items[0]
    : items.find((entry) => entry.requestId === requestId);
  expect(item, `找到 requestId=${requestId ?? '任意'} 的那条记录`).toBeDefined();
  const changed = (item!.changeSummary as { changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[] }).changed;
  return Object.fromEntries(changed.map((entry) => [entry.field, entry]));
}

it('单据详情：有价格动作读到前后值，没有的只读到「改过」；备注跟单据读权限走', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const orderId = await makeOrder(admin, connection);
  const logRequestId = `r079-p-${randomUUID()}`;
  await addLog(admin, 'purchaseOrders', orderId, CHANGES, logRequestId);

  const noPrice = await makeUser(admin, testApp,'r079np', [viewGrant('purchaseOrders', ['view'])]);
  const withPrice = await makeUser(admin, testApp,'r079wp', [viewGrant('purchaseOrders', ['view', 'viewPrice'])]);

  const deniedRead = await noPrice.fetch(`/operation-logs/doc/purchaseOrders/${orderId}`, { method: 'GET' });
  expect(deniedRead.status, `无价格动作仍能读单据详情：${await deniedRead.clone().text()}`).toBe(200);
  const redacted = summaryOf(await jsonOf(deniedRead), logRequestId);
  expect(redacted.price, '价格被裁').toEqual({ field: 'price', changed: true });
  expect(redacted.taxAmount, '金额被裁').toEqual({ field: 'taxAmount', changed: true });
  expect(redacted.remark, '备注不另裁').toEqual({ field: 'remark', before: '旧备注', after: '新备注' });
  expect(redacted.handlerUserId).toEqual({ field: 'handlerUserId', before: 'old', after: 'new' });

  const priced = summaryOf(await jsonOf(await withPrice.fetch(
    `/operation-logs/doc/purchaseOrders/${orderId}`, { method: 'GET' },
  )), logRequestId);
  expect(priced.price).toEqual({ field: 'price', before: 100, after: 120 });
  expect(priced.taxAmount).toEqual({ field: 'taxAmount', before: 13, after: 15.6 });
});

it('单据详情反向：只持 items.view 的会话读采购订单记录 403，响应没有任何记录', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const orderId = await makeOrder(admin, connection);
  const logRequestId = `r079-forbid-${randomUUID()}`;
  await addLog(admin, 'purchaseOrders', orderId, CHANGES, logRequestId);
  const itemsOnly = await makeUser(admin, testApp,'r079items', [viewGrant('items', ['view'])]);

  const response = await itemsOnly.fetch(`/operation-logs/doc/purchaseOrders/${orderId}`, { method: 'GET' });
  expect(response.status).toBe(403);
  const body = await jsonOf(response);
  expect(body.error?.reason).toBe('OPLOG_DOC_FORBIDDEN');
  const text = JSON.stringify(body);
  for (const key of ['items', 'changeSummary', 'price', orderId]) {
    expect(text, `403 不应回 ${key}`).not.toContain(String(key));
  }

  const allowed = await admin.fetch(`/operation-logs/doc/purchaseOrders/${orderId}`, { method: 'GET' });
  expect(allowed.status).toBe(200);
  // 建单本身也会留一条 create_purchase_order；这里只针对夹具注入的那条断言。
  const injected = ((await jsonOf(allowed)).items as Row[]).filter(
    (entry) => entry.requestId === logRequestId,
  );
  expect(injected).toHaveLength(1);
});

it('单据详情范围：申请人的「仅本人」范围外回 404，形状与详情端点一致', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const department = await admin.fetch('/departments', write({
    title: `范围部${unique('D')}`, code: unique('D'), kind: 'department',
  }));
  expect(department.status).toBe(201);
  const deptBody = await jsonOf(department);
  const deptData = (deptBody.data ?? deptBody) as Row;
  const departmentId = String(deptData.id ?? '');

  const scoped = (): Grant => ({
    resource: { type: 'composite', id: 'purchaseRequests' },
    actions: ['view', 'create'].map((action) => ({
      action,
      policy: { type: 'composite', scopes: { purchaseRequests: 'purchaseRequest.creatorOwn' } },
    })),
  });
  const a = await makeUser(admin, testApp,'r079owna', [scoped()]);
  const b = await makeUser(admin, testApp,'r079ownb', [scoped()]);
  // 请购单要求请购人是在职员工：给两个账号各建一条员工记录。
  await createEmployee(connection, String(a.user.id));
  await createEmployee(connection, String(b.user.id));
  const created = await a.fetch('/purchase-requests', write({ departmentId }));
  expect(created.status, `建请购单失败：${await created.clone().text()}`).toBe(201);
  const requestId = String((await jsonOf(created)).id ?? '');
  expect(requestId).not.toBe('');
  await addLog(admin, 'purchaseRequests', requestId, CHANGES, `r079-scope-${randomUUID()}`);

  const own = await a.fetch(`/operation-logs/doc/purchaseRequests/${requestId}`, { method: 'GET' });
  expect(own.status, '本人可读').toBe(200);
  const detail = await b.fetch(`/purchase-requests/${requestId}`, { method: 'GET' });
  const detailBody = await jsonOf(detail);
  const foreign = await b.fetch(`/operation-logs/doc/purchaseRequests/${requestId}`, { method: 'GET' });
  expect(foreign.status, '范围外回 404').toBe(404);
  expect(detail.status, '详情端点同样 404').toBe(404);
  expect((await jsonOf(foreign)).error?.reason).toBe(detailBody.error?.reason);
});

it('全局查询：没有 operationLogs.query 的角色 403；管理员不裁价格，只持 query 的角色裁', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const orderId = await makeOrder(admin, connection);
  const logRequestId = `r079-query-${randomUUID()}`;
  await addLog(admin, 'purchaseOrders', orderId, CHANGES, logRequestId);

  const ordinary = await makeUser(admin, testApp,'r079noquery', [viewGrant('purchaseOrders', ['view'])]);
  const denied = await ordinary.fetch('/operation-logs/query', { method: 'GET' });
  expect(denied.status).toBe(403);
  const deniedBody = await jsonOf(denied);
  expect(deniedBody.error?.reason).toBe('OPLOG_QUERY_FORBIDDEN');
  expect(JSON.stringify(deniedBody)).not.toContain('items');

  const queryOnly = await makeUser(admin, testApp,'r079query', [
    viewGrant('purchaseOrders', ['view']),
    viewGrant('operationLogs', ['query']),
  ]);
  const asQueryOnly = summaryOf(await jsonOf(await queryOnly.fetch('/operation-logs/query', { method: 'GET' })), logRequestId);
  expect(asQueryOnly.price).toEqual({ field: 'price', changed: true });
  expect(asQueryOnly.remark).toEqual({ field: 'remark', before: '旧备注', after: '新备注' });

  const asAdmin = summaryOf(await jsonOf(await admin.fetch('/operation-logs/query', { method: 'GET' })), logRequestId);
  expect(asAdmin.price).toEqual({ field: 'price', before: 100, after: 120 });

  const body = await jsonOf(await admin.fetch('/operation-logs/query', { method: 'GET' }));
  const dump = JSON.stringify(body);
  for (const key of ['email', 'mobile', 'department', 'ip', 'device']) {
    expect(dump, `全局查询不该出现 ${key}`).not.toContain(`"${key}"`);
  }
});

it('options 端点：回登记表全部单据类型与动作（去重按码排序），无权限 403', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const response = await admin.fetch('/operation-logs/options', { method: 'GET' });
  expect(response.status, `选项端点：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  expect(body.docTypes).toEqual(Object.keys(OPERATION_LOG_DOC_TYPES).sort());
  expect(body.actions).toEqual(
    [...new Set(WRITE_ENDPOINT_REGISTRY.map((row) => row.action))].sort(),
  );

  const ordinary = await makeUser(admin, testApp, 'r079opt', [
    viewGrant('purchaseOrders', ['view']),
  ]);
  const denied = await ordinary.fetch('/operation-logs/options', { method: 'GET' });
  expect(denied.status).toBe(403);
  const deniedBody = await jsonOf(denied);
  expect(deniedBody.error?.reason).toBe('OPLOG_QUERY_FORBIDDEN');
  expect(JSON.stringify(deniedBody)).not.toContain('docTypes');
});
