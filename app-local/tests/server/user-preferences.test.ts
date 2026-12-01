// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { jsonOf, unique, write, type Row } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-086 第三批复刻（RS-HOM-009）：客户端实际使用的偏好键走真实 `/users/me/preferences`。
 * A 写 A 读、B 读不到、B 写不影响 A、A 删键 B 不受影响；键名不合规与值超过 4096 字节
 * 由服务端拒绝，证明客户端用的键与上限都对得上。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const KEY = 'dashboard.ignored-reminders';
const OLD_KEY = 'dashboard.ignoredReminders';
const PASSWORD = 'R086-pref-test-123!';
const ORIGIN = 'http://localhost';

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
): Promise<TestSession> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: ['staff'] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

const preferencesOf = async (session: TestSession): Promise<Row> => {
  const response = await session.fetch('/users/me/preferences', {
    method: 'GET',
  });
  expect(response.status).toBe(200);
  return (await jsonOf(response)).data as Row;
};

test('RS-HOM-009：真实偏好接口按账号隔离，A 写 A 读、B 写不串、A 删不影响 B', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const a = await makeUser(admin, testApp, 'r086prefa');
  const b = await makeUser(admin, testApp, 'r086prefb');

  const aValue = ['delivery:sales:order-a'];
  const putA = await a.fetch(
    `/users/me/preferences/${KEY}`,
    write({ value: aValue }, 'PUT'),
  );
  expect(putA.status, `A 写偏好失败：${await putA.clone().text()}`).toBe(200);
  expect((await jsonOf(putA)).data).toMatchObject({ value: aValue });
  expect(await preferencesOf(a)).toMatchObject({ [KEY]: aValue });
  // B 读不到 A 的键。
  expect(await preferencesOf(b)).not.toHaveProperty(KEY);

  const bValue = ['delivery:sales:order-b'];
  const putB = await b.fetch(
    `/users/me/preferences/${KEY}`,
    write({ value: bValue }, 'PUT'),
  );
  expect(putB.status).toBe(200);
  expect(await preferencesOf(a), 'B 写不影响 A').toMatchObject({ [KEY]: aValue });
  expect(await preferencesOf(b)).toMatchObject({ [KEY]: bValue });

  const removed = await a.fetch(`/users/me/preferences/${KEY}`, {
    method: 'DELETE',
    headers: { origin: ORIGIN },
  });
  expect(removed.status).toBe(204);
  expect(await preferencesOf(a)).not.toHaveProperty(KEY);
  expect(await preferencesOf(b), 'A 删键不影响 B').toMatchObject({ [KEY]: bValue });
}, 30_000);

test('RS-HOM-009：大驼峰键被服务端拒绝，值超过 4096 字节也拒绝', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  const badKey = await admin.fetch(
    `/users/me/preferences/${OLD_KEY}`,
    write({ value: [] }, 'PUT'),
  );
  expect(badKey.status).toBe(400);
  expect((await jsonOf(badKey)).error?.reason).toBe('INVALID_PREFERENCE_KEY');

  const oversized = Array.from(
    { length: 100 },
    (_, index) => `delivery:sales:${String(index).padStart(64, 'x')}`,
  );
  const badValue = await admin.fetch(
    `/users/me/preferences/${KEY}`,
    write({ value: oversized }, 'PUT'),
  );
  expect(badValue.status).toBe(400);
  expect((await jsonOf(badValue)).error?.reason).toBe('INVALID_PREFERENCE_VALUE');
}, 30_000);
