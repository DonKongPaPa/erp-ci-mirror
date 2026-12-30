// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  get,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { REVIEW_FACTORS, type Factor } from '../../server/providers/order-reviews.js';

/**
 * R-130 补记（需求日期与转单带交期）端到端：新列带来的默认值、显式覆盖、
 * 列表与详情响应、转采购订单头与行、审批快照、操作记录与两类反例。
 * 全部真 Postgres；数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PATH = '/purchase-requests';
const TIMEOUT = 30_000;
const PASSWORD = 'R130-required-test-123!';
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);

interface Body extends Row {
  id?: string;
  status?: string;
  docNo?: string;
  approvalId?: string | null;
  convertedOrderId?: string | null;
  requiredDate?: string | null;
  salesOrderId?: string | null;
  purchaseOrderId?: string;
  latestDeliveryDate?: string | null;
  lines?: Body[];
  items?: Body[];
  data?: Row;
  error?: { reason?: string; message?: string; fieldViolations?: Row[] };
}

async function bodyOf(response: Response): Promise<Body & { _text: string }> {
  const text = await response.text();
  let parsed: Body;
  try {
    parsed = JSON.parse(text) as Body;
  } catch {
    parsed = { raw: text };
  }
  return { ...parsed, _text: text };
}

async function expectStatus(
  response: Response,
  status: number,
): Promise<Body & { _text: string }> {
  const body = await bodyOf(response);
  expect(response.status, `期望 ${status}，实际 ${response.status}：${body._text}`).toBe(status);
  return body;
}

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `r130rd${marker()}`;
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  const body = await expectStatus(created, 201);
  const id = String((body.data as Body | undefined)?.id ?? body.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(testApp, { username, password: PASSWORD }) };
}

async function makeDepartment(
  admin: TestSession,
  connection: Parameters<typeof createItem>[0],
  managerId: string,
): Promise<{ id: string; code: string }> {
  const tag = unique('DEPT');
  const created = await expectStatus(
    await admin.fetch('/departments', write({ title: `请购部${tag}`, code: tag, kind: 'department' })),
    201,
  );
  const data = (created.data ?? {}) as Body;
  const id = String(data.id ?? '');
  expect(id).not.toBe('');
  await connection.query.updateTable('departments')
    .set({ managerId, active: true }).where('id', '=', id).execute();
  return { id, code: tag };
}

const fiveFactors = (): { factor: Factor; conclusion: string; note: string }[] =>
  REVIEW_FACTORS.map((factor) => ({
    factor, conclusion: `编造结论-${factor}`, note: `编造备注-${factor}`,
  }));

async function confirmReview(
  planner: TestSession,
  salesOrderId: string,
  reviewerUserId: string,
  confirmedDeliveryDate: string,
): Promise<void> {
  const draft = await expectStatus(
    await planner.fetch('/order-reviews', write({
      salesOrderId,
      reviewerUserId,
      lines: fiveFactors(),
    })),
    201,
  );
  await expectStatus(
    await planner.fetch(`/order-reviews/${String(draft.id)}/submit`, write()),
    200,
  );
  await expectStatus(
    await planner.fetch(`/order-reviews/${String(draft.id)}/confirm`, write({
      confirmedDeliveryDate,
    })),
    200,
  );
}

async function createDraft(
  session: TestSession,
  departmentId: string,
  extra: Record<string, unknown> = {},
): Promise<Body> {
  const body = await expectStatus(
    await session.fetch(PATH, write({ departmentId, ...extra })),
    201,
  );
  expect(body.status).toBe('draft');
  return body;
}

/** 建单、提一行、提交、部门主管批完，得到一张可转单的已批准请购单。 */
async function approvedRequest(
  planner: TestSession,
  approver: TestSession,
  departmentId: string,
  itemId: string,
  extra: Record<string, unknown>,
): Promise<Body> {
  const draft = await createDraft(planner, departmentId, extra);
  await expectStatus(
    await planner.fetch(`${PATH}/${String(draft.id)}/lines`, write({
      lines: [{ itemId, qty: 2 }],
    })),
    200,
  );
  const submitted = await expectStatus(
    await planner.fetch(`${PATH}/${String(draft.id)}/submit`, write()),
    200,
  );
  const tasks = await expectStatus(
    await approver.fetch('/approvals/tasks?scope=pending', get()),
    200,
  );
  const task = ((tasks.data ?? []) as Row[]).find(
    (row) => String(row.approvalId) === String(submitted.approvalId),
  );
  expect(task, '应能找到这张请购单的待办').toBeDefined();
  await expectStatus(
    await approver.fetch(`/approvals/tasks/${String(task!.id)}/approve`, write({ comment: '同意' })),
    200,
  );
  return submitted;
}

