// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { userAdministrationServiceToken } from '@nocobase/app-plugin-authentication';
import { scopedApiKeysToken } from '@nocobase/app-plugin-api-keys/server';
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import { driveManagerToken } from '@nocobase/app-server/drive';
import type { DatabaseConnection } from '@nocobase/db';
import type { TestApp } from '@nocobase/app-testing/server';
import { expect, vi } from 'vitest';

import type { FeedbackFilesConfig } from '../../server/config/feedback-files.js';
import feedbackFilesConfigFactory from '../../server/config/feedback-files.js';
import {
  scanFeedbackFileCleanup,
  type CleanupObjectStore,
} from '../../server/feedback-file-cleanup.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest, createTestApp } from '../helpers/test-app.js';

/**
 * R-001 S3：机器上传端点放行服务账号。
 *
 * 三条 R-008 承接要求逐条落成断言：文件行 ownerId 非空且是服务账号标识；上限 /
 * 类型读 feedbackFiles 同一处配置（不另写常量）；未投递的文件仍由 R-008 的清理
 * 任务按未挂单保留期清理。全部走真实 HTTP + 真 Postgres，数据一律编造。
 */
vi.setConfig({ testTimeout: 120_000 });

const BASE_CONFIG = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};
const PASSWORD = 'R001-machine-upload-123!';
const DAY = 24 * 60 * 60 * 1000;
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03, 0xff,
]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);

const marker = () => randomUUID().replaceAll('-', '').slice(0, 8);
const opKey = () => `${Date.now()}.${randomUUID()}`;
const jsonHeaders = () => ({
  'content-type': 'application/json',
  origin: 'http://localhost',
});

interface ApiErrorBody {
  error: {
    status: string;
    reason: string;
    message: string;
    localizedMessage?: { locale?: string; message?: string };
  };
}
interface UploadBody {
  data: {
    id: string;
    attachmentId: string;
    filename: string;
    mimeType: string;
    size: number;
  };
}

const expectJson = async <T>(
  response: Response,
  status: number,
): Promise<{ body: T; text: string }> => {
  const text = await response.text();
  expect(response.status, `响应：${text}`).toBe(status);
  return { body: JSON.parse(text) as T, text };
};

const expectError = async (
  response: Response,
  status: number,
  reason: string,
): Promise<ApiErrorBody['error']> => {
  const { body } = await expectJson<ApiErrorBody>(response, status);
  expect(body.error.reason, `原因码应为 ${reason}`).toBe(reason);
  return body.error;
};

const INTAKE_GRANT = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    {
      action: 'intake',
      policy: {
        type: 'composite',
        scopes: {
          fqcMessages: 'allRecords',
          fqcScreenings: 'allRecords',
        },
      },
    },
  ],
};

interface ServiceAccount {
  readonly id: string;
  readonly name: string;
  readonly secret: string;
}

/** 建一个只有「投递」（或不带任何权限集）的服务账号并签发密钥。 */
const createServiceAccount = async (
  app: Application,
  name: string,
  intake: boolean,
): Promise<ServiceAccount> => {
  const authz = app.container.resolve(authorizationToken);
  let permissionSet: string | undefined;
  if (intake) {
    permissionSet = `r001s3-${marker()}`;
    await authz.permissionSets.create({
      key: permissionSet,
      grants: [INTAKE_GRANT],
    });
  }
  const users = app.container.resolve(userAdministrationServiceToken);
  const account = await users.createServiceAccount({ name });
  if (permissionSet !== undefined) {
    await authz.permissionSets.assign({
      subject: { type: 'user', id: account.id },
      permissionSet,
    });
  }
  const keys = app.container.resolve(scopedApiKeysToken);
  const secret = (
    await keys.create(
      account.id,
      { name: `${name} key` },
      await keys.identityOf(account.id),
    )
  ).secret;
  return { id: account.id, name, secret };
};

const createPerson = async (
  admin: TestSession,
  name: string,
  roles: readonly string[],
): Promise<{ id: string; username: string }> => {
  const username = `r001s3${name.replaceAll('-', '')}${marker()}`.toLowerCase();
  const created = await admin.fetch('/users', {
    method: 'POST',
    headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
    body: JSON.stringify({
      name,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    }),
  });
  const text = await created.text();
  expect(created.status, `建用户失败：${text}`).toBe(201);
  return {
    id: String((JSON.parse(text) as { data: { id: string } }).data.id),
    username,
  };
};

