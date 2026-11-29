// @vitest-environment node
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';
import type { Knex } from 'knex';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createEmployee, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-070 复刻波 3 加片二：IPQC 挂工单、FQC 挂完工入库。
 * 全部断言在真 Postgres 上跑；工单、物料、单据都用编造数据。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R070-ipqc-fqc-api-123!';
type Row = Record<string, unknown>;
const FORBIDDEN_KEYS = [
  'customerName', 'customer', 'amount', 'price', 'unitPrice', 'taxIncludedPrice',
  'email', 'phone', 'mobile', 'contactPhone', 'handler', 'taker',
];

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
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
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(created)).data as Row | undefined)?.id ?? '');
  expect(id, '建用户响应应当带 id').not.toBe('');
  return { session: await signIn(testApp, { username, password: PASSWORD }), id };
}

/** 直接写工单与末道工序，绕开工艺路线/BOM 夹具；只为本片挂点服务。 */
async function seedWorkOrder(
  connection: DatabaseConnection,
  productId: string,
  status = 'online',
  goodQty = 100,
): Promise<{ workOrderId: string; operationId: string }> {
  const knex = await connection.client<Knex>();
  const workOrderId = randomUUID();
  const operationId = randomUUID();
  const now = new Date().toISOString();
  await knex('work_orders').insert({
    id: workOrderId,
    doc_no: `GD-${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`,
    product_id: productId,
    plan_qty: 100,
    locked_bom_id: `bom-${workOrderId}`,
    locked_bom_version: '1.0',
    status,
    remark: '',
    created_by_id: 'r070-ipqc-fqc-test',
    created_at: now,
    updated_at: now,
  });
  await knex('work_order_operations').insert({
    id: operationId,
    work_order_id: workOrderId,
    operation_id: `op-${workOrderId}`,
    step_no: 1,
    plan_qty: 100,
    good_qty: goodQty,
    bad_qty: 0,
    reopen_count: 0,
    status: 'online',
  });
  return { workOrderId, operationId };
}

async function createWarehouse(admin: TestSession): Promise<string> {
  const response = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '编造的成品仓',
  }));
  expect(response.status, `建仓库失败：${await response.clone().text()}`).toBe(201);
  return String((await jsonOf(response)).id);
}

/** 已过账的完工入库单，作为 FQC 的挂点；不带 fqcInspectionId，走原有路径。 */
async function seedPostedReceipt(
  admin: TestSession,
  workOrderId: string,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<{ docId: string; lineId: string }> {
  const created = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId,
    lines: [{ itemId, warehouseId, batchNo: '', qty }],
  }));
  expect(created.status, `建挂点入库单失败：${await created.clone().text()}`).toBe(201);
  const doc = await jsonOf(created);
  expect(doc.fqcInspectionId, '不带键的入库单不该回 fqcInspectionId').toBeUndefined();
  const posted = await admin.fetch(`/stock-docs/${String(doc.id)}/post`, write());
  expect(posted.status, `过账挂点入库单失败：${await posted.clone().text()}`).toBe(200);
  return { docId: String(doc.id) };
}

const balanceOf = async (
  connection: DatabaseConnection,
  itemId: string,
  warehouseId: string,
): Promise<number> => {
  const row = await connection.repository<Row>('stockBalances').findOne({
    filter: { itemId, warehouseId, batchNo: '' },
  });
  return row === undefined ? 0 : Number(row.qty);
};

const lineInput = (
  itemId: string,
  hook: Row,
  over: Row = {},
): Row => ({
  itemId,
  inspectionTypeCode: 'full',
  receivedQty: 8,
  inspectionQty: 8,
  qualifiedQty: 7,
  samplingQty: 2,
  samplingQualifiedQty: 2,
  ...hook,
  ...over,
});

