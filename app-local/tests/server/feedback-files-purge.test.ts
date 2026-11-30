// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { DEFAULT_ADMIN_CREDENTIALS, signIn, type TestSession } from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-008 S4 验收 19：内容被清除之后，两个取内容端点回 410，附件清单仍带文件元信息
 * 与 purgedAt。真 Postgres、真 HTTP 端点；文件行上的 purgedAt 由测试直接写入，
 * 模拟清理任务已经跑过（清理任务本身在 feedback-file-cleanup.test.ts 里验）。
 */
const PASSWORD = 'R008-s4-purge-test-123!';
const BASE_CONFIG = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};
const TIMEOUT = 40_000;
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03, 0xff,
]);
const jsonHeaders = () => ({
  'content-type': 'application/json',
  origin: 'http://localhost',
});
const opKey = () => `${Date.now()}.${randomUUID()}`;

const test = createAppTest({
  createServer: createStandaloneServer,
  config: BASE_CONFIG,
});

const expectJson = async (response: Response, status: number): Promise<Record<string, any>> => {
  const text = await response.text();
  expect(response.status, `响应：${text}`).toBe(status);
  return JSON.parse(text) as Record<string, any>;
};

const makeStaff = async (admin: TestSession, app: Parameters<typeof signIn>[0], name: string) => {
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
    body: JSON.stringify({
      name,
      username: name.replace(/-/gu, ''),
      email: `${name.replace(/-/gu, '')}@example.test`,
      password: PASSWORD,
      roleScopes: { app: ['staff'] },
    }),
  });
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(app, { username: name.replace(/-/gu, ''), password: PASSWORD });
};

const upload = (session: TestSession) => {
  const form = new FormData();
  form.append('file', new File([PNG], 'purge.png', { type: 'image/png' }));
  return session.fetch('/quality/feedback-files', {
    method: 'POST',
    headers: { origin: 'http://localhost' },
    body: form,
  });
};

const content = (session: TestSession, url: string) =>
  session.fetch(url, { headers: jsonHeaders() });

test('验收19：purgedAt 非空时两个取内容端点回 410；附件清单仍带元信息与 purgedAt', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeStaff(admin, testApp, 'r008s4-purge-owner');
  const uploaded = (await expectJson(await upload(staff), 201)).data as { id: string };
  const fileId = String(uploaded.id);
  const feedback = (await expectJson(
    await staff.fetch('/quality/feedbacks', {
      method: 'POST',
      headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
      body: JSON.stringify({ content: 'r008s4 丢弃单', attachmentIds: [fileId] }),
    }),
    201,
  )).data as { id: string };
  const feedbackId = String(feedback.id);

  const mineUrl = `/quality/feedbacks/mine/${feedbackId}/attachments/${fileId}`;
  const maintainUrl = `/quality/feedbacks/${feedbackId}/attachments/${fileId}`;
  // 清除之前照常取得到字节。
  const before = await content(staff, mineUrl);
  expect(before.status).toBe(200);
  expect(new Uint8Array(await before.arrayBuffer())).toEqual(PNG);

  const knex = await connection.client<Knex>();
  const purgedAt = new Date('2026-11-30T10:00:00.000Z');
  await knex('fqc_feedback_files').where({ id: fileId }).update({ purged_at: purgedAt });

  for (const [session, url] of [[staff, mineUrl], [admin, maintainUrl]] as const) {
    const response = await content(session, url);
    const body = await expectJson(response, 410);
    expect(body.error.reason).toBe('ATTACHMENT_PURGED');
    expect(body.error.domain).toBe('quality');
    expect(response.headers.get('content-type')).toContain('application/json');
  }

  // 附件清单不变：仍有标识、文件名、类型、大小与地址，并多出 purgedAt。
  // 本人范围只有列表端点，维护范围才有单张详情端点。
  const mineList = await expectJson(await content(staff, '/quality/feedbacks/mine'), 200);
  const mineRow = (mineList.data as Record<string, unknown>[]).find((row) => row.id === feedbackId);
  expect(mineRow).toBeDefined();
  const adminDetail = await expectJson(await content(admin, `/quality/feedbacks/${feedbackId}`), 200);
  for (const payload of [mineRow, adminDetail.data] as const) {
    const attachment = (payload.attachments as Record<string, unknown>[])[0];
    expect(attachment).toMatchObject({
      id: fileId,
      filename: 'purge.png',
      mimeType: 'image/png',
      size: PNG.byteLength,
    });
    expect(String(attachment.url)).toContain(`/attachments/${fileId}`);
    expect(attachment.purgedAt).not.toBeNull();
  }
}, TIMEOUT);

test('验收19：未清除的附件仍可取内容，清单里 purgedAt 为空', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeStaff(admin, testApp, 'r008s4-keep-owner');
  const uploaded = (await expectJson(await upload(staff), 201)).data as { id: string };
  const fileId = String(uploaded.id);
  const feedback = (await expectJson(
    await staff.fetch('/quality/feedbacks', {
      method: 'POST',
      headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
      body: JSON.stringify({ content: 'r008s4 未清除', attachmentIds: [fileId] }),
    }),
    201,
  )).data as { id: string };

  const response = await content(staff, `/quality/feedbacks/mine/${feedback.id}/attachments/${fileId}`);
  expect(response.status).toBe(200);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
  const knex = await connection.client<Knex>();
  expect((await knex('fqc_feedback_files').where({ id: fileId }).first()).purged_at).toBeNull();
}, TIMEOUT);
