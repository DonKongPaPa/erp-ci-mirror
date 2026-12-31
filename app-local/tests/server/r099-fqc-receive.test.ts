// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createWarehouse,
  get,
  jsonOf,
  makeRoleUser,
  ORIGIN,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-099：完工检验顺序 报工 → FQC → 合格入库。
 * 全部断言在真 Postgres 上跑；工单、人员、物料、批次全部编造。
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R099-fqc-receive-123!';
type App = Parameters<typeof signIn>[0];
type Conn = DatabaseConnection;

const writeWithKey = (body: unknown, key: string, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': key,
  },
  body: JSON.stringify(body),
});

async function roleUser(
  admin: TestSession,
  app: App,
  prefix: string,
  role: string,
): Promise<{ session: TestSession; id: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status).toBe(201);
  const id = String(((await jsonOf(created)).data as Row | undefined)?.id ?? '');
  expect(id).not.toBe('');
  return { session: await signIn(app, { username, password: PASSWORD }), id };
}

async function seedShift(connection: Conn): Promise<string> {
  const id = `shift-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  await connection.query.insertInto('shifts').values({
    id, title: '编造的班次', startMinute: 480, endMinute: 1080,
    active: true, sortOrder: 0, createdAt: now, updatedAt: now,
  }).execute();
  return id;
}

interface SeededOrder {
  readonly workOrderId: string;
  readonly operationIds: readonly string[];
}

/** 直接落一张已上线工单与若干工序；报工仍走真端点，让过账累计写回工序行。 */
async function seedWorkOrder(
  connection: Conn,
  productId: string,
  options: {
    readonly status?: string;
    readonly operations?: readonly { stepNo: number; goodQty?: number }[];
  } = {},
): Promise<SeededOrder> {
  const knex = await connection.client<Knex>();
  const workOrderId = randomUUID();
  const now = new Date().toISOString();
  await knex('work_orders').insert({
    id: workOrderId,
    doc_no: `GD-${unique('R099')}`,
    product_id: productId,
    plan_qty: 100,
    locked_bom_id: `bom-${workOrderId}`,
    locked_bom_version: '1.0',
    status: options.status ?? 'online',
    remark: '',
    created_by_id: 'r099-test',
    created_at: now,
    updated_at: now,
  });
  const operations = options.operations ?? [{ stepNo: 1 }, { stepNo: 2 }];
  const operationIds: string[] = [];
  for (const operation of operations) {
    const id = randomUUID();
    operationIds.push(id);
    await knex('work_order_operations').insert({
      id,
      work_order_id: workOrderId,
      operation_id: `op-${randomUUID().slice(0, 8)}`,
      step_no: operation.stepNo,
      plan_qty: 100,
      good_qty: operation.goodQty ?? 0,
      bad_qty: 0,
      reopen_count: 0,
      status: 'online',
    });
  }
  return { workOrderId, operationIds };
}

async function postGood(
  production: TestSession,
  workOrderOperationId: string,
  shiftId: string,
  employeeUserId: string,
  goodQty: number,
  badQty = 0,
): Promise<void> {
  const created = await production.fetch('/work-reports', write({
    workOrderOperationId,
    shiftId,
    employeeUserId,
    goodQty,
    badQty,
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  const posted = await production.fetch(`/work-reports/${id}/post`, write());
  expect(posted.status).toBe(200);
}

const balanceOf = async (
  connection: Conn,
  itemId: string,
  warehouseId: string,
): Promise<number> => {
  const row = await connection.repository<Row>('stockBalances').findOne({
    filter: { itemId, warehouseId, batchNo: '' },
  });
  return row === undefined ? 0 : Number(row.qty);
};

const logsOf = async (connection: Conn, requestId: string): Promise<Row[]> => {
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.filter((row) => String(row.requestId) === requestId) as unknown as Row[];
};

const fqcOrdersOf = async (connection: Conn, workOrderId: string): Promise<Row[]> => {
  const rows = await connection.query.selectFrom('inspectionOrders').selectAll().execute();
  return rows.filter((row) =>
    row.scene === 'fqc' && row.sourceId === workOrderId) as unknown as Row[];
};

const receiptsOf = async (connection: Conn, workOrderId: string): Promise<Row[]> => {
  const rows = await connection.query.selectFrom('stockDocs').selectAll().execute();
  return rows.filter((row) =>
    row.workOrderId === workOrderId && row.reason === 'production_receipt') as unknown as Row[];
};

const fqcReceiptOf = async (
  session: TestSession,
  workOrderId: string,
): Promise<Row> => {
  const detail = await jsonOf(await session.fetch(`/work-orders/${workOrderId}`, get()));
  const summary = detail.fqcReceipt as Row | undefined;
  expect(summary, '工单详情必须带 fqcReceipt 摘要').toBeDefined();
  return summary!;
};

const expectReadyMatchesBlockers = (summary: Row): void => {
  const blockers = summary.blockers;
  expect(Array.isArray(blockers), 'fqcReceipt.blockers 必须是数组').toBe(true);
  expect(summary.ready, 'ready 必须等价于 blockers 为空').toBe(
    (blockers as unknown[]).length === 0,
  );
};

interface Fixture {
  readonly shop: TestSession;
  readonly shopId: string;
  readonly inspector: TestSession;
  readonly inspectorId: string;
  readonly keeper: TestSession;
  readonly admin: TestSession;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly shiftId: string;
  readonly order: SeededOrder;
}

async function fixture(
  admin: TestSession,
  app: App,
  connection: Conn,
  options: {
    readonly operations?: readonly { stepNo: number; goodQty?: number }[];
  } = {},
): Promise<Fixture> {
  const shop = await roleUser(admin, app, 'r099shop', 'production');
  await createEmployee(connection, shop.id);
  const inspector = await roleUser(admin, app, 'r099ins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const keeper = await roleUser(admin, app, 'r099keep', 'warehouse');
  const itemId = await createItem(connection);
  const warehouseId = String((await createWarehouse(admin)).id);
  const shiftId = await seedShift(connection);
  const order = await seedWorkOrder(connection, itemId, options);
  return {
    shop: shop.session,
    shopId: shop.id,
    inspector: inspector.session,
    inspectorId: inspector.id,
    keeper: keeper.session,
    admin,
    itemId,
    warehouseId,
    shiftId,
    order,
  };
}

/** 末道工序报工过账；有前置工序时也报一批，确保一步入口只看末道工序累计良品。 */
async function reportLast(
  f: Fixture,
  lastGood: number,
  firstGood = 0,
): Promise<void> {
  const first = f.order.operationIds[0]!;
  const last = f.order.operationIds[f.order.operationIds.length - 1]!;
  if (f.order.operationIds.length > 1 && firstGood > 0) {
    await postGood(f.shop, first, f.shiftId, f.shopId, firstGood);
  }
  await postGood(f.shop, last, f.shiftId, f.shopId, lastGood);
}

test('一步做完：报表良品建合格 FQC、挂 FQC 的生产入库单过账、库存与操作记录正确', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 80, 40);

  // R-099 设计更正：只认最窄动作 workOrders.fqcAndReceive，不需要旧的检验单创建与入库过账动作。
  const operator = await makeRoleUser(admin, testApp, 'r099op', [
    { resource: { type: 'composite', id: 'workOrders' }, actions: [{ action: 'fqcAndReceive' }] },
  ]);

  const before = await balanceOf(connection, f.itemId, f.warehouseId);
  const key = `${Date.now()}.${randomUUID()}`;
  const response = await operator.session.fetch(
    `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
    writeWithKey({ warehouseId: f.warehouseId }, key),
  );
  expect(response.status).toBe(201);
  const result = await jsonOf(response);
  expect(String(result.inspectionId ?? '')).not.toBe('');
  expect(String(result.stockDocId ?? '')).not.toBe('');

  const inspection = await jsonOf(
    await admin.fetch(`/inspections/${String(result.inspectionId)}`, get()),
  );
  expect(inspection).toMatchObject({
    scene: 'fqc', sourceId: f.order.workOrderId, status: 'passed', verdict: 'pass',
  });
  expect((inspection.workOrder as Row).id).toBe(f.order.workOrderId);
  expect(inspection.stockDoc).toBeNull();
  const inspectionLine = (inspection.lines as Row[])[0]!;
  expect(inspectionLine).toMatchObject({
    itemId: f.itemId, receivedQty: 80, inspectionQty: 80, qualifiedQty: 80, releasableQty: 80,
  });
  expect((inspection.inspector as Row).userId).toBe(operator.id);

  const doc = await jsonOf(
    await admin.fetch(`/stock-docs/${String(result.stockDocId)}`, get()),
  );
  expect(doc).toMatchObject({
    docType: 'in', reason: 'production_receipt', status: 'posted',
    workOrderId: f.order.workOrderId, fqcInspectionId: String(result.inspectionId),
  });
  expect((doc.lines as Row[])[0]).toMatchObject({ itemId: f.itemId, qty: 80 });
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(before + 80);

  // 操作记录：FQC 创建、入库过账各一条，动作码沿用现有 create / post（界面词条有中文）。
  const logs = await logsOf(connection, key);
  const actions = logs.map((row) => `${String(row.docType)}:${String(row.action)}`).sort();
  expect(actions).toEqual(['inspectionOrders:create', 'stockDocs:post']);
  expect(logs.find((row) => row.docType === 'stockDocs')?.docId).toBe(String(result.stockDocId));
  expect(logs.find((row) => row.docType === 'inspectionOrders')?.docId).toBe(String(result.inspectionId));
}, 120_000);

