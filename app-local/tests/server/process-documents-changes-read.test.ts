// @vitest-environment node
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { notificationServiceToken } from '@nocobase/app-plugin-notification/server';
import type { Application } from '@nocobase/app-server/application';
import { afterEach, expect, vi } from 'vitest';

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
 * R-067「近期变更」读端点验收 1/2/3：真 Postgres、进程内服务器。
 * 只测 GET /process-documents/changes；五个既有端点不动。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  scope: 'test',
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const PASSWORD = 'R067changes-read-123!';
const SECRET = 'SECRET-BYTES-4A7F-不应出现在接口';
const PHONE = 'PHONE-PROBE-NOT-A-NUMBER';
const DEPARTMENT = `机密部门-${PHONE}`;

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
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 测试应用没启用 inbox 通道：照既有工艺文件测试那样替掉发送，断言只落在读端点上。 */
const stubNotifications = (app: Application): void => {
  const notifications = app.container.resolve(notificationServiceToken) as any;
  vi.spyOn(notifications, 'send').mockImplementation(async (input: any) => ({
    notificationId: randomUUID(),
    idempotencyKey: input.idempotencyKey,
    deduplicated: false,
    status: 'completed',
    deliveries: [],
  }));
};
afterEach(() => {
  vi.restoreAllMocks();
});

const upload = async (session: TestSession, name: string): Promise<string> => {
  const form = new FormData();
  form.append('file', new File([Buffer.from(`%PDF-1.4\n${SECRET}`)], name, { type: 'application/pdf' }));
  const response = await session.fetch('/doc-files', {
    method: 'POST', headers: { origin: ORIGIN }, body: form,
  });
  expect(response.status, `上传失败：${await response.clone().text()}`).toBe(201);
  return String((await jsonOf(response)).id);
};

