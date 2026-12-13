// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import { jsonOf, unique, write, type Row } from '../helpers/orders.js';

/**
 * R-128 的服务端面：界面只调用框架已有的
 * `POST /api/users/:userId/resetPassword`，这里钉住三件事：
 *
 * - 没有 `reset-password` 授权的账号直接发请求时服务端拒绝（403），口令不变；
 * - 有授权的管理员重置后旧口令登不进、新口令能登，该用户原来的会话失效；
 * - 操作记录新增一行，只有路径参数，不含口令明文。
 *
 * 全部在真 Postgres 上跑。
 */
const OLD_PASSWORD = 'R128-old-password-123';
const NEW_PASSWORD = 'R128-new-password-456';

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

async function createUser(
  admin: TestSession,
  prefix: string,
  extra: Row = {},
): Promise<{ id: string; username: string }> {
  const name = unique(prefix);
  const username = name.toLowerCase();
  const response = await admin.fetch(
    '/users',
    write({
      name,
      username,
      email: `${username}@example.test`,
      password: OLD_PASSWORD,
      ...extra,
    }),
  );
  const body = await jsonOf(response);
  expect(
    response.status,
    `建用户失败：${response.status} ${JSON.stringify(body)}`,
  ).toBe(201);
  const id = String((body.data as Row | undefined)?.id ?? '');
  expect(id, '建用户要有 id').not.toBe('');
  return { id, username };
}

async function preferencesStatus(session: TestSession): Promise<number> {
  return (await session.fetch('/users/me/preferences', { method: 'GET' }))
    .status;
}

test('没有 reset-password 授权的账号直接发请求得到 403，目标口令不变', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const roleKey = `r128role${unique('').replaceAll('-', '').toLowerCase()}`;
  const role = await admin.fetch(
    '/authorization/permissionSets',
    write({
      key: roleKey,
      title: 'R-128 restricted user manager',
      grants: [
        {
          resource: { type: 'user', id: '*' },
          actions: [{ action: 'read' }, { action: 'disable' }],
        },
      ],
    }),
  );
  expect(
    role.status,
    `建角色失败：${role.status} ${await role.clone().text()}`,
  ).toBe(201);
  const manager = await createUser(admin, 'R128MGR', {
    roleScopes: { app: [roleKey] },
  });
  const managerSession = await signIn(testApp, {
    username: manager.username,
    password: OLD_PASSWORD,
  });
  const target = await createUser(admin, 'R128TARGET');
  const denied = await managerSession.fetch(
    `/users/${target.id}/resetPassword`,
    write({ password: NEW_PASSWORD }),
  );
  expect(denied.status, '没有 reset-password 授权').toBe(403);
  await expect(
    signIn(testApp, {
      username: target.username,
      password: OLD_PASSWORD,
    }),
    '被拒的请求没有改掉旧口令',
  ).resolves.toBeDefined();
});

test('管理员重置后旧口令登不进、新口令能登，原会话下线', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const target = await createUser(admin, 'R128RESET');
  const victim = await signIn(testApp, {
    username: target.username,
    password: OLD_PASSWORD,
  });
  expect(await preferencesStatus(victim), '重置前会话可用').toBe(200);
  const reset = await admin.fetch(
    `/users/${target.id}/resetPassword`,
    write({ password: NEW_PASSWORD }),
  );
  expect(
    reset.status,
    `重置失败：${reset.status} ${await reset.clone().text()}`,
  ).toBe(204);
  expect(await reset.text(), '204 没有响应体').toBe('');
  expect(await preferencesStatus(victim), '重置时吊销该用户的会话').toBe(401);
  await expect(
    signIn(testApp, { username: target.username, password: OLD_PASSWORD }),
    '旧口令登不进',
  ).rejects.toThrow(/401/u);
  const fresh = await signIn(testApp, {
    username: target.username,
    password: NEW_PASSWORD,
  });
  expect(await preferencesStatus(fresh), '新口令能登').toBe(200);
});

test('操作记录新增一行，只有路径参数，不含口令明文', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const target = await createUser(admin, 'R128LOG');
  const before = (
    await connection.query.selectFrom('operationLogs').selectAll().execute()
  ).length;
  const reset = await admin.fetch(
    `/users/${target.id}/resetPassword`,
    write({ password: NEW_PASSWORD }),
  );
  expect(reset.status).toBe(204);
  const rows = (await connection.query
    .selectFrom('operationLogs')
    .selectAll()
    .execute()) as unknown as Row[];
  expect(rows.length, '重置后恰好多一行').toBe(before + 1);
  const row = rows.find(
    (entry) =>
      entry.action === 'resetPassword' &&
      entry.docType === 'users' &&
      String(entry.docId ?? '') === target.id,
  );
  expect(
    row,
    `找不到 users/resetPassword/${target.id} 的那行；实际：${JSON.stringify(
      rows.map((entry) => ({
        docType: entry.docType,
        action: entry.action,
        docId: entry.docId,
      })),
    )}`,
  ).toBeDefined();
  expect(row!.changeSummary, '兜底行没有变更明细').toBeNull();
  expect(row!.reason, '兜底行没有原因').toBeNull();
  const serialized = JSON.stringify(row);
  expect(serialized).not.toContain(NEW_PASSWORD);
  expect(serialized).not.toContain(OLD_PASSWORD);
});
