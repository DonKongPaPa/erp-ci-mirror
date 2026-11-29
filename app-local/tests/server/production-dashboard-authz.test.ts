// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createEmployee, get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-091 授权：八个岗位只读，采购/销售/员工先 403 再不读内容；
 * 升级命令只补本片的那一条授权，重跑不写、revision 不变。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Connection = Parameters<typeof createEmployee>[0];
const PASSWORD = 'R091-authz-test-123!';
const ALLOWED = [
  'planning', 'production', 'warehouse', 'quality_manager',
  'quality_inspector', 'finance', 'craft',
] as const;
const DENIED = ['purchase', 'sales', 'staff'] as const;

async function setup(connection: Connection, day: string): Promise<void> {
  const prefix = unique('R091A');
  const now = new Date().toISOString();
  const productId = randomUUID();
  const operationId = randomUUID();
  const workOrderId = randomUUID();
  const operationRowId = randomUUID();
  await connection.query.insertInto('items').values({
    id: productId, code: `A-${prefix}`, name: '编造的授权成品', spec: null,
    itemType: 'finished', categoryCode: null, unitCode: 'ea', status: 'active',
    legacyCode: null, note: null, createdById: prefix, createdAt: now, updatedAt: now,
  }).execute();
  await connection.query.insertInto('operations').values({
    id: operationId, code: `AO-${prefix}`, name: '编造的授权工序',
    defaultWorkCenterId: null, sortOrder: 1, unitHourlyCapacity: 10,
    equipmentRequired: null, handoverConfirm: null, inspectionFree: null,
    autoComplete: null, currentReportLimit: null, previousReportLimit: null,
    displayStatus: 'active', active: true,
    createdById: prefix, createdAt: now, updatedAt: now,
  }).execute();
  await connection.query.insertInto('work_orders').values({
    id: workOrderId, docNo: `AWO-${prefix}`, salesOrderId: null,
    internalProductionOrderId: null, productId, demandDate: null, planQty: 10,
    lockedBomId: `ABOM-${prefix}`, lockedBomVersion: '1.0', priority: null,
    status: 'issued', remark: '', createdById: prefix,
    createdAt: `${day}T01:00:00.000Z`, updatedAt: now,
  }).execute();
  await connection.query.insertInto('work_order_operations').values({
    id: operationRowId, workOrderId, operationId, stepNo: 1, planQty: 10,
    goodQty: 1, badQty: 0, reopenCount: 0, status: 'completed',
  }).execute();
  await connection.query.insertInto('work_reports').values({
    id: randomUUID(), docNo: `ARE-${prefix}`, workOrderId,
    workOrderOperationId: operationRowId, shiftId: `shift-${prefix}`,
    employeeUserId: prefix, goodQty: 1, badQty: 0, defectItemId: null,
    simultaneousComplete: false, status: 'posted',
    reportedAt: `${day}T05:00:00.000Z`, createdById: prefix,
    createdAt: now, updatedAt: now,
  }).execute();
}

const queryFor = (day: string, dimension?: string) => {
  const from = `${day}T00:00:00.000Z`;
  const to = `${day}T23:59:59.000Z`;
  return dimension === undefined
    ? `?from=${from}&to=${to}`
    : `?dimension=${dimension}&from=${from}&to=${to}`;
};

