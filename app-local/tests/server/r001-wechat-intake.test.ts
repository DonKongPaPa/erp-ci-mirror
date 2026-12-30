// @vitest-environment node
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  userAdministrationServiceToken,
} from '@nocobase/app-plugin-authentication';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { scopedApiKeysToken } from '@nocobase/app-plugin-api-keys/server';
import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import {
  createStandaloneServer as createCoreStandaloneServer,
  type StandaloneServerOptions,
} from '@nocobase/app-server/node';
import {
  resolveAppRuntime,
  startApplicationInScope,
  type AppScope,
} from '@nocobase/app-server/runtime';
import type { TestApp } from '@nocobase/app-testing/server';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createAppTest, createTestApp } from '../helpers/test-app.js';
import { createApp } from '../../server/app.js';
import {
  qualityModelGatewayToken,
  type QualityModelGateway,
  type QualityModelGatewayRequest,
  type QualityModelGatewayResult,
} from '../../server/providers/quality-model-gateway.js';
import { storedDateTime } from '../../server/providers/quality-drafting.js';
import appRuntime from '../../server/runtime.js';

/**
 * R-001 S4：微信消息投递与初筛草稿回写。
 *
 * 断言照验收第 2、3、4、6 条写：带图消息的字段映射、对应表查客户名、幂等收据与
 * `(channel, externalId)` 重复、开关关着时零网关请求、网关三类失败时回落规则版、
 * 连续三次降级标 needs-review、不自动建工单、日志不带正文与微信号。
 * 数据一律编造；不连真实模型网关，失败场景由假网关抛出。
 */
vi.setConfig({ testTimeout: 120_000 });

const APP_ROOT = path.resolve(import.meta.dirname, '../..');
const BASE_CONFIG = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};
const JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);

const marker = () => randomUUID().replaceAll('-', '').slice(0, 8);
const opKey = () => `${Date.now()}.${randomUUID()}`;
const jsonHeaders = (key?: string) => ({
  'content-type': 'application/json',
  origin: 'http://localhost',
  ...(key === undefined ? {} : { 'Idempotency-Key': key }),
});

interface ApiErrorBody {
  error: { status: string; reason: string; message: string };
}

interface FakeGateway extends QualityModelGateway {
  readonly calls: QualityModelGatewayRequest[];
  answer: (
    request: QualityModelGatewayRequest,
  ) => Promise<QualityModelGatewayResult>;
}

const fakeGateway: FakeGateway = {
  calls: [],
  answer: async () => ({
    text: JSON.stringify({
      category: 'dimension',
      severity: 'major',
      summary: '模型判定：尺寸超差',
      confidence: 0.86,
      evidence: ['尺寸'],
    }),
    model: 'fake-service/fake-model',
  }),
  async generate(request) {
    this.calls.push(request);
    return this.answer(request);
  },
};

const defaultAnswer: FakeGateway['answer'] = async () => ({
  text: JSON.stringify({
    category: 'dimension',
    severity: 'major',
    summary: '模型判定：尺寸超差',
    confidence: 0.86,
    evidence: ['尺寸'],
  }),
  model: 'fake-service/fake-model',
});

const resetFake = (answer?: FakeGateway['answer']): void => {
  fakeGateway.calls.length = 0;
  fakeGateway.answer = answer ?? defaultAnswer;
};

const createServerWithFakeGateway = (options: StandaloneServerOptions) =>
  createCoreStandaloneServer({
    configPath: options.configPath,
    rootDir: APP_ROOT,
    appRuntime,
    createServer: async (scope: AppScope) => {
      const runtime = await resolveAppRuntime(appRuntime, scope);
      const app = createApp(runtime);
      app.container.instance(qualityModelGatewayToken, fakeGateway);
      return startApplicationInScope(scope, app);
    },
    ...options,
  });

const test = createAppTest({
  createServer: createServerWithFakeGateway,
  config: BASE_CONFIG,
});
const it = createAppTest({
  createServer: createServerWithFakeGateway,
  config: { ...BASE_CONFIG, quality: { drafting: { modelEnabled: true } } },
});

