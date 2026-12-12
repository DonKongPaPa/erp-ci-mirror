// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { inspectApiRoutes } from '@nocobase/app-server/router';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-023 复刻补齐（第三批）RS-MFG-004：工序「统一配置」与「保存排序」。
 * 两个端点都只认 mesSettings.maintain；非法组合回 422 MES_BULK_INVALID；
 * 只改选中行；排序整批写回、刷新后顺序保持；没有导入 / 导出端点。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R023-mes-bulk-123!';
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

async function createWorkCenter(admin: TestSession): Promise<Row> {
  const response = await admin.fetch('/work-centers', write({
    code: unique('WC'),
    name: '编造的工作中心',
    workerCount: 3,
  }));
  expect(response.status, `建工作中心失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

async function createOperation(
  admin: TestSession,
  sortOrder: number,
  name = '编造的工序',
): Promise<Row> {
  const response = await admin.fetch('/operations', write({
    code: unique('OP'),
    name,
    sortOrder,
  }));
  expect(response.status, `建工序失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

async function listOperations(admin: TestSession): Promise<Row[]> {
  return (await jsonOf(await admin.fetch('/operations?active=all&pageSize=100', get())))
    .items as Row[];
}

test('RS-MFG-004: 统一配置只改选中行，九个字段整批写回', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const center = await createWorkCenter(admin);
  const first = await createOperation(admin, 10, '编造工序一');
  const second = await createOperation(admin, 20, '编造工序二');
  const untouched = await createOperation(admin, 30, '编造工序三');

  const updated = await admin.fetch('/operations/bulk-update', write({
    ids: [String(first.id), String(second.id)],
    patch: {
      defaultWorkCenterId: String(center.id),
      unitHourlyCapacity: 4.5,
      equipmentRequired: true,
      displayStatus: 'inactive',
    },
  }));
  expect(updated.status, `统一配置失败：${await updated.clone().text()}`).toBe(200);
  expect((await jsonOf(updated)).items).toHaveLength(2);

  const rows = await listOperations(admin);
  const row = (id: unknown) => rows.find((entry) => entry.id === id)!;
  for (const id of [first.id, second.id]) {
    expect(row(id)).toMatchObject({
      defaultWorkCenterId: String(center.id),
      unitHourlyCapacity: 4.5,
      equipmentRequired: true,
      displayStatus: 'inactive',
    });
  }
  // 没勾的那一行一个字节都不变。
  expect(row(untouched.id)).toMatchObject({
    defaultWorkCenterId: null,
    unitHourlyCapacity: null,
    equipmentRequired: null,
    displayStatus: 'active',
  });

  // 写端点按登记表落操作记录：勾选两行落两条 bulkUpdate，产能只记「改过」。
  const logs = await connection.query
    .selectFrom('operationLogs')
    .select(['docType', 'docId', 'action', 'changeSummary'])
    .where('docType', '=', 'operations')
    .where('action', '=', 'bulkUpdate')
    .execute();
  expect(logs.map((entry) => entry.docId).sort()).toEqual(
    [String(first.id), String(second.id)].sort(),
  );
  const summary = JSON.parse(String(logs[0]!.changeSummary)) as {
    changed: { field: string; changed?: boolean; after?: unknown }[];
  };
  expect(summary.changed.find((entry) => entry.field === 'unitHourlyCapacity'))
    .toEqual({ field: 'unitHourlyCapacity', changed: true });
  expect(summary.changed.find((entry) => entry.field === 'displayStatus')?.after)
    .toBe('inactive');
});

test('RS-MFG-004: 空 ids、空 patch、未知字段、未知行都回 422 MES_BULK_INVALID', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const operation = await createOperation(admin, 10);

  const cases: readonly [string, Row][] = [
    ['空 ids', { ids: [], patch: { displayStatus: 'inactive' } }],
    ['空标识', { ids: [''], patch: { displayStatus: 'inactive' } }],
    ['空 patch', { ids: [String(operation.id)], patch: {} }],
    ['未知字段', { ids: [String(operation.id)], patch: { displayStatus: 'active', foo: 1 } }],
    ['未知行', { ids: [String(operation.id), 'missing-operation'], patch: { autoComplete: true } }],
  ];
  for (const [, body] of cases) {
    const response = await admin.fetch('/operations/bulk-update', write(body));
    expect(response.status).toBe(422);
    expect((await jsonOf(response)).error?.reason).toBe('MES_BULK_INVALID');
  }
});

