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
 * 复刻补齐 第 1 条（R-019）：物品列表当前库存列与库存状况/展示状态筛选。
 * 当前库存归 inventory:stockView，craft 只有 items.view —— 没有库存读权限的人
 * 回包里不能出现 currentStock / stockStatus 键。虚构编码与数量，不含客户数据。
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
const expectStatus = async (response: Response, status: number): Promise<void> => {
  if (response.status !== status) {
    throw new Error(`期望 ${status}，实际 ${response.status}：${await response.text()}`);
  }
};

const makeUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<TestSession> => {
  const username = unique('r019s');
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: 'R019-stock-123!',
    roleScopes: { app: [role] },
  }));
  await expectStatus(created, 201);
  return await signIn(testApp, {
    username,
    password: 'R019-stock-123!',
  });
};

test('R-019 复刻补齐：当前库存按 stockView 裁列，库存状况与展示状态可筛选', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await createUnit(admin, unitCode);

  const low = await createItem(admin, unitCode, { stockMin: 5, stockMax: 10, status: 'active' });
  const zero = await createItem(admin, unitCode, { stockMin: 0, stockMax: 100, status: 'active' });
  const negative = await createItem(admin, unitCode, { stockMin: 0, stockMax: 100, status: 'active' });
  const hidden = await createItem(admin, unitCode, { stockMin: 0, stockMax: 100 });
  const deactivated = await admin.fetch(
    `/items/${String(hidden.id)}`,
    write({ status: 'inactive' }, 'PATCH'),
  );
  await expectStatus(deactivated, 200);

  const warehouseId = randomUUID();
  await connection.query.insertInto('stock_balances').values({
    item_id: String(low.id), warehouse_id: warehouseId, batch_no: '', qty: 3,
  }).execute();
  // R-086 第三批复刻：负库存单独一档；正常业务不会产生，直接写一条余额造出该形状。
  await connection.query.insertInto('stock_balances').values({
    item_id: String(negative.id), warehouse_id: randomUUID(), batch_no: '', qty: -2,
  }).execute();

  // 无库存读权限：craft 有 items.view，回包里两个键都不出现。
  const craft = await makeUser(admin, testApp, 'craft');
  const craftResponse = await craft.fetch('/items?pageSize=100', get());
  await expectStatus(craftResponse, 200);
  const craftRows = (await jsonOf(craftResponse)).items ?? [];
  expect(craftRows.length).toBeGreaterThan(0);
  for (const row of craftRows) {
    expect(row).not.toHaveProperty('currentStock');
    expect(row).not.toHaveProperty('stockStatus');
  }

  // 没有库存读授权的身份带 stockStatus 打接口：筛选不能成为探针，结果要与不带筛选一致，
  // 回包里仍不出现 stockStatus / currentStock。
  const craftProbe = await craft.fetch('/items?stockStatus=belowMin&pageSize=100', get());
  await expectStatus(craftProbe, 200);
  const probeRows = (await jsonOf(craftProbe)).items ?? [];
  expect(probeRows.map((row) => String(row.id)).sort())
    .toEqual(craftRows.map((row) => String(row.id)).sort());
  for (const row of probeRows) {
    expect(row).not.toHaveProperty('stockStatus');
    expect(row).not.toHaveProperty('currentStock');
  }

  // 有库存读权限的 root：库存数与状态按上下限派生。
  const adminResponse = await admin.fetch('/items?pageSize=100', get());
  await expectStatus(adminResponse, 200);
  const rows = (await jsonOf(adminResponse)).items ?? [];
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  expect(byId.get(String(low.id))).toMatchObject({ currentStock: 3, stockStatus: 'belowMin' });
  expect(byId.get(String(zero.id))).toMatchObject({ currentStock: 0, stockStatus: 'normal' });
  expect(byId.get(String(negative.id))).toMatchObject({
    currentStock: -2,
    stockStatus: 'negative',
  });
  expect(byId.has(String(hidden.id))).toBe(true);

  // 两个筛选与旧 status 参数并存。
  const below = await admin.fetch('/items?stockStatus=belowMin&pageSize=100', get());
  await expectStatus(below, 200);
  const belowRows = (await jsonOf(below)).items ?? [];
  expect(belowRows.map((row) => String(row.id))).toContain(String(low.id));
  expect(belowRows.map((row) => String(row.id))).not.toContain(String(hidden.id));

  const negativeRows = (await jsonOf(
    await admin.fetch('/items?stockStatus=negative&pageSize=100', get()),
  )).items ?? [];
  expect(negativeRows.map((row) => String(row.id))).toContain(String(negative.id));
  expect(negativeRows.map((row) => String(row.id))).not.toContain(String(low.id));
  expect(negativeRows.map((row) => String(row.id))).not.toContain(String(zero.id));

  const inactive = await admin.fetch('/items?displayStatus=inactive&pageSize=100', get());
  await expectStatus(inactive, 200);
  const inactiveRows = (await jsonOf(inactive)).items ?? [];
  expect(inactiveRows.map((row) => String(row.id))).toContain(String(hidden.id));
  expect(inactiveRows.map((row) => String(row.id))).not.toContain(String(low.id));

  const legacy = await admin.fetch('/items?status=active&pageSize=100', get());
  await expectStatus(legacy, 200);
  expect((await jsonOf(legacy)).items?.map((row) => String(row.id))).toContain(String(low.id));
});

async function createUnit(session: TestSession, code: string): Promise<void> {
  const response = await session.fetch('/units', write({ code, name: `单位${code}`, decimals: 0 }));
  await expectStatus(response, 201);
}

async function createItem(
  session: TestSession,
  unitCode: string,
  extra: Row,
): Promise<Row> {
  const response = await session.fetch('/items', write({
    name: unique('物料'),
    itemType: 'material',
    unitCode,
    ...extra,
  }));
  await expectStatus(response, 201);
  return await jsonOf(response);
}
