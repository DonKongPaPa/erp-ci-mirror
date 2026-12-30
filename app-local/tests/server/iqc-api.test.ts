// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';
import type { Knex } from 'knex';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  jsonOf,
  unique,
  write,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-070 IQC：质量员建单、完成检验、服务端算出三个数量，以及业务规则拒绝。
 * 所有数字从真库与真响应读回；不连开发库、不造真实人员信息。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R070-iqc-test-123!';
const FORBIDDEN_KEYS = [
  'createdById', 'storageKey', 'uploadedById', 'uploadedBy',
  'purchasePrice', 'salesPrice', 'basePurchasePrice', 'baseSalesPrice',
  'taxIncludedPrice', 'taxExcludedPrice', 'price', 'email', 'phone', 'mobile',
];

type Row = Record<string, unknown>;

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<{ session: TestSession; id: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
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

async function submittedPurchase(
  admin: TestSession,
  itemId: string,
  qty = 10,
): Promise<Row> {
  const order = await createOrder(admin, 'purchase', {
    lines: [{ itemId, qty }],
  });
  expect(
    (await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status,
    '采购订单提交失败',
  ).toBe(200);
  return order;
}

async function createWarehouse(admin: TestSession): Promise<string> {
  const response = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: 'R070 检验仓',
  }));
  expect(response.status, `建仓库失败：${await response.clone().text()}`).toBe(201);
  return String((await jsonOf(response)).id);
}

const line = (itemId: string, over: Row = {}): Row => ({
  itemId,
  inspectionTypeCode: 'full',
  receivedQty: 10,
  inspectionQty: 8,
  qualifiedQty: 7,
  samplingQty: 2,
  samplingQualifiedQty: 2,
  ...over,
});

test('IQC 正向：建单带出采购行，完成后三个数量由服务端算出', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcinsp', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);

  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId)],
  }));
  expect(created.status, `建检验单失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  const id = String(body.id);
  expect(String(body.docNo)).toMatch(/^JY-\d{8}-\d{4,}$/u);
  expect(body.status).toBe('pending');
  expect(body.purchaseOrder).toMatchObject({ id: order.id });
  expect(Object.keys(body.purchaseOrder as Row).sort()).toEqual([
    'id', 'orderDate', 'orderNo',
  ]);
  expect(body.inspector).toMatchObject({ userId: inspector.id });
  expect(Object.keys(body.inspector as Row).sort()).toEqual(['name', 'userId']);
  expect(body.lines).toHaveLength(1);
  const first = (body.lines as Row[])[0]!;
  expect(Number(first.purchaseQty)).toBe(10);
  expect(Number(first.receivedQty)).toBe(10);
  expect(Number(first.inspectionQty)).toBe(8);
  expect(Number(first.qualifiedQty)).toBe(7);
  expect(Number(first.unqualifiedQty)).toBe(1);
  expect(Number(first.releasableQty)).toBe(7);
  expect(Number(first.returnQty)).toBe(3);
  expect(Object.keys(first.item as Row).sort()).toEqual([
    'code', 'id', 'name', 'spec', 'unitCode',
  ]);
  for (const key of FORBIDDEN_KEYS) {
    expect(Object.keys(body), `头不该回 ${key}`).not.toContain(key);
    expect(Object.keys(first), `明细不该回 ${key}`).not.toContain(key);
  }

  // 请求体里的服务端算列即使带了也被忽略：合格 7 永远不会变成 9。
  // 同一订单行的收货额度已被上一张单占满，这里换一张采购订单。
  const otherOrder = await submittedPurchase(admin, itemId);
  const tampered = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: otherOrder.id,
    lines: [line(itemId, { qualifiedQty: 7, releasableQty: 99, unqualifiedQty: 99 })],
  }));
  expect(tampered.status).toBe(201);
  const tamperedLine = ((await jsonOf(tampered)).lines as Row[])[0]!;
  expect(Number(tamperedLine.releasableQty)).toBe(7);
  expect(Number(tamperedLine.unqualifiedQty)).toBe(1);

  const completed = await inspector.session.fetch(`/inspections/${id}/complete`, write());
  expect(completed.status, `完成检验失败：${await completed.clone().text()}`).toBe(200);
  const result = await jsonOf(completed);
  expect(result.status).toBe('partial');
  const done = (result.lines as Row[])[0]!;
  expect(Number(done.unqualifiedQty)).toBe(1);
  expect(Number(done.releasableQty)).toBe(7);
  expect(Number(done.returnQty)).toBe(3);

  const stored = await connection.repository<Row>('inspectionLines').findOne({
    filter: { orderId: id },
  });
  expect(Number(stored?.unqualifiedQty)).toBe(1);
  expect(Number(stored?.releasableQty)).toBe(7);
  expect(Number(stored?.returnQty)).toBe(3);
});

test('IQC 详情原样回读检验损耗与留样数量', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcloss', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);

  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId, { lossQty: 1, retainedQty: 0.5 })],
  }));
  expect(created.status, `建检验单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);

  // 详情端点（不是建单响应）要把两个键回读出来 —— 详情页不渲染是客户端缺列，不是端点丢字段。
  const detail = await inspector.session.fetch(`/inspections/${id}`);
  expect(detail.status).toBe(200);
  const first = ((await jsonOf(detail)).lines as Row[])[0]!;
  expect(Number(first.lossQty)).toBe(1);
  expect(Number(first.retainedQty)).toBe(0.5);

  const stored = await connection.repository<Row>('inspectionLines').findOne({
    filter: { orderId: id },
  });
  expect(Number(stored?.lossQty)).toBe(1);
  expect(Number(stored?.retainedQty)).toBe(0.5);
});

