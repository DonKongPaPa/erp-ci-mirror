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
 * 复刻补齐 第 4 条：工作时间设置页的列表、建改与授权。
 * 只有 root 能写；production 只读；重复编码 409；不推导任何排班规则。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const PASSWORD = 'R023-worktime-123!';
const unique = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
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
const jsonOf = async (response: Response): Promise<Row> => await response.json() as Row;

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<TestSession> {
  const username = unique('r023wt');
  const created = await admin.fetch('/users', write({
    name: '编造的姓名', username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD, roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

test('R-023 复刻补齐：工作时间设置的读写授权、重复编码与操作记录', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const production = await makeUser(admin, testApp, 'production');
  const code = unique('WT');
  const before = await connection.query
    .selectFrom('operationLogs').select('id').execute();

  const denied = await production.fetch('/work-time-settings', write({
    code, workdays: '1-5', workTime: '08:00-17:00',
  }));
  expect(denied.status).toBe(403);
  expect(await jsonOf(denied)).not.toHaveProperty('items');
  expect((await production.fetch('/work-time-settings', get())).status).toBe(200);
  // 只读角色能列不能改：PATCH 同样在授权层就回 403，不看记录是否存在。
  const deniedPatch = await production.fetch(
    `/work-time-settings/${randomUUID()}`,
    write({ workTime: '09:00-18:00' }, 'PATCH'),
  );
  expect(deniedPatch.status).toBe(403);
  expect(await jsonOf(deniedPatch)).not.toHaveProperty('items');

  const created = await admin.fetch('/work-time-settings', write({
    code, workdays: '1-5', workTime: '08:00-17:00',
  }));
  expect(created.status, `建设置失败：${await created.clone().text()}`).toBe(201);
  const row = await jsonOf(created);
  expect(row).toMatchObject({ code, workdays: '1-5', workTime: '08:00-17:00', active: true });

  const duplicate = await admin.fetch('/work-time-settings', write({ code }));
  expect(duplicate.status).toBe(409);
  expect((await jsonOf(duplicate)).error?.reason).toBe('WORK_TIME_CODE_TAKEN');

  const patched = await admin.fetch(`/work-time-settings/${String(row.id)}`, write(
    { workTime: '09:00-18:00' }, 'PATCH',
  ));
  expect(patched.status).toBe(200);
  expect((await jsonOf(patched)).workTime).toBe('09:00-18:00');

  const after = await connection.query
    .selectFrom('operationLogs').select('docType').select('action').select('docId').execute();
  expect(after.length - before.length).toBe(2);
  const logged = after.filter((one) => one.docType === 'workTimeSetting');
  expect(logged.map((one) => one.action).sort()).toEqual(['create', 'update']);
  // 设计验收口径：每行 action 与 docId 都要对得上（同一条设置，建后改，docId 不变）。
  expect(logged.map((one) => one.docId)).toEqual([String(row.id), String(row.id)]);
});
