// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-023 W3-1 步骤端点的授权：读要 mesSettings.view，写要 mesSettings.maintain。
 * 无动作的角色 403 且响应不带内容；只有 view 的车间能读不能改。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R023-steps-authz-123!';
type Row = Record<string, unknown>;

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<TestSession> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

const stepsPath = (routeId: string): string => `/process-routes/${routeId}/steps`;
const body = (operationId: string) => ({
  steps: [{ operationId, stepNo: 1, note: '授权用例' }],
});

test('R-023 W3-1: view 能读步骤；无动作 403 且无 items；只有 maintain 能改', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const production = await makeRoleUser(admin, testApp, 'r023stepsShop', 'production');
  const purchase = await makeRoleUser(admin, testApp, 'r023stepsBuy', 'purchase');

  const operation = await admin.fetch('/operations', write({
    code: unique('OP'), name: '授权工序',
  }));
  expect(operation.status, `建工序失败：${await operation.clone().text()}`).toBe(201);
  const operationId = String((await jsonOf(operation)).id);
  const route = await admin.fetch('/process-routes', write({
    name: '授权工艺', productId: randomUUID(),
  }));
  expect(route.status, `建工艺失败：${await route.clone().text()}`).toBe(201);
  const routeId = String((await jsonOf(route)).id);

  // root 持 maintain：整单替换成功，后续读回证明确实落库了。
  const saved = await admin.fetch(stepsPath(routeId), write(body(operationId), 'PATCH'));
  expect(saved.status, `root 保存步骤失败：${await saved.clone().text()}`).toBe(200);
  expect((await jsonOf(saved)).total).toBe(1);

  const asProduction = await production.fetch(`${stepsPath(routeId)}?page=1&pageSize=100`, get());
  expect(asProduction.status, '车间持 view 应能读步骤').toBe(200);
  expect((await jsonOf(asProduction)).total).toBe(1);

  for (const [session, label] of [[purchase, '无 mesSettings 动作']] as const) {
    const deniedRead = await session.fetch(stepsPath(routeId), get());
    expect(deniedRead.status, `${label} 读步骤应 403`).toBe(403);
    const deniedBody = await jsonOf(deniedRead);
    expect(Object.prototype.hasOwnProperty.call(deniedBody, 'items'), '403 不该带 items').toBe(false);
    expect(Object.prototype.hasOwnProperty.call(deniedBody, 'total'), '403 不该带 total').toBe(false);

    const deniedWrite = await session.fetch(stepsPath(routeId), write(body(operationId), 'PATCH'));
    expect(deniedWrite.status, `${label} 写步骤应 403`).toBe(403);
    expect(Object.prototype.hasOwnProperty.call(await jsonOf(deniedWrite), 'items')).toBe(false);
  }

  // 只有 view 的车间不能改；被拒后库里仍是 root 保存的那一步。
  const shopWrite = await production.fetch(stepsPath(routeId), write(body(operationId), 'PATCH'));
  expect(shopWrite.status, '车间持 view 不应能写步骤').toBe(403);
  const after = await jsonOf(await admin.fetch(stepsPath(routeId), get()));
  expect(after.total).toBe(1);
  expect((after.items as Row[])[0]?.operationId).toBe(operationId);
});
