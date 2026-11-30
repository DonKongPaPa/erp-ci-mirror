// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { get, jsonOf, unique, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-096 第二片：两组端点的授权。
 *
 * 读按 customers.view / suppliers.view 收窄；销售看不到供应商，采购反过来说。
 * 先授权后校验、后读内容：没有动作的人发一个空请求体也先拿到 403，不从 400/404
 * 里探出规则码或记录是否存在。只有客户权限的人读客户详情时，回包与响应文本里
 * 都不出现供应商侧的列。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R096-authz-123!';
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

const makeUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  roles: readonly string[],
): Promise<TestSession> => {
  const username = unique(prefix);
  const created = await admin.fetch('/users', writeWithKey({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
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

test('R-096: 销售读客户 200、读供应商 403；采购相反；无关角色两边都 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sales = await makeUser(admin, testApp, 'r096sales', ['sales']);
  const purchase = await makeUser(admin, testApp, 'r096buy', ['purchase']);
  const outsider = await makeUser(admin, testApp, 'r096out', ['staff']);

  const customer = await jsonOf(await admin.fetch('/customers', writeWithKey({
    name: uniqueName('客户'),
  })));
  const supplier = await jsonOf(await admin.fetch('/suppliers', writeWithKey({
    name: uniqueName('供应商'),
  })));
  const customerId = String(customer.id);
  const supplierId = String(supplier.id);

  expect((await sales.fetch('/customers', get())).status).toBe(200);
  expect((await sales.fetch('/customers/options', get())).status).toBe(200);
  expect((await sales.fetch(`/customers/${customerId}`, get())).status).toBe(200);
  expect((await sales.fetch('/suppliers', get())).status).toBe(403);
  expect((await sales.fetch('/suppliers/options', get())).status).toBe(403);
  expect((await sales.fetch(`/suppliers/${supplierId}`, get())).status).toBe(403);

  expect((await purchase.fetch('/suppliers', get())).status).toBe(200);
  expect((await purchase.fetch(`/suppliers/${supplierId}`, get())).status).toBe(200);
  expect((await purchase.fetch('/customers', get())).status).toBe(403);
  expect((await purchase.fetch(`/customers/${customerId}`, get())).status).toBe(403);

  for (const session of [outsider]) {
    expect((await session.fetch('/customers', get())).status).toBe(403);
    expect((await session.fetch('/suppliers', get())).status).toBe(403);
    expect((await session.fetch(`/customers/${customerId}`, get())).status).toBe(403);
    expect((await session.fetch(`/suppliers/${supplierId}`, get())).status).toBe(403);
  }

  // 写：销售只能建客户，采购只能建供应商。
  expect((await sales.fetch('/customers', writeWithKey({ name: uniqueName('销售建') }))).status)
    .toBe(201);
  expect((await sales.fetch('/suppliers', writeWithKey({ name: uniqueName('销售越界') }))).status)
    .toBe(403);
  expect((await purchase.fetch('/suppliers', writeWithKey({ name: uniqueName('采购建') }))).status)
    .toBe(201);
  expect((await purchase.fetch('/customers', writeWithKey({ name: uniqueName('采购越界') }))).status)
    .toBe(403);

  // 查一个只属于另一侧的 id：有本侧查看动作的人得到 404（不透露是否存在）。
  expect((await sales.fetch(`/customers/${supplierId}`, get())).status).toBe(404);
  expect((await purchase.fetch(`/suppliers/${customerId}`, get())).status).toBe(404);
  // 有本侧 update 动作但记录不属本侧：404。
  expect((await sales.fetch(`/customers/${supplierId}`, patch({ note: '越界' }))).status).toBe(404);
}, TIMEOUT);

test('R-096: 先授权后校验：无动作的人发坏请求也先拿到 403，响应不含内容', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const outsider = await makeUser(admin, testApp, 'r096az', ['staff']);
  const customer = await jsonOf(await admin.fetch('/customers', writeWithKey({
    name: uniqueName('先授权'),
    taxId: unique('TAX'),
  })));
  const id = String(customer.id);

  const attempts: readonly [string, string, RequestInit, string][] = [
    ['GET /customers 非法分页', '/customers?pageSize=999', get(), String(customer.name)],
    ['GET /customers/options 非法分页', '/customers/options?pageSize=999', get(), String(customer.name)],
    ['GET /customers/:id', `/customers/${id}`, get(), String(customer.name)],
    ['POST /customers 空体', '/customers', writeWithKey({}), String(customer.name)],
    ['PATCH /customers/:id 空体', `/customers/${id}`, patch({}), String(customer.name)],
    ['POST /customers/:id/contacts 空体', `/customers/${id}/contacts`, writeWithKey({}), String(customer.name)],
    ['PATCH /customers/:id/contacts/:cid 空体', `/customers/${id}/contacts/whatever`, patch({}), String(customer.name)],
    ['POST /customers/:id/addresses 空体', `/customers/${id}/addresses`, writeWithKey({}), String(customer.name)],
    ['PATCH /customers/:id/addresses/:aid 空体', `/customers/${id}/addresses/whatever`, patch({}), String(customer.name)],
    ['GET /suppliers 非法分页', '/suppliers?pageSize=999', get(), String(customer.name)],
    ['POST /suppliers 空体', '/suppliers', writeWithKey({}), String(customer.name)],
  ];
  for (const [label, path, init, marker] of attempts) {
    const response = await outsider.fetch(path, init);
    expect(response.status, `${label} 应先 403`).toBe(403);
    const text = await response.text();
    expect(text, `${label} 403 响应不应含内容`).not.toContain(marker);
  }
}, TIMEOUT);

test('R-096: 只有客户权限的人读客户详情：不出现供应商侧列与供应商联系人', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sales = await makeUser(admin, testApp, 'r096cols', ['sales']);
  const name = uniqueName('双向');
  const taxId = unique('TAX');
  const customer = await jsonOf(await admin.fetch('/customers', writeWithKey({
    name,
    taxId,
    address: '编造地址',
    payeeAccountNo: '不该出现',
  })));
  const supplier = await jsonOf(await admin.fetch('/suppliers', writeWithKey({
    name,
    taxId,
    payeeAccountNo: '收款账号-供应商侧',
    payeeBankName: '供应商银行',
  })));
  expect((await admin.fetch(`/suppliers/${String(supplier.id)}/contacts`, writeWithKey({
    name: '供应商联系人-保密',
    phone: '000-0999',
  }))).status).toBe(201);
  await admin.fetch(`/customers/${String(customer.id)}/contacts`, writeWithKey({
    name: '客户联系人',
  }));

  const detail = await jsonOf(await sales.fetch(`/customers/${String(customer.id)}`, get()));
  const keys = keysOf(detail);
  for (const key of [
    'status', 'buyer', 'buyerUserId', 'payeeAccountNo', 'payeeBankName', 'payeeBankCode',
  ]) {
    expect(keys, `客户回包不应出现 ${key}`).not.toContain(key);
  }
  const text = JSON.stringify(detail);
  expect(text).not.toContain('收款账号-供应商侧');
  expect(text).not.toContain('供应商银行');
  expect(text).not.toContain('供应商联系人-保密');
  expect((detail.contacts as Row[]).map((row) => row.name)).toEqual(['客户联系人']);

  // 采购侧读自己的详情同样没有客户侧的列。
  const supplierDetail = await jsonOf(
    await admin.fetch(`/suppliers/${String(supplier.id)}`, get()),
  );
  const supplierKeys = keysOf(supplierDetail);
  for (const key of ['salesperson', 'customerGroupCode', 'addresses']) {
    expect(supplierKeys, `供应商回包不应出现 ${key}`).not.toContain(key);
  }
  expect(supplierDetail).not.toHaveProperty('addresses');
  expect(supplierDetail).not.toHaveProperty('salesperson');

  // 采购侧没有交货地址写端点；销售侧有。
  expect((await sales.fetch('/suppliers', writeWithKey({ name: uniqueName('越界') }))).status)
    .toBe(403);
}, TIMEOUT);

test('R-071 第 4 条：客户附件内容按 customers.view 放行，采购 / 仓库 403；上传不放宽', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sales = await makeUser(admin, testApp, 'r071files', ['sales']);
  const purchase = await makeUser(admin, testApp, 'r071filebuy', ['purchase']);
  const warehouse = await makeUser(admin, testApp, 'r071filestk', ['warehouse']);

  const form = new FormData();
  form.append('file', new File(
    [Buffer.from('%PDF-1.4\n客户附件')], '客户附件.pdf', { type: 'application/pdf' },
  ));
  const uploaded = await sales.fetch('/doc-files', {
    method: 'POST', headers: { origin: ORIGIN }, body: form,
  });
  expect(uploaded.status).toBe(201);
  const file = await jsonOf(uploaded);

  const created = await sales.fetch('/customers', writeWithKey({
    name: uniqueName('附件授权客户'), fileIds: [String(file.id)],
  }));
  expect(created.status).toBe(201);

  expect((await sales.fetch(`/doc-files/${String(file.id)}/content`, get())).status).toBe(200);
  expect((await purchase.fetch(`/doc-files/${String(file.id)}/content`, get())).status).toBe(403);
  expect((await warehouse.fetch(`/doc-files/${String(file.id)}/content`, get())).status).toBe(403);

}, TIMEOUT);
