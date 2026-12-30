// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import {
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-133 第一片：报价成本（按 BOM 现算的单件估算成本）。
 *
 * 全部经真实端点在真 Postgres 上跑：材料复用 BOM 展开的唯一递归实现（多级 + 损耗），
 * 工序取 BOM 自带的加工单价按件相加；缺价、缺工序价、没有生效 BOM、待定行与
 * 非成品各有自己的结果。报价读只在持有 quotations.viewCost 时带成本键。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<TestSession> {
  const username = unique(`r133${role}`);
  const password = 'R133-cost-123!';
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `前置：建 ${role} 账号失败 ${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password });
}

async function insertItem(
  connection: DatabaseConnection,
  itemType: 'product' | 'material' | 'service',
  extra: { readonly basePurchasePrice?: number | null } = {},
): Promise<{ id: string; code: string; name: string }> {
  const id = `item-${randomUUID()}`;
  const code = `T${unique('C').slice(-10)}`;
  const name = `测试${itemType}${code}`;
  const now = new Date();
  await connection.query
    .insertInto('items')
    .values({
      id,
      code,
      name,
      itemType,
      unitCode: 'PCS',
      status: 'active',
      createdById: 'r133-test',
      createdAt: now,
      updatedAt: now,
      ...(extra.basePurchasePrice === undefined
        ? {}
        : { basePurchasePrice: extra.basePurchasePrice }),
    })
    .execute();
  return { id, code, name };
}

async function insertBom(
  connection: DatabaseConnection,
  productId: string,
  version: string,
  effectiveFrom: string,
  effectiveTo: string | null,
  isDefault: boolean,
): Promise<{ id: string; docNo: string }> {
  const id = `bom-${randomUUID()}`;
  const docNo = `BOM-R133-${unique('D').slice(-10)}`;
  const now = new Date();
  await connection.query
    .insertInto('boms')
    .values({
      id,
      docNo,
      version,
      productId,
      isDefault,
      effectiveFrom,
      effectiveTo,
      status: 'active',
      remark: '',
      createdById: 'r133-test',
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  return { id, docNo };
}

async function insertBomLine(
  connection: DatabaseConnection,
  bomId: string,
  lineNo: number,
  itemId: string,
  qty: number,
  lossRate: number,
  childBomId: string | null = null,
): Promise<void> {
  await connection.query
    .insertInto('bomLines')
    .values({
      id: `line-${randomUUID()}`,
      bomId,
      lineNo,
      itemId,
      qty,
      lossRate,
      childBomId,
    })
    .execute();
}

async function insertOperation(
  connection: DatabaseConnection,
  bomId: string,
  stepNo: number,
  unitPrice: number | null,
): Promise<void> {
  const now = new Date();
  await connection.query
    .insertInto('bomOperations')
    .values({
      id: `op-${randomUUID()}`,
      bomId,
      stepNo,
      operationId: null,
      operationCode: `OP-${stepNo}`,
      name: `测试工序 ${stepNo}`,
      unitWorkload: null,
      workCenterId: null,
      ownerUserId: null,
      unitPrice,
      note: null,
      sourceKey: null,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
}

async function createQuotation(session: TestSession, body: Row): Promise<Row> {
  const response = await session.fetch('/quotations', write(body));
  expect(response.status, `建报价单失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

function lineOf(detail: Row, itemId: string | null): Row {
  const lines = (detail.lines ?? []) as Row[];
  const line = itemId === null
    ? lines.find((row) => row.itemId === null)
    : lines.find((row) => row.itemId === itemId);
  expect(line, `找不到明细 ${itemId ?? 'pending'}`).toBeDefined();
  return line!;
}

function costOf(detail: Row, itemId: string | null): Row | null {
  return (lineOf(detail, itemId).unitCost ?? null) as Row | null;
}

test('多级 BOM 与损耗的材料估算、工序合计、报价日期决定取哪一版 BOM', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const seller = await makeUser(admin, testApp, 'sales');

  const product = await insertItem(connection, 'product');
  const childProduct = await insertItem(connection, 'product');
  const materialA = await insertItem(connection, 'material', { basePurchasePrice: 10 });
  const materialB = await insertItem(connection, 'material', { basePurchasePrice: 20 });
  const materialC = await insertItem(connection, 'material', { basePurchasePrice: 5 });

  const childBom = await insertBom(connection, childProduct.id, 'C1', '2026-01-01', null, false);
  await insertBomLine(connection, childBom.id, 1, materialC.id, 2, 0.5, null);

  const mainBom = await insertBom(connection, product.id, 'P1', '2026-01-01', null, true);
  // 材料 = 1.5 × (1 + 0.2) × 10 + 1 × 20 + 2 × (1 + 0.5) × 5 = 18 + 20 + 15 = 53。
  await insertBomLine(connection, mainBom.id, 1, materialA.id, 1.5, 0.2, null);
  await insertBomLine(connection, mainBom.id, 2, materialB.id, 1, 0, childBom.id);
  await insertOperation(connection, mainBom.id, 1, 5);
  await insertOperation(connection, mainBom.id, 2, 3.5);

  const quote = await createQuotation(seller, {
    quoteDate: '2026-03-10',
    lines: [{ itemId: product.id, qty: 1, price: 100 }],
  });
  const expected = {
    materialCost: 53,
    operationCost: 8.5,
    totalCost: 61.5,
    complete: true,
    bomDocNo: mainBom.docNo,
    messages: [],
  };
  expect(costOf(quote, product.id)).toEqual(expected);
  const detail = await jsonOf(await seller.fetch(`/quotations/${String(quote.id)}`, get()));
  expect(costOf(detail, product.id)).toEqual(expected);

  // 同一成品两版 BOM 按报价日期选：3 月用 V1（10），8 月用 V2（20）。
  const datedProduct = await insertItem(connection, 'product');
  const priced = await insertItem(connection, 'material', { basePurchasePrice: 10 });
  const first = await insertBom(connection, datedProduct.id, 'V1', '2026-01-01', '2026-05-31', true);
  await insertBomLine(connection, first.id, 1, priced.id, 1, 0, null);
  const second = await insertBom(connection, datedProduct.id, 'V2', '2026-06-01', '2026-12-31', false);
  await insertBomLine(connection, second.id, 1, priced.id, 2, 0, null);

  const march = await createQuotation(seller, {
    quoteDate: '2026-03-15',
    lines: [{ itemId: datedProduct.id, qty: 1, price: 100 }],
  });
  const august = await createQuotation(seller, {
    quoteDate: '2026-08-15',
    lines: [{ itemId: datedProduct.id, qty: 1, price: 100 }],
  });
  expect(costOf(march, datedProduct.id)).toMatchObject({ totalCost: 10, bomDocNo: first.docNo });
  expect(costOf(august, datedProduct.id)).toMatchObject({ totalCost: 20, bomDocNo: second.docNo });
}, TIMEOUT);

