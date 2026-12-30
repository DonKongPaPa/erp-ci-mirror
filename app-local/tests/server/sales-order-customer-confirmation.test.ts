// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  get,
  jsonOf,
  makeRoleUser,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-134 第一部分：客户确认的登记、修改、清除，凭据附件的类别，以及确认时带登记 /
 * 不带登记两种提交。真 Postgres 上跑；操作记录逐字段回读。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PATH = '/sales-orders';
const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n客户确认凭据');
const CONFIRMED_AT = '2026-12-22T10:30:00+08:00';
const CONFIRMED_AT_ISO = new Date(CONFIRMED_AT).toISOString();
type Connection = Parameters<typeof createItem>[0];

interface LogRow {
  id: string;
  docType: string;
  docId: string | null;
  docNo: string | null;
  action: string;
  changeSummary: string | null;
  reason: string | null;
  actorId: string;
}

interface Change {
  field: string;
  before?: unknown;
  after?: unknown;
}

async function logRows(connection: Connection): Promise<LogRow[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as LogRow[];
}

function addedLogs(before: readonly LogRow[], after: readonly LogRow[], orderId: string): LogRow[] {
  const seen = new Set(before.map((row) => String(row.id)));
  return after.filter((row) =>
    !seen.has(String(row.id)) && row.docType === 'salesOrders' && String(row.docId) === orderId);
}

function changesOf(log: LogRow): Change[] {
  const parsed = JSON.parse(String(log.changeSummary)) as { changed?: Change[] };
  return parsed.changed ?? [];
}

function changeOf(log: LogRow, field: string): Change | undefined {
  return changesOf(log).find((entry) => entry.field === field);
}

const upload = (
  session: TestSession,
  name: string,
  category?: string,
): Promise<Response> => {
  const form = new FormData();
  form.append('file', new File([PDF_BYTES], name, { type: 'application/pdf' }));
  if (category !== undefined) form.append('category', category);
  return session.fetch('/doc-files', {
    method: 'POST',
    headers: { origin: 'http://localhost' },
    body: form,
  });
};

async function submitWithoutConfirmation(admin: TestSession, orderId: string): Promise<Row> {
  const response = await admin.fetch(`${PATH}/${orderId}/submit`, write());
  expect(response.status, `提交失败：${await response.clone().text()}`).toBe(200);
  return await jsonOf(response);
}

test('确认订单时带登记：四列、凭据类别与两条操作记录都落库', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 2 }],
  });
  const id = String(order.id);
  const uploaded = await upload(admin, '微信截图.pdf', 'customer_confirmation');
  expect(uploaded.status, `上传失败：${await uploaded.clone().text()}`).toBe(201);
  const file = await jsonOf(uploaded);
  expect(file.category).toBe('customer_confirmation');
  expect(Object.keys(file)).not.toContain('storageKey');
  expect(Object.keys(file)).not.toContain('createdById');

  const before = await logRows(connection);
  const response = await admin.fetch(`${PATH}/${id}/submit`, write({
    customerConfirmation: {
      method: 'wechat',
      confirmedAt: CONFIRMED_AT,
      note: '客户微信确认',
      fileIds: [file.id],
    },
  }));
  expect(response.status, `提交失败：${await response.clone().text()}`).toBe(200);
  const body = await jsonOf(response);
  expect(body).toMatchObject({
    status: 'ordered',
    customerConfirmedAt: CONFIRMED_AT_ISO,
    customerConfirmMethod: 'wechat',
    customerConfirmNote: '客户微信确认',
    customerConfirmedById: admin.user.id,
    customerConfirmedBy: { userId: admin.user.id },
  });
  expect((body.files as Row[])?.map((entry) => ({
    id: entry.id, category: entry.category,
  }))).toEqual([{ id: file.id, category: 'customer_confirmation' }]);

  const stored = await connection.query.selectFrom('salesOrders').selectAll()
    .where('id', '=', id).executeTakeFirstOrThrow();
  expect(stored.customerConfirmMethod).toBe('wechat');
  expect(stored.customerConfirmNote).toBe('客户微信确认');
  expect(stored.customerConfirmedById).toBe(admin.user.id);
  expect(stored.customerConfirmedAt).not.toBeNull();
  const storedFile = await connection.query.selectFrom('docFiles').selectAll()
    .where('id', '=', String(file.id)).executeTakeFirstOrThrow();
  expect(storedFile.ownerType).toBe('sales_order');
  expect(storedFile.ownerId).toBe(id);
  expect(storedFile.category).toBe('customer_confirmation');

  const added = addedLogs(before, await logRows(connection), id);
  expect(added.map((entry) => entry.action).sort()).toEqual([
    'registerCustomerConfirm', 'submit',
  ]);
  const register = added.find((entry) => entry.action === 'registerCustomerConfirm')!;
  expect(register.actorId).toBe(admin.user.id);
  expect(changesOf(register).map((entry) => entry.field)).toEqual([
    'customerConfirmMethod', 'customerConfirmedAt', 'customerConfirmNote', 'customerConfirmFiles',
  ]);
  expect(register.changeSummary ?? '').not.toContain(admin.user.id);
  expect(changeOf(register, 'customerConfirmMethod')).toMatchObject({
    before: null, after: 'wechat',
  });
  expect(changeOf(register, 'customerConfirmedAt')).toMatchObject({
    before: null, after: CONFIRMED_AT_ISO,
  });
  expect(changeOf(register, 'customerConfirmNote')).toMatchObject({
    before: null, after: '客户微信确认',
  });
  expect(changeOf(register, 'customerConfirmFiles')).toMatchObject({
    before: [], after: ['微信截图.pdf'],
  });
}, TIMEOUT);

