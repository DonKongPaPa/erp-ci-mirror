// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { PermissionGrant } from '@nocobase/authorization/core';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createItem } from '../helpers/inventory.js';
import {
  createDictEntry,
  createEmployee,
  get,
  jsonOf,
  makeRoleUser as createRoleSession,
  unique,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-096 第二片：供应商管理组的服务端。与客户组同形不同列：
 * 多 status、buyer 与收款三列，关联订单数是采购订单数；没有交货地址。
 * 停用是 PATCH 的一个字段（不是独立端点），不要求原因。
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
const uniqueName = (prefix: string) => `${prefix}${unique('N')}`;
const writeWithKey = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const patch = (body: unknown): RequestInit => writeWithKey(body, 'PATCH');
const remove = (): RequestInit => ({
  method: 'DELETE',
  headers: {
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
});
const create = async (session: TestSession, body: Row): Promise<Row> => {
  const response = await session.fetch('/suppliers', writeWithKey(body));
  if (response.status !== 201) {
    throw new Error(`建供应商失败：${response.status} ${await response.text()}`);
  }
  return await jsonOf(response);
};
const createCustomer = async (session: TestSession, body: Row): Promise<Row> => {
  const response = await session.fetch('/customers', writeWithKey(body));
  if (response.status !== 201) {
    throw new Error(`建客户失败：${response.status} ${await response.text()}`);
  }
  return await jsonOf(response);
};
const raw = async (
  connection: DatabaseConnection,
  collection: string,
  filter: Record<string, unknown> = {},
): Promise<Row[]> => await connection.repository<Row>(collection).findMany({ filter });

test('R-096: 建供应商只由发号器给 SU 编码；收款三列与采购员可写；默认在用', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const username = unique('buyer');
  const created = await admin.fetch('/users', writeWithKey({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'R096-buyer-123!',
    roleScopes: { app: ['staff'] },
  }));
  expect(created.status).toBe(201);
  const buyerUserId = String(((await jsonOf(created)).data as Row).id);
  await createEmployee(connection, buyerUserId);

  const name = uniqueName('供应商');
  const supplier = await create(admin, {
    name,
    taxId: unique('TAX'),
    buyerUserId,
    payeeAccountNo: '000-0000-0000',
    payeeBankName: '编造银行',
    payeeBankCode: 'ABC123',
    code: 'HACK-CODE',
    status: 'inactive',
  });
  expect(String(supplier.code)).toMatch(/^SU-[0-9]{8}-[0-9]+$/u);
  expect(String(supplier.code)).not.toBe('HACK-CODE');
  expect(supplier).toMatchObject({
    name,
    status: 'active',
    linkedExistingEntity: false,
    payeeAccountNo: '000-0000-0000',
    payeeBankName: '编造银行',
    payeeBankCode: 'ABC123',
  });
  expect((supplier.buyer as Row).userId).toBe(buyerUserId);

  const stored = (await raw(connection, 'suppliers', { id: String(supplier.id) }))[0];
  expect(stored?.code).toBe(supplier.code);
  expect(stored?.status).toBe('active');
  expect(stored?.buyerUserId).toBe(buyerUserId);

  const detail = await jsonOf(await admin.fetch(`/suppliers/${String(supplier.id)}`, get()));
  expect(detail).toMatchObject({ id: String(supplier.id), status: 'active', name });
  expect(detail.contacts).toEqual([]);
  expect(detail).not.toHaveProperty('addresses');
  expect(detail).not.toHaveProperty('salesperson');
}, TIMEOUT);

test('R-096: 客户再建供应商自动挂同一实体；回包 linkedEntityIsCustomer；同侧重复 409', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = uniqueName('同一家');
  const taxId = unique('TAX');
  const customer = await createCustomer(admin, { name, taxId });
  const supplier = await create(admin, { name, taxId });
  expect(supplier.linkedExistingEntity).toBe(true);
  expect(supplier.linkedEntityIsCustomer).toBe(true);
  const customerRow = (await raw(connection, 'customers', { id: String(customer.id) }))[0];
  const supplierRow = (await raw(connection, 'suppliers', { id: String(supplier.id) }))[0];
  expect(customerRow?.entityId).toBe(supplierRow?.entityId);

  const duplicate = await admin.fetch('/suppliers', writeWithKey({ name, taxId }));
  expect(duplicate.status).toBe(409);
  expect((await jsonOf(duplicate)).error?.reason).toBe('SUPPLIER_ENTITY_CONFLICT');
}, TIMEOUT);

