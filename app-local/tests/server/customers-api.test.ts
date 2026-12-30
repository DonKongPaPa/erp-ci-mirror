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
import type { Knex } from 'knex';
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
 * R-096 第二片：CRM 组的客户端点。
 *
 * 真 Postgres；每一处断言都从库里读回写入结果。客户没有状态：列表与详情的回包里
 * 不出现 status，也不接受按它筛选。编码只由发号器给，客户端指定的一律忽略。
 * 实体信息只有一份：改名称 / 税号 / 地址 / 电话 / 邮箱时供应商侧一起变。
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
const writeWithKey = (body: unknown, method = 'POST', key?: string): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': key ?? `${Date.now()}.${randomUUID()}`,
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
  const response = await session.fetch('/customers', writeWithKey(body));
  if (response.status !== 201) {
    throw new Error(`建客户失败：${response.status} ${await response.text()}`);
  }
  return await jsonOf(response);
};
const createSupplier = async (session: TestSession, body: Row): Promise<Row> => {
  const response = await session.fetch('/suppliers', writeWithKey(body));
  if (response.status !== 201) {
    throw new Error(`建供应商失败：${response.status} ${await response.text()}`);
  }
  return await jsonOf(response);
};
const keysOf = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
      key,
      ...keysOf(child),
    ]);
  }
  return [];
};

interface ArchiveRow {
  readonly id: string;
  readonly entityId: string;
  readonly code: string;
  readonly primaryContactId: string | null;
  readonly status?: string;
}
const raw = async (
  connection: DatabaseConnection,
  collection: string,
  filter: Record<string, unknown> = {},
): Promise<Row[]> => await connection.repository<Row>(collection).findMany({ filter });

test('R-096: 建客户只由发号器给 CU 编码；客户端指定 code 被忽略；回包没有 status', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = uniqueName('客户');
  const created = await create(admin, {
    name,
    taxId: unique('TAX'),
    phone: '000-0101',
    email: `a${unique('x')}@example.test`,
    address: '编造注册地址',
    code: 'HACK-CODE',
    status: 'inactive',
  });
  expect(String(created.code)).toMatch(/^CU-[0-9]{8}-[0-9]+$/u);
  expect(String(created.code)).not.toBe('HACK-CODE');
  expect(created).toMatchObject({ name, linkedExistingEntity: false });
  expect((created.entity as Row).unifiedCreditCode).toBeTruthy();
  expect((created.entity as Row).phone).toBe('000-0101');
  expect((created.entity as Row).registeredAddress).toBe('编造注册地址');
  // 客户没有状态：无论请求带了什么，回包里都不出现 status。
  expect(keysOf(created)).not.toContain('status');

  const stored = (await raw(connection, 'customers', { id: String(created.id) }))[0] as ArchiveRow;
  expect(stored.code).toBe(created.code);
  expect(stored.primaryContactId).toBeNull();
  const entity = (await raw(connection, 'businessEntities', { id: stored.entityId }))[0];
  expect(entity?.name).toBe(name);

  // 详情同样没有 status；实体信息是嵌套的一份。
  const detail = await jsonOf(await admin.fetch(`/customers/${String(created.id)}`, get()));
  expect(keysOf(detail)).not.toContain('status');
  expect(detail).toMatchObject({ id: String(created.id), code: created.code, name });
  expect((detail.entity as Row).id).toBe(stored.entityId);
  expect(detail.contacts).toEqual([]);
  expect(detail.addresses).toEqual([]);
}, TIMEOUT);

test('R-096: 名称 + 税号与已有实体一致时自动挂到同一实体；回包给出也是供应商的标志', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = uniqueName('同一家');
  const taxId = unique('TAX');
  const supplier = await createSupplier(admin, { name, taxId, phone: '000-0200' });
  const customer = await create(admin, { name, taxId });
  expect(customer.linkedExistingEntity).toBe(true);
  expect(customer.linkedEntityIsSupplier).toBe(true);

  const customerRow = (await raw(connection, 'customers', { id: String(customer.id) }))[0] as ArchiveRow;
  const supplierRow = (await raw(connection, 'suppliers', { id: String(supplier.id) }))[0] as ArchiveRow;
  expect(customerRow.entityId).toBe(supplierRow.entityId);
  // 只挂接、不覆盖已有实体的信息。
  const entity = (await raw(connection, 'businessEntities', { id: customerRow.entityId }))[0];
  expect(entity?.phone).toBe('000-0200');

  // 同一实体不能有第二条客户档案。
  const duplicate = await admin.fetch('/customers', writeWithKey({ name, taxId }));
  expect(duplicate.status).toBe(409);
  expect((await jsonOf(duplicate)).error?.reason).toBe('CUSTOMER_ENTITY_CONFLICT');

  // 都没有税号时名称完全相同也挂接；税号不同即使同名也不并。
  const noTaxName = uniqueName('无税号');
  const first = await create(admin, { name: noTaxName });
  const secondSupplier = await createSupplier(admin, { name: noTaxName });
  const firstRow = (await raw(connection, 'customers', { id: String(first.id) }))[0] as ArchiveRow;
  const secondRow = (await raw(connection, 'suppliers', { id: String(secondSupplier.id) }))[0] as ArchiveRow;
  expect(firstRow.entityId).toBe(secondRow.entityId);
  const otherTax = await create(admin, { name, taxId: unique('TAX2') });
  const otherRow = (await raw(connection, 'customers', { id: String(otherTax.id) }))[0] as ArchiveRow;
  expect(otherRow.entityId).not.toBe(customerRow.entityId);
}, TIMEOUT);

test('R-096: 指定已有 entityId 建客户；实体不存在 404；与实体字段同给 400', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await createSupplier(admin, { name: uniqueName('实体'), taxId: unique('TAX') });
  const supplierRow = (await raw(connection, 'suppliers', { id: String(supplier.id) }))[0] as ArchiveRow;

  const created = await create(admin, { entityId: supplierRow.entityId });
  expect(created.linkedExistingEntity).toBe(true);
  expect(created.linkedEntityIsSupplier).toBe(true);
  expect(created.name).toBe(supplier.name);

  const unknown = await admin.fetch('/customers', writeWithKey({ entityId: `missing-${unique('X')}` }));
  expect(unknown.status).toBe(404);
  expect((await jsonOf(unknown)).error?.reason).toBe('CUSTOMER_ENTITY_NOT_FOUND');

  const mixed = await admin.fetch('/customers', writeWithKey({
    entityId: supplierRow.entityId, name: uniqueName('混'),
  }));
  expect(mixed.status).toBe(400);
  expect((await jsonOf(mixed)).error?.reason).toBe('CUSTOMER_ENTITY_ARGS_CONFLICT');

  const already = await admin.fetch('/customers', writeWithKey({ entityId: supplierRow.entityId }));
  expect(already.status).toBe(409);
  expect((await jsonOf(already)).error?.reason).toBe('CUSTOMER_ENTITY_CONFLICT');
}, TIMEOUT);