const dayOf = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  return new Date(value as string | Date).toISOString().slice(0, 10);
};

test('带来源新建：默认取已确认评审的交期；传了值以传的为准；列表与详情回 requiredDate', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, ['planning']);
  const approver = await makeUser(admin, testApp, ['staff']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    orderDate: '2026-12-01',
    lines: [{ itemId: item, qty: 10, deliveryDate: '2026-12-30' }],
  });
  const orderId = String(order.id);
  await confirmReview(planner.session, orderId, planner.id, '2026-12-29');

  // 没传 requiredDate：默认取最新一条已确认评审的确认交期（不是订单的最迟到货日）。
  const auto = await createDraft(planner.session, department.id, { salesOrderId: orderId });
  expect(auto.requiredDate).toBe('2026-12-29');
  const storedAuto = await connection.query.selectFrom('purchaseRequests')
    .selectAll().where('id', '=', String(auto.id)).executeTakeFirstOrThrow();
  expect(dayOf(storedAuto.requiredDate)).toBe('2026-12-29');

  const detail = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(auto.id)}`, get()),
    200,
  );
  expect(detail.requiredDate).toBe('2026-12-29');
  const listed = await expectStatus(
    await planner.session.fetch(`${PATH}?page=1&pageSize=20`, get()),
    200,
  );
  expect((listed.items ?? []).find((row) => row.id === auto.id)?.requiredDate).toBe('2026-12-29');

  // 显式传 requiredDate：以传的为准（带来源也一样）。
  const explicit = await createDraft(planner.session, department.id, {
    salesOrderId: orderId,
    requiredDate: '2026-12-20',
  });
  expect(explicit.requiredDate).toBe('2026-12-20');

  // 改草稿可改需求日期，前后值进操作记录。
  const patched = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(auto.id)}`, write({
      requiredDate: '2026-12-25',
    }, 'PATCH')),
    200,
  );
  expect(patched.requiredDate).toBe('2026-12-25');
  const logs = await connection.query.selectFrom('operationLogs')
    .selectAll().where('docId', '=', String(auto.id)).execute() as unknown as {
      docType: string; action: string; changeSummary: unknown;
    }[];
  const updateLog = logs.find(
    (row) => row.docType === 'purchaseRequests' && row.action === 'update',
  );
  expect(updateLog, '改草稿应写一行操作记录').toBeDefined();
  const summary = typeof updateLog!.changeSummary === 'string'
    ? JSON.parse(updateLog!.changeSummary) as { changed: Row[] }
    : updateLog!.changeSummary as { changed: Row[] };
  expect(summary.changed).toEqual(expect.arrayContaining([
    { field: 'requiredDate', before: '2026-12-29', after: '2026-12-25' },
  ]));
}, TIMEOUT);

test('没有评审读权限的账号带来源新建：服务端仍按确认交期 / 最迟到货日算默认值', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, ['planning']);
  const approver = await makeUser(admin, testApp, ['staff']);
  // staff 给 purchaseRequests.create，purchase 给 salesOrders.purchaseOptions；两者都没有 orderReviews.view。
  const requester = await makeUser(admin, testApp, ['staff', 'purchase']);
  await createEmployee(connection, planner.id);
  await createEmployee(connection, requester.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await createItem(connection);

  const order = await createOrder(admin, 'sales', {
    orderDate: '2026-12-01',
    lines: [{ itemId: item, qty: 10, deliveryDate: '2026-12-30' }],
  });
  const orderId = String(order.id);
  await confirmReview(planner.session, orderId, planner.id, '2026-12-29');
  const denied = await requester.session.fetch(
    `/order-reviews?salesOrderId=${orderId}`,
    get(),
  );
  expect(denied.status, '该账号不应有评审读权限').toBe(403);

  const withReview = await createDraft(requester.session, department.id, { salesOrderId: orderId });
  expect(withReview.requiredDate).toBe('2026-12-29');
  const stored = await connection.query.selectFrom('purchaseRequests')
    .selectAll().where('id', '=', String(withReview.id)).executeTakeFirstOrThrow();
  expect(dayOf(stored.requiredDate)).toBe('2026-12-29');

  const datedOrder = await createOrder(admin, 'sales', {
    orderDate: '2026-12-01',
    lines: [{ itemId: item, qty: 2, deliveryDate: '2026-12-30' }],
  });
  const fallback = await createDraft(requester.session, department.id, {
    salesOrderId: String(datedOrder.id),
  });
  expect(fallback.requiredDate).toBe('2026-12-30');
}, TIMEOUT);