async function createFqc(
  connection: DatabaseConnection,
  inspector: TestSession,
  sourceDocId: string,
  sourceLineId: string,
  itemId: string,
): Promise<{ id: string; lineId: string }> {
  const created = await inspector.fetch('/inspections', write({
    scene: 'fqc',
    sourceId: sourceDocId,
    verdict: 'pass',
    lines: [lineInput(itemId, { sourceLineId })],
  }));
  expect(created.status, `建 FQC 检验单失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  const stored = await connection.repository<Row>('inspectionLines').findOne({
    filter: { orderId: body.id },
  });
  return { id: String(body.id), lineId: String(stored?.id) };
}

test('IPQC 正向：上线工单的工序建检验，三个数量由服务端算出且不回上游', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'ipqcins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const { workOrderId, operationId } = await seedWorkOrder(connection, itemId);

  const created = await inspector.session.fetch('/inspections', write({
    scene: 'ipqc',
    sourceId: workOrderId,
    verdict: 'pass',
    lines: [lineInput(itemId, { workOrderOperationId: operationId })],
  }));
  expect(created.status, `建 IPQC 失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  expect(body.scene).toBe('ipqc');
  expect(body.sourceId).toBe(workOrderId);
  expect(body.verdict).toBe('pass');
  expect(body.purchaseOrder).toBeNull();
  expect(body.workOrder).toMatchObject({ id: workOrderId });
  expect(Object.keys(body.workOrder as Row).sort()).toEqual(['docNo', 'id', 'status']);
  expect(Object.keys(body.inspector as Row).sort()).toEqual(['name', 'userId']);
  const first = (body.lines as Row[])[0]!;
  expect(first.workOrderOperationId).toBe(operationId);
  expect(Number(first.unqualifiedQty)).toBe(1);
  expect(Number(first.releasableQty)).toBe(7);
  expect(Number(first.returnQty)).toBe(1);
  for (const key of FORBIDDEN_KEYS) {
    expect(Object.keys(body), `头不该回 ${key}`).not.toContain(key);
    expect(Object.keys(first), `明细不该回 ${key}`).not.toContain(key);
  }

  const completed = await inspector.session.fetch(`/inspections/${String(body.id)}/complete`, write());
  expect(completed.status, `完成检验失败：${await completed.clone().text()}`).toBe(200);
  const result = await jsonOf(completed);
  expect(result.status).toBe('partial');
  expect(result.verdict).toBe('pass');
  const stored = await connection.repository<Row>('inspectionLines').findOne({
    filter: { orderId: body.id },
  });
  expect(Number(stored?.releasableQty)).toBe(7);
  const order = await connection.repository<Row>('workOrders').findOne({ filter: { id: workOrderId } });
  expect(order?.status, '判定不回写工单状态').toBe('online');
});

test('挂点反向：issued 工单、非完工入库与非法判定都被拒', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'ipqcrule', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const issued = await seedWorkOrder(connection, itemId, 'issued');
  const online = await seedWorkOrder(connection, itemId);

  const badOrder = await inspector.session.fetch('/inspections', write({
    scene: 'ipqc', sourceId: issued.workOrderId,
    lines: [lineInput(itemId, { workOrderOperationId: issued.operationId })],
  }));
  expect(badOrder.status).toBe(422);
  expect((await jsonOf(badOrder)).error?.reason).toBe('INSPECTION_SOURCE_INVALID');

  const badOperation = await inspector.session.fetch('/inspections', write({
    scene: 'ipqc', sourceId: online.workOrderId,
    lines: [lineInput(itemId, { workOrderOperationId: issued.operationId })],
  }));
  expect(badOperation.status).toBe(422);
  expect((await jsonOf(badOperation)).error?.reason).toBe('INSPECTION_SOURCE_INVALID');

  const badVerdict = await inspector.session.fetch('/inspections', write({
    scene: 'ipqc', sourceId: online.workOrderId, verdict: 'maybe',
    lines: [lineInput(itemId, { workOrderOperationId: online.operationId })],
  }));
  expect(badVerdict.status, 'verdict 不是 pass/fail').toBe(422);
  expect((await jsonOf(badVerdict)).error?.reason).toBe('INSPECTION_VERDICT_INVALID');
});