test('R-096: 改实体名称与联系方式：供应商侧同步变；回包 sharedWithSupplier', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = uniqueName('同步');
  const taxId = unique('TAX');
  const customer = await create(admin, { name, taxId });
  const supplier = await createSupplier(admin, { name, taxId });
  const id = String(customer.id);

  const renamed = uniqueName('改名');
  const patched = await admin.fetch(`/customers/${id}`, patch({
    name: renamed,
    phone: '000-0300',
    email: `b${unique('x')}@example.test`,
    address: '编造新地址',
    taxId: unique('TAX-OK'),
  }));
  expect(patched.status, `改客户失败：${await patched.clone().text()}`).toBe(200);
  const body = await jsonOf(patched);
  expect(body).toMatchObject({ name: renamed, sharedWithSupplier: true });
  expect((body.entity as Row).phone).toBe('000-0300');

  const supplierDetail = await jsonOf(
    await admin.fetch(`/suppliers/${String(supplier.id)}`, get()),
  );
  expect(supplierDetail).toMatchObject({ name: renamed });
  expect((supplierDetail.entity as Row).registeredAddress).toBe('编造新地址');

  const customerRow = (await raw(connection, 'customers', { id }))[0] as ArchiveRow;
  const supplierRow = (await raw(connection, 'suppliers', { id: String(supplier.id) }))[0] as ArchiveRow;
  expect(customerRow.entityId).toBe(supplierRow.entityId);
  const entities = await raw(connection, 'businessEntities', { id: customerRow.entityId });
  expect(entities).toHaveLength(1);
  expect(entities[0]?.name).toBe(renamed);

  // 改成另一个实体的税号：唯一约束报 409，不是 500。
  const other = await create(admin, { name: uniqueName('另一家'), taxId: unique('TAX-B') });
  const otherRow = (await raw(connection, 'customers', { id: String(other.id) }))[0] as ArchiveRow;
  const otherEntity = (await raw(connection, 'businessEntities', { id: otherRow.entityId }))[0];
  const conflict = await admin.fetch(`/customers/${id}`, patch({
    taxId: String(otherEntity?.unifiedCreditCode),
  }));
  expect(conflict.status).toBe(409);
  expect((await jsonOf(conflict)).error?.reason).toBe('CUSTOMER_ENTITY_CONFLICT');

  // 只要不是供应商的实体，sharedWithSupplier 为 false。
  expect((await jsonOf(await admin.fetch(`/customers/${String(other.id)}`, patch({
    note: '独立客户',
  })))).sharedWithSupplier).toBe(false);
}, TIMEOUT);

test('R-096: 联系人只属于这条客户档案；主联系人至多一条且档案指向它', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = uniqueName('联系人');
  const taxId = unique('TAX');
  const customer = await create(admin, { name, taxId });
  // 同一家先建成客户再建供应商：两侧各有一份档案，但联系人不共用。
  const supplier = await createSupplier(admin, { name, taxId });
  const id = String(customer.id);

  const supplierContact = await admin.fetch(`/suppliers/${String(supplier.id)}/contacts`, writeWithKey({
    name: '只给采购的联系人', isPrimary: true,
  }));
  expect(supplierContact.status).toBe(201);

  const first = await jsonOf(await admin.fetch(`/customers/${id}/contacts`, writeWithKey({
    name: '第一位', title: '经理', phone: '000-0401', isPrimary: true,
  })));
  expect(first).toMatchObject({ name: '第一位', title: '经理', phone: '000-0401', isPrimary: true });
  const second = await jsonOf(await admin.fetch(`/customers/${id}/contacts`, writeWithKey({
    name: '第二位', title: '采购', isPrimary: true,
  })));
  expect(second.isPrimary).toBe(true);

  const own = (await raw(connection, 'contacts', { ownerId: id }))
    .filter((row) => row.ownerType === 'customer');
  expect(own).toHaveLength(2);
  expect(own.filter((row) => row.isPrimary)).toHaveLength(1);
  expect(own.find((row) => row.isPrimary)?.id).toBe(second.id);
  const archive = (await raw(connection, 'customers', { id }))[0] as ArchiveRow;
  expect(archive.primaryContactId).toBe(second.id);

  // 改回第一位为主：第二位自动置假。
  const swapped = await admin.fetch(`/customers/${id}/contacts/${String(first.id)}`, patch({
    isPrimary: true,
  }));
  expect(swapped.status).toBe(200);
  const afterSwap = (await raw(connection, 'contacts', { ownerId: id }))
    .filter((row) => row.ownerType === 'customer');
  expect(afterSwap.find((row) => row.id === second.id)?.isPrimary).toBe(false);
  expect((await raw(connection, 'customers', { id }))[0]?.primaryContactId).toBe(first.id);

  // 详情只回客户侧的联系人；供应商那份不出现。
  const detail = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  const names = (detail.contacts as Row[]).map((row) => row.name);
  expect(names.sort()).toEqual(['第一位', '第二位'].sort());
  for (const row of detail.contacts as Row[]) {
    expect(row).not.toHaveProperty('ownerType');
    expect(row).not.toHaveProperty('ownerId');
  }
  const supplierDetail = await jsonOf(
    await admin.fetch(`/suppliers/${String(supplier.id)}`, get()),
  );
  expect((supplierDetail.contacts as Row[]).map((row) => row.name)).toEqual(['只给采购的联系人']);

  // 别的客户下没有这条联系人：404。
  const other = await create(admin, { name: uniqueName('别家') });
  const foreign = await admin.fetch(
    `/customers/${String(other.id)}/contacts/${String(first.id)}`,
    patch({ title: '越界' }),
  );
  expect(foreign.status).toBe(404);
  expect((await jsonOf(foreign)).error?.reason).toBe('CUSTOMER_CONTACT_NOT_FOUND');
}, TIMEOUT);

test('R-096: 交货地址只在客户档案下；默认地址至多一条；可停用', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await create(admin, { name: uniqueName('地址') });
  const id = String(customer.id);

  const first = await jsonOf(await admin.fetch(`/customers/${id}/addresses`, writeWithKey({
    address: '第一交货地址', isDefault: true,
  })));
  expect(first).toMatchObject({ address: '第一交货地址', isDefault: true, status: 'active' });
  const second = await jsonOf(await admin.fetch(`/customers/${id}/addresses`, writeWithKey({
    address: '第二交货地址', isDefault: true,
  })));
  const afterCreate = await raw(connection, 'customerAddresses', { customerId: id });
  expect(afterCreate).toHaveLength(2);
  expect(afterCreate.filter((row) => row.isDefault)).toHaveLength(1);
  expect(afterCreate.find((row) => row.isDefault)?.id).toBe(second.id);

  const swapped = await admin.fetch(`/customers/${id}/addresses/${String(first.id)}`, patch({
    isDefault: true, status: 'inactive',
  }));
  expect(swapped.status).toBe(200);
  const afterPatch = await raw(connection, 'customerAddresses', { customerId: id });
  expect(afterPatch.find((row) => row.id === second.id)?.isDefault).toBe(false);
  expect(afterPatch.find((row) => row.id === first.id)?.status).toBe('inactive');

  const detail = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  expect((detail.addresses as Row[])).toHaveLength(2);
  expect((detail.addresses as Row[])[0]?.id).toBe(first.id);

  // 供应商下没有地址端点。
  const supplier = await createSupplier(admin, { name: uniqueName('地址供应商') });
  const noRoute = await admin.fetch(`/suppliers/${String(supplier.id)}/addresses`, writeWithKey({
    address: '不该有',
  }));
  expect([404, 405]).toContain(noRoute.status);
}, TIMEOUT);

