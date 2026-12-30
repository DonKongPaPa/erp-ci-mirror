// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import {
  createDictEntry,
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-028 售后加片（R028-03）：售后只持 `customers.viewContacts` 窄动作。
 *
 * 真 Postgres。只持窄动作的身份，客户列表与详情的原始响应都只有
 * `id` / `code` / `name` / `contacts` / `addresses`；销售仍拿全份；
 * 两把客户读动作都没有的身份 403；售后不能建改、不能读供应商与退货。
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
const PASSWORD = 'R028-after-sales-123!';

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

const makeUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  roles: readonly string[],
): Promise<{ session: TestSession; id: string }> => {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  const id = String((body.data as Row | undefined)?.id ?? body.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(testApp, { username, password: PASSWORD }) };
};

interface RichFixture {
  readonly customerId: string;
  readonly supplierId: string;
  readonly customerName: string;
  readonly supplierName: string;
  readonly contactOne: { readonly name: string; readonly title: string; readonly phone: string; readonly email: string };
  readonly contactTwo: { readonly name: string; readonly title: string; readonly phone: string; readonly email: string };
  readonly addressOne: string;
  readonly addressTwo: string;
  readonly marker: string;
}

const leakMarker = (suffix: string, prefix: string) => `${prefix}-${suffix}`;

async function createRichFixture(
  admin: TestSession,
  connection: DatabaseConnection,
): Promise<RichFixture> {
  const suffix = unique('RICH');
  const leak = unique('LEAK');
  const marker = (prefix: string) => leakMarker(leak, prefix);
  const groupCode = `G-${suffix}`;
  const tradeTypeCode = `T-${suffix}`;
  const sourceCode = `S-${suffix}`;
  const levelCode = `L-${suffix}`;
  const sizeCode = `Z-${suffix}`;
  const followCode = `F-${suffix}`;
  const tagCode = `TAG-${suffix}`;
  const mediaCode = `M-${suffix}`;
  const roleCode = `DR-${suffix}`;
  for (const [dictType, code] of [
    ['customer_group', groupCode],
    ['trade_type', tradeTypeCode],
    ['customer_source', sourceCode],
    ['customer_level', levelCode],
    ['company_scale', sizeCode],
    ['follow_up_status', followCode],
    ['customer_tag', tagCode],
    ['social_media_type', mediaCode],
    ['decision_role', roleCode],
  ] as const) {
    await createDictEntry(connection, dictType, code);
  }

  const customerName = `售后窄读客户${suffix}`;
  const supplierName = `售后窄读供应商${suffix}`;
  const supplier = await admin.fetch('/suppliers', write({
    name: supplierName,
    taxId: unique('TAX-SUP'),
    phone: marker('供应商电话'),
    email: `${unique('sup')}@example.test`,
  }));
  expect(supplier.status, `建供应商失败：${await supplier.clone().text()}`).toBe(201);
  const supplierBody = await jsonOf(supplier);
  const supplierId = String(supplierBody.id);
  const supplierContact = await admin.fetch(`/suppliers/${supplierId}/contacts`, write({
    name: marker('供应商联系人'),
    phone: marker('供应商联系人电话'),
    email: `${unique('supc')}@example.test`,
  }));
  expect(supplierContact.status).toBe(201);

  const created = await admin.fetch('/customers', write({
    name: customerName,
    taxId: unique('TAX-CUS'),
    phone: marker('实体电话'),
    email: `${unique('cus')}@example.test`,
    address: marker('实体注册地址'),
    group: groupCode,
    note: marker('备注'),
    tradeType: tradeTypeCode,
    alias: marker('别名'),
    website: `https://${unique('web').toLowerCase()}.example.test`,
    sourceCode,
    levelCode,
    sizeCode,
    tagCodes: [tagCode],
    legalPerson: marker('法人'),
    followUpStatusCode: followCode,
    legacyAccount: marker('绑定账号'),
    customFields: [{ name: marker('自定义字段'), value: marker('自定义值') }],
    hiddenFromMall: true,
    isRecommended: true,
  }));
  expect(created.status, `建客户失败：${await created.clone().text()}`).toBe(201);
  const customer = await jsonOf(created);
  const customerId = String(customer.id);

  const contactOne = {
    name: `联系人甲${suffix}`,
    title: '采购经理',
    phone: `000-${suffix.slice(-4)}`,
    email: `${unique('c1').toLowerCase()}@example.test`,
  };
  const contactTwo = {
    name: `联系人乙${suffix}`,
    title: '仓库主管',
    phone: `111-${suffix.slice(-4)}`,
    email: `${unique('c2').toLowerCase()}@example.test`,
  };
  for (const [contact, isPrimary] of [[contactOne, true], [contactTwo, false]] as const) {
    const response = await admin.fetch(`/customers/${customerId}/contacts`, write({
      ...contact,
      isPrimary,
      socialMediaType: mediaCode,
      socialAccount: marker('社媒账号'),
      department: marker('联系人部门'),
      decisionRole: roleCode,
    }));
    expect(response.status, `建联系人失败：${await response.clone().text()}`).toBe(201);
  }

  const addressOne = `交货地址甲${suffix}`;
  const addressTwo = `交货地址乙${suffix}`;
  for (const [address, isDefault] of [[addressOne, true], [addressTwo, false]] as const) {
    const response = await admin.fetch(`/customers/${customerId}/addresses`, write({
      address,
      isDefault,
    }));
    expect(response.status, `建地址失败：${await response.clone().text()}`).toBe(201);
  }

  await createDictEntry(connection, 'contact_method', `METHOD-${suffix}`);
  const record = await admin.fetch(`/customers/${customerId}/contact-records`, write({
    contactAt: '2026-12-20',
    methodCode: `METHOD-${suffix}`,
    contactPerson: marker('联系记录对象'),
    content: marker('联系记录内容'),
  }));
  expect(record.status, `建联系记录失败：${await record.clone().text()}`).toBe(201);

  return {
    customerId,
    supplierId,
    customerName,
    supplierName,
    contactOne,
    contactTwo,
    addressOne,
    addressTwo,
    marker: leak,
  };
}

