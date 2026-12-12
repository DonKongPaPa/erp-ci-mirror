// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authenticationToken, type AuthEnv } from '@nocobase/app-plugin-authentication';
import { authorizationToken, type AppAuthorization } from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import { CachingProvider } from '@nocobase/app-server/caching';
import { DatabaseProvider } from '@nocobase/app-server/database';
import { DriveProvider } from '@nocobase/app-server/drive';
import { IdGeneratorProvider } from '@nocobase/app-server/id-generator';
import { I18nProvider, i18nHttpMiddleware } from '@nocobase/app-server/i18n';
import { JobExecutorServiceProvider } from '@nocobase/app-server/jobs';
import { LoggingProvider, requestLoggingMiddleware } from '@nocobase/app-server/logging';
import { QueueServiceProvider } from '@nocobase/app-server/queue';
import { SecretsProvider } from '@nocobase/app-server/secrets';
import { SessionProvider, sessionHttpMiddleware } from '@nocobase/app-server/session';
import { defineStandaloneServer } from '@nocobase/app-server/node';
import {
  defineApiRoutes,
  getRequestId,
  healthCheckApiRoutes,
  inspectApiRoutes,
} from '@nocobase/app-server/router';
import {
  createAppFromRuntime,
  resolveAppRuntime,
  startApplicationInScope,
} from '@nocobase/app-server/runtime';
import { spaRootRoutes } from '@nocobase/app-server/spa';
import { databaseManagerToken, type DatabaseConnection } from '@nocobase/db';
import { Hono, type Context } from 'hono';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { aiGuardHttpMiddleware } from '../../server/ai-guard.js';
import { createOperationLogFallback } from '../../server/operation-log-fallback.js';
import { recordOperation } from '../../server/helpers/record-operation.js';
import {
  PINNED_PENDING_COUNT,
  REGISTRY_EXEMPTIONS,
  WRITE_ENDPOINT_REGISTRY,
  type WriteEndpointRegistration,
} from '../../server/operation-log-registry.js';
import appRuntime from '../../server/runtime.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-079 路由层兜底，验收标准 1–9，真 Postgres。
 *
 * 1 用真实的框架插件端点 POST /api/mail/labels；2、3、4、6、7 用测试 runtime 里追加的
 * 插件形态端点（真实 agents 会话与 mail 发信要先造数据，兜底关心的只是中间件行为）。
 * 假端点的登记行只在测试注册表里，生产登记表与守门测试一行不动。
 */
const ORIGIN = 'http://localhost';
const unique = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;
const fallbackErrors: unknown[][] = [];

const TEST_REGISTRY: readonly WriteEndpointRegistration[] = [
  ...WRITE_ENDPOINT_REGISTRY,
  {
    method: 'POST', pathPattern: '/api/r079-fallback/mail/labels', docType: 'mail',
    action: 'create', whitelist: [], sensitiveFields: [], status: 'wired', via: 'fallback',
  },
  {
    method: 'POST', pathPattern: '/api/r079-fallback/agents/conversations/:conversationId',
    docType: 'agents', action: 'create', whitelist: [], sensitiveFields: [], status: 'wired',
    via: 'fallback', docIdParam: 'conversationId',
  },
  {
    method: 'POST', pathPattern: '/api/r079-fallback/mail/messages/send', docType: 'mail',
    action: 'send', whitelist: [], sensitiveFields: [], status: 'wired', via: 'fallback',
  },
  {
    method: 'POST', pathPattern: '/api/r079-fallback/explicit', docType: 'items',
    action: 'create', whitelist: [], sensitiveFields: [], status: 'wired', via: 'explicit',
  },
];

interface TestBody {
  readonly fail?: number;
  readonly oldPassword?: string;
  readonly newPassword?: string;
}

