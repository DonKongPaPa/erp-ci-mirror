// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry,
  createOrder,
  createPartner,
  createWarehouse,
  get,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-022 复刻补齐（第三批）RS-SAL-016：销售订单列表复制。
 * 新端点 `POST /sales-orders/:id/copy` 生成一张新草稿：重发单号、复制表头与明细，
 * 不复制下游数量、已收 / 已开票金额、附件、来源键与原单的操作记录。
 * 源单不存在 404 SALES_ORDER_NOT_FOUND，已取消 422 SALES_ORDER_NOT_COPYABLE，
 * 授权要 salesOrders.create + view，幂等键沿用写端点的 Idempotency-Key。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PATH = '/sales-orders';
const copyPath = (id: string) => `${PATH}/${encodeURIComponent(id)}/copy`;
type Body = Row & { error?: { reason?: string }; lines?: Row[]; files?: Row[] };
const json = async (response: Response): Promise<Body> => (await response.json()) as Body;

const copyRequest = (body: unknown, key?: string): RequestInit => {
  const init = write(body);
  return {
    ...init,
    headers: {
      ...(init.headers as Record<string, string>),
      ...(key === undefined ? {} : { 'Idempotency-Key': key }),
    },
  };
};

async function seedSource(
  admin: Awaited<ReturnType<typeof signIn>>,
  connection: Parameters<typeof createItem>[0],
): Promise<{ order: Row; item: string; customer: Row; warehouse: Row; partyCode: string }> {
  const customer = await createPartner(admin, { isCustomer: true });
  const warehouse = await createWarehouse(admin);
  const item = await createItem(connection);
  const partyCode = unique('SP');
  await createDictEntry(connection, 'sales_party', partyCode);
  const order = await createOrder(admin, 'sales', {
    customerId: customer.id,
    warehouseId: warehouse.id,
    contactName: '编造的联系人',
    contactPhone: '000-0000',
    deliveryAddress: '编造的交货地址',
    salesPartyCode: partyCode,
    remark: '旧单备注不要带过去',
    orderDate: '2026-12-01',
    lines: [{
      itemId: item, qty: 3, price: 10, taxRate: 13,
      deliveryDate: '2026-12-20', note: '旧单行备注',
    }],
  });
  const id = String(order.id);
  // 下游数量是真列；已收 / 已开票金额与来源键在当前 sales_orders 上没有落库列，
  // 由 create 的输入形状保证不带过来，断言见下。
  await connection.query.updateTable('sales_order_lines').set({ shipped_qty: 2 })
    .where('order_id', '=', id).execute();
  const fileId = randomUUID();
  await connection.query.insertInto('doc_files').values({
    id: fileId, owner_type: 'sales_order', owner_id: id,
    name: 'old.pdf', content_type: 'application/pdf', size: 10,
    storage_key: `test/${fileId}`, disk: 'local',
    created_by_id: 'r022-copy-test', created_at: new Date(),
  }).execute();
  return { order, item, customer, warehouse, partyCode };
}