test('IQC 规则拒绝：数量非法、同物料重复、收货超额、非 pending 改与完成', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcrule', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const manager = await makeRoleUser(admin, testApp, 'iqcrulemgr', 'quality_manager');
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);

  const badQty = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId, { qualifiedQty: 9 })],
  }));
  expect(badQty.status).toBe(422);
  expect((await jsonOf(badQty)).error?.reason).toBe('IQC_QTY_INVALID');

  const duplicate = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId), line(itemId, { receivedQty: 0, inspectionQty: 0, qualifiedQty: 0, samplingQty: 0, samplingQualifiedQty: 0 })],
  }));
  expect(duplicate.status).toBe(422);
  expect((await jsonOf(duplicate)).error?.reason).toBe('IQC_DUPLICATE_ITEM');

  const overReceived = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId, { receivedQty: 11, inspectionQty: 8, qualifiedQty: 7 })],
  }));
  expect(overReceived.status).toBe(422);
  expect((await jsonOf(overReceived)).error?.reason).toBe('IQC_RECEIVED_EXCEED');

  const draft = await createOrder(admin, 'purchase', { lines: [{ itemId, qty: 5 }] });
  const badOrder = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: draft.id,
    lines: [line(itemId, { receivedQty: 5, inspectionQty: 4, qualifiedQty: 3 })],
  }));
  expect(badOrder.status).toBe(422);
  expect((await jsonOf(badOrder)).error?.reason).toBe('IQC_ORDER_INVALID');

  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId)],
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  const completed = await inspector.session.fetch(`/inspections/${id}/complete`, write());
  expect(completed.status).toBe(200);
  for (const [path, method] of [
    [`${id}/complete`, 'POST'],
    [`${id}`, 'PATCH'],
    [`${id}/void`, 'POST'],
  ] as const) {
    const session = path.endsWith('/void') ? manager.session : inspector.session;
    const again = await session.fetch(`/inspections/${path}`, write({}, method));
    expect(again.status, `${method} ${path} 应当被状态拒绝`).toBe(422);
    expect((await jsonOf(again)).error?.reason).toBe('IQC_NOT_PENDING');
  }

  const removed = await inspector.session.fetch(`/inspections/${id}`, {
    method: 'DELETE',
    headers: { origin: 'http://localhost' },
  });
  expect([404, 405], '检验单不提供删除').toContain(removed.status);
});

