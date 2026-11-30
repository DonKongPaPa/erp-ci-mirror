// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { expect } from 'vitest';

import {
  upgradeQualityManagerRoutingRules,
} from '../../cli/authz/upgrade-r003-quality-manager-routing-rules.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { get, jsonOf, unique, write, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 夜间复核 B3：开发库的质量主管存量 fqc.view 授权没把 fqcRoutingRules 范围
 * 带到 GET /quality/routing-rules，页面整块显示「读取失败」。这里先模拟该存量形状
 * （撤掉派单规则范围），断言 403，再用新命令补一条最窄读，断言 200；
 * 质量员仍 200，部门主管仍 403，不跟着放宽。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const PASSWORD = 'ManagerRules-123!';

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<TestSession> {
  const username = unique(`mr${role.slice(0, 2)}`);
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

/** 模拟存量库：从质量主管的 fqc 授权里删掉派单规则范围键。 */
async function stripManagerRoutingScope(
  testApp: Parameters<typeof signIn>[0],
): Promise<void> {
  const app = (testApp as unknown as { application: Application }).application;
  const authz = app.container.resolve(authorizationToken);
  const set = (await authz.permissionSets.get('quality_manager'))!;
  const grants = JSON.parse(JSON.stringify(set.grants)) as PermissionGrant[];
  let touched = false;
  for (const grant of grants) {
    if (grant.resource.type !== 'composite' || grant.resource.id !== 'fqc') continue;
    for (const action of grant.actions) {
      const scopes = (action.policy as { scopes?: Record<string, unknown> } | undefined)?.scopes;
      if (scopes !== undefined && Object.hasOwn(scopes, 'fqcRoutingRules')) {
        delete scopes.fqcRoutingRules;
        touched = true;
      }
    }
  }
  expect(touched, '前置条件：存量授权里本来有派单规则范围').toBe(true);
  await authz.permissionSets.update(
    'quality_manager',
    { key: 'quality_manager', grants: grants as never },
    set.revision!,
  );
}

test('存量形状下主管 403，升级补窄读后主管与质量员 200、部门主管 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await connection.query
    .insertInto('fqcRoutingRules')
    .values({
      category: 'appearance',
      departmentId: 'dept-rules-test',
      updatedAt: new Date(),
      updatedBy: 'authz-test',
    })
    .execute();
  await stripManagerRoutingScope(testApp);

  const manager = await makeRoleUser(admin, testApp, 'quality_manager');
  const before = await manager.fetch('/quality/routing-rules', get());
  expect(before.status, `存量形状应先 403：${await before.clone().text()}`).toBe(403);

  const app = (testApp as unknown as { application: Application }).application;
  const authz = app.container.resolve(authorizationToken);
  const report = await upgradeQualityManagerRoutingRules(
    { authorization: authz },
    { info: () => {} },
  );
  expect(report.changed).toEqual(['quality_manager']);
  const after = await manager.fetch('/quality/routing-rules', get());
  expect(after.status, `补窄读后主管应可读：${await after.clone().text()}`).toBe(200);
  const body = await jsonOf(after) as Row;
  expect((body.data as Row[]).map((row) => String(row.category))).toContain('appearance');

  const inspector = await makeRoleUser(admin, testApp, 'quality_inspector');
  expect((await inspector.fetch('/quality/routing-rules', get())).status).toBe(200);
  const dept = await makeRoleUser(admin, testApp, 'dept_manager');
  expect((await dept.fetch('/quality/routing-rules', get())).status).toBe(403);

  // 重跑不写、revision 不动。
  const revision = (await authz.permissionSets.get('quality_manager'))!.revision;
  expect((await upgradeQualityManagerRoutingRules(
    { authorization: authz }, { info: () => {} },
  )).changed).toEqual([]);
  expect((await authz.permissionSets.get('quality_manager'))!.revision).toBe(revision);
}, 90_000);
