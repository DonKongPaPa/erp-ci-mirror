// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createPartner, unique } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R019-06：物料「设为隐藏」（用户 2026-12-13 答「做（默认）」）。
 *
 * 口径：隐藏 = 列表与选择器里默认不出现；停用 = 禁止新引用。隐藏不改变引用校验，
 * 隐藏物料仍按 id 读详情，历史单据照常带出。真 Postgres，每条断言从真库或真端点读回。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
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
type JsonBody = Row & {
  items?: Row[];
  error?: { reason?: string };
};
const jsonOf = async (response: Response): Promise<JsonBody> =>
  (await response.json()) as JsonBody;

async function expectStatus(response: Response, status: number): Promise<void> {
  if (response.status !== status) {
    throw new Error(`期望 ${status}，实际 ${response.status}：${await response.text()}`);
  }
}

const createUnit = async (session: TestSession, code: string): Promise<void> => {
  const response = await session.fetch('/units', write({
    code,
    name: `单位${code}`,
  }));
  await expectStatus(response, 201);
};

const createItem = async (
  session: TestSession,
  unitCode: string,
  extra: Row = {},
): Promise<Row> => {
  const response = await session.fetch('/items', write({
    name: `物料${unique('N')}`,
    itemType: 'material',
    unitCode,
    ...extra,
  }));
  await expectStatus(response, 201);
  return await jsonOf(response);
};

const idsOf = (page: JsonBody): string[] =>
  (page.items ?? []).map((row) => String(row.id)).sort();

/** 只持 items.view 的账号：仓管角色的种子授权只有这一个物料动作。 */
const makeItemsViewer = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
): Promise<TestSession> => {
  const username = unique('r01906viewer');
  const password = 'R019-06-viewer-123!';
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password,
    roleScopes: { app: ['warehouse'] },
  }));
  expect(created.status).toBe(201);
  return await signIn(testApp, { username, password });
};

test('R019-06 验收1/2/3/7: 隐藏的默认值与三态筛选；列表与选项端点默认排除，详情仍可读', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);
  const visibleItem = await createItem(admin, unitCode);
  const hiddenItem = await createItem(admin, unitCode);
  const hiddenId = String(hiddenItem.id);
  const visibleId = String(visibleItem.id);

  // 新建路径：不传 hidden 就是 false，库里的列也有默认值。
  expect(visibleItem.hidden).toBe(false);
  expect(hiddenItem.hidden).toBe(false);
  const stored = await connection
    .repository<Row>('items')
    .findOne({ filter: { id: hiddenId } });
  expect(stored?.hidden).toBe(false);

  // 更新路径：PATCH 收 true，响应与真库都变。
  const hidden = await admin.fetch(
    `/items/${hiddenId}`,
    write({ hidden: true }, 'PATCH'),
  );
  await expectStatus(hidden, 200);
  expect((await jsonOf(hidden)).hidden).toBe(true);
  const afterHide = await connection
    .repository<Row>('items')
    .findOne({ filter: { id: hiddenId } });
  expect(afterHide?.hidden).toBe(true);

  const all = async (query: string): Promise<JsonBody> =>
    await jsonOf(await admin.fetch(`/items?pageSize=100&${query}`, get()));

  // 默认（不传 hidden）= 只看未隐藏；三态各自有对照行，删掉筛选条件必红。
  const defaults = await all('status=active');
  expect(idsOf(defaults)).toEqual([visibleId]);
  const onlyHidden = await all('status=active&hidden=true');
  expect(idsOf(onlyHidden)).toEqual([hiddenId]);
  const onlyVisible = await all('status=active&hidden=false');
  expect(idsOf(onlyVisible)).toEqual([visibleId]);
  const both = await all('status=active&hidden=all');
  expect(idsOf(both)).toEqual([hiddenId, visibleId].sort());
  // 与既有筛选叠加：按类型筛仍然生效。
  const byType = await all('status=active&hidden=all&itemType=material');
  expect(idsOf(byType)).toEqual([hiddenId, visibleId].sort());
  // 取值不合法是 400，不是静默忽略。
  await expectStatus(
    await admin.fetch('/items?hidden=maybe', get()),
    400,
  );

  // 列表端点被单据表单当作物料来源（现为 items?status=active）：默认也不出现隐藏物料。
  const documentPicker = await jsonOf(
    await admin.fetch('/items?status=active&page=1&pageSize=100', get()),
  );
  expect(idsOf(documentPicker)).toEqual([visibleId]);

  // 专门的选择器端点默认排除隐藏物料。
  const options = await jsonOf(
    await admin.fetch('/items/options?pageSize=100', get()),
  );
  expect(idsOf(options)).toEqual([visibleId]);

  // 按 id 读详情不受影响，响应带上 hidden。
  const detail = await admin.fetch(`/items/${hiddenId}`, get());
  await expectStatus(detail, 200);
  expect((await jsonOf(detail)).hidden).toBe(true);

  // 取消隐藏后，默认列表与选项端点重新出现。
  const unhidden = await admin.fetch(
    `/items/${hiddenId}`,
    write({ hidden: false }, 'PATCH'),
  );
  await expectStatus(unhidden, 200);
  expect((await jsonOf(unhidden)).hidden).toBe(false);
  expect(idsOf(await all('status=active'))).toEqual([hiddenId, visibleId].sort());
  const optionsAgain = await jsonOf(
    await admin.fetch('/items/options?pageSize=100', get()),
  );
  expect(idsOf(optionsAgain)).toEqual([hiddenId, visibleId].sort());
});