const revokeStaff = async (app: Application, userId: string): Promise<void> => {
  const authz: AppAuthorization = app.container.resolve(authorizationToken);
  const assignments = await authz.permissionSets.listAssignments('staff');
  const mine = assignments.find(
    (item) => item.subject.type === 'user' && item.subject.id === userId,
  );
  expect(mine, 'staff 基线指派应当存在').toBeDefined();
  await authz.permissionSets.revoke(String(mine!.id));
};

const signInAs = (testApp: TestApp, username: string) =>
  signIn(testApp, { username, password: PASSWORD });

const uploadWithKey = (
  testApp: TestApp,
  secret: string,
  bytes: Uint8Array,
  filename: string,
  type: string,
) => {
  const form = new FormData();
  form.append('file', new File([bytes], filename, { type }));
  return testApp.request('/quality/feedback-files', {
    method: 'POST',
    headers: { origin: 'http://localhost', 'x-api-key': secret },
    body: form,
  });
};

const uploadWithSession = (
  session: TestSession,
  bytes: Uint8Array,
  filename: string,
  type: string,
) => {
  const form = new FormData();
  form.append('file', new File([bytes], filename, { type }));
  return session.fetch('/quality/feedback-files', {
    method: 'POST',
    headers: { origin: 'http://localhost' },
    body: form,
  });
};

const fileOf = async (connection: DatabaseConnection, id: string) =>
  (await connection
    .repository('fqcFeedbackFiles')
    .findOne({ filter: { id } })) as
    | Record<string, unknown>
    | undefined;

const hasChinese = (text: string | undefined): boolean =>
  typeof text === 'string' && /[\u4e00-\u9fff]/u.test(text);

const test = createAppTest({
  createServer: createStandaloneServer,
  config: BASE_CONFIG,
});

// 第二组应用只改 feedbackFiles 配置：上限 1 KiB、只收 png。用来证明上限与类型读配置。
const it = createAppTest({
  createServer: createStandaloneServer,
  config: {
    ...BASE_CONFIG,
    feedbackFiles: {
      maxFileSize: 1024,
      bodyHeadroom: 4096,
      allowedTypes: {
        'image/jpeg': [],
        'image/png': ['png'],
        'image/webp': [],
        'application/pdf': [],
      },
    },
  },
});

