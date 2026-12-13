// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R019-07 授权与暴露面：模板读取只给持 items.view 的业务角色（能打印的人）；
 * 维护沿用 bizDict.manage（默认只有 root）；财务没有 items.view，既读不到模板
 * 也打不了物料。数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const TIMEOUT = 30_000;
const PASSWORD = 'R01907-authz-test-123!';
const unique = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const write = (body: unknown = {}, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });
interface Row { [key: string]: unknown; error?: { reason?: string } }
const jsonOf = async (response: Response): Promise<Row> => (await response.json()) as Row;

async function makeUser(
  admin: TestSession,
  app: Parameters<typeof signIn>[0],
  role: string,
): Promise<TestSession> {
  const username = unique(`r01907${role}`);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(app, { username, password: PASSWORD });
}

test('持 items.view 的业务角色能读模板但不能维护；财务读不到模板', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const created = await admin.fetch('/label-templates', write({
    name: unique('授权'),
    widthMm: 80,
    heightMm: 40,
    fields: ['itemCode'],
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);

  const sales = await makeUser(admin, testApp, 'sales');
  const purchase = await makeUser(admin, testApp, 'purchase');
  // 仓管与车间也持 items.view（202611280043），能打印的人就能读模板。
  const warehouse = await makeUser(admin, testApp, 'warehouse');
  const finance = await makeUser(admin, testApp, 'finance');

  for (const session of [sales, purchase, warehouse]) {
    const list = await session.fetch('/label-templates', get());
    expect(list.status, `打印角色读模板：${await list.clone().text()}`).toBe(200);
    expect(((await jsonOf(list)).items as Row[]).length).toBeGreaterThan(0);
    const writeAttempt = await session.fetch('/label-templates', write({
      name: unique('越权'),
      widthMm: 80,
      heightMm: 40,
      fields: ['itemCode'],
    }));
    expect(writeAttempt.status).toBe(403);
  }

  const deleteAttempt = await sales.fetch(
    `/label-templates/${encodeURIComponent(id)}`,
    { method: 'DELETE', headers: { origin: ORIGIN } },
  );
  expect(deleteAttempt.status).toBe(403);

  const denied = await finance.fetch('/label-templates', get());
  expect(denied.status, '财务没有 items.view，也没有 labelTemplates.view').toBe(403);
}, TIMEOUT);

test('没有 items.view 的人取不到物料（打印入口的取数前提）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const sales = await makeUser(admin, testApp, 'sales');
  const finance = await makeUser(admin, testApp, 'finance');

  const viewer = await sales.fetch(`/items/${encodeURIComponent(itemId)}`, get());
  expect(viewer.status, `销售取物料：${await viewer.clone().text()}`).toBe(200);

  const denied = await finance.fetch(`/items/${encodeURIComponent(itemId)}`, get());
  expect(denied.status).toBe(403);
}, TIMEOUT);