const FORBIDDEN_MARKERS = (fixture: RichFixture) => [
  fixture.marker,
  fixture.supplierName,
  '实体注册地址',
  '社媒账号',
  '联系人部门',
  '备注',
  '别名',
  '法人',
  '绑定账号',
  '自定义字段',
  '自定义值',
  '联系记录对象',
  '联系记录内容',
  '供应商联系人',
];

test('R-028 售后：种子给 after_sales 只建客户窄动作与客户页，不授 view/create/update', async ({
  app,
  connection,
}) => {
  const row = await connection.query
    .selectFrom('authorizationPermissionSets')
    .select(['key', 'title', 'grants'])
    .where('key', '=', 'after_sales')
    .executeTakeFirst();
  expect(row, '种子应建 after_sales 权限集').toBeDefined();
  expect(JSON.parse(String(row?.title))).toEqual({
    key: 'permissionSets.business.afterSales',
    ns: 'app-local',
  });
  const grants = JSON.parse(String(row?.grants)) as {
    resource: { type: string; id: string };
    actions: { action: string }[];
  }[];
  expect(grants).toEqual([
    {
      resource: { type: 'page', id: 'customers' },
      actions: [{ action: 'access' }],
    },
    {
      resource: { type: 'composite', id: 'customers' },
      actions: [{ action: 'viewContacts' }],
    },
  ]);

  const authz = app.container.resolve(authorizationToken) as {
    compositeResources: { getAction(resource: string, action: string): unknown };
  };
  expect(authz.compositeResources.getAction('customers', 'viewContacts')).toBeDefined();
  expect(authz.compositeResources.getAction('suppliers', 'viewContacts')).toBeUndefined();
}, TIMEOUT);