test('末道工序没有过账报工：即使工序良品有值，建 FQC 与一步入口都被拒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, {
    operations: [{ stepNo: 1, goodQty: 50 }],
  });

  const fqc = await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: f.order.workOrderId,
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 10, inspectionQty: 10, qualifiedQty: 10,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }));
  expect(fqc.status).toBe(422);
  expect((await jsonOf(fqc)).error?.reason).toBe('INSPECTION_SOURCE_INVALID');

  const oneStep = await admin.fetch(
    `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
    write({ warehouseId: f.warehouseId }),
  );
  expect(oneStep.status).toBe(422);
  expect((await jsonOf(oneStep)).error?.reason).toBe('RECEIPT_NO_GOOD');
  expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(0);
}, 120_000);

test('一步入口只认 workOrders.fqcAndReceive：仓管能做完，质量员与生产 403，旧两动作组合也不再放行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 60);

  // 旧口径的两个动作一起给也不再放行这个端点。
  const legacyCombo = await makeRoleUser(admin, testApp, 'r099legacy', [
    { resource: { type: 'composite', id: 'inspectionOrders' }, actions: [{ action: 'create' }] },
    { resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'stockPost' }] },
  ]);
  for (const session of [legacyCombo.session, f.inspector, f.shop]) {
    const denied = await session.fetch(
      `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
      write({ warehouseId: f.warehouseId }),
    );
    expect(denied.status).toBe(403);
    expect(JSON.stringify(await jsonOf(denied))).toContain('workOrders.fqcAndReceive');
  }

  // 仓管（种子只给它这个窄动作）能走完一步，但不能借它去建其它检验单。
  expect((await f.keeper.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: f.order.workOrderId,
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 10, inspectionQty: 10, qualifiedQty: 10,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }))).status).toBe(403);
  const before = await balanceOf(connection, f.itemId, f.warehouseId);
  const allowed = await f.keeper.fetch(
    `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
    write({ warehouseId: f.warehouseId }),
  );
  expect(allowed.status).toBe(201);
  const done = await jsonOf(allowed);
  expect(String(done.inspectionId ?? '')).not.toBe('');
  expect(String(done.stockDocId ?? '')).not.toBe('');
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(before + 60);
  expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(1);
  expect(await receiptsOf(connection, f.order.workOrderId)).toHaveLength(1);

  const noReport = await fixture(admin, testApp, connection);
  const rejected = await admin.fetch(
    `/work-orders/${noReport.order.workOrderId}/fqc-and-receive`,
    write({ warehouseId: noReport.warehouseId }),
  );
  expect(rejected.status).toBe(422);
  const body = await jsonOf(rejected);
  expect((body.error as Row).reason).toBe('RECEIPT_NO_GOOD');
  expect(String(((body.error as Row).localizedMessage as Row | undefined)?.message ?? ''))
    .toMatch(/[\u4e00-\u9fa5]/u);
  expect(await fqcOrdersOf(connection, noReport.order.workOrderId)).toHaveLength(0);
  expect(await receiptsOf(connection, noReport.order.workOrderId)).toHaveLength(0);
}, 120_000);

test('重复点击不产生第二张（并发真事务）：两个请求只有一个成功', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 60);

  const body = write({ warehouseId: f.warehouseId });
  const [first, second] = await Promise.all([
    admin.fetch(`/work-orders/${f.order.workOrderId}/fqc-and-receive`, body),
    admin.fetch(`/work-orders/${f.order.workOrderId}/fqc-and-receive`, write({ warehouseId: f.warehouseId })),
  ]);
  const statuses = [first.status, second.status].sort((a, b) => a - b);
  expect(statuses)
    .toEqual([201, 422]);

  const again = await admin.fetch(
    `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
    write({ warehouseId: f.warehouseId }),
  );
  expect(again.status).toBe(422);
  expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(1);
  expect(await receiptsOf(connection, f.order.workOrderId)).toHaveLength(1);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(60);
}, 120_000);