test('R019-06 验收4: 只持 items.view 的账号读得到、改不了隐藏，直接 PATCH 403', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);
  const item = await createItem(admin, unitCode);
  const id = String(item.id);
  const viewer = await makeItemsViewer(admin, testApp);

  // 前置：这个账号确实能读物料，403 不是「没授权读」的副作用。
  await expectStatus(await viewer.fetch('/items', get()), 200);
  await expectStatus(await viewer.fetch(`/items/${id}`, get()), 200);

  for (const body of [{ hidden: true }, { hidden: false }]) {
    await expectStatus(
      await viewer.fetch(`/items/${id}`, write(body, 'PATCH')),
      403,
    );
  }
  const stored = await jsonOf(await admin.fetch(`/items/${id}`, get()));
  expect(stored.hidden).toBe(false);
});

test('R019-06 验收5: 隐藏不拦引用，停用仍按原规则拦；已停用行只改 hidden 也放行', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);
  const supplier = await createPartner(admin, { isSupplier: true });
  const supplierId = String(supplier.id);
  const hiddenActive = await createItem(admin, unitCode);
  const inactive = await createItem(admin, unitCode);
  const inactiveId = String(inactive.id);

  const hide = await admin.fetch(
    `/items/${String(hiddenActive.id)}`,
    write({ hidden: true }, 'PATCH'),
  );
  await expectStatus(hide, 200);
  const deactivate = await admin.fetch(
    `/items/${inactiveId}`,
    write({ status: 'inactive' }, 'PATCH'),
  );
  await expectStatus(deactivate, 200);

  const quote = (itemId: string): Promise<Response> =>
    admin.fetch('/supplier-quotations', write({
      supplierId,
      itemId,
      taxIncludedPrice: 1,
    }));

  // 隐藏且在用：仍能被新单据引用 —— 隐藏不参与 item-inactive 校验。
  await expectStatus(await quote(String(hiddenActive.id)), 201);

  // 停用的物料（不论隐藏与否）仍按原规则 422。
  const refused = await quote(inactiveId);
  await expectStatus(refused, 422);
  expect((await jsonOf(refused)).error?.reason).toBe('ITEM_INACTIVE');
  const hiddenInactive = await admin.fetch(
    `/items/${inactiveId}`,
    write({ hidden: true }, 'PATCH'),
  );
  await expectStatus(hiddenInactive, 200);
  expect((await jsonOf(hiddenInactive)).hidden).toBe(true);
  const stillRefused = await quote(inactiveId);
  await expectStatus(stillRefused, 422);
  expect((await jsonOf(stillRefused)).error?.reason).toBe('ITEM_INACTIVE');

  // 已停用行只改隐藏：放行；改成其它字段仍按不变量 5 拒绝。
  const unhideInactive = await admin.fetch(
    `/items/${inactiveId}`,
    write({ hidden: false }, 'PATCH'),
  );
  await expectStatus(unhideInactive, 200);
  const renameInactive = await admin.fetch(
    `/items/${inactiveId}`,
    write({ name: '停用后改名' }, 'PATCH'),
  );
  await expectStatus(renameInactive, 422);
  expect((await jsonOf(renameInactive)).error?.reason).toBe('ITEM_INACTIVE');
});