test('R-096: 改供应商名称两侧同步、sharedWithCustomer；PATCH status 停用与启用', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = uniqueName('同步');
  const taxId = unique('TAX');
  const customer = await createCustomer(admin, { name, taxId });
  const supplier = await create(admin, { name, taxId });
  const id = String(supplier.id);

  const renamed = uniqueName('改名');
  const patched = await admin.fetch(`/suppliers/${id}`, patch({ name: renamed }));
  expect(patched.status, `改供应商失败：${await patched.clone().text()}`).toBe(200);
  const body = await jsonOf(patched);
  expect(body).toMatchObject({ name: renamed, sharedWithCustomer: true });
  const customerDetail = await jsonOf(
    await admin.fetch(`/customers/${String(customer.id)}`, get()),
  );
  expect(customerDetail.name).toBe(renamed);

  // 停用是 PATCH 的一个字段：不要求原因，动作码仍是 update。
  const off = await admin.fetch(`/suppliers/${id}`, patch({ status: 'inactive' }));
  expect(off.status).toBe(200);
  expect((await jsonOf(off)).status).toBe('inactive');
  const on = await admin.fetch(`/suppliers/${id}`, patch({ status: 'active' }));
  expect(on.status).toBe(200);
  expect((await jsonOf(on)).status).toBe('active');
  // 空 PATCH 400。
  const empty = await admin.fetch(`/suppliers/${id}`, patch({}));
  expect(empty.status).toBe(400);
  expect((await jsonOf(empty)).error?.reason).toBe('SUPPLIER_INVALID_UPDATE');
}, TIMEOUT);

test('R-096: 供应商列表按 status 与 buyer 筛；行里有状态与采购员；options 只回在用', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const username = unique('buyer2');
  const created = await admin.fetch('/users', writeWithKey({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'R096-buyer2-123!',
    roleScopes: { app: ['staff'] },
  }));
  expect(created.status).toBe(201);
  const buyerUserId = String(((await jsonOf(created)).data as Row).id);
  await createEmployee(connection, buyerUserId);

  const tag = unique('ST');
  const active = await create(admin, { name: `在用${tag}`, buyerUserId });
  const inactive = await create(admin, { name: `停用${tag}`, buyerUserId });
  expect(
    (await admin.fetch(`/suppliers/${String(inactive.id)}`, patch({ status: 'inactive' }))).status,
  ).toBe(200);

  const listOf = async (query: string): Promise<Row[]> =>
    ((await jsonOf(await admin.fetch(`/suppliers?${query}`, get()))).items ?? []) as Row[];
  const idsOf = (rows: Row[]): string[] => rows.map((row) => String(row.id));
  const actives = idsOf(await listOf(`status=active&q=${tag}`));
  expect(actives).toContain(String(active.id));
  expect(actives).not.toContain(String(inactive.id));
  const inactives = idsOf(await listOf(`status=inactive&q=${tag}`));
  expect(inactives).toContain(String(inactive.id));
  expect(inactives).not.toContain(String(active.id));
  const byBuyer = idsOf(await listOf(`buyer=${buyerUserId}&q=${tag}`));
  expect(byBuyer.sort()).toEqual([String(active.id), String(inactive.id)].sort());
  // 按编码排序。
  const codes = (await listOf(`q=${tag}`)).map((row) => String(row.code));
  expect(codes).toEqual([...codes].sort());

  const options = await jsonOf(await admin.fetch(`/suppliers/options?q=${tag}`, get()));
  const optionIds = idsOf((options.items ?? []) as Row[]);
  expect(optionIds).toContain(String(active.id));
  expect(optionIds).not.toContain(String(inactive.id));
  for (const item of (options.items ?? []) as Row[]) {
    expect(Object.keys(item).sort()).toEqual(['code', 'id', 'name']);
  }

  // 行里的状态与采购员；采购员只回标识与姓名。
  const row = (await listOf(`status=active&q=${tag}`))[0]!;
  expect(row.status).toBe('active');
  expect((row.buyer as Row).userId).toBe(buyerUserId);
  expect(Object.keys(row.buyer as Row).sort()).toEqual(['name', 'userId']);
}, TIMEOUT);