test('缺采购价、缺加工单价、没有生效 BOM、待定行与非成品各自的结果与提示', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const seller = await makeUser(admin, testApp, 'sales');

  const incompleteProduct = await insertItem(connection, 'product');
  const priced = await insertItem(connection, 'material', { basePurchasePrice: 10 });
  const unpriced = await insertItem(connection, 'material');
  const incompleteBom = await insertBom(
    connection, incompleteProduct.id, 'I1', '2026-01-01', null, true,
  );
  await insertBomLine(connection, incompleteBom.id, 1, priced.id, 1, 0, null);
  await insertBomLine(connection, incompleteBom.id, 2, unpriced.id, 2, 0, null);
  await insertOperation(connection, incompleteBom.id, 1, 5);
  await insertOperation(connection, incompleteBom.id, 2, null);

  const noBomProduct = await insertItem(connection, 'product');
  const futureProduct = await insertItem(connection, 'product');
  const futureBom = await insertBom(connection, futureProduct.id, 'F1', '2030-01-01', null, true);
  await insertBomLine(connection, futureBom.id, 1, priced.id, 1, 0, null);
  const service = await insertItem(connection, 'service');
  const plainMaterial = await insertItem(connection, 'material', { basePurchasePrice: 3 });

  const quote = await createQuotation(seller, {
    quoteDate: '2026-03-15',
    lines: [
      { itemId: incompleteProduct.id, qty: 1, price: 100 },
      { itemId: noBomProduct.id, qty: 1, price: 100 },
      { itemId: futureProduct.id, qty: 1, price: 100 },
      { itemId: service.id, qty: 1, price: 100 },
      { itemId: plainMaterial.id, qty: 1, price: 100 },
      { pendingItemName: '按图定制件', qty: 1, price: 100 },
    ],
  });

  const incomplete = costOf(quote, incompleteProduct.id);
  expect(incomplete).toMatchObject({
    materialCost: 10,
    operationCost: 5,
    totalCost: 15,
    complete: false,
    bomDocNo: incompleteBom.docNo,
  });
  expect([...(incomplete!.messages as string[])].sort()).toEqual(
    ['missing-operation-price', 'missing-purchase-price'].sort(),
  );

  for (const itemId of [noBomProduct.id, futureProduct.id]) {
    expect(costOf(quote, itemId)).toEqual({
      materialCost: null,
      operationCost: null,
      totalCost: null,
      complete: false,
      bomDocNo: null,
      messages: ['no-effective-bom'],
    });
  }
  for (const itemId of [service.id, plainMaterial.id]) {
    expect(lineOf(quote, itemId)).toHaveProperty('unitCost', null);
  }
  expect(lineOf(quote, null)).toHaveProperty('unitCost', null);
}, TIMEOUT);

