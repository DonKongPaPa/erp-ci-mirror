// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createEmployee, get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-023 W3-4：报工累计正反例、改草稿重查、重启补报返工良品、不良来源、
 * 不撤销不改数、两人同时过账（真事务行锁），良品率读时算。夹具全部编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
const PASSWORD = 'R023-report-api-123!';

async function seedBom(connection: Parameters<typeof createEmployee>[0], productId: string): Promise<void> {
  await connection.query.insertInto('boms').values({
    id: randomUUID(),
    docNo: `BOM-${unique('R')}`,
    version: '1.0',
    productId,
    isDefault: false,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    status: 'active',
    remark: '',
    createdById: 'r023-work-reports-test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
}

async function makeShopUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  connection: Parameters<typeof createEmployee>[0],
  prefix: string,
): Promise<{ session: TestSession; userId: string; name: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的报工员',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: ['production'] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  const userId = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  expect(userId, '建用户响应应当带 id').not.toBe('');
  await createEmployee(connection, userId);
  return {
    session: await signIn(testApp, { username, password: PASSWORD }),
    userId,
    name: '编造的报工员',
  };
}

interface Fixture {
  readonly workOrderId: string;
  readonly operationId: string;
  readonly shiftId: string;
  readonly defectItemId: string;
  readonly shop: TestSession;
  readonly employeeUserId: string;
}

async function fixture(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  connection: Parameters<typeof createEmployee>[0],
  planQty: number,
): Promise<Fixture> {
  const shop = await makeShopUser(admin, testApp, connection, 'r023worker');
  const productId = randomUUID();
  const operationId = randomUUID();
  await seedBom(connection, productId);
  await connection.query.insertInto('process_routes').values({
    id: randomUUID(),
    docNo: `GY-${unique('R')}`,
    name: '编造的工艺路线',
    productId,
    active: true,
    createdById: 'r023-work-reports-test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
  const created = await admin.fetch('/work-orders', write({
    productId,
    planQty,
    operations: [{ operationId, planQty }],
  }));
  // POST /work-orders 带 operations 必须同时给 processRouteId；没有流程号先被拒绝。
  expect(created.status).toBe(422);
  expect((await jsonOf(created)).error?.reason).toBe('WO_OPERATION_NOT_IN_ROUTE');

  // 用合法流程重建工单：工序从 processRouteSteps 带出。
  const routeId = String((await connection.query.selectFrom('process_routes')
    .select(['id']).where('productId', '=', productId).executeTakeFirstOrThrow()).id);
  await connection.query.insertInto('process_route_steps').values({
    id: randomUUID(), routeId, operationId, stepNo: 1, note: null,
  }).execute();
  const proper = await admin.fetch('/work-orders', write({
    productId, planQty, processRouteId: routeId,
    operations: [{ operationId, planQty }],
  }));
  expect(proper.status, `建工单失败：${await proper.clone().text()}`).toBe(201);
  const properRow = await jsonOf(proper);
  const workOrderId = String(properRow.id);
  expect((await shop.session.fetch(`/work-orders/${workOrderId}/online`, write())).status).toBe(200);

  const shiftId = `shift-${randomUUID().slice(0, 8)}`;
  await connection.query.insertInto('shifts').values({
    id: shiftId, title: '编造的班次', startMinute: 480, endMinute: 1080,
    active: true, sortOrder: 0, createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  const defect = await admin.fetch('/defect-items', write({ name: '编造的不良项' }));
  expect(defect.status).toBe(201);
  return {
    workOrderId,
    operationId: String(((properRow.operations as Row[])[0])!.id),
    shiftId,
    defectItemId: String((await jsonOf(defect)).id),
    shop: shop.session,
    employeeUserId: shop.userId,
  };
}

const reportBody = (f: Fixture, goodQty: number, badQty: number, extra: Row = {}) => ({
  workOrderOperationId: f.operationId,
  shiftId: f.shiftId,
  employeeUserId: f.employeeUserId,
  goodQty,
  badQty,
  ...extra,
});

async function postReport(
  f: Fixture,
  body: Row,
  session: TestSession = f.shop,
): Promise<{ status: number; body: Row }> {
  const created = await session.fetch('/work-reports', write(body));
  if (created.status !== 201) return { status: created.status, body: await jsonOf(created) };
  const id = String((await jsonOf(created)).id);
  const posted = await session.fetch(`/work-reports/${id}/post`, write());
  return { status: posted.status, body: await jsonOf(posted) };
}

test('R-023 W3-4: 80 良 + 20 不良达标；goodRate 服务端算，分母 0 回 0；超报 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, 100);
  const result = await postReport(f, reportBody(f, 80, 20, {
    defectItemId: f.defectItemId, simultaneousComplete: true,
  }));
  expect(result.status, `过账失败：${JSON.stringify(result.body)}`).toBe(200);
  expect(result.body.goodRate).toBe(0.8);
  expect(result.body.employee).toEqual({ userId: f.employeeUserId, name: '编造的报工员' });
  expect(Object.keys(result.body.employee as Row).sort()).toEqual(['name', 'userId']);

  const operation = await connection.query.selectFrom('work_order_operations').selectAll()
    .where('id', '=', f.operationId).executeTakeFirstOrThrow();
  expect(Number(operation.goodQty)).toBe(80);
  expect(Number(operation.badQty)).toBe(20);
  expect(operation.status).toBe('completed');

  // 已累计良品 80，再报 21 件就是 101 > 计划 100。
  const exceed = await f.shop.fetch('/work-reports', write(reportBody(f, 21, 0)));
  expect(exceed.status).toBe(422);
  expect((await jsonOf(exceed)).error?.reason).toBe('REPORT_EXCEED_PLAN');

  // 单条不良 101 件（超过计划数）用另一个未达标的工序验。
  const f2 = await fixture(admin, testApp, connection, 100);
  const badExceed = await f2.shop.fetch('/work-reports', write(reportBody(f2, 1, 101, {
    defectItemId: f2.defectItemId,
  })));
  expect(badExceed.status).toBe(422);
  expect((await jsonOf(badExceed)).error?.reason).toBe('REPORT_QTY_INVALID');
  const zeroGood = await f2.shop.fetch('/work-reports', write(reportBody(f2, 0, 0)));
  expect(zeroGood.status).toBe(422);
  expect((await jsonOf(zeroGood)).error?.reason).toBe('REPORT_QTY_INVALID');
  const negative = await f2.shop.fetch('/work-reports', write(reportBody(f2, -1, 0)));
  expect((await jsonOf(negative)).error?.reason).toBe('REPORT_QTY_INVALID');

  // 读路径：分母为 0 时 goodRate 回 0（不是 null）。直接插一行零数量草稿验读数口径。
  await connection.query.insertInto('work_reports').values({
    id: randomUUID(), docNo: `BG-${unique('R')}`, workOrderId: f.workOrderId,
    workOrderOperationId: f.operationId, shiftId: f.shiftId, employeeUserId: f.employeeUserId,
    goodQty: 0, badQty: 0, status: 'draft', reportedAt: new Date().toISOString(),
    createdById: f.employeeUserId, createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();
  const list = await jsonOf(await f.shop.fetch(`/work-reports?workOrderId=${f.workOrderId}`, get()));
  const zero = (list.items as Row[]).find((row) => row.goodQty === 0 && row.badQty === 0);
  expect(zero, '零数量报工应当出现在列表里').toBeDefined();
  expect(zero?.goodRate).toBe(0);
});

test('R-023 W3-4: 改草稿用库里最新累计重查上限；改成 50 拒绝、改成 30 通过', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, 100);
  const posted = await postReport(f, reportBody(f, 60, 0));
  expect(posted.status).toBe(200);
  const cumulative = await connection.query.selectFrom('work_order_operations').selectAll()
    .where('id', '=', f.operationId).executeTakeFirstOrThrow();
  expect(Number(cumulative.goodQty)).toBe(60);

  const draftResponse = await f.shop.fetch('/work-reports', write(reportBody(f, 40, 0)));
  expect(draftResponse.status).toBe(201);
  const draftId = String((await jsonOf(draftResponse)).id);

  const tooMany = await f.shop.fetch(`/work-reports/${draftId}`, write({ goodQty: 50 }, 'PATCH'));
  expect(tooMany.status).toBe(422);
  expect((await jsonOf(tooMany)).error?.reason).toBe('REPORT_EXCEED_PLAN');
  const afterReject = await connection.query.selectFrom('work_order_operations').selectAll()
    .where('id', '=', f.operationId).executeTakeFirstOrThrow();
  expect(Number(afterReject.goodQty)).toBe(60);

  const ok = await f.shop.fetch(`/work-reports/${draftId}`, write({ goodQty: 30 }, 'PATCH'));
  expect(ok.status, `改草稿失败：${await ok.clone().text()}`).toBe(200);
  expect((await jsonOf(ok)).goodQty).toBe(30);
});

test('R-023 W3-4: 重启后补报返工良品，累计不清零；再报 1 件 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, 100);
  expect((await postReport(f, reportBody(f, 80, 20, {
    defectItemId: f.defectItemId,
  }))).status).toBe(200);
  const reopened = await f.shop.fetch(
    `/work-orders/${f.workOrderId}/operations/${f.operationId}/reopen`, write(),
  );
  expect(reopened.status, `重启失败：${await reopened.clone().text()}`).toBe(200);
  const afterReopen = await jsonOf(reopened);
  const op = ((afterReopen.operations as Row[])[0])!;
  expect(op.reopenCount).toBe(1);
  expect(op.goodQty).toBe(80);
  expect(op.badQty).toBe(20);
  expect(op.status).toBe('online');

  expect((await postReport(f, reportBody(f, 20, 0))).status).toBe(200);
  const full = await connection.query.selectFrom('work_order_operations').selectAll()
    .where('id', '=', f.operationId).executeTakeFirstOrThrow();
  expect(Number(full.goodQty)).toBe(100);
  const exceed = await f.shop.fetch('/work-reports', write(reportBody(f, 1, 0)));
  expect(exceed.status).toBe(422);
  expect((await jsonOf(exceed)).error?.reason).toBe('REPORT_EXCEED_PLAN');
});

test('R-023 W3-4: 不良必须挂品项且品项在用；过账后不能改数、不能删', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, 100);
  const noDefect = await f.shop.fetch('/work-reports', write(reportBody(f, 80, 2)));
  expect(noDefect.status).toBe(422);
  expect((await jsonOf(noDefect)).error?.reason).toBe('REPORT_DEFECT_REQUIRED');

  const inactive = await admin.fetch('/defect-items', write({ name: '停用的不良项' }));
  const inactiveId = String((await jsonOf(inactive)).id);
  expect((await admin.fetch(`/defect-items/${inactiveId}`, write({ active: false }, 'PATCH'))).status)
    .toBe(200);
  const invalid = await f.shop.fetch('/work-reports', write(reportBody(f, 80, 2, {
    defectItemId: inactiveId,
  })));
  expect(invalid.status).toBe(422);
  expect((await jsonOf(invalid)).error?.reason).toBe('REPORT_DEFECT_INVALID');

  const created = await f.shop.fetch('/work-reports', write(reportBody(f, 10, 0)));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await f.shop.fetch(`/work-reports/${id}/post`, write())).status).toBe(200);
  const changePosted = await f.shop.fetch(`/work-reports/${id}`, write({ goodQty: 11 }, 'PATCH'));
  expect(changePosted.status).toBe(422);
  expect((await jsonOf(changePosted)).error?.reason).toBe('REPORT_NOT_DRAFT');
  expect((await f.shop.fetch(`/work-reports/${id}/post`, write())).status).toBe(422);
  expect([404, 405]).toContain(
    (await f.shop.fetch(`/work-reports/${id}`, {
      method: 'DELETE', headers: { origin: 'http://localhost' },
    })).status,
  );
});