/** 库里 changeSummary 是 JSON 文本；与操作记录测试同口径先解析。 */
const summaryOf = (row: Row): { changed: Row[] } => {
  const raw = row.changeSummary;
  if (typeof raw === 'string') return JSON.parse(raw) as { changed: Row[] };
  return (raw ?? { changed: [] }) as { changed: Row[] };
};
const entryOf = (row: Row, field: string): Row | undefined =>
  summaryOf(row).changed.find((entry) => entry.field === field);

test('P0: 删除联系人后详情不再出现；删主联系人清档案指针；别的档案 404；无 update 403；留操作记录', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await create(admin, { name: uniqueName('删除联系人') });
  const other = await create(admin, { name: uniqueName('别家删除') });
  const id = String(customer.id);

  const keep = await jsonOf(await admin.fetch(`/customers/${id}/contacts`, writeWithKey({
    name: '不保留的联系人', title: '经理', phone: '000-0711', isPrimary: false,
  })));
  const primary = await jsonOf(await admin.fetch(`/customers/${id}/contacts`, writeWithKey({
    name: '主联系人', title: '采购', email: `p${unique('x')}@example.test`, isPrimary: true,
  })));

  // 删非主联系人：204，详情不再出现，档案指针不受影响。
  const removedKeep = await admin.fetch(
    `/customers/${id}/contacts/${String(keep.id)}`, remove(),
  );
  expect(removedKeep.status, `删联系人失败：${await removedKeep.clone().text()}`).toBe(204);
  expect(await raw(connection, 'contacts', { id: String(keep.id) })).toHaveLength(0);
  const afterKeep = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  expect((afterKeep.contacts as Row[]).map((row) => row.name)).toEqual(['主联系人']);
  expect((await raw(connection, 'customers', { id }))[0]?.primaryContactId).toBe(primary.id);

  // 拿别的客户档案的 id 删：404，联系人原样保留（按 ownerId 限定）。
  const foreign = await admin.fetch(
    `/customers/${String(other.id)}/contacts/${String(primary.id)}`, remove(),
  );
  expect(foreign.status).toBe(404);
  expect((await jsonOf(foreign)).error?.reason).toBe('CUSTOMER_CONTACT_NOT_FOUND');
  expect(await raw(connection, 'contacts', { id: String(primary.id) })).toHaveLength(1);

  // 只有 customers.view 的会话：403，联系人原样保留。
  const reader = await createRoleSession(admin, testApp, 'p0delcus', [
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'view' }] },
  ]);
  const denied = await reader.session.fetch(
    `/customers/${id}/contacts/${String(primary.id)}`, remove(),
  );
  expect(denied.status).toBe(403);
  expect(await raw(connection, 'contacts', { id: String(primary.id) })).toHaveLength(1);

  // 删主联系人：204；档案的 primaryContactId 清空，别的联系人也不会留着主标记。
  const removedPrimary = await admin.fetch(
    `/customers/${id}/contacts/${String(primary.id)}`, remove(),
  );
  expect(removedPrimary.status, `删主联系人失败：${await removedPrimary.clone().text()}`)
    .toBe(204);
  expect(await raw(connection, 'contacts', { ownerId: id, ownerType: 'customer' }))
    .toHaveLength(0);
  expect((await raw(connection, 'customers', { id }))[0]?.primaryContactId).toBeNull();
  const afterPrimary = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  expect(afterPrimary.contacts).toEqual([]);

  // 每个删除恰有一条 remove_contact：标题记值，姓名 / 电话 / 邮箱只记改过。
  const logs = (await connection.query.selectFrom('operationLogs').selectAll().execute() as Row[])
    .filter((row) => row.docId === id && row.action === 'remove_contact');
  expect(logs).toHaveLength(2);
  for (const log of logs) expect(log.docType).toBe('customers');
  const primaryLog = logs.find((log) => entryOf(log, 'isPrimary')?.before === true)!;
  expect(entryOf(primaryLog, 'isPrimary')).toEqual({ field: 'isPrimary', before: true });
  expect(entryOf(primaryLog, 'title')).toEqual({ field: 'title', before: '采购' });
  for (const field of ['name', 'email']) {
    expect(entryOf(primaryLog, field), `${field} 只记改过`).toEqual({ field, changed: true });
  }
  expect(JSON.stringify(primaryLog.changeSummary)).not.toContain('主联系人');
  expect(JSON.stringify(primaryLog.changeSummary)).not.toContain('@example.test');
}, TIMEOUT);

test('P0: 删除交货地址后详情不再出现；删默认地址后无默认标记；别的档案 404；无 update 403；留操作记录', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await create(admin, { name: uniqueName('删除地址') });
  const other = await create(admin, { name: uniqueName('别家地址') });
  const id = String(customer.id);

  const first = await jsonOf(await admin.fetch(`/customers/${id}/addresses`, writeWithKey({
    address: '保密地址甲', isDefault: true,
  })));
  const second = await jsonOf(await admin.fetch(`/customers/${id}/addresses`, writeWithKey({
    address: '保密地址乙',
  })));

  // 删默认地址：204，详情只剩另一条，且没有任何一条还带默认标记。
  const removedFirst = await admin.fetch(
    `/customers/${id}/addresses/${String(first.id)}`, remove(),
  );
  expect(removedFirst.status, `删地址失败：${await removedFirst.clone().text()}`).toBe(204);
  expect(await raw(connection, 'customerAddresses', { id: String(first.id) })).toHaveLength(0);
  const afterFirst = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  expect((afterFirst.addresses as Row[]).map((row) => row.id)).toEqual([String(second.id)]);
  expect((afterFirst.addresses as Row[]).every((row) => row.isDefault === false)).toBe(true);
  expect((await raw(connection, 'customerAddresses', { customerId: id, isDefault: true })))
    .toHaveLength(0);

  // 拿别的客户档案的 id 删：404，地址原样保留。
  const foreign = await admin.fetch(
    `/customers/${String(other.id)}/addresses/${String(second.id)}`, remove(),
  );
  expect(foreign.status).toBe(404);
  expect((await jsonOf(foreign)).error?.reason).toBe('CUSTOMER_ADDRESS_NOT_FOUND');
  expect(await raw(connection, 'customerAddresses', { id: String(second.id) })).toHaveLength(1);

  // 只有 customers.view 的会话：403，地址原样保留。
  const reader = await createRoleSession(admin, testApp, 'p0deladr', [
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'view' }] },
  ]);
  const denied = await reader.session.fetch(
    `/customers/${id}/addresses/${String(second.id)}`, remove(),
  );
  expect(denied.status).toBe(403);
  expect(await raw(connection, 'customerAddresses', { id: String(second.id) })).toHaveLength(1);

  const removedSecond = await admin.fetch(
    `/customers/${id}/addresses/${String(second.id)}`, remove(),
  );
  expect(removedSecond.status).toBe(204);
  const afterSecond = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  expect(afterSecond.addresses).toEqual([]);

  // 每个删除恰有一条 remove_address：isDefault 记值，地址只记改过。
  const logs = (await connection.query.selectFrom('operationLogs').selectAll().execute() as Row[])
    .filter((row) => row.docId === id && row.action === 'remove_address');
  expect(logs).toHaveLength(2);
  for (const log of logs) expect(log.docType).toBe('customers');
  const defaultLog = logs.find((log) => entryOf(log, 'isDefault')?.before === true)!;
  expect(entryOf(defaultLog, 'isDefault')).toEqual({ field: 'isDefault', before: true });
  expect(entryOf(defaultLog, 'address')).toEqual({ field: 'address', changed: true });
  expect(JSON.stringify(defaultLog.changeSummary)).not.toContain('保密地址甲');
}, TIMEOUT);

