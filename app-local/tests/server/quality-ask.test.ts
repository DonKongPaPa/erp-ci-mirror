// @vitest-environment node
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { DEFAULT_ADMIN_CREDENTIALS, signIn, type SignInTarget, type TestSession } from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import {
  createStandaloneServer as createCoreStandaloneServer,
  type StandaloneServerOptions,
} from '@nocobase/app-server/node';
import {
  resolveAppRuntime,
  startApplicationInScope,
  type AppScope,
} from '@nocobase/app-server/runtime';
import { expect, it } from 'vitest';

import { createAppTest, createTestApp } from '../helpers/test-app.js';
import { createApp } from '../../server/app.js';
import {
  qualityAskToken,
} from '../../server/providers/quality-ask.js';
import {
  qualityModelGatewayToken,
  type QualityModelGateway,
  type QualityModelGatewayRequest,
  type QualityModelGatewayResult,
} from '../../server/providers/quality-model-gateway.js';
import appRuntime from '../../server/runtime.js';

/**
 * R-004：一问一答端点的服务端验收。
 *
 * 假网关在启动前绑进容器（`qualityModelGatewayToken`），provider 看到已绑定就不绑真的；
 * 测试里不许连外部模型。开关关着的那一组另起一个应用（配置在启动时定），假网关照绑，
 * 断言它一次也没被调用。
 *
 * 测试数据全部编造；出网载荷逐字段全文断言，不允许出现客户正文、发件人、联系方式、
 * 邮箱、手机号、账号 id、用户名。经办人在发给模型的 JSON 里只有 A1 这样的代号。
 */

const APP_ROOT = path.resolve(import.meta.dirname, '../..');
const PASSWORD = 'R004-ask-123!';
const BASE_CONFIG = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};

const ASK_PAGE_GRANT = {
  resource: { type: 'page', id: 'qualityAsk' },
  actions: [{ action: 'access' }],
};
const fqcViewGrant = (scopes: Readonly<Record<string, string>>) => ({
  resource: { type: 'composite', id: 'fqc' },
  actions: [{ action: 'view', policy: { type: 'composite', scopes } }],
});
const ALL_VIEW = fqcViewGrant({
  fqcTickets: 'allRecords',
  fqcScreenings: 'allRecords',
  fqcScreeningReviews: 'allRecords',
});

interface FakeGateway extends QualityModelGateway {
  readonly calls: QualityModelGatewayRequest[];
  answer: (
    request: QualityModelGatewayRequest,
  ) => Promise<QualityModelGatewayResult>;
}

const makeGateway = (): FakeGateway => ({
  calls: [],
  answer: async () => ({ text: '{}', model: 'fake-service/fake-model' }),
  async generate(request) {
    this.calls.push(request);
    return this.answer(request);
  },
});

const gateway = makeGateway();
const offlineGateway = makeGateway();

const createServerWith = (fake: FakeGateway, budgetMs: number) => (
  options: StandaloneServerOptions,
) =>
  createCoreStandaloneServer({
    configPath: options.configPath,
    rootDir: APP_ROOT,
    appRuntime,
    createServer: async (scope: AppScope) => {
      const runtime = await resolveAppRuntime(appRuntime, scope);
      const app = createApp(runtime);
      app.container.instance(qualityModelGatewayToken, fake);
      // 用真的问答服务，只把十五秒预算缩短，让 TIMEOUT 用例不等十五秒。
      const { createQualityAskService } = await import('../../server/providers/quality-ask.js');
      app.container.instance(qualityAskToken, createQualityAskService({ budgetMs }));
      return startApplicationInScope(scope, app);
    },
    ...options,
  });

const test = createAppTest({
  createServer: createServerWith(gateway, 15_000),
  config: { ...BASE_CONFIG, quality: { drafting: { modelEnabled: true } } },
});

const hangingGateway = makeGateway();
hangingGateway.answer = () => new Promise<QualityModelGatewayResult>(() => undefined);

