// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-SET-019 的精度端点（真 Postgres）：默认数量/单价都是 3；调高成功、调低被 422
 * PRECISION_CANNOT_DECREASE 挡住；越界 400；先授权后读内容，staff 读写 403。
 * 数据一律编造，不碰任何 decimal 列。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'Precision-test-123!';
const TIMEOUT = 60_000;
const write = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });
const jsonOf = async (response: Response): Promise<any> => await response.json();

async function makeStaff(admin: TestSession, testApp: Parameters<typeof signIn>[0]) {
  const username = `precisionstaff${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  const created = await admin.fetch('/users', write({
    name: username, username, email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD, roleScopes: { app: ['staff'] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

test('RS-SET-019：默认 3/3；调高到 4 成功、调回 3 被 422 拒绝；越界 400；staff 403', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeStaff(admin, testApp);

  // 新环境没有行，读回代码默认。
  const initial = await admin.fetch('/settings/precision', get());
  expect(initial.status, `读取失败：${await initial.clone().text()}`).toBe(200);
  expect(await jsonOf(initial)).toEqual({ qty: 3, price: 3 });

  // 调高成功，且只改提交的那一项；单价保持 3。
  const raised = await admin.fetch('/settings/precision', write({ qty: 4 }, 'PATCH'));
  expect(raised.status, `调高失败：${await raised.clone().text()}`).toBe(200);
  expect(await jsonOf(raised)).toEqual({ qty: 4, price: 3 });
  expect(await jsonOf(await admin.fetch('/settings/precision', get()))).toEqual({ qty: 4, price: 3 });

  // 核心约束：调到高位数后不能降低。对照两组，避免断言真空。
  const loweredQty = await admin.fetch('/settings/precision', write({ qty: 3 }, 'PATCH'));
  expect(loweredQty.status).toBe(422);
  expect((await jsonOf(loweredQty)).error?.reason).toBe('PRECISION_CANNOT_DECREASE');
  expect(await jsonOf(await admin.fetch('/settings/precision', get()))).toEqual({ qty: 4, price: 3 });

  const raisedPrice = await admin.fetch('/settings/precision', write({ price: 5 }, 'PATCH'));
  expect(raisedPrice.status, `单价调高失败：${await raisedPrice.clone().text()}`).toBe(200);
  expect(await jsonOf(raisedPrice)).toEqual({ qty: 4, price: 5 });
  const loweredPrice = await admin.fetch('/settings/precision', write({ price: 4 }, 'PATCH'));
  expect(loweredPrice.status).toBe(422);
  expect((await jsonOf(loweredPrice)).error?.reason).toBe('PRECISION_CANNOT_DECREASE');
  expect(await jsonOf(await admin.fetch('/settings/precision', get()))).toEqual({ qty: 4, price: 5 });

  // 越界 400，且不改任何值；空 patch 也是 400。
  expect((await admin.fetch('/settings/precision', write({ qty: 7 }, 'PATCH'))).status).toBe(400);
  expect((await admin.fetch('/settings/precision', write({ qty: -1 }, 'PATCH'))).status).toBe(400);
  expect((await admin.fetch('/settings/precision', write({}, 'PATCH'))).status).toBe(400);
  expect(await jsonOf(await admin.fetch('/settings/precision', get()))).toEqual({ qty: 4, price: 5 });

  // 先授权后读内容：staff 读写都 403。
  expect((await staff.fetch('/settings/precision', get())).status).toBe(403);
  expect((await staff.fetch('/settings/precision', write({ qty: 6 }, 'PATCH'))).status).toBe(403);
  expect(await jsonOf(await admin.fetch('/settings/precision', get()))).toEqual({ qty: 4, price: 5 });
}, TIMEOUT);
