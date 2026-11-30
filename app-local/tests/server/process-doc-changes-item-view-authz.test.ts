// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createItem } from '../helpers/inventory.js';
import { get, jsonOf, unique, write, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 工艺文件近期变更页的窄读：R-067 设计写明「列表详情都要 processDocuments.view，
 * 此外都要物料 items.view」。种子 039 给了五个角色前者，却没给四个角色后者，
 * 于是页面上的物料下拉与变更列表一起 403。这里逐角色真请求两条端点。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const PASSWORD = 'ChangesItemView-123!';
const ROLES = ['craft', 'planning', 'quality_manager', 'quality_inspector'] as const;

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<{ session: TestSession; userId: string }> {
  const username = unique(`dv${role.slice(0, 2)}`);
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const session = await signIn(testApp, { username, password: PASSWORD });
  return { session, userId: String(session.user.id) };
}

test('近期变更页四个角色都能读物料选项与变更列表，回包不带价格', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  for (const role of ROLES) {
    const { session } = await makeRoleUser(admin, testApp, role);
    const options = await session.fetch('/items/options', get());
    expect(options.status, `${role} 物料选项应可读：${await options.clone().text()}`).toBe(200);
    const body = await jsonOf(options) as Row;
    expect(Array.isArray(body.items)).toBe(true);
    expect((body.items as Row[]).some((item) => String(item.id) === itemId)).toBe(true);
    expect(JSON.stringify(body)).not.toContain('basePurchasePrice');
    expect(JSON.stringify(body)).not.toContain('baseSalesPrice');

    const changes = await session.fetch('/process-documents/changes', get());
    expect(changes.status, `${role} 变更列表应可读：${await changes.clone().text()}`).toBe(200);
    const list = await jsonOf(changes) as Row;
    expect(Array.isArray(list.items)).toBe(true);
    expect(typeof list.total).toBe('number');
  }
}, TIMEOUT * ROLES.length);

test('没有 items.view 的角色两条端点都先 403，且响应不带内容', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await createItem(connection);
  // 建人初始化器会给新人带 staff，而 006 后续种子给了 staff items.view：
  // 先撤掉它，才是纯 finance 的授权面。
  const outsider = await makeRoleUser(admin, testApp, 'finance');
  const app = (testApp as unknown as { application: Application }).application;
  const authz = app.container.resolve(authorizationToken);
  await authz.permissionSets.revoke(`user:${outsider.userId}:staff`);
  const options = await outsider.session.fetch('/items/options', get());
  expect(options.status).toBe(403);
  expect(Object.keys(await jsonOf(options))).toEqual(['error']);
  const changes = await outsider.session.fetch('/process-documents/changes', get());
  expect(changes.status).toBe(403);
  expect(Object.keys(await jsonOf(changes))).toEqual(['error']);
}, TIMEOUT);
