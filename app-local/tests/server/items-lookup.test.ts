// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { makeRoleUser } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-020 复刻补齐第三批 RS-INV-005 / R-022 第三批 RS-SAL-003 共用的扫码窄读端点：
 * `GET /api/items/lookup?code=`。按条码或编码**精确**匹配一个物品，只回七键；
 * 查不到 404 ITEM_LOOKUP_NOT_FOUND，多条命中 422 ITEM_LOOKUP_AMBIGUOUS，
 * 授权走 items.view，先授权后读内容。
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
const get = (): RequestInit => ({ method: 'GET', headers: { origin: ORIGIN } });

interface Row { [key: string]: unknown; }
type JsonBody = Row & { item?: Row; error?: { reason: string } };
const jsonOf = async (response: Response): Promise<JsonBody> =>
  (await response.json()) as JsonBody;

const codeOf = async (
  connection: Parameters<typeof createItem>[0],
  itemId: string,
): Promise<string> =>
  String(
    (await connection.repository<Row>('items').findOne({ filter: { id: itemId } }))?.code,
  );

test('按条码与编码精确命中，只回物品七键', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const barcode = unique('BC');
  await connection.query
    .updateTable('items')
    .set({ barcode })
    .where('id', '=', itemId)
    .execute();

  const byBarcode = await jsonOf(
    await admin.fetch(`/items/lookup?code=${encodeURIComponent(barcode)}`, get()),
  );
  expect(byBarcode.item).toMatchObject({ id: itemId, barcode });
  // 七键：不带两个基准价、库存、往来信息。
  expect(Object.keys(byBarcode.item!).sort()).toEqual(
    ['barcode', 'code', 'id', 'name', 'spec', 'status', 'unitCode'],
  );

  const code = await codeOf(connection, itemId);
  const byCode = await jsonOf(
    await admin.fetch(`/items/lookup?code=${encodeURIComponent(code)}`, get()),
  );
  expect(byCode.item).toMatchObject({ id: itemId, code });
});

test('查不到 404 ITEM_LOOKUP_NOT_FOUND；编码前缀不算命中（精确匹配，不做模糊搜索）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const code = await codeOf(connection, itemId);

  const missing = await admin.fetch(`/items/lookup?code=${encodeURIComponent(unique('NOPE'))}`, get());
  expect(missing.status, `查不到应当 404：${await missing.clone().text()}`).toBe(404);
  expect((await jsonOf(missing)).error?.reason).toBe('ITEM_LOOKUP_NOT_FOUND');

  // 精确匹配：编码的一个前缀不是命中。这条是「不做模糊搜索」的钉子。
  const prefix = code.slice(0, Math.max(1, code.length - 1));
  const fuzzy = await admin.fetch(`/items/lookup?code=${encodeURIComponent(prefix)}`, get());
  expect(fuzzy.status, '编码前缀不应当命中').toBe(404);
  expect((await jsonOf(fuzzy)).error?.reason).toBe('ITEM_LOOKUP_NOT_FOUND');
  void itemId;
});

test('一个码指向多个物品：422 ITEM_LOOKUP_AMBIGUOUS', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const first = await createItem(connection);
  const second = await createItem(connection);
  const barcode = unique('DUP');
  for (const itemId of [first, second]) {
    await connection.query
      .updateTable('items')
      .set({ barcode })
      .where('id', '=', itemId)
      .execute();
  }
  const ambiguous = await admin.fetch(
    `/items/lookup?code=${encodeURIComponent(barcode)}`,
    get(),
  );
  expect(ambiguous.status, `多条命中应当 422：${await ambiguous.clone().text()}`).toBe(422);
  expect((await jsonOf(ambiguous)).error?.reason).toBe('ITEM_LOOKUP_AMBIGUOUS');
});

test('先授权后读内容：没有 items.view 的会话 403，码不存在也是 403；没登录 401', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { session: stranger } = await makeRoleUser(
    admin, testApp, 'lookupnoview',
    [{ resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'stockView' }] }],
  );
  // 没有授权时先回 403：查不到的码不能被用来探测物品是否存在。
  const refused = await stranger.fetch(`/items/lookup?code=${encodeURIComponent(unique('NOPE'))}`, get());
  expect(refused.status, `无 items.view 应当 403：${await refused.clone().text()}`).toBe(403);

  const anonymous = await testApp.request(
    `/items/lookup?code=${encodeURIComponent(unique('NOPE'))}`,
  );
  expect(anonymous.status, '没登录应当 401').toBe(401);
  expect(((await anonymous.json()) as JsonBody).error?.reason).toBe('AUTHENTICATION_REQUIRED');
}, 30_000);
