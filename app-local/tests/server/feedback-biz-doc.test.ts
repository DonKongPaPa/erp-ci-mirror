// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { userAdministrationServiceToken } from '@nocobase/app-plugin-authentication';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { scopedApiKeysToken } from '@nocobase/app-plugin-api-keys/server';
import type { Application } from '@nocobase/app-server/application';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { WRITE_ENDPOINT_REGISTRY } from '../../server/operation-log-registry.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-026 第二片（R026-02）：反馈单的业务单据类型与业务单号。
 *
 * 真 HTTP + 真 Postgres：新建与修改两条路径的校验、回读、搜索、清空与操作记录
 * 白名单都走端点；分页与列表照样读同一个库。
 */
vi.setConfig({ testTimeout: 90_000 });

const PASSWORD = 'R026-bizdoc-test-123!';
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

interface ApiErrorBody {
  error: { status: string; reason: string; domain: string; message: string };
}

interface FeedbackBody {
  data: Record<string, unknown> & {
    id: string;
    bizDocType?: string | null;
    bizDocNo?: string | null;
  };
}

interface ChangeEntry {
  field: string;
  before?: unknown;
  after?: unknown;
  changed?: true;
}

const jsonHeaders = (key?: string) => ({
  'content-type': 'application/json',
  origin: 'http://localhost',
  ...(key === undefined ? {} : { 'Idempotency-Key': key }),
});
const operationKey = () => `${Date.now()}.${randomUUID()}`;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);

const expectJson = async (response: Response, status: number): Promise<unknown> => {
  const text = await response.text();
  expect(response.status, `响应：${text}`).toBe(status);
  return JSON.parse(text) as unknown;
};

const expectError = async (
  response: Response,
  status: number,
  reason: string,
): Promise<void> => {
  const body = (await expectJson(response, status)) as ApiErrorBody;
  expect(body.error.reason, `原因码应为 ${reason}`).toBe(reason);
};

const createUser = async (
  admin: TestSession,
  name: string,
  roleScopes: Record<string, string[]>,
): Promise<{ id: string }> => {
  const response = await admin.fetch('/users', {
    method: 'POST',
    headers: jsonHeaders(operationKey()),
    body: JSON.stringify({
      name,
      username: name.replace(/-/gu, ''),
      email: `${name.replace(/-/gu, '')}@example.test`,
      password: PASSWORD,
      roleScopes,
    }),
  });
  const text = await response.text();
  expect(response.status, `建用户失败：${text}`).toBe(201);
  return (JSON.parse(text) as { data: { id: string } }).data;
};

const signInAs = (app: Parameters<typeof signIn>[0], name: string) =>
  signIn(app, { username: name.replace(/-/gu, ''), password: PASSWORD });

const postFeedback = (
  session: TestSession,
  body: Record<string, unknown>,
  key = operationKey(),
) =>
  session.fetch('/quality/feedbacks', {
    method: 'POST',
    headers: jsonHeaders(key),
    body: JSON.stringify(body),
  });

const getList = (session: TestSession, query = '') =>
  session.fetch(`/quality/feedbacks${query}`, { headers: jsonHeaders() });

const getOne = (session: TestSession, id: string) =>
  session.fetch(`/quality/feedbacks/${id}`, { headers: jsonHeaders() });

const getMineOne = (session: TestSession, id: string) =>
  session.fetch(`/quality/feedbacks/mine/${id}`, { headers: jsonHeaders() });

const patchOne = (session: TestSession, id: string, body: Record<string, unknown>) =>
  session.fetch(`/quality/feedbacks/${id}`, {
    method: 'PATCH',
    headers: jsonHeaders(),
    body: JSON.stringify(body),
  });

const messageOf = async (
  connection: DatabaseConnection,
  id: string,
): Promise<Record<string, unknown> | undefined> =>
  connection.repository('fqcMessages').findOne({ filter: { id } }) as Promise<
    Record<string, unknown> | undefined
  >;

