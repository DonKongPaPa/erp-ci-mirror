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
import { expect, vi } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createItem } from '../helpers/inventory.js';
import {
  get,
  jsonOf,
  ORIGIN,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-067 第一片验收 2/3/4/5/7：版本递增与旧版可下载、停用与历史、原因必填与快照、
 * 通知真发到指派人、下载响应头与文件不可用。全部走真 Postgres 与进程内服务器。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const PASSWORD = 'R067-process-docs-123!';

const key = () => `${Date.now()}.${randomUUID()}`;

const writeWithKey = (body: unknown, idempotencyKey: string, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': idempotencyKey,
  },
  body: JSON.stringify(body),
});

const upload = (
  session: TestSession,
  name: string,
  content = '工艺文件测试内容',
  type = 'application/pdf',
): Promise<Response> => {
  const form = new FormData();
  form.append('file', new File([content], name, { type }));
  return session.fetch('/doc-files', {
    method: 'POST',
    headers: { origin: ORIGIN },
    body: form,
  });
};

const uploadedId = async (session: TestSession, name: string, content?: string) => {
  const response = await upload(session, name, content);
  expect(response.status, `上传失败：${await response.clone().text()}`).toBe(201);
  return String((await jsonOf(response)).id);
};

const createDoc = async (
  session: TestSession,
  itemId: string,
  fileId: string,
  override: Row = {},
  idempotencyKey = key(),
): Promise<Row> => {
  const response = await session.fetch('/process-documents', writeWithKey({
    itemId,
    category: 'drawing',
    name: '装配图纸.pdf',
    fileId,
    ...override,
  }, idempotencyKey));
  expect(response.status, `新建版本失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
};

const makeAssignedUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<{ id: string; session: TestSession }> => {
  const app = (testApp as unknown as { application: Application }).application;
  const authz = app.container.resolve(authorizationToken);
  const shortRole = role === 'quality_manager' ? 'qm'
    : role === 'quality_inspector' ? 'qi'
    : role === 'planning' ? 'pl' : role.slice(0, 5);
  const username = unique(`r067${shortRole}`);
  const created = await admin.fetch('/users', write({
    name: `${role}测试用户`,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  const id = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  expect(id).not.toBe('');
  await authz.permissionSets.assign({
    subject: { type: 'user', id },
    permissionSet: role,
  });
  return { id, session: await signIn(testApp, { username, password: PASSWORD }) };
};

const fakeNotifications = (app: Application) => {
  const notifications = app.container.resolve(notificationServiceToken) as any;
  const sent: any[] = [];
  const spy = vi.spyOn(notifications, 'send').mockImplementation(async (input: any) => {
    sent.push(input);
    return {
      notificationId: randomUUID(),
      idempotencyKey: input.idempotencyKey,
      deduplicated: false,
      status: 'completed',
      deliveries: [],
    };
  });
  return { sent, spy };
};

test('R-067 验收2：版本递增、历史两行、旧版字节一致、唯一索引挡重复、幂等不产 v3', async ({
  testApp, connection, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const file1 = await uploadedId(admin, 'v1.pdf', 'v1-bytes-工艺文件');
  const v1 = await createDoc(admin, itemId, file1);
  expect(v1.version).toBe(1);
  expect(v1).toMatchObject({
    category: 'drawing',
    name: '装配图纸.pdf',
    status: 'active',
    description: null,
  });
  expect(Object.keys(v1.item as Row).sort()).toEqual(['code', 'itemId', 'name']);
  expect(Object.keys(v1.uploader as Row).sort()).toEqual(['name', 'userId']);

  const file2 = await uploadedId(admin, 'v2.pdf', 'v2-bytes-工艺文件');
  const docKey = String(v1.docKey);
  const v2 = await createDoc(admin, itemId, file2, { docKey });
  expect(v2.version).toBe(2);

  const history = await jsonOf(await admin.fetch(
    `/process-documents?docKey=${encodeURIComponent(docKey)}&status=all`, get(),
  ));
  expect(history.total).toBe(2);
  expect((history.items as Row[]).map((row) => row.version)).toEqual([2, 1]);

  const v1Download = await admin.fetch(`/process-documents/${String(v1.id)}/download`, get());
  expect(v1Download.status).toBe(200);
  expect(await v1Download.text()).toBe('v1-bytes-工艺文件');
  expect(v1Download.headers.get('cache-control')).toBe('private, no-store');
  expect(v1Download.headers.get('x-content-type-options')).toBe('nosniff');
  expect(v1Download.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
  expect(v1Download.headers.get('content-disposition')).toContain('attachment');

  // 同一 (itemId, docKey, version) 再插一次被唯一索引挡住。
  await expect(connection.query.insertInto('process_documents').values({
    id: `pd-${randomUUID()}`, item_id: itemId, doc_key: docKey, category: 'drawing',
    name: '重复.pdf', version: 2, status: 'active', uploader_id: 'r067-test',
    created_at: new Date(),
  }).execute()).rejects.toThrow();

  // 同一把键换请求体：409；同一把键同一请求体：返回第一次的行，不追加版本。
  const conflictKey = key();
  expect((await admin.fetch('/process-documents', writeWithKey({
    itemId, category: 'other', name: '另一份.pdf', fileId: await uploadedId(admin, 'other.pdf'),
  }, conflictKey))).status).toBe(201);
  const conflict = await admin.fetch('/process-documents', writeWithKey({
    itemId, category: 'toolingPlan', name: '工装方案.pdf',
    fileId: await uploadedId(admin, 'tooling.pdf'),
  }, conflictKey));
  expect(conflict.status).toBe(409);

  const replayKey = key();
  const body = {
    itemId, category: 'toolingPlan', name: '工装方案.pdf',
    fileId: await uploadedId(admin, 'tooling.pdf'),
  };
  const once = await admin.fetch('/process-documents', writeWithKey(body, replayKey));
  expect(once.status, `首次请求失败：${await once.clone().text()}`).toBe(201);
  const again = await admin.fetch('/process-documents', writeWithKey(body, replayKey));
  expect(again.status).toBe(201);
  expect(again.headers.get('Idempotency-Replayed')).toBe('true');
  expect((await jsonOf(again)).id).toBe((await jsonOf(once)).id);
  const all = await jsonOf(await admin.fetch(
    `/process-documents?docKey=${encodeURIComponent(docKey)}&status=all&pageSize=100`, get(),
  ));
  expect(all.total).toBe(2);
  expect(app).toBeTruthy();
}, TIMEOUT);

test('R-067 验收3：停用后默认列表不显示，历史与旧版下载仍在，没有启用/删除端点', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const v1 = await createDoc(admin, itemId, await uploadedId(admin, 'v1.pdf'));
  const docKey = String(v1.docKey);
  const v2 = await createDoc(admin, itemId, await uploadedId(admin, 'v2.pdf'), { docKey });

  const disabled = await admin.fetch(`/process-documents/${String(v2.id)}/disable`, writeWithKey({}, key()));
  expect(disabled.status, `停用失败：${await disabled.clone().text()}`).toBe(200);
  expect(await jsonOf(disabled)).toMatchObject({ id: v2.id, status: 'disabled' });

  // R-080：工艺文件停用不是作废，不要求原因；理由不再写固定串，而是留空。
  const disableLogs = (await connection.query.selectFrom('operationLogs').selectAll().execute())
    .filter((row) => row.docId === String(v2.id) && row.action === 'disable');
  expect(disableLogs).toHaveLength(1);
  expect(disableLogs[0]!.reason).toBeNull();

  const defaultList = await jsonOf(await admin.fetch(
    `/process-documents?itemId=${itemId}`, get(),
  ));
  expect((defaultList.items as Row[]).map((row) => row.id)).not.toContain(v2.id);
  const disabledList = await jsonOf(await admin.fetch(
    `/process-documents?itemId=${itemId}&status=disabled`, get(),
  ));
  expect((disabledList.items as Row[]).map((row) => row.id)).toContain(v2.id);
  const history = await jsonOf(await admin.fetch(
    `/process-documents?docKey=${encodeURIComponent(docKey)}&status=all`, get(),
  ));
  expect(history.total).toBe(2);
  expect((await admin.fetch(`/process-documents/${String(v2.id)}/download`, get())).status).toBe(200);

  // 已停用再停用一次：200，不写第二行。
  expect((await admin.fetch(`/process-documents/${String(v2.id)}/disable`, writeWithKey({}, key()))).status).toBe(200);
  const changes = await connection.query.selectFrom('process_document_changes')
    .select('id').execute();
  expect(changes).toHaveLength(0);
  expect((await admin.fetch(`/process-documents/${String(v1.id)}/enable`, writeWithKey({}, key()))).status).toBe(404);
  expect((await admin.fetch(`/process-documents/${String(v2.id)}`, {
    method: 'DELETE', headers: { origin: ORIGIN },
  })).status).toBe(404);
}, TIMEOUT);

test('R-067 验收4：原因必填、快照忽略客户端字段、幂等重放不追加', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const v1 = await createDoc(admin, itemId, await uploadedId(admin, 'v1.pdf'));
  const v2 = await createDoc(admin, itemId, await uploadedId(admin, 'v2.pdf'), {
    docKey: String(v1.docKey),
  });
  const changeUrl = `/process-documents/${String(v2.id)}/changes`;

  const missing = await admin.fetch(changeUrl, writeWithKey({}, key()));
  expect(missing.status).toBe(400);
  expect((await jsonOf(missing)).error?.reason).toBe('PROCESS_DOC_REASON_REQUIRED');
  const blank = await admin.fetch(changeUrl, writeWithKey({ reason: '   ' }, key()));
  expect(blank.status).toBe(400);
  expect((await connection.query.selectFrom('process_document_changes').select('id').execute())).toHaveLength(0);

  const reasonKey = key();
  const created = await admin.fetch(changeUrl, writeWithKey({
    reason: '  尺寸修订  ',
    fromVersion: 99,
    toVersion: 99,
    recipients: [{ userId: 'smuggled', name: '塞入的收件人' }],
  }, reasonKey));
  expect(created.status, `写变更失败：${await created.clone().text()}`).toBe(201);
  const change = await jsonOf(created);
  expect(change).toMatchObject({
    processDocumentId: v2.id,
    fromVersion: 1,
    toVersion: 2,
    reason: '尺寸修订',
  });
  expect(Object.keys(change.actor as Row).sort()).toEqual(['name', 'userId']);
  for (const recipient of change.recipients as Row[]) {
    expect(Object.keys(recipient).sort()).toEqual(['name', 'userId']);
  }
  const stored = await connection.query.selectFrom('process_document_changes')
    .selectAll().execute();
  expect(stored).toHaveLength(1);
  expect(stored[0]?.reason).toBe('尺寸修订');
  expect(Number(stored[0]?.fromVersion)).toBe(1);
  expect(Number(stored[0]?.toVersion)).toBe(2);
  expect(JSON.stringify(stored[0]?.recipients)).not.toContain('smuggled');
  expect(JSON.stringify(stored[0]?.recipients)).not.toContain('@');

  const replay = await admin.fetch(changeUrl, writeWithKey({
    reason: '  尺寸修订  ',
    fromVersion: 99,
    toVersion: 99,
    recipients: [{ userId: 'smuggled', name: '塞入的收件人' }],
  }, reasonKey));
  expect(replay.status).toBe(201);
  expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  expect((await jsonOf(replay)).id).toBe(change.id);
  expect((await connection.query.selectFrom('process_document_changes').select('id').execute())).toHaveLength(1);
}, TIMEOUT);

test('R-067 验收5：通知发给指派人、去重、重放不重发、无指派时不发', async ({
  testApp, connection, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeAssignedUser(admin, testApp, 'planning');
  const quality = await makeAssignedUser(admin, testApp, 'quality_manager');
  const inspector = await makeAssignedUser(admin, testApp, 'quality_inspector');
  const { sent, spy } = fakeNotifications(app);
  try {
    const itemId = await createItem(connection);
    const v1 = await createDoc(admin, itemId, await uploadedId(admin, 'v1.pdf'));
    const v2 = await createDoc(admin, itemId, await uploadedId(admin, 'v2.pdf'), {
      docKey: String(v1.docKey),
    });
    const changeKey = key();
    const first = await admin.fetch(`/process-documents/${String(v2.id)}/changes`, writeWithKey({
      reason: '图纸改版',
    }, changeKey));
    expect(first.status, `写变更失败：${await first.clone().text()}`).toBe(201);
    const change = await jsonOf(first);
    expect(change.notificationsSent).toBe(3);
    expect(sent).toHaveLength(1);
    expect(sent[0].idempotencyKey).toBe(`process-document-change:${change.id}`);
    expect(new Set(sent[0].messages.inbox.to).size).toBe(3);
    for (const id of [planner.id, quality.id, inspector.id]) {
      expect(sent[0].messages.inbox.to).toContain(id);
    }
    expect((change.recipients as Row[]).map((row) => row.userId).sort()).toEqual(
      [planner.id, quality.id, inspector.id].sort(),
    );
    for (const recipient of change.recipients as Row[]) {
      expect(Object.keys(recipient).sort()).toEqual(['name', 'userId']);
    }
    expect(JSON.stringify(change.recipients)).not.toContain('@');

    const replay = await admin.fetch(`/process-documents/${String(v2.id)}/changes`, writeWithKey({
      reason: '图纸改版',
    }, changeKey));
    expect(replay.status).toBe(201);
    expect(sent).toHaveLength(1);
    expect((await jsonOf(replay)).notificationsSent).toBe(3);
    spy.mockRestore();
    // 没有收件人：撤掉三个收件角色上的全部指派，变更照写、不发通知。
    const authz = (app as unknown as { container: any }).container.resolve(authorizationToken);
    const assigned = await authz.permissionSets.listAssignments();
    for (const assignment of assigned) {
      if ([planner.id, quality.id, inspector.id].includes(assignment.subject.id)) {
        await authz.permissionSets.revoke(assignment.id);
      }
    }
    const nobody = fakeNotifications(app);
    try {
      const solo = await createDoc(admin, await createItem(connection), await uploadedId(admin, 'solo.pdf'));
      const response = await admin.fetch(`/process-documents/${String(solo.id)}/changes`, writeWithKey({
        reason: '无收件人变更',
      }, key()));
      expect(response.status, `无收件人变更失败：${await response.clone().text()}`).toBe(201);
      expect((await jsonOf(response)).notificationsSent).toBe(0);
      expect(nobody.sent).toHaveLength(0);
    } finally {
      nobody.spy.mockRestore();
    }
  } finally {
    spy.mockRestore();
  }
}, TIMEOUT);

test('R-067 验收7：磁盘文件不可读时 500 且不回半份内容', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const fileId = await uploadedId(admin, 'lost.pdf', '应当读不到');
  const doc = await createDoc(admin, itemId, fileId);
  await connection.query.updateTable('doc_files')
    .set({ storageKey: `doc-files/${randomUUID()}.pdf` })
    .where('id', '=', fileId)
    .execute();
  const response = await admin.fetch(`/process-documents/${String(doc.id)}/download`, get());
  expect(response.status).toBe(500);
  const body = await jsonOf(response);
  expect(body.error?.reason).toBe('PROCESS_DOC_FILE_UNAVAILABLE');
  expect(JSON.stringify(body)).not.toContain('应当读不到');
}, TIMEOUT);
