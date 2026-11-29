// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import {
  createEmployee,
  createOrder,
  createPartner,
  createWarehouse,
  unique,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-080 一期（生产与主数据批）：五个作废端点接共享理由入参。
 *
 * 每个端点两条断言：
 *  - 不带 reason → 400 OPLOG_REASON_REQUIRED、operation_logs 不多行、单据状态不变；
 *  - 带 reason → 200、那一行 reason 等于提交值、单据状态进终态。
 * 另验委外作废联动的库存单「代建对象各记一行」：操作人与 requestId 随父单据、理由写明来源。
 * 夹具全部编造，真 Postgres 上跑；不碰开发库、不写真实人员信息。
 */
const it = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Row = Record<string, unknown>;
type Conn = Parameters<typeof createEmployee>[0];
const ORIGIN = 'http://localhost';
const REASON = `R080 录错了重复单据 ${unique('X')}`;

const requestOf = (requestId: string, body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
    origin: ORIGIN,
    'Idempotency-Key': requestId,
  },
  ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
});

async function call(
  session: TestSession,
  label: string,
  path: string,
  body: unknown = {},
  method = 'POST',
): Promise<{ requestId: string; status: number; body: Row; text: string }> {
  const requestId = `r080-${label}-${unique('R')}`;
  const response = await session.fetch(path, requestOf(requestId, body, method));
  const text = await response.text();
  let parsed: Row;
  try {
    parsed = JSON.parse(text) as Row;
  } catch {
    parsed = { raw: text };
  }
  return { requestId, status: response.status, body: parsed, text };
}

async function ok(
  session: TestSession,
  label: string,
  path: string,
  body: unknown = {},
  method = 'POST',
): Promise<{ requestId: string; body: Row }> {
  const result = await call(session, label, path, body, method);
  expect(result.status, `${label} ${result.status}: ${result.text}`).toBeLessThan(400);
  return result;
}

async function countLogs(connection: Conn): Promise<number> {
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.length;
}

async function logsOf(connection: Conn, requestId: string): Promise<Row[]> {
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.filter((row) => row.requestId === requestId) as unknown as Row[];
}

interface VoidCase {
  readonly label: string;
  readonly path: string;
  readonly table: string;
  readonly id: string;
  readonly docType: string;
  readonly statusBefore: string;
  readonly statusAfter: string;
}

/** 每个作废端点的两条断言。状态直接从库里读，避开各单据详情接口的差异。 */
async function assertVoidReason(
  admin: TestSession,
  connection: Conn,
  knex: Knex,
  item: VoidCase,
): Promise<{ requestId: string; rows: Row[] }> {
  const readStatus = async (): Promise<string> => {
    const row = await knex(item.table).select('status').where({ id: item.id }).first();
    return String(row?.status ?? '');
  };
  const before = await countLogs(connection);
  expect(await readStatus(), `${item.label}：作废前状态`).toBe(item.statusBefore);

  const denied = await call(admin, `${item.label}-no-reason`, item.path, {});
  expect(denied.status, `${item.label} 不带理由应为 400：${denied.text}`).toBe(400);
  expect(
    ((denied.body.error as Row | undefined)?.reason),
    `${item.label} 不带理由的错误码`,
  ).toBe('OPLOG_REASON_REQUIRED');
  expect(await countLogs(connection), `${item.label} 不带理由不该写日志`).toBe(before);
  expect(await readStatus(), `${item.label} 不带理由状态不变`).toBe(item.statusBefore);

  const passed = await call(admin, `${item.label}-with-reason`, item.path, { reason: REASON });
  expect(passed.status, `${item.label} 带理由应为 200：${passed.text}`).toBe(200);
  const rows = await logsOf(connection, passed.requestId);
  const voidLog = rows.find((row) => row.action === 'void' && row.docType === item.docType);
  expect(voidLog, `${item.label} 带理由应有一行 void/${item.docType}`).toBeDefined();
  expect(String(voidLog!.reason), `${item.label} 操作记录 reason 回读`).toBe(REASON);
  expect(await readStatus(), `${item.label} 带理由状态进终态`).toBe(item.statusAfter);
  return { requestId: passed.requestId, rows };
}