test('没有已确认评审：默认取订单最迟到货日；两者都没有留空；手工新建可填可改', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, ['planning']);
  const approver = await makeUser(admin, testApp, ['staff']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await createItem(connection);

  const datedOrder = await createOrder(admin, 'sales', {
    orderDate: '2026-12-01',
    lines: [{ itemId: item, qty: 3, deliveryDate: '2026-12-30' }],
  });
  const fallback = await createDraft(planner.session, department.id, {
    salesOrderId: String(datedOrder.id),
  });
  expect(fallback.requiredDate).toBe('2026-12-30');

  const blankOrder = await createOrder(admin, 'sales', {
    orderDate: '2026-12-01',
    lines: [{ itemId: item, qty: 3 }],
  });
  const blank = await createDraft(planner.session, department.id, {
    salesOrderId: String(blankOrder.id),
  });
  expect(blank.requiredDate).toBeNull();
  const filled = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(blank.id)}`, write({
      requiredDate: '2026-12-27',
    }, 'PATCH')),
    200,
  );
  expect(filled.requiredDate).toBe('2026-12-27');

  // 手工新建（不带来源）：需求日期为空，可填、可改、可清空。
  const manual = await createDraft(planner.session, department.id);
  expect(manual.requiredDate).toBeNull();
  const set = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(manual.id)}`, write({
      requiredDate: '2026-12-28',
    }, 'PATCH')),
    200,
  );
  expect(set.requiredDate).toBe('2026-12-28');
  const changed = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(manual.id)}`, write({
      requiredDate: '2026-12-29',
    }, 'PATCH')),
    200,
  );
  expect(changed.requiredDate).toBe('2026-12-29');
  const cleared = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(manual.id)}`, write({
      requiredDate: null,
    }, 'PATCH')),
    200,
  );
  expect(cleared.requiredDate).toBeNull();
}, TIMEOUT);

test('转采购订单：头的 latestDeliveryDate 与行 deliveryDate 都写需求日期；为空则两处仍为空', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, ['planning']);
  const approver = await makeUser(admin, testApp, ['staff']);
  const buyer = await makeUser(admin, testApp, ['purchase']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await createItem(connection);

  const withDate = await approvedRequest(planner.session, approver.session, department.id, item, {
    requiredDate: '2026-12-29',
  });
  const converted = await expectStatus(
    await buyer.session.fetch(`${PATH}/${String(withDate.id)}/create-order`, write()),
    200,
  );
  const order = await expectStatus(
    await admin.fetch(`/purchase-orders/${String(converted.purchaseOrderId)}`, get()),
    200,
  );
  expect(order.latestDeliveryDate).toBe('2026-12-29');
  expect((order.lines ?? []).length).toBeGreaterThan(0);
  expect((order.lines ?? []).every((line) => line.deliveryDate === '2026-12-29')).toBe(true);

  const withoutDate = await approvedRequest(planner.session, approver.session, department.id, item, {});
  const convertedBlank = await expectStatus(
    await buyer.session.fetch(`${PATH}/${String(withoutDate.id)}/create-order`, write()),
    200,
  );
  const blankOrder = await expectStatus(
    await admin.fetch(`/purchase-orders/${String(convertedBlank.purchaseOrderId)}`, get()),
    200,
  );
  expect(blankOrder.latestDeliveryDate).toBeNull();
  expect((blankOrder.lines ?? []).length).toBeGreaterThan(0);
  expect((blankOrder.lines ?? []).every((line) => line.deliveryDate === null)).toBe(true);
}, TIMEOUT);