test('R-023 W3-4: 两人同时过账，工单工序只累计一次，超出的那笔 422（真事务）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, 100);
  const second = await makeShopUser(admin, testApp, connection, 'r023worker2');
  const firstDraft = await f.shop.fetch('/work-reports', write(reportBody(f, 60, 0)));
  const secondDraft = await second.session.fetch('/work-reports', write(reportBody(f, 60, 0, {
    employeeUserId: second.userId,
  })));
  expect(firstDraft.status).toBe(201);
  expect(secondDraft.status).toBe(201);
  const firstId = String((await jsonOf(firstDraft)).id);
  const secondId = String((await jsonOf(secondDraft)).id);

  const results = await Promise.allSettled([
    f.shop.fetch(`/work-reports/${firstId}/post`, write()),
    second.session.fetch(`/work-reports/${secondId}/post`, write()),
  ]);
  const statuses = results.map((result) =>
    result.status === 'fulfilled' ? result.value.status : -1);
  expect(statuses.filter((status) => status === 200)).toHaveLength(1);
  expect(statuses.filter((status) => status === 422)).toHaveLength(1);

  const operation = await connection.query.selectFrom('work_order_operations').selectAll()
    .where('id', '=', f.operationId).executeTakeFirstOrThrow();
  expect(Number(operation.goodQty)).toBe(60);
  const posted = await connection.query.selectFrom('work_reports').selectAll()
    .where('workOrderOperationId', '=', f.operationId).execute();
  expect(posted.filter((row) => row.status === 'posted')).toHaveLength(1);
});