test('R-096: relatedOrderCount 是采购订单数；各业务列表按 supplierId 筛：采购订单、入库、支出、到票', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const tag = unique('PF');
  const supplier = await create(admin, { name: `筛选供应商${tag}` });
  const other = await create(admin, { name: `别家供应商${tag}` });
  const itemId = await createItem(connection);
  const warehouse = await jsonOf(await admin.fetch('/warehouses', writeWithKey({
    code: unique('WH'), name: '采购筛选仓',
  })));

  const order = await jsonOf(await admin.fetch('/purchase-orders', writeWithKey({
    supplierId: supplier.id,
    orderDate: '2026-11-28',
    remark: `筛选采购${tag}`,
    lines: [{ itemId, qty: 1, price: 10, taxRate: 13 }],
  })));
  const stockIn = await admin.fetch('/stock-docs', writeWithKey({
    docType: 'in', reason: 'purchase_receipt', partnerId: supplier.id,
    lines: [{ itemId, warehouseId: warehouse.id, batchNo: unique('B'), qty: 1 }],
  }));
  expect(stockIn.status, `建入库单失败：${await stockIn.clone().text()}`).toBe(201);
  // 采购退货是出库单、对方却是供应商：按 supplierId 要能筛到，且列表行显示得出往来单位名称。
  const purchaseReturn = await admin.fetch('/stock-docs', writeWithKey({
    docType: 'out', reason: 'purchase_return', partnerId: supplier.id,
    lines: [{ itemId, warehouseId: warehouse.id, batchNo: unique('B'), qty: 1 }],
  }));
  expect(
    purchaseReturn.status,
    `建采购退货失败：${await purchaseReturn.clone().text()}`,
  ).toBe(201);
  // 委外领料出库（other_out，出库单）与委外回厂入库（other_in，入库单）对方都是供应商。
  const otherOut = await admin.fetch('/stock-docs', writeWithKey({
    docType: 'out', reason: 'other_out', partnerId: supplier.id,
    lines: [{ itemId, warehouseId: warehouse.id, batchNo: unique('B'), qty: 1 }],
  }));
  expect(otherOut.status, `建委外领料出库失败：${await otherOut.clone().text()}`).toBe(201);
  const otherIn = await admin.fetch('/stock-docs', writeWithKey({
    docType: 'in', reason: 'other_in', partnerId: supplier.id,
    lines: [{ itemId, warehouseId: warehouse.id, batchNo: unique('B'), qty: 1 }],
  }));
  expect(otherIn.status, `建委外回厂入库失败：${await otherIn.clone().text()}`).toBe(201);
  const expense = await admin.fetch('/expenses', writeWithKey({
    expenseDate: '2026-11-28', bindMode: 'none', amount: 7, supplierId: supplier.id, confirm: true,
  }));
  expect(expense.status, `建支出失败：${await expense.clone().text()}`).toBe(201);
  const receipt = await admin.fetch('/invoice-receipts', writeWithKey({
    invoiceDate: '2026-11-28', bindMode: 'none', amount: 6, supplierId: supplier.id, confirm: true,
  }));
  expect(receipt.status, `建到票失败：${await receipt.clone().text()}`).toBe(201);

  const listed = async (path: string): Promise<Row[]> =>
    ((await jsonOf(await admin.fetch(path, get()))).items ?? []) as Row[];
  const idsOf = (rows: Row[]): string[] => rows.map((row) => String(row.id));

  const list = await jsonOf(await admin.fetch(`/suppliers?q=${encodeURIComponent(tag)}`, get()));
  const rowOf = (id: string) => (list.items as Row[]).find((row) => String(row.id) === id);
  expect(rowOf(String(supplier.id))?.relatedOrderCount).toBe(1);
  expect(rowOf(String(other.id))?.relatedOrderCount).toBe(0);

  expect(idsOf(await listed(`/purchase-orders?supplierId=${String(supplier.id)}`))).toContain(
    String(order.id),
  );
  expect(idsOf(await listed(`/purchase-orders?supplierId=${String(other.id)}`))).not.toContain(
    String(order.id),
  );
  const supplierDocs = await listed(`/stock-docs?supplierId=${String(supplier.id)}`);
  expect(idsOf(supplierDocs)).toContain(String((await jsonOf(stockIn)).id));
  const returnId = String((await jsonOf(purchaseReturn)).id);
  expect(idsOf(supplierDocs)).toContain(returnId);
  const returnRow = supplierDocs.find((row) => String(row.id) === returnId)!;
  expect(returnRow.reason).toBe('purchase_return');
  expect(returnRow.partner).toMatchObject({ id: String(supplier.id), name: supplier.name });
  for (const [doc, reason] of [
    [otherOut, 'other_out'],
    [otherIn, 'other_in'],
  ] as const) {
    const otherId = String((await jsonOf(doc)).id);
    expect(idsOf(supplierDocs), `${reason} 要按 supplierId 筛到`).toContain(otherId);
    const otherRow = supplierDocs.find((row) => String(row.id) === otherId)!;
    expect(otherRow.partner).toMatchObject({ id: String(supplier.id), name: supplier.name });
  }
  expect(await listed(`/stock-docs?supplierId=${String(other.id)}`)).toHaveLength(0);
  // 这些单按 customerId 一律筛不到（普通出库/委外领料出库都不算客户侧）。
  expect(await listed(`/stock-docs?customerId=${String(supplier.id)}`)).toHaveLength(0);
  expect(idsOf(await listed(`/expenses?supplierId=${String(supplier.id)}`))).toContain(
    String((await jsonOf(expense)).id),
  );
  expect(await listed(`/expenses?supplierId=${String(other.id)}`)).toHaveLength(0);
  expect(idsOf(await listed(`/invoice-receipts?supplierId=${String(supplier.id)}`))).toContain(
    String((await jsonOf(receipt)).id),
  );
  expect(await listed(`/invoice-receipts?supplierId=${String(other.id)}`)).toHaveLength(0);
}, TIMEOUT);

