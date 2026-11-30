// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { Application } from '@nocobase/app-server/application';
import { driveManagerToken } from '@nocobase/app-server/drive';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { afterAll, expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-008 S2a 验收 4：盘只由配置决定，`disk` 随行落库，取内容按行上的 disk。
 *
 * 两个应用只差 `feedbackFiles.disk`：一个默认 local，一个指到测试里另登记的私有盘。
 * 每种附件在两边各测一遍：上传落库、取内容；再把对象复制到另一个盘、把行上的 disk
 * 翻过去，取内容仍成功 —— 证明读的是行上的盘，不是配置里的盘。
 */
const PASSWORD = 'R008-s2a-files-123!';
const OTHER_DISK = 'r008-other';
const otherDir = path.join(tmpdir(), `hs-r008-s2a-${randomUUID()}`);
const BASE_CONFIG = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
  drive: {
    disks: {
      [OTHER_DISK]: {
        driver: 'fs',
        location: otherDir,
        visibility: 'private',
      },
    },
  },
};
const TIMEOUT = 30_000;
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03, 0xff,
]);

const test = createAppTest({ createServer: createStandaloneServer, config: BASE_CONFIG });
// 别名 it：vitest 的 lint 只认 test / it 为测试函数，第二组应用用另一个名字。
const it = createAppTest({
  createServer: createStandaloneServer,
  config: { ...BASE_CONFIG, feedbackFiles: { disk: OTHER_DISK } },
});

afterAll(async () => {
  await rm(otherDir, { recursive: true, force: true });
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

const makeStaff = async (
  admin: TestSession,
  app: Parameters<typeof signIn>[0],
  name: string,
): Promise<TestSession> => {
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
    body: JSON.stringify({
      name,
      username: name.replace(/-(?=[a-z0-9])/gu, ''),
      email: `${name.replace(/-(?=[a-z0-9])/gu, '')}@example.test`,
      password: PASSWORD,
      roleScopes: { app: ['staff'] },
    }),
  });
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(app, {
    username: name.replace(/-(?=[a-z0-9])/gu, ''),
    password: PASSWORD,
  });
};

const uploadFeedback = (session: TestSession) => {
  const form = new FormData();
  form.append('file', new File([PNG], 'probe.png', { type: 'image/png' }));
  return session.fetch('/quality/feedback-files', {
    method: 'POST',
    headers: { origin: 'http://localhost' },
    body: form,
  });
};

const uploadDoc = (session: TestSession) => {
  const form = new FormData();
  form.append('file', new File([PNG], 'probe.png', { type: 'image/png' }));
  return session.fetch('/doc-files', {
    method: 'POST',
    headers: { origin: 'http://localhost' },
    body: form,
  });
};

const fileOf = (connection: DatabaseConnection, id: string) =>
  connection.repository('fqcFeedbackFiles').findOne({ filter: { id } }) as Promise<
    Record<string, unknown> | undefined
  >;

const diskOf = (app: Application, name: string) =>
  app.container.resolve(driveManagerToken).use(name);

/** 把对象搬到另一个盘，再把文件行的 disk 翻过去；源盘对象删除，读错盘就会失败。 */
const copyAndFlip = async (
  app: Application,
  connection: DatabaseConnection,
  table: 'fqc_feedback_files' | 'doc_files',
  id: string,
  key: string,
  from: string,
  to: string,
): Promise<void> => {
  const stream = await diskOf(app, from).getStream(key);
  await diskOf(app, to).putStream(key, stream, {
    contentType: 'image/png',
    contentLength: PNG.byteLength,
  });
  await diskOf(app, from).delete(key);
  const knex = await connection.client<Knex>();
  if (table === 'fqc_feedback_files') {
    await knex(table).where({ id }).update({ disk: to, updated_at: new Date() });
  } else {
    await knex(table).where({ id }).update({ disk: to });
  }
};

const feedbackContentUrl = (feedbackId: string, fileId: string) =>
  `/quality/feedbacks/mine/${feedbackId}/attachments/${fileId}`;

const assertBytes = async (response: Response): Promise<void> => {
  expect(response.status, `取内容失败：${await response.clone().text()}`).toBe(200);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
};

