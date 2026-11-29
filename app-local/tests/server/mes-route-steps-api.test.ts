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
 * R-023 W3-1 的工艺路线步骤端点：整单替换式保存，服务端校验步骤属于路线、
 * stepNo 不重复且从 1 连续、工序必须在用。路由读动作 view、写动作 maintain。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
type StepInput = { operationId: string; stepNo: number; note: string };

async function makeOperation(admin: TestSession): Promise<Row> {
  const response = await admin.fetch('/operations', write({
    code: unique('OP'), name: '步骤工序',
  }));
  expect(response.status, `建工序失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

async function makeRoute(admin: TestSession): Promise<Row> {
  const response = await admin.fetch('/process-routes', write({
    name: '步骤工艺', productId: randomUUID(),
  }));
  expect(response.status, `建工艺失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

const stepsPath = (routeId: string): string => `/process-routes/${routeId}/steps`;
const save = (admin: TestSession, routeId: string, steps: readonly StepInput[]) =>
  admin.fetch(stepsPath(routeId), write({ steps: [...steps] }, 'PATCH'));
const read = (admin: TestSession, routeId: string) =>
  admin.fetch(`${stepsPath(routeId)}?page=1&pageSize=100`, get());

const shapeOf = (row: Row): StepInput => ({
  operationId: String(row.operationId),
  stepNo: Number(row.stepNo),
  note: String(row.note ?? ''),
});

test('R-023 W3-1: 路线两步能读回、改顺序，旧行整单替换不累积', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const first = await makeOperation(admin);
  const second = await makeOperation(admin);
  const route = await makeRoute(admin);
  const routeId = String(route.id);

  const saved = await save(admin, routeId, [
    { operationId: String(first.id), stepNo: 1, note: '第一道' },
    { operationId: String(second.id), stepNo: 2, note: '第二道' },
  ]);
  expect(saved.status, `保存步骤失败：${await saved.clone().text()}`).toBe(200);
  const savedBody = await jsonOf(saved);
  expect(savedBody.total).toBe(2);
  expect((savedBody.items as Row[]).map(shapeOf)).toEqual([
    { operationId: String(first.id), stepNo: 1, note: '第一道' },
    { operationId: String(second.id), stepNo: 2, note: '第二道' },
  ]);

  const before = await read(admin, routeId);
  expect(before.status, `读步骤失败：${await before.clone().text()}`).toBe(200);
  const beforeBody = await jsonOf(before);
  expect(beforeBody.total).toBe(2);
  expect(beforeBody.page).toBe(1);
  expect(beforeBody.pageSize).toBe(100);
  const beforeItems = beforeBody.items as Row[];
  expect(beforeItems.map(shapeOf)).toEqual([
    { operationId: String(first.id), stepNo: 1, note: '第一道' },
    { operationId: String(second.id), stepNo: 2, note: '第二道' },
  ]);
  expect(beforeItems.every((row) => row.routeId === routeId)).toBe(true);

  // 改顺序：交换两步的 stepNo，行本身由 routeId 限定，不碰别的路线。
  const reordered = await save(admin, routeId, [
    { operationId: String(second.id), stepNo: 1, note: '第二道' },
    { operationId: String(first.id), stepNo: 2, note: '第一道' },
  ]);
  expect(reordered.status, `改顺序失败：${await reordered.clone().text()}`).toBe(200);
  const afterBody = await jsonOf(await read(admin, routeId));
  expect((afterBody.items as Row[]).map(shapeOf)).toEqual([
    { operationId: String(second.id), stepNo: 1, note: '第二道' },
    { operationId: String(first.id), stepNo: 2, note: '第一道' },
  ]);
  expect((afterBody.items as Row[]).every((row) => row.routeId === routeId)).toBe(true);

  const dbRows = await connection.query.selectFrom('process_route_steps')
    .selectAll().where('routeId', '=', routeId).execute();
  expect(dbRows).toHaveLength(2);
  expect(dbRows.map((row) => String(row.operationId))).toEqual([
    String(second.id), String(first.id),
  ]);

  // 另一条路线看不到、也不会被这次保存写进步骤。
  const other = await makeRoute(admin);
  const otherSteps = await read(admin, String(other.id));
  expect((await jsonOf(otherSteps)).total).toBe(0);
});

test('R-023 W3-1: stepNo 重复 422、路线不存在 404、stepNo 不连续 422', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const first = await makeOperation(admin);
  const second = await makeOperation(admin);
  const route = await makeRoute(admin);
  const routeId = String(route.id);

  const duplicated = await save(admin, routeId, [
    { operationId: String(first.id), stepNo: 1, note: '' },
    { operationId: String(second.id), stepNo: 1, note: '' },
  ]);
  expect(duplicated.status).toBe(422);
  expect((await jsonOf(duplicated)).error?.reason).toBe('MES_STEP_NO_DUPLICATE');

  const missingRoute = await save(admin, randomUUID(), [
    { operationId: String(first.id), stepNo: 1, note: '' },
  ]);
  expect(missingRoute.status).toBe(404);
  expect((await jsonOf(missingRoute)).error?.reason).toBe('MES_NOT_FOUND');

  const gap = await save(admin, routeId, [
    { operationId: String(first.id), stepNo: 1, note: '' },
    { operationId: String(second.id), stepNo: 3, note: '' },
  ]);
  expect(gap.status).toBe(422);
  expect((await jsonOf(gap)).error?.reason).toBe('MES_STEP_NO_GAP');

  // 失败分支不留副作用：这张路线仍是零步。
  const after = await read(admin, routeId);
  expect(after.status).toBe(200);
  expect((await jsonOf(after)).total).toBe(0);
});

test('R-023 W3-1: 停用的工序不能进步骤，读不存在的路线 404', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const operation = await makeOperation(admin);
  const route = await makeRoute(admin);
  const routeId = String(route.id);

  const stopped = await admin.fetch(`/operations/${String(operation.id)}`, write({
    active: false,
  }, 'PATCH'));
  expect(stopped.status, `停用工序失败：${await stopped.clone().text()}`).toBe(200);

  const rejected = await save(admin, routeId, [
    { operationId: String(operation.id), stepNo: 1, note: '' },
  ]);
  expect(rejected.status).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('MES_OPERATION_NOT_ACTIVE');

  const missing = await read(admin, randomUUID());
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('MES_NOT_FOUND');
});