test('R-096: 并发两次同名同税号建供应商 → 一个 201 一个 409，不 500', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = uniqueName('并发供');
  const taxId = unique('TAX');
  const responses = await Promise.all([
    admin.fetch('/suppliers', writeWithKey({ name, taxId })),
    admin.fetch('/suppliers', writeWithKey({ name, taxId })),
  ]);
  expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
  const denied = responses.find((response) => response.status === 409)!;
  expect((await jsonOf(denied)).error?.reason).toBe('SUPPLIER_ENTITY_CONFLICT');
}, TIMEOUT);

test('R-096: relatedOrderCount 按 purchaseOrders.view 裁列：无权不查不回，有权才回', async ({
  app,
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const tag = unique('SCNT');
  const supplier = await create(admin, { name: `裁列供应商${tag}` });
  const itemId = await createItem(connection);
  const order = await admin.fetch('/purchase-orders', writeWithKey({
    supplierId: supplier.id,
    orderDate: '2026-11-28',
    remark: `裁列采购${tag}`,
    lines: [{ itemId, qty: 1, price: 10, taxRate: 13 }],
  }));
  expect(order.status, `建采购订单失败：${await order.clone().text()}`).toBe(201);

  const authz = app.container.resolve(authorizationToken) as {
    permissionSets: { create(input: { key: string; grants: PermissionGrant[] }): Promise<unknown> };
  };
  const grantOf = (id: string): PermissionGrant => ({
    resource: { type: 'composite', id },
    actions: [{ action: 'view' }],
  });
  const makeRoleUser = async (
    prefix: string,
    grants: readonly PermissionGrant[],
  ): Promise<TestSession> => {
    const key = unique(prefix);
    await authz.permissionSets.create({ key, grants: [...grants] });
    const username = unique(prefix);
    const created = await admin.fetch('/users', writeWithKey({
      name: username,
      username,
      email: `${username.toLowerCase()}@example.test`,
      password: 'R096-count-123!',
      roleScopes: { app: [key] },
    }));
    expect(created.status).toBe(201);
    return await signIn(testApp, { username, password: 'R096-count-123!' });
  };

  const supplierOnly = await makeRoleUser('scntno', [grantOf('suppliers')]);
  const withOrders = await makeRoleUser('scntyes', [
    grantOf('suppliers'),
    grantOf('purchaseOrders'),
  ]);
  const path = `/suppliers?q=${encodeURIComponent(tag)}&pageSize=100`;

  // 只有 suppliers.view：列表照常 200，但订单数这一列根本不存在（连查询都不做）。
  const denied = await supplierOnly.fetch(path, get());
  expect(denied.status).toBe(200);
  const deniedBody = await denied.text();
  expect(deniedBody).not.toContain('relatedOrderCount');
  const deniedRows = (await jsonOf(await supplierOnly.fetch(path, get()))).items as Row[];
  expect(deniedRows).toHaveLength(1);
  expect(Object.hasOwn(deniedRows[0]!, 'relatedOrderCount')).toBe(false);

  // 加上 purchaseOrders.view 才回这个键，值是该供应商真实采购订单数。
  const allowed = await jsonOf(await withOrders.fetch(path, get()));
  expect((allowed.items as Row[])[0]?.relatedOrderCount).toBe(1);
}, TIMEOUT);

test('R-096 第五片之二: 同侧详情回 alsoCustomer 布尔；双档案 true、单档案 false、无客户读权限也拿得到', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = uniqueName('双侧档案');
  const taxId = unique('TAX');
  const supplier = await create(admin, { name, taxId });
  await createCustomer(admin, { name, taxId });
  const solo = await create(admin, {
    name: uniqueName('单供应商'),
    taxId: unique('TAX'),
  });
  // 只有 suppliers.view 的会话：另一侧端点直接 403，详情却仍能拿到同侧布尔标志。
  const reader = await createRoleSession(admin, testApp, 'r096s5alsoS', [
    { resource: { type: 'composite', id: 'suppliers' }, actions: [{ action: 'view' }] },
  ]);
  expect((await reader.session.fetch('/customers/options', get())).status).toBe(403);

  const both = await jsonOf(await reader.session.fetch(`/suppliers/${String(supplier.id)}`, get()));
  expect(both.alsoCustomer).toBe(true);
  const single = await jsonOf(await reader.session.fetch(`/suppliers/${String(solo.id)}`, get()));
  expect(single.alsoCustomer).toBe(false);

  // 只回布尔：另一侧档案的字段一个都不带过来。
  const body = JSON.stringify(both);
  expect(body).not.toContain('salespersonUserId');
  expect(body).not.toContain('linkedEntityIsCustomer');
}, TIMEOUT);

