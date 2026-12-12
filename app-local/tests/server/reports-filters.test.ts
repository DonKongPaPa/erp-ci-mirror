// @vitest-environment node
/**
 * R-078 补节：筛选项类型、按 ref 解析名称、档案筛选的读权限。
 * 全部数据编造，只连真 Postgres；不碰开发库。
 */
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { databaseManagerToken, type DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import {
  assertFilterRead,
  matchFilter,
  reportEngineToken,
  resolveRefCells,
  type ActionChecker,
} from '../../server/providers/report-engine.js';
import { REPORT_DEFINITION_BY_KEY } from '../../server/providers/report-definitions.js';
import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry, createOrder, createPartner, createWarehouse,
  get, jsonOf, write, type Row,
} from '../helpers/orders.js';

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const UNKNOWN = `item-${randomUUID()}`;
const allowAll: ActionChecker = async () => true;
const noItemRead: ActionChecker = async (spec) => spec !== 'items.view';

/** 只够跑报表、没有 items.view 的岗位：403 必须来自筛选读权限，不能是入口或基表动作没给。 */
const REPORT_READER_GRANTS: readonly PermissionGrant[] = [
  {
    resource: { type: 'composite', id: 'reports' },
    actions: [{ action: 'view' }, { action: 'run' }],
  },
  {
    resource: { type: 'composite', id: 'salesOrders' },
    actions: [{ action: 'ledgerView' }],
  },
];

async function makeReportReaderWithoutItemView(
  admin: TestSession, app: Parameters<typeof signIn>[0],
): Promise<TestSession> {
  const key = `r078f${randomUUID().replaceAll('-', '').slice(0, 8)}`;
  const authz = app.application.container.resolve(authorizationToken);
  await authz.permissionSets.create({ key, grants: REPORT_READER_GRANTS });
  return await makeUser(admin, app, key);
}

async function makeUser(
  admin: TestSession, app: Parameters<typeof signIn>[0], role: string,
): Promise<TestSession> {
  const username = `r078f${role}${randomUUID().replaceAll('-', '').slice(0, 8)}`;
  const created = await admin.fetch('/users', write({
    name: username, username, email: `${username.toLowerCase()}@example.test`,
    password: 'R078-filter-test-123!', roleScopes: { app: [role] },
  }));
  expect(created.status).toBe(201);
  return await signIn(app, { username, password: 'R078-filter-test-123!' });
}

test('schema 把筛选类型、枚举选项与列 ref 交给页面', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const purchase = await jsonOf(await admin.fetch('/reports/purchase_detail/schema', get()));
  const columns = purchase.columns as {
    key: string; filter?: { type: string; dateMode?: string }; ref?: { type: string };
  }[];
  expect(columns.find((column) => column.key === 'date')?.filter)
    .toMatchObject({ type: 'date', dateMode: 'day' });
  expect(columns.find((column) => column.key === 'item')?.filter)
    .toMatchObject({ type: 'item' });
  expect(columns.find((column) => column.key === 'supplier')?.filter)
    .toMatchObject({ type: 'partner', kind: 'supplier' });
  expect(columns.find((column) => column.key === 'item')?.ref)
    .toMatchObject({ type: 'item' });

  const sales = await jsonOf(await admin.fetch('/reports/sales_tracking/schema', get()));
  const ship = (sales.columns as { key: string; filter?: { type: string; options?: unknown[] } }[])
    .find((column) => column.key === 'shipStatus');
  expect(ship?.filter?.type).toBe('enum');
  expect(ship?.filter?.options?.length).toBe(3);

  const finance = await jsonOf(await admin.fetch('/reports/expense_record_detail/schema', get()));
  const expenseType = (finance.columns as { key: string; filter?: { type: string; dictType?: string } }[])
    .find((column) => column.key === 'expenseType');
  expect(expenseType?.filter).toMatchObject({ type: 'dict', dictType: 'expense_type' });
});