test('IQC 作废只限 pending，完成后另一张单仍按余额校验收货', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcvoid', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const manager = await makeRoleUser(admin, testApp, 'iqcvoidmgr', 'quality_manager');
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);

  const first = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId)],
  }));
  expect(first.status).toBe(201);
  const firstId = String((await jsonOf(first)).id);
  expect((await inspector.session.fetch(`/inspections/${firstId}/void`, write())).status).toBe(403);
  expect((await manager.session.fetch(`/inspections/${firstId}/void`, write({ reason: 'R080 录错了重复单' }))).status).toBe(200);

  const second = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId)],
  }));
  expect(second.status).toBe(201);
  const secondId = String((await jsonOf(second)).id);
  const completed = await inspector.session.fetch(`/inspections/${secondId}/complete`, write());
  expect(completed.status).toBe(200);
  expect((await jsonOf(completed)).status).toBe('partial');
}, 30_000);

/**
 * R-070 页面片新增的选单数据源：只读、走 inspectionOrders.view，仓管只有 receiveView 拿不到。
 * 行的尚可收货数量按其它未作废检验单已占的收货数量扣减，四个算列仍由写端点算。
 */
test('IQC 页面片：order-options 按 view 授权并回可检行与已占余额', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcoptinsp', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const buyer = await makeRoleUser(admin, testApp, 'iqcoptbuyer', 'purchase');
  const keeper = await makeRoleUser(admin, testApp, 'iqcoptkeep', 'warehouse');
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);

  const before = await inspector.session.fetch('/inspections/order-options');
  expect(before.status, `选单失败：${await before.clone().text()}`).toBe(200);
  const list = await jsonOf(before);
  const option = (list.items as Row[]).find((row) => row.id === order.id);
  expect(option).toBeDefined();
  expect(option?.orderNo).toBe(order.orderNo);
  const optionLine = (option?.lines as Row[])[0]!;
  expect(Number(optionLine.purchaseQty)).toBe(10);
  expect(Number(optionLine.receivedRemainQty)).toBe(10);
  expect(Object.keys(optionLine.item as Row).sort()).toEqual([
    'code', 'id', 'name', 'spec', 'unitCode',
  ]);
  for (const key of FORBIDDEN_KEYS) {
    expect(Object.keys(optionLine), `选单行不该回 ${key}`).not.toContain(key);
  }

  // 建一张收货 6 的检验单后，尚可收货数量从 10 降到 4。
  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId, { receivedQty: 6, inspectionQty: 5, qualifiedQty: 5 })],
  }));
  expect(created.status).toBe(201);
  const after = await jsonOf(await inspector.session.fetch('/inspections/order-options'));
  const optionAfter = (after.items as Row[]).find((row) => row.id === order.id);
  expect(Number((optionAfter?.lines as Row[])[0]!.receivedRemainQty)).toBe(4);

  expect((await buyer.session.fetch('/inspections/order-options')).status, '采购有 view').toBe(200);
  expect(
    (await keeper.session.fetch('/inspections/order-options')).status,
    '仓管只有 receiveView，拿不到选单数据源',
  ).toBe(403);
}, 30_000);

/**
 * R-070 第三批复刻（RS-IQC-005）：列表行多物品概要与新建人，两者都读时联表算。
 * 物品概要只回编码/名称/规格/单位，新建人只回标识与姓名；全文没有邮箱、手机号与单价。
 */
