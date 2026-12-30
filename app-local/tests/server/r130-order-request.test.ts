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
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-130 第一片端到端：销售订单提请购的来源键、校验、响应三键、审批快照，
 * 以及销售订单详情每行的在途请购数量。全部是真 Postgres；数据一律编造。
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
const PASSWORD = 'R130-request-test-123!';
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);

interface Body extends Row {
  id?: string;
  status?: string;
  docNo?: string;
  approvalId?: string | null;
  salesOrderId?: string | null;
  salesOrderNo?: string | null;
  salesOrderStatus?: string | null;
  salesOrderLineId?: string | null;
  purchaseRequestedQty?: number;
  stockSatisfaction?: Row;
  lines?: Body[];
  items?: Body[];
  data?: Row;
  error?: { reason?: string };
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
  prefix: string,
  roles: readonly string[],
): Promise<{ id: string; email: string; session: TestSession }> {
  const username = `r130${marker()}`;
  const email = `${username}@example.test`;
  void prefix;
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  const id = String((created.data as Body | undefined)?.id ?? created.id ?? '');
  expect(id).not.toBe('');
  return { id, email, session: await signIn(testApp, { username, password: PASSWORD }) };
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

async function pendingTask(session: TestSession): Promise<Row> {
  const body = await expectStatus(
    await session.fetch('/approvals/tasks?scope=pending', get()),
    200,
  );
  const rows = (body.data ?? []) as Row[];
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

test('R-130 服务端：带来源建单与改单落库、响应三键、操作记录理由、列表筛选与审批快照', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r130src-planner', ['planning']);
  const approver = await makeUser(admin, testApp, 'r130src-approver', ['staff']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: itemA, qty: 10 }, { itemId: itemB, qty: 4 }],
  });
  const orderId = String(order.id);
  const orderNo = String(order.orderNo);
  const orderLines = (order.lines ?? []) as Body[];
  const lineA = String(orderLines.find((line) => line.itemId === itemA)!.id);
  const lineB = String(orderLines.find((line) => line.itemId === itemB)!.id);
  const customer = order.customer as Row | undefined;

  const draft = await createDraft(planner.session, department.id, { salesOrderId: orderId });
  expect(draft).toMatchObject({
    status: 'draft',
    salesOrderId: orderId,
    salesOrderNo: orderNo,
    salesOrderStatus: 'draft',
  });
  // 窄引用：不带客户、价格。
  const draftText = JSON.stringify(draft);
  expect(draftText).not.toContain(String(customer?.id ?? 'never-a-customer'));
  expect(draftText).not.toContain(String(customer?.name ?? 'never-a-customer-name'));

  const lined = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(draft.id)}/lines`, write({
      lines: [
        { itemId: itemA, qty: 5, salesOrderLineId: lineA },
        { itemId: itemB, qty: 2, salesOrderLineId: lineB },
      ],
    })),
    200,
  );
  expect(lined.lines).toHaveLength(2);
  expect(lined.lines?.map((line) => line.salesOrderLineId).sort())
    .toEqual([lineA, lineB].sort());

  const storedHeader = await connection.query.selectFrom('purchaseRequests')
    .selectAll().where('id', '=', String(draft.id)).executeTakeFirstOrThrow();
  expect(storedHeader.salesOrderId).toBe(orderId);
  const storedLines = await connection.query.selectFrom('purchaseRequestLines')
    .selectAll().where('requestId', '=', String(draft.id)).execute();
  expect(storedLines.map((line) => line.salesOrderLineId).sort())
    .toEqual([lineA, lineB].sort());

  const logs = await connection.query.selectFrom('operationLogs')
    .selectAll().where('docId', '=', String(draft.id)).execute() as unknown as {
      action: string; reason: string | null; docType: string;
    }[];
  const createLog = logs.find((row) => row.docType === 'purchaseRequests' && row.action === 'create');
  expect(createLog?.reason).toBe(`由销售订单 ${orderNo} 提请购`);

  const listed = await expectStatus(
    await planner.session.fetch(`${PATH}?salesOrderId=${encodeURIComponent(orderId)}&page=1&pageSize=20`, get()),
    200,
  );
  expect(listed.items?.some((row) => row.id === draft.id
    && row.salesOrderId === orderId
    && row.salesOrderNo === orderNo
    && row.salesOrderStatus === 'draft')).toBe(true);
  const foreign = await expectStatus(
    await planner.session.fetch(`${PATH}?salesOrderId=${encodeURIComponent(`NO-${marker()}`)}&page=1&pageSize=20`, get()),
    200,
  );
  expect(foreign.items).toEqual([]);

  // 改单（表头 PATCH）也接受来源键：先建一张无来源草稿再补来源。
  const updatedDraft = await createDraft(planner.session, department.id, { description: '补来源' });
  expect(updatedDraft).toMatchObject({
    salesOrderId: null, salesOrderNo: null, salesOrderStatus: null,
  });
  const patched = await expectStatus(
    await planner.session.fetch(`/purchase-requests/${String(updatedDraft.id)}`, write({
      salesOrderId: orderId,
    }, 'PATCH')),
    200,
  );
  expect(patched).toMatchObject({
    salesOrderId: orderId, salesOrderNo: orderNo, salesOrderStatus: 'draft',
  });

  const submitted = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(draft.id)}/submit`, write()),
    200,
  );
  const approvalId = String(submitted.approvalId ?? '');
  expect(approvalId).not.toBe('');
  const rounds = await connection.query.selectFrom('approvalRounds')
    .selectAll().where('approvalId', '=', approvalId).execute();
  expect(rounds).toHaveLength(1);
  const rawSnapshot = (rounds[0] as unknown as { snapshot: unknown }).snapshot;
  const snapshot = (typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot) as Row;
  expect(snapshot.salesOrderNo).toBe(orderNo);
  expect(snapshot.salesOrderId, '审批快照只带单号，不带订单内部编号').toBeUndefined();
  const snapshotText = JSON.stringify(snapshot);
  expect(snapshotText).not.toContain(String(customer?.id ?? 'never-a-customer'));
  expect(snapshotText).not.toContain(String(customer?.name ?? 'never-a-customer-name'));
  expect(snapshotText).not.toContain(orderId);
}, TIMEOUT);