const expectJson = async <T>(response: Response, status: number): Promise<T> => {
  const text = await response.text();
  expect(response.status, `响应：${text}`).toBe(status);
  return JSON.parse(text) as T;
};

const jsonBody = (body: unknown, method = 'POST') => ({
  method,
  headers: jsonHeaders(opKey()),
  body: JSON.stringify(body),
});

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

const INTAKE_VIEW_GRANT = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    {
      action: 'view',
      policy: {
        type: 'composite',
        scopes: {
          fqcMessages: 'allRecords',
          fqcScreenings: 'allRecords',
          fqcTickets: 'allRecords',
          fqcScreeningReviews: 'allRecords',
        },
      },
    },
  ],
};

const createIntakeAccount = async (
  app: Application,
  name: string,
  options: { readonly view?: boolean } = {},
): Promise<{ id: string; secret: string }> => {
  const authz = app.container.resolve(authorizationToken);
  const key = `r001s4-${marker()}`;
  await authz.permissionSets.create({
    key,
    grants: options.view ? [INTAKE_GRANT, INTAKE_VIEW_GRANT] : [INTAKE_GRANT],
  });
  const users = app.container.resolve(userAdministrationServiceToken);
  const account = await users.createServiceAccount({ name });
  await authz.permissionSets.assign({
    subject: { type: 'user', id: account.id },
    permissionSet: key,
  });
  const keys = app.container.resolve(scopedApiKeysToken);
  const secret = (
    await keys.create(
      account.id,
      { name: `${name} key` },
      await keys.identityOf(account.id),
    )
  ).secret;
  return { id: account.id, secret };
};

const uploadImage = (testApp: TestApp, secret: string) => {
  const form = new FormData();
  form.append('file', new File([JPEG], '假图片.jpg', { type: 'image/jpeg' }));
  return testApp.request('/quality/feedback-files', {
    method: 'POST',
    headers: { origin: 'http://localhost', 'x-api-key': secret },
    body: form,
  });
};

const postIntake = (
  testApp: TestApp,
  secret: string,
  body: Record<string, unknown>,
  key = opKey(),
) =>
  testApp.request('/quality/intake', {
    method: 'POST',
    headers: {
      ...jsonHeaders(key),
      'x-api-key': secret,
    },
    body: JSON.stringify(body),
  });

const createWechatGroup = async (
  admin: TestSession,
  groupExternalId: string,
  customerName: string,
): Promise<void> => {
  const response = await admin.fetch(
    '/quality/wechat-groups',
    jsonBody({ groupExternalId, customerName }),
  );
  const text = await response.text();
  expect(response.status, `建对应表失败：${text}`).toBe(201);
};

const messageOf = async (connection: DatabaseConnection, id: string) =>
  (await connection
    .repository('fqcMessages')
    .findOne({ filter: { id } })) as Record<string, unknown> | undefined;

const screeningOfMessage = async (
  connection: DatabaseConnection,
  messageId: string,
) => {
  const row = await connection
    .repository('fqcScreenings')
    .findOne({ filter: { messageId } });
  expect(row, '库里找不到这次投递的初筛').toBeDefined();
  return row as unknown as Record<string, unknown>;
};

const ticketCount = (connection: DatabaseConnection, messageId: string) =>
  connection.repository('fqcTickets').count({
    filter: { sourceMessageId: messageId },
  });

interface Ingested {
  data: {
    message: Record<string, unknown> & { id: string; attachmentIds: string[] };
    screening: Record<string, unknown> & { id: string };
  };
}

