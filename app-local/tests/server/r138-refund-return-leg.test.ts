// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { describe, expect, vi } from 'vitest';

import { loggingToken } from '@nocobase/app-server/logging';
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
import { DocSchema } from '../../server/routes/reconciliation-schemas.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 退款与退货腿第一片：客户退款记录、应收对账单的退货腿、作废前的金额后果。
 * 真 Postgres，数据一律编造。对应设计验收 1–8。
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 60_000;
const ACTIONS = ['view', 'create', 'update', 'confirm', 'void'];
const FINANCE_GRANTS = [
  ...['incomeRecords', 'saleInvoiceRecords', 'receivableRecons', 'payableRecons', 'expenses', 'invoiceReceipts']
    .map((id) => ({
      resource: { type: 'composite', id },
      actions: ACTIONS.map((action) => ({ action })),
    })),
  { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'financeView' }] },
  { resource: { type: 'composite', id: 'salesReturns' }, actions: [{ action: 'financeView' }] },
  { resource: { type: 'composite', id: 'purchaseOrders' }, actions: [{ action: 'financeView' }] },
];

type App = Parameters<typeof signIn>[0];

async function financeUser(admin: TestSession, app: App): Promise<TestSession> {
  const { session } = await makeRoleUser(admin, app, 'r138fin', FINANCE_GRANTS);
  return session;
}

async function expectStatus(response: Response, status: number): Promise<Row> {
  const text = await response.clone().text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return await jsonOf(response);
}

async function errorOf(response: Response): Promise<Row> {
  const body = await jsonOf(response);
  return (body.error ?? {}) as Row;
}

interface IssuedOrder {
  readonly orderId: string;
  readonly orderNo: string;
  readonly customerId: string;
  readonly orderLineIds: readonly string[];
  readonly outDocId: string;
  readonly outLineIds: readonly string[];
  readonly outDocNo: string;
  readonly warehouseId: string;
  readonly itemIds: readonly string[];
}

async function issuedOrder(
  admin: TestSession, connection: DatabaseConnection,
  options: { readonly qty?: number; readonly price?: number; readonly taxRate?: number | null; readonly lines?: number; readonly customerId?: string } = {},
): Promise<IssuedOrder> {
  const warehouseId = String((await createWarehouse(admin)).id);
  const lineCount = options.lines ?? 1;
  const itemIds: string[] = [];
  const orderLines: Row[] = [];
  for (let index = 0; index < lineCount; index += 1) {
    const itemId = await createItem(connection);
    itemIds.push(itemId);
    orderLines.push({
      itemId,
      qty: options.qty ?? 10,
      price: options.price ?? 100,
      ...(options.taxRate === null ? {} : { taxRate: options.taxRate ?? 0 }),
      deliveryDate: '2026-12-01',
    });
  }
  const order = await createOrder(admin, 'sales', {
    ...(options.customerId === undefined ? {} : { customerId: options.customerId }),
    lines: orderLines,
  });
  const orderId = String(order.id);
  expect((await admin.fetch(`/sales-orders/${orderId}/submit`, write())).status).toBe(200);
  // 先入库存够发货。
  const inbound = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    lines: itemIds.map((itemId) => ({ itemId, warehouseId, qty: 100 })),
  }));
  expect(inbound.status, `建入库单失败：${await inbound.clone().text()}`).toBe(201);
  const inboundId = String((await jsonOf(inbound)).id);
  await expectStatus(await admin.fetch(`/stock-docs/${inboundId}/post`, write()), 200);
  const generated = await admin.fetch(`/sales-orders/${orderId}/create-issue`, write({ warehouseId }));
  expect(generated.status, `生成出库单失败：${await generated.clone().text()}`).toBe(201);
  const doc = await jsonOf(generated);
  const outDocId = String(doc.id);
  expect((await admin.fetch(`/stock-docs/${outDocId}/post`, write())).status).toBe(200);
  const detail = await jsonOf(await admin.fetch(`/stock-docs/${outDocId}`, get()));
  return {
    orderId,
    orderNo: String(order.orderNo),
    customerId: String(order.customerId),
    orderLineIds: ((order.lines ?? []) as Row[]).map((line) => String(line.id)),
    outDocId,
    outLineIds: ((detail.lines ?? []) as Row[]).map((line) => String(line.id)),
    outDocNo: String(doc.docNo),
    warehouseId,
    itemIds,
  };
}

async function createRecon(
  finance: TestSession, body: Row,
): Promise<Row> {
  return await expectStatus(await finance.fetch('/receivable-recons', write(body)), 201);
}

async function reconBody(
  fx: IssuedOrder, overrides: Row = {},
): Promise<Row> {
  return {
    reconDate: '2026-12-20',
    customerId: fx.customerId,
    periodAmount: 1000,
    outStockDocIds: [fx.outDocId],
    ...overrides,
  };
}

async function confirmRecon(finance: TestSession, id: string): Promise<Row> {
  return await expectStatus(await finance.fetch(`/receivable-recons/${id}/confirm`, write()), 200);
}

async function income(
  finance: TestSession, body: Row,
): Promise<Row> {
  return await expectStatus(await finance.fetch('/income-records', write({
    incomeDate: '2026-12-20', ...body,
  })), 201);
}

async function invoice(
  finance: TestSession, body: Row,
): Promise<Row> {
  return await expectStatus(await finance.fetch('/sale-invoice-records', write({
    invoiceDate: '2026-12-20', ...body,
  })), 201);
}

async function getDoc(finance: TestSession, kind: 'income-records' | 'sale-invoice-records', id: string): Promise<Row> {
  return await expectStatus(await finance.fetch(`/${kind}/${id}`, get()), 200);
}

async function getRecon(finance: TestSession, id: string): Promise<Row> {
  return await expectStatus(await finance.fetch(`/receivable-recons/${id}`, get()), 200);
}

async function getOrder(admin: TestSession, id: string): Promise<Row> {
  return await expectStatus(await admin.fetch(`/sales-orders/${id}`, get()), 200);
}

async function getPurchaseOrder(admin: TestSession, id: string): Promise<Row> {
  return await expectStatus(await admin.fetch(`/purchase-orders/${id}`, get()), 200);
}

async function createSalesReturn(
  admin: TestSession,
  input: {
    readonly sourceType?: 'order' | 'stock_doc';
    readonly sourceId: string;
    readonly sourceLineId: string;
    readonly returnQty: number;
    readonly warehouseId: string;
  },
): Promise<{ returnDocId: string; docNo: string; stockDocId: string }> {
  const sourceType = input.sourceType ?? 'order';
  const created = await expectStatus(await admin.fetch('/sales-returns', write({
    sourceType,
    sourceId: input.sourceId,
    lines: [{
      sourceLineId: input.sourceLineId,
      returnQty: input.returnQty,
      ...(sourceType === 'order' ? { warehouseId: input.warehouseId } : {}),
    }],
  })), 201);
  const returnDocId = String(created.id);
  const posted = await expectStatus(await admin.fetch(`/sales-returns/${returnDocId}/post`, write()), 200);
  return {
    returnDocId,
    docNo: String(created.docNo),
    stockDocId: String(posted.stockDocId),
  };
}

async function postedInbound(
  admin: TestSession,
  body: { readonly reason: string; readonly partnerId: string; readonly itemId: string; readonly warehouseId: string },
): Promise<{ id: string; docNo: string }> {
  const created = await expectStatus(await admin.fetch('/stock-docs', write({
    docType: 'in',
    reason: body.reason,
    partnerId: body.partnerId,
    lines: [{ itemId: body.itemId, warehouseId: body.warehouseId, qty: 1 }],
  })), 201);
  const id = String(created.id);
  await expectStatus(await admin.fetch(`/stock-docs/${id}/post`, write()), 200);
  return { id, docNo: String(created.docNo) };
}

/** 验收 1 的 B7 场景：1000 的订单，两张收款 400 / 600，退 2 件并过账。 */
async function b7Fixture(admin: TestSession, app: App, connection: DatabaseConnection): Promise<{
  finance: TestSession;
  fx: IssuedOrder;
  recon: Row;
  receipts: readonly Row[];
  ret: { returnDocId: string; docNo: string; stockDocId: string };
}> {
  const finance = await financeUser(admin, app);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const recon = await createRecon(finance, await reconBody(fx));
  await confirmRecon(finance, String(recon.id));
  const first = await income(finance, {
    bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 400 }],
    confirm: true,
  });
  const second = await income(finance, {
    bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 600 }],
    confirm: true,
  });
  const ret = await createSalesReturn(admin, {
    sourceType: 'order',
    sourceId: fx.orderId,
    sourceLineId: fx.orderLineIds[0]!,
    returnQty: 2,
    warehouseId: fx.warehouseId,
  });
  return { finance, fx, recon, receipts: [first, second], ret };
}