test('一步事务回滚：FQC 已建后入库失败，不留检验单、入库单、操作记录与库存', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 50);
  const key = `${Date.now()}.${randomUUID()}`;
  const before = await balanceOf(connection, f.itemId, f.warehouseId);

  const failed = await admin.fetch(
    `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
    writeWithKey({ warehouseId: `missing-${randomUUID()}` }, key),
  );
  expect(failed.status).toBe(404);

  expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(0);
  expect(await receiptsOf(connection, f.order.workOrderId)).toHaveLength(0);
  expect(await logsOf(connection, key)).toHaveLength(0);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(before);
}, 120_000);

test('分开走：从工单建 FQC 不再 422；不合格入库被拒中文提示；合格入库能挂上它过账', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 100);

  // 建一张待检 FQC，来源选工单；明细数量不超过末道工序累计良品。
  const pending = await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: f.order.workOrderId,
    verdict: 'pass',
    lines: [{
      itemId: f.itemId,
      inspectionTypeCode: 'full',
      receivedQty: 50,
      inspectionQty: 50,
      qualifiedQty: 50,
      samplingQty: 0,
      samplingQualifiedQty: 0,
    }],
  }));
  expect(pending.status).toBe(201);
  const pendingBody = await jsonOf(pending);
  expect(pendingBody).toMatchObject({ scene: 'fqc', sourceId: f.order.workOrderId });
  expect((pendingBody.workOrder as Row).id).toBe(f.order.workOrderId);
  expect(pendingBody.stockDoc).toBeNull();

  // 同一批报工不能再检一次：已有 50，再建 60 超过末道良品 100。
  const over = await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: f.order.workOrderId,
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 60, inspectionQty: 60, qualifiedQty: 60,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }));
  expect(over.status).toBe(422);
  expect((await jsonOf(over)).error?.reason).toBe('FQC_RECEIVED_EXCEED');

  // 更新路径同样管住：把 50 改成 101 被拒，改成 60 成功。
  const pendingId = String(pendingBody.id);
  const tooMuch = await f.inspector.fetch(`/inspections/${pendingId}`, write({
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 101, inspectionQty: 101, qualifiedQty: 101,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }, 'PATCH'));
  expect(tooMuch.status).toBe(422);
  expect((await jsonOf(tooMuch)).error?.reason).toBe('FQC_RECEIVED_EXCEED');
  const adjusted = await f.inspector.fetch(`/inspections/${pendingId}`, write({
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 30, inspectionQty: 30, qualifiedQty: 30,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }, 'PATCH'));
  expect(adjusted.status).toBe(200);

  // 判不合格：不入库，入库挂这张 FQC 被拒并回中文提示。
  const failedCreate = await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: f.order.workOrderId,
    verdict: 'fail',
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 20, inspectionQty: 20, qualifiedQty: 0,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }));
  expect(failedCreate.status).toBe(201);
  const failedId = String((await jsonOf(failedCreate)).id);
  const failedComplete = await f.inspector.fetch(`/inspections/${failedId}/complete`, write());
  expect(failedComplete.status).toBe(200);
  const failedBody = await jsonOf(failedComplete);
  expect(failedBody.status).toBe('failed');
  const failedLine = (failedBody.lines as Row[])[0]!;
  const reject = await f.keeper.fetch('/stock-docs', write({
    docType: 'in',
    reason: 'production_receipt',
    workOrderId: f.order.workOrderId,
    fqcInspectionId: failedId,
    lines: [{
      itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '', qty: 20,
      fqcInspectionLineId: String(failedLine.id),
    }],
  }));
  expect(reject.status).toBe(422);
  const rejectBody = await jsonOf(reject);
  expect(rejectBody.error?.reason).toBe('FQC_NOT_RELEASABLE');
  expect(String(((rejectBody.error as Row).localizedMessage as Row | undefined)?.message ?? ''))
    .toMatch(/[\u4e00-\u9fa5]/u);

  // 判合格：另建一张 40 件，合格后入库单挂上它过账。
  const passedCreate = await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: f.order.workOrderId,
    verdict: 'pass',
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 40, inspectionQty: 40, qualifiedQty: 40,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }));
  expect(passedCreate.status).toBe(201);
  const passedId = String((await jsonOf(passedCreate)).id);
  const passedComplete = await f.inspector.fetch(`/inspections/${passedId}/complete`, write());
  expect(passedComplete.status).toBe(200);
  const passedBody = await jsonOf(passedComplete);
  expect(passedBody.status).toBe('passed');
  const passedLine = (passedBody.lines as Row[])[0]!;

  const receivable = await f.keeper.fetch(
    `/inspections/receivable-for-production?workOrderId=${f.order.workOrderId}`,
  );
  expect(receivable.status).toBe(200);
  const receivablePage = await jsonOf(receivable);
  const option = (receivablePage.items as Row[]).find((row) => row.id === passedId);
  expect(option).toBeDefined();
  expect(option?.workOrderId).toBe(f.order.workOrderId);
  const optionLine = (option?.lines as Row[])[0]!;
  expect(Number(optionLine.remainQty)).toBe(40);

  const before = await balanceOf(connection, f.itemId, f.warehouseId);
  const draft = await f.keeper.fetch('/stock-docs', write({
    docType: 'in',
    reason: 'production_receipt',
    workOrderId: f.order.workOrderId,
    fqcInspectionId: passedId,
    lines: [{
      itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '', qty: 40,
      fqcInspectionLineId: String(passedLine.id),
    }],
  }));
  expect(draft.status).toBe(201);
  const draftBody = await jsonOf(draft);
  expect(draftBody.fqcInspectionId).toBe(passedId);
  const posted = await f.keeper.fetch(`/stock-docs/${String(draftBody.id)}/post`, write());
  expect(posted.status).toBe(200);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(before + 40);
}, 120_000);

test('历史入库单来源继续认；不挂 FQC 直接入库的旧路仍可用', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 100);

  // 旧路：不挂 FQC 的生产入库单建草稿并过账（创建时先入 10 件作为历史来源单）。
  const receipt = await admin.fetch('/stock-docs', write({
    docType: 'in',
    reason: 'production_receipt',
    workOrderId: f.order.workOrderId,
    lines: [{ itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '', qty: 10 }],
  }));
  expect(receipt.status).toBe(201);
  const receiptBody = await jsonOf(receipt);
  expect(receiptBody).not.toHaveProperty('fqcInspectionId');
  const posted = await admin.fetch(`/stock-docs/${String(receiptBody.id)}/post`, write());
  expect(posted.status).toBe(200);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(10);

  // 已入库但还没检验：一步入口也不能再按整批良品入一次。
  const afterReceipt = await admin.fetch(
    `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
    write({ warehouseId: f.warehouseId }),
  );
  expect(afterReceipt.status).toBe(422);
  const afterReceiptBody = await jsonOf(afterReceipt);
  expect(afterReceiptBody.error?.reason).toBe('RECEIPT_EXCEED_GOOD');
  expect(String(((afterReceiptBody.error as Row).localizedMessage as Row | undefined)?.message ?? ''))
    .toContain('已经入过库');
  expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(0);

  const lines = await connection.repository<Row>('stockDocLines').findMany({
    filter: { docId: String(receiptBody.id) },
  });
  const legacy = await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: String(receiptBody.id),
    verdict: 'pass',
    lines: [{
      itemId: f.itemId,
      sourceLineId: String(lines[0]?.id),
      inspectionTypeCode: 'full',
      receivedQty: 8,
      inspectionQty: 8,
      qualifiedQty: 7,
      samplingQty: 2,
      samplingQualifiedQty: 2,
    }],
  }));
  expect(legacy.status).toBe(201);
  const legacyBody = await jsonOf(legacy);
  expect(legacyBody.stockDoc?.id).toBe(String(receiptBody.id));

  const unknown = await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: randomUUID(),
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 1, inspectionQty: 1, qualifiedQty: 1,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }));
  expect(unknown.status).toBe(422);
  expect((await jsonOf(unknown)).error?.reason).toBe('INSPECTION_SOURCE_INVALID');
}, 120_000);