test('R-130 服务端：订单不存在 / 已取消 / 行不属于这张订单各自被拒；没有窄读授权的账号带来源被拒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r130rej-planner', ['planning']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, planner.id);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const order = await createOrder(admin, 'sales', { lines: [{ itemId: itemA, qty: 10 }] });
  const otherOrder = await createOrder(admin, 'sales', { lines: [{ itemId: itemB, qty: 4 }] });
  const orderId = String(order.id);
  const thisLine = String(((order.lines ?? []) as Body[])[0]!.id);
  const otherLine = String(((otherOrder.lines ?? []) as Body[])[0]!.id);

  const missingOrder = await expectStatus(
    await planner.session.fetch(PATH, write({
      departmentId: department.id, salesOrderId: `NO-${marker()}`,
    })),
    422,
  );
  expect(missingOrder.error?.reason).toBe('PURCHASE_REQUEST_SALES_ORDER_INVALID');

  const cancelled = await createOrder(admin, 'sales', { lines: [{ itemId: itemA, qty: 1 }] });
  const cancelledId = String(cancelled.id);
  await expectStatus(
    await admin.fetch(`/sales-orders/${cancelledId}/cancel`, write()),
    200,
  );
  const cancelledAttempt = await expectStatus(
    await planner.session.fetch(PATH, write({
      departmentId: department.id, salesOrderId: cancelledId,
    })),
    422,
  );
  expect(cancelledAttempt.error?.reason).toBe('PURCHASE_REQUEST_SALES_ORDER_INVALID');

  const draft = await createDraft(planner.session, department.id, { salesOrderId: orderId });
  const wrongLine = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(draft.id)}/lines`, write({
      lines: [{ itemId: itemA, qty: 1, salesOrderLineId: otherLine }],
    })),
    422,
  );
  expect(wrongLine.error?.reason).toBe('PURCHASE_REQUEST_SALES_ORDER_LINE_INVALID');
  const missingLine = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(draft.id)}/lines`, write({
      lines: [{ itemId: itemA, qty: 1, salesOrderLineId: `NO-${marker()}` }],
    })),
    422,
  );
  expect(missingLine.error?.reason).toBe('PURCHASE_REQUEST_SALES_ORDER_LINE_INVALID');

  // 表头没有来源订单却带了来源行：行不可能属于「这张订单」。
  const noSource = await createDraft(planner.session, department.id);
  const lineWithoutOrder = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(noSource.id)}/lines`, write({
      lines: [{ itemId: itemA, qty: 1, salesOrderLineId: thisLine }],
    })),
    422,
  );
  expect(lineWithoutOrder.error?.reason).toBe('PURCHASE_REQUEST_SALES_ORDER_LINE_INVALID');

  const patchInvalid = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(noSource.id)}`, write({
      salesOrderId: cancelledId,
    }, 'PATCH')),
    422,
  );
  expect(patchInvalid.error?.reason).toBe('PURCHASE_REQUEST_SALES_ORDER_INVALID');

  // 角色只有请购单动作、没有任何销售订单窄读：不带来源能建，带来源（建 / 改 / 明细）都 403。
  const { id: noReadId, session: noRead } = await makeRoleUser(
    admin, testApp, 'r130noread',
    [{ resource: { type: 'composite', id: 'purchaseRequests' }, actions: [
      { action: 'view' }, { action: 'create' }, { action: 'update' },
    ] }],
  );
  await createEmployee(connection, noReadId);
  const manual = await expectStatus(
    await noRead.fetch(PATH, write({ departmentId: department.id })),
    201,
  );
  expect(manual.salesOrderId).toBeNull();
  const deniedCreate = await expectStatus(
    await noRead.fetch(PATH, write({ departmentId: department.id, salesOrderId: orderId })),
    403,
  );
  expect(deniedCreate.error?.reason).toBeTypeOf('string');
  const deniedPatch = await noRead.fetch(`${PATH}/${String(manual.id)}`, write({
    salesOrderId: orderId,
  }, 'PATCH'));
  expect(deniedPatch.status).toBe(403);
  const deniedLines = await noRead.fetch(`${PATH}/${String(manual.id)}/lines`, write({
    lines: [{ itemId: itemA, qty: 1, salesOrderLineId: thisLine }],
  }));
  expect(deniedLines.status).toBe(403);

  // 只有销售订单窄读（purchaseOptions）的角色带来源可以建：窄读本身满足要求。
  const { id: narrowId, session: narrow } = await makeRoleUser(
    admin, testApp, 'r130narrow',
    [
      { resource: { type: 'composite', id: 'purchaseRequests' }, actions: [
        { action: 'view' }, { action: 'create' }, { action: 'update' },
      ] },
      { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'purchaseOptions' }] },
    ],
  );
  await createEmployee(connection, narrowId);
  const narrowAccepted = await expectStatus(
    await narrow.fetch(PATH, write({ departmentId: department.id, salesOrderId: orderId })),
    201,
  );
  expect(narrowAccepted.salesOrderId).toBe(orderId);
  expect(narrowAccepted.salesOrderNo).toBe(order.orderNo);
}, TIMEOUT);

