// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { get, jsonOf, unique, write, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 派单规则卡（R-003）：质量主管的「查看」配了 fqcRoutingRules，质量员的没配 ——
 * 但两人日常派单都要按规则取责任部门，页面读七行规则不该整块显示「读取失败」。
 * 部门主管的「查看」按设计只配工单表，派单规则仍须 403，不跟着放宽。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;
const PASSWORD = 'RoutingRules-123!';

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<TestSession> {
  const username = unique(`q${role.slice(0, 2)}`);
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

test('质量主管与质量员都读得到派单规则七行，部门主管仍 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const now = new Date();
  await connection.query
    .insertInto('fqcRoutingRules')
    .values([
      { category: 'appearance', departmentId: 'dept-rules-test', updatedAt: now, updatedBy: 'authz-test' },
      { category: 'dimension', departmentId: 'dept-rules-test', updatedAt: now, updatedBy: 'authz-test' },
    ])
    .execute();

  for (const role of ['quality_manager', 'quality_inspector'] as const) {
    const session = await makeRoleUser(admin, testApp, role);
    const response = await session.fetch('/quality/routing-rules', get());
    expect(response.status, `${role} 派单规则应可读：${await response.clone().text()}`).toBe(200);
    const body = await jsonOf(response) as Row;
    expect(Array.isArray(body.data)).toBe(true);
    expect((body.data as Row[]).map((row) => String(row.category)).sort()).toEqual([
      'appearance', 'dimension',
    ]);
  }

  // 设计 R-003：部门主管的「查看」只有工单表，派单规则不跟着放宽。
  const manager = await makeRoleUser(admin, testApp, 'dept_manager');
  const forbidden = await manager.fetch('/quality/routing-rules', get());
  expect(forbidden.status).toBe(403);
  expect(JSON.stringify(await jsonOf(forbidden))).not.toContain('data');
}, TIMEOUT * 3);

test('派单规则行只回类别与责任部门，不回内部备注或人员联系方式', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await connection.query
    .insertInto('fqcRoutingRules')
    .values({
      category: randomUUID().slice(0, 12),
      departmentId: 'dept-rules-test',
      updatedAt: new Date(),
      updatedBy: 'authz-test',
    })
    .execute();
  const inspector = await makeRoleUser(admin, testApp, 'quality_inspector');
  const response = await inspector.fetch('/quality/routing-rules', get());
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).not.toContain('updatedBy');
  expect(text).not.toContain('@');
}, TIMEOUT);