test('确认订单时选「还没确认」：不带 customerConfirmation 也能提交，订单上四列保持空', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 1 }],
  });
  const id = String(order.id);
  const before = await logRows(connection);
  const body = await submitWithoutConfirmation(admin, id);
  expect(body).toMatchObject({
    status: 'ordered',
    customerConfirmedAt: null,
    customerConfirmMethod: null,
    customerConfirmNote: null,
    customerConfirmedById: null,
    customerConfirmedBy: null,
  });
  expect(body.files).toEqual([]);
  const added = addedLogs(before, await logRows(connection), id);
  expect(added.map((entry) => entry.action)).toEqual(['submit']);
}, TIMEOUT);

test('之后登记、修改、清除：字段与操作记录逐项核对，清除必须带原因', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 1 }],
  });
  const id = String(order.id);
  await submitWithoutConfirmation(admin, id);
  const credential = await jsonOf(await upload(admin, '客户回签.pdf', 'customer_confirmation'));

  let before = await logRows(connection);
  const registered = await admin.fetch(`${PATH}/${id}/customer-confirmation`, write({
    method: 'phone',
    confirmedAt: '2026-12-22T09:00:00+08:00',
    note: '电话确认',
    fileIds: [credential.id],
  }));
  expect(registered.status, `登记失败：${await registered.clone().text()}`).toBe(200);
  expect(await jsonOf(registered)).toMatchObject({
    customerConfirmedAt: new Date('2026-12-22T09:00:00+08:00').toISOString(),
    customerConfirmMethod: 'phone',
    customerConfirmNote: '电话确认',
    customerConfirmedById: admin.user.id,
  });
  let added = addedLogs(before, await logRows(connection), id);
  expect(added).toHaveLength(1);
  expect(added[0]).toMatchObject({
    action: 'registerCustomerConfirm', reason: null, actorId: admin.user.id,
  });
  expect(changeOf(added[0]!, 'customerConfirmMethod')).toMatchObject({
    before: null, after: 'phone',
  });
  expect(changeOf(added[0]!, 'customerConfirmFiles')).toMatchObject({
    before: [], after: ['客户回签.pdf'],
  });

  before = await logRows(connection);
  const modified = await admin.fetch(`${PATH}/${id}/customer-confirmation`, write({
    method: 'email',
    confirmedAt: '2026-12-22T11:00:00+08:00',
    note: '邮件确认',
    fileIds: [],
  }));
  expect(modified.status, `修改失败：${await modified.clone().text()}`).toBe(200);
  const modifiedBody = await jsonOf(modified);
  expect(modifiedBody).toMatchObject({
    customerConfirmedAt: new Date('2026-12-22T11:00:00+08:00').toISOString(),
    customerConfirmMethod: 'email',
    customerConfirmNote: '邮件确认',
  });
  expect(modifiedBody.files).toEqual([]);
  added = addedLogs(before, await logRows(connection), id);
  expect(added).toHaveLength(1);
  expect(changeOf(added[0]!, 'customerConfirmMethod')).toMatchObject({
    before: 'phone', after: 'email',
  });
  expect(changeOf(added[0]!, 'customerConfirmNote')).toMatchObject({
    before: '电话确认', after: '邮件确认',
  });
  expect(changeOf(added[0]!, 'customerConfirmFiles')).toMatchObject({
    before: ['客户回签.pdf'], after: [],
  });

  before = await logRows(connection);
  const noReason = await admin.fetch(`${PATH}/${id}/customer-confirmation`, write({}, 'DELETE'));
  expect(noReason.status, '清除不带原因必须被拒').toBe(400);
  expect(await logRows(connection)).toHaveLength(before.length);
  const blankReason = await admin.fetch(`${PATH}/${id}/customer-confirmation`, write({
    reason: '   ',
  }, 'DELETE'));
  expect(blankReason.status, '只有空白的原因也要被拒').toBe(400);
  const still = await jsonOf(await admin.fetch(`${PATH}/${id}`, get()));
  expect(still.customerConfirmMethod).toBe('email');

  before = await logRows(connection);
  const cleared = await admin.fetch(`${PATH}/${id}/customer-confirmation`, write({
    reason: '登记错了，重新确认',
  }, 'DELETE'));
  expect(cleared.status, `清除失败：${await cleared.clone().text()}`).toBe(200);
  expect(await jsonOf(cleared)).toMatchObject({
    customerConfirmedAt: null,
    customerConfirmMethod: null,
    customerConfirmNote: null,
    customerConfirmedById: null,
    customerConfirmedBy: null,
  });
  added = addedLogs(before, await logRows(connection), id);
  expect(added).toHaveLength(1);
  expect(added[0]).toMatchObject({
    action: 'clearCustomerConfirm', reason: '登记错了，重新确认',
  });
  expect(changeOf(added[0]!, 'customerConfirmMethod')).toMatchObject({
    before: 'email', after: null,
  });
  expect(changeOf(added[0]!, 'customerConfirmNote')).toMatchObject({
    before: '邮件确认', after: null,
  });
}, TIMEOUT);