test('审批快照带 requiredDate（空为 null）；建单与改单操作记录里有它', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, ['planning']);
  const approver = await makeUser(admin, testApp, ['staff']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await createItem(connection);

  const withDate = await createDraft(planner.session, department.id, {
    requiredDate: '2026-12-29',
  });
  const createLogs = await connection.query.selectFrom('operationLogs')
    .selectAll().where('docId', '=', String(withDate.id)).execute() as unknown as {
      docType: string; action: string; changeSummary: unknown;
    }[];
  const createLog = createLogs.find(
    (row) => row.docType === 'purchaseRequests' && row.action === 'create',
  );
  expect(createLog, '建单应写一行操作记录').toBeDefined();
  const createSummary = typeof createLog!.changeSummary === 'string'
    ? JSON.parse(createLog!.changeSummary) as { changed: Row[] }
    : createLog!.changeSummary as { changed: Row[] };
  expect(createSummary.changed).toEqual(expect.arrayContaining([
    { field: 'requiredDate', after: '2026-12-29' },
  ]));

  await expectStatus(
    await planner.session.fetch(`${PATH}/${String(withDate.id)}/lines`, write({
      lines: [{ itemId: item, qty: 2 }],
    })),
    200,
  );
  const submitted = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(withDate.id)}/submit`, write()),
    200,
  );
  const rounds = await connection.query.selectFrom('approvalRounds')
    .selectAll().where('approvalId', '=', String(submitted.approvalId)).execute();
  expect(rounds).toHaveLength(1);
  const rawSnapshot = (rounds[0] as unknown as { snapshot: unknown }).snapshot;
  const snapshot = typeof rawSnapshot === 'string'
    ? JSON.parse(rawSnapshot) as Row
    : rawSnapshot as Row;
  expect(snapshot.requiredDate).toBe('2026-12-29');

  const blank = await createDraft(planner.session, department.id);
  await expectStatus(
    await planner.session.fetch(`${PATH}/${String(blank.id)}/lines`, write({
      lines: [{ itemId: item, qty: 1 }],
    })),
    200,
  );
  const blankSubmitted = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(blank.id)}/submit`, write()),
    200,
  );
  const blankRounds = await connection.query.selectFrom('approvalRounds')
    .selectAll().where('approvalId', '=', String(blankSubmitted.approvalId)).execute();
  const blankRaw = (blankRounds[0] as unknown as { snapshot: unknown }).snapshot;
  const blankSnapshot = typeof blankRaw === 'string'
    ? JSON.parse(blankRaw) as Row
    : blankRaw as Row;
  expect('requiredDate' in blankSnapshot).toBe(true);
  expect(blankSnapshot.requiredDate).toBeNull();
}, TIMEOUT);

test('反例：非法日历日期 400（requestDate 同口径）；已提交的改需求日期 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, ['planning']);
  const approver = await makeUser(admin, testApp, ['staff']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await createItem(connection);

  const invalidCreate = await expectStatus(
    await planner.session.fetch(PATH, write({
      departmentId: department.id,
      requiredDate: '2026-13-45',
    })),
    400,
  );
  expect(invalidCreate.error?.reason).toBe('INVALID_INPUT');
  expect(invalidCreate.error?.message).toBe('The request contains invalid fields.');
  expect(invalidCreate.error?.fieldViolations ?? []).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: 'requiredDate',
        description: 'Invalid date',
        reason: 'custom',
      }),
    ]),
  );
  const invalidRequestDate = await expectStatus(
    await planner.session.fetch(PATH, write({
      departmentId: department.id,
      requestDate: '2026-13-45',
    })),
    400,
  );
  expect(invalidRequestDate.error?.reason).toBe('INVALID_INPUT');

  const draft = await createDraft(planner.session, department.id);
  const invalidPatch = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(draft.id)}`, write({
      requiredDate: '2026-13-45',
    }, 'PATCH')),
    400,
  );
  expect(invalidPatch.error?.reason).toBe('INVALID_INPUT');

  await expectStatus(
    await planner.session.fetch(`${PATH}/${String(draft.id)}/lines`, write({
      lines: [{ itemId: item, qty: 2 }],
    })),
    200,
  );
  await expectStatus(
    await planner.session.fetch(`${PATH}/${String(draft.id)}/submit`, write()),
    200,
  );
  const locked = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(draft.id)}`, write({
      requiredDate: '2026-12-29',
    }, 'PATCH')),
    422,
  );
  expect(locked.error?.reason).toBe('PURCHASE_REQUEST_NOT_EDITABLE');
  const stored = await connection.query.selectFrom('purchaseRequests')
    .select('requiredDate').where('id', '=', String(draft.id)).executeTakeFirstOrThrow();
  expect(dayOf(stored.requiredDate)).toBeNull();
}, TIMEOUT);
