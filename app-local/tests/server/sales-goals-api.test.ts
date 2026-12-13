// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import {
  createEmployee,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { persistTargetReport } from '../../database/main/seeds/202612020003_seed_sales_target_completion_report.ts';

/**
 * R-086 第 8 条：销售流程设置与员工目标管理的行为测试。
 * 真 Postgres。变异自检在交付正文里逐条记录。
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
const writeJson = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const keysOf = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
      key, ...keysOf(child),
    ]);
  }
  return [];
};

const makeUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  roles: readonly string[],
): Promise<{ session: TestSession; id: string }> => {
  const username = unique(prefix);
  const created = await admin.fetch('/users', writeJson({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'R086-goals-test-123!',
    roleScopes: { app: [...roles] },
  }));
  expect(created.status).toBe(201);
  const body = await jsonOf(created);
  const user = (body.data ?? body) as { id: string };
  return { session: await signIn(testApp, { username, password: 'R086-goals-test-123!' }), id: String(user.id) };
};

async function stage(session: TestSession, code: string, name: string, sort: number) {
  const response = await session.fetch('/sales-flow-stages', writeJson({ code, name, sort }));
  expect(response.status, `create stage ${code}`).toBe(201);
  return await jsonOf(response);
}

test('RS-SAL-036 流程阶段：建、改、停用、最多 15 阶段与重复编码规则；停用不删除', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const codeA = unique('STAGEA');
  const codeB = unique('STAGEB');
  const a = await stage(admin, codeA, '初步接洽', 1);
  const b = await stage(admin, codeB, '报价中', 2);
  expect(a).toMatchObject({ code: codeA, name: '初步接洽', sort: 1, status: 'active' });
  expect(b).toMatchObject({ code: codeB, status: 'active' });

  // 停用只改 status，不删除：列表仍在，行末操作只能改状态。
  const disabled = await admin.fetch(`/sales-flow-stages/${a.id}`, writeJson({ status: 'inactive' }, 'PATCH'));
  expect(disabled.status).toBe(200);
  expect(await jsonOf(disabled)).toMatchObject({ id: a.id, status: 'inactive' });
  const list = await jsonOf(await admin.fetch('/sales-flow-stages', get()));
  expect(list.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: a.id, status: 'inactive' }),
    expect.objectContaining({ id: b.id, status: 'active' }),
  ]));
  const active = await jsonOf(await admin.fetch('/sales-flow-stages?status=active', get()));
  expect(active.items.map((row: { id: string }) => row.id)).not.toContain(a.id);
  expect(active.items.map((row: { id: string }) => row.id)).toContain(b.id);

  // 重复编码：规则码拒绝。
  const duplicated = await admin.fetch('/sales-flow-stages', writeJson({ code: codeA, name: '另一阶段' }));
  expect(duplicated.status).toBe(422);
  expect(await duplicated.text()).toContain('SALES_FLOW_STAGE_DUPLICATED');

  // 超过 15 阶段：第 16 个被拒，库里仍是 15 + 已有（这里只验证到上限那一刻）。
  for (let i = 3; i <= 15; i += 1) {
    const created = await admin.fetch('/sales-flow-stages', writeJson({
      code: `S${unique('X')}${i}`, name: `阶段${i}`, sort: i,
    }));
    expect(created.status, `stage ${i}`).toBe(201);
  }
  const overflow = await admin.fetch('/sales-flow-stages', writeJson({
    code: `S${unique('X')}16`, name: '第16阶段', sort: 16,
  }));
  expect(overflow.status).toBe(422);
  expect(await overflow.text()).toContain('SALES_FLOW_STAGE_LIMIT');
}, TIMEOUT);

test('RS-SAL-037/038 员工目标：按员工/期间建目标、重复期间被拒、筛选生效、人员只回标识、姓名与部门', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const personA = await makeUser(admin, testApp, 'r086ta', ['sales']);
  const personB = await makeUser(admin, testApp, 'r086tb', ['sales']);
  await createEmployee(connection, personA.id);
  await createEmployee(connection, personB.id);

  const createdA = await admin.fetch('/sales-targets', writeJson({
    userId: personA.id, period: 'month', periodKey: '2026-11', targetAmount: 80000, targetQty: 20,
  }));
  expect(createdA.status).toBe(201);
  const rowA = await jsonOf(createdA);
  expect(rowA).toMatchObject({
    userId: personA.id, period: 'month', periodKey: '2026-11',
    targetAmount: 80000, targetQty: 20,
  });
  expect(rowA.user).toMatchObject({ userId: personA.id });
  // R028-02：员工目标页按部门筛选与显示，员工引用带部门标识与名称；仍不含邮箱手机号。
  expect(Object.keys(rowA.user as Record<string, unknown>).sort()).toEqual([
    'departmentId',
    'departmentName',
    'name',
    'userId',
  ]);
  expect(keysOf(rowA)).not.toContain('createdById');
  expect(JSON.stringify(rowA)).not.toMatch(/email|phone|@example/u);

  // 对照组：另一员工 + 另一期间。删掉筛选条件后条数会变，断言才不是真空。
  const createdB = await admin.fetch('/sales-targets', writeJson({
    userId: personB.id, period: 'month', periodKey: '2026-11', targetAmount: 50000,
  }));
  expect(createdB.status).toBe(201);
  const createdQ = await admin.fetch('/sales-targets', writeJson({
    userId: personA.id, period: 'quarter', periodKey: '2026-4', targetAmount: 300000,
  }));
  expect(createdQ.status).toBe(201);

  const all = await jsonOf(await admin.fetch('/sales-targets?page=1&pageSize=100', get()));
  expect(all.total).toBe(3);
  const byUser = await jsonOf(await admin.fetch(
    `/sales-targets?userId=${personA.id}&page=1&pageSize=100`, get(),
  ));
  expect(byUser.total).toBe(2);
  expect(byUser.items.every((row: { userId: string }) => row.userId === personA.id)).toBe(true);
  const byPeriod = await jsonOf(await admin.fetch(
    '/sales-targets?period=quarter&page=1&pageSize=100', get(),
  ));
  expect(byPeriod.total).toBe(1);
  expect(byPeriod.items[0]).toMatchObject({ periodKey: '2026-4' });
  const byKey = await jsonOf(await admin.fetch(
    '/sales-targets?periodKey=2026-11&page=1&pageSize=100', get(),
  ));
  expect(byKey.total).toBe(2);

  // 重复期间被拒（唯一键 userId+period+periodKey）。
  const duplicated = await admin.fetch('/sales-targets', writeJson({
    userId: personA.id, period: 'month', periodKey: '2026-11', targetAmount: 1,
  }));
  expect(duplicated.status).toBe(422);
  expect(await duplicated.text()).toContain('SALES_TARGET_PERIOD_DUPLICATED');

  // 期间口径最小集合：month + quarter，非法 period 与 periodKey 被拒。
  const badPeriod = await admin.fetch('/sales-targets', writeJson({
    userId: personA.id, period: 'year', periodKey: '2026', targetAmount: 1,
  }));
  expect(badPeriod.status).toBe(400);
  const badKey = await admin.fetch('/sales-targets', writeJson({
    userId: personA.id, period: 'month', periodKey: '2026-13', targetAmount: 1,
  }));
  expect(badKey.status).toBe(400);
}, TIMEOUT);

test('RS-SAL-037 自身范围：sales 只看自己；root 看全部；无授权 403 先于参数校验', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const personA = await makeUser(admin, testApp, 'r086sa', ['sales']);
  const personB = await makeUser(admin, testApp, 'r086sb', ['sales']);
  const outsider = await makeUser(admin, testApp, 'r086so', ['warehouse']);
  await createEmployee(connection, personA.id);
  await createEmployee(connection, personB.id);
  for (const userId of [personA.id, personB.id]) {
    const created = await admin.fetch('/sales-targets', writeJson({
      userId, period: 'month', periodKey: '2026-12', targetAmount: 1000,
    }));
    expect(created.status).toBe(201);
  }

  // 不带 userId 查询：唯一限制就是服务端自身范围；带 userId 会让断言变真空。
  const own = await personA.session.fetch('/sales-targets?page=1&pageSize=100', get());
  expect(own.status).toBe(200);
  const ownBody = await jsonOf(own);
  expect(ownBody.total).toBe(1);
  expect(ownBody.items).toHaveLength(1);
  expect(ownBody.items.every((row: { userId: string }) => row.userId === personA.id)).toBe(true);

  const all = await jsonOf(await admin.fetch(
    '/sales-targets?periodKey=2026-12&page=1&pageSize=100', get(),
  ));
  expect(all.total).toBe(2);

  // 无授权：带非法查询串也先 403，不泄露接口形状。
  const forbidden = await outsider.session.fetch('/sales-targets?period=nonsense', get());
  expect(forbidden.status).toBe(403);
  expect(await forbidden.text()).not.toContain('"items"');
}, TIMEOUT);

test('RS-SAL-039 目标完成情况：完成率只按金额算，按期间/维度筛选，金额受 viewPrice 管', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const person = await makeUser(admin, testApp, 'r086pr', ['sales']);
  await createEmployee(connection, person.id);
  const target = await jsonOf(await admin.fetch('/sales-targets', writeJson({
    userId: person.id, period: 'month', periodKey: '2026-11', targetAmount: 1000, targetQty: 10,
  })));
  // 进度由既有数据汇总，不在业务端点另录；测试夹具直接写表验证读路径。
  await connection.query.insertInto('sales_target_progress').values({
    id: randomUUID(),
    target_id: target.id,
    period_key: '2026-11',
    actual_amount: 250,
    actual_qty: 99,
    updated_at: new Date(),
  }).execute();

  const rows = await jsonOf(await admin.fetch('/sales-targets/progress?period=month', get()));
  const mine = rows.items.find((row: { targetId: string }) => row.targetId === target.id);
  expect(mine).toMatchObject({
    userId: person.id, period: 'month', periodKey: '2026-11',
    targetAmount: 1000, actualAmount: 250, completionRate: 25,
  });
  // 完成率只算金额：数量实际 99 不进入完成率。
  expect(mine.completionRate).toBe(25);

  const byKey = await jsonOf(await admin.fetch('/sales-targets/progress?periodKey=2026-11', get()));
  expect(byKey.items.map((row: { targetId: string }) => row.targetId)).toContain(target.id);
  const other = await jsonOf(await admin.fetch('/sales-targets/progress?periodKey=2026-01', get()));
  expect(other.items.map((row: { targetId: string }) => row.targetId)).not.toContain(target.id);
}, TIMEOUT);

test('金额列受 salesOrders.viewPrice 管：没有价格动作时金额键整个不出现', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sales = await makeRoleUser(admin, testApp, 'r086vp', [
    { resource: { type: 'composite', id: 'salesTargets' },
      actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }] },
  ]);
  await createEmployee(connection, sales.id);
  await admin.fetch('/sales-targets', writeJson({
    userId: sales.id, period: 'month', periodKey: '2026-11', targetAmount: 5555, targetQty: 7,
  }));

  // sales 角色按设计有 targets 的 view/create/update，但没有 salesOrders.viewPrice。
  const list = await jsonOf(await sales.session.fetch(
    `/sales-targets?userId=${sales.id}&page=1&pageSize=100`, get(),
  ));
  expect(list.total).toBe(1);
  const row = list.items[0];
  expect(keysOf(row)).not.toContain('targetAmount');
  expect(row).toMatchObject({ targetQty: 7 });

  // root 有 viewPrice，金额键出现。
  const adminList = await jsonOf(await admin.fetch(
    `/sales-targets?userId=${sales.id}&page=1&pageSize=100`, get(),
  ));
  expect(adminList.items[0]).toMatchObject({ targetAmount: 5555 });
}, TIMEOUT);

test('RS-SAL-039 目标完成情况表：定义入库、取数复用 progress、按本人范围与 viewPrice 裁列', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const owner = await makeUser(admin, testApp, 'r086rp', ['sales']);
  const other = await makeUser(admin, testApp, 'r086rq', ['sales']);
  await createEmployee(connection, owner.id);
  await createEmployee(connection, other.id);
  const targetOf = async (userId: string): Promise<string> => {
    const created = await jsonOf(await admin.fetch('/sales-targets', writeJson({
      userId, period: 'month', periodKey: '2026-11', targetAmount: 1000, targetQty: 10,
    })));
    return String(created.id);
  };
  const ownerTarget = await targetOf(owner.id);
  await targetOf(other.id);
  await connection.query.insertInto('sales_target_progress').values({
    id: randomUUID(),
    target_id: ownerTarget,
    period_key: '2026-11',
    actual_amount: 250,
    actual_qty: 3,
    updated_at: new Date(),
  }).execute();

  // 报表定义随种子入库，标题不带旧系统编号；种子重跑不重复插入。
  const list = await jsonOf(await admin.fetch('/reports?pageSize=100', get()));
  const definition = (list.items as Row[]).find(
    (row) => String(row.key) === 'sales_target_completion',
  );
  expect(definition).toMatchObject({
    titleKey: 'reporting.titles.sales_target_completion',
    category: 'sales',
  });
  expect(await persistTargetReport(connection.query)).toEqual({
    inserted: [], skipped: ['sales_target_completion'],
  });

  const schema = await jsonOf(await admin.fetch(
    '/reports/sales_target_completion/schema', get(),
  ));
  const columnKeys = (schema.columns as Row[]).map((column) => String(column.key));
  expect(columnKeys).toEqual(expect.arrayContaining([
    'year', 'periodKey', 'salesperson', 'period',
    'targetAmount', 'actualAmount', 'completionRate', 'actualQty',
  ]));

  const adminRun = await jsonOf(await admin.fetch(
    '/reports/sales_target_completion/run',
    writeJson({
      filters: { periodKey: '2026-11' },
      dimensions: ['periodKey', 'salesperson', 'period'],
      measures: ['targetAmount', 'actualAmount', 'completionRate', 'actualQty'],
      page: 1,
      pageSize: 100,
    }),
  ));
  const mine = (adminRun.items as Row[]).find(
    (row) => String(row.salespersonRaw) === owner.id,
  );
  expect(mine).toMatchObject({
    periodKey: '2026-11',
    period: 'month',
    targetAmount: 1000,
    actualAmount: 250,
    completionRate: 25,
    actualQty: 3,
  });

  // 销售只看自己：同一期间另有其他员工的目标，也不出现在结果里。
  const ownRun = await jsonOf(await owner.session.fetch(
    '/reports/sales_target_completion/run',
    writeJson({
      filters: {},
      page: 1,
      pageSize: 100,
    }),
  ));
  expect((ownRun.items as Row[]).map((row) => String(row.salespersonRaw))).toEqual([
    owner.id,
  ]);
  expect((ownRun.items as Row[]).map((row) => String(row.salespersonRaw)))
    .not.toContain(other.id);

  // 没有 salesOrders.viewPrice：金额两列被裁掉，完成率仍按进度算。
  const noPrice = await makeRoleUser(admin, testApp, 'r086rn', [
    { resource: { type: 'composite', id: 'reports' },
      actions: [{ action: 'view' }, { action: 'run' }] },
    { resource: { type: 'composite', id: 'salesTargets' },
      actions: [{ action: 'view' }] },
  ]);
  await createEmployee(connection, noPrice.id);
  await admin.fetch('/sales-targets', writeJson({
    userId: noPrice.id, period: 'month', periodKey: '2026-11', targetAmount: 800, targetQty: 4,
  }));
  const noPriceSchema = await jsonOf(await noPrice.session.fetch(
    '/reports/sales_target_completion/schema', get(),
  ));
  const noPriceKeys = (noPriceSchema.columns as Row[]).map((column) => String(column.key));
  expect(noPriceKeys).not.toContain('targetAmount');
  expect(noPriceKeys).not.toContain('actualAmount');
  expect(noPriceKeys).toContain('completionRate');
  const noPriceRun = await jsonOf(await noPrice.session.fetch(
    '/reports/sales_target_completion/run',
    writeJson({ filters: { periodKey: '2026-11' }, page: 1, pageSize: 100 }),
  ));
  for (const row of noPriceRun.items as Row[]) {
    expect(keysOf(row)).not.toContain('targetAmount');
    expect(keysOf(row)).not.toContain('actualAmount');
  }
}, TIMEOUT);

test('RS-SAL-037 范围：非 viewAll 只能给自己建 / 改目标，他人一律 403；root 与显式 viewAll 可跨员工', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sales = await makeUser(admin, testApp, 'r086sc', ['sales']);
  const other = await makeUser(admin, testApp, 'r086sd', ['sales']);
  await createEmployee(connection, sales.id);
  await createEmployee(connection, other.id);

  const body = (userId: string, periodKey = '2026-11') => ({
    userId, period: 'month', periodKey, targetAmount: 1000,
  });

  // 给他人建：403，且不留下目标。
  const forbiddenCreate = await sales.session.fetch('/sales-targets', writeJson(body(other.id)));
  expect(forbiddenCreate.status).toBe(403);
  const forbiddenBody = await jsonOf(forbiddenCreate);
  expect(forbiddenBody.error).toMatchObject({ reason: 'SALES_TARGET_SCOPE_FORBIDDEN' });
  expect(String(forbiddenBody.error?.localizedMessage?.message ?? '')).toContain('只能');
  const otherBefore = await jsonOf(await admin.fetch(
    `/sales-targets?userId=${other.id}&page=1&pageSize=100`, get(),
  ));
  expect(otherBefore.total).toBe(0);

  // 给自己建：200。
  const own = await sales.session.fetch('/sales-targets', writeJson(body(sales.id)));
  expect(own.status).toBe(201);
  const ownTarget = await jsonOf(own);

  // root 给他人建：201。
  const rootCreated = await admin.fetch('/sales-targets', writeJson(body(other.id)));
  expect(rootCreated.status).toBe(201);
  const otherTarget = await jsonOf(rootCreated);

  // 显式 viewAll 的非 root 账号给他人建：201。
  const manager = await makeRoleUser(admin, testApp, 'r086se', [
    { resource: { type: 'composite', id: 'salesTargets' },
      actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }, { action: 'viewAll' }] },
  ]);
  await createEmployee(connection, manager.id);
  const delegated = await manager.session.fetch(
    '/sales-targets', writeJson(body(other.id, '2026-12')),
  );
  expect(delegated.status).toBe(201);

  // 改他人目标：403，值保持原样。
  const forbiddenUpdate = await sales.session.fetch(
    `/sales-targets/${String(otherTarget.id)}`,
    writeJson({ targetAmount: 777 }, 'PATCH'),
  );
  expect(forbiddenUpdate.status).toBe(403);
  expect((await jsonOf(forbiddenUpdate)).error).toMatchObject({
    reason: 'SALES_TARGET_SCOPE_FORBIDDEN',
  });
  const otherAfter = await jsonOf(await admin.fetch(
    `/sales-targets?userId=${other.id}&periodKey=2026-11&page=1&pageSize=100`, get(),
  ));
  expect(otherAfter.items[0]).toMatchObject({ id: otherTarget.id, targetAmount: 1000 });

  // 改自己目标：200。
  const ownUpdate = await sales.session.fetch(
    `/sales-targets/${String(ownTarget.id)}`,
    writeJson({ targetAmount: 2000 }, 'PATCH'),
  );
  expect(ownUpdate.status).toBe(200);
  expect(await jsonOf(ownUpdate)).toMatchObject({ targetAmount: 2000 });

  // root 改他人目标：200。
  const rootUpdate = await admin.fetch(
    `/sales-targets/${String(otherTarget.id)}`,
    writeJson({ targetAmount: 1500 }, 'PATCH'),
  );
  expect(rootUpdate.status).toBe(200);
}, TIMEOUT);