test('验收 1 B7：追加退货腿本期 800，退款 200 绑对账单后核销 800、订单已收 800，原收款不动', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { finance, fx, recon, receipts, ret } = await b7Fixture(admin, testApp, connection);
  expect(Number((await getRecon(finance, String(recon.id))).reconciledIncomeAmount)).toBe(1000);
  expect(Number((await getOrder(admin, fx.orderId)).receivedAmount)).toBe(1000);

  const sourceDocs = await expectStatus(
    await finance.fetch(`/reconciliation/source-docs?kind=return&pageSize=100`, get()), 200,
  );
  const returnSource = (sourceDocs.items as Row[]).find((row) => row.id === ret.stockDocId);
  expect(returnSource, 'source-docs?kind=return 要列这张退货入库单').toBeDefined();
  expect(returnSource).toMatchObject({
    reason: 'sales_return', status: 'posted', partnerId: fx.customerId, amount: 200,
  });

  const appended = await expectStatus(
    await finance.fetch(`/receivable-recons/${String(recon.id)}/append-returns`, write({
      returnDocIds: [ret.stockDocId],
    })), 200,
  );
  expect(Number(appended.periodAmount), '追加退货腿后本期金额 1000 → 800').toBe(800);
  const returnLine = (appended.snapshotLines as Row[]).find((line) => line.sourceDocId === ret.stockDocId);
  expect(returnLine, '快照要追加退货行').toMatchObject({ side: 'return', taxIncludedAmount: 200 });
  const log = await connection.repository<Row>('operationLogs').findOne({
    filter: { docId: recon.id, action: 'append-return' },
  });
  expect(log, '追加退货腿要有操作记录').toBeDefined();
  expect(String(log?.changeSummary)).toContain('1000');
  expect(String(log?.changeSummary)).toContain('800');
  expect(String(log?.changeSummary)).toContain(ret.docNo);

  const refund = await income(finance, {
    bindMode: 'receivable_recon',
    isRefund: true,
    salesReturnId: ret.returnDocId,
    lines: [{ receivableReconId: recon.id, amount: 200 }],
    confirm: true,
  });
  expect(refund).toMatchObject({ isRefund: true, salesReturnId: ret.returnDocId, status: 'confirmed', totalAmount: 200 });

  const afterRecon = await getRecon(finance, String(recon.id));
  expect(Number(afterRecon.reconciledIncomeAmount), '已核销收款 800').toBe(800);
  expect(afterRecon.incomeStatus, '已核销收款到齐本期').toBe('settled');
  expect(Number(afterRecon.refundedAmount), '对账单显示退款合计').toBe(200);

  const afterOrder = await getOrder(admin, fx.orderId);
  expect(Number(afterOrder.receivedAmount), '订单已收显示净额 800').toBe(800);
  expect(Number(afterOrder.refundedAmount), '订单显示退款 200').toBe(200);

  // 原来的两张收款记录原样保留，没有被作废。
  for (const [receipt, amount] of [[receipts[0]!, 400], [receipts[1]!, 600]] as const) {
    const detail = await getDoc(finance, 'income-records', String(receipt.id));
    expect(detail.status, '原收款记录保持已确认').toBe('confirmed');
    expect(Number(detail.totalAmount)).toBe(amount);
  }

  // 财务的退货单选单窄读带金额、单号、数量（设计第 5 节）。
  const returnOptions = await expectStatus(
    await finance.fetch(`/sales-returns/finance-options?customerId=${encodeURIComponent(fx.customerId)}`, get()), 200,
  );
  const option = (returnOptions.items as Row[]).find((row) => row.id === ret.returnDocId);
  expect(option, '财务选得到已过账的销售退货单').toBeDefined();
  expect(option).toMatchObject({ docNo: ret.docNo, amount: 200 });
}, TIMEOUT);

test('验收 2 校验：退款超额 / 不绑定 / 开票传退款 / 退货单未过账，新建与更新都拦', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  await income(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 1000 }],
    confirm: true,
  });

  const tooMuch = await finance.fetch('/income-records', write({
    incomeDate: '2026-12-20', bindMode: 'sales_order', isRefund: true,
    lines: [{ salesOrderId: fx.orderId, amount: 1200 }], confirm: true,
  }));
  expect(tooMuch.status).toBe(422);
  expect(await errorOf(tooMuch)).toMatchObject({ reason: 'FINANCE_REFUND_EXCEEDS_RECEIVED' });

  const unbound = await finance.fetch('/income-records', write({
    incomeDate: '2026-12-20', bindMode: 'none', amount: 200, isRefund: true, confirm: true,
  }));
  expect(unbound.status).toBe(422);
  expect(await errorOf(unbound)).toMatchObject({ reason: 'FINANCE_REFUND_UNBOUND' });

  const draftRefund = await income(finance, {
    bindMode: 'sales_order', isRefund: true,
    lines: [{ salesOrderId: fx.orderId, amount: 200 }],
  });
  const updateUnbound = await finance.fetch(`/income-records/${String(draftRefund.id)}`, {
    ...write({ bindMode: 'none', amount: 200 }, 'PATCH'),
  });
  expect(updateUnbound.status).toBe(422);
  expect(await errorOf(updateUnbound)).toMatchObject({ reason: 'FINANCE_REFUND_UNBOUND' });

  const invoiceRefund = await finance.fetch('/sale-invoice-records', write({
    invoiceDate: '2026-12-20', bindMode: 'sales_order', isRefund: true,
    lines: [{ salesOrderId: fx.orderId, amount: 10 }],
  }));
  expect(invoiceRefund.status).toBe(422);

  const invoiceDraft = await invoice(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 10 }],
  });
  const patchInvoiceRefund = await finance.fetch(`/sale-invoice-records/${String(invoiceDraft.id)}`, {
    ...write({ isRefund: true }, 'PATCH'),
  });
  expect(patchInvoiceRefund.status).toBe(422);

  const draftReturn = await expectStatus(await admin.fetch('/sales-returns', write({
    sourceType: 'order', sourceId: fx.orderId,
    lines: [{ sourceLineId: fx.orderLineIds[0]!, returnQty: 1, warehouseId: fx.warehouseId }],
  })), 201);
  const badReturn = await finance.fetch('/income-records', write({
    incomeDate: '2026-12-20', bindMode: 'sales_order', isRefund: true,
    salesReturnId: draftReturn.id,
    lines: [{ salesOrderId: fx.orderId, amount: 100 }], confirm: true,
  }));
  expect(badReturn.status).toBe(422);

  // 绑对账单的退款也不能把已核销收款冲成负数（用一张没有绑订单收款的干净订单）。
  const reconFx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const recon = await createRecon(finance, await reconBody(reconFx));
  await confirmRecon(finance, String(recon.id));
  await income(finance, {
    bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 1000 }], confirm: true,
  });
  const reconRefund = await finance.fetch('/income-records', write({
    incomeDate: '2026-12-20', bindMode: 'receivable_recon', isRefund: true,
    lines: [{ receivableReconId: recon.id, amount: 1200 }], confirm: true,
  }));
  expect(reconRefund.status).toBe(422);
  expect(await errorOf(reconRefund)).toMatchObject({ reason: 'FINANCE_REFUND_EXCEEDS_RECEIVED' });
}, TIMEOUT);

test('验收 3 绑订单的退款：已收按净额减少，作废退款后恢复', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  await income(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 1000 }], confirm: true,
  });
  const refund = await income(finance, {
    bindMode: 'sales_order', isRefund: true,
    lines: [{ salesOrderId: fx.orderId, amount: 200 }], confirm: true,
  });
  let order = await getOrder(admin, fx.orderId);
  expect(Number(order.receivedAmount)).toBe(800);
  expect(Number(order.refundedAmount)).toBe(200);

  await expectStatus(await finance.fetch(`/income-records/${String(refund.id)}/void`, write({
    reason: '录错了',
  })), 200);
  order = await getOrder(admin, fx.orderId);
  expect(Number(order.receivedAmount)).toBe(1000);
  expect(Number(order.refundedAmount)).toBe(0);
}, TIMEOUT);

test('验收 4 追加退货腿的五个反例各 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const recon = await createRecon(finance, await reconBody(fx));
  await confirmRecon(finance, String(recon.id));

  const notSalesReturn = await postedInbound(admin, {
    reason: 'other_in', partnerId: fx.customerId,
    itemId: fx.itemIds[0]!, warehouseId: fx.warehouseId,
  });
  const notSalesReturnRes = await finance.fetch(
    `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [notSalesReturn.id] }),
  );
  expect(notSalesReturnRes.status).toBe(422);

  const unposted = await expectStatus(await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'sales_return', partnerId: fx.customerId,
    lines: [{ itemId: fx.itemIds[0]!, warehouseId: fx.warehouseId, qty: 1 }],
  })), 201);
  const unpostedRes = await finance.fetch(
    `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [unposted.id] }),
  );
  expect(unpostedRes.status).toBe(422);

  const otherFx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const otherReturn = await createSalesReturn(admin, {
    sourceType: 'order', sourceId: otherFx.orderId, sourceLineId: otherFx.orderLineIds[0]!,
    returnQty: 2, warehouseId: otherFx.warehouseId,
  });
  const otherCustomerRes = await finance.fetch(
    `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [otherReturn.stockDocId] }),
  );
  expect(otherCustomerRes.status).toBe(422);
  expect(await errorOf(otherCustomerRes)).toMatchObject({ reason: 'FINANCE_CUSTOMER_MIXED' });

  const occupiedReturn = await createSalesReturn(admin, {
    sourceType: 'order', sourceId: fx.orderId, sourceLineId: fx.orderLineIds[0]!,
    returnQty: 1, warehouseId: fx.warehouseId,
  });
  await createRecon(finance, await reconBody(fx, {
    periodAmount: 900, outStockDocIds: [], returnDocIds: [occupiedReturn.stockDocId],
  }));
  const occupiedRes = await finance.fetch(
    `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [occupiedReturn.stockDocId] }),
  );
  expect(occupiedRes.status).toBe(422);

  const duplicateReturn = await createSalesReturn(admin, {
    sourceType: 'order', sourceId: fx.orderId, sourceLineId: fx.orderLineIds[0]!,
    returnQty: 1, warehouseId: fx.warehouseId,
  });
  await expectStatus(await finance.fetch(
    `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [duplicateReturn.stockDocId] }),
  ), 200);
  const twiceRes = await finance.fetch(
    `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [duplicateReturn.stockDocId] }),
  );
  expect(twiceRes.status).toBe(422);

  const draftRecon = await createRecon(finance, await reconBody(fx));
  const draftRes = await finance.fetch(
    `/receivable-recons/${String(draftRecon.id)}/append-returns`, write({ returnDocIds: [occupiedReturn.stockDocId] }),
  );
  expect(draftRes.status).toBe(422);
}, TIMEOUT);

