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
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 从订单建出入库单的两条路径必须产生同样的价格与税率：
 * A = 订单详情的 create-receipt / create-issue（orders.ts 的 issue()）；
 * B = 出入库表单选行后 POST /stock-docs（form.tsx 的 applyOrder，只带 sourceId、不带单价、税率写默认）。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
/** 比对用的固定默认税率：B 路径把每行税率都写成它，而不是源单税率。 */
const FORM_DEFAULT_TAX_RATE = 13;

interface SourceLine {
  readonly itemId: string;
  readonly qty: number;
  readonly price?: number;
  readonly taxRate?: number;
}

async function setup(
  admin: TestSession,
  connection: Parameters<typeof createItem>[0],
  lines: readonly SourceLine[],
): Promise<{ warehouseId: string; orderId: string }> {
  const warehouse = await createWarehouse(admin);
  const supplier = await createPartner(admin, { isSupplier: true });
  const order = await createOrder(admin, 'purchase', {
    supplierId: supplier.id,
    lines: [...lines],
  });
  expect(
    (await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status,
    '测试前置：订单必须提交成功',
  ).toBe(200);
  return { warehouseId: String(warehouse.id), orderId: String(order.id) };
}

/** 照 form.tsx applyOrder 的请求体：带 sourceId/sourceType，行只给 itemId、qty 与默认税率。 */
function formBody(
  orderId: string,
  warehouseId: string,
  lines: readonly SourceLine[],
): Record<string, unknown> {
  return {
    docType: 'in',
    reason: 'purchase_receipt',
    sourceType: 'purchase_order',
    sourceId: orderId,
    lines: lines.map((line) => ({
      itemId: line.itemId,
      warehouseId,
      qty: line.qty,
      taxRate: FORM_DEFAULT_TAX_RATE,
    })),
  };
}

async function orderLinesOf(admin: TestSession, orderId: string): Promise<Row[]> {
  const body = await jsonOf(await admin.fetch(`/purchase-orders/${orderId}`, get()));
  return body.lines ?? [];
}

async function pathB(
  admin: TestSession,
  orderId: string,
  warehouseId: string,
  lines: readonly SourceLine[],
): Promise<Row> {
  const response = await admin.fetch('/stock-docs', write(formBody(orderId, warehouseId, lines)));
  expect(response.status, `表单路径建单失败：${await response.clone().text()}`).toBe(201);
  return jsonOf(response);
}

async function pathA(
  admin: TestSession,
  orderId: string,
  warehouseId: string,
  lines?: readonly { readonly lineId: string; readonly qty: number }[],
): Promise<Row> {
  const response = await admin.fetch(`/purchase-orders/${orderId}/create-receipt`, write({
    warehouseId,
    ...(lines === undefined ? {} : { lines: [...lines] }),
  }));
  expect(response.status, `订单详情生成草稿失败：${await response.clone().text()}`).toBe(201);
  return jsonOf(response);
}

const lineFor = (doc: Row, itemId: string): Row => {
  const line = doc.lines?.find((row) => row.itemId === itemId);
  expect(line, `单据里应当有 ${itemId} 这一行`).toBeDefined();
  return line!;
};

test('路径 B：从采购订单选行建入库单，单价与税率来自订单行而不是默认值', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const source: SourceLine = { itemId: item, qty: 10, price: 113, taxRate: 6 };
  const { warehouseId, orderId } = await setup(admin, connection, [source]);
  const ordered = (await orderLinesOf(admin, orderId)).find((line) => line.itemId === item);
  expect(ordered, '前置：订单行要有源单价').toBeDefined();
  expect(Number(ordered!.price), '前置：源单价不能被默认成 113 之外的兜底值').toBe(113);
  expect(Number(ordered!.taxRate), '前置：源税率 6 不等于表单默认 13').toBe(6);

  const doc = await pathB(admin, orderId, warehouseId, [source]);
  const line = lineFor(doc, item);
  expect(Number(line.taxIncludedPrice)).toBe(113);
  expect(Number(line.taxRate)).toBe(6);
  // 真实落库也要带出来，不能只在响应里好看。
  const stored = await connection.repository<Row>('stockDocLines').findOne({
    filter: { docId: String(doc.id) },
  });
  expect(Number(stored?.taxIncludedPrice)).toBe(113);
  expect(Number(stored?.taxRate)).toBe(6);
}, TIMEOUT);

test('同一张订单走 A 与 B 两条路径，生成的行价格与税率逐行一致', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const sources: readonly SourceLine[] = [
    { itemId: itemA, qty: 10, price: 113, taxRate: 13 },
    { itemId: itemB, qty: 5, price: 218, taxRate: 9 },
  ];
  const { warehouseId, orderId } = await setup(admin, connection, sources);
  const ordered = await orderLinesOf(admin, orderId);
  for (const source of sources) {
    const line = ordered.find((row) => row.itemId === source.itemId);
    expect(line, `前置：订单里要有 ${source.itemId}`).toBeDefined();
    expect(Number(line!.price)).toBe(source.price);
    expect(Number(line!.taxRate)).toBe(source.taxRate);
  }

  // 两条路径各取一行 1 件：同一张订单的额度要够两张草稿，价格与数量无关。
  const fromDetail = await pathA(admin, orderId, warehouseId, ordered.map((line) => ({
    lineId: String(line.id), qty: 1,
  })));
  const fromForm = await pathB(admin, orderId, warehouseId, sources.map((line) => ({
    ...line, qty: 1,
  })));
  expect(fromDetail.lines).toHaveLength(2);
  expect(fromForm.lines).toHaveLength(2);
  for (const source of sources) {
    expect(lineFor(fromForm, source.itemId)).toMatchObject({
      taxIncludedPrice: lineFor(fromDetail, source.itemId).taxIncludedPrice,
      taxRate: lineFor(fromDetail, source.itemId).taxRate,
      taxExcludedPrice: lineFor(fromDetail, source.itemId).taxExcludedPrice,
    });
  }
  // 对照组：两条路径都不能把第二行税率统一成默认值 13。
  expect(Number(lineFor(fromForm, itemB).taxRate)).toBe(9);
}, TIMEOUT);