const logsOf = async (
  connection: DatabaseConnection,
  docId: string,
  action: string,
): Promise<Record<string, unknown>[]> => {
  const rows = (await connection.query
    .selectFrom('operationLogs')
    .selectAll()
    .where('docId', '=', docId)
    .where('action', '=', action)
    .execute()) as unknown as Record<string, unknown>[];
  return rows;
};

const changedOf = (row: Record<string, unknown>): ChangeEntry[] => {
  const raw = row.changeSummary;
  const parsed = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
  return ((parsed ?? { changed: [] }) as { changed: ChangeEntry[] }).changed;
};

const createIntakeAccount = async (
  app: Application,
  name: string,
): Promise<{ id: string; secret: string }> => {
  const authz = app.container.resolve(authorizationToken);
  const key = `r026-biz-${name}`;
  await authz.permissionSets.create({
    key,
    grants: [
      {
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
      },
    ],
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

test('新建带类型与单号保存并回读；不填也能保存；列表、详情都带两列', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await createUser(admin, 'r026biz-create-staff', { app: ['staff'] });
  await createUser(admin, 'r026biz-create-manager', { app: ['quality_manager'] });
  const staff = await signInAs(testApp, 'r026biz-create-staff');
  const manager = await signInAs(testApp, 'r026biz-create-manager');

  const content = `带单号的反馈 ${marker()}`;
  const created = (await expectJson(
    await postFeedback(staff, {
      channel: 'web',
      content,
      bizDocType: 'sales_order',
      bizDocNo: '  SO-2026-0001  ',
    }),
    201,
  )) as FeedbackBody;
  expect(created.data).toMatchObject({
    bizDocType: 'sales_order',
    bizDocNo: 'SO-2026-0001',
  });
  const id = created.data.id;
  expect(await messageOf(connection, id)).toMatchObject({
    bizDocType: 'sales_order',
    bizDocNo: 'SO-2026-0001',
  });

  const detail = (await expectJson(await getOne(manager, id), 200)) as FeedbackBody;
  expect(detail.data).toMatchObject({
    bizDocType: 'sales_order',
    bizDocNo: 'SO-2026-0001',
  });
  const mine = (await expectJson(await getMineOne(staff, id), 200)) as FeedbackBody;
  expect(mine.data).toMatchObject({
    bizDocType: 'sales_order',
    bizDocNo: 'SO-2026-0001',
  });
  const list = (await expectJson(await getList(manager, '?pageSize=100'), 200)) as {
    data: FeedbackBody['data'][];
  };
  expect(list.data.find((row) => row.id === id)).toMatchObject({
    bizDocType: 'sales_order',
    bizDocNo: 'SO-2026-0001',
  });

  // 两个字段都不填也能保存，响应与库里都是 null。
  const empty = (await expectJson(
    await postFeedback(staff, { channel: 'web', content: `不填单号 ${marker()}` }),
    201,
  )) as FeedbackBody;
  expect(empty.data).toMatchObject({ bizDocType: null, bizDocNo: null });
  expect(await messageOf(connection, empty.data.id)).toMatchObject({
    bizDocType: null,
    bizDocNo: null,
  });

  // 只填一个也可以：类型单选、单号单填都是选填。
  const typeOnly = (await expectJson(
    await postFeedback(staff, {
      channel: 'web',
      content: `只填类型 ${marker()}`,
      bizDocType: 'other',
    }),
    201,
  )) as FeedbackBody;
  expect(typeOnly.data).toMatchObject({ bizDocType: 'other', bizDocNo: null });
  const noOnly = (await expectJson(
    await postFeedback(staff, {
      channel: 'web',
      content: `只填单号 ${marker()}`,
      bizDocNo: 'NO-ONLY-1',
    }),
    201,
  )) as FeedbackBody;
  expect(noOnly.data).toMatchObject({ bizDocType: null, bizDocNo: 'NO-ONLY-1' });
});

test('类型传枚举外的值被拒：新建与修改两条路径都挡住，库里不变', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await createUser(admin, 'r026biz-enum-staff', { app: ['staff'] });
  await createUser(admin, 'r026biz-enum-manager', { app: ['quality_manager'] });
  const staff = await signInAs(testApp, 'r026biz-enum-staff');
  const manager = await signInAs(testApp, 'r026biz-enum-manager');

  const rejectedContent = `枚举外的新建 ${marker()}`;
  await expectError(
    await postFeedback(staff, {
      channel: 'web',
      content: rejectedContent,
      bizDocType: 'quotation',
      bizDocNo: 'QUO-1',
    }),
    400,
    'INVALID_INPUT',
  );
  expect(
    await connection.repository('fqcMessages').count({ filter: { content: rejectedContent } }),
  ).toBe(0);

  const created = (await expectJson(
    await postFeedback(staff, {
      channel: 'web',
      content: `合法的类型 ${marker()}`,
      bizDocType: 'sales_order',
      bizDocNo: 'SO-ENUM-1',
    }),
    201,
  )) as FeedbackBody;
  await expectError(
    await patchOne(manager, created.data.id, { bizDocType: 'quotation' }),
    400,
    'INVALID_INPUT',
  );
  expect(await messageOf(connection, created.data.id)).toMatchObject({
    bizDocType: 'sales_order',
    bizDocNo: 'SO-ENUM-1',
  });
});

test('单号去首尾空格、长度不超过 64：新建与修改都校验', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await createUser(admin, 'r026biz-trim-staff', { app: ['staff'] });
  await createUser(admin, 'r026biz-trim-manager', { app: ['quality_manager'] });
  const staff = await signInAs(testApp, 'r026biz-trim-staff');
  const manager = await signInAs(testApp, 'r026biz-trim-manager');

  const tooLong = 'N'.repeat(65);
  await expectError(
    await postFeedback(staff, {
      channel: 'web',
      content: `超长单号 ${marker()}`,
      bizDocNo: tooLong,
    }),
    400,
    'INVALID_INPUT',
  );

  const boundary = 'B'.repeat(64);
  const created = (await expectJson(
    await postFeedback(staff, {
      channel: 'web',
      content: `边界单号 ${marker()}`,
      bizDocType: 'purchase_order',
      bizDocNo: `  ${boundary}  `,
    }),
    201,
  )) as FeedbackBody;
  expect(created.data.bizDocNo).toBe(boundary);

  await expectError(
    await patchOne(manager, created.data.id, { bizDocNo: tooLong }),
    400,
    'INVALID_INPUT',
  );
  expect((await messageOf(connection, created.data.id))?.bizDocNo).toBe(boundary);

  const updated = (await expectJson(
    await patchOne(manager, created.data.id, {
      bizDocType: 'receivable_recon',
      bizDocNo: '  RC-0009  ',
    }),
    200,
  )) as FeedbackBody;
  expect(updated.data).toMatchObject({
    bizDocType: 'receivable_recon',
    bizDocNo: 'RC-0009',
  });
});