test('R-096: 列表 q 多词同时满足、不分大小写、去首尾空格；分组与销售员筛选；按编码排序', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const tag = unique('TAG').toLowerCase();
  const group = unique('G');
  await createDictEntry(connection, 'customer_group', group);
  const username = unique('sales');
  const createdUser = await admin.fetch('/users', writeWithKey({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'R096-list-123!',
    roleScopes: { app: ['staff'] },
  }));
  expect(createdUser.status).toBe(201);
  const salesUserId = String(((await jsonOf(createdUser)).data as Row).id);
  await createEmployee(connection, salesUserId);

  const first = await create(admin, {
    name: `Acme ${tag} Trading`,
    group,
    salespersonUserId: salesUserId,
  });
  const second = await create(admin, { name: `Beta ${tag} Works` });
  const unrelated = await create(admin, { name: `Gamma ${unique('Z').toLowerCase()} Works` });

  const byTag = await jsonOf(await admin.fetch(
    `/customers?q=${encodeURIComponent(`  ACME   ${tag.toUpperCase()} `)}`,
    get(),
  ));
  const ids = (byTag.items as Row[]).map((row) => String(row.id));
  expect(ids).toContain(String(first.id));
  expect(ids).not.toContain(String(second.id));
  expect(ids).not.toContain(String(unrelated.id));

  const byBoth = await jsonOf(await admin.fetch(
    `/customers?q=${encodeURIComponent(`acme ${tag} nomatch`)}`,
    get(),
  ));
  expect((byBoth.items as Row[]).map((row) => String(row.id))).not.toContain(String(first.id));

  const byCode = await jsonOf(await admin.fetch(
    `/customers?q=${encodeURIComponent(String(first.code).toLowerCase())}`,
    get(),
  ));
  expect(byCode.total).toBe(1);
  expect((byCode.items as Row[])[0]?.id).toBe(first.id);

  const byGroup = await jsonOf(await admin.fetch(`/customers?group=${group}`, get()));
  expect((byGroup.items as Row[]).map((row) => String(row.id))).toEqual([String(first.id)]);
  const bySales = await jsonOf(await admin.fetch(`/customers?salesperson=${salesUserId}`, get()));
  expect((bySales.items as Row[]).map((row) => String(row.id))).toEqual([String(first.id)]);

  // 默认按编码升序；分页 1 条时两页拼起来仍是升序。
  const all = await jsonOf(await admin.fetch('/customers?pageSize=100', get()));
  const codes = (all.items as Row[]).map((row) => String(row.code));
  expect(codes).toEqual([...codes].sort());
  const paged = await jsonOf(await admin.fetch('/customers?page=2&pageSize=1', get()));
  expect(paged).toMatchObject({ page: 2, pageSize: 1 });
  expect((paged.items as Row[])).toHaveLength(1);
  expect(String((paged.items as Row[])[0]?.code)).toBe(codes[1]);

  // 列表行：主要联系人（姓名、电话、职务）、销售员（标识 + 姓名）、分组、关联订单数。
  await admin.fetch(`/customers/${String(first.id)}/contacts`, writeWithKey({
    name: '甲公司联系人', phone: '000-0501', title: '采购经理', isPrimary: true,
  }));
  const row = (await jsonOf(await admin.fetch(`/customers?group=${group}`, get()))).items![0]!;
  expect(row.primaryContact).toEqual({ name: '甲公司联系人', phone: '000-0501', title: '采购经理' });
  expect(row.salesperson).toEqual({ userId: salesUserId, name: expect.any(String) });
  expect(row.group).toBe(group);
  expect(row.relatedOrderCount).toBe(0);
  expect(row.phone).toBeNull();
}, TIMEOUT);

test('R-096: relatedOrderCount 是销售订单数；options 只回三列', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const tag = unique('Q');
  const customer = await create(admin, { name: `关联订单${tag}` });
  const other = await create(admin, { name: `无关订单${tag}` });
  const itemId = await createItem(connection);
  for (const suffix of ['A', 'B']) {
    const response = await admin.fetch('/sales-orders', writeWithKey({
      customerId: customer.id,
      orderDate: '2026-11-28',
      remark: `关联订单${suffix}`,
      lines: [{ itemId, qty: 1, price: 10, taxRate: 13 }],
    }));
    expect(response.status, `建销售订单失败：${await response.clone().text()}`).toBe(201);
  }
  const list = await jsonOf(await admin.fetch(
    `/customers?q=${encodeURIComponent(tag)}`,
    get(),
  ));
  const rowOf = (id: string) => (list.items as Row[]).find((row) => String(row.id) === id);
  expect(rowOf(String(customer.id))?.relatedOrderCount).toBe(2);
  expect(rowOf(String(other.id))?.relatedOrderCount).toBe(0);

  const options = await jsonOf(await admin.fetch(`/customers/options?q=${tag}`, get()));
  const optionItems = options.items as Row[];
  expect(optionItems.map((row) => row.id).sort()).toEqual(
    [String(customer.id), String(other.id)].sort(),
  );
  for (const item of optionItems) {
    expect(Object.keys(item).sort()).toEqual(['code', 'id', 'name']);
  }
}, TIMEOUT);