test('FQC 带入完工入库：窄读得 7，入完 7 后再入 1 被拒，过账写回挂点', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'fqcins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const keeper = await makeRoleUser(admin, testApp, 'fqckeep', 'warehouse');
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  const { workOrderId } = await seedWorkOrder(connection, itemId);
  const source = await seedPostedReceipt(admin, workOrderId, itemId, warehouseId, 1);
  const sourceLines = await connection.repository<Row>('stockDocLines').findMany({
    filter: { docId: source.docId },
  });
  expect(sourceLines).toHaveLength(1);
  const fqc = await createFqc(connection, inspector.session, source.docId, String(sourceLines[0]?.id), itemId);
  expect((await inspector.session.fetch(`/inspections/${fqc.id}/complete`, write())).status).toBe(200);

  const options = await keeper.session.fetch(
    `/inspections/receivable-for-production?workOrderId=${workOrderId}`,
  );
  expect(options.status, `FQC 窄读失败：${await options.clone().text()}`).toBe(200);
  const page = await jsonOf(options);
  expect(page.total).toBe(1);
  const option = (page.items as Row[])[0]!;
  expect(Object.keys(option).sort()).toEqual([
    'docNo', 'id', 'inspectionDate', 'lines', 'sourceId', 'status', 'workOrderId',
  ]);
  const optionLine = (option.lines as Row[])[0]!;
  expect(Object.keys(optionLine).sort()).toEqual([
    'batchNo', 'inspectionLineId', 'itemId', 'releasableQty', 'remainQty', 'warehouseId',
  ]);
  expect(Number(optionLine.remainQty)).toBe(7);
  for (const key of [...FORBIDDEN_KEYS, 'remark', 'inspector', 'note']) {
    expect(Object.keys(option), `窄读不该回 ${key}`).not.toContain(key);
    expect(Object.keys(optionLine), `窄读行不该回 ${key}`).not.toContain(key);
  }

  const receipt = (qty: number) => keeper.session.fetch('/stock-docs', write({
    docType: 'in', reason: 'production_receipt', workOrderId,
    fqcInspectionId: fqc.id,
    lines: [{ itemId, warehouseId, batchNo: '', qty, fqcInspectionLineId: fqc.lineId }],
  }));
  const first = await receipt(7);
  expect(first.status, `带 FQC 建入库失败：${await first.clone().text()}`).toBe(201);
  const firstDoc = await jsonOf(first);
  expect(firstDoc.fqcInspectionId).toBe(fqc.id);
  expect((await keeper.session.fetch(`/stock-docs/${String(firstDoc.id)}/post`, write())).status).toBe(200);
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(8);

  const excess = await receipt(1);
  expect(excess.status, '累计 8 件超过可入库 7').toBe(422);
  expect((await jsonOf(excess)).error?.reason).toBe('FQC_RELEASABLE_EXCEED');
}, 60_000);

test('改草稿重查：占用 7 时把草稿从 2 改成 3 被拒，改成 1 成功', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'fqcpatchins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const keeper = await makeRoleUser(admin, testApp, 'fqcpatch', 'warehouse');
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  const { workOrderId } = await seedWorkOrder(connection, itemId);
  const source = await seedPostedReceipt(admin, workOrderId, itemId, warehouseId, 1);
  const sourceLines = await connection.repository<Row>('stockDocLines').findMany({
    filter: { docId: source.docId },
  });
  const fqc = await createFqc(connection, inspector.session, source.docId, String(sourceLines[0]?.id), itemId);
  expect((await inspector.session.fetch(`/inspections/${fqc.id}/complete`, write())).status).toBe(200);

  const receipt = (qty: number) => ({
    docType: 'in', reason: 'production_receipt', workOrderId, fqcInspectionId: fqc.id,
    lines: [{ itemId, warehouseId, batchNo: '', qty, fqcInspectionLineId: fqc.lineId }],
  });
  const first = await keeper.session.fetch('/stock-docs', write(receipt(2)));
  expect(first.status).toBe(201);
  const firstId = String((await jsonOf(first)).id);
  const second = await keeper.session.fetch('/stock-docs', write(receipt(5)));
  expect(second.status, '2 + 5 = 7 正好用完').toBe(201);

  const patch = (qty: number) => keeper.session.fetch(`/stock-docs/${firstId}`, write({
    reason: 'production_receipt',
    lines: [{ itemId, warehouseId, batchNo: '', qty, fqcInspectionLineId: fqc.lineId }],
  }, 'PATCH'));
  const tooBig = await patch(3);
  expect(tooBig.status, '2 改成 3 后总占用 8 > 7').toBe(422);
  expect((await jsonOf(tooBig)).error?.reason).toBe('INSPECTION_RELEASABLE_EXCEED');
  const unchanged = await connection.repository<Row>('stockDocLines').findMany({
    filter: { docId: firstId },
  });
  expect(Number(unchanged[0]?.qty), '被拒的补丁不改库').toBe(2);

  const okPatch = await patch(1);
  expect(okPatch.status, '2 改成 1 后总占用 6').toBe(200);
  const extra = await keeper.session.fetch('/stock-docs', write(receipt(1)));
  expect(extra.status, '6 + 1 = 7 正好用完').toBe(201);
}, 60_000);