test('R-001 S4 验收2：带图微信消息投递成功，字段映射、对应表客户名、规则版草稿、开关关着零网关请求', async ({
  app,
  testApp,
  connection,
}) => {
  resetFake();
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await createWechatGroup(admin, 'grp-demo-01', '客户甲');
  const account = await createIntakeAccount(app, `R001 S4 适配器-${marker()}`);
  const uploaded = await expectJson<{ data: { attachmentId: string } }>(
    await uploadImage(testApp, account.secret),
    201,
  );
  const attachmentId = uploaded.data.attachmentId;
  const externalId = 'wt:demo:grp-demo-01:srv-1';
  const receivedAt = '2026-12-23T10:30:00+08:00';
  const content = '尺寸超差，装配不上';
  const senderName = '发件人甲';
  const senderContact = 'wx-demo-0001';
  const senderGroupId = 'member-demo-0001';

  const response = await postIntake(testApp, account.secret, {
    channel: 'wechat',
    externalId,
    senderName,
    senderContact,
    senderGroupId,
    content,
    contentType: 'mixed',
    receivedAt,
    attachmentIds: [attachmentId],
  });
  const body = await expectJson<Ingested>(response, 201);
  const message = body.data.message;
  expect(message).toMatchObject({
    channel: 'wechat',
    externalId,
    senderName,
    senderContact,
    senderGroupId,
    content,
    rawContentType: 'mixed',
    customerName: '客户甲',
    productName: null,
    model: null,
    batchNo: null,
    status: 'open',
    attachmentIds: [attachmentId],
  });

  const stored = await messageOf(connection, message.id);
  expect(stored).toMatchObject({
    channel: 'wechat',
    externalId,
    senderName,
    senderContact,
    senderGroupId,
    content,
    rawContentType: 'mixed',
    receivedAt: storedDateTime(new Date(receivedAt)),
    customerName: '客户甲',
    productName: null,
    model: null,
    batchNo: null,
    status: 'open',
    attachmentIds: [attachmentId],
    ownerId: null,
  });
  const file = await connection
    .repository('fqcFeedbackFiles')
    .findOne({ filter: { id: attachmentId } });
  expect(file).toMatchObject({ feedbackId: message.id });

  const screening = await screeningOfMessage(connection, message.id);
  for (const field of [
    'category',
    'severity',
    'suggestedOwner',
    'summary',
    'confidence',
    'evidence',
    'modelName',
  ]) {
    expect(screening[field], `初筛判断字段 ${field} 应当有值`).toBeTruthy();
  }
  expect(screening).toMatchObject({ engine: 'rules', degraded: false });
  expect(body.data.screening).toMatchObject({ engine: 'rules' });
  expect(
    await ticketCount(connection, message.id),
    '投递不该自动建工单',
  ).toBe(0);

  // 反馈单列表能看到三个发件人字段非空与附件。
  const listed = await admin.fetch('/quality/feedbacks?channel=wechat&pageSize=100', {
    headers: { origin: 'http://localhost' },
  });
  const listedBody = await expectJson<{
    data: (Record<string, unknown> & { id: string })[];
  }>(listed, 200);
  const row = listedBody.data.find((entry) => entry.id === message.id);
  expect(row, '反馈单列表找不到刚投递的一行').toBeDefined();
  expect(row).toMatchObject({
    channel: 'wechat',
    externalId,
    senderName,
    senderContact,
    senderGroupId,
    customerName: '客户甲',
  });

  // 反向断言：开关默认关着，网关一次都没有被调用。
  expect(fakeGateway.calls, '开关关着时不该产生任何网关请求').toHaveLength(0);
});

test('R-001 S4 验收2：客户名按对应表查得，查不到留空', async ({
  app,
  testApp,
  connection,
}) => {
  resetFake();
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const groupId = `grp-lookup-${marker()}`;
  await createWechatGroup(admin, groupId, '客户乙');
  const account = await createIntakeAccount(app, `R001 S4 映射-${marker()}`);
  const found = await expectJson<Ingested>(
    await postIntake(testApp, account.secret, {
      channel: 'wechat',
      externalId: `wt:demo:${groupId}:srv-${marker()}`,
      content: '尺寸超差，客户名来自对应表',
    }),
    201,
  );
  expect(found.data.message.customerName).toBe('客户乙');
  expect((await messageOf(connection, found.data.message.id))?.customerName).toBe(
    '客户乙',
  );

  const missingGroup = `grp-missing-${marker()}`;
  const missing = await expectJson<Ingested>(
    await postIntake(testApp, account.secret, {
      channel: 'wechat',
      externalId: `wt:demo:${missingGroup}:srv-${marker()}`,
      content: '尺寸超差，对应表查不到客户',
    }),
    201,
  );
  expect(missing.data.message.customerName).toBeNull();
  expect((await messageOf(connection, missing.data.message.id))?.customerName).toBeNull();
});