async function makeUser(
  admin: TestSession, app: Parameters<typeof signIn>[0], role: string,
): Promise<TestSession> {
  const username = unique('r091');
  const created = await admin.fetch('/users', write({
    name: username, username, email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD, roleScopes: { app: [role] },
  }));
  expect(created.status, `建 ${role} 用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(app, { username, password: PASSWORD });
}

test('八个岗位都能读两个端点；root 也能读', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await setup(connection, '2026-03-01');
  const sessions: readonly [string, TestSession][] = [
    ...await Promise.all(ALLOWED.map(async (role): Promise<[string, TestSession]> =>
      [role, await makeUser(admin, testApp, role)])),
    ['root', admin],
  ];
  for (const [role, session] of sessions) {
    const board = await session.fetch(`/production/board${queryFor('2026-03-01')}`, get());
    expect(board.status, `${role} 读工单进度板应当 200：${await board.clone().text()}`).toBe(200);
    expect((await jsonOf(board)).items).toBeDefined();
    const stats = await session.fetch(`/production/stats${queryFor('2026-03-01', 'item')}`, get());
    expect(stats.status, `${role} 读统计看板应当 200：${await stats.clone().text()}`).toBe(200);
    expect((await jsonOf(stats)).items).toBeDefined();
  }
});

test('采购、销售、员工：两个端点都 403，响应没有 items / rows，也没有任何内容', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await setup(connection, '2026-03-02');
  const sessions = await Promise.all(DENIED.map(async (role) =>
    [role, await makeUser(admin, testApp, role)] as const));
  for (const [role, session] of sessions) {
    for (const path of [
      `/production/board${queryFor('2026-03-02')}`,
      `/production/stats${queryFor('2026-03-02', 'workCenter')}`,
    ]) {
      const response = await session.fetch(path, get());
      expect(response.status, `${role} 应当 403`).toBe(403);
      const body = await jsonOf(response);
      expect(body.error?.reason).toBe('PROD_DASH_FORBIDDEN');
      const text = JSON.stringify(body);
      expect(text).not.toContain('"items"');
      expect(text).not.toContain('"rows"');
      expect(text).not.toContain('编造的授权成品');
    }
  }
});

test('无动作的角色带非法 dimension 先得 403，不是 400', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = await makeUser(admin, testApp, 'purchase');
  const response = await buyer.fetch(
    `/production/stats?dimension=bogus&from=2026-03-01T00:00:00.000Z&to=2026-03-02T00:00:00.000Z`,
    get(),
  );
  expect(response.status).toBe(403);
  expect((await jsonOf(response)).error?.reason).toBe('PROD_DASH_FORBIDDEN');
});

test('升级命令只补本片授权：重跑不写、revision 不动、别的授权不动', async () => {
  const module = await import('../../cli/authz/upgrade-r091-dashboard.js');
  const { TARGETS, RESOURCE, ACTIONS, upgradeDashboard } = module;
  const other: PermissionGrant = {
    resource: { type: 'page', id: 'quotations' },
    actions: [{ action: 'access' }],
  };
  const stored = new Map<string, { key: string; revision: string; grants: PermissionGrant[] }>();
  for (const target of TARGETS) stored.set(target, { key: target, revision: 'r1', grants: [other] });
  const writes: string[] = [];
  const authorization = {
    permissionSets: {
      list: async () => [...stored.values()],
      update: async (key: string, value: { grants: PermissionGrant[] }, revision: string) => {
        writes.push(`${key}:${revision}`);
        stored.set(key, { key, revision: 'r2', grants: value.grants });
      },
    },
    compositeResources: {
      getAction: (id: string, action: string) =>
        id === RESOURCE && (ACTIONS as readonly string[]).includes(action),
      validateGrant: () => undefined,
    },
  };
  const logger = { info: () => undefined };
  const first = await upgradeDashboard({ authorization }, logger);
  expect(first.changed).toEqual([...TARGETS]);
  expect(writes).toEqual(TARGETS.map((target) => `${target}:r1`));
  for (const target of TARGETS) {
    const grants = stored.get(target)?.grants ?? [];
    expect(grants[0]).toEqual(other);
    expect(grants[1]).toEqual({
      resource: { type: 'composite', id: RESOURCE },
      actions: ACTIONS.map((action) => ({ action })),
    });
  }
  const second = await upgradeDashboard({ authorization }, logger);
  expect(second.unchanged).toEqual([...TARGETS]);
  expect(writes).toHaveLength(TARGETS.length);
  for (const target of TARGETS) expect(stored.get(target)?.revision).toBe('r2');

  const invalid = await upgradeDashboard({
    authorization: {
      ...authorization,
      compositeResources: { ...authorization.compositeResources, getAction: () => false },
    },
  }, logger);
  expect(invalid.invalid).toEqual([...TARGETS]);
  expect(writes).toHaveLength(TARGETS.length);
});
