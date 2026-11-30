// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import type { TestApp } from '@nocobase/app-testing/server';
import { expect } from 'vitest';

import {
  createEmployee,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-096 第二片：两组新写端点的操作记录。
 *
 * 每个写端点在同一事务里恰好多一行；docType 用 customers / suppliers，动作码只用动词。
 * 敏感字段（联系方式、税号、收款三列、销售员 / 采购员）只记「改过」，不存值。
 * 读取侧按各自的 view 授权：销售读得到客户记录、读不到供应商的，反过来也一样。
 */
const it = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Conn = TestApp['connection'];
const TIMEOUT = 30_000;
const ORIGIN = 'http://localhost';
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

async function logsOf(
  connection: Conn,
  docId: string,
  action: string,
): Promise<Row[]> {
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.filter((row) => row.docId === docId && row.action === action) as Row[];
}

/** 库里 changeSummary 是 JSON 文本；先解析再按字段找。 */
const summaryOf = (row: Row): { changed: Row[] } => {
  const raw = row.changeSummary;
  if (typeof raw === 'string') return JSON.parse(raw) as { changed: Row[] };
  return (raw ?? { changed: [] }) as { changed: Row[] };
};
const changedOf = (row: Row): Row[] => summaryOf(row).changed ?? [];
const entryOf = (row: Row, field: string): Row | undefined =>
  changedOf(row).find((entry) => entry.field === field);

async function exactlyOneLog(
  connection: Conn,
  docId: string,
  docType: string,
  action: string,
): Promise<Row> {
  const rows = await logsOf(connection, docId, action);
  expect(rows, `${docType} / ${action} 应恰有一行`).toHaveLength(1);
  expect(String(rows[0]!.docType), `${docType} 的 docType`).toBe(docType);
  return rows[0]!;
}

it('R-096: 客户六个写端点逐条留痕；敏感字段只记改过', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const phone = '000-0611';
  const email = `secret${unique('x')}@example.test`;
  const taxId = unique('TAX-SECRET');
  const username = unique('salesop');
  const createdUser = await admin.fetch('/users', writeWithKey({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'R096-oplog-123!',
    roleScopes: { app: ['staff'] },
  }));
  expect(createdUser.status).toBe(201);
  const salespersonUserId = String(((await jsonOf(createdUser)).data as Row).id);
  await createEmployee(connection, salespersonUserId);

  const create = await admin.fetch('/customers', writeWithKey({
    name: '操作记录客户', phone, email, taxId, salespersonUserId, note: '建单备注',
  }));
  expect(create.status, `建客户失败：${await create.clone().text()}`).toBe(201);
  const customer = await jsonOf(create);
  const id = String(customer.id);

  const createLog = await exactlyOneLog(connection, id, 'customers', 'create');
  expect(entryOf(createLog, 'name')).toMatchObject({ field: 'name', after: '操作记录客户' });
  expect(entryOf(createLog, 'note')).toMatchObject({ field: 'note', after: '建单备注' });
  for (const field of ['phone', 'email', 'taxId', 'salespersonUserId']) {
    expect(entryOf(createLog, field), `${field} 只记改过`).toEqual({ field, changed: true });
  }

  const renamed = '操作记录客户改名';
  const updated = await admin.fetch(`/customers/${id}`, patch({
    name: renamed, phone: '000-0612', taxId: unique('TAX-SECRET2'), note: '改单备注',
  }));
  expect(updated.status, `改客户失败：${await updated.clone().text()}`).toBe(200);
  const updateLog = await exactlyOneLog(connection, id, 'customers', 'update');
  expect(entryOf(updateLog, 'name')?.after).toBe(renamed);
  expect(entryOf(updateLog, 'note')?.after).toBe('改单备注');
  for (const field of ['phone', 'taxId']) {
    expect(entryOf(updateLog, field), `${field} 只记改过`).toEqual({ field, changed: true });
  }
  const updateText = JSON.stringify(updateLog.changeSummary);
  for (const secret of ['000-0612', taxId]) {
    expect(updateText, '操作记录不存敏感值').not.toContain(secret);
  }

  const contact = await jsonOf(await admin.fetch(`/customers/${id}/contacts`, writeWithKey({
    name: '联系人甲', title: '经理', phone: '000-0613', email: 'contact-secret@example.test',
  })));
  const addContact = await exactlyOneLog(connection, id, 'customers', 'add_contact');
  expect(entryOf(addContact, 'title')?.after).toBe('经理');
  for (const field of ['name', 'phone', 'email']) {
    expect(entryOf(addContact, field), `${field} 只记改过`).toEqual({ field, changed: true });
  }
  expect(JSON.stringify(addContact.changeSummary)).not.toContain('contact-secret@example.test');

  const contactPatched = await admin.fetch(
    `/customers/${id}/contacts/${String(contact.id)}`,
    patch({ title: '总监', phone: '000-0614' }),
  );
  expect(contactPatched.status).toBe(200);
  const updateContact = await exactlyOneLog(connection, id, 'customers', 'update_contact');
  expect(entryOf(updateContact, 'title')?.after).toBe('总监');
  expect(entryOf(updateContact, 'phone')).toEqual({ field: 'phone', changed: true });

  const address = await jsonOf(await admin.fetch(`/customers/${id}/addresses`, writeWithKey({
    address: '保密交货地址', isDefault: true,
  })));
  const addAddress = await exactlyOneLog(connection, id, 'customers', 'add_address');
  expect(entryOf(addAddress, 'isDefault')?.after).toBe(true);
  expect(entryOf(addAddress, 'address')).toEqual({ field: 'address', changed: true });
  expect(JSON.stringify(addAddress.changeSummary)).not.toContain('保密交货地址');

  const addressPatched = await admin.fetch(
    `/customers/${id}/addresses/${String(address.id)}`,
    patch({ address: '保密交货地址改', status: 'inactive' }),
  );
  expect(addressPatched.status).toBe(200);
  const updateAddress = await exactlyOneLog(connection, id, 'customers', 'update_address');
  expect(entryOf(updateAddress, 'status')?.after).toBe('inactive');
  expect(entryOf(updateAddress, 'address')).toEqual({ field: 'address', changed: true });
  expect(JSON.stringify(updateAddress.changeSummary)).not.toContain('保密交货地址改');
}, TIMEOUT);