test('R-023 W3-4: 报工员工取会话身份，不许代报；root 例外', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, 100);
  const other = await makeShopUser(admin, testApp, connection, 'r023delegate');
  const countReports = async () =>
    (await connection.query.selectFrom('work_reports').selectAll()
      .where('workOrderOperationId', '=', f.operationId).execute()).length;

  // 普通用户传别人的编号：422，库里没有多出报工。
  const before = await countReports();
  const proxy = await f.shop.fetch('/work-reports', write(reportBody(f, 1, 0, {
    employeeUserId: other.userId,
  })));
  expect(proxy.status, `代报应当 422：${await proxy.clone().text()}`).toBe(422);
  expect((await jsonOf(proxy)).error?.reason).toBe('REPORT_EMPLOYEE_MISMATCH');
  expect(await countReports()).toBe(before);

  // 传自己的编号：201，记在自己名下。
  const own = await f.shop.fetch('/work-reports', write(reportBody(f, 1, 0, {
    employeeUserId: f.employeeUserId,
  })));
  expect(own.status).toBe(201);
  const ownBody = await jsonOf(own);
  expect(ownBody.employee).toEqual({ userId: f.employeeUserId, name: '编造的报工员' });
  const ownId = String(ownBody.id);

  // 不传 employeeUserId：201，取会话身份。
  const omittedBody: Row = {
    workOrderOperationId: f.operationId, shiftId: f.shiftId, goodQty: 1, badQty: 0,
  };
  const omitted = await f.shop.fetch('/work-reports', write(omittedBody));
  expect(omitted.status).toBe(201);
  expect((await jsonOf(omitted)).employee.userId).toBe(f.employeeUserId);

  // 草稿 PATCH 同样不许改成别人；body 里的会话类字段一律忽略。
  const patchProxy = await f.shop.fetch(`/work-reports/${ownId}`, write({
    employeeUserId: other.userId,
  }, 'PATCH'));
  expect(patchProxy.status).toBe(422);
  expect((await jsonOf(patchProxy)).error?.reason).toBe('REPORT_EMPLOYEE_MISMATCH');
  const patchActor = await f.shop.fetch(`/work-reports/${ownId}`, write({
    employeeUserId: f.employeeUserId, actorId: other.userId, createdById: other.userId,
  }, 'PATCH'));
  expect(patchActor.status).toBe(200);
  expect((await jsonOf(patchActor)).employee.userId).toBe(f.employeeUserId);

  // root（不受限权限集指派人）替别人报：201，记在别人名下，createdById 仍取会话。
  const rootProxy = await admin.fetch('/work-reports', write(reportBody(f, 1, 0, {
    employeeUserId: other.userId,
  })));
  expect(rootProxy.status).toBe(201);
  const rootBody = await jsonOf(rootProxy);
  expect(rootBody.employee.userId).toBe(other.userId);
  const row = await connection.query.selectFrom('work_reports').selectAll()
    .where('id', '=', String(rootBody.id)).executeTakeFirstOrThrow();
  expect(String(row.employeeUserId)).toBe(other.userId);
  expect(String(row.createdById)).not.toBe(other.userId);
});

