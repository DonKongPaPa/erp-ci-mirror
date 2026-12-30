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
  createOrder,
  createPartner,
  createWarehouse,
  get,
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * D-215 / D-216 / D-218 的真 Postgres 回归：
 * - 首页交付提醒只算已提交且还没发完的订单（草稿与已取消不算）；
 * - 销售订单列表页脚合计排除已取消、草稿照常计入；
 * - 仓管用 postView 窄读也能在首页退还提醒看到待过账的退货单，过账后消失。
 * 数据全部编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 60_000;
const PASSWORD = 'R-home-small-fixes-123!';

const dateOffset = (days: number): string => {
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const [y, m, d] = today.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
};

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<TestSession> {
  const username = unique(prefix).toLowerCase();
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建 ${role} 用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

async function reminderIds(
  session: TestSession,
  scope: 'overdue' | 'upcoming',
  days = 30,
): Promise<string[]> {
  const response = await session.fetch(
    `/home/delivery-reminders?scope=${scope}&days=${days}&limit=100`, get(),
  );
  expect(response.status, `交付提醒失败：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  return ((body.items ?? []) as Row[]).map((row) => String(row.salesOrderId));
}

test('D-216：首页交付提醒只算已提交且未发完的订单；草稿与已取消不算', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const customer = await createPartner(admin, { isCustomer: true });
  const base = {
    customerId: customer.id,
    orderDate: dateOffset(-10),
  };

  const orderedPast = await createOrder(admin, 'sales', {
    ...base,
    lines: [{ itemId, qty: 5, deliveryDate: dateOffset(-3) }],
  });
  expect((await admin.fetch(
    `/sales-orders/${String(orderedPast.id)}/submit`, write(),
  )).status).toBe(200);

  const draftPast = await createOrder(admin, 'sales', {
    ...base,
    lines: [{ itemId, qty: 5, deliveryDate: dateOffset(-3) }],
  });

  const cancelledPast = await createOrder(admin, 'sales', {
    ...base,
    lines: [{ itemId, qty: 5, deliveryDate: dateOffset(-3) }],
  });
  expect((await admin.fetch(
    `/sales-orders/${String(cancelledPast.id)}/submit`, write(),
  )).status).toBe(200);
  const cancelled = await admin.fetch(
    `/sales-orders/${String(cancelledPast.id)}/cancel`,
    write({ reason: 'D-216 编造的取消原因' }),
  );
  expect(cancelled.status, `取消失败：${await cancelled.clone().text()}`).toBe(200);

  const orderedUpcoming = await createOrder(admin, 'sales', {
    ...base,
    lines: [{ itemId, qty: 5, deliveryDate: dateOffset(5) }],
  });
  expect((await admin.fetch(
    `/sales-orders/${String(orderedUpcoming.id)}/submit`, write(),
  )).status).toBe(200);

  const draftUpcoming = await createOrder(admin, 'sales', {
    ...base,
    lines: [{ itemId, qty: 5, deliveryDate: dateOffset(5) }],
  });

  const cancelledUpcoming = await createOrder(admin, 'sales', {
    ...base,
    lines: [{ itemId, qty: 5, deliveryDate: dateOffset(5) }],
  });
  expect((await admin.fetch(
    `/sales-orders/${String(cancelledUpcoming.id)}/submit`, write(),
  )).status).toBe(200);
  expect((await admin.fetch(
    `/sales-orders/${String(cancelledUpcoming.id)}/cancel`,
    write({ reason: 'D-216 编造的取消原因' }),
  )).status).toBe(200);

  const overdue = await reminderIds(admin, 'overdue');
  expect(overdue).toContain(String(orderedPast.id));
  expect(overdue, '草稿不算交付提醒').not.toContain(String(draftPast.id));
  expect(overdue, '已取消的不算交付提醒').not.toContain(String(cancelledPast.id));

  const upcoming = await reminderIds(admin, 'upcoming');
  expect(upcoming).toContain(String(orderedUpcoming.id));
  expect(upcoming, '草稿不算交付提醒').not.toContain(String(draftUpcoming.id));
  expect(upcoming, '已取消的不算交付提醒').not.toContain(String(cancelledUpcoming.id));
}, TIMEOUT);

test('D-215：页脚合计只算未取消订单，草稿照常计入；列表仍显示已取消行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const customer = await createPartner(admin, { isCustomer: true });
  const base = { customerId: customer.id, orderDate: dateOffset(-2) };
  const line = (price: number) => [{ itemId, qty: 1, price, taxRate: 0 }];

  const draft = await createOrder(admin, 'sales', { ...base, lines: line(20) });
  const ordered = await createOrder(admin, 'sales', { ...base, lines: line(10) });
  expect((await admin.fetch(
    `/sales-orders/${String(ordered.id)}/submit`, write(),
  )).status).toBe(200);
  const toCancel = await createOrder(admin, 'sales', { ...base, lines: line(30) });
  expect((await admin.fetch(
    `/sales-orders/${String(toCancel.id)}/submit`, write(),
  )).status).toBe(200);

  const before = await jsonOf(await admin.fetch(
    `/sales-orders/summary?customerId=${customer.id}&page=1&pageSize=20`, get(),
  ));
  expect(before).toMatchObject({ count: 3, pageTotal: 60, allTotal: 60 });

  const cancelled = await admin.fetch(
    `/sales-orders/${String(toCancel.id)}/cancel`,
    write({ reason: 'D-215 编造的取消原因' }),
  );
  expect(cancelled.status, `取消失败：${await cancelled.clone().text()}`).toBe(200);

  const after = await jsonOf(await admin.fetch(
    `/sales-orders/summary?customerId=${customer.id}&page=1&pageSize=20`, get(),
  ));
  expect(after, '已取消的 30 不再计入合计与条数，草稿的 20 仍在').toMatchObject({
    count: 2,
    pageTotal: 30,
    allTotal: 30,
  });
  expect(draft.payableTotal).toBe(20);
  expect(ordered.payableTotal).toBe(10);

  const listed = await jsonOf(await admin.fetch(
    `/sales-orders?customerId=${customer.id}&page=1&pageSize=20`, get(),
  ));
  expect(listed.total, '列表仍列出已取消的行').toBe(3);
}, TIMEOUT);

interface ReturnCreation {
  readonly docId: string;
  readonly docNo: string;
  readonly docLineId: string;
  readonly orderId: string;
  readonly orderLineId: string;
}

async function postedSource(
  admin: TestSession,
  kind: 'purchase' | 'sales',
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<ReturnCreation> {
  const partner = await createPartner(admin, kind === 'purchase'
    ? { isSupplier: true } : { isCustomer: true });
  const order = await createOrder(admin, kind, {
    ...(kind === 'purchase' ? { supplierId: partner.id } : { customerId: partner.id }),
    lines: [{ itemId, qty, price: 113, taxRate: 13, deliveryDate: dateOffset(-1) }],
  });
  const orderId = String(order.id);
  expect((await admin.fetch(`/${kind}-orders/${orderId}/submit`, write())).status).toBe(200);
  const generated = await admin.fetch(
    `/${kind}-orders/${orderId}/${kind === 'purchase' ? 'create-receipt' : 'create-issue'}`,
    write({ warehouseId }),
  );
  expect(generated.status, `生成来源单据失败：${await generated.clone().text()}`).toBe(201);
  const docId = String((await jsonOf(generated)).id);
  expect((await admin.fetch(`/stock-docs/${docId}/post`, write())).status).toBe(200);
  const detail = await jsonOf(await admin.fetch(`/stock-docs/${docId}`, get()));
  return {
    docId,
    docNo: String(detail.docNo),
    docLineId: String(((detail.lines ?? []) as Row[])[0]?.id),
    orderId,
    orderLineId: String(((order.lines ?? []) as Row[])[0]?.id),
  };
}

test('D-218：仓管用 postView 也能在首页退还提醒看到待过账退货单，过账后消失', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUser(admin, testApp, 'd218keeper', 'warehouse');
  const warehouse = await createWarehouse(admin);
  const warehouseId = String(warehouse.id);
  const itemId = await createItem(connection);

  // 备货 20，之后采购退货与销售出库都够扣。
  const stockIn = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: [{ itemId, warehouseId, qty: 20 }],
  }));
  expect(stockIn.status, `备货失败：${await stockIn.clone().text()}`).toBe(201);
  expect((await admin.fetch(
    `/stock-docs/${String((await jsonOf(stockIn)).id)}/post`, write(),
  )).status).toBe(200);

  const purchaseSource = await postedSource(admin, 'purchase', itemId, warehouseId, 10);
  const salesSource = await postedSource(admin, 'sales', itemId, warehouseId, 10);

  const purchaseReturn = await admin.fetch('/purchase-returns', write({
    sourceType: 'stock_doc',
    sourceId: purchaseSource.docId,
    lines: [{ sourceLineId: purchaseSource.docLineId, returnQty: 1 }],
  }));
  expect(purchaseReturn.status, `采购退货建单失败：${await purchaseReturn.clone().text()}`).toBe(201);
  const purchaseBody = await jsonOf(purchaseReturn);

  const salesReturn = await admin.fetch('/sales-returns', write({
    sourceType: 'order',
    sourceId: salesSource.orderId,
    lines: [{
      sourceLineId: salesSource.orderLineId,
      returnQty: 1,
      warehouseId,
    }],
  }));
  expect(salesReturn.status, `销售退货建单失败：${await salesReturn.clone().text()}`).toBe(201);
  const salesBody = await jsonOf(salesReturn);

  const listReturns = async (): Promise<Row[]> => {
    const response = await keeper.fetch('/home/reminders?tab=returns&days=7', get());
    expect(response.status, `退还提醒失败：${await response.clone().text()}`).toBe(200);
    const body = await jsonOf(response);
    expect(body.noDataSource).toBe(false);
    return (body.items ?? []) as Row[];
  };

  const before = await listReturns();
  const beforeIds = before.map((row) => String(row.id));
  expect(beforeIds, '仓管看得到待过账的采购退货').toContain(String(purchaseBody.id));
  expect(beforeIds, '仓管看得到待过账的销售退货').toContain(String(salesBody.id));
  expect(before.find((row) => String(row.id) === String(purchaseBody.id))).toMatchObject({
    label: purchaseBody.docNo,
    href: `/purchase-returns/${String(purchaseBody.id)}`,
  });
  expect(before.find((row) => String(row.id) === String(salesBody.id))).toMatchObject({
    label: salesBody.docNo,
    href: `/sales-returns/${String(salesBody.id)}`,
  });

  for (const [path, id] of [
    ['/sales-returns', String(salesBody.id)],
    ['/purchase-returns', String(purchaseBody.id)],
  ] as const) {
    const posted = await keeper.fetch(`${path}/${id}/post`, write());
    expect(posted.status, `仓管过账失败：${await posted.clone().text()}`).toBe(200);
  }

  const after = await listReturns();
  const afterIds = after.map((row) => String(row.id));
  expect(afterIds, '过账后从退还提醒消失').not.toContain(String(purchaseBody.id));
  expect(afterIds, '过账后从退还提醒消失').not.toContain(String(salesBody.id));
}, TIMEOUT);
