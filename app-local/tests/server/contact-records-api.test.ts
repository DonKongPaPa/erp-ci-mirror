// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import {
  createDictEntry,
  get,
  jsonOf,
  unique,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 复刻补齐（客户经营与销售 第 3 条）：联系记录五个端点。
 * 真 Postgres；建记录与客户两列在同一事务里，读侧不回 createdById。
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
const write = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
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

async function createCustomer(session: TestSession, name: string): Promise<Row> {
  const response = await session.fetch('/customers', write({ name }));
  expect(response.status).toBe(201);
  return await jsonOf(response);
}

async function createRecord(
  session: TestSession,
  customerId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return await session.fetch(`/customers/${customerId}/contact-records`, write(body));
}

test('复刻补齐第 3 条：建记录回写客户两列；列表倒序；内容/沟通方式/客户校验；区间与跟进与报表', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  for (const [code, status] of [['CALL', 'active'], ['OLD', 'inactive']] as const) {
    await createDictEntry(connection, 'contact_method', code, status);
  }
  const customer = await createCustomer(admin, uniqueName('联系记录客户'));
  const customerId = String(customer.id);

  const now = new Date();
  const firstAt = now.toISOString();
  const created = await createRecord(admin, customerId, {
    contactAt: firstAt,
    nextContactAt: firstAt,
    methodCode: 'CALL',
    contactPerson: '编造联系人',
    content: '编造联系内容',
  });
  expect(created.status).toBe(201);
  const record = await jsonOf(created);
  expect(record).toMatchObject({
    customerId,
    contactAt: firstAt,
    nextContactAt: firstAt,
    methodCode: 'CALL',
    contactPerson: '编造联系人',
    content: '编造联系内容',
  });
  expect(keysOf(record)).not.toContain('createdById');

  // 同一事务把客户的两列写回；详情能读到。
  const detail = await jsonOf(await admin.fetch(`/customers/${customerId}`, get()));
  expect(detail.lastContactAt).toBe(firstAt);
  expect(detail.nextContactDate).toBe(firstAt);

  // 更早的记录不回退 lastContactAt。
  const earlier = new Date(now.getTime() - 3 * 86_400_000).toISOString();
  const older = await createRecord(admin, customerId, {
    contactAt: earlier, content: '更早的一条',
  });
  expect(older.status).toBe(201);
  const afterOlder = await jsonOf(await admin.fetch(`/customers/${customerId}`, get()));
  expect(afterOlder.lastContactAt).toBe(firstAt);

  // 客户名下分页倒序。
  const list = await jsonOf(
    await admin.fetch(`/customers/${customerId}/contact-records?page=1&pageSize=20`, get()),
  );
  expect(list.items.map((row: Row) => row.content))
    .toEqual(['编造联系内容', '更早的一条']);

  // 内容空 / 超 2000 / 沟通方式停用 / 客户不存在。
  const empty = await createRecord(admin, customerId, {
    contactAt: firstAt, content: '   ',
  });
  expect(empty.status).toBe(422);
  expect((await jsonOf(empty)).error?.reason).toBe('CONTACT_RECORD_INVALID');
  const tooLong = await createRecord(admin, customerId, {
    contactAt: firstAt, content: 'x'.repeat(2001),
  });
  expect(tooLong.status).toBe(422);
  expect((await jsonOf(tooLong)).error?.reason).toBe('CONTACT_RECORD_INVALID');
  const inactiveMethod = await createRecord(admin, customerId, {
    contactAt: firstAt, methodCode: 'OLD', content: '停用方式',
  });
  expect(inactiveMethod.status).toBe(422);
  expect((await jsonOf(inactiveMethod)).error?.reason).toBe('CONTACT_METHOD_INVALID');
  const missing = await createRecord(admin, randomUUID(), {
    contactAt: firstAt, content: '客户不存在',
  });
  expect(missing.status).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('CUSTOMER_NOT_FOUND');

  // 40 天前的记录不在 today / month。
  const longAgo = await createRecord(admin, customerId, {
    contactAt: new Date(now.getTime() - 40 * 86_400_000).toISOString(),
    content: '很久以前',
  });
  expect(longAgo.status).toBe(201);
  const today = await jsonOf(
    await admin.fetch('/customer-contact-records?range=today&page=1&pageSize=50', get()),
  );
  expect(today.items.map((row: Row) => row.content)).toContain('编造联系内容');
  expect(today.items.map((row: Row) => row.content)).not.toContain('很久以前');
  const month = await jsonOf(
    await admin.fetch('/customer-contact-records?range=month&page=1&pageSize=50', get()),
  );
  expect(month.items.map((row: Row) => row.content)).not.toContain('很久以前');

  // 今日拟跟进按客户的 nextContactDate；今日已跟进按今天的联系记录。
  const planned = await jsonOf(
    await admin.fetch('/customers/follow-ups?type=planned&page=1&pageSize=50', get()),
  );
  expect(planned.items.map((row: Row) => row.customer.id)).toContain(customerId);
  const done = await jsonOf(
    await admin.fetch('/customers/follow-ups?type=done&page=1&pageSize=50', get()),
  );
  expect(done.items.map((row: Row) => row.customer.id)).toContain(customerId);

  // 报表恰好十列；人员只有姓名；没有 createdById / 邮箱 / 手机 / 工号。
  const report = await jsonOf(
    await admin.fetch('/customer-contact-records/report?page=1&pageSize=50', get()),
  );
  const reportRow = (report.items as Row[]).find(
    (row) => row.customerCode === customer.code,
  )!;
  expect(Object.keys(reportRow).sort()).toEqual([
    'addUserName', 'contactAt', 'contactPerson', 'content', 'customerCode',
    'customerName', 'groupCode', 'levelCode', 'methodCode', 'salespersonName',
  ]);
  const keys = keysOf(reportRow);
  for (const key of ['createdById', 'email', 'phone', 'employeeNo']) {
    expect(keys, `报表不应出现 ${key}`).not.toContain(key);
  }
}, TIMEOUT);