it('R-096: 供应商四个写端点逐条留痕；停用是 update 的一个字段、不要求原因', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const create = await admin.fetch('/suppliers', writeWithKey({
    name: '操作记录供应商',
    payeeAccountNo: '000-9-0001',
    payeeBankName: '保密银行',
  }));
  expect(create.status, `建供应商失败：${await create.clone().text()}`).toBe(201);
  const supplier = await jsonOf(create);
  const id = String(supplier.id);

  const createLog = await exactlyOneLog(connection, id, 'suppliers', 'create');
  expect(entryOf(createLog, 'name')?.after).toBe('操作记录供应商');
  for (const field of ['payeeAccountNo', 'payeeBankName']) {
    expect(entryOf(createLog, field), `${field} 只记改过`).toEqual({ field, changed: true });
  }
  expect(JSON.stringify(createLog.changeSummary)).not.toContain('000-9-0001');
  expect(JSON.stringify(createLog.changeSummary)).not.toContain('保密银行');

  // 停用不另开端点、不要求原因：PATCH status，动作码仍是 update，status 记值。
  const off = await admin.fetch(`/suppliers/${id}`, patch({ status: 'inactive' }));
  expect(off.status, `停用失败：${await off.clone().text()}`).toBe(200);
  const offLog = await exactlyOneLog(connection, id, 'suppliers', 'update');
  expect(entryOf(offLog, 'status')?.after).toBe('inactive');

  const contact = await jsonOf(await admin.fetch(`/suppliers/${id}/contacts`, writeWithKey({
    name: '供应商联系人', title: '采购', phone: '000-0621', email: 'sup-secret@example.test',
  })));
  const addContact = await exactlyOneLog(connection, id, 'suppliers', 'add_contact');
  expect(entryOf(addContact, 'title')?.after).toBe('采购');
  expect(entryOf(addContact, 'phone')).toEqual({ field: 'phone', changed: true });

  const patched = await admin.fetch(
    `/suppliers/${id}/contacts/${String(contact.id)}`,
    patch({ title: '采购经理', email: 'sup-secret2@example.test' }),
  );
  expect(patched.status).toBe(200);
  const updateContact = await exactlyOneLog(connection, id, 'suppliers', 'update_contact');
  expect(entryOf(updateContact, 'title')?.after).toBe('采购经理');
  expect(entryOf(updateContact, 'email')).toEqual({ field: 'email', changed: true });
  expect(JSON.stringify(updateContact.changeSummary)).not.toContain('sup-secret2@example.test');
}, TIMEOUT);

it('R-096: 操作记录读取侧按 view 授权；客户记录销售可读、供应商记录采购可读', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = '记录读取客户';
  const customer = await jsonOf(await admin.fetch('/customers', writeWithKey({ name })));
  const supplier = await jsonOf(await admin.fetch('/suppliers', writeWithKey({
    name: '记录读取供应商',
  })));
  const customerId = String(customer.id);
  const supplierId = String(supplier.id);
  await admin.fetch(`/customers/${customerId}`, patch({ note: '读取侧测试' }));

  const { session: sales } = await makeRoleUser(admin, testApp, 'r096opls', [
    { resource: { type: 'composite', id: 'customers' }, actions: [{ action: 'view' }] },
  ]);
  const { session: purchase } = await makeRoleUser(admin, testApp, 'r096oplp', [
    { resource: { type: 'composite', id: 'suppliers' }, actions: [{ action: 'view' }] },
  ]);
  const { session: outsider } = await makeRoleUser(admin, testApp, 'r096oplo', []);

  const own = await sales.fetch(`/operation-logs/doc/customers/${customerId}`, get());
  expect(own.status, `销售读客户记录：${await own.clone().text()}`).toBe(200);
  const ownBody = await jsonOf(own);
  expect((ownBody.items as Row[]).length).toBeGreaterThanOrEqual(2);

  const foreign = await sales.fetch(`/operation-logs/doc/suppliers/${supplierId}`, get());
  expect(foreign.status, '销售读不到供应商记录').toBe(403);
  const foreignText = JSON.stringify(await jsonOf(foreign));
  expect(foreignText).not.toContain('记录读取供应商');
  expect(foreignText).not.toContain('changeSummary');

  const purchaseOwn = await purchase.fetch(`/operation-logs/doc/suppliers/${supplierId}`, get());
  expect(purchaseOwn.status, '采购读供应商记录').toBe(200);

  const denied = await outsider.fetch(`/operation-logs/doc/customers/${customerId}`, get());
  expect(denied.status).toBe(403);
  const deniedText = JSON.stringify(await jsonOf(denied));
  expect(deniedText).not.toContain(name);
  expect(deniedText).not.toContain('changeSummary');
}, TIMEOUT);