test('R-023 W3-4: 详情回包补四个窄摘要，形状逐项钉住且不带金额/客户/邮箱手机', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, 100);
  // 工序名来自 operations 基表；夹具只建了工序行，这里补一行带编造名字的基表记录。
  // f.operationId 是工单工序行的 id，基表 id 要从行上的 operationId 取。
  const line = await connection.query.selectFrom('work_order_operations').selectAll()
    .where('id', '=', f.operationId).executeTakeFirstOrThrow();
  await connection.query.insertInto('operations').values({
    id: String(line.operationId),
    code: `OP-${unique('R')}`,
    name: '编造的工序',
    sortOrder: 1,
    displayStatus: 'active',
    active: true,
    createdById: f.employeeUserId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).execute();

  const created = await f.shop.fetch('/work-reports', write(reportBody(f, 5, 1, {
    defectItemId: f.defectItemId,
  })));
  expect(created.status, `建报工失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);
  const response = await f.shop.fetch(`/work-reports/${id}`, get());
  expect(response.status).toBe(200);
  const body = await jsonOf(response);

  // 原有键原样保留。
  for (const key of [
    'id', 'docNo', 'workOrderId', 'workOrderOperationId', 'shiftId', 'employee',
    'goodQty', 'badQty', 'goodRate', 'defectItemId', 'simultaneousComplete',
    'status', 'reportedAt', 'createdAt', 'updatedAt',
  ]) {
    expect(body, `原有键 ${key} 丢失`).toHaveProperty(key);
  }

  // 四个摘要键的形状逐项钉住，不多带任何字段类别。
  expect(body.workOrder).toEqual({ id: f.workOrderId, docNo: expect.any(String) });
  expect(Object.keys(body.workOrder as Row).sort()).toEqual(['docNo', 'id']);
  expect(body.operation).toEqual({ id: f.operationId, stepNo: 1, name: '编造的工序' });
  expect(Object.keys(body.operation as Row).sort()).toEqual(['id', 'name', 'stepNo']);
  expect(body.shift).toEqual({ id: f.shiftId, title: '编造的班次' });
  expect(Object.keys(body.shift as Row).sort()).toEqual(['id', 'title']);
  const defectItems = body.defectItems as Row[];
  expect(defectItems).toHaveLength(1);
  expect(defectItems[0]!.defectItem).toEqual({
    id: f.defectItemId, code: expect.any(String), name: '编造的不良项',
  });
  expect(Object.keys(defectItems[0]!.defectItem as Row).sort()).toEqual([
    'code', 'id', 'name',
  ]);

  // 回包全文不出现工价、销售订单与客户、邮箱手机。
  const text = JSON.stringify(body);
  expect(text).not.toContain('unitPrice');
  expect(text).not.toContain('salesOrder');
  expect(text).not.toContain('orderNo');
  expect(text).not.toContain('customer');
  expect(text).not.toContain('@example.test');
  expect(text).not.toContain('email');
  expect(text).not.toContain('phone');
});

test('R-023 复刻补齐: POST 忽略请求体里的 inspectionStatus；无授权者 403 且回包无 items', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, 100);
  const created = await f.shop.fetch('/work-reports', write(
    reportBody(f, 5, 0, { inspectionStatus: 'inspected' }),
  ));
  expect(created.status, `建报工失败：${await created.clone().text()}`).toBe(201);
  const row = await jsonOf(created);
  // schema 不收这个键：普通报工不能自称「已质检」。
  expect(row.inspectionStatus ?? null).toBe(null);

  const username = unique('r023outsider');
  const made = await admin.fetch('/users', write({
    name: '编造的局外人',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [] },
  }));
  expect(made.status).toBe(201);
  const outsider = await signIn(testApp, { username, password: PASSWORD });
  const denied = await outsider.fetch('/work-reports', get());
  expect(denied.status).toBe(403);
  expect(await jsonOf(denied)).not.toHaveProperty('items');
});