test('附件带类别能上传、能按类别读回；通用附件与凭据附件互不覆盖', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const genericUploaded = await jsonOf(await upload(admin, '通用附件.pdf'));
  expect(genericUploaded.category).toBeNull();
  const credentialUploaded = await jsonOf(
    await upload(admin, '凭据.pdf', 'customer_confirmation'),
  );
  expect(credentialUploaded.category).toBe('customer_confirmation');

  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 1 }],
    fileIds: [genericUploaded.id],
  });
  const id = String(order.id);
  const registered = await admin.fetch(`${PATH}/${id}/customer-confirmation`, write({
    method: 'written',
    confirmedAt: CONFIRMED_AT,
    note: '',
    fileIds: [credentialUploaded.id],
  }));
  expect(registered.status, `登记挂凭据失败：${await registered.clone().text()}`).toBe(200);
  const detail = await jsonOf(await admin.fetch(`${PATH}/${id}`, get()));
  const files = (detail.files ?? []) as Row[];
  expect(files.map((file) => ({
    id: file.id, name: file.name, category: file.category,
  })).sort((a, b) => String(a.name).localeCompare(String(b.name)))).toEqual([
    { id: credentialUploaded.id, name: '凭据.pdf', category: 'customer_confirmation' },
    { id: genericUploaded.id, name: '通用附件.pdf', category: null },
  ].sort((a, b) => String(a.name).localeCompare(String(b.name))));
  expect(files.find((file) => file.id === credentialUploaded.id)?.category)
    .toBe('customer_confirmation');
  expect(files.find((file) => file.id === genericUploaded.id)?.category).toBeNull();
}, TIMEOUT);

test('没有 submit 权限的会话：登记、清除、撤回提交都 403，不改数据', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 1 }],
  });
  const id = String(order.id);
  await submitWithoutConfirmation(admin, id);
  const { session: writer } = await makeRoleUser(
    admin,
    testApp,
    'r134nosubmit',
    [{
      resource: { type: 'composite', id: 'salesOrders' },
      actions: [{ action: 'view' }, { action: 'create' }, { action: 'update' }],
    }],
  );

  const registered = await writer.fetch(`${PATH}/${id}/customer-confirmation`, write({
    method: 'wechat', confirmedAt: CONFIRMED_AT,
  }));
  expect(registered.status, `无 submit 登记应 403：${await registered.clone().text()}`).toBe(403);
  const cleared = await writer.fetch(`${PATH}/${id}/customer-confirmation`, write({
    reason: '没有权限也要先 403',
  }, 'DELETE'));
  expect(cleared.status, `无 submit 清除应 403：${await cleared.clone().text()}`).toBe(403);
  const withdrawn = await writer.fetch(`${PATH}/${id}/withdraw-submit`, write({
    reason: '没有权限也要先 403',
  }));
  expect(withdrawn.status, `无 submit 撤回应 403：${await withdrawn.clone().text()}`).toBe(403);
  const detail = await jsonOf(await admin.fetch(`${PATH}/${id}`, get()));
  expect(detail.customerConfirmMethod).toBeNull();
  expect(detail.status).toBe('ordered');
}, TIMEOUT);

test('登记内容不合法（方式码不在固定清单里）返回 422 且不改单据', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const item = await createItem(connection);
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: item, qty: 1 }],
  });
  const id = String(order.id);
  const response = await admin.fetch(`${PATH}/${id}/customer-confirmation`, write({
    method: 'fax',
    confirmedAt: CONFIRMED_AT,
  }));
  expect(response.status, `非法方式应 422：${await response.clone().text()}`).toBe(422);
  expect((await jsonOf(response)).error?.reason).toBe('ORDER_CUSTOMER_CONFIRM_INVALID');
  const stored = await connection.query.selectFrom('salesOrders').selectAll()
    .where('id', '=', id).executeTakeFirstOrThrow();
  expect(stored.customerConfirmMethod).toBeNull();
}, TIMEOUT);
