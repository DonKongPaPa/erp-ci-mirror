// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee, createOrder, get, jsonOf, makeRoleUser, unique, write, type Row,
} from '../helpers/orders.js';
import {
  approverResolutionServiceToken,
  type ApproverResolutionService,
} from '../../server/providers/approver-resolution.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-080 一期第二片验收 3/6（真 Postgres）：审批人解析两类，以及授权反向四条。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const PATH = '/document-corrections';
const TIMEOUT = 30_000;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);
type Ctx = Parameters<typeof signIn>[0];
type Conn = DatabaseConnection;

async function makeUser(admin: TestSession, testApp: Ctx, roles: readonly string[]): Promise<{
  id: string; session: TestSession;
}> {
  const username = `r08z${marker()}`;
  const response = await admin.fetch('/users', write({
    name: username, username, email: `${username}@example.test`,
    password: 'R080-authz-test-123!', roleScopes: { app: [...roles] },
  }));
  expect(response.status, `建用户失败：${await response.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(response)).data as Row).id);
  return { id, session: await signIn(testApp, { username, password: 'R080-authz-test-123!' }) };
}

async function makeDepartment(admin: TestSession, connection: Conn, managerId?: string): Promise<string> {
  const code = unique('D8Z');
  const response = await admin.fetch('/departments', write({
    title: `授权测试部${code}`, code, kind: 'department',
  }));
  const id = String(((await jsonOf(response)).data as Row).id);
  await connection.query.updateTable('departments')
    .set({ active: true, ...(managerId === undefined ? {} : { managerId }) })
    .where('id', '=', id).execute();
  return id;
}

async function setPrimary(connection: Conn, userId: string, departmentId: string): Promise<void> {
  await connection.query.insertInto('departmentMembers').values({
    id: `dm-${randomUUID()}`, departmentId, userId, isPrimary: true, createdAt: new Date(),
  }).execute();
}

async function submittedOrder(session: TestSession, connection: Conn): Promise<Row> {
  const item = await createItem(connection);
  const order = await createOrder(session, 'purchase', {
    remark: '授权测试订单',
    lines: [{ itemId: item, qty: 2, price: 3 }],
  });
  const submitted = await session.fetch(`/purchase-orders/${String(order.id)}/submit`, write());
  expect(submitted.status, `提交失败：${await submitted.clone().text()}`).toBe(200);
  return { id: String(order.id), docNo: String(order.orderNo ?? '') };
}

async function request(session: TestSession, docId: string): Promise<Row> {
  const response = await session.fetch(PATH, write({
    docType: 'purchaseOrders', docId,
    reason: '授权测试更正', details: [{ field: 'remark', before: 'a', after: 'b' }],
  }));
  expect(response.status, `发起失败：${await response.clone().text()}`).toBe(201);
  return (await jsonOf(response)).data as Row;
}

test('审批人解析：部门主管优先，无主部门回落 root；财务类取 finance 权限集加 root', async ({
  app, testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const resolver = app.container.resolve(approverResolutionServiceToken) as ApproverResolutionService;
  const root = await connection.query.selectFrom('user')
    .select('id').where('username', '=', 'nocobase').executeTakeFirst();
  const rootId = String(root?.id ?? '');
  expect(rootId).not.toBe('');

  const manager = await makeUser(admin, testApp, ['staff']);
  const applicant = await makeUser(admin, testApp, ['purchase']);
  await createEmployee(connection, applicant.id);
  const departmentId = await makeDepartment(admin, connection, manager.id);
  await setPrimary(connection, applicant.id, departmentId);
  expect(await resolver.resolveApplicantDepartment(connection, applicant.id)).toEqual([manager.id]);

  const orphan = await makeUser(admin, testApp, ['purchase']);
  expect(await resolver.resolveApplicantDepartment(connection, orphan.id)).toEqual([rootId]);

  const financeUser = await makeUser(admin, testApp, ['finance']);
  const financeIds = await resolver.resolveFinance();
  expect(financeIds).toContain(financeUser.id);
  expect(financeIds).toContain(rootId);
}, 60_000);

/** staff 是建人时自动指派的基线角色，带 request 与 review；这里只拿掉这两个动作来验反向。 */
async function stripStaffCorrectionActions(app: { container: { resolve(token: typeof authorizationToken): {
  permissionSets: {
    get(key: string): Promise<{ revision?: string; grants: unknown } | undefined>;
    update(key: string, values: { key: string; grants: unknown }, revision: string): Promise<unknown>;
  };
} } }): Promise<void> {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const set = await sets.get('staff');
  if (set === undefined || set.revision === undefined) return;
  const grants = structuredClone(set.grants) as {
    resource: { type: string; id: string }; actions: { action: string }[];
  }[];
  for (const grant of grants) {
    if (grant.resource.type === 'composite' && grant.resource.id === 'documentCorrections') {
      grant.actions = grant.actions.filter((action) =>
        action.action !== 'request' && action.action !== 'review');
    }
  }
  await sets.update('staff', { key: 'staff', grants }, set.revision);
}

test('授权反向：没有 request 的发起 403；申请人列表只看自己的；无 review 看别人的 404', async ({
  app, testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const owner = await makeUser(admin, testApp, ['purchase']);
  const other = await makeUser(admin, testApp, ['purchase']);
  const orderA = await submittedOrder(owner.session, connection);
  const orderB = await submittedOrder(other.session, connection);
  const mine = await request(owner.session, orderA.id);
  const theirs = await request(other.session, orderB.id);
  await stripStaffCorrectionActions(app);

  const noRequest = await makeRoleUser(admin, testApp, 'r080noreq', [
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }] },
  ]);
  // 用一张没有进行中申请的单，确保这里量的是 request 授权而不是 in-progress 规则。
  const freeOrder = await submittedOrder(owner.session, connection);
  const denied = await noRequest.session.fetch(PATH, write({
    docType: 'purchaseOrders', docId: freeOrder.id, reason: '无权限',
    details: [{ field: 'remark', after: 'b' }],
  }));
  expect(denied.status).toBe(403);

  const list = await owner.session.fetch(PATH, get());
  expect(list.status).toBe(200);
  const items = ((await jsonOf(list)).items ?? []) as Row[];
  expect(items.map((entry) => String(entry.id))).toContain(String(mine.id));
  expect(items.map((entry) => String(entry.id))).not.toContain(String(theirs.id));

  const viewer = await makeRoleUser(admin, testApp, 'r080viewer', [
    { resource: { type: 'composite', id: 'documentCorrections' }, actions: [{ action: 'view' }] },
  ]);
  const foreign = await viewer.session.fetch(`${PATH}/${String(theirs.id)}`, get());
  expect(foreign.status).toBe(404);
}, TIMEOUT);

test('授权反向：没有那张单读动作的发起 403 CORRECTION_DOC_FORBIDDEN，不透露单据内容', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const owner = await makeUser(admin, testApp, ['purchase']);
  const order = await submittedOrder(owner.session, connection);
  const noDoc = await makeRoleUser(admin, testApp, 'r080nodoc', [
    { resource: { type: 'composite', id: 'documentCorrections' }, actions: [{ action: 'request' }] },
  ]);
  const denied = await noDoc.session.fetch(PATH, write({
    docType: 'purchaseOrders', docId: order.id, reason: '没有读动作',
    details: [{ field: 'remark', after: 'b' }],
  }));
  expect(denied.status).toBe(403);
  const text = await denied.text();
  expect((JSON.parse(text) as Row).error?.reason).toBe('CORRECTION_DOC_FORBIDDEN');
  expect(text).not.toContain(String(order.docNo ?? '___never___'));
}, TIMEOUT);
