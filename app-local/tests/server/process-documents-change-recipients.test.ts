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
  ORIGIN,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 主会话裁决补片：appendChange 的可选 recipients 进入收件人快照。
 * 真 Postgres、进程内服务器；显式收件人只进快照、不发通知，既有路径仍按权限集发送。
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
const PASSWORD = 'R067recipients-123!';

const stubNotifications = (app: Application) => {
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
afterEach(() => {
  vi.restoreAllMocks();
});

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

const upload = async (session: TestSession, name: string): Promise<string> => {
  const form = new FormData();
  form.append('file', new File([Buffer.from('%PDF-1.4\n收件人探针内容')], name, { type: 'application/pdf' }));
  const response = await session.fetch('/doc-files', {
    method: 'POST', headers: { origin: ORIGIN }, body: form,
  });
  expect(response.status, `上传失败：${await response.clone().text()}`).toBe(201);
  return String((await jsonOf(response)).id);
};

const createDoc = async (session: TestSession, itemId: string): Promise<Row> => {
  const fileId = await upload(session, 'recipients.pdf');
  const response = await session.fetch('/process-documents', writeWithKey({
    itemId, category: 'drawing', name: '装配图纸.pdf', fileId,
  }, key()));
  expect(response.status, `建工艺文件失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
};

const makeUser = async (
  admin: TestSession, suffix: string,
): Promise<{ id: string; name: string }> => {
  const username = unique(`r069${suffix}`);
  const name = `收件${suffix}`;
  const created = await admin.fetch('/users', write({
    name, username, email: `${username.toLowerCase()}@example.test`, password: PASSWORD,
  }));
  expect(created.status, `建账号失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  const id = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  expect(id, '建账号响应应当带 id').not.toBe('');
  return { id, name };
};

const append = async (
  session: TestSession, documentId: string, body: Row,
): Promise<Response> => session.fetch(
  `/process-documents/${encodeURIComponent(documentId)}/changes`,
  writeWithKey(body, key()),
);

test('R-067 补裁决：带收件人写变更 → GET changes 快照对得上，重复项去重', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const first = await makeUser(admin, 'A');
  const second = await makeUser(admin, 'B');
  const itemId = await createItem(connection);
  const doc = await createDoc(admin, itemId);

  const written = await append(admin, String(doc.id), {
    reason: '带收件人变更',
    recipients: [first.id, first.id, second.id],
  });
  expect(written.status, `写变更失败：${await written.clone().text()}`).toBe(201);
  const change = await jsonOf(written);
  const expected = [
    { userId: first.id, name: first.name },
    { userId: second.id, name: second.name },
  ].sort((a, b) => a.userId.localeCompare(b.userId));
  const sortedOf = (rows: Row[]) => [...rows].sort((a, b) => String(a.userId).localeCompare(String(b.userId)));
  expect(sortedOf(change.recipients as Row[])).toEqual(expected);
  for (const recipient of change.recipients as Row[]) {
    expect(Object.keys(recipient).sort()).toEqual(['name', 'userId']);
  }

  const listed = await jsonOf(await admin.fetch(
    `/process-documents/changes?itemId=${itemId}`, get(),
  ));
  expect(listed.total).toBe(1);
  const entry = (listed.items as Row[])[0];
  expect(entry).toBeDefined();
  expect(sortedOf(entry!.recipients as Row[])).toEqual(expected);
  expect(entry!.reason).toBe('带收件人变更');

  const log = await connection.query.selectFrom('operation_logs')
    .select('changeSummary')
    .where('docId', '=', String(doc.id))
    .where('action', '=', 'append')
    .executeTakeFirst();
  const summary = JSON.parse(String(log?.changeSummary ?? '{}')) as {
    changed: { field: string; after?: unknown }[];
  };
  expect(summary.changed.find((row) => row.field === 'recipients')?.after).toBe(2);
}, TIMEOUT);

// 这条要建 21 个账号，共享高负载下 30 秒不够；断言一条没放宽。
test('R-067 补裁决：去重后超过 20 个、账号不存在 → 400 且不落变更行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const doc = await createDoc(admin, itemId);

  const accounts = [] as string[];
  for (let i = 0; i < 21; i += 1) {
    accounts.push((await makeUser(admin, `N${String(i).padStart(2, '0')}`)).id);
  }
  const tooMany = await append(admin, String(doc.id), {
    reason: '超限', recipients: accounts,
  });
  expect(tooMany.status, `超 20 应 400：${await tooMany.clone().text()}`).toBe(400);
  expect((await jsonOf(tooMany)).error?.reason).toBe('PROCESS_DOC_RECIPIENTS_INVALID');

  const missing = await append(admin, String(doc.id), {
    reason: '账号不存在', recipients: [`missing-${randomUUID()}`],
  });
  expect(missing.status, `不存在账号应 400：${await missing.clone().text()}`).toBe(400);
  expect((await jsonOf(missing)).error?.reason).toBe('PROCESS_DOC_RECIPIENTS_INVALID');

  const rows = await connection.query.selectFrom('process_document_changes')
    .select('id').execute();
  expect(rows).toHaveLength(0);
}, 60_000);

test('R-067 补裁决：不传 recipients → 空数组；原因必填仍生效', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const doc = await createDoc(admin, itemId);

  const written = await append(admin, String(doc.id), { reason: '不带收件人' });
  expect(written.status, `写变更失败：${await written.clone().text()}`).toBe(201);
  expect((await jsonOf(written)).recipients).toEqual([]);

  const listed = await jsonOf(await admin.fetch(
    `/process-documents/changes?itemId=${itemId}`, get(),
  ));
  expect((listed.items as Row[])[0]?.recipients).toEqual([]);

  const blank = await append(admin, String(doc.id), { reason: '   ' });
  expect(blank.status).toBe(400);
  expect((await jsonOf(blank)).error?.reason).toBe('PROCESS_DOC_REASON_REQUIRED');
}, TIMEOUT);

test('R-067 补裁决：显式收件人不发通知；不传时既有通知路径仍发', async ({
  testApp, connection, app,
}) => {
  const { sent } = stubNotifications(app);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const assigned = await makeUser(admin, 'ASSIGNED');
  const authz = (testApp as unknown as { application: Application }).application
    .container.resolve(authorizationToken);
  await authz.permissionSets.assign({
    subject: { type: 'user', id: assigned.id }, permissionSet: 'planning',
  });
  const itemId = await createItem(connection);
  const doc = await createDoc(admin, itemId);

  const explicitChange = await jsonOf(await append(admin, String(doc.id), {
    reason: '显式不通知', recipients: [assigned.id],
  }));
  expect(explicitChange.notificationsSent).toBe(0);
  expect(sent).toHaveLength(0);

  const legacyChange = await jsonOf(await append(admin, String(doc.id), {
    reason: '既有仍通知',
  }));
  expect(legacyChange.notificationsSent).toBe(1);
  expect(sent).toHaveLength(1);
  expect((legacyChange.recipients as Row[]).map((row) => row.userId)).toEqual([assigned.id]);
}, TIMEOUT);
