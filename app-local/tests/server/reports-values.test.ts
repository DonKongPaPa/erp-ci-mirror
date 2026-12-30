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
  createDictEntry,
  createOrder,
  createPartner,
  createWarehouse,
  get,
  jsonOf,
  type Row,
  write,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 2026-12-13 报表数值修正：采2 / 采5 / 销4 / 销9 / 入4 / 财1–财5。
 *
 * 每条断言都逐列对到单据上的确定数值，不做「大于」这类下限断言：
 * 多算（重复计）与少算（漏计）都要能被这条测试抓住。财务单据、退货单、
 * 库存流水都是真 Postgres 上过账的真行。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const one = (value: unknown): number => Number(value ?? 0);
const uniqueName = (prefix: string) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10)}`;

async function run(session: TestSession, key: string, body: Row): Promise<Row> {
  const response = await session.fetch(`/reports/${key}/run`, write(body));
  expect(response.status, `报表 ${key} 应能出数：${await response.clone().text()}`).toBe(200);
  return await jsonOf(response);
}

const rowsOf = (body: Row): Row[] => body.items as Row[];

const byKey = (rows: Row[], key: string, value: string): Row => {
  const row = rows.find((item) => String(item[key]) === value);
  expect(row, `找不到 ${key}=${value} 的行`).toBeDefined();
  return row!;
};

async function submit(session: TestSession, kind: 'purchase' | 'sales', id: string): Promise<void> {
  const response = await session.fetch(`/${kind}-orders/${id}/submit`, write());
  expect(response.status, `提交订单失败：${await response.clone().text()}`).toBe(200);
}

/** 建一张过账的出入库单并改业务日期；销售出库要有来源订单。 */
async function postedStockDoc(
  session: TestSession,
  connection: Parameters<typeof createItem>[0],
  docType: 'in' | 'out',
  itemId: string,
  warehouseId: string,
  qty: number,
  docDate: string,
  sourceOrderId?: string,
): Promise<Row> {
  const response = await session.fetch('/stock-docs', write({
    docType,
    reason: docType === 'in' ? 'other_in' : 'sales_issue',
    ...(sourceOrderId === undefined ? {} : { sourceType: 'sales_order', sourceId: sourceOrderId }),
    lines: [{ itemId, warehouseId, batchNo: '', qty }],
  }));
  expect(response.status, `建出入库单失败：${await response.clone().text()}`).toBe(201);
  const doc = await jsonOf(response);
  await connection.query.updateTable('stock_docs')
    .set({ docDate }).where('id', '=', String(doc.id)).execute();
  const posted = await session.fetch(`/stock-docs/${String(doc.id)}/post`, write());
  expect(posted.status, `过账库存单据失败：${await posted.clone().text()}`).toBe(200);
  return doc;
}

/** 从订单/来源库存单发起退货并过账，返回退货单与生成的库存单。 */
async function postedReturn(
  session: TestSession,
  connection: Parameters<typeof createItem>[0],
  kind: 'purchase' | 'sales',
  sourceType: 'order' | 'stock_doc',
  sourceId: string,
  sourceLineId: string,
  returnQty: number,
  docDate: string,
): Promise<{ returnDocId: string; stockDocId: string }> {
  const created = await session.fetch(`/${kind}-returns`, write({
    sourceType, sourceId, lines: [{ sourceLineId, returnQty }],
  }));
  expect(created.status, `建退货单失败：${await created.clone().text()}`).toBe(201);
  const returnId = String((await jsonOf(created)).id);
  const posted = await session.fetch(`/${kind}-returns/${returnId}/post`, write());
  expect(posted.status, `退货过账失败：${await posted.clone().text()}`).toBe(200);
  const body = await jsonOf(posted);
  const stockDocId = String(body.stockDocId);
  await connection.query.updateTable('stock_docs')
    .set({ docDate }).where('id', '=', stockDocId).execute();
  return { returnDocId: returnId, stockDocId };
}

test('销4：多行订单的已收 / 待收只按订单头计一次，金额也按订单头', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const itemB = await createItem(connection);

  // 同一客户两张销售单：甲单 2 行合计 200、已收 100；乙单 1 行合计 50、已收 30。
  const first = await createOrder(admin, 'sales', {
    lines: [
      { itemId, qty: 1, price: 100, taxRate: 0 },
      { itemId: itemB, qty: 1, price: 100, taxRate: 0 },
    ],
  });
  await submit(admin, 'sales', String(first.id));
  const second = await createOrder(admin, 'sales', {
    customerId: first.customerId,
    lines: [{ itemId, qty: 1, price: 50, taxRate: 0 }],
  });
  await submit(admin, 'sales', String(second.id));
  for (const [order, amount] of [[first, 100], [second, 30]] as const) {
    const created = await admin.fetch('/income-records', write({
      incomeDate: '2026-11-27', bindMode: 'sales_order',
      lines: [{ salesOrderId: String(order.id), amount }], confirm: true,
    }));
    expect(created.status, `登记收款失败：${await created.clone().text()}`).toBe(201);
  }
  const customerId = String(first.customerId);

  const result = await run(admin, 'sales_summary_by_customer', {
    filters: { customer: customerId },
    dimensions: ['customer'],
    measures: ['orderCount', 'amount', 'receivedAmount', 'unreceivedAmount'],
  });
  const item = rowsOf(result)[0]!;
  // 订单头合计 250；甲单两行不能把订单头的已收 100 各算一次（漏判时是 200）。
  expect(one(item.orderCount)).toBe(2);
  expect(one(item.amount)).toBe(250);
  expect(one(item.receivedAmount)).toBe(130);
  expect(one(item.unreceivedAmount)).toBe(120);

  // 反向：再收 20 必须计入（只拿第一张订单的读者会停在 130）。
  const extra = await admin.fetch('/income-records', write({
    incomeDate: '2026-11-27', bindMode: 'sales_order',
    lines: [{ salesOrderId: String(second.id), amount: 20 }], confirm: true,
  }));
  expect(extra.status).toBe(201);
  const after = await run(admin, 'sales_summary_by_customer', {
    filters: { customer: customerId },
    dimensions: ['customer'],
    measures: ['receivedAmount', 'unreceivedAmount'],
  });
  expect(one(rowsOf(after)[0]!.receivedAmount)).toBe(150);
  expect(one(rowsOf(after)[0]!.unreceivedAmount)).toBe(100);
});

test('采5：退货数量取已过账的采购退货单，草稿不计、多张退货全部计入', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const warehouseId = String((await createWarehouse(admin)).id);
  const orderDate = '2026-11-27';

  // 订单 10、收货 10、退货过账 2 + 1，草稿退货 5 不计：净值 7。
  const order = await createOrder(admin, 'purchase', {
    orderDate, warehouseId, lines: [{ itemId, qty: 10, price: 100, taxRate: 0 }],
  });
  const orderId = String(order.id);
  const orderLineId = String(((order.lines as Row[])[0])!.id);
  await submit(admin, 'purchase', orderId);
  const receipt = await jsonOf(await admin.fetch(
    `/purchase-orders/${orderId}/create-receipt`, write({ warehouseId }),
  ));
  await connection.query.updateTable('stock_docs')
    .set({ docDate: '2026-11-25' }).where('id', '=', String(receipt.id)).execute();
  const postedReceipt = await admin.fetch(`/stock-docs/${String(receipt.id)}/post`, write());
  expect(postedReceipt.status).toBe(200);

  await postedReturn(admin, connection, 'purchase', 'order', orderId, orderLineId, 2, '2026-11-26');
  await postedReturn(admin, connection, 'purchase', 'order', orderId, orderLineId, 1, '2026-11-28');
  const draft = await admin.fetch('/purchase-returns', write({
    sourceType: 'order', sourceId: orderId,
    lines: [{ sourceLineId: orderLineId, returnQty: 5 }],
  }));
  expect(draft.status).toBe(201);

  const result = await run(admin, 'purchase_return_stats', {
    filters: { item: itemId, date: { from: '2026-11-20', to: '2026-11-30' } },
    dimensions: [],
    measures: ['purchaseQty', 'receivedQty', 'returnQty', 'actualQty', 'pendingQty'],
  });
  const item = rowsOf(result)[0]!;
  expect(one(item.purchaseQty)).toBe(10);
  expect(one(item.receivedQty)).toBe(7); // 订单回写净值：10 - 2 - 1
  expect(one(item.returnQty)).toBe(3);
  expect(one(item.actualQty)).toBe(7);
  expect(one(item.pendingQty)).toBe(3);

  // 与订单详情逐列一致：回写列本身就是净值。
  const detail = await jsonOf(await admin.fetch(`/purchase-orders/${orderId}`, get()));
  expect(one((detail.lines as Row[])[0]!.receivedQty)).toBe(7);

  // 反向：再退 2 必须计入（只统计第一张退货单的读者会停在 3）。
  await postedReturn(admin, connection, 'purchase', 'order', orderId, orderLineId, 2, '2026-11-29');
  const after = await run(admin, 'purchase_return_stats', {
    filters: { item: itemId, date: { from: '2026-11-20', to: '2026-11-30' } },
    dimensions: [],
    measures: ['receivedQty', 'returnQty', 'actualQty'],
  });
  expect(one(rowsOf(after)[0]!.receivedQty)).toBe(5);
  expect(one(rowsOf(after)[0]!.returnQty)).toBe(5);
  expect(one(rowsOf(after)[0]!.actualQty)).toBe(5);
});

test('销9：退货数量取已过账的销售退货单，草稿不计、多张退货全部计入', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const warehouseId = String((await createWarehouse(admin)).id);
  const orderDate = '2026-11-27';

  // 备货 10，销售订单 10、出库 10、退货过账 2 + 1，草稿退货 5 不计。
  await postedStockDoc(admin, connection, 'in', itemId, warehouseId, 10, '2026-11-10');
  const order = await createOrder(admin, 'sales', {
    orderDate, warehouseId, lines: [{ itemId, qty: 10, price: 100, taxRate: 0 }],
  });
  const orderId = String(order.id);
  const orderLineId = String(((order.lines as Row[])[0])!.id);
  await submit(admin, 'sales', orderId);
  const issue = await jsonOf(await admin.fetch(
    `/sales-orders/${orderId}/create-issue`, write({ warehouseId }),
  ));
  await connection.query.updateTable('stock_docs')
    .set({ docDate: '2026-11-25' }).where('id', '=', String(issue.id)).execute();
  const postedIssue = await admin.fetch(`/stock-docs/${String(issue.id)}/post`, write());
  expect(postedIssue.status).toBe(200);

  await postedReturn(admin, connection, 'sales', 'order', orderId, orderLineId, 2, '2026-11-26');
  await postedReturn(admin, connection, 'sales', 'order', orderId, orderLineId, 1, '2026-11-28');
  const draft = await admin.fetch('/sales-returns', write({
    sourceType: 'order', sourceId: orderId,
    lines: [{ sourceLineId: orderLineId, returnQty: 5 }],
  }));
  expect(draft.status).toBe(201);

  const result = await run(admin, 'sales_return_stats', {
    filters: { item: itemId, date: { from: '2026-11-20', to: '2026-11-30' } },
    dimensions: [],
    measures: ['salesQty', 'shippedQty', 'returnQty', 'actualQty', 'pendingQty'],
  });
  const item = rowsOf(result)[0]!;
  expect(one(item.salesQty)).toBe(10);
  // #1083 后「已发」按已过账出库数量记、不扣退货；实际 = 已发 − 退货，未发 = 销售 − 实际。
  expect(one(item.shippedQty)).toBe(10);
  expect(one(item.returnQty)).toBe(3);
  expect(one(item.actualQty)).toBe(7);
  expect(one(item.pendingQty)).toBe(3);

  // 反向：再退 2 必须计入。
  await postedReturn(admin, connection, 'sales', 'order', orderId, orderLineId, 2, '2026-11-29');
  const after = await run(admin, 'sales_return_stats', {
    filters: { item: itemId, date: { from: '2026-11-20', to: '2026-11-30' } },
    dimensions: [],
    measures: ['shippedQty', 'returnQty'],
  });
  expect(one(rowsOf(after)[0]!.shippedQty)).toBe(10);
  expect(one(rowsOf(after)[0]!.returnQty)).toBe(5);
});

test('入4：期初 = 区间开始前结存，期末 = 期初 + 区间内入 - 区间内出', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const warehouseId = String((await createWarehouse(admin)).id);
  const from = '2026-11-10';
  const to = '2026-11-20';

  // 区间前结存 4；区间内入 5、出 3。
  await postedStockDoc(admin, connection, 'in', itemId, warehouseId, 4, '2026-11-01');
  await postedStockDoc(admin, connection, 'in', itemId, warehouseId, 5, '2026-11-15');
  const salesOrder = await createOrder(admin, 'sales', { lines: [{ itemId, qty: 100 }] });
  await submit(admin, 'sales', String(salesOrder.id));
  await postedStockDoc(
    admin, connection, 'out', itemId, warehouseId, 3, '2026-11-16', String(salesOrder.id),
  );

  const result = await run(admin, 'stock_summary', {
    filters: { item: itemId, warehouse: warehouseId, date: { from, to } },
    dimensions: [],
    measures: ['openingQty', 'closingQty', 'inCount', 'outCount', 'inQty', 'outQty'],
  });
  const item = rowsOf(result)[0]!;
  expect(one(item.openingQty)).toBe(4);
  expect(one(item.inQty)).toBe(5);
  expect(one(item.outQty)).toBe(3);
  expect(one(item.closingQty)).toBe(6);
  expect(one(item.inCount)).toBe(1);
  expect(one(item.outCount)).toBe(1);

  // 反向：区间内再入 2，期末必须变成 8（漏计入库的读者仍回 6）。
  await postedStockDoc(admin, connection, 'in', itemId, warehouseId, 2, '2026-11-19');
  const after = await run(admin, 'stock_summary', {
    filters: { item: itemId, warehouse: warehouseId, date: { from, to } },
    dimensions: [],
    measures: ['openingQty', 'closingQty', 'inQty', 'outQty'],
  });
  expect(one(rowsOf(after)[0]!.openingQty)).toBe(4);
  expect(one(rowsOf(after)[0]!.inQty)).toBe(7);
  expect(one(rowsOf(after)[0]!.closingQty)).toBe(8);

  // 不带日期：期初 0，期末为全部流水净额 8。
  const all = await run(admin, 'stock_summary', {
    filters: { item: itemId, warehouse: warehouseId },
    dimensions: [],
    measures: ['openingQty', 'closingQty'],
  });
  expect(one(rowsOf(all)[0]!.openingQty)).toBe(0);
  expect(one(rowsOf(all)[0]!.closingQty)).toBe(8);
});

test('采2：已入库 / 退货 / 未入库金额各取各的字段，按含税单价与数量计算', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const warehouseId = String((await createWarehouse(admin)).id);
  const orderDate = '2026-11-27';

  // 甲 6×100、乙 5×50。甲收 6（退 2+1 后净值 3），乙收 5。
  const order = await createOrder(admin, 'purchase', {
    orderDate,
    warehouseId,
    lines: [
      { itemId: itemA, qty: 6, price: 100, taxRate: 0 },
      { itemId: itemB, qty: 5, price: 50, taxRate: 0 },
    ],
  });
  const orderId = String(order.id);
  const lines = order.lines as Row[];
  // 建单响应里的明细行顺序不保证与请求一致，按物品找行，别按数组下标。
  const lineA = String(lines.find((line) => String(line.itemId) === itemA)!.id);
  await submit(admin, 'purchase', orderId);
  const receiptResponse = await admin.fetch(
    `/purchase-orders/${orderId}/create-receipt`, write({ warehouseId }),
  );
  expect(receiptResponse.status, `建收货单失败：${await receiptResponse.clone().text()}`).toBe(201);
  const receipt = await jsonOf(receiptResponse);
  await connection.query.updateTable('stock_docs')
    .set({ docDate: '2026-11-25' }).where('id', '=', String(receipt.id)).execute();
  const postedReceipt = await admin.fetch(`/stock-docs/${String(receipt.id)}/post`, write());
  expect(postedReceipt.status).toBe(200);
  await postedReturn(admin, connection, 'purchase', 'order', orderId, lineA, 2, '2026-11-26');
  // 草稿退货 5 不计、区间外的退货 1 也计入（退货按订单已过账退货口径）。
  expect((await admin.fetch('/purchase-returns', write({
    sourceType: 'order', sourceId: orderId,
    lines: [{ sourceLineId: lineA, returnQty: 1 }],
  }))).status).toBe(201);

  const result = await run(admin, 'purchase_tracking', {
    filters: { supplier: String(order.supplierId) },
    dimensions: [],
    measures: [
      'receivedQty', 'receivedStockAmount', 'returnQty', 'returnAmount',
      'unreceivedQty', 'unreceivedStockAmount',
    ],
  });
  const item = rowsOf(result)[0]!;
  expect(one(item.receivedQty)).toBe(9); // (6-2) + 5
  expect(one(item.returnQty)).toBe(2);
  expect(one(item.unreceivedQty)).toBe(2); // (6-4) + (5-5)
  expect(one(item.receivedStockAmount)).toBe(650); // 4×100 + 5×50
  expect(one(item.returnAmount)).toBe(200); // 2×100
  expect(one(item.unreceivedStockAmount)).toBe(200); // 2×100
  // 金额列带货币标记，数量列不带。
  const columns = result.columns as { key: string; money?: boolean }[];
  for (const key of ['receivedStockAmount', 'returnAmount', 'unreceivedStockAmount']) {
    expect(columns.find((column) => column.key === key)?.money, `${key} 应是金额列`).toBe(true);
  }
  for (const key of ['receivedQty', 'returnQty', 'unreceivedQty']) {
    expect(columns.find((column) => column.key === key)?.money, `${key} 不应是金额列`).toBeFalsy();
  }

  // 反向：再退 1 必须计入，退货金额 300、已入库金额 550，未入库金额不变。
  await postedReturn(admin, connection, 'purchase', 'order', orderId, lineA, 1, '2026-11-28');
  const after = await run(admin, 'purchase_tracking', {
    filters: { supplier: String(order.supplierId) },
    dimensions: [],
    measures: ['receivedStockAmount', 'returnAmount', 'unreceivedStockAmount'],
  });
  expect(one(rowsOf(after)[0]!.receivedStockAmount)).toBe(550);
  expect(one(rowsOf(after)[0]!.returnAmount)).toBe(300);
  expect(one(rowsOf(after)[0]!.unreceivedStockAmount)).toBe(300);
});

test('财1：收支明细的金额由单据头汇总，来自两张收入与一张支出', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createPartner(admin, { isCustomer: true });
  const supplier = await createPartner(admin, { isSupplier: true });
  for (const amount of [120, 80]) {
    const created = await admin.fetch('/income-records', write({
      incomeDate: '2026-11-27', bindMode: 'none', amount,
      customerId: String(customer.id), confirm: true,
    }));
    expect(created.status, `建收入失败：${await created.clone().text()}`).toBe(201);
  }
  const expense = await admin.fetch('/expenses', write({
    expenseDate: '2026-11-27', bindMode: 'none', amount: 50,
    supplierId: String(supplier.id), confirm: true,
  }));
  expect(expense.status).toBe(201);

  const incomeSide = await run(admin, 'income_expense_detail', {
    filters: { customer: String(customer.id) },
    dimensions: [],
    measures: ['receivedAmount', 'expenseAmount', 'incomeAmountLocal', 'expenseAmountLocal'],
  });
  expect(one(rowsOf(incomeSide)[0]!.receivedAmount)).toBe(200);
  expect(one(rowsOf(incomeSide)[0]!.incomeAmountLocal)).toBe(200);
  expect(one(rowsOf(incomeSide)[0]!.expenseAmount)).toBe(0);

  const expenseSide = await run(admin, 'income_expense_detail', {
    filters: { supplier: String(supplier.id) },
    dimensions: [],
    measures: ['receivedAmount', 'expenseAmount', 'expenseAmountLocal'],
  });
  expect(one(rowsOf(expenseSide)[0]!.expenseAmount)).toBe(50);
  expect(one(rowsOf(expenseSide)[0]!.expenseAmountLocal)).toBe(50);

  // 外币单据：本应用没有汇率表，单据只存 currencyCode；按任务口径取 1，本币 = 原币。
  const foreign = await admin.fetch('/income-records', write({
    incomeDate: '2026-11-27', bindMode: 'none', amount: 60,
    customerId: String(customer.id), currencyCode: 'USD', confirm: true,
  }));
  expect(foreign.status, `建外币收入失败：${await foreign.clone().text()}`).toBe(201);

  // 反向：再登记一笔 30，收入合计必须到 290（少计只回 230 或 200）。
  const more = await admin.fetch('/income-records', write({
    incomeDate: '2026-11-27', bindMode: 'none', amount: 30,
    customerId: String(customer.id), confirm: true,
  }));
  expect(more.status).toBe(201);
  const after = await run(admin, 'income_expense_detail', {
    filters: { customer: String(customer.id) },
    dimensions: [],
    measures: ['receivedAmount', 'incomeAmountLocal'],
  });
  expect(one(rowsOf(after)[0]!.receivedAmount)).toBe(290);
  expect(one(rowsOf(after)[0]!.incomeAmountLocal)).toBe(290);
});

test('财2：订单含税总金额 / 优惠后金额 / 到票金额 / 到票总金额各取各的字段', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  await createDictEntry(connection, 'invoice_type', 'VAT');
  // 优惠前 1000、优惠 100、优惠后 900。
  const order = await createOrder(admin, 'purchase', {
    discountAmount: 100,
    lines: [{ itemId, qty: 10, price: 100, taxRate: 0 }],
  });
  const orderId = String(order.id);
  const supplierId = String(order.supplierId);
  const orderNo = String(order.orderNo);
  await submit(admin, 'purchase', orderId);

  const invoices: { invoiceNo: string; amount: number; docNo: string }[] = [];
  for (const amount of [200, 300]) {
    const invoiceNo = uniqueName('INV-');
    const created = await admin.fetch('/invoice-receipts', write({
      invoiceDate: '2026-11-28', bindMode: 'purchase_order',
      invoiceTypeCode: 'VAT', invoiceNo,
      lines: [{ purchaseOrderId: orderId, amount }], confirm: true,
    }));
    expect(created.status, `登记到票失败：${await created.clone().text()}`).toBe(201);
    invoices.push({ invoiceNo, amount, docNo: String((await jsonOf(created)).docNo) });
  }

  const result = await run(admin, 'invoice_receipt_detail', {
    filters: { supplier: supplierId },
    dimensions: ['purchaseOrderNo', 'invoiceNo'],
    measures: [
      'orderTaxIncludedAmount', 'postDiscountAmount',
      'receivedInvoiceAmount', 'totalReceivedInvoiceAmount',
    ],
  });
  const rows = rowsOf(result);
  expect(rows).toHaveLength(2);
  for (const [index, invoice] of invoices.entries()) {
    const row = byKey(rows, 'invoiceNo', invoice.invoiceNo);
    expect(String(row.purchaseOrderNo)).toBe(orderNo);
    expect(String(row.invoiceReceiptNo)).toBe(invoice.docNo);
    expect(one(row.orderTaxIncludedAmount)).toBe(1000);
    expect(one(row.postDiscountAmount)).toBe(900);
    expect(one(row.receivedInvoiceAmount)).toBe(invoice.amount);
    // 第一张累计 200，第二张累计 200+300。
    expect(one(row.totalReceivedInvoiceAmount)).toBe(index === 0 ? 200 : 500);
  }
});

test('财3：销售含税总金额 / 优惠后金额 / 发票金额 / 开票总金额各取各的字段', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  // 本用例独立运行（-t 过滤）也要有字典码，不与财2 共用。
  await createDictEntry(connection, 'invoice_type', 'VAT3');
  // 优惠前 800、优惠 100、优惠后 700。
  const order = await createOrder(admin, 'sales', {
    discountAmount: 100,
    lines: [{ itemId, qty: 8, price: 100, taxRate: 0 }],
  });
  const orderId = String(order.id);
  const customerId = String(order.customerId);
  const orderNo = String(order.orderNo);
  await submit(admin, 'sales', orderId);

  const invoices: { invoiceNo: string; amount: number; docNo: string }[] = [];
  for (const amount of [300, 200]) {
    const invoiceNo = uniqueName('SINV-');
    const created = await admin.fetch('/sale-invoice-records', write({
      invoiceDate: '2026-11-28', bindMode: 'sales_order',
      invoiceTypeCode: 'VAT3', invoiceNo,
      lines: [{ salesOrderId: orderId, amount }], confirm: true,
    }));
    expect(created.status, `登记开票失败：${await created.clone().text()}`).toBe(201);
    invoices.push({ invoiceNo, amount, docNo: String((await jsonOf(created)).docNo) });
  }

  const result = await run(admin, 'sale_invoice_detail', {
    filters: { customer: customerId },
    dimensions: ['salesOrderNo', 'invoiceNo'],
    measures: [
      'salesOrderTaxIncludedAmount', 'postDiscountAmount',
      'invoiceAmount', 'totalInvoiceAmount',
    ],
  });
  const rows = rowsOf(result);
  expect(rows).toHaveLength(2);
  for (const [index, invoice] of invoices.entries()) {
    const row = byKey(rows, 'invoiceNo', invoice.invoiceNo);
    expect(String(row.salesOrderNo)).toBe(orderNo);
    expect(String(row.saleInvoiceNo)).toBe(invoice.docNo);
    expect(one(row.salesOrderTaxIncludedAmount)).toBe(800);
    expect(one(row.postDiscountAmount)).toBe(700);
    expect(one(row.invoiceAmount)).toBe(invoice.amount);
    expect(one(row.totalInvoiceAmount)).toBe(index === 0 ? 300 : 500);
  }
});

test('财4 / 财5：上游单号显示单据编号，优惠后 / 明细金额 / 总金额各取各的字段', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const salesOrder = await createOrder(admin, 'sales', {
    discountAmount: 100,
    lines: [{ itemId, qty: 8, price: 100, taxRate: 0 }],
  });
  const salesOrderId = String(salesOrder.id);
  const salesOrderNo = String(salesOrder.orderNo);
  await submit(admin, 'sales', salesOrderId);

  const payer = uniqueName('付款方');
  const income = await admin.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'sales_order', payerName: payer,
    lines: [{ salesOrderId, amount: 120 }], confirm: true,
  }));
  expect(income.status, `建收入失败：${await income.clone().text()}`).toBe(201);
  const incomeDoc = await jsonOf(income);

  const incomeRows = await run(admin, 'income_record_detail', {
    filters: { payer },
    dimensions: ['salesOrder'],
    measures: ['postDiscountAmount', 'incomeAmount', 'totalIncomeAmount'],
  });
  const incomeRow = rowsOf(incomeRows)[0]!;
  expect(String(incomeRow.incomeRecordNo)).toBe(String(incomeDoc.docNo));
  expect(String(incomeRow.salesOrder)).toBe(salesOrderNo);
  expect(one(incomeRow.postDiscountAmount)).toBe(700);
  expect(one(incomeRow.incomeAmount)).toBe(120);
  expect(one(incomeRow.totalIncomeAmount)).toBe(120);

  // 没有绑定上游的收入记录：上游单号空、优惠后金额 null，金额仍按单据头出。
  const noPayer = uniqueName('无上游付款方');
  const none = await admin.fetch('/income-records', write({
    incomeDate: '2026-11-28', bindMode: 'none', amount: 40, payerName: noPayer, confirm: true,
  }));
  expect(none.status).toBe(201);
  const noneRows = await run(admin, 'income_record_detail', {
    filters: { payer: noPayer },
    dimensions: ['salesOrder'],
    measures: ['postDiscountAmount', 'incomeAmount', 'totalIncomeAmount'],
  });
  expect(rowsOf(noneRows)[0]!.postDiscountAmount).toBeNull();
  expect(String(rowsOf(noneRows)[0]!.salesOrder)).toBe('');
  expect(one(rowsOf(noneRows)[0]!.incomeAmount)).toBe(40);
  expect(one(rowsOf(noneRows)[0]!.totalIncomeAmount)).toBe(40);

  // 支出记录的上游是采购单号。
  const purchaseOrder = await createOrder(admin, 'purchase', {
    discountAmount: 100,
    lines: [{ itemId, qty: 10, price: 100, taxRate: 0 }],
  });
  const purchaseOrderId = String(purchaseOrder.id);
  const purchaseOrderNo = String(purchaseOrder.orderNo);
  await submit(admin, 'purchase', purchaseOrderId);
  const payee = uniqueName('收款方');
  const expense = await admin.fetch('/expenses', write({
    expenseDate: '2026-11-28', bindMode: 'purchase_order', payeeName: payee,
    lines: [{ purchaseOrderId, amount: 70 }], confirm: true,
  }));
  expect(expense.status, `建支出失败：${await expense.clone().text()}`).toBe(201);
  const expenseDoc = await jsonOf(expense);

  const expenseRows = await run(admin, 'expense_record_detail', {
    filters: { payee },
    dimensions: ['salesOrder'],
    measures: ['postDiscountAmount', 'expenseAmount', 'totalExpenseAmount'],
  });
  const expenseRow = rowsOf(expenseRows)[0]!;
  expect(String(expenseRow.expenseRecordNo)).toBe(String(expenseDoc.docNo));
  expect(String(expenseRow.salesOrder)).toBe(purchaseOrderNo);
  expect(one(expenseRow.postDiscountAmount)).toBe(900);
  expect(one(expenseRow.expenseAmount)).toBe(70);
  expect(one(expenseRow.totalExpenseAmount)).toBe(70);
});