test('默认配置：两处上传都落 local，取内容按行上的 disk（翻到别的盘仍读得到）', async ({
  testApp, app, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeStaff(admin, testApp, 'r008s2a-default');

  const uploaded = await expectJson(await uploadFeedback(staff), 201);
  const fileId = String(uploaded.data.id);
  const feedback = await expectJson(
    await staff.fetch('/quality/feedbacks', {
      method: 'POST',
      headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
      body: JSON.stringify({ content: 'r008s2a 默认盘', attachmentIds: [fileId] }),
    }),
    201,
  );
  const row = await fileOf(connection, fileId);
  expect(row?.disk).toBe('local');
  expect(String(row?.key)).toMatch(/^fqc-feedback\//u);
  const url = feedbackContentUrl(String(feedback.data.id), fileId);
  await assertBytes(await staff.fetch(url, { headers: jsonHeaders() }));

  await copyAndFlip(app, connection, 'fqc_feedback_files', fileId, String(row!.key), 'local', OTHER_DISK);
  expect((await fileOf(connection, fileId))?.disk).toBe(OTHER_DISK);
  await assertBytes(await staff.fetch(url, { headers: jsonHeaders() }));

  const docUploaded = await expectJson(await uploadDoc(admin), 201);
  const docId = String(docUploaded.id);
  const knex = await connection.client<Knex>();
  const docRow = await knex('doc_files').where({ id: docId }).first();
  expect(docRow.disk).toBe('local');
  await assertBytes(await admin.fetch(`/doc-files/${docId}/content`, { headers: jsonHeaders() }));

  await copyAndFlip(app, connection, 'doc_files', docId, docRow.storage_key, 'local', OTHER_DISK);
  expect((await knex('doc_files').where({ id: docId }).first()).disk).toBe(OTHER_DISK);
  await assertBytes(await admin.fetch(`/doc-files/${docId}/content`, { headers: jsonHeaders() }));
}, TIMEOUT);

it('改配置换盘：两处新上传都落新盘，旧 local 行仍按自己的 disk 读到', async ({
  testApp, app, connection,
}) => {
  expect(
    (app.config.get('feedbackFiles') as { disk?: string } | undefined)?.disk,
    '这一组应用的配置必须指到新盘',
  ).toBe(OTHER_DISK);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeStaff(admin, testApp, 'r008s2a-other');

  const uploaded = await expectJson(await uploadFeedback(staff), 201);
  const fileId = String(uploaded.data.id);
  const feedback = await expectJson(
    await staff.fetch('/quality/feedbacks', {
      method: 'POST',
      headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
      body: JSON.stringify({ content: 'r008s2a 新盘', attachmentIds: [fileId] }),
    }),
    201,
  );
  const row = await fileOf(connection, fileId);
  expect(row?.disk, '反馈附件的新盘取配置').toBe(OTHER_DISK);
  expect(String(row?.key)).toMatch(/^fqc-feedback\//u);
  const url = feedbackContentUrl(String(feedback.data.id), fileId);
  await assertBytes(await staff.fetch(url, { headers: jsonHeaders() }));

  // 配置换了，但行上的 disk 是 local 的旧文件仍从 local 读。
  await copyAndFlip(app, connection, 'fqc_feedback_files', fileId, String(row!.key), OTHER_DISK, 'local');
  expect((await fileOf(connection, fileId))?.disk).toBe('local');
  await assertBytes(await staff.fetch(url, { headers: jsonHeaders() }));

  const docUploaded = await expectJson(await uploadDoc(admin), 201);
  const docId = String(docUploaded.id);
  const knex = await connection.client<Knex>();
  const docRow = await knex('doc_files').where({ id: docId }).first();
  expect(docRow.disk, '单据附件的新盘取配置').toBe(OTHER_DISK);
  await assertBytes(await admin.fetch(`/doc-files/${docId}/content`, { headers: jsonHeaders() }));

  await copyAndFlip(app, connection, 'doc_files', docId, docRow.storage_key, OTHER_DISK, 'local');
  expect((await knex('doc_files').where({ id: docId }).first()).disk).toBe('local');
  await assertBytes(await admin.fetch(`/doc-files/${docId}/content`, { headers: jsonHeaders() }));
}, TIMEOUT);