test('工单详情回报可一步做完的条件，做完后列出检验单与入库单链接', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);

  const beforeReport = await jsonOf(
    await admin.fetch(`/work-orders/${f.order.workOrderId}`, get()),
  );
  expect((beforeReport.fqcReceipt as Row).ready).toBe(false);

  await reportLast(f, 80, 40);
  const ready = await jsonOf(
    await admin.fetch(`/work-orders/${f.order.workOrderId}`, get()),
  );
  expect(ready.fqcReceipt).toMatchObject({
    ready: true,
    blockers: [],
    lastGoodQty: 80,
    inspections: [],
    receipts: [],
  });
  expectReadyMatchesBlockers(ready.fqcReceipt as Row);

  const done = await admin.fetch(
    `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
    write({ warehouseId: f.warehouseId }),
  );
  expect(done.status).toBe(201);
  const result = await jsonOf(done);
  const after = await jsonOf(
    await admin.fetch(`/work-orders/${f.order.workOrderId}`, get()),
  );
  expect((after.fqcReceipt as Row).ready).toBe(false);
  expect((after.fqcReceipt as Row).blockers).toEqual([
    'WO_ALREADY_INSPECTED',
    'WO_HAS_RECEIPT_DOC',
  ]);
  expectReadyMatchesBlockers(after.fqcReceipt as Row);
  const inspections = (after.fqcReceipt as Row).inspections as Row[];
  const receipts = (after.fqcReceipt as Row).receipts as Row[];
  expect(inspections).toHaveLength(1);
  expect(inspections[0]).toMatchObject({
    id: String(result.inspectionId),
    docNo: String(result.inspectionDocNo),
    status: 'passed',
    verdict: 'pass',
  });
  expect(receipts).toHaveLength(1);
  expect(receipts[0]).toMatchObject({
    id: String(result.stockDocId),
    docNo: String(result.stockDocNo),
    status: 'posted',
  });
}, 120_000);

test('工单详情 fqcReceipt 的缺项码：未报工列出良品与已过账报工，ready 与缺项一致', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);

  const summary = await fqcReceiptOf(admin, f.order.workOrderId);
  expect(summary).toMatchObject({
    ready: false,
    blockers: ['WO_NO_GOOD_QTY', 'WO_NO_POSTED_REPORT'],
  });
  expectReadyMatchesBlockers(summary);
}, 120_000);

test('工单详情 fqcReceipt 的缺项码：0 工序全列三条，未上线排在最前', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, { operations: [] });

  const noOperations = await fqcReceiptOf(admin, f.order.workOrderId);
  expect(noOperations).toMatchObject({
    ready: false,
    blockers: ['WO_NO_OPERATIONS', 'WO_NO_GOOD_QTY', 'WO_NO_POSTED_REPORT'],
  });
  expectReadyMatchesBlockers(noOperations);

  const knex = await connection.client<Knex>();
  await knex('work_orders').where({ id: f.order.workOrderId }).update({ status: 'issued' });
  const notOnline = await fqcReceiptOf(admin, f.order.workOrderId);
  expect(notOnline).toMatchObject({
    ready: false,
    blockers: ['WO_NOT_ONLINE', 'WO_NO_OPERATIONS', 'WO_NO_GOOD_QTY', 'WO_NO_POSTED_REPORT'],
  });
  expectReadyMatchesBlockers(notOnline);
}, 120_000);

test('工单详情 fqcReceipt 的缺项码：已有检验单与入库单按顺序各命中一条', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 50);

  const ready = await fqcReceiptOf(admin, f.order.workOrderId);
  expect(ready).toMatchObject({ ready: true, blockers: [] });
  expectReadyMatchesBlockers(ready);

  const pending = await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: f.order.workOrderId,
    verdict: 'pass',
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 10, inspectionQty: 10, qualifiedQty: 10,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }));
  expect(pending.status).toBe(201);
  const inspected = await fqcReceiptOf(admin, f.order.workOrderId);
  expect(inspected).toMatchObject({
    ready: false,
    blockers: ['WO_ALREADY_INSPECTED'],
  });
  expectReadyMatchesBlockers(inspected);

  const draft = await admin.fetch('/stock-docs', write({
    docType: 'in',
    reason: 'production_receipt',
    workOrderId: f.order.workOrderId,
    lines: [{ itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '', qty: 10 }],
  }));
  expect(draft.status).toBe(201);
  const withReceipt = await fqcReceiptOf(admin, f.order.workOrderId);
  expect(withReceipt).toMatchObject({
    ready: false,
    blockers: ['WO_ALREADY_INSPECTED', 'WO_HAS_RECEIPT_DOC'],
  });
  expectReadyMatchesBlockers(withReceipt);
}, 120_000);

test('工单详情 fqcReceipt 的缺项码：只有未过账的入库草稿也命中 WO_HAS_RECEIPT_DOC', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 30);

  const draft = await admin.fetch('/stock-docs', write({
    docType: 'in',
    reason: 'production_receipt',
    workOrderId: f.order.workOrderId,
    lines: [{ itemId: f.itemId, warehouseId: f.warehouseId, batchNo: '', qty: 10 }],
  }));
  expect(draft.status).toBe(201);
  const summary = await fqcReceiptOf(admin, f.order.workOrderId);
  expect(summary).toMatchObject({
    ready: false,
    blockers: ['WO_HAS_RECEIPT_DOC'],
  });
  expectReadyMatchesBlockers(summary);
}, 120_000);

test('工单详情 fqcReceipt 按查看权裁剪：只有 workOrders.view 看不到检验单与入库单标识', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 60);
  const craft = await roleUser(admin, testApp, 'r099craft', 'craft');

  const readyForCraft = await jsonOf(
    await craft.session.fetch(`/work-orders/${f.order.workOrderId}`, get()),
  );
  expect(readyForCraft.fqcReceipt).toMatchObject({
    ready: true, lastGoodQty: 60, inspections: [], receipts: [],
  });

  const done = await admin.fetch(
    `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
    write({ warehouseId: f.warehouseId }),
  );
  expect(done.status).toBe(201);
  const result = await jsonOf(done);
  const after = await jsonOf(
    await craft.session.fetch(`/work-orders/${f.order.workOrderId}`, get()),
  );
  expect(after.fqcReceipt).toMatchObject({
    ready: false,
    blockers: ['WO_ALREADY_INSPECTED', 'WO_HAS_RECEIPT_DOC'],
    lastGoodQty: 60,
    inspections: [],
    receipts: [],
  });
  expectReadyMatchesBlockers(after.fqcReceipt as Row);
  const serialized = JSON.stringify(after);
  for (const secret of [
    String(result.inspectionId), String(result.inspectionDocNo),
    String(result.stockDocId), String(result.stockDocNo),
  ]) {
    expect(serialized).not.toContain(secret);
  }

  const inspectorViewer = await makeRoleUser(admin, testApp, 'r099iview', [
    { resource: { type: 'composite', id: 'workOrders' }, actions: [{ action: 'view' }] },
    { resource: { type: 'composite', id: 'inspectionOrders' }, actions: [{ action: 'view' }] },
  ]);
  const partial = await jsonOf(
    await inspectorViewer.session.fetch(`/work-orders/${f.order.workOrderId}`, get()),
  );
  expect((partial.fqcReceipt as Row).inspections).toHaveLength(1);
  expect((partial.fqcReceipt as Row).receipts).toEqual([]);
}, 120_000);

