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
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-021 条目 11（差距表第 1 条）：采购订单详情五个台账页签的取数口径。
 * 五个页签各自读既有列表端点，只加**可选**筛选参数；本文件守三件事：
 * 1. 带参数时只回本订单的单据（入库按 sourceType+sourceId，其余按 purchaseOrderId）；
 * 2. 不带参数时行为逐字不变（同样的行照旧出现在全量列表里）；
 * 3. 没有对应读动作的会话直接调端点仍按既有授权 403，条目 11 不扩授权。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;

/** 走端点建好五类单据：已到货的采购订单 + 入库、检验、退货、到票、付款各一张。 */
async function createLedgerDocs(
  admin: TestSession,
  connection: Parameters<typeof createItem>[0],
): Promise<{ order: Row; others: Row; docNos: Record<string, string> }> {
  // 建一张供应商档案：createOrder 用它当采购单的对方，后续退货 / 到票 / 付款都挂它。
  await createPartner(admin, { isSupplier: true });
  const item = await createItem(connection);
  const warehouse = await createWarehouse(admin);
  const order = await createOrder(admin, 'purchase', {
    warehouseId: warehouse.id,
    lines: [{ itemId: item, qty: 5 }],
  });
  const orderId = String(order.id);
  const submitted = await admin.fetch(`/purchase-orders/${orderId}/submit`, write());
  expect(submitted.status, `下单失败：${await submitted.clone().text()}`).toBe(200);

  // 生成入库单并过账：订单有了到货数量，订单发起的退货才有得退。
  const receipt = await admin.fetch(`/purchase-orders/${orderId}/create-receipt`, write({
    warehouseId: warehouse.id,
  }));
  expect(receipt.status, `生成入库单失败：${await receipt.clone().text()}`).toBe(201);
  const receiptDoc = await jsonOf(receipt);
  const posted = await admin.fetch(`/stock-docs/${receiptDoc.id}/post`, write());
  expect(posted.status, `入库单过账失败：${await posted.clone().text()}`).toBe(200);

  const inspection = await admin.fetch('/inspections', write({
    scene: 'iqc',
    purchaseOrderId: orderId,
    lines: [{
      itemId: item,
      inspectionTypeCode: 'full',
      receivedQty: 1,
      inspectionQty: 1,
      qualifiedQty: 1,
      samplingQty: 0,
      samplingQualifiedQty: 0,
    }],
  }));
  expect(inspection.status, `建检验单失败：${await inspection.clone().text()}`).toBe(201);
  const inspectionDoc = await jsonOf(inspection);

  const orderLine = (order.lines as Row[])[0] as Row;
  const returnDoc = await admin.fetch('/purchase-returns', write({
    sourceType: 'order',
    sourceId: orderId,
    lines: [{ sourceLineId: orderLine.id, returnQty: 1 }],
  }));
  expect(returnDoc.status, `建退货单失败：${await returnDoc.clone().text()}`).toBe(201);
  const returnRow = await jsonOf(returnDoc);

  const expense = await admin.fetch('/expenses', write({
    expenseDate: '2026-12-01',
    bindMode: 'purchase_order',
    lines: [{ purchaseOrderId: orderId, amount: 100 }],
  }));
  expect(expense.status, `建付款记录失败：${await expense.clone().text()}`).toBe(201);
  const expenseDoc = await jsonOf(expense);

  const invoice = await admin.fetch('/invoice-receipts', write({
    invoiceDate: '2026-12-01',
    bindMode: 'purchase_order',
    lines: [{ purchaseOrderId: orderId, amount: 50 }],
  }));
  expect(invoice.status, `建到票记录失败：${await invoice.clone().text()}`).toBe(201);
  const invoiceDoc = await jsonOf(invoice);

  // 另一张订单也带一张入库单：过滤参数必须把它筛掉。
  const other = await createOrder(admin, 'purchase', {
    warehouseId: warehouse.id,
    lines: [{ itemId: item, qty: 2 }],
  });
  const otherSubmitted = await admin.fetch(
    `/purchase-orders/${String(other.id)}/submit`, write());
  expect(otherSubmitted.status).toBe(200);
  const otherReceipt = await admin.fetch(
    `/purchase-orders/${String(other.id)}/create-receipt`, write({ warehouseId: warehouse.id }));
  expect(otherReceipt.status).toBe(201);

  return {
    order,
    others: other,
    docNos: {
      receipt: String(receiptDoc.docNo),
      inspection: String(inspectionDoc.docNo),
      return: String(returnRow.docNo),
      expense: String(expenseDoc.docNo),
      invoice: String(invoiceDoc.docNo),
    },
  };
}

const docNosOf = (body: JsonBody): string[] =>
  (body.items as Row[] | undefined)?.map((row) => String(row.docNo)) ?? [];