test('修改能改能清空：清空传 null，库里与响应都回到空', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await createUser(admin, 'r026biz-edit-staff', { app: ['staff'] });
  await createUser(admin, 'r026biz-edit-manager', { app: ['quality_manager'] });
  const staff = await signInAs(testApp, 'r026biz-edit-staff');
  const manager = await signInAs(testApp, 'r026biz-edit-manager');

  const created = (await expectJson(
    await postFeedback(staff, {
      channel: 'web',
      content: `待修改 ${marker()}`,
      bizDocType: 'sales_order',
      bizDocNo: 'SO-EDIT-1',
    }),
    201,
  )) as FeedbackBody;
  const id = created.data.id;

  const changed = (await expectJson(
    await patchOne(manager, id, {
      bizDocType: 'sales_return',
      bizDocNo: 'SR-EDIT-2',
    }),
    200,
  )) as FeedbackBody;
  expect(changed.data).toMatchObject({
    bizDocType: 'sales_return',
    bizDocNo: 'SR-EDIT-2',
  });
  expect(await messageOf(connection, id)).toMatchObject({
    bizDocType: 'sales_return',
    bizDocNo: 'SR-EDIT-2',
  });

  // 只改类型不动单号。
  const typeOnly = (await expectJson(
    await patchOne(manager, id, { bizDocType: 'other' }),
    200,
  )) as FeedbackBody;
  expect(typeOnly.data).toMatchObject({
    bizDocType: 'other',
    bizDocNo: 'SR-EDIT-2',
  });

  const cleared = (await expectJson(
    await patchOne(manager, id, { bizDocType: null, bizDocNo: null }),
    200,
  )) as FeedbackBody;
  expect(cleared.data).toMatchObject({ bizDocType: null, bizDocNo: null });
  expect(await messageOf(connection, id)).toMatchObject({
    bizDocType: null,
    bizDocNo: null,
  });
});