test('复刻补齐第 3 条：没有幂等键 400，带合法键 201', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createCustomer(admin, uniqueName('缺键客户'));
  const body = { contactAt: new Date().toISOString(), content: '没有幂等键' };
  const missing = await admin.fetch(`/customers/${String(customer.id)}/contact-records`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify(body),
  });
  expect(missing.status).toBe(400);
  expect((await jsonOf(missing)).error?.reason).toBe('INVALID_OPERATION_KEY');

  const keyed = await admin.fetch(`/customers/${String(customer.id)}/contact-records`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify(body),
  });
  expect(keyed.status).toBe(201);
}, TIMEOUT);

test('复刻补齐第 3 条：并发建记录时 lastContactAt 取最大值，不被后提交者回退', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createCustomer(admin, uniqueName('并发客户'));
  const base = Date.parse('2026-12-01T10:00:00.000Z');
  const times = [0, 1, 2, 3, 4, 5].map(
    (offset) => new Date(base - offset * 60_000).toISOString(),
  ) as string[];
  const responses = await Promise.all(
    times.map((contactAt) => createRecord(admin, String(customer.id), {
      contactAt, content: `并发 ${contactAt}`,
    })),
  );
  for (const response of responses) expect(response.status).toBe(201);
  const detail = await jsonOf(await admin.fetch(`/customers/${String(customer.id)}`, get()));
  // 10:00 是最大值；更早的记录无论谁后提交都不能把它覆盖回去。
  expect(detail.lastContactAt).toBe(times[0]);
}, TIMEOUT);

test('复刻补齐第 3 条：同期同幂等键重跑不产生第二条', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const customer = await createCustomer(admin, uniqueName('幂等客户'));
  const key = `${Date.now()}.${randomUUID()}`;
  const body = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'Idempotency-Key': key,
    },
    body: JSON.stringify({ contactAt: new Date().toISOString(), content: '幂等' }),
  } satisfies RequestInit;
  const first = await admin.fetch(`/customers/${String(customer.id)}/contact-records`, body);
  expect(first.status).toBe(201);
  const second = await admin.fetch(`/customers/${String(customer.id)}/contact-records`, body);
  expect(second.status).toBe(201);
  const list = await jsonOf(
    await admin.fetch(
      `/customers/${String(customer.id)}/contact-records?page=1&pageSize=20`,
      get(),
    ),
  );
  expect(list.items).toHaveLength(1);
}, TIMEOUT);