test('matchFilter：每种 filter 一条匹配规则', async () => {
  const day = { type: 'date' as const };
  expect(matchFilter(day, '2026-11-27', '2026-11-27')).toBe(true);
  expect(matchFilter(day, '2026-11-27', '2026-11-28')).toBe(false);
  expect(matchFilter(day, { from: '2026-11-01', to: '2026-11-30' }, '2026-11-15')).toBe(true);
  expect(matchFilter(day, { from: '2026-11-01', to: '2026-11-30' }, '2026-12-01')).toBe(false);

  const enumSpec = { type: 'enum' as const };
  expect(matchFilter(enumSpec, ['partial', 'none'], 'received')).toBe(false);
  expect(matchFilter(enumSpec, ['partial', 'none'], 'partial')).toBe(true);
  expect(matchFilter(enumSpec, 'none', 'none')).toBe(true);

  const dict = { type: 'dict' as const, dictType: 'expense_type' };
  expect(matchFilter(dict, 'travel', 'travel')).toBe(true);
  expect(matchFilter(dict, 'travel', 'other')).toBe(false);

  const archive = { type: 'item' as const };
  expect(matchFilter(archive, 'item-1', 'item-1')).toBe(true);
  expect(matchFilter(archive, ['item-1', 'item-2'], 'item-2')).toBe(true);
  expect(matchFilter(archive, ['item-1', 'item-2'], 'item-3')).toBe(false);

  // 没写 filter 的维度照旧精确匹配，空串是「全部」。
  expect(matchFilter(undefined, 'ABC', 'ABC')).toBe(true);
  expect(matchFilter(undefined, 'ABC', 'abc')).toBe(false);
  expect(matchFilter(undefined, '', 'anything')).toBe(true);
});

test('档案筛选沿用读权限：没有 items.view 按物料筛 403 且不带内容', async ({ testApp, app }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  // planning 已由 #584 的 006 种子补上 items.view；finance 虽没有 items.view，但也进不了报表
  // （缺 salesOrders.ledgerView），拿它的 403 守不住这条断言。用一个有 reports 入口与销16 基表
  // 只读、独独没有 items.view / customers.view 的岗位，403 才确实来自筛选读权限。
  const reader = await makeReportReaderWithoutItemView(admin, testApp);
  const response = await reader.fetch('/reports/sales_delivery/run', write({
    filters: { item: UNKNOWN }, dimensions: ['item'], measures: ['baseQty'],
  }));
  expect(response.status).toBe(403);
  const body: Row = await jsonOf(response);
  expect(body.error?.reason).toBe('REPORT_FORBIDDEN');
  expect(body.columns).toBeUndefined();
  expect(body.items).toBeUndefined();

  // 往来单位按 R-014 的 customers.view / suppliers.view 判，不是 partners.view。
  const customerDenied = await reader.fetch('/reports/sales_tracking/run', write({
    filters: { customer: UNKNOWN }, dimensions: [], measures: ['shippedQty'],
  }));
  expect(customerDenied.status).toBe(403);

  const definition = await app.container
    .resolve(reportEngineToken).definition('sales_delivery');
  expect(definition).toBeDefined();
  await expect(assertFilterRead(definition!, { item: UNKNOWN }, noItemRead))
    .rejects.toMatchObject({ code: 'report-forbidden' });
  await expect(assertFilterRead(definition!, { item: UNKNOWN }, allowAll))
    .resolves.toBeUndefined();
});

