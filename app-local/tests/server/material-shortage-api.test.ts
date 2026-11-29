// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';
import type { Knex } from 'knex';

import { createAppTest } from '../helpers/test-app.js';
import { createEmployee } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-019 加片二（W3-5）验收 2–8 的正向与反向路径：组数 × BOM − 现存量、
 * max(0, …) 不夸大缺口、只调 /boms/explode 一个展开入口、转请购用 R-021 的表、
 * 改草稿全量重算、作废不放回、20 行上限。全部经真端点在真 Postgres 上跑。
 * 测试数据全部编造，单据编号用服务发号；这里不写任何真实人员信息。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const TIMEOUT = 30_000;
const PASSWORD = 'R019Shortage-api-123!';
const AS_OF = '2026-03-15';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase();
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

interface Row {
  [key: string]: unknown;
}
const bodyOf = async (response: Response): Promise<Row & { _text: string }> => {
  const text = await response.text();
  let parsed: Row;
  try {
    parsed = JSON.parse(text) as Row;
  } catch {
    parsed = { raw: text };
  }
  return { ...parsed, _text: text };
};
async function expectStatus(response: Response, status: number): Promise<Row & { _text: string }> {
  const body = await bodyOf(response);
  expect(response.status, `期望 ${status}，实际 ${response.status}：${body._text}`).toBe(status);
  return body;
}
const linesOf = (body: Row): Row[] => (Array.isArray(body.lines) ? body.lines as Row[] : []);
const productsOf = (body: Row): Row[] =>
  Array.isArray(body.products) ? body.products as Row[] : [];
const lineOf = (body: Row, itemId: string): Row | undefined =>
  linesOf(body).find((row) => row.itemId === itemId);

