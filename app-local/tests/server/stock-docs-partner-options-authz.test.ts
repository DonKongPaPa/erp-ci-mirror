// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createItem } from '../helpers/inventory.js';
import {
  createPartner,
  createWarehouse,
  get,
  jsonOf,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 2026-12-13 界面冒烟 C：仓管打开新建入库页时 `GET /suppliers/options` 回 403。
 *
 * 入库单四种原因里 `purchase_receipt` / `other_in` 要选供应商，`sales_return` 要选客户；
 * 出库单的 `sales_issue` 要选客户，`purchase_return` / `other_out` 要选供应商。
 * 仓管是唯一进出这两张页面的角色，表单默认原因就是 `other_in` / `other_out`（供应商侧）。
 * 修法只加 `suppliers.options` / `customers.options` 两个窄读动作：端点仍只回
 * `id` / `code` / `name`，不授 `suppliers.view` / `customers.view`。
 *
 * 本测试同时钉住：仓管手选单位能建四类带对方的原因（入库两种、出库两种）→ 201；
 * 仓管仍读不了供应商/客户的列表与详情，仍读不了也写不了采购订单。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R096-wh-options-123!';
const TIMEOUT = 30_000;

const makeWarehouseUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
): Promise<TestSession> => {
  const username = unique('whopt');
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    // 用种子里真实的 warehouse 角色，不是临时拼一份授权：验的是新种子补上的动作。
    roleScopes: { app: ['warehouse'] },
  }));
  expect(created.status, `建仓管账号失败：${await created.clone().text()}`).toBe(201);
  return await signIn(testApp, { username, password: PASSWORD });
};

const keysOf = (row: Row): string[] => Object.keys(row).sort();

test('仓管能读往来单位选项、手选单位建出入库单；列表与详情仍 403，采购订单仍读写不了', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouse = await makeWarehouseUser(admin, testApp);
  const supplier = await createPartner(admin, { isSupplier: true });
  const customer = await createPartner(admin, { isCustomer: true });
  const warehouseRow = await createWarehouse(admin);
  const itemId = await createItem(connection);

  // 窄端点：200，每个对象只有 id / code / name；新建入库页要选的那一家在里面。
  const supplierOptions = await warehouse.fetch('/suppliers/options?page=1&pageSize=100', get());
  expect(supplierOptions.status, `仓管读供应商选项失败：${await supplierOptions.clone().text()}`).toBe(200);
  const supplierItems = ((await jsonOf(supplierOptions)).items ?? []) as Row[];
  expect(supplierItems.map((row) => String(row.id))).toContain(String(supplier.id));
  for (const row of supplierItems) {
    expect(keysOf(row), '供应商选项只该回三列').toEqual(['code', 'id', 'name']);
  }

  const customerOptions = await warehouse.fetch('/customers/options?page=1&pageSize=100', get());
  expect(customerOptions.status, `仓管读客户选项失败：${await customerOptions.clone().text()}`).toBe(200);
  const customerItems = ((await jsonOf(customerOptions)).items ?? []) as Row[];
  expect(customerItems.map((row) => String(row.id))).toContain(String(customer.id));
  for (const row of customerItems) {
    expect(keysOf(row), '客户选项只该回三列').toEqual(['code', 'id', 'name']);
  }

  // 仍是窄读：列表与详情不给。
  expect((await warehouse.fetch('/suppliers', get())).status, '仓管不该读到供应商列表').toBe(403);
  expect((await warehouse.fetch(`/suppliers/${String(supplier.id)}`, get())).status, '仓管不该读到供应商详情').toBe(403);
  expect((await warehouse.fetch('/customers', get())).status, '仓管不该读到客户列表').toBe(403);
  expect((await warehouse.fetch(`/customers/${String(customer.id)}`, get())).status, '仓管不该读到客户详情').toBe(403);
  // 采购订单的读与写都不给。
  expect((await warehouse.fetch('/purchase-orders', get())).status, '仓管不该读到采购订单').toBe(403);
  expect((await warehouse.fetch('/purchase-orders', write({}))).status, '仓管不该写采购订单').toBe(403);

  // 手选单位建单：入库的采购入库 / 销售退货，出库的销售出库 / 采购退货。
  const createDoc = async (docType: 'in' | 'out', reason: string, partnerId: unknown): Promise<Row> => {
    const response = await warehouse.fetch('/stock-docs', write({
      docType,
      reason,
      partnerId,
      lines: [{ itemId, warehouseId: String(warehouseRow.id), qty: 1 }],
    }));
    expect(response.status, `仓管用 ${reason} 建单失败：${await response.clone().text()}`).toBe(201);
    return await jsonOf(response);
  };

  const purchaseReceipt = await createDoc('in', 'purchase_receipt', supplier.id);
  expect(purchaseReceipt.partnerId).toBe(String(supplier.id));
  expect(purchaseReceipt.partner).toMatchObject({ id: supplier.id, code: supplier.code, name: supplier.name });

  const salesReturn = await createDoc('in', 'sales_return', customer.id);
  expect(salesReturn.partnerId).toBe(String(customer.id));
  expect(salesReturn.partner).toMatchObject({ id: customer.id, code: customer.code, name: customer.name });

  const salesIssue = await createDoc('out', 'sales_issue', customer.id);
  expect(salesIssue.partnerId).toBe(String(customer.id));
  expect(salesIssue.partner).toMatchObject({ id: customer.id, code: customer.code, name: customer.name });

  const purchaseReturn = await createDoc('out', 'purchase_return', supplier.id);
  expect(purchaseReturn.partnerId).toBe(String(supplier.id));
  expect(purchaseReturn.partner).toMatchObject({ id: supplier.id, code: supplier.code, name: supplier.name });

  // 对照：root 仍能读列表与详情（新动作不改变原有 view 路径）。
  expect((await admin.fetch('/suppliers', get())).status).toBe(200);
  expect((await admin.fetch(`/suppliers/${String(supplier.id)}`, get())).status).toBe(200);
  expect((await admin.fetch('/customers', get())).status).toBe(200);
  expect((await admin.fetch(`/customers/${String(customer.id)}`, get())).status).toBe(200);
}, TIMEOUT);