test('R-001 S4 验收3：收据重放返回第一次结果；同键异体与同 (channel, externalId) 再投 409 且无内容；绕过端点被唯一约束拒', async ({
  app,
  testApp,
  connection,
}) => {
  resetFake();
  const account = await createIntakeAccount(app, `R001 S4 去重-${marker()}`, {
    view: true,
  });
  const externalId = `wt:demo:grp-dedup-${marker()}:srv-1`;
  const key = opKey();
  const payload = {
    channel: 'wechat',
    externalId,
    content: '尺寸超差，第一次投递',
    senderName: '发件人甲',
    senderContact: 'wx-demo-0001',
    senderGroupId: 'member-demo-0001',
  };
  const first = await postIntake(testApp, account.secret, payload, key);
  expect(first.headers.get('Idempotency-Replayed')).toBe('false');
  const firstBody = await expectJson<Ingested>(first, 201);

  const replay = await postIntake(testApp, account.secret, payload, key);
  expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  const replayBody = await expectJson<Ingested>(replay, 201);
  expect(replayBody.data.message.id).toBe(firstBody.data.message.id);
  expect(replayBody.data.screening.id).toBe(firstBody.data.screening.id);
  expect(
    await connection.repository('fqcMessages').count({ filter: { externalId } }),
  ).toBe(1);

  // 同一个幂等键换了请求体：409 OPERATION_CONFLICT，响应没有记录内容。
  const changedSameKey = await postIntake(
    testApp,
    account.secret,
    { ...payload, content: '尺寸超差，换了正文' },
    key,
  );
  const changedSameKeyText = await changedSameKey.text();
  expect(changedSameKey.status).toBe(409);
  expect((JSON.parse(changedSameKeyText) as ApiErrorBody).error.reason).toBe(
    'OPERATION_CONFLICT',
  );
  expect(changedSameKeyText).not.toContain(firstBody.data.message.id);
  expect(changedSameKeyText).not.toContain('第一次投递');

  // 不同幂等键、同一个 (channel, externalId)：409 FEEDBACK_ALREADY_RECORDED，响应无内容。
  const duplicate = await postIntake(testApp, account.secret, {
    ...payload,
    content: '尺寸超差，第二次投递',
  });
  const duplicateText = await duplicate.text();
  expect(duplicate.status).toBe(409);
  const duplicateBody = JSON.parse(duplicateText) as ApiErrorBody & {
    data?: unknown;
  };
  expect(duplicateBody.error.reason).toBe('FEEDBACK_ALREADY_RECORDED');
  expect(duplicateBody).not.toHaveProperty('data');
  expect(duplicateText).not.toContain(firstBody.data.message.id);
  expect(duplicateText).not.toContain('第二次投递');
  expect(duplicateText).not.toContain('wx-demo-0001');
  expect(
    await connection.repository('fqcMessages').count({ filter: { externalId } }),
  ).toBe(1);

  // 绕过端点插重复：数据库唯一约束拒绝，库里仍是一行。
  const now = new Date();
  await expect(
    connection.repository('fqcMessages').createOne({
      values: {
        id: randomUUID(),
        channel: 'wechat',
        externalId,
        content: '绕过端点插重复',
        rawContentType: 'text',
        receivedAt: now,
        status: 'open',
        createdAt: now,
        updatedAt: now,
      },
    }),
  ).rejects.toBeDefined();
  expect(
    await connection.repository('fqcMessages').count({ filter: { externalId } }),
  ).toBe(1);
});