test('复制成新草稿：单号与表头明细照搬，下游数量、金额、附件与来源键清零，原单不变', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { order, item, customer, warehouse, partyCode } = await seedSource(admin, connection);
  const sourceId = String(order.id);
  const key = `r022-copy-${randomUUID()}`;
  const sourceLogsBefore = await connection.query
    .selectFrom('operationLogs').selectAll().execute();

  const response = await admin.fetch(copyPath(sourceId), copyRequest({
    orderDate: '2026-12-25',
  }, key));
  expect(response.status, `复制失败：${await response.clone().text()}`).toBe(201);
  const created = await json(response);
  expect(String(created.id)).not.toBe(sourceId);
  expect(created.orderNo).not.toBe(order.orderNo);
  expect(created).toMatchObject({
    status: 'draft',
    orderDate: '2026-12-25',
    customerId: customer.id,
    warehouseId: warehouse.id,
    contactName: '编造的联系人',
    contactPhone: '000-0000',
    deliveryAddress: '编造的交货地址',
    salesPartyCode: partyCode,
    remark: '',
    sourceKey: null,
    sourceSystem: '',
    submittedAt: null,
    paidAmount: 0,
    invoicedAmount: 0,
    receivedAmount: 0,
  });
  expect(created.salesParty).toMatchObject({ code: partyCode });
  expect(created.files ?? []).toHaveLength(0);
  expect(created.lines).toHaveLength(1);
  expect(created.lines?.[0]).toMatchObject({
    itemId: item, qty: 3, price: 10, taxRate: 13,
    deliveryDate: '2026-12-20', shippedQty: 0, remainingQty: 3,
  });

  // 新单只有自己的一条 create 操作记录，requestId 取幂等键；源单的记录一条没多。
  const logsAfter = await connection.query.selectFrom('operationLogs').selectAll().execute();
  const seen = new Set(sourceLogsBefore.map((row) => String(row.id)));
  const added = logsAfter.filter((row) => !seen.has(String(row.id)));
  expect(added.filter((row) => String(row.docId) === String(created.id))).toHaveLength(1);
  expect(added.find((row) => String(row.docId) === String(created.id)))
    .toMatchObject({ docType: 'salesOrders', action: 'create', requestId: key });
  expect(added.filter((row) => String(row.docId) === sourceId)).toHaveLength(0);

  // 原单没被改动：备注与下游数量还在，附件还挂在原单上。
  const source = await json(await admin.fetch(`${PATH}/${sourceId}`, get()));
  expect(source).toMatchObject({
    orderNo: order.orderNo, remark: '旧单备注不要带过去',
  });
  // 已出库数量是明细列，下游可生成量按出库单算：这里只钉住「原单的已出库还在」。
  expect(source.lines?.[0]).toMatchObject({ shippedQty: 2, remainingQty: 3 });
  expect(source.files ?? []).toHaveLength(1);
}, TIMEOUT);

test('源单不存在 404 SALES_ORDER_NOT_FOUND；已取消 422 SALES_ORDER_NOT_COPYABLE', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const missing = await admin.fetch(copyPath(unique('NOPE')), copyRequest({}));
  expect(missing.status, `源单不存在应当 404：${await missing.clone().text()}`).toBe(404);
  expect((await json(missing)).error?.reason).toBe('SALES_ORDER_NOT_FOUND');

  const { order } = await seedSource(admin, connection);
  const id = String(order.id);
  const cancelled = await admin.fetch(`${PATH}/${id}/cancel`, write());
  expect(cancelled.status, `取消失败：${await cancelled.clone().text()}`).toBe(200);
  const refused = await admin.fetch(copyPath(id), copyRequest({}));
  expect(refused.status, `已取消应当 422：${await refused.clone().text()}`).toBe(422);
  expect((await json(refused)).error?.reason).toBe('SALES_ORDER_NOT_COPYABLE');
}, TIMEOUT);

test('先授权后读：没有 create 或没有 view 都 403，未登录 401', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { order } = await seedSource(admin, connection);
  const id = String(order.id);

  const viewOnly = await makeRoleUser(admin, testApp, 'copyview', [
    { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'view' }] },
  ]);
  const noCreate = await viewOnly.session.fetch(copyPath(id), copyRequest({}));
  expect(noCreate.status, `没有 create 应当 403：${await noCreate.clone().text()}`).toBe(403);

  const createOnly = await makeRoleUser(admin, testApp, 'copycreate', [
    { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'create' }] },
  ]);
  const noView = await createOnly.session.fetch(copyPath(id), copyRequest({}));
  expect(noView.status, `没有 view 应当 403：${await noView.clone().text()}`).toBe(403);

  const anonymous = await testApp.request(copyPath(id), copyRequest({}));
  expect(anonymous.status, '未登录应当 401').toBe(401);
  expect((await json(anonymous)).error?.reason).toBe('AUTHENTICATION_REQUIRED');
}, TIMEOUT);

test('请求体只收 orderDate；不传时沿用源单日期，形状不对回 400', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { order } = await seedSource(admin, connection);
  const id = String(order.id);

  const plain = await json(await admin.fetch(copyPath(id), copyRequest({})));
  expect(plain.orderDate).toBe('2026-12-01');

  const bad = await admin.fetch(copyPath(id), copyRequest({ orderDate: '12/25/2026' }));
  expect(bad.status, `形状不对应当 400：${await bad.clone().text()}`).toBe(400);
  expect((await json(bad)).error?.reason).toBe('INVALID_INPUT');
}, TIMEOUT);
