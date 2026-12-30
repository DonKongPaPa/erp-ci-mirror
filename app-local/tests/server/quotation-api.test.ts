// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import type { Knex } from 'knex';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry,
  createEmployee,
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
 * R-022 复刻波 1 报价单端点：建草稿 → 确定 → 转销售订单；规则码；反向断言。
 * 全部在真 Postgres 上跑，写回结果一律从库里再读一遍。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PATH = '/quotations';
const PRICE_TABLE_KEYS = ['customerPriceList', 'priceLevel', 'discountRate', 'basePurchasePrice', 'baseSalesPrice'];

interface Fixtures {
  readonly seller: TestSession;
  readonly sellerId: string;
  readonly customer: Row;
  readonly warehouse: Row;
  readonly items: readonly string[];
  readonly projectCode: string;
  readonly settlementCode: string;
}

async function fixtures(testApp: Parameters<typeof signIn>[0], connection: Parameters<typeof createItem>[0]): Promise<Fixtures> {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const username = unique('r022quote');
  const password = 'R022-quote-123!';
  const created = await admin.fetch('/users', write({
    name: username, username, email: `${username.toLowerCase()}@example.test`,
    password, roleScopes: { app: ['sales'] },
  }));
  expect(created.status, `前置：建销售账号失败 ${await created.clone().text()}`).toBe(201);
  const sellerId = String((await jsonOf(created)).data?.id);
  expect(sellerId, '前置：销售账号 id').toBeTruthy();
  // 转单复用销售订单的建单校验：经办人要是在职员工。
  await createEmployee(connection, sellerId);
  const seller = await signIn(testApp, { username, password });
  const customer = await createPartner(admin, { isCustomer: true });
  const warehouse = await createWarehouse(admin);
  const items = [await createItem(connection), await createItem(connection)];
  const projectCode = unique('QPROJ');
  const settlementCode = unique('QSET');
  await createDictEntry(connection, 'project', projectCode);
  await createDictEntry(connection, 'settlement', settlementCode);
  return { seller, sellerId, customer, warehouse, items, projectCode, settlementCode };
}

const upload = (session: TestSession): Promise<Response> => {
  const form = new FormData();
  form.append('file', new File([Buffer.from('%PDF-1.4\n附件测试内容')], 'quote.pdf', { type: 'application/pdf' }));
  return session.fetch('/doc-files', {
    method: 'POST', headers: { origin: 'http://localhost' }, body: form,
  });
};

/** 与报价单服务 today() 同口径的 Asia/Shanghai 自然日，偏移若干天；夹具不随真实日期过期。 */
function shanghaiDay(offsetDays: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: string): number =>
    Number(parts.find((item) => item.type === type)?.value);
  const day = new Date(Date.UTC(
    part('year'), part('month') - 1, part('day') + offsetDays,
  ));
  const month = String(day.getUTCMonth() + 1).padStart(2, '0');
  const date = String(day.getUTCDate()).padStart(2, '0');
  return `${day.getUTCFullYear()}-${month}-${date}`;
}

function twoLines(items: readonly string[]): Row[] {
  return [
    { itemId: items[0], qty: 5, price: 226, taxRate: 13, deliveryDate: shanghaiDay(5) },
    { itemId: items[1], qty: 5, price: 226, taxRate: 13, deliveryDate: shanghaiDay(9) },
  ];
}