test('验收 5 新建对账单能勾退货入库单，本期金额必须大于 0', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const ret = await createSalesReturn(admin, {
    sourceType: 'order', sourceId: fx.orderId, sourceLineId: fx.orderLineIds[0]!,
    returnQty: 2, warehouseId: fx.warehouseId,
  });
  const recon = await createRecon(finance, await reconBody(fx, {
    periodAmount: 800, returnDocIds: [ret.stockDocId],
  }));
  const lines = recon.snapshotLines as Row[];
  expect(lines.some((line) => line.side === 'out' && line.sourceDocId === fx.outDocId)).toBe(true);
  const returnLine = lines.find((line) => line.side === 'return');
  expect(returnLine).toMatchObject({
    sourceDocId: ret.stockDocId, taxIncludedAmount: 200, sourceDocNo: expect.any(String),
  });
  expect(Number(recon.periodAmount)).toBe(800);

  const zeroPeriod = await finance.fetch('/receivable-recons', write(await reconBody(fx, {
    periodAmount: 0, returnDocIds: [ret.stockDocId],
  })));
  expect(zeroPeriod.status).toBe(422);

  // 已被未作废对账单占用的退货单不再出现在选单窄读里。
  const sourceDocs = await expectStatus(
    await finance.fetch('/reconciliation/source-docs?kind=return&pageSize=100', get()), 200,
  );
  expect((sourceDocs.items as Row[]).some((row) => row.id === ret.stockDocId)).toBe(false);

  const otherFx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const otherReturn = await createSalesReturn(admin, {
    sourceType: 'order', sourceId: otherFx.orderId, sourceLineId: otherFx.orderLineIds[0]!,
    returnQty: 1, warehouseId: otherFx.warehouseId,
  });
  const wrongCustomer = await finance.fetch('/receivable-recons', write(await reconBody(fx, {
    periodAmount: 900, returnDocIds: [otherReturn.stockDocId],
  })));
  expect(wrongCustomer.status).toBe(422);

  const notSalesReturn = await postedInbound(admin, {
    reason: 'other_in', partnerId: fx.customerId, itemId: fx.itemIds[0]!, warehouseId: fx.warehouseId,
  });
  const wrongReason = await finance.fetch('/receivable-recons', write(await reconBody(fx, {
    periodAmount: 900, returnDocIds: [notSalesReturn.id],
  })));
  expect(wrongReason.status).toBe(422);
}, TIMEOUT);

test('验收 6 绑订单的开票 / 收款计入所在已确认对账单的核销列，且不重复计', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { lines: 2, qty: 5, price: 100 });
  const recon = await createRecon(finance, await reconBody(fx, { periodAmount: 1000 }));
  await confirmRecon(finance, String(recon.id));

  // 订单在快照里有两行；绑订单的开票只计一次 300，不按快照行翻倍。
  const inv = await invoice(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 300 }], confirm: true,
  });
  let current = await getRecon(finance, String(recon.id));
  expect(Number(current.reconciledInvoiceAmount), '绑订单的开票计入对账单核销列且只计一次').toBe(300);
  expect(current.invoiceStatus).toBe('partial');
  expect(Number((await getOrder(admin, fx.orderId)).invoicedAmount)).toBe(300);

  const orderIncome = await income(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 400 }], confirm: true,
  });
  const reconIncome = await income(finance, {
    bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 100 }], confirm: true,
  });
  current = await getRecon(finance, String(recon.id));
  expect(Number(current.reconciledIncomeAmount), '绑订单 400 + 绑对账单 100 = 500，不重复计').toBe(500);
  expect(current.incomeStatus).toBe('partial');

  await expectStatus(await finance.fetch(`/sale-invoice-records/${String(inv.id)}/void`, write({
    reason: '录错了',
  })), 200);
  current = await getRecon(finance, String(recon.id));
  expect(Number(current.reconciledInvoiceAmount), '作废绑订单开票后对账单核销列回落').toBe(0);
  expect(current.invoiceStatus).toBe('unsettled');

  await expectStatus(await finance.fetch(`/income-records/${String(orderIncome.id)}/void`, write({
    reason: '录错了',
  })), 200);
  current = await getRecon(finance, String(recon.id));
  expect(Number(current.reconciledIncomeAmount), '作废绑订单收款后只剩绑对账单的 100').toBe(100);
  expect(Number((await getRecon(finance, String(recon.id))).reconciledIncomeAmount)).toBe(100);
  expect(Number(reconIncome.totalAmount)).toBe(100);
}, TIMEOUT);

test('验收 7 作废预览：三类单据列改前改后，干算不写库，与真作废一致', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const recon = await createRecon(finance, await reconBody(fx, { periodAmount: 1000 }));
  await confirmRecon(finance, String(recon.id));
  const first = await income(finance, {
    bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 400 }], confirm: true,
  });
  const second = await income(finance, {
    bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 600 }], confirm: true,
  });

  const beforePreview = {
    order: await getOrder(admin, fx.orderId),
    recon: await getRecon(finance, String(recon.id)),
  };
  const previewRes = await finance.fetch(
    `/finance/void-preview?docType=incomeRecords&docId=${encodeURIComponent(String(second.id))}`, get(),
  );
  expect(previewRes.status).toBe(200);
  const preview = await jsonOf(previewRes);
  const targets = preview.targets as Row[];
  const orderTarget = targets.find((row) => row.docType === 'salesOrders' && row.field === 'receivedAmount');
  expect(orderTarget, '预演说清订单已收变化').toMatchObject({
    docNo: expect.any(String), before: 1000, after: 400, label: expect.any(String),
  });
  const reconTarget = targets.find((row) => row.docType === 'receivableRecons' && row.field === 'reconciledIncomeAmount');
  expect(reconTarget, '预演说清对账单已核销收款变化').toMatchObject({
    docNo: recon.docNo, before: 1000, after: 400,
  });

  const afterPreview = {
    order: await getOrder(admin, fx.orderId),
    recon: await getRecon(finance, String(recon.id)),
  };
  expect(Number(afterPreview.order.receivedAmount), '预览不改库：订单已收').toBe(1000);
  expect(Number(afterPreview.recon.reconciledIncomeAmount), '预览不改库：对账单核销').toBe(1000);
  expect(beforePreview.order.receivedAmount).toBe(afterPreview.order.receivedAmount);

  await expectStatus(await finance.fetch(`/income-records/${String(second.id)}/void`, write({
    reason: '录错了',
  })), 200);
  expect(Number((await getOrder(admin, fx.orderId)).receivedAmount), '真作废后与预览一致').toBe(400);
  expect(Number((await getRecon(finance, String(recon.id))).reconciledIncomeAmount)).toBe(400);

  // 开票记录预览。
  const inv = await invoice(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 300 }], confirm: true,
  });
  const invPreviewRes = await finance.fetch(
    `/finance/void-preview?docType=saleInvoiceRecords&docId=${encodeURIComponent(String(inv.id))}`, get(),
  );
  expect(invPreviewRes.status).toBe(200);
  const invPreview = await jsonOf(invPreviewRes);
  const invTarget = (invPreview.targets as Row[]).find(
    (row) => row.docType === 'salesOrders' && row.field === 'invoicedAmount',
  );
  expect(invTarget, '开票预览列已开票变化').toMatchObject({ before: 300, after: 0 });
  await expectStatus(await finance.fetch(`/sale-invoice-records/${String(inv.id)}/void`, write({
    reason: '录错了',
  })), 200);
  expect(Number((await getOrder(admin, fx.orderId)).invoicedAmount)).toBe(0);

  // 对账单预览：作废对账单两列核销归零，订单已收回落。
  const reconPreviewRes = await finance.fetch(
    `/finance/void-preview?docType=receivableRecons&docId=${encodeURIComponent(String(recon.id))}`, get(),
  );
  expect(reconPreviewRes.status).toBe(200);
  const reconPreviewTargets = (await jsonOf(reconPreviewRes)).targets as Row[];
  expect(reconPreviewTargets).toContainEqual(expect.objectContaining({
    docType: 'receivableRecons', field: 'reconciledIncomeAmount', before: 400, after: 0,
  }));
  expect(reconPreviewTargets).toContainEqual(expect.objectContaining({
    docType: 'salesOrders', field: 'receivedAmount', before: 400, after: 0,
  }));
  await expectStatus(await finance.fetch(`/receivable-recons/${String(recon.id)}/void`, write({
    reason: '录错了',
  })), 200);
  expect(Number((await getRecon(finance, String(recon.id))).reconciledIncomeAmount)).toBe(0);
  expect(Number((await getOrder(admin, fx.orderId)).receivedAmount)).toBe(0);
  expect(Number(first.totalAmount)).toBe(400);
}, TIMEOUT);