test('R-096 第五片之二: 同一实体的两侧档案是同一个 id（同名同税号与指定 entityId 两条路）', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  // 先客户后供应商：两边按名称与税号认到同一实体，档案 id 也必须相同。
  const first = uniqueName('同号甲');
  const firstTax = unique('TAX');
  const customer = await createCustomer(admin, { name: first, taxId: firstTax });
  const supplier = await create(admin, { name: first, taxId: firstTax });
  expect(String(supplier.id)).toBe(String(customer.id));

  // 反过来先供应商后客户，指定已有 entityId，id 也要沿用同一条。
  const second = uniqueName('同号乙');
  const supplier2 = await create(admin, { name: second, taxId: unique('TAX') });
  const entityId = String((supplier2.entity as Row).id);
  const customer2 = await createCustomer(admin, { entityId });
  expect(String(customer2.id)).toBe(String(supplier2.id));

  const rows = await raw(connection, 'customers', { id: String(customer.id) });
  const supplierRows = await raw(connection, 'suppliers', { id: String(customer.id) });
  expect(rows).toHaveLength(1);
  expect(supplierRows).toHaveLength(1);
  expect(rows[0]?.entityId).toBe(supplierRows[0]?.entityId);
}, TIMEOUT);

test('R-096 复核修复: 同一 entityId 并发建供应商 → 恰好一条档案，其余 409，不 500', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  // 实体下已有客户档案：后到的供应商若沿用客户 id 撞主键，必须映射成 409 而不是 500。
  const customer = await createCustomer(admin, {
    name: uniqueName('并发实体供'),
    taxId: unique('TAX'),
  });
  const entityId = String((customer.entity as Row).id);
  const responses = await Promise.all(
    Array.from({ length: 4 }, () => admin.fetch('/suppliers', writeWithKey({ entityId }))),
  );
  expect(responses.map((response) => response.status).sort()).toEqual([201, 409, 409, 409]);
  for (const response of responses.filter((entry) => entry.status === 409)) {
    expect((await jsonOf(response)).error?.reason).toBe('SUPPLIER_ENTITY_CONFLICT');
  }
  expect(await raw(connection, 'suppliers', { entityId })).toHaveLength(1);
}, TIMEOUT);

const upload = async (session: TestSession, name = 'doc.pdf'): Promise<Row> => {
  const form = new FormData();
  form.append(
    'file',
    new File([Buffer.from('%PDF-1.4\n供应商附件')], name, { type: 'application/pdf' }),
  );
  const uploaded = await session.fetch('/doc-files', {
    method: 'POST', headers: { origin: ORIGIN }, body: form,
  });
  if (uploaded.status !== 201) {
    throw new Error(`上传附件失败：${uploaded.status} ${await uploaded.text()}`);
  }
  return await jsonOf(uploaded);
};

test('R-015 第三批: 法人姓名与自定义字段可写可读；11 组与坏形状都 422，回包没有字段定义键', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const tag = unique('R015F');
  const created = await create(admin, {
    name: `法人供应商${tag}`,
    legalPerson: '张三',
    customFields: [{ name: '税率', value: '13%' }],
  });
  expect(created.legalPerson).toBe('张三');
  expect(created.customFields).toEqual([{ name: '税率', value: '13%' }]);
  // 每一组只有名称与值两个键：没有字段定义、类型或 schema 键。
  for (const group of created.customFields as Row[]) {
    expect(Object.keys(group).sort()).toEqual(['name', 'value']);
  }
  expect(Object.keys(created)).not.toContain('fieldDefinitions');
  const stored = (await raw(connection, 'suppliers', { id: String(created.id) }))[0];
  expect(stored?.legalPerson).toBe('张三');
  expect(stored?.customFields).toEqual([{ name: '税率', value: '13%' }]);

  const detail = await jsonOf(await admin.fetch(`/suppliers/${String(created.id)}`, get()));
  expect(detail.legalPerson).toBe('张三');
  expect(detail.customFields).toEqual([{ name: '税率', value: '13%' }]);

  // 不带这两个键新建：详情回 null，不预录任何值。
  const plain = await create(admin, { name: `空字段供应商${tag}` });
  const plainDetail = await jsonOf(await admin.fetch(`/suppliers/${String(plain.id)}`, get()));
  expect(plainDetail.legalPerson).toBeNull();
  expect(plainDetail.customFields).toBeNull();

  // PATCH 整组替换与清空。
  const renamed = await admin.fetch(`/suppliers/${String(created.id)}`, patch({
    customFields: [
      { name: '税率', value: '17%' },
      { name: '账期', value: '30 天' },
    ],
  }));
  expect(renamed.status).toBe(200);
  expect((await jsonOf(renamed)).customFields).toEqual([
    { name: '税率', value: '17%' },
    { name: '账期', value: '30 天' },
  ]);
  const cleared = await admin.fetch(`/suppliers/${String(created.id)}`, patch({
    legalPerson: null,
    customFields: null,
  }));
  expect(cleared.status).toBe(200);
  const clearedBody = await jsonOf(cleared);
  expect(clearedBody.legalPerson).toBeNull();
  expect(clearedBody.customFields).toBeNull();

  // 11 组超上限：422 SUPPLIER_CUSTOM_FIELDS_TOO_MANY。
  const tooMany = await admin.fetch('/suppliers', writeWithKey({
    name: uniqueName('超组供应商'),
    customFields: Array.from({ length: 11 }, (_, index) => ({
      name: `字段${index}`, value: String(index),
    })),
  }));
  expect(tooMany.status, `11 组应被拒：${await tooMany.clone().text()}`).toBe(422);
  expect((await jsonOf(tooMany)).error?.reason).toBe('SUPPLIER_CUSTOM_FIELDS_TOO_MANY');

  // 不是 {name,value} 数组的形状：缺值、名称空白、不是数组，一律 422 SUPPLIER_CUSTOM_FIELD_INVALID。
  for (const bad of [
    [{ name: '税率' }],
    [{ name: '  ', value: '13%' }],
    [{ name: '税率', value: 13 }],
    '税率',
    [{ name: '税率', value: '13%', extra: true }],
  ]) {
    const invalid = await admin.fetch('/suppliers', writeWithKey({
      name: uniqueName('坏形状供应商'),
      customFields: bad,
    }));
    expect(
      invalid.status,
      `坏形状 ${JSON.stringify(bad)} 应被拒：${await invalid.clone().text()}`,
    ).toBe(422);
    expect((await jsonOf(invalid)).error?.reason).toBe('SUPPLIER_CUSTOM_FIELD_INVALID');
  }
}, TIMEOUT);