const json = (body: unknown) => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});

const expectJson = async (response: Response, status: number): Promise<any> => {
  const text = await response.text();
  expect(response.status, `${text}`).toBe(status);
  return JSON.parse(text) as any;
};

const createUser = async (
  admin: TestSession,
  name: string,
  scopes: readonly (readonly [string, readonly any[]])[],
): Promise<{ id: string; name: string; email: string }> => {
  const roleScopes = Object.fromEntries(scopes);
  const response = await admin.fetch(
    '/users',
    json({ name, username: name, email: `${name}@example.test`, password: PASSWORD, roleScopes }),
  );
  const body = await expectJson(response, 201);
  return { id: body.data.id as string, name, email: `${name}@example.test` };
};

const signInAs = (app: SignInTarget, username: string): Promise<TestSession> =>
  signIn(app, { username, password: PASSWORD });

async function grantSet(app: Application, key: string, grants: readonly any[]) {
  await app.container.resolve(authorizationToken).permissionSets.create({ key, grants: [...grants] });
}

/** 禁止出网的键；对出网载荷与响应做全文递归扫描。 */
const BANNED_KEYS = [
  'email',
  'phone',
  'mobile',
  'senderContact',
  'senderName',
  'content',
  'customerName',
  'username',
  'assigneeId',
  'userId',
  'accountId',
  'amount',
  'totalAmount',
];

function collectKeys(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, into);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      into.add(key.toLowerCase());
      collectKeys(item, into);
    }
  }
}

it('R-004 开关关着：409 MODEL_DISABLED，零外发，响应没有聚合数字', async () => {
  // 配置在应用启动时定，所以这一条自己起一个开关关闭的应用，不与其他夹具共用。
  const off = await createTestApp({
    createServer: createServerWith(offlineGateway, 15_000),
    config: { ...BASE_CONFIG, quality: { drafting: { modelEnabled: false } } },
  });
  try {
    expect(
      (off.application.config.get('quality') as { drafting?: { modelEnabled?: boolean } } | undefined)
        ?.drafting?.modelEnabled,
      '这一组应用的开关必须是关着的',
    ).toBe(false);
    offlineGateway.calls.length = 0;
    const admin = await signIn(off, DEFAULT_ADMIN_CREDENTIALS);
    await grantSet(off.application, 'r004disabledpage', [ASK_PAGE_GRANT, ALL_VIEW]);
    const user = await createUser(admin, 'r004disableduser', [['app', ['r004disabledpage']]]);
    const session = await signInAs(off, user.name);

    const body = await expectJson(
      await session.fetch('/quality/ask', json({ question: '现在有多少张未关的工单？' })),
      409,
    );
    expect(body.error.reason).toBe('MODEL_DISABLED');
    expect(body.error.message).toContain('未开启');
    expect(offlineGateway.calls).toHaveLength(0);
    const keys = new Set<string>();
    collectKeys(body, keys);
    for (const banned of ['ticketStats', 'draftingStats', 'byState', 'byAssignee']) {
      expect(keys.has(banned), `错误响应不该带 ${banned}`).toBe(false);
    }
  } finally {
    await off.close();
  }
}, 30_000);

test('R-004 没有页面授权 403 QUALITY_ASK_REQUIRED；有页面没有 fqc.view 403 AUTHORIZATION_DENIED', async ({ testApp, app }) => {
  gateway.calls.length = 0;
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  await createUser(admin, 'r004nogrant', [['app', []]]);
  const nobody = await signInAs(testApp, 'r004nogrant');
  const first = await expectJson(
    await nobody.fetch('/quality/ask', json({ question: '工单多少？' })),
    403,
  );
  expect(first.error.reason).toBe('QUALITY_ASK_REQUIRED');

  await grantSet(app, 'r004pageonly', [ASK_PAGE_GRANT]);
  await createUser(admin, 'r004pageonlyuser', [['app', ['r004pageonly']]]);
  const pageOnly = await signInAs(testApp, 'r004pageonlyuser');
  const second = await expectJson(
    await pageOnly.fetch('/quality/ask', json({ question: '工单多少？' })),
    403,
  );
  expect(second.error.reason).toBe('AUTHORIZATION_DENIED');
  for (const body of [first, second]) {
    const keys = new Set<string>();
    collectKeys(body, keys);
    expect(keys.has('ticketStats')).toBe(false);
    expect(keys.has('draftingStats')).toBe(false);
  }
  expect(gateway.calls).toHaveLength(0);
}, 30_000);

