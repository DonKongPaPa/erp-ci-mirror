// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { encodeAuthorizationTitle } from '@nocobase/authorization/core';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-019 复刻补齐 第 2 条：物品详情的四段往来摘要。
 * 真端点、真 Postgres；单据行与流水直接写库（它们是既有单据的表，本片只读），
 * 物品与 BOM 走真端点。四段按各自动作裁：没有对应读动作就回空数组，不报 403。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
type Row = Record<string, unknown>;
const PASSWORD = 'R019-relations-123!';

async function expectStatus(response: Response, status: number): Promise<Row> {
  const body = await jsonOf(response);
  if (response.status !== status) {
    throw new Error(`期望 ${status}，实际 ${response.status}：${JSON.stringify(body)}`);
  }
  return body;
}

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<TestSession> {
  const username = unique('r019rel');
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
}

test('R-019 复刻补齐 第 2 条：物品往来四段按动作裁，缺权不报 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unit = unique('U');
  await expectStatus(await admin.fetch('/units', write({ code: unit, name: '单位' })), 201);

  const createItem = async (itemType: 'material' | 'product'): Promise<Row> =>
    await expectStatus(await admin.fetch('/items', write({
      name: unique('物料'),
      itemType,
      unitCode: unit,
    })), 201);

  const product = await createItem('product');
  const material = await createItem('material');
  const productId = String(product.id);
  const materialId = String(material.id);
  const now = new Date();
  const at = '2026-11-30T08:00:00.000Z';

  await connection.query.insertInto('purchaseOrders').values({
    id: 'RELP-PO-1', orderNo: 'PO-1', supplierId: 'SUP-PLACEHOLDER',
    orderDate: '2026-01-02', createdById: 'root', createdAt: now, updatedAt: now,
  }).execute();
  await connection.query.insertInto('purchaseOrderLines').values({
    id: 'RELP-POL-1', orderId: 'RELP-PO-1', itemId: materialId, qty: 2, price: 10,
  }).execute();
  await connection.query.insertInto('salesOrders').values({
    id: 'RELP-SO-1', orderNo: 'SO-1', customerId: 'CUS-PLACEHOLDER',
    orderDate: '2026-01-03', createdById: 'root', createdAt: now, updatedAt: now,
  }).execute();
  await connection.query.insertInto('salesOrderLines').values({
    id: 'RELP-SOL-1', orderId: 'RELP-SO-1', itemId: materialId, qty: 3, price: 7.5,
  }).execute();
  await connection.query.insertInto('stockTransactions').values({
    id: 'RELP-ST-1', docId: 'RELP-DOC-1', docLineId: 'RELP-DL-1', docNo: 'SD-1',
    itemId: materialId, warehouseId: 'WH-1', batchNo: 'B-1',
    qtyDelta: 2, balanceAfter: 5, at, byUserId: 'root',
  }).execute();
  await connection.query.insertInto('boms').values({
    id: 'RELP-BOM-1', docNo: 'BOM-1', version: 'A', productId,
    isDefault: true, effectiveFrom: '2026-01-01', dailyOutput: 100,
    createdById: 'root', createdAt: now, updatedAt: now,
  }).execute();
  await connection.query.insertInto('bomLines').values({
    id: 'RELP-BOML-1', bomId: 'RELP-BOM-1', lineNo: 1, itemId: materialId, qty: 1,
  }).execute();

  const relationsOf = async (session: TestSession, id: string): Promise<Row> =>
    await expectStatus(await session.fetch(`/items/${id}/relations`, get()), 200);

  const adminRows = await relationsOf(admin, materialId);
  expect(adminRows.purchases).toEqual([{
    orderNo: 'PO-1', orderDate: '2026-01-02', qty: 2, amount: 20,
  }]);
  expect(adminRows.sales).toEqual([{
    orderNo: 'SO-1', orderDate: '2026-01-03', qty: 3, amount: 22.5,
  }]);
  expect(adminRows.stockTransactions).toEqual([{
    docNo: 'SD-1', at, qtyDelta: 2, balanceAfter: 5,
  }]);
  expect(adminRows.boms).toEqual([]);
  // BOM 页签按成品 id 查：这张 BOM 的成品是另一个物品。
  const productRows = await relationsOf(admin, productId);
  expect(productRows.boms).toEqual([{
    docNo: 'BOM-1', version: 'A', isDefault: true, dailyOutput: 100,
  }]);
  expect(productRows.purchases).toEqual([]);
  // 摘要不带往来单位名称与联系方式：整份回包不出现夹具里的占位单位标识。
  expect(JSON.stringify(adminRows)).not.toContain('SUP-PLACEHOLDER');
  expect(JSON.stringify(adminRows)).not.toContain('CUS-PLACEHOLDER');

  // 采购角色有 items.view 与 purchaseOrders.view，也有 viewPrice：金额照常出现。
  const purchase = await makeRoleUser(admin, testApp, 'purchase');
  const purchaseRows = await relationsOf(purchase, materialId);
  expect(purchaseRows.purchases).toHaveLength(1);
  expect((purchaseRows.purchases as Row[])[0]?.amount).toBe(20);
  expect(purchaseRows.sales).toEqual([]);
  expect(purchaseRows.stockTransactions).toEqual([]);
  expect(purchaseRows.boms).toEqual([]);

  // 有订单读、没有 viewPrice：段照常回，金额回 null。没有既有种子角色，临时建一份权限集。
  const noPriceKey = unique('r019noprice');
  const nowForKey = new Date();
  await connection.query
    .insertInto('authorizationPermissionSets')
    .values({
      id: randomUUID(),
      key: noPriceKey,
      title: encodeAuthorizationTitle({
        key: `permissionSets.${noPriceKey}`,
        ns: 'app',
      }),
      grants: JSON.stringify([
        { resource: { type: 'composite', id: 'items' }, actions: [{ action: 'view' }] },
        {
          resource: { type: 'composite', id: 'purchaseOrders' },
          actions: [{ action: 'view' }],
        },
      ]),
      createdAt: nowForKey,
      updatedAt: nowForKey,
    })
    .execute();
  const noPriceUsername = unique('r019noprice');
  const noPriceCreated = await admin.fetch('/users', write({
    name: '编造的姓名',
    username: noPriceUsername,
    email: `${noPriceUsername.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [noPriceKey] },
  }));
  expect(noPriceCreated.status, `建用户失败：${await noPriceCreated.clone().text()}`)
    .toBe(201);
  const noPrice = await signIn(testApp, {
    username: noPriceUsername,
    password: PASSWORD,
  });
  const noPriceRows = await relationsOf(noPrice, materialId);
  expect(noPriceRows.purchases).toHaveLength(1);
  expect((noPriceRows.purchases as Row[])[0]?.amount).toBeNull();
  expect(noPriceRows.sales).toEqual([]);

  // 没有 items.view 的角色在授权层就被拒，回包不含四段键。
  const staff = await makeRoleUser(admin, testApp, 'staff');
  const denied = await staff.fetch(`/items/${materialId}/relations`, get());
  expect(denied.status).toBe(403);
  expect(await jsonOf(denied)).not.toHaveProperty('purchases');

  const missing = await admin.fetch(`/items/${randomUUID()}/relations`, get());
  expect(missing.status).toBe(404);
});