test('并发建工单来源 FQC：两张同时请求只成功一张（锁工单头）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 100);
  const body = () => write({
    scene: 'fqc',
    sourceId: f.order.workOrderId,
    verdict: 'pass',
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 100, inspectionQty: 100, qualifiedQty: 100,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  });
  const [first, second] = await Promise.all([
    f.inspector.fetch('/inspections', body()),
    f.inspector.fetch('/inspections', body()),
  ]);
  expect([first.status, second.status].sort((a, b) => a - b)).toEqual([201, 422]);
  const rejected = [first, second].find((res) => res.status === 422)!;
  expect((await jsonOf(rejected)).error?.reason).toBe('FQC_RECEIVED_EXCEED');
  expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(1);
}, 120_000);

test('一步入口与分开建 FQC 并发：只留一张 FQC', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 100);
  const [separate, oneStep] = await Promise.all([
    f.inspector.fetch('/inspections', write({
      scene: 'fqc',
      sourceId: f.order.workOrderId,
      verdict: 'pass',
      lines: [{
        itemId: f.itemId, inspectionTypeCode: 'full',
        receivedQty: 100, inspectionQty: 100, qualifiedQty: 100,
        samplingQty: 0, samplingQualifiedQty: 0,
      }],
    })),
    admin.fetch(
      `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
      write({ warehouseId: f.warehouseId }),
    ),
  ]);
  expect([separate.status, oneStep.status].sort((a, b) => a - b)).toEqual([201, 422]);
  expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(1);
  const receipts = await receiptsOf(connection, f.order.workOrderId);
  expect(receipts.length).toBeLessThanOrEqual(1);
  expect(await balanceOf(connection, f.itemId, f.warehouseId))
    .toBe(receipts.length === 1 ? 100 : 0);
}, 120_000);

test('已存在 FQC 后再点一步入口被 FQC_RECEIVED_EXCEED 拦住', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 100);
  const pending = await f.inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: f.order.workOrderId,
    verdict: 'pass',
    lines: [{
      itemId: f.itemId, inspectionTypeCode: 'full',
      receivedQty: 40, inspectionQty: 40, qualifiedQty: 40,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }));
  expect(pending.status).toBe(201);
  const pendingId = String((await jsonOf(pending)).id);
  for (const complete of [false, true]) {
    if (complete) {
      const done = await f.inspector.fetch(`/inspections/${pendingId}/complete`, write());
      expect(done.status).toBe(200);
    }
    const oneStep = await admin.fetch(
      `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
      write({ warehouseId: f.warehouseId }),
    );
    expect(oneStep.status).toBe(422);
    expect((await jsonOf(oneStep)).error?.reason).toBe('FQC_RECEIVED_EXCEED');
    expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(1);
    expect(await receiptsOf(connection, f.order.workOrderId)).toHaveLength(0);
    expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(0);
  }
}, 120_000);