test('响应裁列与现查端点：viewCost 才有成本，列表与导出不带成本键', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const seller = await makeUser(admin, testApp, 'sales');

  const product = await insertItem(connection, 'product');
  const material = await insertItem(connection, 'material', { basePurchasePrice: 17 });
  const bom = await insertBom(connection, product.id, 'V1', '2026-01-01', null, true);
  await insertBomLine(connection, bom.id, 1, material.id, 2, 0, null);

  const quote = await createQuotation(seller, {
    quoteDate: '2026-03-15',
    lines: [{ itemId: product.id, qty: 1, price: 30 }],
  });
  expect(costOf(quote, product.id)).toMatchObject({ materialCost: 34, operationCost: 0, totalCost: 34 });

  const noCost = await makeRoleUser(admin, testApp, 'r133nocost', [
    { resource: { type: 'composite', id: 'quotations' }, actions: [{ action: 'view' }] },
  ]);
  const noCostDetail = await noCost.session.fetch(`/quotations/${String(quote.id)}`, get());
  expect(noCostDetail.status, `无 viewCost 读详情失败：${await noCostDetail.clone().text()}`).toBe(200);
  for (const line of ((await jsonOf(noCostDetail)).lines ?? []) as Row[]) {
    expect(Object.keys(line), '没有 viewCost 时明细不能出现 unitCost 键').not.toContain('unitCost');
  }
  const noCostList = await jsonOf(await noCost.session.fetch('/quotations', get()));
  expect(JSON.stringify(noCostList), '列表从不带成本').not.toContain('unitCost');
  expect(JSON.stringify(noCostList), '列表不带成本金额').not.toContain('materialCost');
  const noCostQuery = await noCost.session.fetch(
    `/quotations/unit-cost?itemId=${encodeURIComponent(product.id)}&date=2026-03-15`,
    get(),
  );
  expect(noCostQuery.status).toBe(403);
  const noCostBadQuery = await noCost.session.fetch('/quotations/unit-cost', get());
  expect(noCostBadQuery.status, '没有 viewCost 时先 403 再校验参数').toBe(403);

  const allowed = await seller.fetch(
    `/quotations/unit-cost?itemId=${encodeURIComponent(product.id)}&date=2026-03-15`,
    get(),
  );
  expect(allowed.status, `现查失败：${await allowed.clone().text()}`).toBe(200);
  expect(await jsonOf(allowed)).toEqual({
    unitCost: {
      materialCost: 34,
      operationCost: 0,
      totalCost: 34,
      complete: true,
      bomDocNo: bom.docNo,
      messages: [],
    },
  });
  const defaultDate = await seller.fetch(
    `/quotations/unit-cost?itemId=${encodeURIComponent(product.id)}`,
    get(),
  );
  expect(defaultDate.status).toBe(200);
  expect((await jsonOf(defaultDate)).unitCost).toMatchObject({ totalCost: 34 });

  const service = await insertItem(connection, 'service');
  const serviceCost = await seller.fetch(
    `/quotations/unit-cost?itemId=${encodeURIComponent(service.id)}&date=2026-03-15`,
    get(),
  );
  expect(serviceCost.status).toBe(200);
  expect(await jsonOf(serviceCost)).toEqual({ unitCost: null });

  const list = await seller.fetch('/quotations', get());
  expect(list.status).toBe(200);
  expect(JSON.stringify(await jsonOf(list))).not.toContain('unitCost');

  const exported = await admin.fetch('/reports/quotation_detail/export', write({
    filters: {}, dimensions: [], measures: ['qty'],
  }));
  expect(exported.status, `导出失败：${await exported.clone().text()}`).toBe(200);
  const csv = await exported.text();
  expect(csv).not.toContain('unitCost');
  expect(csv).not.toContain('materialCost');
  expect(csv).not.toContain('单件估算成本');
}, TIMEOUT);

