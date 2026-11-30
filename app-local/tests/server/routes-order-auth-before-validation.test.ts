// @vitest-environment node
/**
 * 行为级配套：静态守门 tests/server/routes-order-guard.test.ts 覆盖全部路由，
 * 这里在真 Postgres 上验证「无权限 + 非法请求体/查询串 = 403 而不是 400」。
 * 用例覆盖被改动的主要授权写法：独立 authorize*、allowedResources 收口、
 * may()/hasPriceView() 的任一放行、以及 state-change 端点的 authorizeFirst。
 */
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const FAKE_ID = '00000000-0000-0000-0000-000000000000';

async function makeNoRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
): Promise<TestSession> {
  const username = unique('rordernobody');
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'Rorder-authz-123!',
    roleScopes: { app: [] },
  }));
  expect(created.status, `建无角色用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: 'Rorder-authz-123!' });
}

interface Case {
  readonly label: string;
  readonly method: 'GET' | 'POST' | 'PATCH';
  readonly path: string;
  /** 请求体用数组：任何 z.object 校验器都会判为 400；授权在前时应先给 403。 */
  readonly body?: readonly unknown[];
  readonly query?: string;
}

const CASES: readonly Case[] = [
  { label: 'boms create', method: 'POST', path: '/boms', body: [] },
  { label: 'employees create', method: 'POST', path: '/employees', body: [] },
  { label: 'warehouses create', method: 'POST', path: '/warehouses', body: [] },
  { label: 'item-categories create', method: 'POST', path: '/item-categories', body: [] },
  { label: 'inspections create', method: 'POST', path: '/inspections', body: [] },
  { label: 'finance void', method: 'POST', path: `/expenses/${FAKE_ID}/void`, body: [] },
  { label: 'boms void', method: 'POST', path: `/boms/${FAKE_ID}/void`, body: [] },
  { label: 'reports run', method: 'POST', path: '/reports/no-such-report/run', body: [] },
  { label: 'boms list query', method: 'GET', path: '/boms', query: 'page=not-a-number&pageSize=not-a-number' },
  { label: 'employees list query', method: 'GET', path: '/employees', query: 'page=not-a-number&pageSize=not-a-number' },
  { label: 'inspections list query', method: 'GET', path: '/inspections', query: 'page=not-a-number&pageSize=not-a-number' },
  // #471 / #473 并入主线后守门新查出的两个端点。
  { label: 'items options query', method: 'GET', path: '/items/options', query: 'page=not-a-number&pageSize=not-a-number' },
  { label: 'quality ask', method: 'POST', path: '/quality/ask', body: [] },
];

test('无权限角色带不合法请求体或查询串一律 403，不泄露 400 的入参形状', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const nobody = await makeNoRoleUser(admin, testApp);

  for (const item of CASES) {
    const response = item.query
      ? await nobody.fetch(`${item.path}?${item.query}`, get())
      : await nobody.fetch(item.path, write(item.body ?? [], item.method));
    const text = await response.clone().text();
    expect(
      response.status,
      `${item.label}：期望 403（先授权），实际 ${response.status}：${text}`,
    ).toBe(403);
  }
}, TIMEOUT);

test('R-080 更正申请：无 request/view 的角色带非法请求体或查询串仍 403', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const nobody = await makeNoRoleUser(admin, testApp);
  // 建用户会自动补 staff 基线，而种子把 documentCorrections.request / view 给了 staff；
  // 撤掉它，这里才是真的没有更正动作。
  const app = (testApp as unknown as { application: Application }).application;
  const authz = app.container.resolve(authorizationToken) as AppAuthorization;
  for (const assignment of await authz.permissionSets.listAssignments('staff')) {
    if (assignment.subject.type === 'user' && assignment.subject.id === nobody.user.id) {
      await authz.permissionSets.revoke(assignment.id);
    }
  }

  for (const [label, path] of [
    ['建单', '/document-corrections'],
    ['撤回', `/document-corrections/${FAKE_ID}/withdraw`],
  ] as const) {
    const response = await nobody.fetch(path, write([], 'POST'));
    expect(response.status, `${label}：期望 403（先授权），实际 ${response.status}`).toBe(403);
  }
  const list = await nobody.fetch(
    '/document-corrections?page=not-a-number&pageSize=not-a-number',
    get(),
  );
  expect(list.status, `列表：期望 403（先授权），实际 ${list.status}`).toBe(403);
}, TIMEOUT);