test('R-096: relatedOrderCount 按 salesOrders.view 裁列：无权不查不回，有权才回', async ({
  app,
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const tag = unique('CNT');
  const customer = await create(admin, { name: `裁列客户${tag}` });
  const itemId = await createItem(connection);
  const order = await admin.fetch('/sales-orders', writeWithKey({
    customerId: customer.id,
    orderDate: '2026-11-28',
    remark: `裁列订单${tag}`,
    lines: [{ itemId, qty: 1, price: 10, taxRate: 13 }],
  }));
  expect(order.status, `建销售订单失败：${await order.clone().text()}`).toBe(201);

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

  const customerOnly = await makeRoleUser('cntno', [grantOf('customers')]);
  const withOrders = await makeRoleUser('cntyes', [
    grantOf('customers'),
    grantOf('salesOrders'),
  ]);
  const path = `/customers?q=${encodeURIComponent(tag)}&pageSize=100`;

  // 只有 customers.view：列表照常 200，但订单数这一列根本不存在（连查询都不做）。
  const denied = await customerOnly.fetch(path, get());
  expect(denied.status).toBe(200);
  const deniedBody = await denied.text();
  expect(deniedBody).not.toContain('relatedOrderCount');
  const deniedRows = (await jsonOf(await customerOnly.fetch(path, get()))).items as Row[];
  expect(deniedRows).toHaveLength(1);
  expect(Object.hasOwn(deniedRows[0]!, 'relatedOrderCount')).toBe(false);

  // 加上 salesOrders.view 才回这个键，值是该客户真实订单数。
  const allowed = await jsonOf(await withOrders.fetch(path, get()));
  expect((allowed.items as Row[])[0]?.relatedOrderCount).toBe(1);
}, TIMEOUT);

test('R-096: 各业务列表按 customerId 筛：销售订单、报价、出库、收入、开票', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const tag = unique('FLT');
  const customer = await create(admin, { name: `筛选客户${tag}` });
  const other = await create(admin, { name: `别家客户${tag}` });
  const itemId = await createItem(connection);
  const warehouse = await jsonOf(await admin.fetch('/warehouses', writeWithKey({
    code: unique('WH'), name: '筛选测试仓',
  })));

  const order = await jsonOf(await admin.fetch('/sales-orders', writeWithKey({
    customerId: customer.id,
    orderDate: '2026-11-28',
    remark: `筛选销售${tag}`,
    lines: [{ itemId, qty: 2, price: 10, taxRate: 13 }],
  })));
  const quote = await admin.fetch('/quotations', writeWithKey({
    customerId: customer.id,
    quoteDate: '2026-11-28',
    lines: [{ itemId, qty: 1, taxExcludedPrice: 10, taxRate: 13 }],
  }));
  expect(quote.status, `建报价失败：${await quote.clone().text()}`).toBe(201);
  const stockOut = await admin.fetch('/stock-docs', writeWithKey({
    docType: 'out', reason: 'sales_issue', partnerId: customer.id,
    lines: [{ itemId, warehouseId: warehouse.id, batchNo: unique('B'), qty: 1 }],
  }));
  expect(stockOut.status, `建出库单失败：${await stockOut.clone().text()}`).toBe(201);
  // 销售退货是入库单、对方却是客户：按 customerId 要能筛到，且列表行显示得出往来单位名称。
  const salesReturn = await admin.fetch('/stock-docs', writeWithKey({
    docType: 'in', reason: 'sales_return', partnerId: customer.id,
    lines: [{ itemId, warehouseId: warehouse.id, batchNo: unique('B'), qty: 1 }],
  }));
  expect(salesReturn.status, `建销售退货失败：${await salesReturn.clone().text()}`).toBe(201);
  const stockIn = await admin.fetch('/stock-docs', writeWithKey({
    docType: 'in', reason: 'purchase_receipt', partnerId: customer.id,
    lines: [{ itemId, warehouseId: warehouse.id, batchNo: unique('B'), qty: 1 }],
  }));
  // 客户当供应商用：采购入库带客户 id 会被「方向与单位相合」拒掉（422），
  // 正好证明筛选要按方向判断，不能只看 partnerId。
  expect(stockIn.status).toBe(422);

  const income = await admin.fetch('/income-records', writeWithKey({
    incomeDate: '2026-11-28', bindMode: 'none', amount: 8, customerId: customer.id, confirm: true,
  }));
  expect(income.status, `建收入失败：${await income.clone().text()}`).toBe(201);
  const invoice = await admin.fetch('/sale-invoice-records', writeWithKey({
    invoiceDate: '2026-11-28', bindMode: 'none', amount: 5, customerId: customer.id, confirm: true,
  }));
  expect(invoice.status, `建开票失败：${await invoice.clone().text()}`).toBe(201);

  const listed = async (path: string): Promise<Row[]> =>
    ((await jsonOf(await admin.fetch(path, get()))).items ?? []) as Row[];
  const idsOf = (rows: Row[]): string[] => rows.map((row) => String(row.id));

  expect(idsOf(await listed(`/sales-orders?customerId=${String(customer.id)}`))).toContain(
    String(order.id),
  );
  expect(idsOf(await listed(`/sales-orders?customerId=${String(other.id)}`))).not.toContain(
    String(order.id),
  );
  expect(idsOf(await listed(`/quotations?customerId=${String(customer.id)}`))).toContain(
    String((await jsonOf(quote)).id),
  );
  expect(idsOf(await listed(`/quotations?customerId=${String(other.id)}`))).toHaveLength(0);
  const outRows = await listed(`/stock-docs?customerId=${String(customer.id)}`);
  const outId = String((await jsonOf(stockOut)).id);
  const returnId = String((await jsonOf(salesReturn)).id);
  expect(idsOf(outRows)).toContain(outId);
  expect(idsOf(outRows)).toContain(returnId);
  const returnRow = outRows.find((row) => String(row.id) === returnId)!;
  expect(returnRow.reason).toBe('sales_return');
  expect(returnRow.partner).toMatchObject({ id: String(customer.id), name: customer.name });
  expect(await listed(`/stock-docs?customerId=${String(other.id)}`)).toHaveLength(0);
  // 普通入库按 customerId 筛不到（反向断言保留）。
  expect(await listed(`/stock-docs?supplierId=${String(customer.id)}`)).toHaveLength(0);
  expect(idsOf(await listed(`/income-records?customerId=${String(customer.id)}`))).toContain(
    String((await jsonOf(income)).id),
  );
  expect(await listed(`/income-records?customerId=${String(other.id)}`)).toHaveLength(0);
  expect(idsOf(await listed(`/sale-invoice-records?customerId=${String(customer.id)}`))).toContain(
    String((await jsonOf(invoice)).id),
  );
  expect(await listed(`/sale-invoice-records?customerId=${String(other.id)}`)).toHaveLength(0);
}, TIMEOUT);

test('R-096: 并发两次同名同税号建客户 → 一个 201 一个 409，不 500', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = uniqueName('并发');
  const taxId = unique('TAX');
  const responses = await Promise.all([
    admin.fetch('/customers', writeWithKey({ name, taxId })),
    admin.fetch('/customers', writeWithKey({ name, taxId })),
  ]);
  expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
  const denied = responses.find((response) => response.status === 409)!;
  expect((await jsonOf(denied)).error?.reason).toBe('CUSTOMER_ENTITY_CONFLICT');
}, TIMEOUT);