test('正向：建草稿 → 确定 → 转一张草稿销售订单，行、合计与 quotationId 一致', async ({
  testApp, connection,
}) => {
  const { seller, sellerId, customer, warehouse, items, projectCode, settlementCode } =
    await fixtures(testApp, connection);
  const uploaded = await upload(seller);
  expect(uploaded.status, `上传附件失败：${await uploaded.clone().text()}`).toBe(201);
  const file = await jsonOf(uploaded);
  const quoteDate = shanghaiDay(0);
  const validUntil = shanghaiDay(30);
  const created = await seller.fetch(PATH, write({
    fileIds: [String(file.id)],
    customerId: customer.id,
    quoteDate,
    validUntil,
    warehouseId: warehouse.id,
    contactName: '报价联系人',
    contactPhone: '000-0000',
    deliveryAddress: '报价交货地址',
    projectCode,
    settlementCode,
    customerOrderNo: 'Q-CUST-1',
    lines: twoLines(items),
  }));
  expect(created.status, `建报价单失败：${await created.clone().text()}`).toBe(201);
  const quote = await jsonOf(created);
  expect(String(quote.docNo), '单号走发号器 QT 前缀').toMatch(/^QT-\d{8}-\d{4,}$/u);
  expect(quote).toMatchObject({
    quoteDate, validUntil, status: 'draft', expired: false,
    customerOrderNo: 'Q-CUST-1',
    totalQty: 10, taxIncludedTotal: 2260, taxExcludedTotal: 2000, taxTotal: 260,
    discountAmount: 0, payableTotal: 2260,
    convertedOrderId: null,
  });
  expect(Object.keys(quote)).not.toContain('createdById');
  for (const key of PRICE_TABLE_KEYS) expect(Object.keys(quote)).not.toContain(key);
  expect(Object.keys(quote.customer as Row).sort()).toEqual(['code', 'id', 'name']);
  expect(Object.keys(quote.handler as Row).sort()).toEqual(['name', 'userId']);
  expect((quote.handler as Row).userId).toBe(sellerId);
  expect(quote.warehouse).toMatchObject({ id: warehouse.id });
  expect(quote.projectCode).toBe(projectCode);
  expect(quote.settlementCode).toBe(settlementCode);
  expect(quote.lines).toHaveLength(2);
  for (const line of quote.lines!) {
    expect(line).toMatchObject({
      taxExcludedPrice: 200, taxExcludedAmount: 1000, taxAmount: 130, taxIncludedAmount: 1130,
    });
    expect(Object.keys(line.item as Row).sort()).toEqual(['code', 'id', 'name', 'spec', 'unitCode']);
    for (const key of ['basePurchasePrice', 'baseSalesPrice']) {
      expect(Object.keys(line.item as Row)).not.toContain(key);
    }
  }
  expect(quote.files, '前置：详情必须真的带回刚绑定的附件').toHaveLength(1);
  expect(quote.files![0]).toEqual({
    id: file.id, name: 'quote.pdf', contentType: 'application/pdf', size: 27,
    category: null,
  });
  for (const attached of quote.files as Row[]) {
    expect(Object.keys(attached).sort()).toEqual(['category', 'contentType', 'id', 'name', 'size']);
    expect(Object.keys(attached)).not.toContain('storageKey');
    expect(Object.keys(attached)).not.toContain('createdById');
  }

  const id = String(quote.id);
  const confirmed = await seller.fetch(`${PATH}/${id}/confirm`, write());
  expect(confirmed.status, `确定失败：${await confirmed.clone().text()}`).toBe(200);
  expect((await jsonOf(confirmed)).status).toBe('confirmed');

  const converted = await seller.fetch(`${PATH}/${id}/create-sales-order`, write());
  expect(converted.status, `转销售订单失败：${await converted.clone().text()}`).toBe(200);
  const body = await jsonOf(converted);
  expect(String(body.salesOrderId)).toBeTruthy();
  expect((body.quotation as Row).status).toBe('converted');
  expect((body.quotation as Row).convertedOrderId).toBe(body.salesOrderId);

  const order = await jsonOf(await seller.fetch(`/sales-orders/${String(body.salesOrderId)}`, get()));
  expect(order).toMatchObject({
    status: 'draft', quotationId: id,
    warehouseId: warehouse.id, projectCode, settlementCode,
    customerOrderNo: 'Q-CUST-1', totalQty: 10,
    taxIncludedTotal: 2260, taxExcludedTotal: 2000, taxTotal: 260, payableTotal: 2260,
  });
  expect(order.customer).toMatchObject({ id: customer.id });
  expect(order.lines).toHaveLength(2);
  const lineOrders = order.lines!.map((line) => ({
    itemId: String(line.itemId), qty: Number(line.qty), price: Number(line.price),
    taxRate: Number(line.taxRate), deliveryDate: line.deliveryDate,
  })).sort((a, b) => String(a.itemId).localeCompare(String(b.itemId)));
  const lineQuotes = quote.lines!.map((line) => ({
    itemId: String(line.itemId), qty: Number(line.qty), price: Number(line.price),
    taxRate: Number(line.taxRate), deliveryDate: line.deliveryDate,
  })).sort((a, b) => String(a.itemId).localeCompare(String(b.itemId)));
  expect(lineOrders).toEqual(lineQuotes);
  const stored = await connection.repository<Row>('salesOrders').findOne({ filter: { id: String(body.salesOrderId) } });
  expect(stored?.quotationId).toBe(id);
  const storedQuote = await connection.repository<Row>('quotations').findOne({ filter: { id } });
  expect(storedQuote?.status).toBe('converted');
  expect(storedQuote?.convertedOrderId).toBe(String(body.salesOrderId));
}, TIMEOUT);

