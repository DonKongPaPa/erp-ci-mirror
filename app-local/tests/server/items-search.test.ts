// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-ITM-003：物品关键字搜索与旧系统对齐，`q` 同时匹配商品条码；
 * 同一物品只出一行（barcode 不唯一，但结果按物品去重）。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
type Row = Record<string, unknown>;

async function expectStatus(response: Response, status: number): Promise<Row> {
  const body = await jsonOf(response);
  if (response.status !== status) {
    throw new Error(`期望 ${status}，实际 ${response.status}：${JSON.stringify(body)}`);
  }
  return body;
}

async function createItem(
  admin: TestSession,
  unitCode: string,
  overrides: Row,
): Promise<Row> {
  return await expectStatus(
    await admin.fetch('/items', write({
      name: unique('物料'),
      itemType: 'material',
      unitCode,
      ...overrides,
    })),
    201,
  );
}

async function search(admin: TestSession, q: string): Promise<Row> {
  return await expectStatus(
    await admin.fetch(`/items?q=${encodeURIComponent(q)}&page=1&pageSize=20`, get()),
    200,
  );
}

test('RS-ITM-003：条码能被 q 搜到，编码与名称照旧，结果不重复', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U');
  await expectStatus(await admin.fetch('/units', write({ code: unit, name: '单位' })), 201);

  const sharedBarcode = unique('BAR');
  const first = await createItem(admin, unit, {
    barcode: sharedBarcode,
    spec: '规格甲',
  });
  const second = await createItem(admin, unit, {
    barcode: sharedBarcode,
    spec: '规格乙',
  });
  const third = await createItem(admin, unit, {
    barcode: unique('BAR'),
    spec: '规格丙',
  });

  const byBarcode = await search(admin, sharedBarcode.toLowerCase());
  const ids = (byBarcode.items as Row[]).map((row) => String(row.id));
  expect(ids.sort()).toEqual([String(first.id), String(second.id)].sort());
  expect(new Set(ids).size, '同一物品不能重复出行').toBe(ids.length);

  // 编码与名称仍是原来的匹配口径。
  const byCode = await search(admin, String(third.code));
  expect((byCode.items as Row[]).map((row) => String(row.id))).toContain(
    String(third.id),
  );
  const byName = await search(admin, String(third.name));
  expect((byName.items as Row[]).map((row) => String(row.id))).toContain(
    String(third.id),
  );
});