const fallbackTestRoutes = defineApiRoutes((app: Application) => {
  const router = new Hono<AuthEnv>();
  const auth = app.container.resolve(authenticationToken);
  const database = app.container.resolve(databaseManagerToken);
  router.use('/r079-fallback/*', auth.required());

  const answer = async (context: Context<AuthEnv>) => {
    const body = await context.req.json().catch(() => ({}) as TestBody);
    if (body.fail === 400 || body.fail === 500) {
      return context.json({ data: {} }, body.fail);
    }
    return context.json({ data: { id: randomUUID() } }, 201);
  };
  router.post('/r079-fallback/mail/labels', answer);
  router.post('/r079-fallback/agents/conversations/:conversationId', answer);
  router.post('/r079-fallback/mail/messages/send', answer);

  router.post('/r079-fallback/explicit', async (context) => {
    const session = context.get('auth');
    if (!session) throw new Error('auth required');
    const actor = {
      actorId: String(session.user.id),
      actorName: String(session.user.name ?? session.user.id),
    };
    await database.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      await recordOperation(knex, actor, {
        docType: 'items', docId: 'explicit-item', action: 'create',
        requestId: getRequestId(context),
      });
    });
    return context.json({ ok: true }, 201);
  });

  return new Hono().route('/', router);
});

const testRuntime = { ...appRuntime, routes: [...appRuntime.routes, fallbackTestRoutes] };

const standalone = defineStandaloneServer({
  rootDir: path.resolve(import.meta.dirname, '../..'),
  appRuntime: testRuntime,
  createServer: async (scope) => {
    const runtime = await resolveAppRuntime(testRuntime, scope);
    const app = createAppFromRuntime(runtime);
    app.addServiceProvider(DatabaseProvider);
    app.addServiceProvider(I18nProvider);
    app.addServiceProvider(LoggingProvider);
    app.addServiceProvider(CachingProvider);
    app.addServiceProvider(IdGeneratorProvider);
    app.addServiceProvider(SecretsProvider);
    app.addServiceProvider(SessionProvider);
    app.addServiceProvider(DriveProvider);
    app.addServiceProvider(QueueServiceProvider, { nodeEnv: runtime.env.NODE_ENV });
    app.addServiceProvider(JobExecutorServiceProvider, { nodeEnv: runtime.env.NODE_ENV });
    app.addHttpMiddleware(requestLoggingMiddleware);
    app.addHttpMiddleware(sessionHttpMiddleware);
    app.addHttpMiddleware(i18nHttpMiddleware);
    app.addHttpMiddleware(aiGuardHttpMiddleware);
    app.addHttpMiddleware(createOperationLogFallback({
      registry: TEST_REGISTRY,
      logger: { error: (...args: unknown[]) => { fallbackErrors.push(args); } },
    }));
    app.addRoutes(healthCheckApiRoutes);
    app.addRuntimeContributions(runtime);
    app.addRoutes(spaRootRoutes);
    return await startApplicationInScope(scope, app);
  },
});

const it = createAppTest({
  createServer: async (options) => await standalone.create(options),
  config: {
    app: { publicOrigin: ORIGIN },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type LogRow = Record<string, unknown> & { requestId?: string };

async function allLogs(connection: DatabaseConnection): Promise<readonly LogRow[]> {
  return await connection.query.selectFrom('operationLogs').selectAll().execute();
}

function post(requestId: string, body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'x-request-id': requestId,
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify(body),
  };
}

it('1 真实插件端点 POST /api/mail/labels 成功后恰好多一行，字段与响应头对得上', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = await allLogs(connection);
  const requestId = `r079-f1-${randomUUID()}`;
  const response = await admin.fetch('/mail/labels', post(requestId, { name: unique('label') }));
  expect(response.status, `建标签：${await response.clone().text()}`).toBe(201);
  expect(response.headers.get('x-request-id')).toBe(requestId);
  const after = await allLogs(connection);
  expect(after.length).toBe(before.length + 1);
  const row = after.find((entry) => entry.requestId === requestId);
  expect(row).toBeDefined();
  expect(row).toMatchObject({
    docType: 'mail', action: 'create', docId: null, docNo: null,
    changeSummary: null, reason: null, requestId,
  });
  expect(row!.actorId).toBe(admin.user.id);
  const view = await admin.fetch('/operation-logs/query', { method: 'GET' });
  expect(view.status, `全局查询：${await view.clone().text()}`).toBe(200);
  const listed = await view.json() as { items: { requestId: string; actor: object }[] };
  const item = listed.items.find((entry) => entry.requestId === requestId);
  expect(item, '全局查询能看到这一行').toBeDefined();
  expect(Object.keys(item!.actor).sort(), 'actor 只有两个键').toEqual(['actorId', 'actorName']);
});

it('2 同一端点 400 与 500 都不留行', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = (await allLogs(connection)).length;
  const bad = await admin.fetch('/mail/labels', post(`r079-f2a-${randomUUID()}`, {}));
  expect(bad.status).toBe(400);
  const boom = await admin.fetch('/r079-fallback/mail/labels', post(`r079-f2b-${randomUUID()}`, { fail: 500 }));
  expect(boom.status).toBe(500);
  expect((await allLogs(connection)).length, '失败不留行').toBe(before);
});