test('R-096: 实体写入的非唯一数据库错误原样失败，不被当成 409', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const knex = await connection.client<Knex>();
  const marker = `R096-inject-${unique('F')}`;
  // 造一个只针对这个名称的数据库错误：不是唯一约束，捕获放宽成所有错误时会被误报 409。
  // 触发器体是美元引用的字符串，参数占位符落不进去；marker 由本测试生成（只有字母数字与连字符），直接内联。
  const markerLiteral = `'${marker.replaceAll("'", "''")}'`;
  await knex.raw(`
    CREATE OR REPLACE FUNCTION r096_reject_entity() RETURNS trigger AS $$
    BEGIN
      IF NEW.name = ${markerLiteral} THEN
        RAISE EXCEPTION 'injected non-unique failure' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END; $$ LANGUAGE plpgsql;
  `);
  await knex.raw('DROP TRIGGER IF EXISTS r096_reject_entity_trigger ON business_entities');
  await knex.raw(`
    CREATE TRIGGER r096_reject_entity_trigger BEFORE INSERT ON business_entities
    FOR EACH ROW EXECUTE FUNCTION r096_reject_entity();
  `);
  try {
    const response = await admin.fetch('/customers', writeWithKey({
      name: marker,
      taxId: unique('TAX'),
    }));
    expect(response.status, `注入的非唯一错误应原样失败：${await response.clone().text()}`)
      .toBe(500);
    const body = await jsonOf(response);
    expect(body.error?.reason).not.toBe('CUSTOMER_ENTITY_CONFLICT');
  } finally {
    await knex.raw('DROP TRIGGER IF EXISTS r096_reject_entity_trigger ON business_entities');
    await knex.raw('DROP FUNCTION IF EXISTS r096_reject_entity()');
  }
}, TIMEOUT);

test('R-096 第五片之二: 同侧详情回 alsoSupplier 布尔；双档案 true、单档案 false、无供应商读权限也拿得到', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = uniqueName('双档案');
  const taxId = unique('TAX');
  const customer = await create(admin, { name, taxId });
  await createSupplier(admin, { name, taxId });
  const solo = await create(admin, {
    name: uniqueName('单客户'),
    taxId: unique('TAX'),
  });
  // 只有 customers.view 的会话：另一侧端点直接 403，详情却仍能拿到同侧布尔标志。
  const reader = await createRoleSession(admin, testApp, 'r096s5also', [
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'view' }] },
  ]);
  expect((await reader.session.fetch('/suppliers/options', get())).status).toBe(403);

  const both = await jsonOf(await reader.session.fetch(`/customers/${String(customer.id)}`, get()));
  expect(both.alsoSupplier).toBe(true);
  const single = await jsonOf(await reader.session.fetch(`/customers/${String(solo.id)}`, get()));
  expect(single.alsoSupplier).toBe(false);

  // 只回布尔：另一侧档案的字段一个都不带过来。
  const body = JSON.stringify(both);
  expect(body).not.toContain('payeeAccount');
  expect(body).not.toContain('buyerUserId');
  expect(body).not.toContain('linkedEntityIsSupplier');
}, TIMEOUT);

test('R-096 复核修复: 同一 entityId 并发建客户 → 恰好一条档案，其余 409，不 500', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const supplier = await createSupplier(admin, {
    name: uniqueName('并发实体客'),
    taxId: unique('TAX'),
  });
  const entityId = String((supplier.entity as Row).id);
  const responses = await Promise.all(
    Array.from({ length: 4 }, () => admin.fetch('/customers', writeWithKey({ entityId }))),
  );
  expect(responses.map((response) => response.status).sort()).toEqual([201, 409, 409, 409]);
  for (const response of responses.filter((entry) => entry.status === 409)) {
    expect((await jsonOf(response)).error?.reason).toBe('CUSTOMER_ENTITY_CONFLICT');
  }
  expect(await raw(connection, 'customers', { entityId })).toHaveLength(1);
}, TIMEOUT);


test('复刻补齐第 1 条：客户与联系人新字段建改回显一致；停用字典码被拒；options 仍是三列', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  for (const [type, code] of [
    ['trade_type', 'DOMESTIC'],
    ['customer_source', 'REFERRAL'],
    ['customer_level', 'KEY_ACCOUNT'],
    ['company_scale', 'SMALL'],
    ['customer_tag', 'WHOLESALE'],
    ['follow_up_status', 'DEAL'],
    ['social_media_type', 'IM'],
    ['decision_role', 'DECIDER'],
  ] as const) {
    await createDictEntry(connection, type, code);
  }

  const name = uniqueName('复刻客户');
  const created = await create(admin, {
    name,
    tradeType: 'DOMESTIC',
    alias: '别名甲',
    website: 'https://example.test',
    sourceCode: 'REFERRAL',
    levelCode: 'KEY_ACCOUNT',
    sizeCode: 'SMALL',
    tagCodes: ['WHOLESALE'],
    legalPerson: '虚构法人',
    followUpStatusCode: 'DEAL',
    customFields: [{ name: '购买频次', value: '每周' }],
  });
  expect(created).toMatchObject({
    tradeType: 'DOMESTIC',
    alias: '别名甲',
    website: 'https://example.test',
    sourceCode: 'REFERRAL',
    levelCode: 'KEY_ACCOUNT',
    sizeCode: 'SMALL',
    tagCodes: ['WHOLESALE'],
    legalPerson: '虚构法人',
    followUpStatusCode: 'DEAL',
    customFields: [{ name: '购买频次', value: '每周' }],
    lastContactAt: null,
  });

  const contact = await jsonOf(await admin.fetch(`/customers/${String(created.id)}/contacts`,
    writeWithKey({
      name: '虚构联系人',
      socialMediaType: 'IM',
      socialAccount: 'fake-account',
      department: '虚构部门',
      decisionRole: 'DECIDER',
    })));
  expect(contact).toMatchObject({
    socialMediaType: 'IM',
    socialAccount: 'fake-account',
    department: '虚构部门',
    decisionRole: 'DECIDER',
  });

  const detail = await jsonOf(await admin.fetch(`/customers/${String(created.id)}`, get()));
  expect(detail.contacts[0]).toMatchObject({
    socialMediaType: 'IM',
    decisionRole: 'DECIDER',
  });
  expect(keysOf(detail)).not.toContain('createdById');

  const updated = await jsonOf(await admin.fetch(`/customers/${String(created.id)}`,
    patch({ tradeType: 'DOMESTIC', alias: null, customFields: [] })));
  expect(updated).toMatchObject({ alias: null, customFields: [] });

  // 停用字典码与超过 10 组的自定义字段都被拒，库里不留半截写入。
  await createDictEntry(connection, 'trade_type', 'CLOSED', 'inactive');
  const inactive = await admin.fetch('/customers', writeWithKey({
    name: uniqueName('停用码'), tradeType: 'CLOSED',
  }));
  expect(inactive.status).toBe(422);
  // 10 组可存（设计验收 5）；11 组按契约回专用规则码，不是通用 400。
  const ten = Array.from({ length: 10 }, (_, index) => ({ name: `字段${index}`, value: '值' }));
  const storedTen = await admin.fetch(`/customers/${String(created.id)}`, patch({
    customFields: ten,
  }));
  expect(storedTen.status).toBe(200);
  expect((await jsonOf(storedTen)).customFields).toHaveLength(10);
  const tooMany = await admin.fetch(`/customers/${String(created.id)}`, patch({
    customFields: Array.from({ length: 11 }, (_, index) => ({
      name: `字段${index}`, value: '值',
    })),
  }));
  expect(tooMany.status).toBe(422);
  expect((await jsonOf(tooMany)).error?.reason).toBe('CUSTOMER_CUSTOM_FIELDS_TOO_MANY');

  const options = await jsonOf(await admin.fetch('/customers/options?page=1&pageSize=20', get()));
  expect(Object.keys(options.items[0]).sort()).toEqual(['code', 'id', 'name']);
}, TIMEOUT);