test('确认报价：低价不被拦；每一行的单价、单件估算成本、是否低于成本写入操作记录', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const seller = await makeUser(admin, testApp, 'sales');

  const product = await insertItem(connection, 'product');
  const material = await insertItem(connection, 'material', { basePurchasePrice: 17 });
  const bom = await insertBom(connection, product.id, 'V1', '2026-01-01', null, true);
  await insertBomLine(connection, bom.id, 1, material.id, 2, 0, null);
  const noBom = await insertItem(connection, 'product');

  const quote = await createQuotation(seller, {
    quoteDate: '2026-03-15',
    lines: [
      { itemId: product.id, qty: 1, price: 30 },
      { itemId: noBom.id, qty: 1, price: 1 },
    ],
  });
  const confirmed = await seller.fetch(`/quotations/${String(quote.id)}/confirm`, write());
  expect(confirmed.status, `低价不该被拦：${await confirmed.clone().text()}`).toBe(200);
  expect((await jsonOf(confirmed)).status).toBe('confirmed');

  const logs = (await connection.query
    .selectFrom('operationLogs')
    .select(['action', 'docId', 'changeSummary'])
    .where('docId', '=', String(quote.id))
    .where('action', '=', 'confirm')
    .execute()) as {
      action: string;
      docId: string;
      changeSummary: string | null;
    }[];
  expect(logs, '确认应留下一条操作记录').toHaveLength(1);
  const summary = JSON.parse(String(logs[0]!.changeSummary)) as {
    changed: { field: string; after?: unknown }[];
  };
  const entry = summary.changed.find((row) => row.field === 'lineCosts');
  expect(entry, '操作记录里要有每一行的成本核对').toBeDefined();
  const rows = entry!.after as {
    line: number;
    price: number | null;
    unitCost: number | null;
    belowCost: boolean;
  }[];
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => row.line).sort()).toEqual([1, 2]);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ price: 30, unitCost: 34, belowCost: true }),
    expect.objectContaining({ price: 1, unitCost: null, belowCost: false }),
  ]));
  for (const row of rows) {
    expect(Object.keys(row).sort()).toEqual(['belowCost', 'line', 'price', 'unitCost']);
  }
}, TIMEOUT);