test('列表按单号搜到：只匹配单号，不靠别的字段碰巧命中', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await createUser(admin, 'r026biz-search-staff', { app: ['staff'] });
  await createUser(admin, 'r026biz-search-manager', { app: ['quality_manager'] });
  const staff = await signInAs(testApp, 'r026biz-search-staff');
  const manager = await signInAs(testApp, 'r026biz-search-manager');
  const suffix = marker();
  const firstNo = `SO-SEARCH-${suffix}-A`;
  const secondNo = `PO-SEARCH-${suffix}-B`;

  const first = (await expectJson(
    await postFeedback(staff, {
      channel: 'web',
      content: `第一条 ${suffix}`,
      bizDocType: 'sales_order',
      bizDocNo: firstNo,
    }),
    201,
  )) as FeedbackBody;
  const second = (await expectJson(
    await postFeedback(staff, {
      channel: 'web',
      content: `第二条 ${suffix}`,
      bizDocType: 'purchase_order',
      bizDocNo: secondNo,
    }),
    201,
  )) as FeedbackBody;
  const known = [first.data.id, second.data.id];

  const search = async (q: string) =>
    ((
      (await expectJson(
        await getList(manager, `?q=${encodeURIComponent(q)}&pageSize=100`),
        200,
      )) as { data: FeedbackBody['data'][] }
    ).data
      .map((row) => row.id)
      .filter((id) => known.includes(id))
      .sort());

  expect(await search(firstNo), '按第一条的单号只回第一条').toEqual([first.data.id]);
  expect(await search(secondNo), '按第二条的单号只回第二条').toEqual([second.data.id]);
  expect(await search(`SEARCH-${suffix}`), '按共同片段回两条').toEqual(
    [...known].sort(),
  );
  const all = (await expectJson(
    await getList(manager, '?pageSize=100'),
    200,
  )) as { data: FeedbackBody['data'][] };
  expect(all.data.filter((row) => known.includes(row.id))).toHaveLength(2);
  // 对照：同一行里单号以外的字段不参与这次命中的解释。
  expect(await messageOf(connection, second.data.id)).toMatchObject({
    bizDocNo: secondNo,
  });
});