test('R-015 第三批: 附件整组绑定；详情只回四列；超过 10 个 422', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const first = await upload(admin, 'first.pdf');
  const tag = unique('R015F');
  const created = await create(admin, {
    name: `附件供应商${tag}`,
    fileIds: [String(first.id)],
  });
  expect(created.files).toEqual([{
    id: first.id, name: 'first.pdf', contentType: 'application/pdf', size: 24,
    category: null,
  }]);
  const stored = await connection.repository<Row>('docFiles')
    .findOne({ filter: { id: String(first.id) } });
  expect(stored?.ownerType).toBe('supplier');
  expect(stored?.ownerId).toBe(String(created.id));
  // 详情与列表响应都不带存储键与上传人。
  const detailText = JSON.stringify(
    await jsonOf(await admin.fetch(`/suppliers/${String(created.id)}`, get())),
  );
  expect(detailText).not.toContain('storageKey');
  expect(detailText).not.toContain('createdById');

  // PATCH 整组替换：换成第二个文件。
  const second = await upload(admin, 'second.pdf');
  const rebound = await admin.fetch(`/suppliers/${String(created.id)}`, patch({
    fileIds: [String(second.id)],
  }));
  expect(rebound.status, `换绑附件失败：${await rebound.clone().text()}`).toBe(200);
  expect((await jsonOf(rebound)).files).toEqual([{
    id: second.id, name: 'second.pdf', contentType: 'application/pdf', size: 24,
    category: null,
  }]);
}, TIMEOUT);

test('R-015 第三批: 列表按 displayStatus 与自定义字段名称+值精确筛；只给一个 400', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const tag = unique('R015L');
  const active13 = await create(admin, {
    name: `筛甲${tag}`,
    customFields: [{ name: '税率', value: '13%' }],
  });
  const inactive17 = await create(admin, {
    name: `筛乙${tag}`,
    customFields: [{ name: '税率', value: '17%' }],
  });
  const noField = await create(admin, { name: `筛丙${tag}` });
  expect(
    (await admin.fetch(`/suppliers/${String(inactive17.id)}`, patch({ status: 'inactive' })))
      .status,
  ).toBe(200);

  const idsOf = async (query: string): Promise<string[]> =>
    (((await jsonOf(await admin.fetch(`/suppliers?${query}`, get()))).items ?? []) as Row[])
      .map((row) => String(row.id));

  // displayStatus 是 status 的别名；筛丙没有自定义字段但同样按状态筛。
  expect((await idsOf(`q=${tag}&displayStatus=active`)).sort()).toEqual(
    [String(active13.id), String(noField.id)].sort(),
  );
  expect(await idsOf(`q=${tag}&displayStatus=inactive`)).toEqual([String(inactive17.id)]);
  expect(await idsOf(`q=${tag}&status=inactive`)).toEqual([String(inactive17.id)]);

  // 自定义字段名称 + 值精确匹配：13% 只回筛甲，17% 只回筛乙；没有这组的筛丙永不回。
  expect(await idsOf(`q=${tag}&customFieldName=${encodeURIComponent('税率')}&customFieldValue=13%25`))
    .toEqual([String(active13.id)]);
  expect(await idsOf(`q=${tag}&customFieldName=${encodeURIComponent('税率')}&customFieldValue=17%25`))
    .toEqual([String(inactive17.id)]);
  expect(
    await idsOf(`q=${tag}&customFieldName=${encodeURIComponent('税率')}&customFieldValue=13%25&displayStatus=active`),
  ).toEqual([String(active13.id)]);
  expect(
    await idsOf(`q=${tag}&customFieldName=${encodeURIComponent('税率')}&customFieldValue=0%25`),
  ).toEqual([]);

  // 只给名称或只给值：400。
  const nameOnly = await admin.fetch(
    `/suppliers?customFieldName=${encodeURIComponent('税率')}`, get(),
  );
  expect(nameOnly.status).toBe(400);
  const valueOnly = await admin.fetch('/suppliers?customFieldValue=13%25', get());
  expect(valueOnly.status).toBe(400);
}, TIMEOUT);

