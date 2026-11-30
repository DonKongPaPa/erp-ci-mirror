// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { afterEach, expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { uploadGate } from '../../server/helpers/upload-gate.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-008 S2b 验收 7–10：每人未挂单上限、并发上限、文件头校验、被拒先后。
 * 全经真实 HTTP；两道闸都在授权之后、读请求体之前判。
 */
const PASSWORD = 'R008-s2b-guards-123!';
const BASE = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};
const TIMEOUT = 30_000;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
]);
const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n');
const TEXT = new TextEncoder().encode('this is not an image at all');

const test = createAppTest({
  createServer: createStandaloneServer,
  config: { ...BASE, feedbackFiles: { orphanLimitPerUser: 2, uploadConcurrency: 4 } },
});
const it = createAppTest({
  createServer: createStandaloneServer,
  config: { ...BASE, feedbackFiles: { orphanLimitPerUser: 20, uploadConcurrency: 2 } },
});

const jsonHeaders = () => ({
  'content-type': 'application/json',
  origin: 'http://localhost',
});
const opKey = () => `${Date.now()}.${randomUUID()}`;

const expectJson = async (response: Response, status: number): Promise<Record<string, any>> => {
  const text = await response.text();
  expect(response.status, `响应：${text}`).toBe(status);
  return JSON.parse(text) as Record<string, any>;
};
const expectReason = async (response: Response, status: number, reason: string) => {
  const body = await expectJson(response, status);
  expect(body.error.reason).toBe(reason);
  return body;
};

const makeUser = async (admin: TestSession, app: Parameters<typeof signIn>[0], name: string, roles: readonly string[]) => {
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
    body: JSON.stringify({
      name, username: name.replace(/-(?=[a-z0-9])/gu, ''),
      email: `${name.replace(/-(?=[a-z0-9])/gu, '')}@example.test`,
      password: PASSWORD, roleScopes: { app: [...roles] },
    }),
  });
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(app, { username: name.replace(/-(?=[a-z0-9])/gu, ''), password: PASSWORD });
};

const uploadFeedback = (session: TestSession, bytes: Uint8Array, filename: string, type: string) => {
  const form = new FormData();
  form.append('file', new File([bytes], filename, { type }));
  return session.fetch('/quality/feedback-files', {
    method: 'POST', headers: { origin: 'http://localhost' }, body: form,
  });
};
const uploadDoc = (session: TestSession, bytes: Uint8Array, filename: string, type: string) => {
  const form = new FormData();
  form.append('file', new File([bytes], filename, { type }));
  return session.fetch('/doc-files', {
    method: 'POST', headers: { origin: 'http://localhost' }, body: form,
  });
};

const unboundCount = async (connection: DatabaseConnection, ownerId: string) => {
  const knex = await connection.client<Knex>();
  const rows = await knex('fqc_feedback_files')
    .where({ owner_id: ownerId }).whereNull('feedback_id')
    .count<{ count: string | number }[]>({ count: '*' });
  return Number(rows[0].count);
};

afterEach(() => {
  vi.restoreAllMocks();
});

/** 在每个测试末尾调用：名额必须归零，不许漏放。 */
const expectGateDrained = () =>
  expect(uploadGate.active, '测试结束时信号量必须回到零').toBe(0);

test('验 7：未挂单到上限回 429，不写库；挂走一个后又能传；按人算', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeUser(admin, testApp, 'r008s2b-quota', ['staff']);
  const other = await makeUser(admin, testApp, 'r008s2b-quota-other', ['staff']);
  const idOf = async (session: TestSession) => {
    const body = await expectJson(await uploadFeedback(session, PNG, 'a.png', 'image/png'), 201);
    return String(body.data.id);
  };
  const first = await idOf(staff);
  await idOf(staff);
  const denied = await uploadFeedback(staff, PNG, 'c.png', 'image/png');
  await expectReason(denied, 429, 'ATTACHMENT_QUOTA_EXCEEDED');
  // 通过仓储反查上传者（逻辑字段名），不依赖响应回显账号。
  const owner = await connection.repository('fqcFeedbackFiles').findOne({ filter: { id: first } });
  expect(await unboundCount(connection, String((owner as { ownerId: string }).ownerId))).toBe(2);

  const feedback = await expectJson(
    await staff.fetch('/quality/feedbacks', {
      method: 'POST', headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
      body: JSON.stringify({ content: 'r008s2b 挂走一个', attachmentIds: [first] }),
    }), 201,
  );
  expect(feedback.data.id).toEqual(expect.any(String));
  expect(await expectJson(await uploadFeedback(staff, PNG, 'd.png', 'image/png'), 201)).toBeDefined();
  await expectJson(await uploadFeedback(other, PNG, 'e.png', 'image/png'), 201);
  expectGateDrained();
}, TIMEOUT);