it('R-001 S4 验收4/6：网关抛错时投递仍 201，草稿回落规则版并写 model-error；不建工单', async ({
  testApp,
  app,
  connection,
}) => {
  resetFake(async () => {
    throw new Error('假网关故障');
  });
  const account = await createIntakeAccount(app, `R001 S4 抛错-${marker()}`);
  const content = `尺寸超差，抛错场景-${marker()}`;
  const senderContact = 'wx-demo-0002';
  const senderName = '发件人乙';
  const response = await postIntake(testApp, account.secret, {
    channel: 'wechat',
    externalId: `wt:demo:grp-fail-${marker()}:srv-1`,
    content,
    senderName,
    senderContact,
    senderGroupId: 'member-demo-0002',
  });
  const body = await expectJson<Ingested>(response, 201);
  expect(fakeGateway.calls).toHaveLength(1);
  const screening = await screeningOfMessage(connection, body.data.message.id);
  expect(screening).toMatchObject({
    engine: 'rules',
    degraded: true,
    degradeReason: 'model-error',
  });
  expect(body.data.screening).toMatchObject({
    engine: 'rules',
    degraded: true,
    degradeReason: 'model-error',
  });
  expect(screening.category).toBeTruthy();
  expect(await ticketCount(connection, body.data.message.id)).toBe(0);
});

it('R-001 S4 验收4/6：网关回不合合约 JSON 时回落规则版并写 invalid-output；日志不带正文与微信号', async ({
  testApp,
  app,
  connection,
}) => {
  resetFake(async () => ({ text: '这不是 JSON', model: 'fake-service/fake-model' }));
  const account = await createIntakeAccount(app, `R001 S4 非法输出-${marker()}`);
  const content = `尺寸超差，非法输出-${marker()}`;
  const senderContact = 'wx-demo-0003';
  const senderName = '发件人丙';
  const warn = vi.spyOn(
    app.container.resolve(loggingToken).getLogger('quality-drafting'),
    'warn',
  );
  const qualityLogger = app.container.resolve(loggingToken).getLogger('quality');
  const qualityWarn = vi.spyOn(qualityLogger, 'warn');
  const qualityInfo = vi.spyOn(qualityLogger, 'info');
  try {
    const response = await postIntake(testApp, account.secret, {
      channel: 'wechat',
      externalId: `wt:demo:grp-invalid-${marker()}:srv-1`,
      content,
      senderName,
      senderContact,
      senderGroupId: 'member-demo-0003',
    });
    const body = await expectJson<Ingested>(response, 201);
    const screening = await screeningOfMessage(connection, body.data.message.id);
    expect(screening).toMatchObject({
      engine: 'rules',
      degraded: true,
      degradeReason: 'invalid-output',
    });
    expect(fakeGateway.calls).toHaveLength(1);

    // 反向断言：服务的日志里搜不到正文、昵称与微信号。
    const logged = JSON.stringify([
      ...warn.mock.calls,
      ...qualityWarn.mock.calls,
      ...qualityInfo.mock.calls,
    ]);
    for (const secret of [content, senderName, senderContact]) {
      expect(logged, `日志里不该出现 ${secret}`).not.toContain(secret);
    }
  } finally {
    warn.mockRestore();
    qualityWarn.mockRestore();
    qualityInfo.mockRestore();
  }
});

it(
  'R-001 S4 验收4/6：网关超时按 timeout 回落规则版，投递仍 201',
  { timeout: 40_000 },
  async ({ testApp, app, connection }) => {
    resetFake(
      (request) =>
        new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );
    const account = await createIntakeAccount(app, `R001 S4 超时-${marker()}`);
    const startedAt = Date.now();
    const response = await postIntake(testApp, account.secret, {
      channel: 'wechat',
      externalId: `wt:demo:grp-timeout-${marker()}:srv-1`,
      content: '尺寸超差，超时场景',
    });
    const elapsed = Date.now() - startedAt;
    expect(elapsed, '应等满 15 秒预算再回落').toBeGreaterThanOrEqual(14_500);
    const body = await expectJson<Ingested>(response, 201);
    const screening = await screeningOfMessage(connection, body.data.message.id);
    expect(screening).toMatchObject({
      engine: 'rules',
      degraded: true,
      degradeReason: 'timeout',
    });
    expect(await ticketCount(connection, body.data.message.id)).toBe(0);
  },
);