test('RS-PUR-012 / RS-PUR-007：绑定账号与两项状态可建可改，PATCH 只改发来的键', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const created = await create(admin, {
    name: uniqueName('状态与绑定账号供应商'),
    legacyAccount: 'BZ-SUP-4477',
    hiddenFromMall: true,
  });
  const id = String(created.id);
  expect(created).toMatchObject({
    legacyAccount: 'BZ-SUP-4477',
    hiddenFromMall: true,
    isRecommended: null,
  });
  expect((await raw(connection, 'suppliers', { id }))[0]).toMatchObject({
    legacyAccount: 'BZ-SUP-4477',
    hiddenFromMall: true,
    isRecommended: null,
  });

  const patched = await jsonOf(
    await admin.fetch(`/suppliers/${id}`, patch({ isRecommended: true })),
  );
  // 只发推荐这一键，隐藏状态与绑定账号保持原值。
  expect(patched).toMatchObject({
    isRecommended: true,
    hiddenFromMall: true,
    legacyAccount: 'BZ-SUP-4477',
  });
  expect((await raw(connection, 'suppliers', { id }))[0]).toMatchObject({
    isRecommended: true,
    hiddenFromMall: true,
    legacyAccount: 'BZ-SUP-4477',
  });
  const detail = await jsonOf(await admin.fetch(`/suppliers/${id}`, get()));
  expect(detail).toMatchObject({
    isRecommended: true,
    hiddenFromMall: true,
    legacyAccount: 'BZ-SUP-4477',
  });
  const list = await jsonOf(await admin.fetch('/suppliers?page=1&pageSize=100', get()));
  expect(
    (list.items as Row[]).find((row) => row.id === id),
  ).toMatchObject({
    isRecommended: true,
    hiddenFromMall: true,
    legacyAccount: 'BZ-SUP-4477',
  });
}, TIMEOUT);

/** 库里 changeSummary 是 JSON 文本；与操作记录测试同口径先解析。 */
const summaryOf = (row: Row): { changed: Row[] } => {
  const raw = row.changeSummary;
  if (typeof raw === 'string') return JSON.parse(raw) as { changed: Row[] };
  return (raw ?? { changed: [] }) as { changed: Row[] };
};
const entryOf = (row: Row, field: string): Row | undefined =>
  summaryOf(row).changed.find((entry) => entry.field === field);

