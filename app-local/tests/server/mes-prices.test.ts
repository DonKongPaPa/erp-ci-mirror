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
 * R-023 复刻补齐（第三批）RS-MFG-009：工价列表回物料与工序摘要，页面不再显示裸标识；
 * unitPrice 仍只在持 priceView 时出现，没有该动作时整键不出现。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R023-mes-prices-123!';
type Row = Record<string, unknown>;

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<TestSession> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

async function createItem(admin: TestSession, unit: string): Promise<Row> {
  const response = await admin.fetch('/items', write({
    name: unique('工价物料'),
    itemType: 'material',
    unitCode: unit,
  }));
  expect(response.status, `建物料失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

async function createOperation(admin: TestSession): Promise<Row> {
  const response = await admin.fetch('/operations', write({
    code: unique('OP'),
    name: '编造的工价工序',
    sortOrder: 1,
  }));
  expect(response.status, `建工序失败：${await response.clone().text()}`).toBe(201);
  return await jsonOf(response);
}

test('RS-MFG-009: 工价列表回物料与工序摘要；unitPrice 只在 priceView 下出现', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U');
  expect((await admin.fetch('/units', write({ code: unit, name: '单位' }))).status)
    .toBe(201);
  const item = await createItem(admin, unit);
  const operation = await createOperation(admin);
  const saved = await admin.fetch('/operation-prices', write({
    itemId: String(item.id),
    operationId: String(operation.id),
    unitPrice: 12.34,
    note: '编造的工价',
  }));
  expect(saved.status, `建工价失败：${await saved.clone().text()}`).toBe(201);

  const path = `/operation-prices?itemId=${String(item.id)}&operationId=${String(operation.id)}`;
  const finance = await makeRoleUser(admin, testApp, 'r023pricefin', 'finance');
  const shop = await makeRoleUser(admin, testApp, 'r023priceshop', 'production');

  // 持 priceView 的财务看到摘要与价格。
  const financeRow = ((await jsonOf(await finance.fetch(path, get()))).items as Row[])[0]!;
  expect(financeRow.item).toEqual({
    id: String(item.id),
    code: String(item.code),
    name: String(item.name),
    spec: null,
    unitCode: unit,
  });
  expect(financeRow.operation).toEqual({
    id: String(operation.id),
    code: String(operation.code),
    name: '编造的工价工序',
  });
  expect(financeRow.unitPrice).toBe(12.34);

  // 只有 view 的车间同样拿到摘要，但价格整键不出现。
  const shopRow = ((await jsonOf(await shop.fetch(path, get()))).items as Row[])[0]!;
  expect(shopRow.item).toMatchObject({ id: String(item.id), code: String(item.code) });
  expect(shopRow.operation).toMatchObject({ id: String(operation.id), code: String(operation.code) });
  expect(Object.prototype.hasOwnProperty.call(shopRow, 'unitPrice')).toBe(false);

  // 显式索取价格但没 priceView：403 MES_PRICE_FORBIDDEN，不能靠参数绕开。
  const forbidden = await shop.fetch(`${path}&includePrice=true`, get());
  expect(forbidden.status).toBe(403);
  expect((await jsonOf(forbidden)).error?.reason).toBe('MES_PRICE_FORBIDDEN');
});