async function makePlanner(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  connection: Parameters<typeof createEmployee>[0],
): Promise<{ session: TestSession; id: string }> {
  const username = unique('r019short');
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username.toLowerCase()}@example.test`,
      password: PASSWORD,
      roleScopes: { app: ['planning'] },
    })),
    201,
  );
  const id = String((created.data as Row | undefined)?.id ?? created.id ?? '');
  expect(id).not.toBe('');
  // 转请购走 R-021 的服务层，经办人必须是在职员工。
  await createEmployee(connection, id);
  return { id, session: await signIn(testApp, { username, password: PASSWORD }) };
}

async function makeDepartment(
  admin: TestSession,
  connection: Parameters<typeof createEmployee>[0],
): Promise<string> {
  const tag = `D${marker()}`;
  const created = await expectStatus(
    await admin.fetch('/departments', write({
      title: `计划部${tag}`, code: tag, kind: 'department',
    })),
    201,
  );
  const id = String((created.data as Row | undefined)?.id ?? created.id ?? '');
  expect(id).not.toBe('');
  await connection.query.updateTable('departments')
    .set({ active: true }).where('id', '=', id).execute();
  return id;
}

/** 用 raw knex 直接插现存量：只造数，不经过库存过账；不碰开发库。 */
async function putOnHand(
  connection: { client<T>(): Promise<T> },
  itemId: string,
  qty: number,
): Promise<void> {
  const knex = await connection.client<Knex>();
  const warehouseId = `WH-${marker()}`;
  await knex('warehouses').insert({
    id: warehouseId,
    code: unique('WH'),
    name: '测试仓',
    status: 'active',
    note: '',
    created_at: new Date(),
    updated_at: new Date(),
  });
  await knex('stock_balances').insert({
    item_id: itemId,
    warehouse_id: warehouseId,
    batch_no: '',
    qty,
  });
}

interface Fixture {
  planner: TestSession;
  productId: string;
  itemId: string;
  bomId: string;
  departmentId: string;
}
async function fixture(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  connection: Parameters<typeof createEmployee>[0],
  qty = 3,
): Promise<Fixture> {
  const planner = (await makePlanner(admin, testApp, connection)).session;
  const unit = unique('U');
  expectStatus(await admin.fetch('/units', write({ code: unit, name: '单位' })), 201);
  const product = await expectStatus(
    await admin.fetch('/items', write({ name: unique('成品'), itemType: 'product', unitCode: unit })),
    201,
  );
  const item = await expectStatus(
    await admin.fetch('/items', write({
      name: unique('配件'), itemType: 'material', unitCode: unit,
      basePurchasePrice: 9.5, baseSalesPrice: 88,
    })),
    201,
  );
  const bom = await expectStatus(
    await admin.fetch('/boms', write({
      version: '1',
      productId: product.id,
      effectiveFrom: '2026-01-01',
      lines: [{ itemId: item.id, qty }],
    })),
    201,
  );
  return {
    planner,
    productId: String(product.id),
    itemId: String(item.id),
    bomId: String(bom.id),
    departmentId: await makeDepartment(admin, connection),
  };
}

const createShortage = async (
  session: TestSession,
  body: Row,
): Promise<Row & { _text: string }> =>
  await expectStatus(await session.fetch('/material-shortages', write(body)), 201);

test('R-019 加片二 验收2: 组数 × BOM × 现存量 → demandQty=6 / shortageQty=2；行与成品摘要形状', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await putOnHand(connection, f.itemId, 4);

  const created = await createShortage(f.planner, {
    queryDate: AS_OF,
    products: [{ productId: f.productId, sets: 2 }],
  });
  expect(created.status).toBe('draft');
  expect(String(created.docNo)).toMatch(/^QL-\d{8}-\d{4,}$/u);
  expect(Object.prototype.hasOwnProperty.call(created, 'createdById')).toBe(false);

  const product = productsOf(created)[0]!;
  expect(product.productId).toBe(f.productId);
  expect(product.sets).toBe(2);
  expect(product.lockedBomId).toBe(f.bomId);
  expect(product.lockedBomVersion).toBe('1');

  const line = lineOf(created, f.itemId)!;
  expect(line).toBeDefined();
  expect(line.demandQty).toBe(6);
  expect(line.onHandQty).toBe(4);
  expect(line.shortageQty).toBe(2);
  expect(line.selected).toBe(true);
  expect(Object.keys(line.item as Row).sort()).toEqual([
    'code', 'id', 'name', 'spec', 'unitCode',
  ]);
  expect(JSON.stringify(created)).not.toContain('basePurchasePrice');
  expect(JSON.stringify(created)).not.toContain('baseSalesPrice');
}, TIMEOUT);

test('R-019 加片二 验收3: 现存量 9 时 shortageQty 回 0 而不是 −3；无生效版本 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await putOnHand(connection, f.itemId, 9);

  const created = await createShortage(f.planner, {
    queryDate: AS_OF,
    products: [{ productId: f.productId, sets: 2 }],
  });
  const line = lineOf(created, f.itemId)!;
  expect(line.demandQty).toBe(6);
  expect(line.onHandQty).toBe(9);
  expect(line.shortageQty).toBe(0);

  const gap = await f.planner.fetch('/material-shortages', write({
    queryDate: '2020-01-01',
    products: [{ productId: f.productId, sets: 2 }],
  }));
  expect(gap.status).toBe(422);
  expect(((await bodyOf(gap)).error as Row | undefined)?.reason).toBe('SHORTAGE_BOM_NOT_EFFECTIVE');
}, TIMEOUT);

test('R-019 加片二 验收4: 两层 BOM 只走 /boms/explode，lines 与 totals 汇总一致', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection, 1);
  const unit = unique('U');
  await expectStatus(await admin.fetch('/units', write({ code: unit, name: '单位' })), 201);
  const childProduct = await expectStatus(
    await admin.fetch('/items', write({ name: unique('子成品'), itemType: 'product', unitCode: unit })),
    201,
  );
  const inner = await expectStatus(
    await admin.fetch('/items', write({ name: unique('内层料'), itemType: 'material', unitCode: unit })),
    201,
  );
  const outerBom = await expectStatus(
    await admin.fetch('/boms', write({
      version: '1',
      productId: childProduct.id,
      effectiveFrom: '2026-01-01',
      lines: [{ itemId: inner.id, qty: 4, lossRate: 0.25 }],
    })),
    201,
  );
  // 主 BOM 的配件行挂子 BOM：f.bomId 原本一行 f.itemId，整单替换为子件行。
  await expectStatus(
    await admin.fetch(`/boms/${f.bomId}`, write({
      lines: [{ itemId: f.itemId, qty: 2, childBomId: outerBom.id }],
    }, 'PATCH')),
    200,
  );
  const explode = await bodyOf(await admin.fetch(
    `/boms/explode?productId=${f.productId}&asOf=${AS_OF}&levels=all`, get(),
  ));
  const explodeTotals = (explode.totals as Row[]) ?? [];
  expect(explodeTotals).toHaveLength(2);

  const created = await createShortage(f.planner, {
    queryDate: AS_OF,
    products: [{ productId: f.productId, sets: 3 }],
  });
  for (const total of explodeTotals) {
    const line = lineOf(created, String(total.itemId))!;
    expect(line, `缺料行应覆盖展开 totals 的物料 ${String(total.itemId)}`).toBeDefined();
    expect(line.demandQty).toBe(Number(total.qty) * 3);
  }
  // 没有子 BOM 的独立物料不被重复递归出额外行。
  expect(linesOf(created)).toHaveLength(explodeTotals.length);
}, TIMEOUT);

test('R-019 加片二 验收5: 勾两行转一张请购单，数量等于缺料数、单价为空、回链有值；重复转与作废后转 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const unit = unique('U');
  await expectStatus(await admin.fetch('/units', write({ code: unit, name: '单位' })), 201);
  const other = await expectStatus(
    await admin.fetch('/items', write({ name: unique('配件二'), itemType: 'material', unitCode: unit })),
    201,
  );
  const third = await expectStatus(
    await admin.fetch('/items', write({ name: unique('配件三'), itemType: 'material', unitCode: unit })),
    201,
  );
  await expectStatus(
    await admin.fetch(`/boms/${f.bomId}`, write({
      lines: [
        { itemId: f.itemId, qty: 3 },
        { itemId: other.id, qty: 2 },
        { itemId: third.id, qty: 1 },
      ],
    }, 'PATCH')),
    200,
  );
  await putOnHand(connection, f.itemId, 4);
  await putOnHand(connection, String(other.id), 9); // 现存够，缺料 0，不该被转
  await putOnHand(connection, String(third.id), 0);

  const created = await createShortage(f.planner, {
    queryDate: AS_OF,
    products: [{ productId: f.productId, sets: 2 }],
  });
  const wanted = [lineOf(created, f.itemId)!, lineOf(created, String(third.id))!];
  expect(wanted.every((row) => row !== undefined)).toBe(true);
  const convert = await bodyOf(await f.planner.fetch(
    `/material-shortages/${String(created.id)}/convert`,
    write({ departmentId: f.departmentId }),
  ));
  expect(convert.status === undefined).toBe(true);
  const prIds = (convert.purchaseRequestIds as string[]) ?? [];
  expect(prIds).toHaveLength(1);
  expect(convert.shortageQueryId).toBe(created.id);

  const detail = await bodyOf(await f.planner.fetch(`/purchase-requests/${prIds[0]}`, get()));
  const prLines = (detail.lines as Row[]) ?? [];
  expect(prLines).toHaveLength(2);
  expect(prLines.every((row) => row.expectedPrice === null)).toBe(true);
  expect(prLines.every((row) => row.expectedAmount === null)).toBe(true);
  for (const row of wanted) {
    const prLine = prLines.find((line) => line.itemId === row.itemId);
    expect(prLine, `请购单应有物料 ${String(row.itemId)}`).toBeDefined();
    expect(prLine?.qty).toBe(row.shortageQty);
  }
  const physical = await connection.query
    .selectFrom('purchaseRequests')
    .select(['shortageQueryId'])
    .where('id', '=', prIds[0])
    .executeTakeFirstOrThrow();
  expect(String(physical.shortageQueryId)).toBe(String(created.id));

  const again = await f.planner.fetch(
    `/material-shortages/${String(created.id)}/convert`,
    write({ departmentId: f.departmentId }),
  );
  expect(again.status).toBe(422);
  expect(((await bodyOf(again)).error as Row | undefined)?.reason).toBe('SHORTAGE_CONVERTED');

  const second = await createShortage(f.planner, {
    queryDate: AS_OF,
    products: [{ productId: f.productId, sets: 2 }],
  });
  expectStatus(await f.planner.fetch(
    `/material-shortages/${String(second.id)}/void`, write({ reason: 'R080 录错了重复单' }),
  ), 200);
  const voidConvert = await f.planner.fetch(
    `/material-shortages/${String(second.id)}/convert`,
    write({ departmentId: f.departmentId }),
  );
  expect(voidConvert.status).toBe(422);
  expect(((await bodyOf(voidConvert)).error as Row | undefined)?.reason).toBe('SHORTAGE_NOT_DRAFT');
}, TIMEOUT);

test('R-019 加片二 验收6: 组数 2 改 3 全量重算，缺料 2 变 5；converted 改草稿 422', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await putOnHand(connection, f.itemId, 4);
  const created = await createShortage(f.planner, {
    queryDate: AS_OF,
    products: [{ productId: f.productId, sets: 2 }],
  });
  const productRowId = String(productsOf(created)[0]!.id);
  expect(lineOf(created, f.itemId)!.shortageQty).toBe(2);

  const patched = await expectStatus(await f.planner.fetch(
    `/material-shortages/${String(created.id)}`,
    write({ products: [{ id: productRowId, productId: f.productId, sets: 3 }] }, 'PATCH'),
  ), 200);
  expect(lineOf(patched, f.itemId)!.demandQty).toBe(9);
  expect(lineOf(patched, f.itemId)!.shortageQty).toBe(5);
  expect(patched.status).toBe('draft');

  await expectStatus(await f.planner.fetch(
    `/material-shortages/${String(created.id)}/convert`,
    write({ departmentId: f.departmentId }),
  ), 200);
  const denied = await f.planner.fetch(
    `/material-shortages/${String(created.id)}`,
    write({ products: [{ productId: f.productId, sets: 1 }] }, 'PATCH'),
  );
  expect(denied.status).toBe(422);
  expect(((await bodyOf(denied)).error as Row | undefined)?.reason).toBe('SHORTAGE_NOT_DRAFT');
}, TIMEOUT);

test('R-019 加片二 验收7: void 后库存现存量不变、请购单不被回滚', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  await putOnHand(connection, f.itemId, 4);
  const created = await createShortage(f.planner, {
    queryDate: AS_OF,
    products: [{ productId: f.productId, sets: 2 }],
  });
  await expectStatus(await f.planner.fetch(
    `/material-shortages/${String(created.id)}/convert`,
    write({ departmentId: f.departmentId }),
  ), 200);
  const converted = await bodyOf(await f.planner.fetch(
    `/material-shortages/${String(created.id)}`, get(),
  ));
  expect(converted.status).toBe('converted');

  const voided = await expectStatus(await f.planner.fetch(
    `/material-shortages/${String(created.id)}/void`, write({ reason: 'R080 录错了重复单' }),
  ), 200);
  expect(voided.status).toBe('void');
  const still = await bodyOf(await f.planner.fetch(`/material-shortages/${String(created.id)}`, get()));
  expect(linesOf(still)).toHaveLength(1);
  expect(lineOf(still, f.itemId)!.shortageQty).toBe(2);

  const knex = await connection.client<Knex>();
  const balance = await knex<{ qty: string | number }>('stock_balances')
    .where({ item_id: f.itemId }).first();
  expect(Number(balance?.qty)).toBe(4);
  const pr = (converted.lines as Row[])[0]?.purchaseRequestId;
  const prRow = await knex<{ status: string }>('purchase_requests').where({ id: String(pr) }).first();
  expect(prRow?.status).toBe('draft');
}, TIMEOUT);

test('R-019 加片二 验收8: 20 个成品行成功，21 个 422 SHORTAGE_TOO_MANY_PRODUCTS', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const twenty = Array.from({ length: 20 }, () => ({ productId: f.productId, sets: 1 }));
  await createShortage(f.planner, { queryDate: AS_OF, products: twenty });
  const tooMany = await f.planner.fetch('/material-shortages', write({
    queryDate: AS_OF,
    products: [...twenty, { productId: f.productId, sets: 1 }],
  }));
  expect(tooMany.status).toBe(422);
  expect(((await bodyOf(tooMany)).error as Row | undefined)?.reason)
    .toBe('SHORTAGE_TOO_MANY_PRODUCTS');
}, TIMEOUT);

test('R-019 加片二 列表与详情：列表不带 products/lines，按状态与日期筛选', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await fixture(admin, testApp, connection);
  const created = await createShortage(f.planner, {
    queryDate: AS_OF,
    products: [{ productId: f.productId, sets: 2 }],
  });
  const list = await bodyOf(await f.planner.fetch('/material-shortages', get()));
  expect(list.total).toBeGreaterThanOrEqual(1);
  const row = (list.items as Row[]).find((entry) => entry.id === created.id)!;
  expect(row).toBeDefined();
  expect(row.products).toBeUndefined();
  expect(row.lines).toBeUndefined();
  expect(Object.prototype.hasOwnProperty.call(row, 'createdById')).toBe(false);

  const filtered = await bodyOf(await f.planner.fetch(
    `/material-shortages?status=draft&from=${AS_OF}&to=${AS_OF}`, get(),
  ));
  expect((filtered.items as Row[]).some((entry) => entry.id === created.id)).toBe(true);
}, TIMEOUT);
