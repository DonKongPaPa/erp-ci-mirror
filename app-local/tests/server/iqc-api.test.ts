// @vitest-environment node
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