test('复刻补齐第 4 条：客户附件复用 docFiles，建/改整组绑定，详情回四列', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const upload = async (name: string): Promise<Row> => {
    const form = new FormData();
    form.append('file', new File(
      [Buffer.from('%PDF-1.4\n客户附件内容')], name, { type: 'application/pdf' },
    ));
    const response = await admin.fetch('/doc-files', {
      method: 'POST', headers: { origin: ORIGIN }, body: form,
    });
    expect(response.status).toBe(201);
    return await jsonOf(response);
  };
  const fileA = await upload('客户附件一.pdf');
  const fileB = await upload('客户附件二.pdf');

  const created = await create(admin, {
    name: uniqueName('附件客户'), fileIds: [String(fileA.id)],
  });
  expect(created.files).toEqual([{
    id: fileA.id, name: '客户附件一.pdf', contentType: 'application/pdf',
    size: Number(fileA.size), category: null,
  }]);
  // 内容按 customers.view 放行（管理员全通）。
  expect((await admin.fetch(`/doc-files/${String(fileA.id)}/content`, get())).status).toBe(200);

  // PATCH 不带 fileIds：保留原组；带整组：替换；空数组：清空。
  const kept = await jsonOf(await admin.fetch(
    `/customers/${String(created.id)}`, patch({ note: '只改备注' }),
  ));
  expect((kept.files as Row[]).map((file) => file.id)).toEqual([String(fileA.id)]);
  const replaced = await jsonOf(await admin.fetch(
    `/customers/${String(created.id)}`, patch({ fileIds: [String(fileB.id)] }),
  ));
  expect((replaced.files as Row[]).map((file) => file.id)).toEqual([String(fileB.id)]);
  const cleared = await jsonOf(await admin.fetch(
    `/customers/${String(created.id)}`, patch({ fileIds: [] }),
  ));
  expect(cleared.files).toEqual([]);

  // 先挂回一组，再验证超限失败时这一组原样保留。
  await admin.fetch(`/customers/${String(created.id)}`, patch({ fileIds: [String(fileB.id)] }));
  // 超过 10 个：用 11 个本人上传的有效文件，确认是长度护栏在拦，且原组不被改动。
  const extras: string[] = [];
  for (let index = 0; index < 11; index += 1) {
    const extra = await upload(`批量附件 ${index + 1}.pdf`);
    extras.push(String(extra.id));
  }
  const tooMany = await admin.fetch(`/customers/${String(created.id)}`, patch({
    fileIds: extras,
  }));
  expect(tooMany.status).toBe(422);
  expect((await jsonOf(tooMany)).error?.reason).toBe('CUSTOMER_FILE_INVALID');
  const afterTooMany = await jsonOf(await admin.fetch(
    `/customers/${String(created.id)}`, get(),
  ));
  expect((afterTooMany.files as Row[]).map((file) => file.id)).toEqual([String(fileB.id)]);
}, TIMEOUT);

test('复刻补齐第 2 条：来源 / 级别 / 跟进状态 / 联系日期按参数过滤，回包带字典名称与 lastContactAt', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  // 每个码只在本测试里出现，避免同一 schema 里其它用例造的数据干扰筛选断言。
  const sourceA = unique('SRC');
  const sourceB = unique('SRC');
  const levelA = unique('LVL');
  const followUpA = unique('FUP');
  for (const [type, code] of [
    ['customer_source', sourceA],
    ['customer_source', sourceB],
    ['customer_level', levelA],
    ['follow_up_status', followUpA],
  ] as const) {
    await createDictEntry(connection, type, code);
  }

  const customerA = await create(admin, {
    name: uniqueName('筛选用客户甲'),
    sourceCode: sourceA,
    levelCode: levelA,
    followUpStatusCode: followUpA,
  });
  const customerB = await create(admin, {
    name: uniqueName('筛选用客户乙'),
    sourceCode: sourceB,
  });
  const customerC = await create(admin, { name: uniqueName('筛选用客户丙') });

  const knex = await connection.client<Knex>();
  await knex('customers').where({ id: customerA.id })
    .update({ last_contact_at: '2026-12-01T10:00:00.000Z' });
  await knex('customers').where({ id: customerB.id })
    .update({ last_contact_at: '2026-11-20T10:00:00.000Z' });
  // 历史值在字典里查不到时回码，不把行丢掉。
  await knex('customers').where({ id: customerC.id })
    .update({ source_code: 'GHOST_CODE' });
  await knex('customers').where({ id: customerA.id })
    .update({ next_contact_date: '2026-12-05T10:00:00.000Z' });
  await knex('customers').where({ id: customerB.id })
    .update({ next_contact_date: '2026-11-25T10:00:00.000Z' });

  const list = async (query: string): Promise<Row[]> =>
    (await jsonOf(await admin.fetch(`/customers?${query}&pageSize=100`, get()))).items as Row[];

  const bySource = await list(`sourceCode=${sourceA}`);
  expect(bySource.map((one) => one.id)).toEqual([customerA.id]);
  expect(bySource[0]).toMatchObject({
    source: `测试${sourceA}`,
    level: `测试${levelA}`,
    followUpStatus: `测试${followUpA}`,
    lastContactAt: '2026-12-01T10:00:00.000Z',
  });

  expect((await list(`levelCode=${levelA}`)).map((one) => one.id)).toEqual([customerA.id]);
  expect((await list(`followUpStatusCode=${followUpA}`)).map((one) => one.id))
    .toEqual([customerA.id]);
  // 两个条件同时生效：来源与级别都命中才回。
  expect((await list(`sourceCode=${sourceA}&levelCode=${levelA}`)).map((one) => one.id))
    .toEqual([customerA.id]);

  // 联系日期含端点：只给日期时当天 00:00 之后的行也要在。
  expect((await list('contactFrom=2026-12-01&contactTo=2026-12-01')).map((one) => one.id))
    .toEqual([customerA.id]);
  expect((await list('contactFrom=2026-11-01&contactTo=2026-11-30')).map((one) => one.id))
    .toEqual([customerB.id]);
  // 下次联系日期筛选同样含端点。
  expect((await list('nextContactFrom=2026-12-05&nextContactTo=2026-12-05')).map((one) => one.id))
    .toEqual([customerA.id]);
  expect((await list('nextContactTo=2026-11-30')).map((one) => one.id))
    .toEqual([customerB.id]);

  // 日界按 Asia/Shanghai 自然日：上海 12-01 00:30（UTC 11-30 16:30）属于 12-01。
  const customerD = await create(admin, { name: uniqueName('跨日客户丁') });
  const customerE = await create(admin, { name: uniqueName('跨日客户戊') });
  const customerF = await create(admin, { name: uniqueName('跨日客户己') });
  await knex('customers').where({ id: customerD.id })
    .update({ last_contact_at: '2026-11-30T16:30:00.000Z' });
  await knex('customers').where({ id: customerE.id })
    .update({ next_contact_date: '2026-12-07T15:30:00.000Z' });
  await knex('customers').where({ id: customerF.id })
    .update({ next_contact_date: '2026-12-07T16:30:00.000Z' });
  const boundaryContact = await list('contactFrom=2026-12-01&contactTo=2026-12-01');
  expect(boundaryContact.map((one) => one.id)).toContain(customerD.id);
  // 上海 12-07 23:30 在 12-07 里；上海 12-08 00:30 不在。
  expect((await list('nextContactFrom=2026-12-07&nextContactTo=2026-12-07'))
    .map((one) => one.id)).toEqual([customerE.id]);
  expect((await list('nextContactFrom=2026-12-08&nextContactTo=2026-12-08'))
    .map((one) => one.id)).toEqual([customerF.id]);

  const ghost = await list('sourceCode=GHOST_CODE');
  expect(ghost.map((one) => one.id)).toEqual([customerC.id]);
  expect(ghost[0]?.source).toBe('GHOST_CODE');
  expect(ghost[0]?.lastContactAt).toBeNull();
  expect(ghost[0]?.level).toBeNull();
}, TIMEOUT);

