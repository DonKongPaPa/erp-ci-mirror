// @vitest-environment node
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createItem } from '../helpers/inventory.js';
import {
  get,
  jsonOf,
  makeRoleUser,
  ORIGIN,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-067 第一片验收 6（三条授权反向断言）+ 类型/大小白名单：
 * 没有动作一律 403 且响应不带内容；通用附件路由不放行；类型 415、超限 413。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const PASSWORD = 'R067-process-authz-123!';

const key = () => `${Date.now()}.${randomUUID()}`;
const writeWithKey = (body: unknown, idempotencyKey: string): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': idempotencyKey,
  },
  body: JSON.stringify(body),
});

const upload = async (session: TestSession, name: string): Promise<Row> => {
  const form = new FormData();
  form.append('file', new File([Buffer.from('%PDF-1.4\n授权测试内容')], name, { type: 'application/pdf' }));
  const response = await session.fetch('/doc-files', {
    method: 'POST', headers: { origin: ORIGIN }, body: form,
  });
  expect(response.status).toBe(201);
  return await jsonOf(response);
};

const createDoc = async (session: TestSession, itemId: string, fileId: string): Promise<Row> => {
  const response = await session.fetch('/process-documents', writeWithKey({
    itemId, category: 'drawing', name: '图纸.pdf', fileId,
  }, key()));
  expect(response.status, `建工艺文件失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
};

const makeNamedUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<TestSession> => {
  const app = (testApp as unknown as { application: Application }).application;
  const authz = app.container.resolve(authorizationToken);
  const username = unique(`r067${role}`);
  const created = await admin.fetch('/users', write({
    name: `${role}测试用户`, username,
    email: `${username.toLowerCase()}@example.test`, password: PASSWORD,
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  await authz.permissionSets.assign({ subject: { type: 'user', id }, permissionSet: role });
  return await signIn(testApp, { username, password: PASSWORD });
};

test('R-067 验收6：planning 上传、停用、写变更记录都 403 且库里没有新行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeNamedUser(admin, testApp, 'planning');
  const itemId = await createItem(connection);
  const mine = await upload(admin, 'admin.pdf');
  const doc = await createDoc(admin, itemId, String(mine.id));

  const file = await upload(planner, 'planner.pdf');
  const created = await planner.fetch('/process-documents', writeWithKey({
    itemId, category: 'drawing', name: '图纸.pdf', fileId: String(file.id),
  }, key()));
  expect(created.status).toBe(403);
  const createdBody = await jsonOf(created);
  expect(createdBody.error?.reason).toBe('PROCESS_DOC_FORBIDDEN');
  expect(JSON.stringify(createdBody)).not.toContain('docKey');

  const disabled = await planner.fetch(`/process-documents/${String(doc.id)}/disable`, writeWithKey({}, key()));
  expect(disabled.status).toBe(403);
  const change = await planner.fetch(`/process-documents/${String(doc.id)}/changes`, writeWithKey({ reason: '改' }, key()));
  expect(change.status).toBe(403);
  const rows = await connection.query.selectFrom('process_documents').select('id').execute();
  expect(rows).toHaveLength(1);
  expect((await connection.query.selectFrom('process_document_changes').select('id').execute())).toHaveLength(0);
  const stored = await connection.query.selectFrom('doc_files')
    .select('ownerId', 'ownerType').where('id', '=', String(file.id)).executeTakeFirst();
  expect(stored?.ownerId).toBeNull();
}, TIMEOUT);

test('R-067 验收6：无任何本资源动作的角色连列表都读不到，403 响应没有 items', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = await makeNamedUser(admin, testApp, 'purchase');
  await createDoc(admin, await createItem(connection), String((await upload(admin, 'list.pdf')).id));

  const response = await buyer.fetch('/process-documents', get());
  expect(response.status, `采购列表失败：${await response.clone().text()}`).toBe(403);
  const body = await jsonOf(response);
  expect(body.error?.reason).toBe('PROCESS_DOC_FORBIDDEN');
  expect(Object.keys(body)).toEqual(['error']);
  expect(JSON.stringify(body)).not.toContain('items');
  expect(JSON.stringify(body)).not.toContain('docKey');
}, TIMEOUT);

test('R-067 验收6：有 view 没有 download 的角色下载 403 且响应没有文件内容', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: viewer } = await makeRoleUser(admin, testApp, 'r067noviewdownload', [
    { resource: { type: 'composite', id: 'processDocuments' }, actions: [{ action: 'view' }] },
    {
      resource: { type: 'composite', id: 'items' },
      actions: [{ action: 'view', policy: { type: 'composite', scopes: {} } }],
    },
  ]);
  const doc = await createDoc(admin, await createItem(connection), String((await upload(admin, 'secret.pdf')).id));

  const list = await viewer.fetch('/process-documents', get());
  expect(list.status, `有 view 应能读列表：${await list.clone().text()}`).toBe(200);
  const download = await viewer.fetch(`/process-documents/${String(doc.id)}/download`, get());
  expect(download.status).toBe(403);
  const text = await download.text();
  expect(text).not.toContain('授权测试内容');
  expect(text).not.toContain('storageKey');
}, TIMEOUT);

test('R-067 验收6：通用 doc-files 下载路由对工艺文件附件一律 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const file = await upload(admin, 'generic.pdf');
  const doc = await createDoc(admin, await createItem(connection), String(file.id));
  const stored = await connection.repository<Row>('docFiles')
    .findOne({ filter: { id: String(file.id) } });
  expect(stored?.ownerType).toBe('processDocument');
  expect(stored?.ownerId).toBe(String(doc.id));

  const { session: other } = await makeRoleUser(admin, testApp, 'r067generic', [
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }] },
  ]);
  for (const session of [admin, other]) {
    const response = await session.fetch(`/doc-files/${String(file.id)}/content`, get());
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('授权测试内容');
  }
}, TIMEOUT);

test('R-067 验收：绑定文件类型不在白名单 415、超限 413，都不建版本行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const adminRow = await connection.query.selectFrom('user')
    .select('id').where('username', '=', 'nocobase').executeTakeFirstOrThrow();
  const userId = String(adminRow.id);
  const itemId = await createItem(connection);
  const now = new Date();

  const before = await connection.query.selectFrom('process_documents').select('id').execute();
  const badTypeId = `bad-${randomUUID()}`;
  await connection.query.insertInto('doc_files').values({
    id: badTypeId, ownerType: '', ownerId: null, name: 'evil.exe',
    contentType: 'application/x-msdownload', size: 4,
    storageKey: `doc-files/${badTypeId}.exe`, createdById: userId, createdAt: now,
  }).execute();
  const badType = await admin.fetch('/process-documents', writeWithKey({
    itemId, category: 'drawing', name: 'evil.exe', fileId: badTypeId,
  }, key()));
  expect(badType.status, `类型校验失败：${await badType.clone().text()}`).toBe(415);
  expect((await jsonOf(badType)).error?.reason).toBe('PROCESS_DOC_FILE_TYPE_INVALID');

  const bigId = `big-${randomUUID()}`;
  await connection.query.insertInto('doc_files').values({
    id: bigId, ownerType: '', ownerId: null, name: 'huge.pdf',
    contentType: 'application/pdf', size: 10 * 1024 * 1024 + 1,
    storageKey: `doc-files/${bigId}.pdf`, createdById: userId, createdAt: now,
  }).execute();
  const tooBig = await admin.fetch('/process-documents', writeWithKey({
    itemId, category: 'drawing', name: 'huge.pdf', fileId: bigId,
  }, key()));
  expect(tooBig.status).toBe(413);
  expect((await jsonOf(tooBig)).error?.reason).toBe('PROCESS_DOC_FILE_TOO_LARGE');

  const after = await connection.query.selectFrom('process_documents').select('id').execute();
  expect(after).toHaveLength(before.length);
}, TIMEOUT);