test('验收 7 应付对账单也有作废预览，干算与真作废一致', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const supplier = await createPartner(admin, { isSupplier: true });
  const warehouse = await createWarehouse(admin);
  const itemId = await createItem(connection);
  const order = await createOrder(admin, 'purchase', {
    supplierId: supplier.id,
    lines: [{ itemId, qty: 10, price: 10, taxRate: 0 }],
  });
  const orderId = String(order.id);
  expect((await admin.fetch(`/purchase-orders/${orderId}/submit`, write())).status).toBe(200);
  const docId = `doc-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id: docId, docNo: `RK-${unique('P')}`, docType: 'in', reason: 'purchase_receipt',
    sourceType: 'purchase_order', sourceId: orderId, status: 'posted', remark: '',
    createdById: 'r138-test', createdAt: now, updatedAt: now, postedAt: now,
    partnerId: String(supplier.id), taxIncludedTotal: 100,
  }).execute();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `dl-${randomUUID()}`, docId, itemId, warehouseId: String(warehouse.id),
    batchNo: '', qty: 10, taxIncludedPrice: 10, taxRate: 0, taxIncludedAmount: 100, note: null,
  }).execute();
  const recon = await expectStatus(await finance.fetch('/payable-recons', write({
    reconDate: '2026-12-20', supplierId: supplier.id, periodAmount: 100,
    purchaseStockDocIds: [docId], settledAmounts: { [docId]: 100 },
  })), 201);
  await expectStatus(await finance.fetch(`/payable-recons/${String(recon.id)}/confirm`, write()), 200);
  await expectStatus(await finance.fetch('/expenses', write({
    expenseDate: '2026-12-20', bindMode: 'payable_recon',
    lines: [{ payableReconId: recon.id, amount: 100 }], confirm: true,
  })), 201);
  expect(Number((await getPurchaseOrder(admin, orderId)).paidAmount)).toBe(100);
  const previewRes = await finance.fetch(
    `/finance/void-preview?docType=payableRecons&docId=${encodeURIComponent(String(recon.id))}`, get(),
  );
  expect(previewRes.status).toBe(200);
  const targets = (await jsonOf(previewRes)).targets as Row[];
  expect(targets).toContainEqual(expect.objectContaining({
    docType: 'payableRecons', field: 'reconciledPaidAmount', before: 100, after: 0,
  }));
  expect(targets).toContainEqual(expect.objectContaining({
    docType: 'purchaseOrders', field: 'paidAmount', before: 100, after: 0,
  }));
  await expectStatus(await finance.fetch(`/payable-recons/${String(recon.id)}/void`, write({
    reason: '录错了',
  })), 200);
  expect(Number((await getPurchaseOrder(admin, orderId)).paidAmount)).toBe(0);
}, TIMEOUT);

test('验收 8 回写不变式：两收一退净额、作废任一张、重复确认 422、同幂等键不产生第二条', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);

  // 订单甲：两笔收款 600 + 400，退款 200，作废退款后回到 1000。
  const firstOrder = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  await income(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: firstOrder.orderId, amount: 600 }], confirm: true,
  });
  const receipt400 = await income(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: firstOrder.orderId, amount: 400 }], confirm: true,
  });
  const refund = await income(finance, {
    bindMode: 'sales_order', isRefund: true,
    lines: [{ salesOrderId: firstOrder.orderId, amount: 200 }], confirm: true,
  });
  expect(Number((await getOrder(admin, firstOrder.orderId)).receivedAmount)).toBe(800);
  await expectStatus(await finance.fetch(`/income-records/${String(refund.id)}/void`, write({
    reason: '录错了',
  })), 200);
  expect(Number((await getOrder(admin, firstOrder.orderId)).receivedAmount)).toBe(1000);

  // 订单乙：两笔收款 600 + 400，退款 200，作废 600 那张收款 → 400 - 200 = 200。
  const secondOrder = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const receipt600 = await income(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: secondOrder.orderId, amount: 600 }], confirm: true,
  });
  await income(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: secondOrder.orderId, amount: 400 }], confirm: true,
  });
  const secondRefund = await income(finance, {
    bindMode: 'sales_order', isRefund: true,
    lines: [{ salesOrderId: secondOrder.orderId, amount: 200 }], confirm: true,
  });
  expect(Number((await getOrder(admin, secondOrder.orderId)).receivedAmount)).toBe(800);
  await expectStatus(await finance.fetch(`/income-records/${String(receipt600.id)}/void`, write({
    reason: '录错了',
  })), 200);
  const secondAfterVoid = await getOrder(admin, secondOrder.orderId);
  expect(Number(secondAfterVoid.receivedAmount)).toBe(200);
  expect(Number(secondAfterVoid.refundedAmount)).toBe(200);

  // 重复确认 422。
  const repeat = await finance.fetch(`/income-records/${String(secondRefund.id)}/confirm`, write());
  expect(repeat.status).toBe(422);
  expect(await errorOf(repeat)).toMatchObject({ reason: 'FINANCE_NOT_DRAFT' });
  const repeatReceipt = await finance.fetch(`/income-records/${String(receipt400.id)}/confirm`, write());
  expect(repeatReceipt.status).toBe(422);

  // 同一幂等键重放不产生第二条记录。
  const idempotencyKey = `${Date.now()}.${randomUUID()}`;
  const headers = {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': idempotencyKey,
  };
  const body = {
    incomeDate: '2026-12-20', bindMode: 'sales_order',
    lines: [{ salesOrderId: firstOrder.orderId, amount: 100 }], confirm: true,
  };
  const firstPost = await finance.fetch('/income-records', { method: 'POST', headers, body: JSON.stringify(body) });
  expect(firstPost.status).toBe(201);
  const firstBody = await jsonOf(firstPost);
  const secondPost = await finance.fetch('/income-records', { method: 'POST', headers, body: JSON.stringify(body) });
  expect([200, 201]).toContain(secondPost.status);
  const secondBody = await jsonOf(secondPost);
  expect(secondBody.id, '同一幂等键回同一张记录').toBe(firstBody.id);
  const rows = await connection.query
    .selectFrom('income_records')
    .select('id')
    .where('doc_no', '=', String(firstBody.docNo))
    .execute();
  expect(rows.length, '同一幂等键只产生一条记录').toBe(1);
  const orderAfterIdempotency = await getOrder(admin, firstOrder.orderId);
  expect(Number(orderAfterIdempotency.receivedAmount)).toBe(1100);
}, TIMEOUT);

test('作废预览授权：没有该单据作废动作的角色 403，读库前先授权', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const rec = await income(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 100 }], confirm: true,
  });
  const { session: sales } = await makeRoleUser(admin, testApp, 'r138sales', [
    { resource: { type: 'composite', id: 'salesOrders' }, actions: [{ action: 'view' }] },
  ]);
  const denied = await sales.fetch(
    `/finance/void-preview?docType=incomeRecords&docId=${encodeURIComponent(String(rec.id))}`, get(),
  );
  expect(denied.status).toBe(403);
  const allowed = await finance.fetch(
    `/finance/void-preview?docType=incomeRecords&docId=${encodeURIComponent(String(rec.id))}`, get(),
  );
  expect(allowed.status).toBe(200);
}, TIMEOUT);

test('迁移前形态的记录读回 isRefund=false、salesReturnId=null', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const id = `legacy-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('income_records').values({
    id,
    doc_no: `INCM-LEGACY-${unique('L').slice(0, 8)}`,
    income_date: '2026-12-01',
    status: 'confirmed',
    bind_mode: 'none',
    remark: '',
    total_amount: 50,
    created_by_id: 'r138-legacy',
    created_at: now,
    updated_at: now,
  }).execute();
  const detail = await getDoc(finance, 'income-records', id);
  expect(detail).toMatchObject({ isRefund: false, salesReturnId: null });
}, TIMEOUT);

test('验收补记 A：作废收款会让已收变负时 422，原单据与数字都不变', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const receipt = await income(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 1000 }], confirm: true,
  });
  const refund = await income(finance, {
    bindMode: 'sales_order', isRefund: true,
    lines: [{ salesOrderId: fx.orderId, amount: 200 }], confirm: true,
  });
  expect(Number((await getOrder(admin, fx.orderId)).receivedAmount)).toBe(800);

  const preview = await expectStatus(await finance.fetch(
    `/finance/void-preview?docType=incomeRecords&docId=${encodeURIComponent(String(receipt.id))}`, get(),
  ), 200);
  expect(preview.targets as Row[]).toContainEqual(expect.objectContaining({
    docType: 'salesOrders', field: 'receivedAmount', before: 800, after: -200,
  }));

  const rejected = await finance.fetch(`/income-records/${String(receipt.id)}/void`, write({
    reason: '录错了',
  }));
  expect(rejected.status).toBe(422);
  const err = await errorOf(rejected);
  expect(err).toMatchObject({ reason: 'FINANCE_REFUND_EXCEEDS_RECEIVED' });
  const localized = (err.localizedMessage ?? {}) as Row;
  expect(String(localized.message ?? '')).toContain('作废之后已收会变成负数');

  const afterReceipt = await getDoc(finance, 'income-records', String(receipt.id));
  expect(afterReceipt.status, '被拒后原收款单仍是 confirmed').toBe('confirmed');
  expect((await getDoc(finance, 'income-records', String(refund.id))).status).toBe('confirmed');
  const order = await getOrder(admin, fx.orderId);
  expect(Number(order.receivedAmount), '被拒后订单已收不变').toBe(800);
  expect(Number(order.refundedAmount), '被拒后订单退款数不变').toBe(200);
}, TIMEOUT);

test('验收补记 B：作废兜底回写对账单会让已收变负时 422，原单据与数字都不变', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const recon = await createRecon(finance, await reconBody(fx, { periodAmount: 1000 }));
  await confirmRecon(finance, String(recon.id));
  const receipt = await income(finance, {
    bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 1000 }], confirm: true,
  });
  const refund = await income(finance, {
    bindMode: 'sales_order', isRefund: true,
    lines: [{ salesOrderId: fx.orderId, amount: 200 }], confirm: true,
  });
  const beforeOrder = await getOrder(admin, fx.orderId);
  expect(Number(beforeOrder.receivedAmount)).toBe(800);
  const beforeRecon = await getRecon(finance, String(recon.id));
  expect(beforeRecon.status).toBe('confirmed');

  const preview = await expectStatus(await finance.fetch(
    `/finance/void-preview?docType=receivableRecons&docId=${encodeURIComponent(String(recon.id))}`, get(),
  ), 200);
  expect(preview.targets as Row[]).toContainEqual(expect.objectContaining({
    docType: 'salesOrders', field: 'receivedAmount', before: 800, after: -200,
  }));

  const rejected = await finance.fetch(`/receivable-recons/${String(recon.id)}/void`, write({
    reason: '录错了',
  }));
  expect(rejected.status).toBe(422);
  const err = await errorOf(rejected);
  expect(err).toMatchObject({ reason: 'FINANCE_REFUND_EXCEEDS_RECEIVED' });
  const localized = (err.localizedMessage ?? {}) as Row;
  expect(String(localized.message ?? '')).toContain('作废之后已收会变成负数');

  const afterRecon = await getRecon(finance, String(recon.id));
  expect(afterRecon.status, '被拒后对账单仍是 confirmed').toBe('confirmed');
  expect(Number(afterRecon.reconciledIncomeAmount), '被拒后对账单核销额不变')
    .toBe(Number(beforeRecon.reconciledIncomeAmount));
  const order = await getOrder(admin, fx.orderId);
  expect(Number(order.receivedAmount), '被拒后订单已收不变').toBe(800);
  expect(Number(order.refundedAmount), '被拒后订单退款数不变').toBe(200);
  expect((await getDoc(finance, 'income-records', String(receipt.id))).status).toBe('confirmed');
  expect((await getDoc(finance, 'income-records', String(refund.id))).status).toBe('confirmed');
}, TIMEOUT);

