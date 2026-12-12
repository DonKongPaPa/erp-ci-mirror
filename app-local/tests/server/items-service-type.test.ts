// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createOrder, createWarehouse, get, jsonOf, unique, write } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-ITM-025 验收 9：服务类物品能建、能按类型筛、能进销售订单行；
 * 进 BOM 配件行或入库单行被拒 422 ITEM_TYPE_INVALID。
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
  itemType: string,
): Promise<Row> {
  return await expectStatus(
    await admin.fetch('/items', write({
      name: `${itemType}-${unique('N')}`,
      itemType,
      unitCode,
    })),
    201,
  );
}

test('RS-ITM-025：服务类物品可建、可按类型筛、可进销售订单行', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await expectStatus(
    await admin.fetch('/units', write({ code: unitCode, name: '单位' })),
    201,
  );
  const service = await createItem(admin, unitCode, 'service');
  expect(service.itemType).toBe('service');
  // 对照组：没有它，itemType 过滤整个删掉也照样绿。
  const material = await createItem(admin, unitCode, 'material');
  expect(material.itemType).toBe('material');

  const ids = (body: Row): string[] => (body.items ?? []).map((row) => String(row.id));
  const filteredService = await jsonOf(await admin.fetch('/items?itemType=service', get()));
  expect(ids(filteredService)).toContain(String(service.id));
  expect(ids(filteredService)).not.toContain(String(material.id));
  expect(filteredService.items?.every((row) => row.itemType === 'service')).toBe(true);

  const filteredMaterial = await jsonOf(await admin.fetch('/items?itemType=material', get()));
  expect(ids(filteredMaterial)).toContain(String(material.id));
  expect(ids(filteredMaterial)).not.toContain(String(service.id));
  expect(filteredMaterial.items?.every((row) => row.itemType === 'material')).toBe(true);

  const unfiltered = await jsonOf(await admin.fetch('/items?pageSize=100', get()));
  expect(ids(unfiltered)).toContain(String(service.id));
  expect(ids(unfiltered)).toContain(String(material.id));

  // 服务类物品能进销售订单行。
  const order = await createOrder(admin, 'sales', {
    lines: [{ itemId: service.id, qty: 2 }],
  });
  expect(order.id).toBeTruthy();
}, 60_000);

test('RS-ITM-025：服务类物品不能进 BOM 配件行与入库单行', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const unitCode = unique('U');
  await expectStatus(
    await admin.fetch('/units', write({ code: unitCode, name: '单位' })),
    201,
  );
  const service = await createItem(admin, unitCode, 'service');
  const product = await createItem(admin, unitCode, 'product');

  const bom = await admin.fetch('/boms', write({
    version: 'V1',
    productId: product.id,
    effectiveFrom: '2026-01-01',
    lines: [{ itemId: service.id, qty: 1 }],
  }));
  expect(bom.status).toBe(422);
  expect((await jsonOf(bom)).error?.reason).toBe('ITEM_TYPE_INVALID');

  const warehouse = await createWarehouse(admin);
  const inbound = await admin.fetch('/stock-docs', write({
    docType: 'in',
    reason: 'purchase_receipt',
    lines: [{ itemId: service.id, warehouseId: warehouse.id, qty: 1 }],
  }));
  expect(inbound.status).toBe(422);
  expect((await jsonOf(inbound)).error?.reason).toBe('ITEM_TYPE_INVALID');
}, 60_000);