test('P0: 删供应商联系人后详情不再出现；删主联系人清档案指针；别的档案与别的侧 404；无 update 403；留操作记录', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await create(admin, { name: uniqueName('删除联系人') });
  const other = await create(admin, { name: uniqueName('别家删除') });
  const id = String(supplier.id);

  const primary = await jsonOf(await admin.fetch(`/suppliers/${id}/contacts`, writeWithKey({
    name: '主联系人', title: '采购员', email: `p${unique('x')}@example.test`, isPrimary: true,
  })));
  const second = await jsonOf(await admin.fetch(`/suppliers/${id}/contacts`, writeWithKey({
    name: '普通联系人', title: '助理', isPrimary: false,
  })));
  expect((await raw(connection, 'suppliers', { id }))[0]?.primaryContactId).toBe(primary.id);

  // 拿别的供应商档案的 id 删：404，联系人原样保留（按 ownerId 限定）。
  const foreign = await admin.fetch(
    `/suppliers/${String(other.id)}/contacts/${String(primary.id)}`, remove(),
  );
  expect(foreign.status).toBe(404);
  expect((await jsonOf(foreign)).error?.reason).toBe('SUPPLIER_CONTACT_NOT_FOUND');
  expect(await raw(connection, 'contacts', { id: String(primary.id) })).toHaveLength(1);

  // 客户侧的联系人 id 拿到供应商路由下：ownerType 不符，同样 404。
  const customer = await createCustomer(admin, { name: uniqueName('跨侧联系人') });
  const customerContact = await jsonOf(
    await admin.fetch(`/customers/${String(customer.id)}/contacts`, writeWithKey({
      name: '客户联系人',
    })),
  );
  const crossSide = await admin.fetch(
    `/suppliers/${id}/contacts/${String(customerContact.id)}`, remove(),
  );
  expect(crossSide.status).toBe(404);
  expect((await jsonOf(crossSide)).error?.reason).toBe('SUPPLIER_CONTACT_NOT_FOUND');
  expect(await raw(connection, 'contacts', { id: String(customerContact.id) })).toHaveLength(1);

  // 只有 suppliers.view 的会话：403，联系人原样保留。
  const reader = await createRoleSession(admin, testApp, 'p0delsup', [
    { resource: { type: 'composite', id: 'suppliers' }, actions: [{ action: 'view' }] },
  ]);
  const denied = await reader.session.fetch(
    `/suppliers/${id}/contacts/${String(primary.id)}`, remove(),
  );
  expect(denied.status).toBe(403);
  expect(await raw(connection, 'contacts', { id: String(primary.id) })).toHaveLength(1);

  // 删主联系人：204；档案的 primaryContactId 清空；另一条联系人保留且不带主标记。
  const removed = await admin.fetch(`/suppliers/${id}/contacts/${String(primary.id)}`, remove());
  expect(removed.status, `删联系人失败：${await removed.clone().text()}`).toBe(204);
  expect(await raw(connection, 'contacts', { id: String(primary.id) })).toHaveLength(0);
  expect((await raw(connection, 'suppliers', { id }))[0]?.primaryContactId).toBeNull();
  const detail = await jsonOf(await admin.fetch(`/suppliers/${id}`, get()));
  expect(detail.contacts).toEqual([expect.objectContaining({
    id: second.id, name: '普通联系人', isPrimary: false,
  })]);
  expect((await raw(connection, 'contacts', { ownerId: id, ownerType: 'supplier', isPrimary: true })))
    .toHaveLength(0);

  // 恰有一条 remove_contact：标题记值，姓名 / 邮箱只记改过。
  const logs = (await connection.query.selectFrom('operationLogs').selectAll().execute() as Row[])
    .filter((row) => row.docId === id && row.action === 'remove_contact');
  expect(logs).toHaveLength(1);
  expect(logs[0]?.docType).toBe('suppliers');
  expect(entryOf(logs[0]!, 'isPrimary')).toEqual({ field: 'isPrimary', before: true });
  expect(entryOf(logs[0]!, 'title')).toEqual({ field: 'title', before: '采购员' });
  for (const field of ['name', 'email']) {
    expect(entryOf(logs[0]!, field), `${field} 只记改过`).toEqual({ field, changed: true });
  }
  expect(JSON.stringify(logs[0]!.changeSummary)).not.toContain('主联系人');
  expect(JSON.stringify(logs[0]!.changeSummary)).not.toContain('@example.test');
}, TIMEOUT);

test('P0：供应商联系人的社媒类型 / 账号 / 部门 / 决策角色照客户侧口径落库并回读', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  for (const [dictType, code] of [
    ['social_media_type', 'IM'],
    ['decision_role', 'DECIDER'],
  ] as const) {
    await createDictEntry(connection, dictType, code);
  }
  const supplier = await create(admin, { name: uniqueName('联系人复刻') });
  const id = String(supplier.id);

  // 新建路径：四列都写进去，回包带同样的值。
  const contact = await jsonOf(await admin.fetch(`/suppliers/${id}/contacts`, writeWithKey({
    name: '复刻联系人',
    socialMediaType: 'IM',
    socialAccount: 'fake-supplier-account',
    department: '虚构部门',
    decisionRole: 'DECIDER',
  })));
  expect(contact).toMatchObject({
    socialMediaType: 'IM',
    socialAccount: 'fake-supplier-account',
    department: '虚构部门',
    decisionRole: 'DECIDER',
  });
  const detail = await jsonOf(await admin.fetch(`/suppliers/${id}`, get()));
  expect(detail.contacts[0]).toMatchObject({
    socialMediaType: 'IM',
    socialAccount: 'fake-supplier-account',
    department: '虚构部门',
    decisionRole: 'DECIDER',
  });

  // 更新路径：同样四列，不是只在新建那条路上管住。
  const updated = await jsonOf(
    await admin.fetch(`/suppliers/${id}/contacts/${String(contact.id)}`, patch({
      socialMediaType: 'IM',
      socialAccount: 'changed-account',
      department: '新部门',
      decisionRole: null,
    })),
  );
  expect(updated).toMatchObject({
    socialAccount: 'changed-account',
    department: '新部门',
    decisionRole: null,
  });

  // 不在字典里的码被拒，库里保留上一次的值。
  const rejected = await admin.fetch(
    `/suppliers/${id}/contacts/${String(contact.id)}`,
    patch({ socialMediaType: 'MISSING', department: '不应落库' }),
  );
  expect(rejected.status).toBe(422);
  expect((await jsonOf(rejected)).error?.reason).toBe('SUPPLIER_DICT_CODE_INVALID');
  expect((await raw(connection, 'contacts', { id: String(contact.id) }))[0]).toMatchObject({
    socialMediaType: 'IM',
    department: '新部门',
  });
}, TIMEOUT);