test('反向断言：未确定/已转都转不了；一张报价恰好一张订单；价格表键不出现；合计由服务端算', async ({
  testApp, connection,
}) => {
  const { seller, customer, warehouse, items } = await fixtures(testApp, connection);
  const base = {
    customerId: customer.id, quoteDate: shanghaiDay(0), validUntil: shanghaiDay(30),
    warehouseId: warehouse.id,
    // 六个合计的伪造值：服务端必须忽略并自己算。
    totalQty: 999, taxIncludedTotal: 1, taxExcludedTotal: 2, taxTotal: 3,
    discountAmount: 0, payableTotal: 4,
  };
  const created = await seller.fetch(PATH, write({
    ...base, lines: twoLines(items),
  }));
  expect(created.status, `建报价单失败：${await created.clone().text()}`).toBe(201);
  const quote = await jsonOf(created);
  expect(quote).toMatchObject({
    totalQty: 10, taxIncludedTotal: 2260, taxExcludedTotal: 2000, taxTotal: 260, payableTotal: 2260,
  });
  const id = String(quote.id);

  const tooEarly = await seller.fetch(`${PATH}/${id}/create-sales-order`, write());
  expect(tooEarly.status, '草稿不能转销售订单').toBe(422);
  expect((await jsonOf(tooEarly)).error?.reason).toBe('QUOTATION_NOT_CONFIRMED');
  expect(await connection.repository<Row>('salesOrders').count({
    filter: { quotationId: id },
  })).toBe(0);

  expect((await seller.fetch(`${PATH}/${id}/confirm`, write())).status).toBe(200);
  const first = await seller.fetch(`${PATH}/${id}/create-sales-order`, write());
  expect(first.status, `转单失败：${await first.clone().text()}`).toBe(200);
  const again = await seller.fetch(`${PATH}/${id}/create-sales-order`, write());
  expect(again.status, '已转的不能再转').toBe(422);
  expect((await jsonOf(again)).error?.reason).toBe('QUOTATION_CONVERTED');
  const count = await connection.repository<Row>('salesOrders').count({ filter: { quotationId: id } });
  expect(count, '一张报价转出的销售订单恰好一张').toBe(1);

  for (const response of [
    await seller.fetch(`${PATH}/${id}`, get()),
    await seller.fetch(PATH, get()),
  ]) {
    expect(response.status).toBe(200);
    const body = await jsonOf(response);
    for (const row of (body.items ?? [body]) as Row[]) {
      for (const key of [...PRICE_TABLE_KEYS, 'createdById']) expect(Object.keys(row)).not.toContain(key);
      expect(Object.keys(row)).not.toContain('customerPriceList');
    }
  }
  const list = await jsonOf(await seller.fetch(PATH, get()));
  expect(list.items?.every((row) => !('lines' in row))).toBe(true);
  expect(list.items?.some((row) => String(row.id) === id)).toBe(true);
}, TIMEOUT);