test('A 路径：税率 null 但有单价时，单价要带上、税率留空', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const { warehouseId, orderId } = await setup(admin, connection, [
    { itemId: item, qty: 10, price: 113 },
  ]);
  const ordered = (await orderLinesOf(admin, orderId)).find((line) => line.itemId === item);
  expect(Number(ordered!.price), '前置：订单行有单价').toBe(113);
  expect(ordered!.taxRate, '前置：订单行没有税率').toBeNull();

  const doc = await pathA(admin, orderId, warehouseId);
  const line = lineFor(doc, item);
  expect(Number(line.taxIncludedPrice)).toBe(113);
  expect(line.taxRate ?? null).toBeNull();
  const stored = await connection.repository<Row>('stockDocLines').findOne({
    filter: { docId: String(doc.id) },
  });
  expect(Number(stored?.taxIncludedPrice)).toBe(113);
  expect(stored?.taxRate ?? null).toBeNull();
}, TIMEOUT);

test('混合税率：同一张订单两行分别 13% 与 9%，生成的单据两行各按各的税率', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const sources: readonly SourceLine[] = [
    { itemId: itemA, qty: 10, price: 113, taxRate: 13 },
    { itemId: itemB, qty: 5, price: 109, taxRate: 9 },
  ];
  const { warehouseId, orderId } = await setup(admin, connection, sources);

  const doc = await pathB(admin, orderId, warehouseId, sources);
  expect(doc.lines).toHaveLength(2);
  expect(Number(lineFor(doc, itemA).taxRate)).toBe(13);
  expect(Number(lineFor(doc, itemB).taxRate), '第二行不能被统一成默认税率 13').toBe(9);
  expect(Number(lineFor(doc, itemA).taxIncludedPrice)).toBe(113);
  expect(Number(lineFor(doc, itemB).taxIncludedPrice)).toBe(109);
}, TIMEOUT);

test('路径 B 带 null 价格、税率键（界面当前形状）：服务端把 null 当没给，从订单行补齐', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const { warehouseId, orderId } = await setup(admin, connection, [
    { itemId: itemA, qty: 10, price: 113, taxRate: 6 },
    { itemId: itemB, qty: 5, price: 218, taxRate: 9 },
  ]);
  const response = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'purchase_receipt',
    sourceType: 'purchase_order', sourceId: orderId,
    lines: [
      {
        itemId: itemA, warehouseId, qty: 10, taxRate: FORM_DEFAULT_TAX_RATE,
        taxIncludedPrice: null, taxExcludedPrice: null,
      },
      {
        itemId: itemB, warehouseId, qty: 5, taxRate: null,
        taxIncludedPrice: null, taxExcludedPrice: null,
      },
    ],
  }));
  expect(response.status, `带 null 键的请求应被接受：${await response.clone().text()}`).toBe(201);
  const doc = await jsonOf(response);
  const lineA = lineFor(doc, itemA);
  expect(Number(lineA.taxIncludedPrice), '含税单价为 null 时从订单行补齐').toBe(113);
  expect(Number(lineA.taxRate), '默认税率被订单行税率覆盖').toBe(6);
  const lineB = lineFor(doc, itemB);
  expect(Number(lineB.taxIncludedPrice), '全 null 时也补含税单价').toBe(218);
  expect(Number(lineB.taxRate), '税率为 null 时从订单行补齐').toBe(9);
}, TIMEOUT);

test('出库单从销售订单生成且界面价格、税率带 null：服务端补齐并落库', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouse = await createWarehouse(admin);
  const customer = await createPartner(admin, { isCustomer: true });
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    customerId: customer.id,
    orderDate: '2026-11-27',
    lines: [{ itemId: item, qty: 10, price: 113, taxRate: 6 }],
  });
  expect(
    (await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status,
    '测试前置：销售订单提交成功',
  ).toBe(200);
  const response = await admin.fetch('/stock-docs', write({
    docType: 'out', reason: 'sales_issue',
    sourceType: 'sales_order', sourceId: String(order.id), partnerId: customer.id,
    lines: [{
      itemId: item, warehouseId: String(warehouse.id), qty: 10, taxRate: 0,
      taxIncludedPrice: null, taxExcludedPrice: null,
    }],
  }));
  expect(response.status, `销售出库建单失败：${await response.clone().text()}`).toBe(201);
  const doc = await jsonOf(response);
  const line = lineFor(doc, item);
  expect(Number(line.taxIncludedPrice)).toBe(113);
  expect(Number(line.taxRate), '订单行税率覆盖默认 0').toBe(6);
  const stored = await connection.repository<Row>('stockDocLines').findOne({
    filter: { docId: String(doc.id) },
  });
  expect(Number(stored?.taxIncludedPrice)).toBe(113);
  expect(Number(stored?.taxRate)).toBe(6);
}, TIMEOUT);
