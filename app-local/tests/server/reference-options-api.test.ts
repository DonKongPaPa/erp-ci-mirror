// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 两个窄读选项端点（往来单位 / 物料）：真 Postgres 上的形状与授权。
 * 只回约定的几列 —— 回包全文里不出现电话、邮箱、地址、价格；
 * 读动作照旧（customers/suppliers.view、items.view），无授权先 403。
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
const write = (body: unknown, method = 'POST'): RequestInit => ({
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
type JsonBody = Row & { items?: Row[] };
const jsonOf = async (response: Response): Promise<JsonBody> =>
  (await response.json()) as JsonBody;

const makeOutsider = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
): Promise<TestSession> => {
  const username = unique('outsider');
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'Options-api-123!',
    roleScopes: { app: ['staff'] },
  }));
  expect(created.status).toBe(201);
  return await signIn(testApp, { username, password: 'Options-api-123!' });
};

const expectCreated = async (response: Response): Promise<Row> => {
  if (response.status !== 201) {
    throw new Error(`建数据失败：${response.status} ${await response.text()}`);
  }
  return await jsonOf(response);
};

test('往来单位选项：只回 id/code/name，q 搜编码与名称，按 kind 过滤，无读动作 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const outsider = await makeOutsider(admin, testApp);
  const tag = unique('NAME');
  const phone = `phone-${tag}`;
  const mail = `${tag.toLowerCase()}@example.test`;
  const address = `address-${tag}`;
  const customer = await expectCreated(await admin.fetch('/partners', write({
    name: `客户${tag}`,
    isCustomer: true,
    contactName: '联系人甲',
    phone,
    email: mail,
    address,
  })));
  const supplierName = `供应商${unique('SUP')}`;
  const supplier = await expectCreated(await admin.fetch('/partners', write({
    name: supplierName,
    isSupplier: true,
  })));

  // 授权后读：回包全文只含窄列，联系方式一个都不出现。
  const listed = await admin.fetch(
    `/partners/options?q=${encodeURIComponent(tag)}`,
    get(),
  );
  expect(listed.status).toBe(200);
  const body = await jsonOf(listed);
  expect(body.items?.map((row) => String(row.id))).toContain(String(customer.id));
  for (const row of body.items ?? []) {
    expect(Object.keys(row).sort()).toEqual(['code', 'id', 'name']);
  }
  const text = JSON.stringify(body);
  for (const secret of [phone, mail, address]) {
    expect(text.includes(secret), `回包不应出现 ${secret}`).toBe(false);
  }

  // q 按名称搜；编码里不含 tag，能命中说明名称也参与了匹配。
  const byName = await jsonOf(await admin.fetch(
    `/partners/options?kind=customer&q=${encodeURIComponent(tag)}`,
    get(),
  ));
  expect(byName.items?.map((row) => String(row.id))).toEqual([String(customer.id)]);

  // q 按编码搜；名称里不含这段编码，能命中说明编码也参与了匹配。
  const byCode = await jsonOf(await admin.fetch(
    `/partners/options?kind=customer&q=${encodeURIComponent(String(customer.code))}`,
    get(),
  ));
  expect(byCode.items?.map((row) => String(row.id))).toEqual([String(customer.id)]);

  // kind 只回一侧；没有读动作先 403。
  const onlySupplier = await jsonOf(await admin.fetch(
    `/partners/options?kind=supplier&q=${encodeURIComponent(supplierName)}`,
    get(),
  ));
  expect(onlySupplier.items?.map((row) => String(row.id))).toEqual([String(supplier.id)]);
  expect((await outsider.fetch('/partners/options', get())).status).toBe(403);
  expect((await outsider.fetch(`/partners/options?kind=customer&q=${tag}`, get())).status).toBe(403);

  // 控件按 pageSize=100 取数；超过上限的门要挡住。
  expect((await admin.fetch('/partners/options?pageSize=101', get())).status).toBe(400);
});

test('物料选项：只回 id/code/name/spec/unit，q 搜编码与名称，无读动作 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const outsider = await makeOutsider(admin, testApp);
  const unitCode = unique('U');
  await expectCreated(await admin.fetch('/units', write({
    code: unitCode,
    name: `单位${unitCode}`,
    decimals: 0,
  })));
  const tag = unique('ITEM');
  const price = 987654.32;
  const item = await expectCreated(await admin.fetch('/items', write({
    name: `物料${tag}`,
    itemType: 'material',
    unitCode,
    spec: `规格${tag}`,
    basePurchasePrice: price,
  })));
  const otherName = `物料${unique('OTHER')}`;
  await expectCreated(await admin.fetch('/items', write({
    name: otherName,
    itemType: 'material',
    unitCode,
  })));

  const byName = await admin.fetch(
    `/items/options?q=${encodeURIComponent(tag)}`,
    get(),
  );
  expect(byName.status).toBe(200);
  const body = await jsonOf(byName);
  expect(body.items?.map((row) => String(row.id))).toEqual([String(item.id)]);
  for (const row of body.items ?? []) {
    expect(Object.keys(row).sort()).toEqual(['code', 'id', 'name', 'spec', 'unit']);
    expect(String(row.unit)).toBe(`单位${unitCode}`);
  }
  // 价格不能出现在窄读回包里。
  expect(JSON.stringify(body).includes(String(price))).toBe(false);

  const byCode = await jsonOf(await admin.fetch(
    `/items/options?q=${encodeURIComponent(String(item.code))}`,
    get(),
  ));
  expect(byCode.items?.map((row) => String(row.id))).toEqual([String(item.id)]);

  expect((await outsider.fetch('/items/options', get())).status).toBe(403);
  expect((await admin.fetch('/items/options?pageSize=101', get())).status).toBe(400);
});