test('FQC 来源窄读只列末道已过账报工的工单，授权走 inspectionOrders.create', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const withoutReport = await fixture(admin, testApp, connection);
  const withReport = await fixture(admin, testApp, connection);
  const before = await jsonOf(
    await withReport.inspector.fetch('/inspections/source-fqc-work-orders'),
  );
  const idsBefore = (before.items as Row[]).map((row) => String(row.id));
  expect(idsBefore).not.toContain(withoutReport.order.workOrderId);
  expect(idsBefore).not.toContain(withReport.order.workOrderId);

  await reportLast(withReport, 30);
  const after = await jsonOf(
    await withReport.inspector.fetch('/inspections/source-fqc-work-orders'),
  );
  const option = (after.items as Row[]).find(
    (row) => String(row.id) === withReport.order.workOrderId,
  );
  expect(option).toBeDefined();
  expect(Object.keys(option!).sort()).toEqual(['docNo', 'id', 'product', 'status']);
  expect((after.items as Row[]).map((row) => String(row.id)))
    .not.toContain(withoutReport.order.workOrderId);

  for (const session of [withReport.keeper, withReport.shop]) {
    const denied = await session.fetch('/inspections/source-fqc-work-orders');
    expect(denied.status).toBe(403);
    expect(JSON.stringify(await jsonOf(denied))).toContain('inspectionOrders.create');
  }
  const creatorOnly = await makeRoleUser(admin, testApp, 'r099createonly', [
    {
      resource: { type: 'composite', id: 'inspectionOrders' },
      actions: [{ action: 'create' }],
    },
  ]);
  const allowed = await creatorOnly.session.fetch('/inspections/source-fqc-work-orders');
  expect(allowed.status).toBe(200);
}, 120_000);

