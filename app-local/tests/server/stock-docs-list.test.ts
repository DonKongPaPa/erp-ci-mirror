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
import { createOrder, createPartner, makeRoleUser } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { stockMutationsToken, type StockMutations } from '../../server/providers/inventory.js';

/**
 * R-071 条目 4（差距表第 6 条）：出入库列表按仓库 / 物料 / 来源单据筛，
 * 回包带往来单位摘要与物品概要四键数组；金额列只给持 stockPriceView 的会话。
 * 每条断言只认本文件自己造的单据，不拿全局行数做断言。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const write = (body: unknown = {}, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });

interface Row { [key: string]: unknown }
type JsonBody = Row & { items?: Row[]; total?: number; error?: { reason: string } };
const jsonOf = async (response: Response): Promise<JsonBody> =>
  (await response.json()) as JsonBody;

async function createWarehouse(session: TestSession): Promise<Row> {
  const code = unique('WH');
  const response = await session.fetch('/warehouses', write({ code, name: `列表仓 ${code}` }));
  expect(response.status, `建仓库失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

async function createDoc(
  session: TestSession,
  body: Row,
): Promise<Row> {
  const response = await session.fetch('/stock-docs', write(body));
  expect(response.status, `建单据失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

test('R-071 条目 4：仓库 / 物料 / 来源单据筛选收敛，回包带往来单位与物品概要', async ({ app, testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouseA = await createWarehouse(admin);
  const warehouseB = await createWarehouse(admin);
  const itemA = await createItem(connection);
  const itemB = await createItem(connection);
  const supplier = await createPartner(admin, { isSupplier: true });

  // 一张带采购订单来源的入库单：仓库 A + 物料 A + 供应商。
  const order = await createOrder(admin, 'purchase', {
    supplierId: supplier.id,
    lines: [{ itemId: itemA, qty: 10 }],
  });
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  const withSource = await createDoc(admin, {
    docType: 'in', reason: 'purchase_receipt',
    partnerId: supplier.id,
    sourceType: 'purchase_order', sourceId: String(order.id),
    lines: [{ itemId: itemA, warehouseId: String(warehouseA.id), qty: 2 }],
  });
  // 一张无来源的其他入库：仓库 B + 物料 B。
  const manual = await createDoc(admin, {
    docType: 'in', reason: 'other_in',
    lines: [{ itemId: itemB, warehouseId: String(warehouseB.id), qty: 3 }],
  });
  // 第二个来源类型 / 来源单据：公开接口不再允许手工写委外来源，夹具直接走库存服务建系统来源草稿。
  const outsourcingId = unique('OS');
  const stock = app.container.resolve(stockMutationsToken) as StockMutations;
  const outsourced = await stock.createDoc({
    docType: 'out', reason: 'other_out',
    sourceType: 'outsourcingOrder', sourceId: outsourcingId,
    lines: [{ itemId: itemA, warehouseId: String(warehouseB.id), qty: 1 }],
  }, admin.user.id);

  const idsOf = async (query: string, docType = 'in'): Promise<string[]> => {
    const page = await jsonOf(await admin.fetch(
      `/stock-docs?docType=${docType}&page=1&pageSize=50&${query}`, get(),
    ));
    return (page.items ?? []).map((row) => String(row.id));
  };

  const byWarehouse = await idsOf(`warehouseId=${encodeURIComponent(String(warehouseA.id))}`);
  expect(byWarehouse).toContain(String(withSource.id));
  expect(byWarehouse).not.toContain(String(manual.id));

  const byItem = await idsOf(`itemId=${encodeURIComponent(itemA)}`);
  expect(byItem).toContain(String(withSource.id));
  expect(byItem).not.toContain(String(manual.id));

  // 来源类型两个不同值逐个筛：采购订单来源只回入库单，委外来源只回那张出库单。
  expect(await idsOf('sourceType=purchase_order')).toEqual([String(withSource.id)]);
  expect(await idsOf('sourceType=outsourcingOrder', 'out')).toEqual([String(outsourced.id)]);
  // 来源单据两个不同值逐个筛。
  expect(await idsOf(`sourceId=${encodeURIComponent(String(order.id))}`))
    .toEqual([String(withSource.id)]);
  expect(await idsOf(`sourceId=${encodeURIComponent(outsourcingId)}`, 'out'))
    .toEqual([String(outsourced.id)]);
  const bySource = await idsOf(
    `sourceType=purchase_order&sourceId=${encodeURIComponent(String(order.id))}`,
  );
  expect(bySource).toEqual([String(withSource.id)]);

  // 按类型（出入库原因）筛：两个不同值逐个筛，各回自己那张，另一个值不能混进来。
  expect(await idsOf('reason=purchase_receipt')).toEqual([String(withSource.id)]);
  expect(await idsOf('reason=other_in')).toEqual([String(manual.id)]);

  // 回包：itemSummary 是四键数组、与物料主档一致；partner 是往来单位摘要。
  const page = await jsonOf(await admin.fetch(
    `/stock-docs?docType=in&itemId=${encodeURIComponent(itemA)}&page=1&pageSize=50`, get(),
  ));
  const row: Row = (page.items ?? []).find((one) => one.id === withSource.id)!;
  expect(row.partner).toMatchObject({ id: supplier.id, code: supplier.code, name: supplier.name });
  const summary = row.itemSummary as Row[];
  expect(summary).toHaveLength(1);
  expect(Object.keys(summary[0]!).sort()).toEqual(['code', 'name', 'spec', 'unitCode']);
  expect(summary[0]).toMatchObject({ code: expect.any(String), name: '测试物料', unitCode: 'PCS' });

  // 详情没有这个列表键；列表才有（既有口径不变）。
  const detail = await jsonOf(await admin.fetch(`/stock-docs/${String(withSource.id)}`, get()));
  expect(detail).not.toHaveProperty('itemSummary');
});

test('R-071 条目 4：金额列只给持 stockPriceView 的会话', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouse = await createWarehouse(admin);
  const itemId = await createItem(connection);
  const doc = await createDoc(admin, {
    docType: 'in', reason: 'other_in',
    lines: [{ itemId, warehouseId: String(warehouse.id), qty: 1, taxIncludedPrice: 10, taxRate: 13 }],
  });

  const query = `docType=in&itemId=${encodeURIComponent(itemId)}&page=1&pageSize=50`;
  const priced = await jsonOf(await admin.fetch(`/stock-docs?${query}`, get()));
  const pricedRow: Row = (priced.items ?? []).find((one) => one.id === doc.id)!;
  for (const key of ['payableTotal', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal', 'discountAmount']) {
    expect(pricedRow, `持价格动作时应有 ${key}`).toHaveProperty(key);
  }

  const { session: noPrice } = await makeRoleUser(admin, testApp, 'stocklistnoprice', [
    { resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'stockView' }] },
  ]);
  const narrow = await jsonOf(await noPrice.fetch(`/stock-docs?${query}`, get()));
  const narrowRow: Row = (narrow.items ?? []).find((one) => one.id === doc.id)!;
  for (const key of ['payableTotal', 'taxIncludedTotal', 'taxExcludedTotal', 'taxTotal', 'discountAmount']) {
    expect(narrowRow, `没有价格动作时不该出现 ${key}`).not.toHaveProperty(key);
  }
}, 30_000);