test('G15 确认报价：成本不完整时 lineCosts 不记低于成本，成本数字照常留痕', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const seller = await makeUser(admin, testApp, 'sales');

  const product = await insertItem(connection, 'product');
  const material = await insertItem(connection, 'material', { basePurchasePrice: 10 });
  const bom = await insertBom(connection, product.id, 'I1', '2026-01-01', null, true);
  await insertBomLine(connection, bom.id, 1, material.id, 1, 0, null);
  // 缺工序加工单价：总成本 10 但 complete=false。
  await insertOperation(connection, bom.id, 1, null);

  const quote = await createQuotation(seller, {
    quoteDate: '2026-03-15',
    lines: [{ itemId: product.id, qty: 1, price: 5 }],
  });
  const confirmed = await seller.fetch(`/quotations/${String(quote.id)}/confirm`, write());
  expect(confirmed.status, `成本不完整不该拦确认：${await confirmed.clone().text()}`).toBe(200);

  const logs = (await connection.query
    .selectFrom('operationLogs')
    .select(['changeSummary'])
    .where('docId', '=', String(quote.id))
    .where('action', '=', 'confirm')
    .execute()) as { changeSummary: string | null }[];
  expect(logs).toHaveLength(1);
  const summary = JSON.parse(String(logs[0]!.changeSummary)) as {
    changed: { field: string; after?: unknown }[];
  };
  const entry = summary.changed.find((row) => row.field === 'lineCosts');
  expect(entry).toBeDefined();
  const rows = entry!.after as {
    line: number;
    price: number | null;
    unitCost: number | null;
    belowCost: boolean;
  }[];
  expect(rows).toEqual([
    expect.objectContaining({ line: 1, price: 5, unitCost: 10, belowCost: false }),
  ]);
}, TIMEOUT);

test('BOM 详情成本块：有采购价动作看材料合计，能看 BOM 就看工序合计，不完整列原因', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const craft = await makeUser(admin, testApp, 'craft');

  const product = await insertItem(connection, 'product');
  const material = await insertItem(connection, 'material', { basePurchasePrice: 27 });
  const bom = await insertBom(connection, product.id, 'V1', '2026-01-01', null, true);
  await insertBomLine(connection, bom.id, 1, material.id, 1, 0, null);
  await insertOperation(connection, bom.id, 1, 8.5);

  const adminDetail = await jsonOf(await admin.fetch(`/boms/${bom.id}`, get()));
  expect(adminDetail.unitCost).toEqual({
    materialCost: 27,
    operationCost: 8.5,
    totalCost: 35.5,
    complete: true,
    bomDocNo: bom.docNo,
    messages: [],
  });
  const adminList = await jsonOf(await admin.fetch('/boms', get()));
  for (const row of (adminList.items ?? []) as Row[]) {
    expect(Object.keys(row), 'BOM 列表不带成本块').not.toContain('unitCost');
  }

  const craftDetail = await craft.fetch(`/boms/${bom.id}`, get());
  expect(craftDetail.status, `工艺读 BOM 失败：${await craftDetail.clone().text()}`).toBe(200);
  const craftCost = (await jsonOf(craftDetail)).unitCost as Row;
  expect(craftCost.operationCost).toBe(8.5);
  expect(Object.keys(craftCost), '没有 items.viewPurchasePrice 时材料与合计键不出现').not.toContain('materialCost');
  expect(Object.keys(craftCost)).not.toContain('totalCost');

  const incompleteProduct = await insertItem(connection, 'product');
  const unpriced = await insertItem(connection, 'material');
  const incomplete = await insertBom(connection, incompleteProduct.id, 'V1', '2026-01-01', null, true);
  await insertBomLine(connection, incomplete.id, 1, unpriced.id, 2, 0, null);
  await insertOperation(connection, incomplete.id, 1, 5);
  await insertOperation(connection, incomplete.id, 2, null);
  const incompleteAdmin = await jsonOf(await admin.fetch(`/boms/${incomplete.id}`, get()));
  expect(incompleteAdmin.unitCost).toMatchObject({
    materialCost: 0,
    operationCost: 5,
    totalCost: 5,
    complete: false,
    bomDocNo: incomplete.docNo,
  });
  expect([...((incompleteAdmin.unitCost as Row).messages as string[])].sort()).toEqual(
    ['missing-operation-price', 'missing-purchase-price'].sort(),
  );
  const incompleteCraft = await jsonOf(await craft.fetch(`/boms/${incomplete.id}`, get()));
  const craftCost2 = incompleteCraft.unitCost as Row;
  expect(craftCost2).toMatchObject({ operationCost: 5, complete: false });
  expect([...(craftCost2.messages as string[])]).toEqual(['missing-operation-price']);
  expect(Object.keys(craftCost2)).not.toContain('materialCost');
  expect(Object.keys(craftCost2)).not.toContain('totalCost');
}, TIMEOUT);