test('R-028 售后：销售客户列表与详情逐字段不变（仍拿全份）', async ({
  testApp,
  connection,
  app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fixture = await createRichFixture(admin, connection);
  const sales = await makeUser(admin, testApp, 'r028sales', ['sales']);
  const authz = app.container.resolve(authorizationToken) as {
    compositeResources: { getAction(resource: string, action: string): unknown };
  };

  const list = await sales.session.fetch(
    `/customers?q=${encodeURIComponent(fixture.customerName)}`, get(),
  );
  expect(list.status).toBe(200);
  const listBody = await jsonOf(list);
  const row = (listBody.items as Row[]).find((item) => item.id === fixture.customerId);
  expect(row, '销售应能在列表找到客户').toBeDefined();
  expect(Object.keys(row!).sort()).toEqual([
    'code', 'createdAt', 'email', 'followUpStatus', 'group', 'hiddenFromMall',
    'id', 'isRecommended', 'lastContactAt', 'level', 'name', 'phone',
    'primaryContact', 'relatedOrderCount', 'salesperson', 'source', 'updatedAt',
  ]);
  expect(row).toMatchObject({
    name: fixture.customerName,
    phone: expect.stringContaining('实体电话'),
    email: expect.stringContaining('@example.test'),
    primaryContact: {
      name: fixture.contactOne.name,
      phone: fixture.contactOne.phone,
      title: fixture.contactOne.title,
    },
    hiddenFromMall: true,
    isRecommended: true,
  });
  expect(row?.group).toBeTruthy();
  expect(row?.source).toBeTruthy();
  expect(row?.level).toBeTruthy();
  expect(row?.followUpStatus).toBeTruthy();
  expect(row?.relatedOrderCount).toBe(0);

  const detailResponse = await sales.session.fetch(`/customers/${fixture.customerId}`, get());
  expect(detailResponse.status).toBe(200);
  const detail = await jsonOf(detailResponse);
  expect(Object.keys(detail).sort()).toEqual([
    'addresses', 'alias', 'alsoSupplier', 'code', 'contacts', 'createdAt',
    'createdBy', 'customFields', 'entity', 'files', 'followUpStatusCode',
    'group', 'hiddenFromMall', 'id', 'isRecommended', 'lastContactAt',
    'legacyAccount', 'legalPerson', 'levelCode', 'name', 'nextContactDate',
    'note', 'salesperson', 'sizeCode', 'sourceCode', 'tagCodes', 'tradeType',
    'updatedAt', 'website',
  ]);
  expect(detail).toMatchObject({
    name: fixture.customerName,
    alias: expect.stringContaining('别名'),
    website: expect.stringContaining('example.test'),
    legalPerson: expect.stringContaining('法人'),
    legacyAccount: expect.stringContaining('绑定账号'),
    hiddenFromMall: true,
    isRecommended: true,
  });
  expect((detail.contacts as Row[])[0]).toMatchObject({
    name: fixture.contactOne.name,
    title: fixture.contactOne.title,
    phone: fixture.contactOne.phone,
    email: fixture.contactOne.email,
    isPrimary: true,
    socialAccount: expect.stringContaining('社媒账号'),
    department: expect.stringContaining('联系人部门'),
  });
  expect((detail.addresses as Row[])[0]).toMatchObject({
    address: fixture.addressOne,
    isDefault: true,
    status: 'active',
  });
  expect((detail.customFields as Row[])[0]).toMatchObject({
    name: expect.stringContaining('自定义字段'),
    value: expect.stringContaining('自定义值'),
  });
  // 授权声明里的窄动作没有串到 view 上。
  expect(authz.compositeResources.getAction('customers', 'view')).toBeDefined();
  expect(authz.compositeResources.getAction('customers', 'viewContacts')).toBeDefined();
}, TIMEOUT);

test('R-028 售后：只持 viewContacts 的列表与详情原始响应只有 id/code/name/联系人与地址', async ({
  testApp,
  connection,
  app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fixture = await createRichFixture(admin, connection);
  const afterSales = await makeUser(admin, testApp, 'r028after', ['after_sales']);
  const authz = app.container.resolve(authorizationToken) as {
    for(input: { principal: { type: string; id: string } }): {
      can(request: { resource: { type: string; id: string }; action: string }): Promise<boolean>;
    };
  };
  const can = (action: string) => authz
    .for({ principal: { type: 'user', id: afterSales.id } })
    .can({ resource: { type: 'composite', id: 'customers' }, action });
  expect(await can('viewContacts')).toBe(true);
  expect(await can('view')).toBe(false);
  expect(await can('create')).toBe(false);
  expect(await can('update')).toBe(false);
  expect(await can('options')).toBe(false);
  expect(await can('financeLedgerView')).toBe(false);

  const listResponse = await afterSales.session.fetch(
    `/customers?q=${encodeURIComponent(fixture.customerName)}`, get(),
  );
  expect(listResponse.status, `列表失败：${await listResponse.clone().text()}`).toBe(200);
  const listText = await listResponse.text();
  const listBody = JSON.parse(listText) as { items: Row[]; total: number };
  const listRow = listBody.items.find((item) => item.id === fixture.customerId);
  expect(listRow, '售后应能在列表找到客户').toBeDefined();
  expect(Object.keys(listRow!).sort()).toEqual([
    'addresses', 'code', 'contacts', 'id', 'name',
  ]);
  expect(listRow).toEqual({
    id: fixture.customerId,
    code: expect.stringMatching(/^CU-/u),
    name: fixture.customerName,
    contacts: [
      { ...fixture.contactOne },
      { ...fixture.contactTwo },
    ],
    addresses: [
      { address: fixture.addressOne },
      { address: fixture.addressTwo },
    ],
  });
  for (const contact of listRow!.contacts as Row[]) {
    expect(Object.keys(contact).sort()).toEqual(['email', 'name', 'phone', 'title']);
  }
  for (const address of listRow!.addresses as Row[]) {
    expect(Object.keys(address).sort()).toEqual(['address']);
  }
  for (const markerText of FORBIDDEN_MARKERS(fixture)) {
    expect(listText, `列表原始响应不应出现 ${markerText}`).not.toContain(markerText);
  }
  for (const key of [
    'group', 'salesperson', 'note', 'tradeType', 'alias', 'website', 'sourceCode',
    'levelCode', 'sizeCode', 'tagCodes', 'legalPerson', 'followUpStatusCode',
    'customFields', 'lastContactAt', 'nextContactDate', 'hiddenFromMall',
    'isRecommended', 'legacyAccount', 'createdBy', 'createdAt', 'updatedAt',
    'files', 'entity', 'alsoSupplier', 'relatedOrderCount', 'source', 'level',
    'followUpStatus', 'status',
  ]) {
    expect(keysOf(listRow), `列表响应不应有 ${key}`).not.toContain(key);
  }

  const detailResponse = await afterSales.session.fetch(
    `/customers/${fixture.customerId}`, get(),
  );
  expect(detailResponse.status, `详情失败：${await detailResponse.clone().text()}`).toBe(200);
  const detailText = await detailResponse.text();
  const detail = JSON.parse(detailText) as Row;
  expect(Object.keys(detail).sort()).toEqual([
    'addresses', 'code', 'contacts', 'id', 'name',
  ]);
  expect(detail).toEqual({
    id: fixture.customerId,
    code: expect.stringMatching(/^CU-/u),
    name: fixture.customerName,
    contacts: [
      { ...fixture.contactOne },
      { ...fixture.contactTwo },
    ],
    addresses: [
      { address: fixture.addressOne },
      { address: fixture.addressTwo },
    ],
  });
  for (const markerText of FORBIDDEN_MARKERS(fixture)) {
    expect(detailText, `详情原始响应不应出现 ${markerText}`).not.toContain(markerText);
  }
  for (const key of [
    'group', 'salesperson', 'note', 'tradeType', 'alias', 'website', 'sourceCode',
    'levelCode', 'sizeCode', 'tagCodes', 'legalPerson', 'followUpStatusCode',
    'customFields', 'lastContactAt', 'nextContactDate', 'hiddenFromMall',
    'isRecommended', 'legacyAccount', 'createdBy', 'createdAt', 'updatedAt',
    'files', 'entity', 'alsoSupplier', 'relatedOrderCount', 'source', 'level',
    'followUpStatus', 'status', 'contactRecords',
  ]) {
    expect(keysOf(detail), `详情响应不应有 ${key}`).not.toContain(key);
  }
}, TIMEOUT);

test('R-028 售后：两把客户读动作都没有的身份 403，响应不含客户字段', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fixture = await createRichFixture(admin, connection);
  const staff = await makeUser(admin, testApp, 'r028staff', ['staff']);
  const optionsOnly = await makeRoleUser(admin, testApp, 'r028opts', [{
    resource: { type: 'composite', id: 'customers' },
    actions: [{ action: 'options' }],
  }]);

  for (const session of [staff.session, optionsOnly.session]) {
    for (const path of ['/customers', `/customers/${fixture.customerId}`]) {
      const response = await session.fetch(path, get());
      expect(response.status, `${path} 应 403`).toBe(403);
      const text = await response.text();
      expect(text).not.toContain(fixture.customerName);
      expect(text).not.toContain(fixture.contactOne.phone);
      expect(text).not.toContain(fixture.addressOne);
      expect(text).not.toContain('"items"');
    }
  }
}, TIMEOUT);

test('R-028 售后：不能调建改、联系人/地址写、选项、财务窄读、联系记录、供应商与销售退货端点', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fixture = await createRichFixture(admin, connection);
  const afterSales = await makeUser(admin, testApp, 'r028deny', ['after_sales']);
  const detail = await jsonOf(await admin.fetch(`/customers/${fixture.customerId}`, get()));
  const contactId = String((detail.contacts as Row[])[0]?.id);
  const addressId = String((detail.addresses as Row[])[0]?.id);

  const attempts: readonly [string, string, RequestInit][] = [
    ['建客户', '/customers', write({ name: unique('越界客户') })],
    ['改客户', `/customers/${fixture.customerId}`, write({ note: '越界改' }, 'PATCH')],
    ['建联系人', `/customers/${fixture.customerId}/contacts`, write({ name: '越界联系人' })],
    ['改联系人', `/customers/${fixture.customerId}/contacts/${contactId}`, write({ name: '越界改联系人' }, 'PATCH')],
    ['删联系人', `/customers/${fixture.customerId}/contacts/${contactId}`, { method: 'DELETE', headers: { origin: ORIGIN } }],
    ['建地址', `/customers/${fixture.customerId}/addresses`, write({ address: '越界地址' })],
    ['改地址', `/customers/${fixture.customerId}/addresses/${addressId}`, write({ address: '越界改地址' }, 'PATCH')],
    ['删地址', `/customers/${fixture.customerId}/addresses/${addressId}`, { method: 'DELETE', headers: { origin: ORIGIN } }],
    ['客户选项', '/customers/options', get()],
    ['财务窄读', `/customers/${fixture.customerId}/finance-ledger?kind=income`, get()],
    ['联系记录列表', `/customers/${fixture.customerId}/contact-records`, get()],
    ['联系记录建', `/customers/${fixture.customerId}/contact-records`, write({ content: '越界' })],
    ['供应商列表', '/suppliers', get()],
    ['供应商选项', '/suppliers/options', get()],
    ['供应商详情', `/suppliers/${fixture.supplierId}`, get()],
    ['建供应商', '/suppliers', write({ name: unique('越界供应商') })],
    ['改供应商', `/suppliers/${fixture.supplierId}`, write({ note: '越界' }, 'PATCH')],
    ['销售退货列表', '/sales-returns', get()],
    ['销售退货建', '/sales-returns', write({})],
  ];
  for (const [label, path, init] of attempts) {
    const response = await afterSales.session.fetch(path, init);
    expect(response.status, `${label} 应 403`).toBe(403);
    const text = await response.text();
    expect(text, `${label} 403 响应不应含客户内容`).not.toContain(fixture.customerName);
    expect(text, `${label} 403 响应不应含供应商内容`).not.toContain(fixture.supplierName);
  }
  // 原数据没被任何失败请求改掉。
  const after = await jsonOf(await admin.fetch(`/customers/${fixture.customerId}`, get()));
  expect(after).toMatchObject({ name: fixture.customerName, note: expect.stringContaining('备注') });
  expect((after.contacts as Row[]).some((row) => String(row.id) === contactId)).toBe(true);
  expect((after.addresses as Row[]).some((row) => String(row.id) === addressId)).toBe(true);
}, TIMEOUT);