test('并发转单：同时两次只有一次成功，库里仍只有一张销售订单', async ({ testApp, connection }) => {
  const { seller, customer, warehouse, items } = await fixtures(testApp, connection);
  const created = await seller.fetch(PATH, write({
    customerId: customer.id, quoteDate: shanghaiDay(0),
    warehouseId: warehouse.id, lines: twoLines(items),
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await seller.fetch(`${PATH}/${id}/confirm`, write())).status).toBe(200);
  const results = await Promise.all([
    seller.fetch(`${PATH}/${id}/create-sales-order`, write()),
    seller.fetch(`${PATH}/${id}/create-sales-order`, write()),
  ]);
  expect(results.map((response) => response.status).sort()).toEqual([200, 422]);
  expect(await connection.repository<Row>('salesOrders').count({ filter: { quotationId: id } })).toBe(1);
}, TIMEOUT);

test('拒绝路径：有效期、优惠、只给未税单价、空明细确定、非草稿改、作废后转单、没有删除', async ({
  testApp, connection,
}) => {
  const { seller, customer, warehouse, items } = await fixtures(testApp, connection);
  const base = { customerId: customer.id, quoteDate: shanghaiDay(0), warehouseId: warehouse.id };
  const reject = async (body: Row, reason: string, status = 422): Promise<void> => {
    const response = await seller.fetch(PATH, write({ ...base, lines: twoLines(items), ...body }));
    expect(response.status, `${reason}: ${await response.clone().text()}`).toBe(status);
    expect((await jsonOf(response)).error?.reason).toBe(reason);
  };
  await reject({ validUntil: shanghaiDay(-1) }, 'QUOTATION_VALIDITY_INVALID');
  await reject({ lines: twoLines(items), discountAmount: 3000 }, 'QUOTATION_DISCOUNT_INVALID');
  await reject({ lines: [{ itemId: items[0], qty: 5, taxExcludedPrice: 100 }] }, 'QUOTATION_LINE_INVALID');

  const empty = await seller.fetch(PATH, write({ ...base, lines: [], docNo: 'X' }));
  expect(empty.status).toBe(201);
  const emptyId = String((await jsonOf(empty)).id);
  const confirmEmpty = await seller.fetch(`${PATH}/${emptyId}/confirm`, write());
  expect(confirmEmpty.status).toBe(422);
  expect((await jsonOf(confirmEmpty)).error?.reason).toBe('QUOTATION_EMPTY');

  const quote = await jsonOf(await seller.fetch(PATH, write({ ...base, lines: twoLines(items) })));
  const id = String(quote.id);
  const patched = await seller.fetch(`${PATH}/${id}`, write({ contactName: '草稿联系人' }, 'PATCH'));
  expect(patched.status).toBe(200);
  expect((await seller.fetch(`${PATH}/${id}/confirm`, write())).status).toBe(200);
  const notDraft = await seller.fetch(`${PATH}/${id}`, write({ contactName: '又改' }, 'PATCH'));
  expect(notDraft.status).toBe(422);
  expect((await jsonOf(notDraft)).error?.reason).toBe('QUOTATION_NOT_DRAFT');

  const voided = await seller.fetch(`${PATH}/${id}/void`, write({ reason: '重复报价，作废' }));
  expect(voided.status, `作废失败：${await voided.clone().text()}`).toBe(200);
  expect((await jsonOf(voided)).status).toBe('void');
  const afterVoid = await seller.fetch(`${PATH}/${id}/create-sales-order`, write());
  expect(afterVoid.status).toBe(422);
  expect((await jsonOf(afterVoid)).error?.reason).toBe('QUOTATION_NOT_CONFIRMED');

  const removed = await seller.fetch(`${PATH}/${id}`, {
    method: 'DELETE', headers: { origin: 'http://localhost' },
  });
  expect([404, 405]).toContain(removed.status);
  const missing = await seller.fetch(`${PATH}/${unique('NO-QUOTE')}`, get());
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('QUOTATION_NOT_FOUND');
}, TIMEOUT);

test('有效期已过不拦，只回 expired；列表按状态/客户/项目/有效期/q/销售员/物品/结算方式过滤', async ({ testApp, connection }) => {
  const { seller, sellerId, customer, warehouse, items, settlementCode } =
    await fixtures(testApp, connection);
  await createDictEntry(connection, 'project', 'Q-FILTER');
  const quoteDate = shanghaiDay(-2);
  const validUntil = shanghaiDay(-1);
  const expired = await seller.fetch(PATH, write({
    customerId: customer.id, quoteDate, validUntil,
    warehouseId: warehouse.id, projectCode: 'Q-FILTER', settlementCode,
    handlerUserId: sellerId, remark: '列表备注',
    customerOrderNo: 'Q-UNIQUE-42', lines: twoLines(items),
  }));
  expect(expired.status, `过期报价单应当可建：${await expired.clone().text()}`).toBe(201);
  const quote = await jsonOf(expired);
  expect(quote.expired).toBe(true);
  // 第二张只含另一个物品，用来证明 itemId 筛选真的在收窄。
  const other = await jsonOf(await seller.fetch(PATH, write({
    customerId: customer.id, warehouseId: warehouse.id,
    lines: [{ itemId: items[1], qty: 1, price: 226, taxRate: 13 }],
  })));
  const byFirst = await jsonOf(await seller.fetch(`${PATH}?itemId=${items[0]}&page=1&pageSize=50`, get()));
  expect(byFirst.items?.map((row) => String(row.id))).toContain(String(quote.id));
  expect(byFirst.items?.map((row) => String(row.id))).not.toContain(String(other.id));
  const bySecond = await jsonOf(await seller.fetch(`${PATH}?itemId=${items[1]}&page=1&pageSize=50`, get()));
  // 第一张同时含两个物品，按第二个物品筛时它也在；只证明第二张能按物品命中。
  expect(bySecond.items?.map((row) => String(row.id))).toContain(String(other.id));

  expect(quote.remark).toBe('列表备注');
  const list = await jsonOf(await seller.fetch(
    `${PATH}?status=draft&customerId=${String(customer.id)}&projectCode=Q-FILTER`
    + `&validFrom=${quoteDate}&validTo=${validUntil}&q=Q-UNIQUE-42`
    + `&handlerUserId=${sellerId}&itemId=${items[0]}&settlementCode=${settlementCode}`
    + '&page=1&pageSize=5', get(),
  ));
  expect(list.items?.map((row) => String(row.id))).toContain(String(quote.id));
  expect(list).toMatchObject({ page: 1, pageSize: 5 });
  const listed = (list.items as Row[]).find((row) => String(row.id) === String(quote.id))!;
  expect(listed).toMatchObject({
    remark: '列表备注',
    handler: { userId: sellerId },
  });
  // 物品概要必须恰好是本单的两件物品：跨单泄漏或返回全部物品都会红。
  const allItems = await connection.repository<{ readonly id: string; readonly code: string }>(
    'items',
  ).findMany();
  const codeOf = new Map(allItems.map((item) => [item.id, item.code]));
  const otherItem = await createItem(connection);
  const otherCode = String((await connection.repository<{ readonly id: string; readonly code: string }>(
    'items',
  ).findOne({ filter: { id: otherItem } }))!.code);
  const otherQuote = await seller.fetch(PATH, write({
    customerId: customer.id, warehouseId: warehouse.id,
    lines: [{ itemId: otherItem, qty: 1, price: 226, taxRate: 13 }],
  }));
  expect(otherQuote.status).toBe(201);
  expect((listed.itemSummary as Row[]).map((item) => item.code).sort())
    .toEqual([codeOf.get(items[0]), codeOf.get(items[1])].sort());
  expect((listed.itemSummary as Row[]).map((item) => item.code)).not.toContain(otherCode);
  expect(listed.taxIncludedTotal).toEqual(expect.any(Number));
  expect(listed.payableTotal).toEqual(expect.any(Number));
  // 备注清空回 null 不是空串；详情与列表读同一列。
  const cleared = await jsonOf(await seller.fetch(`${PATH}/${String(quote.id)}`,
    write({ remark: null }, 'PATCH')));
  expect(cleared.remark).toBeNull();
  const none = await jsonOf(await seller.fetch(`${PATH}?status=converted`, get()));
  expect(none.items?.some((row) => String(row.id) === String(quote.id))).toBe(false);
}, TIMEOUT);

async function errorOf(response: Response): Promise<Row> {
  return (await jsonOf(response)).error as unknown as Row;
}

test('R-135 待定行：建草稿与改单都落库；详情与 itemSummary 显示品名说明；按物料筛选不命中', async ({
  testApp, connection,
}) => {
  const { seller, customer, items } = await fixtures(testApp, connection);
  const pendingName = '按图定制法兰';
  const created = await seller.fetch(PATH, write({
    customerId: customer.id,
    quoteDate: '2026-12-21',
    lines: [
      { pendingItemName: `  ${pendingName}  `, qty: 20, deliveryDate: '2026-12-30' },
      { pendingItemName: pendingName, qty: 1, deliveryDate: '2026-12-31' },
    ],
  }));
  expect(created.status, `建待定报价单失败：${await created.clone().text()}`).toBe(201);
  const quote = await jsonOf(created);
  const id = String(quote.id);
  const storedLines = await connection.repository<Row>('quotationLines')
    .findMany({ filter: { quotationId: id } });
  expect(storedLines).toHaveLength(2);
  for (const line of storedLines) {
    expect(line.itemId ?? null, '待定行的 item_id 落库为空').toBeNull();
    expect(line.pendingItemName, '品名说明去首尾空白后落库').toBe(pendingName);
  }

  const detail = await jsonOf(await seller.fetch(`${PATH}/${id}`, get()));
  expect(detail.lines).toHaveLength(2);
  for (const line of detail.lines as Row[]) {
    expect(line).toMatchObject({
      itemId: null,
      pendingItemName: pendingName,
      item: null,
      qty: expect.any(Number),
    });
    expect(line.deliveryDate).toEqual(expect.any(String));
  }

  const draft = await jsonOf(await seller.fetch(PATH, write({
    customerId: customer.id,
    quoteDate: '2026-12-21',
    lines: [{ itemId: items[0], qty: 2, price: 10, taxRate: 13 }],
  })));
  const draftId = String(draft.id);
  const patched = await seller.fetch(`${PATH}/${draftId}`, write({
    lines: [
      { itemId: items[0], qty: 2, price: 10, taxRate: 13 },
      { pendingItemName: '按图定制的轴', qty: 5, deliveryDate: '2027-01-05' },
    ],
  }, 'PATCH'));
  expect(patched.status, `改单成待定行失败：${await patched.clone().text()}`).toBe(200);
  const patchedBody = await jsonOf(patched);
  expect(patchedBody.lines).toHaveLength(2);
  const storedPatched = await connection.repository<Row>('quotationLines')
    .findMany({ filter: { quotationId: draftId } });
  expect(storedPatched
    .filter((line) => line.itemId === null || line.itemId === undefined)
    .map((line) => line.pendingItemName)).toEqual(['按图定制的轴']);

  const list = await jsonOf(await seller.fetch(
    `${PATH}?q=${encodeURIComponent(String(quote.docNo))}&page=1&pageSize=20`, get(),
  ));
  const listed = (list.items as Row[]).find((row) => String(row.id) === id)!;
  expect(listed.itemSummary).toEqual([
    { code: '', name: pendingName, spec: null, unitCode: '' },
  ]);
  expect((detail.lines as Row[]).every((line) => line.item === null)).toBe(true);

  const byItem = await jsonOf(await seller.fetch(
    `${PATH}?itemId=${items[0]}&page=1&pageSize=50`, get(),
  ));
  const filteredIds = (byItem.items as Row[]).map((row) => String(row.id));
  expect(filteredIds, '带该物料的报价单命中').toContain(draftId);
  expect(filteredIds, '只有待定行的报价单不被物料筛选命中').not.toContain(id);
}, TIMEOUT);

test('R-135 明细二选一：建单与改单两条路径都拒非法行，错误码与提示一致', async ({
  testApp, connection,
}) => {
  const { seller, customer, items } = await fixtures(testApp, connection);
  const base = { customerId: customer.id, quoteDate: '2026-12-21' };
  const created = await seller.fetch(PATH, write({
    ...base,
    lines: [{ itemId: items[0], qty: 1, price: 10, taxRate: 13 }],
  }));
  expect(created.status).toBe(201);
  const draftId = String((await jsonOf(created)).id);
  const send = async (
    method: 'POST' | 'PATCH',
    lines: Row[],
  ): Promise<Response> => method === 'POST'
    ? await seller.fetch(PATH, write({ ...base, lines }))
    : await seller.fetch(`${PATH}/${draftId}`, write({ lines }, 'PATCH'));

  for (const method of ['POST', 'PATCH'] as const) {
    const label = method === 'POST' ? '建单' : '改单';
    const both = await send(method, [
      { itemId: items[0], pendingItemName: '同时给了', qty: 1 },
    ]);
    expect(both.status, `${label} 两者都有：${await both.clone().text()}`).toBe(422);
    const bothError = await errorOf(both);
    expect(bothError.reason).toBe('QUOTATION_LINE_ITEM_CONFLICT');
    expect(String((bothError.localizedMessage as Row | undefined)?.message ?? ''))
      .toBe('第 1 行：物料和品名说明只能填一个。');

    const neither = await send(method, [
      { itemId: items[0], qty: 1 },
      { qty: 2 },
    ]);
    expect(neither.status, `${label} 两者都没有：${await neither.clone().text()}`).toBe(422);
    const neitherError = await errorOf(neither);
    expect(neitherError.reason).toBe('QUOTATION_LINE_INVALID');
    expect(String((neitherError.localizedMessage as Row | undefined)?.message ?? ''))
      .toBe('第 2 行：请选物料，或填品名说明。');

    for (const pendingItemName of ['   ', 'x'.repeat(101)]) {
      const bad = await send(method, [{ pendingItemName, qty: 1 }]);
      expect(bad.status, `${label} 品名说明不合法：${await bad.clone().text()}`).toBe(400);
      expect((await errorOf(bad)).reason).toBe('INVALID_INPUT');
    }

    const duplicate = await send(method, [
      { itemId: items[0], qty: 1 },
      { itemId: items[0], qty: 2 },
    ]);
    expect(duplicate.status, `${label} 同物料重复：${await duplicate.clone().text()}`).toBe(422);
    expect((await errorOf(duplicate)).reason).toBe('QUOTATION_LINE_INVALID');
  }

  const detail = await jsonOf(await seller.fetch(`${PATH}/${draftId}`, get()));
  expect(detail.lines).toHaveLength(1);
  expect((detail.lines as Row[])[0]!.itemId).toBe(items[0]);
}, TIMEOUT);

test('R-135 确认拦截：待定行被拒并说清第几行；换成物料后确认成功', async ({
  testApp, connection,
}) => {
  const { seller, customer, items } = await fixtures(testApp, connection);
  const created = await seller.fetch(PATH, write({
    customerId: customer.id,
    quoteDate: '2026-12-21',
    lines: [
      { itemId: items[0], qty: 5, price: 10, taxRate: 13 },
      { pendingItemName: '待定成品', qty: 20, deliveryDate: '2027-01-10' },
    ],
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  const detail = await jsonOf(await seller.fetch(`${PATH}/${id}`, get()));
  const pendingRow = (detail.lines as Row[]).findIndex((line) => line.itemId === null) + 1;
  expect(pendingRow, '前置：详情里有一条待定行').toBeGreaterThan(0);

  const blocked = await seller.fetch(`${PATH}/${id}/confirm`, write());
  expect(blocked.status, `确认应被拦：${await blocked.clone().text()}`).toBe(422);
  const error = await errorOf(blocked);
  expect(error.reason).toBe('QUOTATION_LINE_ITEM_PENDING');
  expect(String((error.localizedMessage as Row | undefined)?.message ?? ''))
    .toBe(`第 ${pendingRow} 行还没选物料，确认报价前要先选。`);
  expect((await jsonOf(await seller.fetch(`${PATH}/${id}`, get()))).status).toBe('draft');

  const replaced = await seller.fetch(`${PATH}/${id}`, write({
    lines: [
      { itemId: items[0], qty: 5, price: 10, taxRate: 13 },
      { itemId: items[1], qty: 20, price: 20, taxRate: 13, deliveryDate: '2027-01-10' },
    ],
  }, 'PATCH'));
  expect(replaced.status, `把待定行换成物料失败：${await replaced.clone().text()}`).toBe(200);
  const confirmed = await seller.fetch(`${PATH}/${id}/confirm`, write());
  expect(confirmed.status, `换成物料后确认失败：${await confirmed.clone().text()}`).toBe(200);
  expect((await jsonOf(confirmed)).status).toBe('confirmed');
}, TIMEOUT);

test('R-135 转单保险：库内有待定行的已确认报价单被拒，且不生成销售订单', async ({
  testApp, connection,
}) => {
  const { seller, customer } = await fixtures(testApp, connection);
  const created = await seller.fetch(PATH, write({
    customerId: customer.id,
    quoteDate: '2026-12-21',
    lines: [{ pendingItemName: '遗留待定行', qty: 1 }],
  }));
  expect(created.status).toBe(201);
  const id = String((await jsonOf(created)).id);
  const knex = await connection.client<Knex>();
  await knex('quotations').where({ id }).update({ status: 'confirmed' });

  const refused = await seller.fetch(`${PATH}/${id}/create-sales-order`, write());
  expect(refused.status, `带待定行的转单应被拒：${await refused.clone().text()}`).toBe(422);
  expect((await errorOf(refused)).reason).toBe('QUOTATION_LINE_ITEM_PENDING');
  expect(await connection.repository<Row>('salesOrders').count({ filter: { quotationId: id } })).toBe(0);
}, TIMEOUT);

test('R-135 报表：待定行的报价明细不报错，item 维度显示「—」', async ({
  testApp, connection,
}) => {
  const { seller, customer } = await fixtures(testApp, connection);
  const created = await seller.fetch(PATH, write({
    customerId: customer.id,
    quoteDate: '2026-12-21',
    lines: [{ pendingItemName: '待定成品', qty: 3, price: 10 }],
  }));
  expect(created.status).toBe(201);
  const response = await seller.fetch('/reports/quotation_detail/run', write({
    filters: { customer: String(customer.id) }, dimensions: ['item'], measures: ['qty'],
  }));
  expect(response.status, `报表取数失败：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  const row = (body.items as Row[]).find((item) => Number(item.qty) === 3);
  expect(row, '待定行的数量应出现在报价明细表里').toBeTruthy();
  expect(row?.item, '待定行没有物料，item 维度显示「—」').toBe('—');
}, TIMEOUT);

test('小修片 A 4：转销售订单带报价单备注原文；备注为空就不带，附件不带', async ({
  testApp, connection,
}) => {
  const { seller, customer, warehouse, items } = await fixtures(testApp, connection);
  const uploaded = await upload(seller);
  expect(uploaded.status, `上传附件失败：${await uploaded.clone().text()}`).toBe(201);
  const file = await jsonOf(uploaded);

  const convert = async (body: Row): Promise<Row> => {
    const created = await seller.fetch(PATH, write({
      customerId: customer.id, quoteDate: '2026-11-27', warehouseId: warehouse.id,
      lines: twoLines(items), ...body,
    }));
    expect(created.status, `建报价单失败：${await created.clone().text()}`).toBe(201);
    const id = String((await jsonOf(created)).id);
    expect((await seller.fetch(`${PATH}/${id}/confirm`, write())).status).toBe(200);
    const converted = await seller.fetch(`${PATH}/${id}/create-sales-order`, write());
    expect(converted.status, `转单失败：${await converted.clone().text()}`).toBe(200);
    const result = await jsonOf(converted);
    return await jsonOf(await seller.fetch(`/sales-orders/${String(result.salesOrderId)}`, get()));
  };

  const original = '  图纸号 DEMO-DRAWING-001  \n第二行原文  ';
  const withRemark = await convert({ remark: original, fileIds: [String(file.id)] });
  expect(withRemark.remark).toBe(original);
  expect((withRemark.files ?? [])).toEqual([]);

  const empty = await convert({});
  expect(empty.remark).toBe('');
}, TIMEOUT);

test('G16：转销售订单去掉备注里指向附件的话，附件仍不带，其余备注原样保留', async ({
  testApp, connection,
}) => {
  const { seller, customer, warehouse, items } = await fixtures(testApp, connection);
  const uploaded = await upload(seller);
  expect(uploaded.status, `上传附件失败：${await uploaded.clone().text()}`).toBe(201);
  const file = await jsonOf(uploaded);
  const created = await seller.fetch(PATH, write({
    customerId: customer.id, quoteDate: '2026-11-27', warehouseId: warehouse.id,
    remark: '按图制作（见附件 demo-drawing.png），图纸号 DEMO-001',
    fileIds: [String(file.id)],
    lines: twoLines(items),
  }));
  expect(created.status, `建报价单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await seller.fetch(`${PATH}/${id}/confirm`, write())).status).toBe(200);
  const converted = await seller.fetch(`${PATH}/${id}/create-sales-order`, write());
  expect(converted.status, `转单失败：${await converted.clone().text()}`).toBe(200);
  const result = await jsonOf(converted);
  const order = await jsonOf(await seller.fetch(`/sales-orders/${String(result.salesOrderId)}`, get()));
  expect(order.remark).toBe('按图制作，图纸号 DEMO-001');
  expect(String(order.remark)).not.toContain('见附件');
  expect(order.files ?? []).toEqual([]);
}, TIMEOUT);

test('G16：中文附件名转单后详情与客户打印数据都不再指向附件', async ({
  testApp, connection,
}) => {
  const { seller, customer, warehouse, items } = await fixtures(testApp, connection);
  const uploaded = await upload(seller);
  expect(uploaded.status, `上传附件失败：${await uploaded.clone().text()}`).toBe(201);
  const file = await jsonOf(uploaded);
  const created = await seller.fetch(PATH, write({
    customerId: customer.id, quoteDate: '2026-11-27', warehouseId: warehouse.id,
    remark: '请按合同交付。见附件 报价明细.pdf（合成）',
    fileIds: [String(file.id)],
    lines: twoLines(items),
  }));
  expect(created.status, `建报价单失败：${await created.clone().text()}`).toBe(201);
  const id = String((await jsonOf(created)).id);
  expect((await seller.fetch(`${PATH}/${id}/confirm`, write())).status).toBe(200);
  const converted = await seller.fetch(`${PATH}/${id}/create-sales-order`, write());
  expect(converted.status, `转单失败：${await converted.clone().text()}`).toBe(200);
  const result = await jsonOf(converted);
  const salesOrderId = String(result.salesOrderId);
  const order = await jsonOf(await seller.fetch(`/sales-orders/${salesOrderId}`, get()));
  expect(order.remark).toBe('请按合同交付。');
  expect(order.files ?? []).toEqual([]);

  const printedRes = await seller.fetch(
    `/doc-print/sales-order/${encodeURIComponent(salesOrderId)}`,
    get(),
  );
  expect(printedRes.status, `客户打印取数失败：${await printedRes.clone().text()}`).toBe(200);
  const printed = await jsonOf(printedRes);
  expect(printed.remark).toBe('请按合同交付。');
  for (const text of [String(order.remark), String(printed.remark)]) {
    expect(text).not.toContain('见附件');
    expect(text).not.toContain('报价明细.pdf');
    expect(text).not.toContain('合成');
  }
}, TIMEOUT);