it('3 未鉴权打写端点 401 且不留行', async ({ request, connection }) => {
  const before = (await allLogs(connection)).length;
  const anonymous = await request('/r079-fallback/mail/labels', post(`r079-f3-${randomUUID()}`, {}));
  expect(anonymous.status).toBe(401);
  expect((await allLogs(connection)).length).toBe(before);
});

it('4 显式接入的端点只记一行，兜底不重复记', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = (await allLogs(connection)).length;
  const requestId = `r079-f4-${randomUUID()}`;
  const response = await admin.fetch('/r079-fallback/explicit', post(requestId, {}));
  expect(response.status, `显式接入端点：${await response.clone().text()}`).toBe(201);
  const after = await allLogs(connection);
  expect(after.length).toBe(before + 1);
  const rows = after.filter((entry) => entry.requestId === requestId);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ docType: 'items', action: 'create', docId: 'explicit-item' });
});

it('5 插入失败只记错误日志，业务响应仍是 2xx', async ({ testApp, app, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = (await allLogs(connection)).length;
  const requestId = `r079-f5-${randomUUID()}`;
  const database = app.container.resolve(databaseManagerToken);
  const knex = await database.connection().client<Knex>();
  // DDL 不能带绑定参数；requestId 由这里生成，只含字母数字与连字符。
  if (!/^[A-Za-z0-9-]+$/u.test(requestId)) throw new Error('bad probe request id');
  await knex.raw(`ALTER TABLE operation_logs ADD CONSTRAINT r079_fallback_probe CHECK (request_id <> '${requestId}')`);
  try {
    const response = await admin.fetch('/mail/labels', post(requestId, { name: unique('label') }));
    expect(response.status, `写失败不该改业务响应：${await response.clone().text()}`).toBe(201);
    expect((await allLogs(connection)).length, '写失败不留行').toBe(before);
    expect(fallbackErrors.some((args) => JSON.stringify(args).includes(requestId)), '有错误日志').toBe(true);
  } finally {
    await knex.raw('ALTER TABLE operation_logs DROP CONSTRAINT IF EXISTS r079_fallback_probe');
  }
});

it('6 docId 只取登记的路径参数，没有对象标识的端点留空', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const conversationId = unique('conv');
  const withParam = await admin.fetch(
    `/r079-fallback/agents/conversations/${conversationId}`,
    post(`r079-f6a-${randomUUID()}`, {}),
  );
  expect(withParam.status).toBe(201);
  const noParam = await admin.fetch('/r079-fallback/mail/messages/send', post(`r079-f6b-${randomUUID()}`, {}));
  expect(noParam.status).toBe(201);
  const all = await allLogs(connection);
  expect(all.find((entry) => entry.requestId === withParam.headers.get('x-request-id'))?.docId)
    .toBe(conversationId);
  expect(all.find((entry) => entry.requestId === noParam.headers.get('x-request-id'))?.docId)
    .toBeNull();
  expect(all.find((entry) => entry.docType === 'mail' && entry.action === 'send')?.docId)
    .toBeNull();
});