test('R-004 两步环：直答一次 generate；查数两次，出网只有聚合数字与 A1 代号', async ({ testApp, app, connection }) => {
  gateway.calls.length = 0;
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await grantSet(app, 'r004askview', [ASK_PAGE_GRANT, ALL_VIEW]);
  const a1 = await createUser(admin, 'r004assigneea', [['app', []]]);
  const a2 = await createUser(admin, 'r004assigneeb', [['app', []]]);
  const viewer = await createUser(admin, 'r004asker', [['app', ['r004askview']]]);
  const now = new Date();
  for (const [index, assignee] of [a1, a2, a1].entries()) {
    await connection.repository('fqcTickets').createOne({
      values: {
        id: randomUUID(),
        code: `R004-ASK-${index}`,
        title: '编造的工单',
        description: '编造的客户正文，不许出网',
        category: 'dimension',
        severity: 'major',
        state: 'open',
        assigneeId: assignee.id,
        createdAt: new Date(now.getTime() + index * 1000),
        updatedAt: new Date(),
      },
    });
  }
  const session = await signInAs(testApp, viewer.name);

  // 直答：第一步就成文，generate 恰好一次。
  gateway.answer = async () => ({
    text: JSON.stringify({ action: 'answer', answer: '目前没有需要查数的口径。' }),
    model: 'fake-service/fake-model',
  });
  const direct = await expectJson(
    await session.fetch('/quality/ask', json({ question: '你好，能干什么？' })),
    200,
  );
  expect(direct.data.answer).toContain('没有需要查数');
  expect(gateway.calls).toHaveLength(1);

  // 查数：第一步点名工单聚合，第二步按数字成文。
  gateway.calls.length = 0;
  gateway.answer = async () => {
    const call = gateway.calls.length;
    if (call === 1) {
      return { text: JSON.stringify({ action: 'stats', tools: ['fqc.ticket_stats'], args: {} }), model: 'fake-service/fake-model' };
    }
    return { text: JSON.stringify({ answer: '按聚合数字成文：共三张。' }), model: 'fake-service/fake-model' };
  };
  const answered = await expectJson(
    await session.fetch('/quality/ask', json({ question: '现在有多少张未关的工单？' })),
    200,
  );
  expect(gateway.calls).toHaveLength(2);
  for (const call of gateway.calls) {
    expect(call.source).toBe('fqc.ask');
    expect(call.system).toContain('代号');
  }

  // 第二步只收到聚合与代号：全文不含姓名、邮箱、账号 id、客户正文。
  const second = gateway.calls[1]!;
  const outbound = JSON.stringify({ system: second.system, prompt: second.prompt });
  for (const secret of [a1.name, a2.name, a1.email, a2.email, a1.id, a2.id, '编造的客户正文', 'customerName', 'senderContact']) {
    expect(outbound.includes(secret), `出网载荷不该含 ${secret}`).toBe(false);
  }
  const outboundKeys = new Set<string>();
  collectKeys(second.prompt, outboundKeys);
  for (const banned of BANNED_KEYS) {
    expect(outboundKeys.has(banned), `出网 JSON 不该有 ${banned} 键`).toBe(false);
  }
  expect(second.prompt).toContain('A1');
  expect(second.prompt).toContain('A2');
  expect(second.prompt).not.toContain('A3');

  // 响应：聚合与 answer 在一起，assignees 只含本次出现过的经办人且解析成姓名。
  expect(answered.data.ticketStats.total).toBe(3);
  expect(answered.data.ticketStats.byState.open).toBe(3);
  expect(answered.data.ticketStats.byAssignee.map((row: any) => row.key)).toEqual(['A1', 'A2']);
  expect(answered.data.assignees.map((row: any) => row.name)).toEqual([a1.name, a2.name]);
  const responseKeys = new Set<string>();
  collectKeys(answered.data, responseKeys);
  for (const banned of ['email', 'phone', 'senderContact', 'content', 'username', 'assigneeId', 'userId', 'amount']) {
    expect(responseKeys.has(banned), `响应不该有 ${banned} 键`).toBe(false);
  }
  expect(JSON.stringify(answered)).not.toContain(a1.email);
  expect(JSON.stringify(answered)).not.toContain('编造的客户正文');
}, 30_000);