test('作废放不放回占用：草稿放回、已过账冲库存、检验作废仍只限 pending', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'fqcvoidins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const manager = await makeRoleUser(admin, testApp, 'fqcvoidmgr', 'quality_manager');
  const keeper = await makeRoleUser(admin, testApp, 'fqcvoid', 'warehouse');
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  const { workOrderId } = await seedWorkOrder(connection, itemId);
  const source = await seedPostedReceipt(admin, workOrderId, itemId, warehouseId, 1);
  const sourceLines = await connection.repository<Row>('stockDocLines').findMany({
    filter: { docId: source.docId },
  });
  const fqc = await createFqc(connection, inspector.session, source.docId, String(sourceLines[0]?.id), itemId);
  expect((await inspector.session.fetch(`/inspections/${fqc.id}/complete`, write())).status).toBe(200);

  const receipt = (qty: number) => ({
    docType: 'in', reason: 'production_receipt', workOrderId, fqcInspectionId: fqc.id,
    lines: [{ itemId, warehouseId, batchNo: '', qty, fqcInspectionLineId: fqc.lineId }],
  });
  const draft = await keeper.session.fetch('/stock-docs', write(receipt(5)));
  expect(draft.status).toBe(201);
  const draftId = String((await jsonOf(draft)).id);
  expect((await keeper.session.fetch(`/stock-docs/${draftId}/void`, write({ reason: 'R080 录错了重复单' }))).status).toBe(200);
  const afterVoid = await keeper.session.fetch('/stock-docs', write(receipt(7)));
  expect(afterVoid.status, '草稿作废后 5 个占用放回，7 应当建得出').toBe(201);
  await keeper.session.fetch(`/stock-docs/${String((await jsonOf(afterVoid)).id)}/void`, write({ reason: 'R080 录错了重复单' }));

  const before = await balanceOf(connection, itemId, warehouseId);
  const posted = await keeper.session.fetch('/stock-docs', write(receipt(3)));
  expect(posted.status).toBe(201);
  const postedId = String((await jsonOf(posted)).id);
  expect((await keeper.session.fetch(`/stock-docs/${postedId}/post`, write())).status).toBe(200);
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before + 3);
  const voided = await keeper.session.fetch(`/stock-docs/${postedId}/void`, write({ reason: 'R080 已过账冲回作废' }));
  expect(voided.status, '已过账的 FQC 入库单作废').toBe(200);
  expect(await balanceOf(connection, itemId, warehouseId), '库存必须冲回').toBe(before);
  const storedDoc = await connection.repository<Row>('stockDocs').findOne({ filter: { id: postedId } });
  expect(storedDoc?.status).toBe('void');
  expect(storedDoc?.fqcInspectionId, 'fqcInspectionId 来源仍在').toBe(fqc.id);
  const transactions = await connection.repository<Row>('stockTransactions').findMany({
    filter: { docId: postedId },
  });
  expect(Number(transactions[0]?.qtyDelta)).toBe(3);

  // 主会话裁决的「不放回占用」：反向单已过账，原单保留挂点且继续占 3 件，
  // 同一检验行的可入库余额从 7 降到 4，不会因作废恢复到 7。
  const afterReverse = await jsonOf(await keeper.session.fetch(
    `/inspections/receivable-for-production?workOrderId=${workOrderId}`,
  ));
  const reversedLine = ((afterReverse.items as Row[]).find((row) => row.id === fqc.id)?.lines as Row[])[0]!;
  expect(Number(reversedLine.remainQty), '反向单过账后同一检验行余额没有恢复').toBe(4);
  expect((await keeper.session.fetch('/stock-docs', write(receipt(5)))).status,
    '余额 4，再入 5 件仍被拒').toBe(422);
  expect((await keeper.session.fetch('/stock-docs', write(receipt(4)))).status,
    '余额 4 刚好入完').toBe(201);

  const voidInspection = await manager.session.fetch(`/inspections/${fqc.id}/void`, write());
  expect(voidInspection.status, 'complete 后检验单不可作废').toBe(422);
  expect((await jsonOf(voidInspection)).error?.reason).toBe('INSPECTION_NOT_PENDING');
}, 60_000);

test('不阻断：verdict=fail 不回写工单、不拦入库', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'fqc002ins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const { workOrderId, operationId } = await seedWorkOrder(connection, itemId);
  const created = await inspector.session.fetch('/inspections', write({
    scene: 'ipqc', sourceId: workOrderId, verdict: 'fail',
    lines: [lineInput(itemId, { workOrderOperationId: operationId })],
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await inspector.session.fetch(`/inspections/${id}/complete`, write())).status).toBe(200);
  const order = await connection.repository<Row>('workOrders').findOne({ filter: { id: workOrderId } });
  expect(order?.status, 'fail 不回写工单状态').toBe('online');
  const op = await connection.repository<Row>('workOrderOperations').findOne({
    filter: { id: operationId },
  });
  expect(op?.status, 'fail 不生成返工工单或改工序').toBe('online');
});