test('IQC 列表：物品概要与新建人只回窄形状，备注原样回读', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqclistcol', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const item = await connection.repository<Row>('items').findOne({ filter: { id: itemId } });
  const creator = await connection.repository<Row>('user').findOne({ filter: { id: inspector.id } });
  const order = await submittedPurchase(admin, itemId);
  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    remark: '编造的列表备注',
    lines: [line(itemId)],
  }));
  expect(created.status, `建检验单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);

  const listed = await inspector.session.fetch(
    `/inspections?purchaseOrderId=${encodeURIComponent(String(order.id))}`,
    { method: 'GET' },
  );
  expect(listed.status, `读列表失败：${await listed.clone().text()}`).toBe(200);
  const body = await jsonOf(listed);
  const row = (body.items as Row[]).find((entry) => entry.id === id);
  expect(row, '列表里应当有刚建的那张单').toBeDefined();
  expect(row?.remark).toBe('编造的列表备注');
  const itemSummary = row?.itemSummary as Row[];
  expect(itemSummary).toHaveLength(1);
  expect(Object.keys(itemSummary[0]!).sort()).toEqual([
    'code', 'name', 'spec', 'unitCode',
  ]);
  expect(itemSummary[0]).toMatchObject({
    code: item?.code,
    name: item?.name,
    spec: item?.spec ?? null,
    unitCode: item?.unitCode,
  });
  const createdBy = row?.createdBy as Row;
  expect(Object.keys(createdBy).sort()).toEqual(['name', 'userId']);
  expect(createdBy).toMatchObject({ userId: inspector.id, name: creator?.name });

  const text = JSON.stringify(body);
  for (const forbidden of ['email', 'phone', 'mobile', 'price', 'createdById']) {
    expect(text, `列表全文不该出现 ${forbidden}`).not.toContain(forbidden);
  }
}, 30_000);

/**
 * R-071 检验侧条目 6（RS-IQC-007）：检验结果列表按完成状态筛。
 * status 可传逗号分隔的多值（passed,partial,failed），单值写法逐字不变；
 * 待检与作废不出现在结果里，非法取值 400，无 view 的会话仍然 403。
 */
test('IQC 列表：status 支持逗号多值，检验结果只出完成检验的单', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcresult', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const manager = await makeRoleUser(admin, testApp, 'iqcresultmgr', 'quality_manager');
  const keeper = await makeRoleUser(admin, testApp, 'iqcresultkeep', 'warehouse');
  const itemId = await createItem(connection);

  const createThen = async (
    over: Row,
    complete: boolean,
    voidByManager = false,
  ): Promise<string> => {
    const order = await submittedPurchase(admin, itemId);
    const created = await inspector.session.fetch('/inspections', write({
      purchaseOrderId: order.id,
      lines: [line(itemId, over)],
    }));
    expect(created.status, `建检验单失败：${await created.clone().text()}`).toBe(201);
    const id = String((await jsonOf(created)).id);
    if (complete) {
      expect((await inspector.session.fetch(`/inspections/${id}/complete`, write())).status).toBe(200);
    }
    if (voidByManager) {
      expect((await manager.session.fetch(`/inspections/${id}/void`, write({ reason: '结果列表测试作废' }))).status).toBe(200);
    }
    return id;
  };

  const passedId = await createThen(
    { receivedQty: 10, inspectionQty: 10, qualifiedQty: 10, samplingQty: 0, samplingQualifiedQty: 0 },
    true,
  );
  const partialId = await createThen(
    { receivedQty: 10, inspectionQty: 8, qualifiedQty: 7, samplingQty: 2, samplingQualifiedQty: 2 },
    true,
  );
  const failedId = await createThen(
    { receivedQty: 10, inspectionQty: 10, qualifiedQty: 0, samplingQty: 0, samplingQualifiedQty: 0 },
    true,
  );
  const pendingId = await createThen(
    { receivedQty: 10, inspectionQty: 8, qualifiedQty: 7, samplingQty: 2, samplingQualifiedQty: 2 },
    false,
  );
  const voidedId = await createThen(
    { receivedQty: 10, inspectionQty: 8, qualifiedQty: 7, samplingQty: 2, samplingQualifiedQty: 2 },
    false,
    true,
  );

  const listOf = async (query: string): Promise<Row> =>
    await jsonOf(await inspector.session.fetch(`/inspections?${query}`, { method: 'GET' }));
  const idsOf = (body: Row): Set<string> =>
    new Set((body.items as Row[]).map((row) => String(row.id)));

  // 结果口径：三种完成状态都出，待检与作废不出现。
  const results = await listOf('status=passed%2Cpartial%2Cfailed&pageSize=100');
  const resultIds = idsOf(results);
  expect(resultIds, '合格单应当在结果里').toContain(passedId);
  expect(resultIds, '部分合格单应当在结果里').toContain(partialId);
  expect(resultIds, '不合格单应当在结果里').toContain(failedId);
  expect(resultIds, '待检单不该在结果里').not.toContain(pendingId);
  expect(resultIds, '作废单不该在结果里').not.toContain(voidedId);

  // 单值写法逐字不变：只出对应状态的那一张。
  const failedOnly = idsOf(await listOf('status=failed&pageSize=100'));
  expect(failedOnly).toContain(failedId);
  expect(failedOnly, '单值筛选不该带出其它完成状态').not.toContain(partialId);
  expect(failedOnly, '单值筛选不该带出待检').not.toContain(pendingId);

  // 不带 status：默认口径逐字不变，待检仍然出现。
  expect(idsOf(await listOf('pageSize=100'))).toContain(pendingId);

  // 非法取值 400，不是悄悄当成没有筛选。
  const bad = await inspector.session.fetch('/inspections?status=passed%2Cbogus', { method: 'GET' });
  expect(bad.status, '非法状态取值应当 400').toBe(400);

  // 无 view 的会话调同一查询仍然 403。
  const denied = await keeper.session.fetch('/inspections?status=passed%2Cpartial%2Cfailed', { method: 'GET' });
  expect(denied.status, '仓管没有 view，结果查询 403').toBe(403);
}, 60_000);

/**
 * R-070 补记：撤回完成、数量必填、供应商带出。
 * 以真 Postgres 与真端点为准：状态、判定、完成时间、明细数量与操作记录都从库里读回。
 */
test('R-070 撤回完成：回到待检验、清判定与完成时间、保留明细并写操作记录', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcrevoke', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const manager = await makeRoleUser(admin, testApp, 'iqcrevokemgr', 'quality_manager');
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);

  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    verdict: 'pass',
    lines: [line(itemId)],
  }));
  expect(created.status, `建检验单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await inspector.session.fetch(`/inspections/${id}/complete`, write())).status).toBe(200);
  const completedRow = await connection.repository<Row>('inspectionOrders').findOne({
    filter: { id },
  });
  expect(completedRow?.status).toBe('partial');
  expect(completedRow?.completedAt).not.toBeNull();
  const beforeLine = await connection.repository<Row>('inspectionLines').findOne({
    filter: { orderId: id },
  });

  const revoked = await manager.session.fetch(`/inspections/${id}/revoke-complete`, write({
    reason: 'R070 误点完成，重新核对',
  }));
  expect(revoked.status, `撤回完成失败：${await revoked.clone().text()}`).toBe(200);
  const body = await jsonOf(revoked);
  expect(body.status).toBe('pending');
  expect(body.verdict).toBeNull();

  const stored = await connection.repository<Row>('inspectionOrders').findOne({
    filter: { id },
  });
  expect(stored?.status).toBe('pending');
  expect(stored?.verdict).toBeNull();
  expect(stored?.completedAt).toBeNull();
  const afterLine = await connection.repository<Row>('inspectionLines').findOne({
    filter: { orderId: id },
  });
  expect(Number(afterLine?.receivedQty)).toBe(Number(beforeLine?.receivedQty));
  expect(Number(afterLine?.inspectionQty)).toBe(Number(beforeLine?.inspectionQty));
  expect(Number(afterLine?.qualifiedQty)).toBe(Number(beforeLine?.qualifiedQty));
  expect(Number(afterLine?.releasableQty)).toBe(Number(beforeLine?.releasableQty));

  const logs = (await connection.query
    .selectFrom('operationLogs')
    .selectAll()
    .where('docId', '=', id)
    .where('action', '=', 'revokeComplete')
    .execute()) as unknown as Row[];
  expect(logs, '撤回完成应当写一条操作记录').toHaveLength(1);
  expect(logs[0]?.docType).toBe('inspectionOrders');
  expect(logs[0]?.reason).toBe('R070 误点完成，重新核对');

  // 撤回后回到待检验，可以改明细再完成。
  const edited = await inspector.session.fetch(`/inspections/${id}`, write({
    lines: [line(itemId, { receivedQty: 10, inspectionQty: 8, qualifiedQty: 8, samplingQty: 2, samplingQualifiedQty: 2 })],
  }, 'PATCH'));
  expect(edited.status, `撤回后应可编辑：${await edited.clone().text()}`).toBe(200);
});