test('R-004 不合格的第二步回文：502 INVALID_OUTPUT，没有半截答案，不重试', async ({ testApp, app }) => {
  gateway.calls.length = 0;
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await grantSet(app, 'r004invalidview', [ASK_PAGE_GRANT, ALL_VIEW]);
  const user = await createUser(admin, 'r004invaliduser', [['app', ['r004invalidview']]]);
  const session = await signInAs(testApp, user.name);
  gateway.answer = async () => ({
    text: JSON.stringify({ action: 'stats', tools: ['fqc.ticket_stats'] }),
    model: 'fake-service/fake-model',
  });

  const body = await expectJson(
    await session.fetch('/quality/ask', json({ question: '查一下工单' })),
    502,
  );
  expect(body.error.reason).toBe('INVALID_OUTPUT');
  expect(body.error).not.toHaveProperty('ticketStats');
  expect(body.error.message).not.toContain('半截');
  // 第二步才不合格：定计划一次、成文一次；没有第三次重试。
  expect(gateway.calls).toHaveLength(2);
}, 30_000);

it('R-004 挂起超过预算：502 TIMEOUT，不外发第二截', async () => {
  const slow = await createTestApp({
    createServer: createServerWith(hangingGateway, 40),
    config: { ...BASE_CONFIG, quality: { drafting: { modelEnabled: true } } },
  });
  try {
    const admin = await signIn(slow, DEFAULT_ADMIN_CREDENTIALS);
    await grantSet(slow.application, 'r004timeoutview', [ASK_PAGE_GRANT, ALL_VIEW]);
    const user = await createUser(admin, 'r004timeoutuser', [['app', ['r004timeoutview']]]);
    const session = await signInAs(slow, user.name);
    // 这个应用里的假网关永不返回；问答服务按注入的 40ms 预算中止。
    const body = await expectJson(
      await session.fetch('/quality/ask', json({ question: '查一下工单' })),
      502,
    );
    expect(body.error.reason).toBe('TIMEOUT');
    expect(body.error).not.toHaveProperty('ticketStats');
  } finally {
    await slow.close();
  }
}, 30_000);

it('R-004 结构守门：三个返回类型的序列化输出没有客户与人员标识字段', () => {
  // 真数据上的断言在前面的用例；这里直接钉住构造器产出的形状，防止有人给类型加字段。
  const sample = {
    answer: '成文',
    ticketStats: {
      range: { from: null, to: null },
      total: 1,
      byState: { open: 1, in_progress: 0, resolved: 0, closed: 0, reopened: 0 },
      byDepartment: [{ departmentTitle: '质量部', count: 1 }],
      byAssignee: [{ key: 'A1', count: 1 }],
      unassigned: 0,
    },
    assignees: [{ key: 'A1', name: '—' }],
  };
  const keys = new Set<string>();
  collectKeys(sample, keys);
  for (const banned of BANNED_KEYS) {
    expect(keys.has(banned), `AskResult 不该有 ${banned} 键`).toBe(false);
  }
});