test('名称解析逐张覆盖所有带 ref 列的第一批报表', async ({ testApp, app, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const database = app.container.resolve(databaseManagerToken);
  const knex = await database.connection().client<Knex>();
  {
    const itemId = await createItem(connection);
    const partner = await createPartner(admin, { isSupplier: true });
    const warehouse = await createWarehouse(admin);
    // 新报表的 dict ref 声明了 customer_level / follow_up_status：按列上的 dictType 逐个建词条，
    // 让「逐张覆盖所有 ref 列」继续覆盖全部，而不是跳过新列。
    const dictTypes = new Set<string>(['expense_type']);
    for (const definition of REPORT_DEFINITION_BY_KEY.values()) {
      for (const column of definition.columns) {
        if (column.ref?.type === 'dict' && column.ref.dictType !== undefined) {
          dictTypes.add(column.ref.dictType);
        }
      }
    }
    for (const dictType of dictTypes) await createDictEntry(connection, dictType, 'TRAVEL_R078');
    await createDictEntry(connection, 'project', 'P_R078');
    const user = await knex<{ id: string; name: string }>('user').select('id', 'name').first();
    expect(user).toBeDefined();

    const known: Record<string, string> = {
      item: itemId, itemCategory: String(partner.id), partner: String(partner.id),
      supplier: String(partner.id), customer: String(partner.id),
      warehouse: String(warehouse.id), user: String(user!.id),
      dict: 'TRAVEL_R078', project: 'P_R078',
    };
    const expectedName: Record<string, string> = {
      item: '测试物料', itemCategory: '—', partner: String(partner.name),
      supplier: String(partner.name), customer: String(partner.name),
      warehouse: '订单测试仓', user: String(user!.name),
      dict: '测试TRAVEL_R078', project: '测试P_R078',
    };

    let covered = 0;
    for (const definition of REPORT_DEFINITION_BY_KEY.values()) {
      const refs = definition.columns.filter((column) => column.ref !== undefined);
      for (const column of refs) {
        const type = column.ref!.type;
        const value = type === 'dict' ? 'TRAVEL_R078' : known[type]!;
        const [resolved] = await resolveRefCells(knex, definition.columns, [{ [column.key]: value }]);
        expect(resolved![column.key], `${definition.key}.${column.key}`).toBe(expectedName[type]);
        expect(resolved![`${column.key}Raw`], '原始标识另给 raw').toBe(value);

        const missing = await resolveRefCells(knex, definition.columns, [{ [column.key]: UNKNOWN }]);
        expect(missing[0]![column.key], '解析不到显示破折号').toBe('—');
        expect(missing[0]![`${column.key}Raw`]).toBe(UNKNOWN);
        covered += 1;
      }
    }
    expect(covered).toBeGreaterThanOrEqual(15);
    // 没有 ref 的列一个字都不动。
    const untouched = await resolveRefCells(knex, [], [{ date: '2026-11-27', qty: 3 }]);
    expect(untouched[0]).toEqual({ date: '2026-11-27', qty: 3 });
  }
});

test('采1 出数：物品 / 往来单位显示名称，物品类目解析不到显示 —', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const supplier = await createPartner(admin, { isSupplier: true });
  const order = await createOrder(admin, 'purchase', {
    supplierId: supplier.id, lines: [{ itemId, qty: 3, price: 100 }],
  });
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  const result = await jsonOf(await admin.fetch('/reports/purchase_detail/run', write({
    filters: {}, dimensions: ['item', 'supplier', 'itemCategory'], measures: ['qty'],
  })));
  const items = result.items as Row[];
  expect(items.length).toBeGreaterThan(0);
  const row = items.find((one) => one.itemRaw === itemId);
  expect(row).toBeDefined();
  expect(row!.item).toBe('测试物料');
  expect(row!.item).not.toBe(itemId);
  expect(row!.supplier).toBe(String(supplier.name));
  expect(row!.itemCategory).toBe('—');

  const exported = await admin.fetch('/reports/purchase_detail/export', write({
    filters: {}, dimensions: ['item'], measures: ['qty'],
  }));
  expect(exported.status).toBe(200);
  const csv = await exported.text();
  expect(csv).toContain('测试物料');
  expect(csv).not.toContain(itemId);
});

/** 编造两个类目和各类目下一件物料；items.categoryCode 指向 item_categories.code。 */
async function createCategory(
  connection: DatabaseConnection, code: string, name: string,
): Promise<string> {
  const id = `cat-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('item_categories').values({
    id, code, name, parentId: null, status: 'active', createdAt: now, updatedAt: now,
  }).execute();
  return id;
}

async function createItemInCategory(
  connection: DatabaseConnection, code: string, categoryCode: string,
): Promise<string> {
  const id = `item-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('items').values({
    id, code, name: `分类物料 ${code}`, itemType: 'product', categoryCode,
    unitCode: 'PCS', status: 'active', createdById: 'r078-test', createdAt: now, updatedAt: now,
  }).execute();
  return id;
}

test('按物品类目筛：筛出该类目的行、筛不出别的类目（真 Postgres）', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const suffix = randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase();
  const codeA = `CA${suffix}`;
  const codeB = `CB${suffix}`;
  const categoryA = await createCategory(connection, codeA, '类目甲');
  const categoryB = await createCategory(connection, codeB, '类目乙');
  const itemA = await createItemInCategory(connection, `IA${suffix}`, codeA);
  const itemB = await createItemInCategory(connection, `IB${suffix}`, codeB);
  const orderA = await createOrder(admin, 'purchase', { lines: [{ itemId: itemA, qty: 2 }] });
  const orderB = await createOrder(admin, 'purchase', { lines: [{ itemId: itemB, qty: 3 }] });
  for (const order of [orderA, orderB]) {
    expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  }

  const rowsFor = async (itemCategory: string): Promise<Row[]> => {
    const response = await admin.fetch('/reports/purchase_detail/run', write({
      filters: { itemCategory }, dimensions: ['item', 'itemCategory'], measures: ['qty'],
    }));
    expect(response.status).toBe(200);
    return ((await jsonOf(response)).items ?? []) as Row[];
  };

  // 页面传的是 item_categories.id；服务端必须拿它和「物品解析出的类目标识」比，
  // 不是和 line.itemId 比。
  expect(await rowsFor(categoryA)).toEqual([
    expect.objectContaining({ itemRaw: itemA, itemCategory: '类目甲', qty: 2 }),
  ]);
  expect(await rowsFor(categoryB)).toEqual([
    expect.objectContaining({ itemRaw: itemB, itemCategory: '类目乙', qty: 3 }),
  ]);
  expect(await rowsFor(`cat-unknown-${suffix}`)).toEqual([]);
});