test('R-070 撤回完成：权限、状态与原因校验', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcrevrule', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const manager = await makeRoleUser(admin, testApp, 'iqcrevrulmgr', 'quality_manager');
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);

  const pendingCreated = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId)],
  }));
  expect(pendingCreated.status).toBe(201);
  const pendingId = String((await jsonOf(pendingCreated)).id);
  // 待检验不能撤回完成，状态不动。
  const pendingTry = await manager.session.fetch(
    `/inspections/${pendingId}/revoke-complete`, write({ reason: 'R070 尚未完成' }),
  );
  expect(pendingTry.status).toBe(422);
  expect((await jsonOf(pendingTry)).error?.reason).toBe('INSPECTION_NOT_COMPLETED');
  expect((await connection.repository<Row>('inspectionOrders').findOne({
    filter: { id: pendingId },
  }))?.status).toBe('pending');

  // 作废后也不能撤回完成。
  expect((await manager.session.fetch(`/inspections/${pendingId}/void`, write({
    reason: 'R070 录错了重复单',
  }))).status).toBe(200);
  const voidTry = await manager.session.fetch(
    `/inspections/${pendingId}/revoke-complete`, write({ reason: 'R070 已作废' }),
  );
  expect(voidTry.status).toBe(422);
  expect((await jsonOf(voidTry)).error?.reason).toBe('INSPECTION_NOT_COMPLETED');

  const doneOrder = await submittedPurchase(admin, itemId);
  const doneCreated = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: doneOrder.id,
    lines: [line(itemId)],
  }));
  expect(doneCreated.status).toBe(201);
  const doneId = String((await jsonOf(doneCreated)).id);
  expect((await inspector.session.fetch(`/inspections/${doneId}/complete`, write())).status).toBe(200);

  // 没有 inspectionOrders.void 的检验员即使发空 body 也是 403，不是 400。
  const denied = await inspector.session.fetch(`/inspections/${doneId}/revoke-complete`, write());
  expect(denied.status, '检验员没有 void 动作').toBe(403);

  // 原因必填：缺原因 400，状态与完成时间不变。
  const noReason = await manager.session.fetch(`/inspections/${doneId}/revoke-complete`, write());
  expect(noReason.status).toBe(400);
  expect((await jsonOf(noReason)).error?.reason).toBe('OPLOG_REASON_REQUIRED');
  const unchanged = await connection.repository<Row>('inspectionOrders').findOne({
    filter: { id: doneId },
  });
  expect(unchanged?.status).toBe('partial');
  expect(unchanged?.completedAt).not.toBeNull();
});