it('R-001 S4 验收6：撞限带 resetAt 时重试一次，重试成功用模型版；重试仍失败回规则版', async ({
  testApp,
  app,
  connection,
}) => {
  const account = await createIntakeAccount(app, `R001 S4 撞限-${marker()}`);
  let attempt = 0;
  resetFake(async () => {
    attempt += 1;
    if (attempt === 1) {
      const error = new Error('429 rate limited') as Error & { resetAt?: string };
      error.resetAt = new Date(Date.now() + 60_000).toISOString();
      throw error;
    }
    return {
      text: JSON.stringify({
        category: 'dimension',
        severity: 'major',
        summary: '重试成功',
        confidence: 0.9,
        evidence: ['尺寸'],
      }),
      model: 'fake-service/fake-model',
    };
  });
  const ok = await expectJson<Ingested>(
    await postIntake(testApp, account.secret, {
      channel: 'wechat',
      externalId: `wt:demo:grp-retry-ok-${marker()}:srv-1`,
      content: '尺寸超差，撞限重试成功',
    }),
    201,
  );
  expect(fakeGateway.calls).toHaveLength(2);
  expect(await screeningOfMessage(connection, ok.data.message.id)).toMatchObject({
    engine: 'model',
    degraded: false,
  });

  attempt = 0;
  fakeGateway.calls.length = 0;
  resetFake(async () => {
    attempt += 1;
    const error = new Error('429 rate limited') as Error & { resetAt?: string };
    error.resetAt = new Date(Date.now() + 60_000).toISOString();
    throw error;
  });
  const failed = await expectJson<Ingested>(
    await postIntake(testApp, account.secret, {
      channel: 'wechat',
      externalId: `wt:demo:grp-retry-fail-${marker()}:srv-1`,
      content: '尺寸超差，撞限重试失败',
    }),
    201,
  );
  expect(fakeGateway.calls).toHaveLength(2);
  expect(await screeningOfMessage(connection, failed.data.message.id)).toMatchObject({
    engine: 'rules',
    degraded: true,
    degradeReason: 'model-error',
  });
});

test('R-001 S4 验收6：连续 3 次降级的草稿 outcome=needs-review，出现在复核列表，不自动建工单', async () => {
  resetFake(async () => {
    throw new Error('假网关持续故障');
  });
  const fresh = await createTestApp({
    createServer: createServerWithFakeGateway,
    config: { ...BASE_CONFIG, quality: { drafting: { modelEnabled: true } } },
  });
  try {
    const admin = await signIn(fresh, DEFAULT_ADMIN_CREDENTIALS);
    const account = await createIntakeAccount(
      fresh.application,
      `R001 S4 连续降级-${marker()}`,
    );
    const outcomes: string[] = [];
    const messageIds: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const response = await postIntake(fresh, account.secret, {
        channel: 'wechat',
        externalId: `wt:demo:grp-streak-${marker()}:srv-${index}`,
        content: `尺寸超差，连续降级 ${index}`,
      });
      const body = await expectJson<Ingested>(response, 201);
      outcomes.push(String(body.data.screening.outcome));
      messageIds.push(body.data.message.id);
    }
    expect(outcomes, '前两次降级仍按规则版置信度，第三次转人工复核').toEqual([
      'suggested',
      'suggested',
      'needs-review',
    ]);
    for (const messageId of messageIds) {
      expect(
        await screeningOfMessage(fresh.connection, messageId),
      ).toMatchObject({
        engine: 'rules',
        degraded: true,
        degradeReason: 'model-error',
      });
      expect(await ticketCount(fresh.connection, messageId)).toBe(0);
    }
    const list = await admin.fetch('/quality/screenings', {
      headers: { origin: 'http://localhost' },
    });
    const listBody = await expectJson<{
      data: ({ id: string; outcome: string; canReview: boolean })[];
    }>(list, 200);
    const third = await screeningOfMessage(fresh.connection, messageIds[2]!);
    const row = listBody.data.find((entry) => entry.id === third.id);
    expect(row).toMatchObject({ outcome: 'needs-review', canReview: true });
  } finally {
    await fresh.close();
  }
});