test('回滚：物料停用时不残留 FQC / 入库单 / 操作记录 / 库存', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 40);
  const knex = await connection.client<Knex>();
  await knex('items').where({ id: f.itemId }).update({ status: 'inactive' });
  const key = `${Date.now()}.${randomUUID()}`;
  const failed = await admin.fetch(
    `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
    writeWithKey({ warehouseId: f.warehouseId }, key),
  );
  expect(failed.status).toBe(422);
  expect((await jsonOf(failed)).error?.reason).toBe('ITEM_INACTIVE');
  expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(0);
  expect(await receiptsOf(connection, f.order.workOrderId)).toHaveLength(0);
  expect(await logsOf(connection, key)).toHaveLength(0);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(0);
}, 120_000);

test('回滚：仓库停用时 FQC 已建也不残留', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 40);
  const knex = await connection.client<Knex>();
  await knex('warehouses').where({ id: f.warehouseId }).update({ status: 'inactive' });
  const key = `${Date.now()}.${randomUUID()}`;
  const failed = await admin.fetch(
    `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
    writeWithKey({ warehouseId: f.warehouseId }, key),
  );
  expect(failed.status).toBe(422);
  expect((await jsonOf(failed)).error?.reason).toBe('WAREHOUSE_INACTIVE');
  expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(0);
  expect(await receiptsOf(connection, f.order.workOrderId)).toHaveLength(0);
  expect(await logsOf(connection, key)).toHaveLength(0);
  expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(0);
}, 120_000);