test('R-001 S3：只持投递的服务账号可上传，ownerId 为服务账号标识，响应只回附件元数据', async ({
  app,
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const otherContent = `别人的正文-${marker()}`;
  const other = await expectJson<{ data: { id: string } }>(
    await admin.fetch('/quality/feedbacks', {
      method: 'POST',
      headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
      body: JSON.stringify({ content: otherContent }),
    }),
    201,
  );
  const account = await createServiceAccount(
    app,
    `R001 S3 微信适配器-${marker()}`,
    true,
  );
  const { body, text } = await expectJson<UploadBody>(
    await uploadWithKey(
      testApp,
      account.secret,
      PNG,
      '客户图片.png',
      'image/png',
    ),
    201,
  );
  expect(body.data.id).toEqual(expect.any(String));
  expect(body.data.attachmentId).toBe(body.data.id);
  expect(body.data).toMatchObject({
    filename: '客户图片.png',
    mimeType: 'image/png',
    size: PNG.byteLength,
  });
  // 只回附件元数据；不回存储键、盘名、归属或别的反馈单内容。
  expect(Object.keys(body.data).sort()).toEqual([
    'attachmentId',
    'filename',
    'id',
    'mimeType',
    'size',
  ]);
  expect(text).not.toContain(otherContent);
  expect(text).not.toContain(other.body.data.id);

  const row = await fileOf(connection, body.data.attachmentId);
  expect(row).toMatchObject({
    ownerId: account.id,
    feedbackId: null,
    disk: 'local',
    ext: 'png',
    mimeType: 'image/png',
  });
  expect(typeof row?.ownerId, 'ownerId 不能为空').toBe('string');
  expect(String(row?.ownerId).length).toBeGreaterThan(0);
  expect(String(row?.ownerId)).not.toMatch(/[\u4e00-\u9fff]|@/u);
});

test('R-001 S3：attachmentId 供同服务账号投递引用并在投递事务里绑定', async ({
  app,
  testApp,
  connection,
}) => {
  const account = await createServiceAccount(
    app,
    `R001 S3 适配器-${marker()}`,
    true,
  );
  const uploaded = await expectJson<UploadBody>(
    await uploadWithKey(testApp, account.secret, PNG, '投递引用.png', 'image/png'),
    201,
  );
  const attachmentId = uploaded.body.data.attachmentId;
  const externalId = `wt:test:grp-demo-01:${marker()}`;
  const intake = await testApp.request('/quality/intake', {
    method: 'POST',
    headers: {
      ...jsonHeaders(),
      'x-api-key': account.secret,
      'Idempotency-Key': opKey(),
    },
    body: JSON.stringify({
      channel: 'wechat',
      externalId,
      content: `客户甲发来的带图反馈-${marker()}`,
      attachmentIds: [attachmentId],
    }),
  });
  const ingested = await expectJson<{
    data: { message: { id: string; attachmentIds: string[] } };
  }>(intake, 201);
  expect(ingested.body.data.message.attachmentIds).toEqual([attachmentId]);
  const row = await fileOf(connection, attachmentId);
  expect(row?.feedbackId).toBe(ingested.body.data.message.id);
  const stored = (await connection
    .repository('fqcMessages')
    .findOne({ filter: { id: ingested.body.data.message.id } })) as Record<string, unknown>;
  // R-026 机器投递契约不变：消息行 ownerId 为空，附件挂在文件行上。
  expect(stored.ownerId).toBeNull();
  expect(stored.attachmentIds).toEqual([attachmentId]);
});

test('R-001 S3：授权差异——无投递服务账号 403、普通会话原授权不变、投递账号没有维护权限', async ({
  app,
  testApp,
  connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  expect(authz.compositeResources.getAction('fqc', 'intake')).toBeDefined();
  expect(authz.compositeResources.getAction('fqc', 'submit')).toBeDefined();

  const deniedService = await createServiceAccount(
    app,
    `R001 S3 无角色-${marker()}`,
    false,
  );
  await expectError(
    await uploadWithKey(testApp, deniedService.secret, PNG, 'x.png', 'image/png'),
    403,
    'AUTHORIZATION_DENIED',
  );

  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const noRole = await createPerson(admin, 'no-role', []);
  await revokeStaff(app, noRole.id);
  const noRoleSession = await signInAs(testApp, noRole.username);
  await expectError(
    await uploadWithSession(noRoleSession, PNG, 'x.png', 'image/png'),
    403,
    'AUTHORIZATION_DENIED',
  );

  // 持「提交反馈」的普通员工原授权不变：仍可上传，ownerId 仍是本人。
  const staff = await createPerson(admin, 'staff', ['staff']);
  const staffSession = await signInAs(testApp, staff.username);
  const staffUpload = await expectJson<UploadBody>(
    await uploadWithSession(staffSession, PNG, 'staff.png', 'image/png'),
    201,
  );
  expect((await fileOf(connection, staffUpload.body.data.id))?.ownerId).toBe(
    staff.id,
  );

  // 不持「提交反馈」的业务角色仍 403（R-008 原口径）；建人会补 staff 基线，先撤掉。
  const sales = await createPerson(admin, 'sales', ['sales']);
  await revokeStaff(app, sales.id);
  const salesSession = await signInAs(testApp, sales.username);
  await expectError(
    await uploadWithSession(salesSession, PNG, 'sales.png', 'image/png'),
    403,
    'AUTHORIZATION_DENIED',
  );

  // 只持「投递」的服务账号没有「维护反馈单」：PATCH 仍 403，行不被改。
  const allowed = await createServiceAccount(
    app,
    `R001 S3 适配器-${marker()}`,
    true,
  );
  const target = await expectJson<{ data: { id: string } }>(
    await admin.fetch('/quality/feedbacks', {
      method: 'POST',
      headers: { ...jsonHeaders(), 'Idempotency-Key': opKey() },
      body: JSON.stringify({ content: `维护权限反向断言-${marker()}` }),
    }),
    201,
  );
  const patch = await testApp.request(
    `/quality/feedbacks/${target.body.data.id}`,
    {
      method: 'PATCH',
      headers: { ...jsonHeaders(), 'x-api-key': allowed.secret },
      body: JSON.stringify({ note: '服务账号不该改到这一行' }),
    },
  );
  const patchText = await patch.text();
  expect(patch.status, `PATCH 响应：${patchText}`).toBe(403);
  const stored = await connection
    .repository('fqcMessages')
    .findOne({ filter: { id: target.body.data.id } });
  expect((stored as { note?: unknown } | undefined)?.note ?? null).toBeNull();
});

test('R-001 S3：超上限、超类型与 HEIC 被拒并给中文提示，失败不写盘不写库', async ({
  app,
  testApp,
  connection,
}) => {
  const account = await createServiceAccount(
    app,
    `R001 S3 适配器-${marker()}`,
    true,
  );
  const storage = app.config.get<FeedbackFilesConfig>('feedbackFiles');
  expect(storage, 'feedbackFiles 配置必须存在').toBeDefined();
  const before = await connection.repository('fqcFeedbackFiles').count();

  const tooLarge = await expectError(
    await uploadWithKey(
      testApp,
      account.secret,
      new Uint8Array(storage!.maxFileSize + 1),
      'oversized.png',
      'image/png',
    ),
    413,
    'FILE_TOO_LARGE',
  );
  expect(tooLarge.localizedMessage?.locale).toBe('zh-CN');
  expect(hasChinese(tooLarge.localizedMessage?.message)).toBe(true);
  expect(tooLarge.localizedMessage?.message ?? '').toContain(
    String(storage!.maxFileSize),
  );

  const svg = await expectError(
    await uploadWithKey(testApp, account.secret, PNG, 'icon.svg', 'image/svg+xml'),
    415,
    'FILE_TYPE_NOT_ALLOWED',
  );
  expect(svg.localizedMessage?.locale).toBe('zh-CN');
  expect(hasChinese(svg.localizedMessage?.message)).toBe(true);

  const heic = await expectError(
    await uploadWithKey(testApp, account.secret, PNG, 'photo.heic', 'image/heic'),
    415,
    'FILE_TYPE_NOT_ALLOWED',
  );
  expect(heic.localizedMessage?.locale).toBe('zh-CN');
  expect(hasChinese(heic.localizedMessage?.message)).toBe(true);
  expect(heic.localizedMessage?.message ?? '').toMatch(/HEIC/u);

  const mismatch = await expectError(
    await uploadWithKey(testApp, account.secret, PNG, 'fake.jpg', 'image/jpeg'),
    400,
    'ATTACHMENT_TYPE_MISMATCH',
  );
  expect(mismatch.localizedMessage?.locale).toBe('zh-CN');
  expect(hasChinese(mismatch.localizedMessage?.message)).toBe(true);

  expect(await connection.repository('fqcFeedbackFiles').count()).toBe(before);
});

it('R-001 S3：上限与允许类型取自 R-008 的同一处配置，quality.ts 没有第二处常量', async ({
  app,
  testApp,
  connection,
}) => {
  const storage = app.config.get<FeedbackFilesConfig>('feedbackFiles');
  expect(storage?.maxFileSize).toBe(1024);
  expect(Object.keys(storage?.allowedTypes ?? {}).sort()).toEqual([
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
  ]);
  expect(storage?.allowedTypes['image/png']).toEqual(['png']);
  expect(storage?.allowedTypes['image/jpeg']).toEqual([]);

  const account = await createServiceAccount(
    app,
    `R001 S3 配置-${marker()}`,
    true,
  );
  const atLimit = new Uint8Array(1024);
  atLimit.set(PNG);
  const ok = await expectJson<UploadBody>(
    await uploadWithKey(testApp, account.secret, atLimit, 'at-limit.png', 'image/png'),
    201,
  );
  expect(ok.body.data.size).toBe(1024);

  const overLimit = new Uint8Array(1025);
  overLimit.set(PNG);
  await expectError(
    await uploadWithKey(testApp, account.secret, overLimit, 'over-limit.png', 'image/png'),
    413,
    'FILE_TOO_LARGE',
  );

  // 默认配置收 jpeg；这里把 jpeg 的允许扩展名配置为空，路由必须跟着拒。
  await expectError(
    await uploadWithKey(testApp, account.secret, JPEG, 'photo.jpg', 'image/jpeg'),
    415,
    'FILE_TYPE_NOT_ALLOWED',
  );
  const rows = await connection.repository('fqcFeedbackFiles').count({
    filter: { ownerId: account.id },
  });
  expect(rows).toBe(1);

  // 源码守门：上限、余量、类型清单没有第二处常量，业务代码读 feedbackFiles 配置。
  const config = feedbackFilesConfigFactory({} as never) as {
    maxFileSize: number;
    bodyHeadroom: number;
    allowedTypes: Record<string, readonly string[]>;
  };
  expect(config.maxFileSize).toBe(10 * 1024 * 1024);
  expect(config.bodyHeadroom).toBe(64 * 1024);
  expect(Object.keys(config.allowedTypes).sort()).toEqual([
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
  ]);
  expect(Object.hasOwn(config.allowedTypes, 'image/heic')).toBe(false);

  const qualitySource = readFileSync(
    path.resolve(import.meta.dirname, '../../server/routes/quality.ts'),
    'utf8',
  );
  expect(qualitySource).not.toMatch(
    /FEEDBACK_FILE_(?:MAX_BYTES|BODY_SLACK|TYPES)/u,
  );
  expect(qualitySource).not.toMatch(/\b10\s*\*\s*1024\s*\*\s*1024\b/u);
  expect(qualitySource).toMatch(/feedbackFilesConfig\.maxFileSize/u);
  expect(qualitySource).toMatch(/feedbackFilesConfig\.allowedTypes/u);
  expect(qualitySource).toMatch(/feedbackFilesConfig\.bodyHeadroom/u);
});

test('R-001 S3：未投递的机器上传文件仍由 R-008 的清理任务按未挂单保留期清理', async () => {
  const cleanupApp = await createTestApp({
    createServer: createStandaloneServer,
    config: BASE_CONFIG,
  });
  try {
    const app = cleanupApp.application;
    const connection = cleanupApp.connection;
    const account = await createServiceAccount(
      app,
      `R001 S3 清理-${marker()}`,
      true,
    );
    const uploaded = await expectJson<UploadBody>(
      await uploadWithKey(cleanupApp, account.secret, PNG, '未投递.png', 'image/png'),
      201,
    );
    const fileId = uploaded.body.data.attachmentId;
    const row = await fileOf(connection, fileId);
    expect(row).toMatchObject({ ownerId: account.id, feedbackId: null });
    const storage = app.config.get<FeedbackFilesConfig>('feedbackFiles');
    expect(storage, 'feedbackFiles 配置必须存在').toBeDefined();

    const driveManager = app.container.resolve(driveManagerToken);
    const objects: CleanupObjectStore = {
      async exists(disk, key) {
        return await driveManager.use(disk).exists(key);
      },
      async remove(disk, key) {
        await driveManager.use(disk).delete(key);
      },
    };
    const scanAt = (now: Date) =>
      scanFeedbackFileCleanup({
        connection,
        now,
        config: {
          orphanRetentionDays: storage!.orphanRetentionDays,
          discardedRetentionDays: storage!.discardedRetentionDays,
          cleanupBatchSize: storage!.cleanupBatchSize,
          cleanupDryRun: storage!.cleanupDryRun,
        },
        objects,
      });

    // 未到保留期：仍在。
    await scanAt(
      new Date(Date.now() + (storage!.orphanRetentionDays - 1) * DAY),
    );
    expect(await fileOf(connection, fileId)).toBeDefined();

    // 过了未挂单保留期：R-008 的扫描函数删掉文件行与盘上的对象。
    await scanAt(
      new Date(Date.now() + (storage!.orphanRetentionDays + 1) * DAY),
    );
    expect(await fileOf(connection, fileId)).toBeUndefined();
    expect(
      await driveManager.use(String(row!.disk)).exists(String(row!.key)),
    ).toBe(false);
  } finally {
    await cleanupApp.close();
  }
});