it('7 敏感值不落库：兜底不读请求体', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const requestId = `r079-f7-${randomUUID()}`;
  const oldPassword = `OLD_PASS_${randomUUID()}`;
  const newPassword = `NEW_PASS_${randomUUID()}`;
  const response = await admin.fetch('/r079-fallback/mail/labels', post(requestId, {
    oldPassword, newPassword, name: unique('label'),
  }));
  expect(response.status, `改口令端点：${await response.clone().text()}`).toBe(201);
  const row = (await allLogs(connection)).find((entry) => entry.requestId === requestId);
  expect(row).toBeDefined();
  const dump = JSON.stringify(row);
  expect(dump).not.toContain(oldPassword);
  expect(dump).not.toContain(newPassword);
  expect(row!.changeSummary).toBeNull();
});

it('8 登记表 183 行全部兜底，兜底中间件不改变写端点总数', async ({ app }) => {
  const wired = WRITE_ENDPOINT_REGISTRY.filter((row) => row.via === 'fallback');
  // 181 → 183：R-086 销售目标管理片新增两行（`salesTargets` / `salesFlowStages` 各 1）。
  // 登记表补了、这里的分布没跟着更新，主线红过一次（2026-12-03，合并操作员发现、无人认领）。
  expect(wired).toHaveLength(183);
  expect(wired.every((row) => row.status === 'wired')).toBe(true);
  const byDocType = new Map<string, number>();
  for (const row of wired) byDocType.set(row.docType, (byDocType.get(row.docType) ?? 0) + 1);
  expect(Object.fromEntries(byDocType)).toEqual({
    agents: 76, mail: 30, authorization: 21, users: 16, knowledge: 16,
    'application-api-keys': 5, notificationInApp: 4, apiKeys: 3, foundation: 3,
    imports: 3, scheduler: 2, notifications: 1, i18n: 1,
    salesTargets: 1, salesFlowStages: 1,
  });
  // 待接入的条数由守门测试钉在 PINNED_PENDING_COUNT 上；这里只验关系，不写死数字（显式接入每并一批数字就变一次）。
  expect(WRITE_ENDPOINT_REGISTRY.filter((row) => row.status === 'pending')).toHaveLength(PINNED_PENDING_COUNT);
  expect(REGISTRY_EXEMPTIONS).toHaveLength(1);

  const writes = inspectApiRoutes(app).filter((entry) =>
    ['POST', 'PATCH', 'PUT', 'DELETE'].includes(entry.method.toUpperCase()),
  );
  // 写端点总数 = 登记表的行数 + 登录类豁免 + 本测试夹具的 4 条写端点。
  // 行数取自登记表，不写死：每接入一批写端点这个数都会变（2026-11-29 就因为写死 369 红过一次）。
  // 兜底注册成 ALL 中间件，inspectApiRoutes 不会把它算成写端点。
  expect(writes.length).toBe(WRITE_ENDPOINT_REGISTRY.length + REGISTRY_EXEMPTIONS.length + 4);
  expect(writes.some((entry) => entry.path.includes('operation-log-fallback'))).toBe(false);
});

it('9 没有 operationLogs.query 的角色全局查询 403，授权声明不变', async ({ testApp, app }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const authz = app.container.resolve(authorizationToken) as AppAuthorization;
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
  const key = `r079noquery${suffix}`;
  const grants = [{ resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] }];
  await authz.permissionSets.create({ key, grants: [...grants] });
  const username = `r079staff${suffix}`;
  const created = await admin.fetch('/users', post(`r079-f9-${randomUUID()}`, {
    name: username, username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'R079-fallback-test-123!',
  }));
  expect(created.status, `建用户：${await created.clone().text()}`).toBe(201);
  const body = await created.json() as { data?: { id?: string }; id?: string };
  const userId = String(body.data?.id ?? body.id ?? '');
  expect(userId).not.toBe('');
  await authz.permissionSets.assign({ subject: { type: 'user', id: userId }, permissionSet: key });
  const staff = await signIn(testApp, {
    username, password: 'R079-fallback-test-123!',
  }) as TestSession;
  const denied = await staff.fetch('/operation-logs/query', { method: 'GET' });
  expect(denied.status).toBe(403);
  expect(await denied.text()).not.toContain('changeSummary');
  const stored = await authz.permissionSets.get(key);
  expect(stored?.grants).toHaveLength(1);
  expect(JSON.stringify(stored?.grants)).toContain('items');
  expect(JSON.stringify(stored?.grants)).not.toContain('operationLogs');
});