test('R-070 撤回完成：三类回链有引用就拒，草稿作废放行，已过账作废仍拦', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcrevref', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const manager = await makeRoleUser(admin, testApp, 'iqcrevrefmgr', 'quality_manager');
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  const order = await submittedPurchase(admin, itemId);

  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId)],
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await inspector.session.fetch(`/inspections/${id}/complete`, write())).status).toBe(200);
  const lineRow = await connection.repository<Row>('inspectionLines').findOne({
    filter: { orderId: id },
  });
  const lineId = String(lineRow?.id);

  const receipt = (qty: number) => ({
    docType: 'in', reason: 'purchase_receipt', inspectionId: id,
    lines: [{ itemId, warehouseId, batchNo: '', qty, inspectionLineId: lineId }],
  });
  const draft = await admin.fetch('/stock-docs', write(receipt(1)));
  expect(draft.status, `建入库草稿失败：${await draft.clone().text()}`).toBe(201);
  const draftId = String((await jsonOf(draft)).id);

  const blockedByDraft = await manager.session.fetch(`/inspections/${id}/revoke-complete`, write({
    reason: 'R070 有草稿引用',
  }));
  expect(blockedByDraft.status, '被未作废的入库草稿引用不能撤回').toBe(422);
  expect((await jsonOf(blockedByDraft)).error?.reason).toBe('INSPECTION_REFERENCED');

  // 草稿作废（未过账）后引用放行，检验单能撤回；撤回后重新完成继续测已过账。
  expect((await admin.fetch(`/stock-docs/${draftId}/void`, write({
    reason: 'R070 录错了重复单',
  }))).status).toBe(200);
  const released = await manager.session.fetch(`/inspections/${id}/revoke-complete`, write({
    reason: 'R070 草稿作废后撤回完成',
  }));
  expect(released.status, `草稿作废后应可撤回：${await released.clone().text()}`).toBe(200);
  expect((await inspector.session.fetch(`/inspections/${id}/complete`, write())).status).toBe(200);
  // 已过账的入库单也拦；已过账后作废（反向冲回）仍拦。
  const posted = await admin.fetch('/stock-docs', write(receipt(2)));
  expect(posted.status).toBe(201);
  const postedId = String((await jsonOf(posted)).id);
  expect((await admin.fetch(`/stock-docs/${postedId}/post`, write())).status).toBe(200);
  const blockedByPosted = await manager.session.fetch(`/inspections/${id}/revoke-complete`, write({
    reason: 'R070 有已过账引用',
  }));
  expect(blockedByPosted.status).toBe(422);
  expect((await jsonOf(blockedByPosted)).error?.reason).toBe('INSPECTION_REFERENCED');
  // 采购入库已过账后作废（红冲）留后片；这里把状态置为作废、保留 posted_at，
  // 验占用口径「已过账的即使作废了也算」。
  const knex = await connection.client<Knex>();
  await knex('stock_docs').where({ id: postedId }).update({ status: 'void' });
  const blockedByVoidedPosted = await manager.session.fetch(
    `/inspections/${id}/revoke-complete`, write({ reason: 'R070 已过账作废仍占' }),
  );
  expect(blockedByVoidedPosted.status, '已过账后作废的单据仍算引用').toBe(422);
  expect((await jsonOf(blockedByVoidedPosted)).error?.reason).toBe('INSPECTION_REFERENCED');

  // 完工入库与销售出库两列同样拦住撤回完成（另一张已完成的检验单，普通草稿单改列）。
  const secondOrder = await submittedPurchase(admin, itemId);
  const secondCreated = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: secondOrder.id,
    lines: [line(itemId)],
  }));
  expect(secondCreated.status).toBe(201);
  const secondId = String((await jsonOf(secondCreated)).id);
  expect((await inspector.session.fetch(`/inspections/${secondId}/complete`, write())).status).toBe(200);
  const columnDoc = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'other_in',
    lines: [{ itemId, warehouseId, batchNo: '', qty: 1 }],
  }));
  expect(columnDoc.status, `建普通草稿入库失败：${await columnDoc.clone().text()}`).toBe(201);
  const columnDocId = String((await jsonOf(columnDoc)).id);
  for (const column of ['fqc_inspection_id', 'oqc_inspection_id']) {
    await knex('stock_docs').where({ id: columnDocId }).update({ [column]: secondId });
    const blocked = await manager.session.fetch(`/inspections/${secondId}/revoke-complete`, write({
      reason: `R070 ${column} 引用`,
    }));
    expect(blocked.status, `${column} 引用应当拦住撤回完成`).toBe(422);
    expect((await jsonOf(blocked)).error?.reason).toBe('INSPECTION_REFERENCED');
    await knex('stock_docs').where({ id: columnDocId }).update({ [column]: null });
  }
  const freed = await manager.session.fetch(`/inspections/${secondId}/revoke-complete`, write({
    reason: 'R070 引用已清，撤回完成',
  }));
  expect(freed.status, `释放引用后应可撤回：${await freed.clone().text()}`).toBe(200);
});