test('RS-MFG-004: 保存排序整批写回，刷新后顺序保持；重复或非整数 422', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const first = await createOperation(admin, 10, '编造工序一');
  const second = await createOperation(admin, 20, '编造工序二');

  const saved = await admin.fetch('/operations/reorder', write({
    items: [
      { id: String(first.id), sortOrder: 2 },
      { id: String(second.id), sortOrder: 1 },
    ],
  }));
  expect(saved.status, `保存排序失败：${await saved.clone().text()}`).toBe(200);

  const rows = await listOperations(admin);
  const position = (id: unknown) => rows.findIndex((entry) => entry.id === id);
  expect(position(second.id)).toBeGreaterThanOrEqual(0);
  expect(position(second.id)).toBeLessThan(position(first.id));
  expect(rows.find((entry) => entry.id === second.id)?.sortOrder).toBe(1);
  expect(rows.find((entry) => entry.id === first.id)?.sortOrder).toBe(2);

  const duplicate = await admin.fetch('/operations/reorder', write({
    items: [
      { id: String(first.id), sortOrder: 1 },
      { id: String(second.id), sortOrder: 1 },
    ],
  }));
  expect(duplicate.status).toBe(422);
  expect((await jsonOf(duplicate)).error?.reason).toBe('MES_BULK_INVALID');

  const fraction = await admin.fetch('/operations/reorder', write({
    items: [
      { id: String(first.id), sortOrder: 1.5 },
      { id: String(second.id), sortOrder: 2 },
    ],
  }));
  expect(fraction.status).toBe(422);
  expect((await jsonOf(fraction)).error?.reason).toBe('MES_BULK_INVALID');

  const missing = await admin.fetch('/operations/reorder', write({
    items: [{ id: 'missing-operation', sortOrder: 1 }],
  }));
  expect(missing.status).toBe(422);
  expect((await jsonOf(missing)).error?.reason).toBe('MES_BULK_INVALID');

  const emptyId = await admin.fetch('/operations/reorder', write({
    items: [{ id: '', sortOrder: 1 }],
  }));
  expect(emptyId.status).toBe(422);
  expect((await jsonOf(emptyId)).error?.reason).toBe('MES_BULK_INVALID');

  const empty = await admin.fetch('/operations/reorder', write({ items: [] }));
  expect(empty.status).toBe(422);
  expect((await jsonOf(empty)).error?.reason).toBe('MES_BULK_INVALID');
});

test('RS-MFG-003: 工序列表按工作中心与展示状态筛选，两项组合同时生效', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const firstCenter = await createWorkCenter(admin);
  const secondCenter = await createWorkCenter(admin);
  const alpha = await createOperation(admin, 10, '编造工序 Alpha');
  const beta = await createOperation(admin, 20, '编造工序 Beta');
  const gamma = await createOperation(admin, 30, '编造工序 Gamma');
  for (const [operation, workCenter, displayStatus] of [
    [alpha, firstCenter, 'active'],
    [beta, secondCenter, 'active'],
    [gamma, firstCenter, 'inactive'],
  ] as const) {
    const patched = await admin.fetch(`/operations/${String(operation.id)}`, write({
      defaultWorkCenterId: String(workCenter.id),
      displayStatus,
    }, 'PATCH'));
    expect(patched.status, `改工序失败：${await patched.clone().text()}`).toBe(200);
  }

  const ids = async (search: string): Promise<string[]> =>
    ((await jsonOf(await admin.fetch(
      `/operations?active=all&pageSize=100${search}`, get(),
    ))).items as Row[]).map((row) => String(row.id)).sort();

  // 不带筛选：本用例造的三行都在，行为与之前一致（同文件前面的用例共用库）。
  expect(await ids('')).toEqual(
    expect.arrayContaining([String(alpha.id), String(beta.id), String(gamma.id)]),
  );
  expect(await ids(`&workCenterId=${String(firstCenter.id)}`)).toEqual(
    [String(alpha.id), String(gamma.id)].sort(),
  );
  // 组合筛选：同一工作中心下按展示状态再收窄。
  expect(
    await ids(
      `&workCenterId=${String(firstCenter.id)}&displayStatus=active`,
    ),
  ).toEqual([String(alpha.id)]);
  expect(
    await ids(
      `&workCenterId=${String(firstCenter.id)}&displayStatus=inactive`,
    ),
  ).toEqual([String(gamma.id)]);
});

test('RS-MFG-004: 没有 maintain 的会话调两个批量端点与导入 403，导出按 view 放行', async ({
  testApp, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const shop = await makeRoleUser(admin, testApp, 'r023bulkshop', 'production');
  const operation = await createOperation(admin, 10);

  for (const path of ['/operations/bulk-update', '/operations/reorder']) {
    const response = await shop.fetch(path, write(
      path.endsWith('reorder')
        ? { items: [{ id: String(operation.id), sortOrder: 1 }] }
        : { ids: [String(operation.id)], patch: { autoComplete: true } },
    ));
    expect(response.status, `${path} 应当 403`).toBe(403);
  }

  // RS-MFG-004 整改：导入走 create/update 的 maintain，导出只读走 view；写请求先授权。
  expect(
    inspectApiRoutes(app)
      .map((entry) => entry.path)
      .filter((path) => /\/operations\/(?:import|export)$/u.test(path))
      .sort(),
  ).toEqual(['/api/operations/export', '/api/operations/import']);
  const denied = await shop.fetch('/operations/import', write({
    csv: '工序编号,工序名称\nOP-1,编造工序\n',
  }));
  expect(denied.status, '没有 maintain 不能导入').toBe(403);

  // 参考：同一会话读得动工序列表，导出也随 view 放行。
  expect((await shop.fetch('/operations?active=all', get())).status).toBe(200);
  const exported = await shop.fetch('/operations/export?active=all', get());
  expect(exported.status, '导出只需要 view').toBe(200);
});