const createDoc = async (
  session: TestSession, itemId: string, fileId: string, override: Row = {},
): Promise<Row> => {
  const response = await session.fetch('/process-documents', writeWithKey({
    itemId, category: 'drawing', name: '装配图纸.pdf', fileId, ...override,
  }, key()));
  expect(response.status, `建工艺文件失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
};

const appendChange = async (
  session: TestSession, documentId: string, reason: string,
): Promise<Row> => {
  const response = await session.fetch(
    `/process-documents/${encodeURIComponent(documentId)}/changes`,
    writeWithKey({ reason }, key()),
  );
  expect(response.status, `写变更失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
};

const makeRecipient = async (
  admin: TestSession, testApp: Parameters<typeof signIn>[0], role: string, suffix: string,
): Promise<{ id: string; name: string; email: string }> => {
  const app = (testApp as unknown as { application: Application }).application;
  const authz = app.container.resolve(authorizationToken);
  const short = role === 'quality_manager' ? 'qm'
    : role === 'quality_inspector' ? 'qi'
    : role === 'planning' ? 'pl' : 'ro';
  const username = unique(`r068${short}`);
  const email = `${username.toLowerCase()}@example.test`;
  const name = `${role}收件${suffix}`;
  const created = await admin.fetch('/users', write({ name, username, email, password: PASSWORD }));
  expect(created.status, `建收件人失败：${await created.clone().text()}`).toBe(201);
  const createdBody = await jsonOf(created);
  const id = String((createdBody.data as Row | undefined)?.id ?? createdBody.id ?? '');
  expect(id, '建收件人响应应当带 id').not.toBe('');
  await authz.permissionSets.assign({ subject: { type: 'user', id }, permissionSet: role });
  return { id, name, email };
};

const ENTRY_KEYS = [
  'category', 'createdAt', 'docKey', 'documentId', 'id', 'item',
  'name', 'reason', 'recipients', 'uploader', 'version',
];

test('R-067 新增读端点验收1：新版本写原因与两名收件人后能查到，快照对得上、按时刻倒序', async ({
  testApp, connection, app,
}) => {
  stubNotifications(app);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeRecipient(admin, testApp, 'planning', '甲');
  const quality = await makeRecipient(admin, testApp, 'quality_manager', '乙');

  const itemId = await createItem(connection);
  const v1 = await createDoc(admin, itemId, await upload(admin, 'v1.pdf'));
  const v2 = await createDoc(admin, itemId, await upload(admin, 'v2.pdf'), {
    docKey: String(v1.docKey),
  });
  const posted = await appendChange(admin, String(v2.id), '  尺寸与公差修订  ');
  expect(posted.reason).toBe('尺寸与公差修订');

  const response = await admin.fetch(`/process-documents/changes?itemId=${itemId}`, get());
  expect(response.status, `读变更列表失败：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  expect(body.total).toBe(1);
  expect(body.page).toBe(1);
  expect(body.pageSize).toBe(20);
  const entry = (body.items as Row[])[0];
  expect(entry).toBeDefined();
  expect(Object.keys(entry!).sort()).toEqual(ENTRY_KEYS);
  expect(entry).toMatchObject({
    id: posted.id,
    documentId: v2.id,
    docKey: v1.docKey,
    version: 2,
    category: 'drawing',
    name: '装配图纸.pdf',
    reason: '尺寸与公差修订',
    createdAt: posted.at,
  });
  expect(Object.keys(entry!.uploader as Row).sort()).toEqual(['name', 'userId']);
  expect(entry!.uploader).toEqual(posted.actor);
  expect((entry!.recipients as Row[]).map((row) => row.userId).sort())
    .toEqual([planner.id, quality.id].sort());
  for (const recipient of entry!.recipients as Row[]) {
    expect(Object.keys(recipient).sort()).toEqual(['name', 'userId']);
  }
  expect(Object.keys(entry!.item as Row).sort()).toEqual(['code', 'itemId', 'name']);
  expect((entry!.item as Row).itemId).toBe(itemId);

  // 再写一条：按变更时刻倒序，新的一条排在前面。
  await pause(60);
  const second = await appendChange(admin, String(v2.id), '第二次变更');
  const again = await jsonOf(await admin.fetch(
    `/process-documents/changes?itemId=${itemId}`, get(),
  ));
  expect(again.total).toBe(2);
  const items = again.items as Row[];
  expect(items.map((row) => row.id)).toEqual([second.id, posted.id]);
  expect(items.map((row) => row.reason)).toEqual(['第二次变更', '尺寸与公差修订']);
  expect(String(items[0]!.createdAt) >= String(items[1]!.createdAt)).toBe(true);
}, TIMEOUT);

test('R-067 新增读端点验收2：itemId / category / from / to 各筛一条，pageSize=101 报 400，分页正确', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const itemC = await createItem(connection);
  const docA = await createDoc(admin, itemA, await upload(admin, 'A.pdf'));
  const docB = await createDoc(admin, itemB, await upload(admin, 'B.pdf'), {
    category: 'workInstruction', name: '作业指导书.pdf',
  });
  const docC = await createDoc(admin, itemC, await upload(admin, 'C.pdf'));
  const changeA = await appendChange(admin, String(docA.id), '甲变更');
  await pause(60);
  const changeB = await appendChange(admin, String(docB.id), '乙变更');
  await pause(60);
  const changeC = await appendChange(admin, String(docC.id), '丙变更');

  const byItem = await jsonOf(await admin.fetch(
    `/process-documents/changes?itemId=${itemB}`, get(),
  ));
  expect(byItem.total).toBe(1);
  expect((byItem.items as Row[])[0]).toMatchObject({ documentId: docB.id, reason: '乙变更' });

  const byCategory = await jsonOf(await admin.fetch(
    '/process-documents/changes?category=workInstruction', get(),
  ));
  expect(byCategory.total).toBe(1);
  expect((byCategory.items as Row[])[0]).toMatchObject({ documentId: docB.id, category: 'workInstruction' });

  const fromB = await jsonOf(await admin.fetch(
    `/process-documents/changes?from=${encodeURIComponent(String(changeB.at))}`, get(),
  ));
  expect(fromB.total).toBe(2);
  expect((fromB.items as Row[]).map((row) => row.reason).sort()).toEqual(['乙变更', '丙变更'].sort());
  const toB = await jsonOf(await admin.fetch(
    `/process-documents/changes?to=${encodeURIComponent(String(changeB.at))}`, get(),
  ));
  expect(toB.total).toBe(2);
  expect((toB.items as Row[]).map((row) => row.reason).sort()).toEqual(['甲变更', '乙变更'].sort());
  const exactB = await jsonOf(await admin.fetch(
    `/process-documents/changes?from=${encodeURIComponent(String(changeB.at))}&to=${encodeURIComponent(String(changeB.at))}`,
    get(),
  ));
  expect(exactB.total).toBe(1);
  expect((exactB.items as Row[])[0]).toMatchObject({ id: changeB.id });

  const tooBig = await admin.fetch('/process-documents/changes?pageSize=101', get());
  expect(tooBig.status).toBe(400);
  expect((await jsonOf(tooBig)).error).toBeDefined();

  for (const [page, expected] of [[1, changeC], [2, changeB], [3, changeA]] as const) {
    const paged = await jsonOf(await admin.fetch(
      `/process-documents/changes?pageSize=1&page=${page}`, get(),
    ));
    expect(paged.total).toBe(3);
    expect(paged.page).toBe(page);
    expect(paged.pageSize).toBe(1);
    expect(paged.items as Row[]).toHaveLength(1);
    expect((paged.items as Row[])[0]).toMatchObject({ id: expected.id });
  }
}, TIMEOUT);

test('R-067 新增读端点验收3 + 暴露面：无 view 角色 403 无内容，回包全文无文件/地址/邮箱/手机/部门', async ({
  testApp, connection, app,
}) => {
  stubNotifications(app);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeRecipient(admin, testApp, 'planning', '丙');
  const quality = await makeRecipient(admin, testApp, 'quality_manager', '丁');
  const deptId = `dept-${randomUUID()}`;
  await connection.query.insertInto('departments').values({
    id: deptId, title: DEPARTMENT, parentId: null, managerId: null,
    active: true, sortOrder: 0, createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  await connection.query.insertInto('departmentMembers').values({
    id: `dm-${randomUUID()}`, departmentId: deptId, userId: planner.id,
    isPrimary: true, createdAt: new Date(),
  }).execute();

  const itemId = await createItem(connection);
  const doc = await createDoc(admin, itemId, await upload(admin, 'secret.pdf'));
  const posted = await appendChange(admin, String(doc.id), '泄漏探针');
  expect((posted.recipients as Row[]).map((row) => row.userId).sort())
    .toEqual([planner.id, quality.id].sort());

  const { session: buyer } = await makeRoleUser(admin, testApp, 'r067changesdenied', [
    { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'view' }] },
  ]);
  const denied = await buyer.fetch('/process-documents/changes', get());
  expect(denied.status, `无 view 应 403：${await denied.clone().text()}`).toBe(403);
  const deniedBody = await jsonOf(denied);
  expect(Object.keys(deniedBody)).toEqual(['error']);
  expect(deniedBody.error?.reason).toBe('PROCESS_DOC_FORBIDDEN');
  const deniedText = JSON.stringify(deniedBody);
  expect(deniedText).not.toContain('items');
  expect(deniedText).not.toContain(SECRET);
  expect(deniedText).not.toContain('泄漏探针');

  const response = await admin.fetch(`/process-documents/changes?itemId=${itemId}`, get());
  expect(response.status, `读变更列表失败：${await response.clone().text()}`).toBe(200);
  const raw = await response.text();
  const body = JSON.parse(raw) as Row;
  const entry = (body.items as Row[])[0];
  expect(entry).toBeDefined();
  expect(Object.keys(entry!).sort()).toEqual(ENTRY_KEYS);
  for (const forbidden of [
    SECRET, 'doc-files', 'storageKey', '/download', 'contentType',
    '@', DEPARTMENT, PHONE, '机密部门', 'department', 'email', 'phone',
  ]) {
    expect(raw, `回包全文不应出现 ${forbidden}`).not.toContain(forbidden);
  }
  for (const person of [entry!.uploader as Row, ...(entry!.recipients as Row[])]) {
    expect(Object.keys(person).sort()).toEqual(['name', 'userId']);
  }
}, TIMEOUT);