it('五个作废端点：缺理由 400 不写日志、带理由透传进记录并进终态', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const knex = await connection.client<Knex>();

  const unit = unique('U').slice(0, 20);
  await ok(admin, 'unit', '/units', { code: unit, name: '编造的单位' });
  const product = await ok(admin, 'item-product', '/items', {
    name: unique('成品'), itemType: 'product', unitCode: unit,
  });
  const material = await ok(admin, 'item-material', '/items', {
    name: unique('配件'), itemType: 'material', unitCode: unit,
  });
  await createEmployee(connection, admin.user.id);

  // ① BOM
  const bom = await ok(admin, 'bom', '/boms', {
    version: `V-${unique('B')}`, productId: product.body.id,
    effectiveFrom: '2026-01-01', lines: [{ itemId: material.body.id, qty: 1 }],
  });
  await assertVoidReason(admin, connection, knex, {
    label: 'boms', path: `/boms/${String(bom.body.id)}/void`,
    table: 'boms', id: String(bom.body.id), docType: 'boms',
    statusBefore: 'active', statusAfter: 'inactive',
  });

  // ② 检验单：采购订单提交后建检验单
  const order = await createOrder(admin, 'purchase', {
    lines: [{ itemId: material.body.id, qty: 10 }],
  });
  expect((await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}',
  })).status).toBe(200);
  const inspection = await ok(admin, 'inspection', '/inspections', {
    purchaseOrderId: order.id,
    lines: [{ itemId: material.body.id, inspectionTypeCode: 'full',
      receivedQty: 10, inspectionQty: 8, qualifiedQty: 7, samplingQty: 2, samplingQualifiedQty: 2 }],
  });
  await assertVoidReason(admin, connection, knex, {
    label: 'inspections', path: `/inspections/${String(inspection.body.id)}/void`,
    table: 'inspection_orders', id: String(inspection.body.id), docType: 'inspectionOrders',
    statusBefore: 'pending', statusAfter: 'void',
  });

  // ③ 单台码：工艺路线 + 工单上线后生成
  const routeId = randomUUID();
  const operationId = randomUUID();
  await connection.query.insertInto('process_routes').values({
    id: routeId, docNo: `GY-${unique('R')}`, name: '编造的工艺路线',
    productId: product.body.id, active: true, createdById: 'r080-test',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }).execute();
  await connection.query.insertInto('process_route_steps').values({
    id: randomUUID(), routeId, operationId, stepNo: 1, note: null,
  }).execute();
  const shiftId = `shift-${randomUUID().slice(0, 8)}`;
  await connection.query.insertInto('shifts').values({
    id: shiftId, title: '编造的班次', startMinute: 480, endMinute: 1080,
    active: true, sortOrder: 0, createdAt: new Date(), updatedAt: new Date(),
  }).execute();
  // 前面那张 BOM 已被作废，工单要有在有效期内的默认 BOM 才能建。
  await ok(admin, 'wo-bom', '/boms', {
    version: `WO-${unique('B')}`, productId: product.body.id,
    effectiveFrom: '2026-01-01', lines: [{ itemId: material.body.id, qty: 1 }],
  });
  const workOrder = await ok(admin, 'workorder', '/work-orders', {
    productId: product.body.id, planQty: 2, demandDate: '2026-03-15',
    processRouteId: routeId, operations: [{ operationId, planQty: 2 }],
  });
  await ok(admin, 'workorder-online', `/work-orders/${String(workOrder.body.id)}/online`);
  const generated = await ok(admin, 'workorder-units', `/work-orders/${String(workOrder.body.id)}/product-units`, { qty: 2 });
  const unitCode = (generated.body.codes as string[])[0]!;
  const unitRow = await knex('product_units').select('id').where({ unit_code: unitCode }).first();
  await assertVoidReason(admin, connection, knex, {
    label: 'product-units', path: `/product-units/${String(unitRow!.id)}/void`,
    table: 'product_units', id: String(unitRow!.id), docType: 'productUnits',
    statusBefore: 'generated', statusAfter: 'void',
  });

  // ④ 委外加工单：建单即生成领料出库草稿
  const partner = await createPartner(admin, { isSupplier: true });
  const sourceWarehouse = await createWarehouse(admin);
  const targetWarehouse = await createWarehouse(admin);
  const stockIn = await ok(admin, 'stock-in', '/stock-docs', {
    docType: 'in', reason: 'other_in',
    lines: [{ itemId: material.body.id, warehouseId: sourceWarehouse.id, qty: 100 }],
  });
  await ok(admin, 'stock-in-post', `/stock-docs/${String(stockIn.body.id)}/post`);
  const outsourceBody = {
    recordDate: '2026-03-15', sourceWarehouseId: sourceWarehouse.id,
    targetWarehouseId: targetWarehouse.id, partnerId: partner.id,
    remark: '编造的委外单',
    productLines: [{ itemId: product.body.id, qty: 2 }],
    materialLines: [{ itemId: material.body.id, qty: 1 }],
  };
  const outDraft = await ok(admin, 'outsource-draft', '/outsourcing-orders', outsourceBody);
  const outId = String(outDraft.body.id);
  const outVoid = await assertVoidReason(admin, connection, knex, {
    label: 'outsourcing-orders', path: `/outsourcing-orders/${outId}/void`,
    table: 'outsourcing_orders', id: outId, docType: 'outsourcingOrders',
    statusBefore: 'draft', statusAfter: 'void',
  });
  // 联动的领料出库草稿：作废也记一行，操作人与 requestId 随父单据，理由写明来源。
  const issueDoc = await knex('stock_docs').select('id')
    .where({ outsourcing_order_id: outId, reason: 'other_out' }).first();
  expect(issueDoc, '委外建单生成领料出库草稿').toBeDefined();
  const linked = outVoid.rows.find((row) => row.docType === 'stockDocs' && row.action === 'void');
  expect(linked, '联动作废的库存单各记一行').toBeDefined();
  expect(String(linked!.docId), '联动记录指向领料出库草稿').toBe(String(issueDoc!.id));
  expect(String(linked!.requestId), 'requestId 同父单据').toBe(outVoid.requestId);
  const parent = outVoid.rows.find((row) => row.docType === 'outsourcingOrders' && row.action === 'void')!;
  expect(String(linked!.actorId), '操作人 = 触发人').toBe(String(parent.actorId));
  expect(String(linked!.reason ?? ''), '理由写明来源').toContain('作废联动');

  // ⑤ 缺料查询
  const shortProduct = await ok(admin, 'short-product', '/items', {
    name: unique('缺料成品'), itemType: 'product', unitCode: unit,
  });
  await ok(admin, 'short-bom', '/boms', {
    version: `S-${unique('B')}`, productId: shortProduct.body.id,
    effectiveFrom: '2026-01-01', lines: [{ itemId: material.body.id, qty: 1 }],
  });
  const shortDraft = await ok(admin, 'short-draft', '/material-shortages', {
    queryDate: '2026-03-15', products: [{ productId: shortProduct.body.id, sets: 1 }],
  });
  await assertVoidReason(admin, connection, knex, {
    label: 'material-shortages', path: `/material-shortages/${String(shortDraft.body.id)}/void`,
    table: 'material_shortage_queries', id: String(shortDraft.body.id), docType: 'materialShortages',
    statusBefore: 'draft', statusAfter: 'void',
  });

}, 180_000);