test('回滚：过账阶段失败时整笔事务回滚，无半截数据', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await reportLast(f, 40);
  const knex = await connection.client<Knex>();
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const fn = `r099_fail_post_${suffix}`;
  const trigger = `trg_${fn}`;
  await knex.raw(
    `create or replace function ${fn}() returns trigger as $$
     begin raise exception 'r099 simulated post failure'; end; $$ language plpgsql`,
  );
  await knex.raw(
    `create trigger ${trigger} before update on stock_docs
     for each row when (new.status = 'posted') execute function ${fn}()`,
  );
  const key = `${Date.now()}.${randomUUID()}`;
  try {
    const failed = await admin.fetch(
      `/work-orders/${f.order.workOrderId}/fqc-and-receive`,
      writeWithKey({ warehouseId: f.warehouseId }, key),
    );
    expect(failed.status).toBe(500);
    expect(await fqcOrdersOf(connection, f.order.workOrderId)).toHaveLength(0);
    expect(await receiptsOf(connection, f.order.workOrderId)).toHaveLength(0);
    expect(await logsOf(connection, key)).toHaveLength(0);
    expect(await balanceOf(connection, f.itemId, f.warehouseId)).toBe(0);
  } finally {
    await knex.raw(`drop trigger if exists ${trigger} on stock_docs`);
    await knex.raw(`drop function if exists ${fn}()`);
  }
}, 120_000);