it('验 9：魔数与声明/扩展名不符一律 400，四种真文件照常收（两处）', async ({ testApp }) => {
  // 用不限额那一组应用：这一条只验魔数，不要被每人上限挡住。
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeUser(admin, testApp, 'r008s2b-magic', ['staff']);

  const fakePng = await uploadFeedback(staff, TEXT, 'fake.png', 'image/png');
  await expectReason(fakePng, 400, 'ATTACHMENT_TYPE_MISMATCH');
  const jpegAsPdf = await uploadFeedback(staff, JPEG, 'fake.pdf', 'application/pdf');
  await expectReason(jpegAsPdf, 400, 'ATTACHMENT_TYPE_MISMATCH');

  for (const [bytes, name, type] of [
    [JPEG, 'real.jpeg', 'image/jpeg'], [PNG, 'real.png', 'image/png'],
    [WEBP, 'real.webp', 'image/webp'], [PDF, 'real.pdf', 'application/pdf'],
  ] as const) {
    await expectJson(await uploadFeedback(staff, bytes, name, type), 201);
  }

  const docFake = await uploadDoc(admin, TEXT, 'fake.png', 'image/png');
  await expectReason(docFake, 400, 'ATTACHMENT_TYPE_MISMATCH');
  const docJpegAsPdf = await uploadDoc(admin, JPEG, 'fake.pdf', 'application/pdf');
  await expectReason(docJpegAsPdf, 400, 'ATTACHMENT_TYPE_MISMATCH');
  await expectJson(await uploadDoc(admin, PDF, 'real.pdf', 'application/pdf'), 201);
  expectGateDrained();
}, TIMEOUT);

test('验 10：没有 submit 的人，坏请求体仍先 403，响应不回内部字段', async ({ testApp, app }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
    body: JSON.stringify({
      name: 'r008s2b-outsider', username: 'r008s2boutsider',
      email: 'r008s2boutsider@example.test', password: PASSWORD,
      roleScopes: { app: [] },
    }),
  });
  const userId = String((await expectJson(created, 201)).data.id);
  const authz = app.container.resolve(authorizationToken);
  const assignments = await authz.permissionSets.listAssignments('staff');
  const mine = assignments.find((item) =>
    item.subject.type === 'user' && item.subject.id === userId);
  if (mine) await authz.permissionSets.revoke(String(mine.id));
  const outsider = await signIn(testApp, {
    username: 'r008s2boutsider', password: PASSWORD,
  });

  const response = await outsider.fetch('/quality/feedback-files', {
    method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' },
    body: '{bad json',
  });
  const body = await expectJson(response, 403);
  expect(body.error.reason).toBe('AUTHORIZATION_DENIED');
  const text = JSON.stringify(body);
  for (const banned of ['ownerId', 'storageKey', 'disk', 'key']) {
    expect(text).not.toContain(banned);
  }
  expectGateDrained();
}, TIMEOUT);

it('验 8：超过并发上限的上传回 429 UPLOAD_BUSY，名额在 finally 释放', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeUser(admin, testApp, 'r008s2b-concurrency', ['staff']);
  const original = File.prototype.arrayBuffer;
  let blocked = 0;
  let unblock!: () => void;
  const held = new Promise<void>((resolve) => { unblock = resolve; });
  vi.spyOn(File.prototype, 'arrayBuffer').mockImplementation(function (this: File) {
    if (!this.name.startsWith('slow-')) return original.call(this);
    blocked += 1;
    return held.then(() => original.call(this));
  });

  const slow = (n: number) => uploadFeedback(staff, PNG, `slow-${n}.png`, 'image/png');
  const pending = [slow(1), slow(2)];
  const deadline = Date.now() + 10_000;
  while (blocked < 2 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(blocked, '两个慢请求必须真的停在读文件头之前').toBe(2);
  try {
    const extra = await Promise.all([
      uploadFeedback(staff, PNG, 'fast-a.png', 'image/png'),
      uploadFeedback(staff, PNG, 'fast-b.png', 'image/png'),
    ]);
    for (const response of extra) await expectReason(response, 429, 'UPLOAD_BUSY');
  } finally {
    unblock();
  }
  const responses = await Promise.all(pending);
  for (const response of responses) await expectJson(response, 201);
  expect(uploadGate.active, '这一组结束时信号量必须归零').toBe(0);
  // 名额释放后再发能成功。
  await expectJson(await uploadFeedback(staff, PNG, 'after.png', 'image/png'), 201);
  expectGateDrained();
}, TIMEOUT);