test('操作记录：新建与修改这两个字段都有前后值，白名单登记一致', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await createUser(admin, 'r026biz-log-staff', { app: ['staff'] });
  await createUser(admin, 'r026biz-log-manager', { app: ['quality_manager'] });
  const staff = await signInAs(testApp, 'r026biz-log-staff');
  const manager = await signInAs(testApp, 'r026biz-log-manager');

  const created = (await expectJson(
    await postFeedback(staff, {
      channel: 'proxy',
      customerName: `日志客户 ${marker()}`,
      content: `日志正文 ${marker()}`,
      bizDocType: 'sales_order',
      bizDocNo: 'SO-LOG-1',
    }),
    201,
  )) as FeedbackBody;
  const id = created.data.id;

  const submitRows = await logsOf(connection, id, 'submit');
  expect(submitRows).toHaveLength(1);
  const submitted = changedOf(submitRows[0]!);
  expect(submitted.find((entry) => entry.field === 'bizDocType')).toEqual({
    field: 'bizDocType',
    after: 'sales_order',
  });
  expect(submitted.find((entry) => entry.field === 'bizDocNo')).toEqual({
    field: 'bizDocNo',
    after: 'SO-LOG-1',
  });

  await expectJson(
    await patchOne(manager, id, {
      bizDocType: 'purchase_order',
      bizDocNo: 'PO-LOG-2',
    }),
    200,
  );
  const updateRows = await logsOf(connection, id, 'update');
  const updated = changedOf(updateRows[updateRows.length - 1]!);
  expect(updated.find((entry) => entry.field === 'bizDocType')).toEqual({
    field: 'bizDocType',
    before: 'sales_order',
    after: 'purchase_order',
  });
  expect(updated.find((entry) => entry.field === 'bizDocNo')).toEqual({
    field: 'bizDocNo',
    before: 'SO-LOG-1',
    after: 'PO-LOG-2',
  });

  await expectJson(
    await patchOne(manager, id, { bizDocType: null, bizDocNo: null }),
    200,
  );
  const clearedRows = await logsOf(connection, id, 'update');
  const cleared = changedOf(clearedRows[clearedRows.length - 1]!);
  expect(cleared.find((entry) => entry.field === 'bizDocType')).toEqual({
    field: 'bizDocType',
    before: 'purchase_order',
    after: null,
  });
  expect(cleared.find((entry) => entry.field === 'bizDocNo')).toEqual({
    field: 'bizDocNo',
    before: 'PO-LOG-2',
    after: null,
  });

  // 登记表里的白名单与运行时一致：三个端点都列了这两个字段。
  for (const [method, pathPattern] of [
    ['POST', '/api/quality/feedbacks'],
    ['PATCH', '/api/quality/feedbacks/:feedbackId'],
    ['POST', '/api/quality/intake'],
  ] as const) {
    const row = WRITE_ENDPOINT_REGISTRY.find(
      (entry) => entry.method === method && entry.pathPattern === pathPattern,
    );
    expect(row, `登记表缺少 ${method} ${pathPattern}`).toBeDefined();
    expect(row?.whitelist, `${method} ${pathPattern} 的白名单`).toEqual(
      expect.arrayContaining(['bizDocType', 'bizDocNo']),
    );
  }
});

test('机器投递也接收这两个可选字段，回读在 201 与库里一致', async ({
  app,
  testApp,
  connection,
}) => {
  const account = await createIntakeAccount(app, `biz-${marker()}`);
  const content = `投递带单号 ${marker()}`;
  const response = await testApp.request('/quality/intake', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost',
      'x-api-key': account.secret,
      'Idempotency-Key': operationKey(),
    },
    body: JSON.stringify({
      channel: 'wechat',
      content,
      bizDocType: 'sales_return',
      bizDocNo: '  SR-2026-07  ',
    }),
  });
  const body = (await expectJson(response, 201)) as {
    data: { message: FeedbackBody['data'] };
  };
  expect(body.data.message).toMatchObject({
    bizDocType: 'sales_return',
    bizDocNo: 'SR-2026-07',
  });
  expect(await messageOf(connection, body.data.message.id)).toMatchObject({
    bizDocType: 'sales_return',
    bizDocNo: 'SR-2026-07',
  });

  const bad = await testApp.request('/quality/intake', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost',
      'x-api-key': account.secret,
      'Idempotency-Key': operationKey(),
    },
    body: JSON.stringify({
      channel: 'wechat',
      content: `投递枚举外 ${marker()}`,
      bizDocType: 'quotation',
    }),
  });
  await expectError(bad, 400, 'INVALID_INPUT');
});
