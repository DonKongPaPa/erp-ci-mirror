// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { TestApp } from '@nocobase/app-testing/server';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { ORIGIN, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 每个登录用户自己改口令：复用框架（Better Auth）已有的
 * `POST /api/auth/change-password`，不新增服务端端点。
 *
 * 这里钉住接入层的事实：
 * - 未登录 / 当前口令错误被拒；
 * - 新口令短于 8 或长于 128 被拒（框架的 400 错误码，不是 422：设计写的是通用期望，
 *   但「优先用框架既有错误码」优先，见合并请求正文）；
 * - 成功后旧口令登不进、新口令能登；
 * - `revokeOtherSessions: true` 让其它会话失效，当前浏览器拿到新会话；
 * - 响应不回口令。
 *
 * 全部在真 Postgres 上跑。
 */

const OLD_PASSWORD = 'Old-password-123';
const NEW_PASSWORD = 'New-password-456';

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: ORIGIN },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const apiUrl = (testApp: TestApp, path: string): string =>
  `${ORIGIN}${testApp.publicBasePath.replace(/\/$/u, '')}/api${path}`;

const cookieOf = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((header) => header.split(';')[0])
    .join('; ');

const createUser = async (
  testApp: TestApp,
  prefix: string,
): Promise<TestSession> => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const username = unique(prefix);
  const created = await admin.fetch(
    '/users',
    write({
      name: username,
      username,
      email: `${username.toLowerCase()}@example.test`,
      password: OLD_PASSWORD,
    }),
  );
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(
    201,
  );
  return await signIn(testApp, { username, password: OLD_PASSWORD });
};

const changePassword = async (
  session: TestSession,
  body: { currentPassword: string; newPassword: string },
): Promise<Response> =>
  await session.fetch('/auth/change-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    // The page always asks the framework to end the account's other sessions.
    body: JSON.stringify({ ...body, revokeOtherSessions: true }),
  });

const sessionOf = async (
  testApp: TestApp,
  cookie: string,
): Promise<unknown> => {
  const response = await testApp.fetch(
    new Request(apiUrl(testApp, '/auth/get-session'), {
      headers: { cookie, origin: ORIGIN },
    }),
  );
  expect(response.status).toBe(200);
  return await response.json();
};

test('当前口令错误被拒，旧口令仍然有效', async ({ testApp }) => {
  const user = await createUser(testApp, 'rchgpwdbad');

  const response = await changePassword(user, {
    currentPassword: 'not-the-password',
    newPassword: NEW_PASSWORD,
  });
  expect(response.status).toBe(400);
  expect((await jsonOf(response)).code).toBe('INVALID_PASSWORD');

  // 被拒的提交没有改掉口令。
  const still = await signIn(testApp, {
    username: user.user.username as string,
    password: OLD_PASSWORD,
  });
  expect(still.user.id).toBe(user.user.id);
});

test('新口令短于 8 或长于 128 被拒，旧口令仍然有效', async ({ testApp }) => {
  const user = await createUser(testApp, 'rchgpwdlen');

  const short = await changePassword(user, {
    currentPassword: OLD_PASSWORD,
    newPassword: 'short',
  });
  expect(short.status).toBe(400);
  expect((await jsonOf(short)).code).toBe('PASSWORD_TOO_SHORT');

  const long = await changePassword(user, {
    currentPassword: OLD_PASSWORD,
    newPassword: 'x'.repeat(129),
  });
  expect(long.status).toBe(400);
  expect((await jsonOf(long)).code).toBe('PASSWORD_TOO_LONG');

  const still = await signIn(testApp, {
    username: user.user.username as string,
    password: OLD_PASSWORD,
  });
  expect(still.user.id).toBe(user.user.id);
});

test('成功后旧口令登不进、新口令能登，响应不回口令', async ({ testApp }) => {
  const user = await createUser(testApp, 'rchgpwdsucc');

  const response = await changePassword(user, {
    currentPassword: OLD_PASSWORD,
    newPassword: NEW_PASSWORD,
  });
  expect(response.status).toBe(200);
  const body = await jsonOf(response);
  expect(body.user).toMatchObject({ id: user.user.id });
  const serialized = JSON.stringify(body);
  expect(serialized).not.toContain(NEW_PASSWORD);
  expect(serialized).not.toContain(OLD_PASSWORD);
  expect(body).not.toHaveProperty('password');
  expect(body).not.toHaveProperty('newPassword');
  expect(body).not.toHaveProperty('currentPassword');

  await expect(
    signIn(testApp, {
      username: user.user.username as string,
      password: OLD_PASSWORD,
    }),
  ).rejects.toThrow(/401/u);

  const fresh = await signIn(testApp, {
    username: user.user.username as string,
    password: NEW_PASSWORD,
  });
  expect(fresh.user.id).toBe(user.user.id);
});

test('其它会话失效，当前浏览器拿到的新会话仍有效', async ({ testApp }) => {
  const browserA = await createUser(testApp, 'rchgpwdsess');
  const username = browserA.user.username as string;
  // 同一账号的第二个浏览器。
  const browserB = await signIn(testApp, { username, password: OLD_PASSWORD });

  const response = await changePassword(browserA, {
    currentPassword: OLD_PASSWORD,
    newPassword: NEW_PASSWORD,
  });
  expect(response.status).toBe(200);
  const rotated = cookieOf(response);
  expect(rotated).not.toBe('');

  // 另一个浏览器与旧会话都失效。
  expect(await sessionOf(testApp, browserB.cookie)).toBeNull();
  expect(await sessionOf(testApp, browserA.cookie)).toBeNull();

  // 当前浏览器用响应换发的新会话继续有效。
  expect(await sessionOf(testApp, rotated)).toMatchObject({
    user: { id: browserA.user.id },
  });
});

test('未登录调用被拒', async ({ testApp }) => {
  const response = await testApp.fetch(
    new Request(apiUrl(testApp, '/auth/change-password'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        currentPassword: OLD_PASSWORD,
        newPassword: NEW_PASSWORD,
      }),
    }),
  );
  expect(response.status).toBe(401);
  expect((await jsonOf(response)).code).toBe('UNAUTHORIZED');
});