test('R-070 数量必填：保存与完成都拒绝缺失或不合法的三个数量，位置指到行与字段', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcreq', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);

  const missing = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [{
      itemId, inspectionTypeCode: 'full',
      receivedQty: 10, inspectionQty: 8,
      samplingQty: 2, samplingQualifiedQty: 2,
    }],
  }));
  expect(missing.status, '合格数量留空时保存被拒').toBe(422);
  const missingBody = await jsonOf(missing);
  expect(missingBody.error?.reason).toBe('IQC_QTY_INVALID');
  const violations = ((missingBody.error as Row).fieldViolations ?? []) as Row[];
  expect(violations).toContainEqual(expect.objectContaining({ line: 1, field: 'qualifiedQty' }));

  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId)],
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);

  const nullUpdate = await inspector.session.fetch(`/inspections/${id}`, write({
    lines: [{
      itemId, inspectionTypeCode: 'full',
      receivedQty: 10, inspectionQty: 8, qualifiedQty: null,
      samplingQty: 2, samplingQualifiedQty: 2,
    }],
  }, 'PATCH'));
  expect(nullUpdate.status, '更新路径同样拒绝空合格数量').toBe(422);
  const nullBody = await jsonOf(nullUpdate);
  expect(nullBody.error?.reason).toBe('IQC_QTY_INVALID');
  expect(((nullBody.error as Row).fieldViolations ?? []) as Row[])
    .toContainEqual(expect.objectContaining({ line: 1, field: 'qualifiedQty' }));

  // 完成路径也校验库里的明细数量：合格数量大于检验数量被拒，状态仍是待检验。
  const knex = await connection.client<Knex>();
  await knex('inspection_lines').where({ order_id: id }).update({ qualified_qty: 99 });
  const badComplete = await inspector.session.fetch(`/inspections/${id}/complete`, write());
  expect(badComplete.status, '完成时明细数量不合法被拒').toBe(422);
  const badBody = await jsonOf(badComplete);
  expect(badBody.error?.reason).toBe('IQC_QTY_INVALID');
  expect(((badBody.error as Row).fieldViolations ?? []) as Row[])
    .toContainEqual(expect.objectContaining({ line: 1, field: 'qualifiedQty' }));
  expect((await connection.repository<Row>('inspectionOrders').findOne({
    filter: { id },
  }))?.status).toBe('pending');
});

