// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createPartner,
  createWarehouse,
  jsonOf,
  makeRoleUser,
  unique,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 行预览与报价单草稿导入的授权（2026-12-04 返工）：
 * 日常开单的人要能用「批量导入」，所以行预览按对应单据的 create 放行，不再要求 root；
 * settings 导入页的主数据整单导入仍只有 root。数据全部编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
  scope: 'test',
});

const ORIGIN = 'http://localhost';
const TIMEOUT = 30_000;
const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const uploadTo = (
  session: TestSession,
  path: string,
  text: string,
): Promise<Response> => {
  const form = new FormData();
  form.append('file', new Blob([text], { type: 'text/csv' }), 'rows.csv');
  return session.fetch(path, { method: 'POST', headers: { origin: ORIGIN }, body: form });
};
const csv = (headers: readonly string[], rows: readonly (readonly string[])[]): string =>
  [headers.join(','), ...rows.map((row) => row.join(','))].join('\r\n');

const grant = (id: string, actions: readonly string[]) => ({
  resource: { type: 'composite', id },
  actions: actions.map((action) => ({ action })),
});

interface Seed {
  readonly itemCode: string;
  readonly warehouseCode: string;
  readonly customerCode: string;
  readonly customerId: string;
}
async function seed(admin: TestSession, connection: DatabaseConnection): Promise<Seed> {
  const itemId = await createItem(connection);
  const item = (await connection.repository<Row>('items').findOne({
    filter: { id: itemId },
  })) as Row;
  const warehouse = await createWarehouse(admin);
  const customer = await createPartner(admin, { isCustomer: true });
  return {
    itemCode: String(item.code),
    warehouseCode: String(warehouse.code),
    customerCode: String(customer.code),
    customerId: String(customer.id),
  };
}

test('行预览：销售订单 create 放行；采购/主数据/报价单没有对应权限仍是 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const data = await seed(admin, connection);
  const { session: sales } = await makeRoleUser(admin, testApp, 'lineauthzsales', [
    grant('salesOrders', ['create']),
  ]);

  const preview = await uploadTo(
    sales,
    '/imports/salesOrderLines/parse?preview=true',
    csv(['itemCode', 'qty'], [[data.itemCode, '2']]),
  );
  expect(preview.status).toBe(201);
  const body = (await jsonOf(preview)) as {
    preview?: { rows: readonly { ids: Record<string, string>; issues: readonly unknown[] }[] };
  };
  expect(body.preview?.rows[0]?.ids.itemId).toBeTruthy();
  expect(body.preview?.rows[0]?.issues).toEqual([]);

  // 采购订单 create 没见过销售订单的 create：不串用。
  expect((await uploadTo(
    sales,
    '/imports/purchaseOrderLines/parse?preview=true',
    csv(['itemCode', 'qty'], [[data.itemCode, '2']]),
  )).status).toBe(403);
  // settings 导入页的主数据整单导入仍只有 root。
  expect((await uploadTo(
    sales,
    '/imports/items/parse',
    csv(['name', 'unitCode'], [['样例', 'PCS']]),
  )).status).toBe(403);
  // 报价单草稿导入要 quotations.create。
  expect((await uploadTo(
    sales,
    '/imports/quotations/parse',
    csv(['customerCode', 'itemCode', 'qty'], [[data.customerCode, data.itemCode, '1']]),
  )).status).toBe(403);
}, TIMEOUT);

test('行预览：采购订单 create 放行，只有 view 的账号 403', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const data = await seed(admin, connection);
  const { session: buyer } = await makeRoleUser(admin, testApp, 'lineauthzbuyer', [
    grant('purchaseOrders', ['create']),
  ]);
  const { session: viewer } = await makeRoleUser(admin, testApp, 'lineauthzviewer', [
    grant('purchaseOrders', ['view']),
  ]);
  const path = '/imports/purchaseOrderLines/parse?preview=true';
  const text = csv(['itemCode', 'qty'], [[data.itemCode, '1']]);
  expect((await uploadTo(buyer, path, text)).status).toBe(201);
  expect((await uploadTo(viewer, path, text)).status).toBe(403);
}, TIMEOUT);

test('行预览：入库明细按 inventory.stockWrite 放行，只有 stockView 403', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const data = await seed(admin, connection);
  const { session: keeper } = await makeRoleUser(admin, testApp, 'lineauthzkeeper', [
    grant('inventory', ['stockWrite']),
  ]);
  const { session: viewer } = await makeRoleUser(admin, testApp, 'lineauthzstockview', [
    grant('inventory', ['stockView']),
  ]);
  const path = '/imports/stockDocLines/parse?preview=true';
  const text = csv(
    ['itemCode', 'warehouseCode', 'qty'],
    [[data.itemCode, data.warehouseCode, '3']],
  );
  const allowed = await uploadTo(keeper, path, text);
  expect(allowed.status).toBe(201);
  const body = (await jsonOf(allowed)) as {
    preview?: { rows: readonly { ids: Record<string, string> }[] };
  };
  expect(body.preview?.rows[0]?.ids).toMatchObject({
    itemId: expect.any(String),
    warehouseId: expect.any(String),
  });
  expect((await uploadTo(viewer, path, text)).status).toBe(403);
}, TIMEOUT);

test('报价单整单导入：quotations.create 可 parse→dry-run→commit，落一张草稿单', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const data = await seed(admin, connection);
  const { session: sales } = await makeRoleUser(admin, testApp, 'lineauthzquote', [
    grant('quotations', ['create']),
  ]);
  const remark = unique('角色导入报价');
  const text = csv(
    ['docNo', 'customerCode', 'quoteDate', 'validUntil', 'warehouseCode', 'itemCode', 'qty', 'price', 'taxRate', 'deliveryDate', 'note'],
    [[
      unique('QT-ROLE'), data.customerCode, '2026-12-01', '2026-12-31',
      data.warehouseCode, data.itemCode, '2', '113', '13', '', remark,
    ]],
  );
  const parsed = await uploadTo(sales, '/imports/quotations/parse', text);
  expect(parsed.status).toBe(201);
  const token = String(((await jsonOf(parsed)) as { token?: string }).token);

  const tried = await sales.fetch('/imports/quotations/dry-run', json({ token }));
  expect(tried.status).toBe(200);
  expect(((await jsonOf(tried)) as { errorCount?: number }).errorCount).toBe(0);

  const done = await sales.fetch('/imports/quotations/commit', json({ token, mode: 'skip' }));
  expect(done.status).toBe(201);
  const stored = (await connection.repository<Row>('quotations').findMany({}))
    .find((row) => String(row.remark ?? '').includes(remark));
  expect(stored, '业务角色导入的报价单落库').toBeTruthy();
  expect(stored).toMatchObject({
    status: 'draft',
    customerId: data.customerId,
  });

  // 没有 quotations.create 的账号连 parse 都不给。
  const { session: viewer } = await makeRoleUser(admin, testApp, 'lineauthzquoteview', [
    grant('quotations', ['view']),
  ]);
  expect((await uploadTo(viewer, '/imports/quotations/parse', text)).status).toBe(403);
  expect((await viewer.fetch('/imports/quotations/dry-run', json({ token: randomUUID() }))).status).toBe(403);
  expect((await viewer.fetch('/imports/quotations/commit', json({ token: randomUUID(), mode: 'skip' }))).status).toBe(403);
}, TIMEOUT);