test('验收补记反例：先作废退款、再作废收款能成功', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const receipt = await income(finance, {
    bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 1000 }], confirm: true,
  });
  const refund = await income(finance, {
    bindMode: 'sales_order', isRefund: true,
    lines: [{ salesOrderId: fx.orderId, amount: 200 }], confirm: true,
  });
  expect(Number((await getOrder(admin, fx.orderId)).receivedAmount)).toBe(800);

  await expectStatus(await finance.fetch(`/income-records/${String(refund.id)}/void`, write({
    reason: '录错了',
  })), 200);
  let order = await getOrder(admin, fx.orderId);
  expect(Number(order.receivedAmount)).toBe(1000);
  expect(Number(order.refundedAmount)).toBe(0);

  await expectStatus(await finance.fetch(`/income-records/${String(receipt.id)}/void`, write({
    reason: '录错了',
  })), 200);
  order = await getOrder(admin, fx.orderId);
  expect(Number(order.receivedAmount)).toBe(0);
  expect((await getDoc(finance, 'income-records', String(receipt.id))).status).toBe('void');
  expect((await getDoc(finance, 'income-records', String(refund.id))).status).toBe('void');
}, TIMEOUT);

test('补记核实：退货来自无订单来源出库单时，单订单兜底仍把已收与退款计到订单', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  // 手工销售出库单没有订单来源：直接写一张已过账的 stock_doc（过账接口要求 sales_issue 带来源订单）。
  const manualOutId = `doc-${randomUUID()}`;
  const manualLineId = `dl-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id: manualOutId, docNo: `CK-${unique('M')}`, docType: 'out', reason: 'sales_issue',
    status: 'posted', partnerId: fx.customerId, remark: '',
    createdById: 'r138-test', createdAt: now, updatedAt: now, postedAt: now,
    taxIncludedTotal: 100,
  }).execute();
  await connection.query.insertInto('stock_doc_lines').values({
    id: manualLineId, docId: manualOutId, itemId: fx.itemIds[0]!,
    warehouseId: fx.warehouseId, batchNo: '', qty: 1,
    taxIncludedPrice: 100, taxRate: 0, taxIncludedAmount: 100, note: null,
  }).execute();
  const salesReturn = await expectStatus(await admin.fetch('/sales-returns', write({
    sourceType: 'stock_doc',
    sourceId: manualOutId,
    lines: [{ sourceLineId: manualLineId, returnQty: 1 }],
  })), 201);
  const posted = await expectStatus(
    await admin.fetch(`/sales-returns/${String(salesReturn.id)}/post`, write()), 200,
  );
  const returnStockId = String(posted.stockDocId);
  const returnStock = await connection.query.selectFrom('stock_docs')
    .select('source_type', 'source_id').where('id', '=', returnStockId).executeTakeFirstOrThrow();
  expect(returnStock.source_type, '复现前提：退货入库单没有订单来源').toBeNull();

  const recon = await createRecon(finance, await reconBody(fx, { periodAmount: 1000 }));
  await confirmRecon(finance, String(recon.id));
  await expectStatus(await finance.fetch(
    `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [returnStockId] }),
  ), 200);

  await income(finance, {
    bindMode: 'receivable_recon',
    lines: [{ receivableReconId: recon.id, amount: 1000 }], confirm: true,
  });
  let order = await getOrder(admin, fx.orderId);
  expect(Number(order.receivedAmount), '单订单兜底仍应把绑对账单的 1000 计到订单').toBe(1000);

  await income(finance, {
    bindMode: 'receivable_recon', isRefund: true,
    lines: [{ receivableReconId: recon.id, amount: 200 }], confirm: true,
  });
  order = await getOrder(admin, fx.orderId);
  expect(Number(order.receivedAmount), '订单已收 1000 − 200').toBe(800);
  expect(Number(order.refundedAmount), '退款合计仍应计到订单').toBe(200);
}, TIMEOUT);

test('核实 2.1：POST 收入/开票不带 Idempotency-Key 与请求号头时不能 400', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const finance = await financeUser(admin, testApp);
  const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
  const headers = { 'content-type': 'application/json', origin: 'http://localhost' };
  const create = async (path: string, body: Row): Promise<Response> => await finance.fetch(path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const incomeRes = await create('/income-records', {
    incomeDate: '2026-12-20', bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 100 }], confirm: true,
  });
  await expectStatus(incomeRes, 201);
  const invoiceRes = await create('/sale-invoice-records', {
    invoiceDate: '2026-12-20', bindMode: 'sales_order',
    lines: [{ salesOrderId: fx.orderId, amount: 50 }], confirm: true,
  });
  await expectStatus(invoiceRes, 201);
  const order = await getOrder(admin, fx.orderId);
  expect(Number(order.receivedAmount)).toBe(100);
  expect(Number(order.invoicedAmount)).toBe(50);
}, TIMEOUT);