test('R-070 供应商带出：从采购订单新建检验单带上订单的供应商', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcsup', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);
  const knex = await connection.client<Knex>();
  const po = await knex('purchase_orders').select('supplier_id').where({ id: order.id }).first<{
    supplier_id: string;
  }>();
  expect(po?.supplier_id, '采购订单应当带供应商').toBeTruthy();
  const supplier = await knex('suppliers as s')
    .join('business_entities as e', 'e.id', 's.entity_id')
    .select('s.id as id', 's.code as code', 'e.name as name')
    .where('s.id', po!.supplier_id)
    .first<{ id: string; code: string; name: string }>();
  expect(supplier).toBeDefined();

  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId)],
  }));
  expect(created.status, `建检验单失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  expect(body.supplier).toEqual({
    id: supplier!.id, code: supplier!.code, name: supplier!.name,
  });
  const id = String(body.id);
  const detail = await jsonOf(await inspector.session.fetch(`/inspections/${id}`));
  expect(detail.supplier).toEqual({
    id: supplier!.id, code: supplier!.code, name: supplier!.name,
  });
  const list = await jsonOf(await inspector.session.fetch(
    `/inspections?purchaseOrderId=${encodeURIComponent(String(order.id))}`,
  ));
  const row = (list.items as Row[]).find((entry) => entry.id === id);
  expect(row?.supplier).toEqual({
    id: supplier!.id, code: supplier!.code, name: supplier!.name,
  });
});

test('小修片 A 2：合格数大于检验数新建、修改、完成三处都拒绝', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'iqcguard', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);

  const badCreate = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId, { inspectionQty: 8, qualifiedQty: 9 })],
  }));
  expect(badCreate.status).toBe(422);
  expect((await jsonOf(badCreate)).error?.reason).toBe('IQC_QTY_INVALID');

  const created = await inspector.session.fetch('/inspections', write({
    purchaseOrderId: order.id,
    lines: [line(itemId)],
  }));
  expect(created.status, `建单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);

  const badUpdate = await inspector.session.fetch(`/inspections/${id}`, write({
    lines: [line(itemId, { inspectionQty: 8, qualifiedQty: 9 })],
  }, 'PATCH'));
  expect(badUpdate.status).toBe(422);
  expect((await jsonOf(badUpdate)).error?.reason).toBe('IQC_QTY_INVALID');

  await connection.query.updateTable('inspection_lines')
    .set({ inspection_qty: 8, qualified_qty: 9 })
    .where('order_id', '=', id)
    .execute();
  const badComplete = await inspector.session.fetch(`/inspections/${id}/complete`, write());
  expect(badComplete.status).toBe(422);
  expect((await jsonOf(badComplete)).error?.reason).toBe('IQC_QTY_INVALID');
  const stored = await connection.repository<Row>('inspectionOrders').findOne({ filter: { id } });
  expect(stored?.status).toBe('pending');
  const storedLine = await connection.repository<Row>('inspectionLines').findOne({ filter: { orderId: id } });
  expect(Number(storedLine?.unqualifiedQty) >= 0).toBe(true);
}, 30_000);