test('R-130 服务端：purchaseRequestedQty 计算（作废不算、驳回算、草稿算）且只在销售详情回', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r130qty-planner', ['planning']);
  const approver = await makeUser(admin, testApp, 'r130qty-approver', ['staff']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: itemA, qty: 10 }, { itemId: itemB, qty: 4 }],
  });
  const orderId = String(order.id);
  const orderLines = (order.lines ?? []) as Body[];
  const lineA = String(orderLines.find((line) => line.itemId === itemA)!.id);

  const before = await expectStatus(
    await planner.session.fetch(`/sales-orders/${orderId}`, get()),
    200,
  );
  const beforeLines = (before.lines ?? []) as Body[];
  const beforeLineA = beforeLines.find((line) => line.itemId === itemA)!;
  const beforeLineB = beforeLines.find((line) => line.itemId === itemB)!;
  expect(beforeLineA.stockSatisfaction).toMatchObject({ status: 'shortage', shortageQty: 10 });
  expect(beforeLineA.purchaseRequestedQty).toBe(0);
  expect(beforeLineB.purchaseRequestedQty).toBe(0);

  const makeSourceRequest = async (qty: number): Promise<Body> => {
    const draft = await createDraft(planner.session, department.id, { salesOrderId: orderId });
    await expectStatus(
      await planner.session.fetch(`${PATH}/${String(draft.id)}/lines`, write({
        lines: [{ itemId: itemA, qty, salesOrderLineId: lineA }],
      })),
      200,
    );
    return draft;
  };

  // 草稿：3 件，算在途。
  await makeSourceRequest(3);

  // 驳回：2 件，也算在途。
  const rejected = await makeSourceRequest(2);
  await expectStatus(
    await planner.session.fetch(`${PATH}/${String(rejected.id)}/submit`, write()),
    200,
  );
  const task = await pendingTask(approver.session);
  await expectStatus(
    await approver.session.fetch(`/approvals/tasks/${String(task.id)}/reject`, write({ comment: '数量不对' })),
    200,
  );
  expect((await expectStatus(
    await planner.session.fetch(`${PATH}/${String(rejected.id)}`, get()), 200,
  )).status).toBe('rejected');

  // 作废：4 件，不算。
  const voided = await makeSourceRequest(4);
  const voidResult = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(voided.id)}/void`, write({ reason: '不需要了' })),
    200,
  );
  expect(voidResult.status).toBe('void');

  const after = await expectStatus(
    await planner.session.fetch(`/sales-orders/${orderId}`, get()),
    200,
  );
  const afterLines = (after.lines ?? []) as Body[];
  const afterLineA = afterLines.find((line) => line.itemId === itemA)!;
  const afterLineB = afterLines.find((line) => line.itemId === itemB)!;
  expect(afterLineA.purchaseRequestedQty, '草稿 3 + 驳回 2，作废 4 不算').toBe(5);
  expect(afterLineB.purchaseRequestedQty, '没有关联明细的行是 0').toBe(0);

  // 采购订单详情：没有 stockSatisfaction 也没有 purchaseRequestedQty（同一个开关只给销售详情）。
  const purchaseOrder = await createOrder(admin, 'purchase', {
    lines: [{ itemId: itemA, qty: 2 }],
  });
  const purchaseDetail = await expectStatus(
    await admin.fetch(`/purchase-orders/${String(purchaseOrder.id)}`, get()),
    200,
  );
  const purchaseLine = ((purchaseDetail.lines ?? []) as Body[])[0]!;
  expect('stockSatisfaction' in purchaseLine).toBe(false);
  expect('purchaseRequestedQty' in purchaseLine).toBe(false);
}, TIMEOUT);

test('R-130 服务端：不带来源的建单、改单与明细行为不变；订单取消后来源状态照实显示', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'r130plain-planner', ['planning']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, planner.id);
  const item = await createItem(connection);

  const draft = await createDraft(planner.session, department.id, { description: '普通请购' });
  expect(draft).toMatchObject({
    salesOrderId: null, salesOrderNo: null, salesOrderStatus: null,
  });
  const logs = await connection.query.selectFrom('operationLogs')
    .selectAll().where('docId', '=', String(draft.id)).execute() as unknown as {
      action: string; reason: string | null;
    }[];
  expect(logs.find((row) => row.action === 'create')?.reason ?? null).toBeNull();

  const edited = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(draft.id)}`, write({ description: '改说明' }, 'PATCH')),
    200,
  );
  expect(edited.description).toBe('改说明');
  const lined = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(draft.id)}/lines`, write({
      lines: [{ itemId: item, qty: 2 }],
    })),
    200,
  );
  expect(lined.lines?.[0]).toMatchObject({ salesOrderLineId: null });

  // 订单取消后：请购单不动；详情上来源订单状态照实回 cancelled。
  const order = await createOrder(admin, 'sales', { lines: [{ itemId: item, qty: 3 }] });
  const sourced = await createDraft(planner.session, department.id, {
    salesOrderId: String(order.id),
  });
  await expectStatus(
    await admin.fetch(`/sales-orders/${String(order.id)}/cancel`, write()),
    200,
  );
  const afterCancel = await expectStatus(
    await planner.session.fetch(`${PATH}/${String(sourced.id)}`, get()),
    200,
  );
  expect(afterCancel.status).toBe('draft');
  expect(afterCancel.salesOrderId).toBe(order.id);
  expect(afterCancel.salesOrderNo).toBe(order.orderNo);
  expect(afterCancel.salesOrderStatus).toBe('cancelled');
}, TIMEOUT);