test('五个台账过滤参数只回本订单的单据；不带参数时行为逐字不变', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { order, others, docNos } = await createLedgerDocs(admin, connection);
  const orderId = String(order.id);
  const otherId = String(others.id);

  // 入库：sourceType=purchase_order + sourceId=本订单 → 只回本单的入库单。
  const receipts = await jsonOf(await admin.fetch(
    `/stock-docs?sourceType=purchase_order&sourceId=${orderId}`, get()));
  expect(docNosOf(receipts)).toEqual([docNos.receipt]);
  // 只带 sourceId 也按来源单过滤（两个参数各自独立）。
  const bySourceOnly = await jsonOf(await admin.fetch(
    `/stock-docs?sourceId=${orderId}`, get()));
  expect(docNosOf(bySourceOnly)).toEqual([docNos.receipt]);
  // 按另一张订单反查：只回它自己的入库单（另一张草稿），不回本单的。
  const otherReceipts = await jsonOf(await admin.fetch(
    `/stock-docs?sourceType=purchase_order&sourceId=${otherId}`, get()));
  expect(docNosOf(otherReceipts)).not.toContain(docNos.receipt);
  expect(docNosOf(otherReceipts)).toHaveLength(1);

  // 到票 / 付款：按行上的 purchaseOrderId 反查。
  const invoices = await jsonOf(await admin.fetch(
    `/invoice-receipts?purchaseOrderId=${orderId}`, get()));
  expect(docNosOf(invoices)).toEqual([docNos.invoice]);
  const otherInvoices = await jsonOf(await admin.fetch(
    `/invoice-receipts?purchaseOrderId=${otherId}`, get()));
  expect(docNosOf(otherInvoices)).toEqual([]);

  const expenses = await jsonOf(await admin.fetch(
    `/expenses?purchaseOrderId=${orderId}`, get()));
  expect(docNosOf(expenses)).toEqual([docNos.expense]);
  const otherExpenses = await jsonOf(await admin.fetch(
    `/expenses?purchaseOrderId=${otherId}`, get()));
  expect(docNosOf(otherExpenses)).toEqual([]);

  // 检验：purchaseOrderId 是既有参数，页签沿用（守住页签取数口径不回退）。
  const inspections = await jsonOf(await admin.fetch(
    `/inspections?purchaseOrderId=${orderId}`, get()));
  expect(docNosOf(inspections)).toEqual([docNos.inspection]);

  // 退货：按订单发起的退货（sourceType=order）反查。
  const returns = await jsonOf(await admin.fetch(
    `/purchase-returns?purchaseOrderId=${orderId}`, get()));
  expect(docNosOf(returns)).toEqual([docNos.return]);
  const otherReturns = await jsonOf(await admin.fetch(
    `/purchase-returns?purchaseOrderId=${otherId}`, get()));
  expect(docNosOf(otherReturns)).toEqual([]);

  // 不带新参数：全量列表照旧回同样的行（老客户端的请求形状逐字不变）。
  const allReceipts = await jsonOf(await admin.fetch('/stock-docs', get()));
  expect(docNosOf(allReceipts)).toContain(docNos.receipt);
  const allInvoices = await jsonOf(await admin.fetch('/invoice-receipts', get()));
  expect(docNosOf(allInvoices)).toContain(docNos.invoice);
  const allExpenses = await jsonOf(await admin.fetch('/expenses', get()));
  expect(docNosOf(allExpenses)).toContain(docNos.expense);
  const allReturns = await jsonOf(await admin.fetch('/purchase-returns', get()));
  expect(docNosOf(allReturns)).toContain(docNos.return);

  // 检验单新建的订单窄读也按订单过滤（详情页「检验」按钮的预填取数）。
  // 本单已全部到货（received），不再进可检验清单；另一张只下单未到货的订单在列。
  const options = await jsonOf(await admin.fetch(
    `/inspections/order-options?purchaseOrderId=${otherId}`, get()));
  expect((options.items as Row[] | undefined)?.map((row) => String(row.id)))
    .toEqual([otherId]);
  const doneOptions = await jsonOf(await admin.fetch(
    `/inspections/order-options?purchaseOrderId=${orderId}`, get()));
  expect(doneOptions.items).toEqual([]);
}, TIMEOUT);

test('没有对应读动作的会话直接调五个列表端点仍按既有授权 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { order } = await createLedgerDocs(admin, connection);
  const orderId = String(order.id);
  // 只持采购订单读的会话：页签全都不出现，直接调端点也不放行。
  const { session } = await makeRoleUser(admin, testApp, unique('r021ledger'), [
    {
      resource: { type: 'composite', id: 'purchaseOrders' },
      actions: [{ action: 'view' }],
    },
  ]);
  for (const path of [
    `/stock-docs?sourceType=purchase_order&sourceId=${orderId}`,
    `/invoice-receipts?purchaseOrderId=${orderId}`,
    `/expenses?purchaseOrderId=${orderId}`,
    `/inspections?purchaseOrderId=${orderId}`,
    `/purchase-returns?purchaseOrderId=${orderId}`,
  ]) {
    const denied = await session.fetch(path, get());
    expect(denied.status, `${path} 应当 403`).toBe(403);
  }
}, TIMEOUT);