test('RS-CUS-022：详情回新建人只有标识与姓名，公司网址与法人按原值回读', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const created = await create(admin, {
    name: uniqueName('新建人'),
    website: 'https://example.test',
    legalPerson: '虚构法人',
  });
  const id = String(created.id);
  const detail = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  expect(detail.website).toBe('https://example.test');
  expect(detail.legalPerson).toBe('虚构法人');
  expect(detail.createdBy).not.toBeNull();
  // 只回两列：没有邮箱、手机号、工号这类人员信息。
  expect(Object.keys(detail.createdBy as Row).sort()).toEqual(['name', 'userId']);
  const stored = await raw(connection, 'customers', { id });
  expect(String(stored[0]?.createdById)).toBe(String((detail.createdBy as Row).userId));
  // 审计列本身不出现在回包里。
  expect(keysOf(detail)).not.toContain('createdById');
}, TIMEOUT);

test('RS-CUS-009：不填两列时都是 null；非布尔值被拒且不落库', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const created = await create(admin, { name: uniqueName('未设标记') });
  const id = String(created.id);
  const detail = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  expect(detail).toMatchObject({ hiddenFromMall: null, isRecommended: null });
  expect((await raw(connection, 'customers', { id }))[0]).toMatchObject({
    hiddenFromMall: null,
    isRecommended: null,
  });
  // 只有布尔或 null 能写；字符串值按 422 拒，库里保持原状。
  const rejected = await admin.fetch(`/customers/${id}`, patch({
    hiddenFromMall: 'yes',
  }));
  expect(rejected.status).toBe(400);
  expect((await raw(connection, 'customers', { id }))[0]).toMatchObject({
    hiddenFromMall: null,
    isRecommended: null,
  });
}, TIMEOUT);

test('RS-CUS-030：添加联系人沿用 customers.update；只有读授权时直接调仍是 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await create(admin, { name: uniqueName('联系人入口') });
  const id = String(customer.id);

  const reader = await createRoleSession(admin, testApp, 'cuscontactr', [
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'view' }] },
  ]);
  const denied = await reader.session.fetch(
    `/customers/${id}/contacts`,
    writeWithKey({ name: '越界联系人' }),
  );
  expect(denied.status).toBe(403);
  expect(await raw(connection, 'contacts', { ownerType: 'customer', ownerId: id })).toHaveLength(0);

  const editor = await createRoleSession(admin, testApp, 'cuscontacte', [
    {
      resource: { type: 'composite', id: 'customers' },
      actions: [{ action: 'view' }, { action: 'update' }],
    },
  ]);
  const added = await editor.session.fetch(
    `/customers/${id}/contacts`,
    writeWithKey({ name: '新增联系人', title: 'Buyer', isPrimary: true }),
  );
  expect(added.status).toBe(201);
  expect(await jsonOf(added)).toMatchObject({ name: '新增联系人', isPrimary: true });
  expect(await raw(connection, 'contacts', { ownerType: 'customer', ownerId: id })).toHaveLength(1);

  const detail = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  expect((detail.contacts as Row[]).map((row) => row.name)).toEqual(['新增联系人']);
}, TIMEOUT);

test('RS-CUS-009: 客户隐藏与推荐标记可写可回，列表、详情与库里一致', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const created = await create(admin, {
    name: uniqueName('展示标记客户'),
    hiddenFromMall: true,
    isRecommended: false,
  });
  const id = String(created.id);
  expect(created).toMatchObject({ hiddenFromMall: true, isRecommended: false });
  expect((await raw(connection, 'customers', { id }))[0]).toMatchObject({
    hiddenFromMall: true,
    isRecommended: false,
  });

  const patched = await jsonOf(
    await admin.fetch(`/customers/${id}`, patch({
      hiddenFromMall: false,
      isRecommended: true,
    })),
  );
  expect(patched).toMatchObject({ hiddenFromMall: false, isRecommended: true });
  expect((await raw(connection, 'customers', { id }))[0]).toMatchObject({
    hiddenFromMall: false,
    isRecommended: true,
  });
  const detail = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  expect(detail).toMatchObject({ hiddenFromMall: false, isRecommended: true });
  const list = await jsonOf(await admin.fetch('/customers?page=1&pageSize=100', get()));
  expect(
    (list.items as Row[]).find((row) => row.id === id),
  ).toMatchObject({ hiddenFromMall: false, isRecommended: true });
}, TIMEOUT);

test('RS-CUS-013：绑定账号可建、可改、可回读，只是历史记录的纯文本', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const created = await create(admin, {
    name: uniqueName('绑定账号客户'),
    legacyAccount: 'BZ-CUS-9911',
  });
  const id = String(created.id);
  expect(created).toMatchObject({ legacyAccount: 'BZ-CUS-9911' });
  expect((await raw(connection, 'customers', { id }))[0]).toMatchObject({
    legacyAccount: 'BZ-CUS-9911',
  });

  const patched = await jsonOf(
    await admin.fetch(`/customers/${id}`, patch({ legacyAccount: 'BZ-CUS-0022' })),
  );
  expect(patched).toMatchObject({ legacyAccount: 'BZ-CUS-0022' });
  const detail = await jsonOf(await admin.fetch(`/customers/${id}`, get()));
  expect(detail).toMatchObject({ legacyAccount: 'BZ-CUS-0022' });

  // 清空传 null；这个字段没有格式校验、也没有对外系统的联动。
  const cleared = await jsonOf(
    await admin.fetch(`/customers/${id}`, patch({ legacyAccount: null })),
  );
  expect(cleared).toMatchObject({ legacyAccount: null });
  expect((await raw(connection, 'customers', { id }))[0]).toMatchObject({
    legacyAccount: null,
  });
}, TIMEOUT);