describe('补记二：独立查错后的裁决 A–I', () => {
  test('补记二 A：退款在首页统计、收入报表与客户台账里取负并带退款标识', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const day = '2042-03-15';
    const run = async (key: string, body: Row): Promise<Row> => await expectStatus(
      await admin.fetch(`/reports/${key}/run`, write(body)), 200,
    );
    const salesBefore = await run('sales_income_expense', {
      filters: {}, dimensions: [], measures: ['incomeAmount', 'postDiscountAmount'],
    });
    const sumOf = (body: Row, key: string): number =>
      (body.items as Row[]).reduce((sum, row) => sum + Number(row[key] ?? 0), 0);
    const baseIncome = sumOf(salesBefore, 'incomeAmount');
    const baseDiscount = sumOf(salesBefore, 'postDiscountAmount');
    const receiptPayer = unique('收');
    const refundPayer = unique('退');
    const receipt = await income(finance, {
      incomeDate: day, bindMode: 'sales_order', payerName: receiptPayer,
      lines: [{ salesOrderId: fx.orderId, amount: 1000 }], confirm: true,
    });
    const refund = await income(finance, {
      incomeDate: day, bindMode: 'sales_order', isRefund: true, payerName: refundPayer,
      lines: [{ salesOrderId: fx.orderId, amount: 200 }], confirm: true,
    });

    const stats = await expectStatus(await admin.fetch(
      `/home/finance-stats?from=${day}&to=${day}`, get(),
    ), 200);
    expect(Number(stats.salesRevenue), '首页销售收入 1000 − 200').toBe(800);

    const detail = await run('income_expense_detail', {
      filters: { customer: fx.customerId }, dimensions: [],
      measures: ['receivedAmount', 'incomeAmountLocal'],
    });
    expect(Number((detail.items as Row[])[0]?.receivedAmount), '财1 收入 1000 − 200').toBe(800);
    expect(Number((detail.items as Row[])[0]?.incomeAmountLocal), '财1 本币收入 800').toBe(800);

    const salesReport = await run('sales_income_expense', {
      filters: {}, dimensions: [],
      measures: ['incomeAmount', 'postDiscountAmount'],
    });
    expect(sumOf(salesReport, 'incomeAmount') - baseIncome, '销15 收入净增 800').toBe(800);
    expect(sumOf(salesReport, 'postDiscountAmount') - baseDiscount, '销15 优惠后金额净增 800').toBe(800);

    for (const [payer, expected, discount] of [
      [receiptPayer, 1000, 1000], [refundPayer, -200, -1000],
    ] as const) {
      const oneRow = await run('income_record_detail', {
        filters: { payer }, dimensions: [],
        measures: ['postDiscountAmount', 'incomeAmount', 'totalIncomeAmount'],
      });
      const row = (oneRow.items as Row[])[0]!;
      expect(Number(row.incomeAmount), `财4 ${payer} incomeAmount`).toBe(expected);
      expect(Number(row.totalIncomeAmount), `财4 ${payer} totalIncomeAmount`).toBe(expected);
      expect(Number(row.postDiscountAmount), `财4 ${payer} postDiscountAmount 也按行取负`).toBe(discount);
    }

    const ledger = await expectStatus(await admin.fetch(
      `/customers/${encodeURIComponent(fx.customerId)}/finance-ledger?kind=income&pageSize=50`, get(),
    ), 200);
    const items = ledger.items as Row[];
    const receiptRow = items.find((row) => row.docNo === receipt.docNo);
    const refundRow = items.find((row) => row.docNo === refund.docNo);
    expect(receiptRow).toMatchObject({ isRefund: false, amount: 1000 });
    expect(refundRow, '客户台账带 isRefund 与负金额').toMatchObject({ isRefund: true, amount: -200 });
  }, TIMEOUT);

  test('补记二 B：先登记绑订单收款/开票、后确认对账单时核销列立即重算', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    await income(finance, {
      bindMode: 'sales_order',
      lines: [{ salesOrderId: fx.orderId, amount: 400 }], confirm: true,
    });
    await invoice(finance, {
      bindMode: 'sales_order',
      lines: [{ salesOrderId: fx.orderId, amount: 300 }], confirm: true,
    });
    const recon = await createRecon(finance, await reconBody(fx, { periodAmount: 1000 }));
    const confirmed = await confirmRecon(finance, String(recon.id));
    expect(Number(confirmed.reconciledIncomeAmount), '确认响应立即核销收款 400').toBe(400);
    expect(Number(confirmed.reconciledInvoiceAmount), '确认响应立即核销开票 300').toBe(300);
    expect(confirmed.incomeStatus).toBe('partial');
    expect(confirmed.invoiceStatus).toBe('partial');
    const detail = await getRecon(finance, String(recon.id));
    expect(Number(detail.reconciledIncomeAmount), 'GET 再读核销收款仍是 400').toBe(400);
    expect(Number(detail.reconciledInvoiceAmount), 'GET 再读核销开票仍是 300').toBe(300);
  }, TIMEOUT);

  test('补记二 C：单订单对账单有逐单核销金额时，绑对账单退款也扣订单已收', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const recon = await createRecon(finance, await reconBody(fx, {
      periodAmount: 1000, settledAmounts: { [fx.outDocId]: 400 },
    }));
    await confirmRecon(finance, String(recon.id));
    await income(finance, {
      bindMode: 'receivable_recon',
      lines: [{ receivableReconId: recon.id, amount: 600 }], confirm: true,
    });
    const refund = await income(finance, {
      bindMode: 'receivable_recon', isRefund: true,
      lines: [{ receivableReconId: recon.id, amount: 200 }], confirm: true,
    });
    expect(refund.status).toBe('confirmed');
    const order = await getOrder(admin, fx.orderId);
    expect(Number(order.receivedAmount), '订单已收 400 明示核销 − 200 退款').toBe(200);
    expect(Number(order.refundedAmount), '订单退款合计 200').toBe(200);
    const afterRecon = await getRecon(finance, String(recon.id));
    expect(Number(afterRecon.reconciledIncomeAmount), '对账单核销 600 − 200').toBe(400);
    expect(Number(afterRecon.refundedAmount), '对账单退款合计 200').toBe(200);
  }, TIMEOUT);

  test('补记二 C：多订单或只有退货行的对账单上确认绑对账单退款 422 FINANCE_REFUND_UNMAPPED', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const first = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const second = await issuedOrder(admin, connection, {
      qty: 10, price: 100, customerId: first.customerId,
    });
    const multi = await createRecon(finance, await reconBody(first, {
      periodAmount: 2000, outStockDocIds: [first.outDocId, second.outDocId],
    }));
    await confirmRecon(finance, String(multi.id));
    const draft = await income(finance, {
      bindMode: 'receivable_recon', isRefund: true,
      lines: [{ receivableReconId: multi.id, amount: 200 }],
    });
    const rejectMulti = await finance.fetch(`/income-records/${String(draft.id)}/confirm`, write());
    expect(rejectMulti.status).toBe(422);
    const multiErr = await errorOf(rejectMulti);
    expect(multiErr).toMatchObject({ reason: 'FINANCE_REFUND_UNMAPPED' });
    expect(String((multiErr.localizedMessage as Row | undefined)?.message ?? ''))
      .toContain('这张对账单没有对应到一张具体的销售订单（含多张订单，或含不出自订单的出库单），退款请绑定具体的销售订单');
    expect((await getDoc(finance, 'income-records', String(draft.id))).status).toBe('draft');

    const ret = await createSalesReturn(admin, {
      sourceType: 'order', sourceId: first.orderId, sourceLineId: first.orderLineIds[0]!,
      returnQty: 1, warehouseId: first.warehouseId,
    });
    const onlyReturn = await createRecon(finance, await reconBody(first, {
      periodAmount: 100, outStockDocIds: [], returnDocIds: [ret.stockDocId],
    }));
    await confirmRecon(finance, String(onlyReturn.id));
    const draftNoOut = await income(finance, {
      bindMode: 'receivable_recon', isRefund: true,
      lines: [{ receivableReconId: onlyReturn.id, amount: 100 }],
    });
    const rejectNone = await finance.fetch(`/income-records/${String(draftNoOut.id)}/confirm`, write());
    expect(rejectNone.status).toBe(422);
    expect(await errorOf(rejectNone)).toMatchObject({ reason: 'FINANCE_REFUND_UNMAPPED' });
  }, TIMEOUT);

  test('补记二 D：逐单核销超过净收款时拦住（收款 400 + 退款 200，核销 400）', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const recon = await createRecon(finance, await reconBody(fx, {
      periodAmount: 1000, settledAmounts: { [fx.outDocId]: 400 },
    }));
    await confirmRecon(finance, String(recon.id));
    await income(finance, {
      bindMode: 'receivable_recon',
      lines: [{ receivableReconId: recon.id, amount: 400 }], confirm: true,
    });
    const refund = await finance.fetch('/income-records', write({
      incomeDate: '2026-12-20', bindMode: 'receivable_recon', isRefund: true,
      lines: [{ receivableReconId: recon.id, amount: 200 }], confirm: true,
    }));
    expect(refund.status).toBe(422);
    expect(await errorOf(refund)).toMatchObject({ reason: 'FINANCE_SETTLED_AMOUNT_EXCEEDED' });
  }, TIMEOUT);

  test('补记二 D：绑订单收款也计入上限，逐单核销 800 合法放行（不误拦）', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    await income(finance, {
      bindMode: 'sales_order',
      lines: [{ salesOrderId: fx.orderId, amount: 400 }], confirm: true,
    });
    const recon = await createRecon(finance, await reconBody(fx, {
      periodAmount: 1000, settledAmounts: { [fx.outDocId]: 800 },
    }));
    await confirmRecon(finance, String(recon.id));
    const reconIncome = await income(finance, {
      bindMode: 'receivable_recon',
      lines: [{ receivableReconId: recon.id, amount: 400 }], confirm: true,
    });
    expect(reconIncome.status).toBe('confirmed');
    const after = await getRecon(finance, String(recon.id));
    expect(Number(after.reconciledIncomeAmount), '绑订单 400 + 绑对账单 400 = 800').toBe(800);
  }, TIMEOUT);

  test('补记二 E：更新对账单只传出库单或只传退货单清单 422，两个都传正常', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const ret = await createSalesReturn(admin, {
      sourceType: 'order', sourceId: fx.orderId, sourceLineId: fx.orderLineIds[0]!,
      returnQty: 2, warehouseId: fx.warehouseId,
    });
    const draft = await createRecon(finance, await reconBody(fx, {
      periodAmount: 800, returnDocIds: [ret.stockDocId],
    }));
    const wrongMessage = '要改来源请同时传出库单与退货单两个清单，没有就传空清单';
    for (const body of [
      { returnDocIds: [ret.stockDocId] },
      { outStockDocIds: [fx.outDocId] },
    ]) {
      const rejected = await finance.fetch(`/receivable-recons/${String(draft.id)}`, write(body, 'PATCH'));
      expect(rejected.status).toBe(422);
      const err = await errorOf(rejected);
      expect(err).toMatchObject({ reason: 'FINANCE_LINE_INVALID' });
      expect(String((err.localizedMessage as Row | undefined)?.message ?? '')).toContain(wrongMessage);
    }
    const ok = await expectStatus(await finance.fetch(`/receivable-recons/${String(draft.id)}`, write({
      outStockDocIds: [fx.outDocId], returnDocIds: [ret.stockDocId],
    }, 'PATCH')), 200);
    expect((ok.snapshotLines as Row[]).some((line) => line.side === 'out')).toBe(true);
    expect((ok.snapshotLines as Row[]).some((line) => line.side === 'return')).toBe(true);
  }, TIMEOUT);

  test('补记二 F：无税率退货按单价×数量计金额，两个窄读与追加/新建同口径；零金额退货追加 422', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100, taxRate: null });
    const ret = await createSalesReturn(admin, {
      sourceType: 'order', sourceId: fx.orderId, sourceLineId: fx.orderLineIds[0]!,
      returnQty: 2, warehouseId: fx.warehouseId,
    });
    const options = await expectStatus(await finance.fetch(
      `/sales-returns/finance-options?customerId=${encodeURIComponent(fx.customerId)}`, get(),
    ), 200);
    expect((options.items as Row[]).find((row) => row.id === ret.returnDocId))
      .toMatchObject({ amount: 200 });
    const sourceDocs = await expectStatus(await finance.fetch(
      '/reconciliation/source-docs?kind=return&pageSize=100', get(),
    ), 200);
    expect((sourceDocs.items as Row[]).find((row) => row.id === ret.stockDocId))
      .toMatchObject({ amount: 200 });

    const recon = await createRecon(finance, await reconBody(fx, { periodAmount: 1000 }));
    const outLine = (recon.snapshotLines as Row[]).find((line) => line.side === 'out');
    expect(Number(outLine?.taxIncludedAmount), '出库快照行也按 100×10 兜底').toBe(1000);
    await confirmRecon(finance, String(recon.id));
    const appended = await expectStatus(await finance.fetch(
      `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [ret.stockDocId] }),
    ), 200);
    expect(Number(appended.periodAmount), '追加退货后净额 1000 − 200').toBe(800);
    const returnLine = (appended.snapshotLines as Row[]).find((line) => line.side === 'return');
    expect(Number(returnLine?.taxIncludedAmount), '退货快照行按 100×2 兜底').toBe(200);

    const fx2 = await issuedOrder(admin, connection, { qty: 10, price: 100, taxRate: null });
    const ret2 = await createSalesReturn(admin, {
      sourceType: 'order', sourceId: fx2.orderId, sourceLineId: fx2.orderLineIds[0]!,
      returnQty: 2, warehouseId: fx2.warehouseId,
    });
    const newRecon = await createRecon(finance, await reconBody(fx2, {
      periodAmount: 800, returnDocIds: [ret2.stockDocId],
    }));
    const newOut = (newRecon.snapshotLines as Row[]).find((line) => line.side === 'out');
    const newReturn = (newRecon.snapshotLines as Row[]).find((line) => line.side === 'return');
    expect(Number(newOut?.taxIncludedAmount)).toBe(1000);
    expect(Number(newReturn?.taxIncludedAmount)).toBe(200);

    const zeroCreated = await expectStatus(await admin.fetch('/stock-docs', write({
      docType: 'in', reason: 'sales_return', partnerId: fx.customerId,
      lines: [{ itemId: fx.itemIds[0]!, warehouseId: fx.warehouseId, qty: 1 }],
    })), 201);
    await expectStatus(await admin.fetch(`/stock-docs/${String(zeroCreated.id)}/post`, write()), 200);
    const zeroAppend = await finance.fetch(
      `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [String(zeroCreated.id)] }),
    );
    expect(zeroAppend.status).toBe(422);
    const zeroErr = await errorOf(zeroAppend);
    expect(zeroErr).toMatchObject({ reason: 'FINANCE_LINE_INVALID' });
    expect(String((zeroErr.localizedMessage as Row | undefined)?.message ?? ''))
      .toContain('这张退货入库单的行没有金额，算不出本期对账金额；请先补单价');
  }, TIMEOUT);

  test('补记二 G：追加别订单的退货行不把该订单收款/退款吸进本对账单', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const orderA = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const orderB = await issuedOrder(admin, connection, {
      qty: 10, price: 100, customerId: orderA.customerId,
    });
    await income(finance, {
      bindMode: 'sales_order',
      lines: [{ salesOrderId: orderB.orderId, amount: 600 }], confirm: true,
    });
    await income(finance, {
      bindMode: 'sales_order', isRefund: true,
      lines: [{ salesOrderId: orderB.orderId, amount: 200 }], confirm: true,
    });
    const recon = await createRecon(finance, await reconBody(orderA, { periodAmount: 1000 }));
    await confirmRecon(finance, String(recon.id));
    const returnB = await createSalesReturn(admin, {
      sourceType: 'order', sourceId: orderB.orderId, sourceLineId: orderB.orderLineIds[0]!,
      returnQty: 2, warehouseId: orderB.warehouseId,
    });
    const appended = await expectStatus(await finance.fetch(
      `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [returnB.stockDocId] }),
    ), 200);
    expect(Number(appended.refundedAmount), '别订单的退款不进本对账单').toBe(0);

    await income(finance, {
      bindMode: 'sales_order',
      lines: [{ salesOrderId: orderA.orderId, amount: 400 }], confirm: true,
    });
    const after = await getRecon(finance, String(recon.id));
    expect(Number(after.reconciledIncomeAmount), '只计订单 A 的收款 400').toBe(400);
    expect(Number(after.refundedAmount), '退款合计仍为 0').toBe(0);
    const orderAAfter = await getOrder(admin, orderA.orderId);
    expect(Number(orderAAfter.refundedAmount), '订单 A 没有退款').toBe(0);
  }, TIMEOUT);

  test('补记二 H：退货单与退款客户不一致拒绝；更新 isRefund:false 带非空退货单拒绝', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fxA = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const fxB = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const returnA = await createSalesReturn(admin, {
      sourceType: 'order', sourceId: fxA.orderId, sourceLineId: fxA.orderLineIds[0]!,
      returnQty: 1, warehouseId: fxA.warehouseId,
    });
    const returnB = await createSalesReturn(admin, {
      sourceType: 'order', sourceId: fxB.orderId, sourceLineId: fxB.orderLineIds[0]!,
      returnQty: 1, warehouseId: fxB.warehouseId,
    });
    const cross = await finance.fetch('/income-records', write({
      incomeDate: '2026-12-20', bindMode: 'sales_order', isRefund: true,
      salesReturnId: returnB.returnDocId,
      lines: [{ salesOrderId: fxA.orderId, amount: 100 }],
    }));
    expect(cross.status, '客户 A 的退款挂客户 B 的退货单应拒绝').toBe(422);
    expect(await errorOf(cross)).toMatchObject({ reason: 'FINANCE_CUSTOMER_MIXED' });

    const draft = await income(finance, {
      bindMode: 'sales_order', isRefund: true, salesReturnId: returnA.returnDocId,
      lines: [{ salesOrderId: fxA.orderId, amount: 100 }],
    });
    expect(draft).toMatchObject({ isRefund: true, salesReturnId: returnA.returnDocId });
    const patch = await finance.fetch(`/income-records/${String(draft.id)}`, write({
      isRefund: false, salesReturnId: returnA.returnDocId,
    }, 'PATCH'));
    expect(patch.status, 'isRefund:false 带非空 salesReturnId 与新建一样拒绝').toBe(422);
    expect(await errorOf(patch)).toMatchObject({ reason: 'FINANCE_LINE_INVALID' });
    const still = await getDoc(finance, 'income-records', String(draft.id));
    expect(still).toMatchObject({ isRefund: true, salesReturnId: returnA.returnDocId });
  }, TIMEOUT);

  test('补记二 I：作废预览不刷 finance-recon-writeback-skip 日志', async ({
    testApp, connection, app,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const customer = await createPartner(admin, { isCustomer: true });
    const warehouse = await createWarehouse(admin);
    const itemId = await createItem(connection);
    await connection.query.insertInto('stock_balances').values({
      item_id: itemId, warehouse_id: String(warehouse.id), batch_no: '', qty: 100,
    }).execute();
    const out = await expectStatus(await admin.fetch('/stock-docs', write({
      docType: 'out', reason: 'other_out', partnerId: String(customer.id),
      lines: [{ itemId, warehouseId: String(warehouse.id), qty: 1 }],
    })), 201);
    const outId = String(out.id);
    await expectStatus(await admin.fetch(`/stock-docs/${outId}/post`, write()), 200);
    const recon = await createRecon(finance, {
      reconDate: '2026-12-20', customerId: String(customer.id), periodAmount: 100,
      outStockDocIds: [outId], settledAmounts: { [outId]: 50 },
    });
    await confirmRecon(finance, String(recon.id));
    const draft = await income(finance, {
      bindMode: 'receivable_recon',
      lines: [{ receivableReconId: recon.id, amount: 100 }], confirm: true,
    });
    const warn = vi.spyOn(
      app.container.resolve(loggingToken).getLogger('finance-writeback'), 'warn',
    ).mockImplementation(() => undefined);
    try {
      await expectStatus(await finance.fetch(
        `/finance/void-preview?docType=incomeRecords&docId=${encodeURIComponent(String(draft.id))}`, get(),
      ), 200);
      const skipped = warn.mock.calls.filter(([bindings]) =>
        (bindings as Record<string, unknown>).event === 'finance-recon-writeback-skip');
      expect(skipped, `预览不该刷跳过日志：${JSON.stringify(warn.mock.calls)}`).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  }, TIMEOUT);

  test('补记二 I：DocSchema 响应契约包含 isRefund、salesReturnId、salesReturnNo', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const ret = await createSalesReturn(admin, {
      sourceType: 'order', sourceId: fx.orderId, sourceLineId: fx.orderLineIds[0]!,
      returnQty: 1, warehouseId: fx.warehouseId,
    });
    const refund = await income(finance, {
      bindMode: 'sales_order', isRefund: true, salesReturnId: ret.returnDocId,
      lines: [{ salesOrderId: fx.orderId, amount: 100 }],
    });
    const parsed = DocSchema.parse(await getDoc(finance, 'income-records', String(refund.id)));
    expect(parsed).toMatchObject({
      isRefund: true,
      salesReturnId: ret.returnDocId,
      salesReturnNo: ret.docNo,
    });
  }, TIMEOUT);

  test('补记二 I：应付对账单核销列只重算本单据引用的对账单', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const supplier = await createPartner(admin, { isSupplier: true });
    const warehouse = await createWarehouse(admin);
    const itemId = await createItem(connection);
    const order = await createOrder(admin, 'purchase', {
      supplierId: supplier.id,
      lines: [{ itemId, qty: 10, price: 10, taxRate: 0 }],
    });
    const orderId = String(order.id);
    expect((await admin.fetch(`/purchase-orders/${orderId}/submit`, write())).status).toBe(200);
    const docId = `doc-${randomUUID()}`;
    const now = new Date();
    await connection.query.insertInto('stock_docs').values({
      id: docId, docNo: `RK-${unique('P')}`, docType: 'in', reason: 'purchase_receipt',
      sourceType: 'purchase_order', sourceId: orderId, status: 'posted', remark: '',
      createdById: 'r138-test', createdAt: now, updatedAt: now, postedAt: now,
      partnerId: String(supplier.id), taxIncludedTotal: 100,
    }).execute();
    await connection.query.insertInto('stock_doc_lines').values({
      id: `dl-${randomUUID()}`, docId, itemId, warehouseId: String(warehouse.id),
      batchNo: '', qty: 10, taxIncludedPrice: 10, taxRate: 0, taxIncludedAmount: 100, note: null,
    }).execute();
    const makeRecon = async (): Promise<Row> => await expectStatus(await finance.fetch('/payable-recons', write({
      reconDate: '2026-12-20', supplierId: supplier.id, periodAmount: 100,
      purchaseStockDocIds: [docId],
    })), 201);
    const own = await makeRecon();
    const other = await makeRecon();
    await expectStatus(await finance.fetch(`/payable-recons/${String(own.id)}/confirm`, write()), 200);
    await expectStatus(await finance.fetch(`/payable-recons/${String(other.id)}/confirm`, write()), 200);
    const otherBefore = await expectStatus(await finance.fetch(`/payable-recons/${String(other.id)}`, get()), 200);

    await expectStatus(await finance.fetch('/expenses', write({
      expenseDate: '2026-12-20', bindMode: 'payable_recon',
      lines: [{ payableReconId: own.id, amount: 50 }], confirm: true,
    })), 201);
    const otherAfter = await expectStatus(await finance.fetch(`/payable-recons/${String(other.id)}`, get()), 200);
    expect(Number(otherAfter.reconciledPaidAmount), '别的对账单核销列不重算').toBe(0);
    expect(otherAfter.updatedAt, '别的对账单不被写 updatedAt').toBe(otherBefore.updatedAt);
    const ownAfter = await expectStatus(await finance.fetch(`/payable-recons/${String(own.id)}`, get()), 200);
    expect(Number(ownAfter.reconciledPaidAmount), '本单据引用的对账单重算').toBe(50);
  }, TIMEOUT);
});

describe('补记三：第二遍独立查错后的裁决 K–P', () => {
  async function manualOutbound(
    admin: TestSession, fx: IssuedOrder,
  ): Promise<{ id: string; docNo: string }> {
    const created = await expectStatus(await admin.fetch('/stock-docs', write({
      docType: 'out', reason: 'other_out', partnerId: fx.customerId,
      lines: [{ itemId: fx.itemIds[0]!, warehouseId: fx.warehouseId, qty: 2 }],
    })), 201);
    await expectStatus(await admin.fetch(`/stock-docs/${String(created.id)}/post`, write()), 200);
    return { id: String(created.id), docNo: String(created.docNo) };
  }

  test('补记三 K：历史出库快照行金额为空时追加退货按单价×数量算净额，详情同口径显示且不回填旧行', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100, taxRate: null });
    const ret = await createSalesReturn(admin, {
      sourceType: 'order', sourceId: fx.orderId, sourceLineId: fx.orderLineIds[0]!,
      returnQty: 2, warehouseId: fx.warehouseId,
    });
    const recon = await createRecon(finance, await reconBody(fx, { periodAmount: 1000 }));
    await confirmRecon(finance, String(recon.id));
    // 模拟升级前的历史快照：旧行 tax_included_amount 为空（金额列与价格列同时为空的情况不在此列）。
    await connection.query.updateTable('recon_snapshot_lines')
      .set({ tax_included_amount: null })
      .where('recon_id', '=', String(recon.id))
      .where('side', '=', 'out')
      .execute();
    const before = await getRecon(finance, String(recon.id));
    const oldOutLine = (before.snapshotLines as Row[]).find((line) => line.side === 'out');
    expect(Number(oldOutLine?.taxIncludedAmount), '历史空金额出库行详情按 100×10 显示').toBe(1000);

    const appended = await expectStatus(await finance.fetch(
      `/receivable-recons/${String(recon.id)}/append-returns`, write({ returnDocIds: [ret.stockDocId] }),
    ), 200);
    expect(Number(appended.periodAmount), '历史空金额也不该把净额算成 0').toBe(800);
    const returnLine = (appended.snapshotLines as Row[]).find((line) => line.side === 'return');
    expect(Number(returnLine?.taxIncludedAmount), '退货行按 100×2 显示').toBe(200);
    const oldRow = await connection.query.selectFrom('recon_snapshot_lines')
      .select('tax_included_amount')
      .where('recon_id', '=', String(recon.id))
      .where('side', '=', 'out')
      .executeTakeFirstOrThrow();
    expect(oldRow.tax_included_amount, '不回填旧行，只做读取兜底').toBeNull();
  }, TIMEOUT);

  test('补记三 L：出库快照混有手工出库行时，单订单兜底回写不做', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const manual = await manualOutbound(admin, fx);
    const recon = await createRecon(finance, await reconBody(fx, {
      periodAmount: 1200, outStockDocIds: [fx.outDocId, manual.id],
    }));
    await confirmRecon(finance, String(recon.id));
    const receipt = await income(finance, {
      bindMode: 'receivable_recon',
      lines: [{ receivableReconId: recon.id, amount: 1200 }], confirm: true,
    });
    expect(receipt.status).toBe('confirmed');
    const order = await getOrder(admin, fx.orderId);
    expect(Number(order.receivedAmount), '含手工出库行不按单订单兜底给订单').toBe(0);
    expect(Number(order.refundedAmount)).toBe(0);
    const afterRecon = await getRecon(finance, String(recon.id));
    expect(Number(afterRecon.reconciledIncomeAmount), '绑定对账单的收款仍在对账单核销列').toBe(1200);
    expect(Number(afterRecon.refundedAmount), '没有确认退款时退款合计为 0').toBe(0);
  }, TIMEOUT);

  test('补记三 L：混合出库对账单上的退款确认被拒 422 FINANCE_REFUND_UNMAPPED（新文案）', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const manual = await manualOutbound(admin, fx);
    const recon = await createRecon(finance, await reconBody(fx, {
      periodAmount: 1200, outStockDocIds: [fx.outDocId, manual.id],
    }));
    await confirmRecon(finance, String(recon.id));
    const draft = await income(finance, {
      bindMode: 'receivable_recon', isRefund: true,
      lines: [{ receivableReconId: recon.id, amount: 200 }],
    });
    const rejected = await finance.fetch(`/income-records/${String(draft.id)}/confirm`, write());
    expect(rejected.status).toBe(422);
    const err = await errorOf(rejected);
    expect(err).toMatchObject({ reason: 'FINANCE_REFUND_UNMAPPED' });
    const message = '这张对账单没有对应到一张具体的销售订单（含多张订单，或含不出自订单的出库单），退款请绑定具体的销售订单';
    expect(String((err.localizedMessage as Row | undefined)?.message ?? '')).toBe(message);
    expect((await getDoc(finance, 'income-records', String(draft.id))).status).toBe('draft');
    expect(Number((await getOrder(admin, fx.orderId)).refundedAmount)).toBe(0);
    expect(Number((await getRecon(finance, String(recon.id))).refundedAmount)).toBe(0);
  }, TIMEOUT);

  test('补记三 L：纯订单出库的单订单对账单对照仍然回写收款与退款', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const recon = await createRecon(finance, await reconBody(fx, { periodAmount: 1000 }));
    await confirmRecon(finance, String(recon.id));
    await income(finance, {
      bindMode: 'receivable_recon',
      lines: [{ receivableReconId: recon.id, amount: 1000 }], confirm: true,
    });
    expect(Number((await getOrder(admin, fx.orderId)).receivedAmount), '纯订单出库仍兜底回写收款').toBe(1000);
    const refund = await income(finance, {
      bindMode: 'receivable_recon', isRefund: true,
      lines: [{ receivableReconId: recon.id, amount: 200 }], confirm: true,
    });
    expect(refund.status).toBe('confirmed');
    const order = await getOrder(admin, fx.orderId);
    expect(Number(order.receivedAmount)).toBe(800);
    expect(Number(order.refundedAmount)).toBe(200);
    const afterRecon = await getRecon(finance, String(recon.id));
    expect(Number(afterRecon.reconciledIncomeAmount)).toBe(800);
    expect(Number(afterRecon.refundedAmount)).toBe(200);
  }, TIMEOUT);

  test('补记三 N：只有创建权的角色带幂等键创建后重放不 403', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const { session: creator } = await makeRoleUser(admin, testApp, 'r138creator', [
      { resource: { type: 'composite', id: 'incomeRecords' }, actions: [{ action: 'create' }] },
    ]);
    const key = `${Date.now()}.${randomUUID()}`;
    const headers = {
      'content-type': 'application/json',
      origin: 'http://localhost',
      'Idempotency-Key': key,
    };
    const body = { incomeDate: '2026-12-20', bindMode: 'none', amount: 10 };
    const first = await creator.fetch('/income-records', {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    await first.clone().text();
    expect(first.status).toBe(201);
    const created = await jsonOf(first);
    const replay = await creator.fetch('/income-records', {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    await replay.clone().text();
    expect(replay.status).toBe(201);
    const replayed = await jsonOf(replay);
    expect(replayed.id, '同一幂等键重放应回首次创建结果').toBe(created.id);
    const rows = await connection.query.selectFrom('income_records')
      .select('id').where('id', '=', String(created.id)).execute();
    expect(rows).toHaveLength(1);
  }, TIMEOUT);

  test('补记三 O：作废预览对不存在单据回 404', async ({ testApp }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    for (const [docType, id, reason] of [
      ['incomeRecords', 'no-such-income', 'FINANCE_NOT_FOUND'],
      ['receivableRecons', 'no-such-recon', 'RECON_NOT_FOUND'],
    ] as const) {
      const res = await finance.fetch(
        `/finance/void-preview?docType=${docType}&docId=${id}`, get(),
      );
      await res.clone().text();
      expect(res.status).toBe(404);
      expect(await errorOf(res)).toMatchObject({ reason });
    }
  }, TIMEOUT);

  test('补记三 O：作废后的应收对账单详情 refundedAmount 归零', async ({
    testApp, connection,
  }) => {
    const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    const finance = await financeUser(admin, testApp);
    const fx = await issuedOrder(admin, connection, { qty: 10, price: 100 });
    const recon = await createRecon(finance, await reconBody(fx, { periodAmount: 1000 }));
    await confirmRecon(finance, String(recon.id));
    await income(finance, {
      bindMode: 'receivable_recon',
      lines: [{ receivableReconId: recon.id, amount: 1000 }], confirm: true,
    });
    await income(finance, {
      bindMode: 'receivable_recon', isRefund: true,
      lines: [{ receivableReconId: recon.id, amount: 200 }], confirm: true,
    });
    expect(Number((await getRecon(finance, String(recon.id))).refundedAmount)).toBe(200);
    await expectStatus(await finance.fetch(`/receivable-recons/${String(recon.id)}/void`, write({
      reason: '录错了',
    })), 200);
    const afterVoid = await getRecon(finance, String(recon.id));
    expect(afterVoid.status).toBe('void');
    expect(Number(afterVoid.reconciledIncomeAmount)).toBe(0);
    expect(Number(afterVoid.refundedAmount), '作废后对账单详情不显示退款合计').toBe(0);
  }, TIMEOUT);
});
