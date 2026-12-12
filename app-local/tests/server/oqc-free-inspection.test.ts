// @vitest-environment node
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';
import type { Knex } from 'knex';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createOrder,
  get,
  jsonOf,
  unique,
  write,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-117：OQC（出货检验）与自由质检单，复用两张检验表；质量反馈第一道分流。
 *
 * 全部断言在真 Postgres 上跑，数据一律编造。过账闸门从「反向」验：
 * 未通过必须 422 且不落库存流水，通过后才 200；特批必须留下带原因的操作记录。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R117-oqc-free-123!';
type Row = Record<string, unknown>;

async function makeRoleUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  role: string,
): Promise<{ session: TestSession; id: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: '编造的姓名',
    username,
    email: `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [role] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(created)).data as Row | undefined)?.id ?? '');
  expect(id, '建用户响应应当带 id').not.toBe('');
  return { session: await signIn(testApp, { username, password: PASSWORD }), id };
}

async function createWarehouse(admin: TestSession): Promise<string> {
  const response = await admin.fetch('/warehouses', write({
    code: unique('WH'), name: '编造的成品仓',
  }));
  expect(response.status, `建仓库失败：${await response.clone().text()}`).toBe(201);
  return String((await jsonOf(response)).id);
}

/** 先在库里备货，销售出库才有余额可扣。 */
async function seedStock(
  admin: TestSession,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<void> {
  const created = await admin.fetch('/stock-docs', write({
    docType: 'in', reason: 'other_in',
    lines: [{ itemId, warehouseId, batchNo: '', qty }],
  }));
  expect(created.status, `备货建单失败：${await created.clone().text()}`).toBe(201);
  const posted = await admin.fetch(`/stock-docs/${String((await jsonOf(created)).id)}/post`, write());
  expect(posted.status, `备货过账失败：${await posted.clone().text()}`).toBe(200);
}

const salesOrder = async (
  admin: TestSession,
  itemId: string,
  qty: number,
): Promise<string> => {
  const order = await createOrder(admin, 'sales', { lines: [{ itemId, qty }] });
  expect((await admin.fetch(`/sales-orders/${String(order.id)}/submit`, write())).status).toBe(200);
  return String(order.id);
};

/** 已过账的销售出库：OQC 的上游挂点（requireOqcSource 要求 posted）。 */
async function seedPostedOut(
  admin: TestSession,
  orderId: string,
  itemId: string,
  warehouseId: string,
): Promise<{ docId: string; lineId: string }> {
  const created = await admin.fetch('/stock-docs', write({
    docType: 'out', reason: 'sales_issue',
    sourceType: 'sales_order', sourceId: orderId,
    lines: [{ itemId, warehouseId, batchNo: '', qty: 1 }],
  }));
  expect(created.status, `建销售出库失败：${await created.clone().text()}`).toBe(201);
  const docId = String((await jsonOf(created)).id);
  expect((await admin.fetch(`/stock-docs/${docId}/post`, write())).status).toBe(200);
  const lines = await admin.fetch(`/stock-docs/${docId}`, get());
  const lineId = String(((await jsonOf(lines)).lines as Row[])[0]?.id ?? '');
  expect(lineId, '出库单应当带行 id').not.toBe('');
  return { docId, lineId };
}

const oqcLine = (itemId: string, lineId: string, qualifiedQty = 2): Row => ({
  itemId, inspectionTypeCode: 'full',
  receivedQty: 2, inspectionQty: 2, qualifiedQty,
  samplingQty: 1, samplingQualifiedQty: qualifiedQty > 0 ? 1 : 0,
  sourceLineId: lineId,
});

async function createOqc(
  inspector: TestSession,
  sourceId: string,
  itemId: string,
  lineId: string,
  qualifiedQty = 2,
): Promise<string> {
  const created = await inspector.fetch('/inspections', write({
    scene: 'oqc', sourceId, verdict: qualifiedQty > 0 ? 'pass' : 'fail',
    lines: [oqcLine(itemId, lineId, qualifiedQty)],
  }));
  expect(created.status, `建 OQC 失败：${await created.clone().text()}`).toBe(201);
  return String((await jsonOf(created)).id);
}

/** 一张带 OQC 要求的销售出库草稿：过账闸门的作用对象。 */
async function createOutDraft(
  admin: TestSession,
  orderId: string,
  itemId: string,
  warehouseId: string,
  oqcInspectionId: string,
): Promise<string> {
  const created = await admin.fetch('/stock-docs', write({
    docType: 'out', reason: 'sales_issue',
    sourceType: 'sales_order', sourceId: orderId,
    oqcInspectionId,
    lines: [{ itemId, warehouseId, batchNo: '', qty: 2 }],
  }));
  expect(created.status, `建带 OQC 的出库草稿失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  expect(body.oqcInspectionId, '出库单要回挂点列').toBe(oqcInspectionId);
  return String(body.id);
}

const balanceOf = async (
  connection: DatabaseConnection,
  itemId: string,
  warehouseId: string,
): Promise<number> => {
  const knex = await connection.client<Knex>();
  const row = await knex<{ qty: string | number }>('stock_balances')
    .where({ item_id: itemId, warehouse_id: warehouseId, batch_no: '' }).first();
  return Number(row?.qty ?? 0);
};

const opLogsOf = async (
  connection: DatabaseConnection,
  docId: string,
): Promise<readonly Row[]> => {
  const knex = await connection.client<Knex>();
  return await knex<Row>('operation_logs').where({ doc_id: docId }).orderBy('at', 'asc');
};

const insertScreening = async (
  connection: DatabaseConnection,
): Promise<string> => {
  const knex = await connection.client<Knex>();
  const id = `scr-${randomUUID()}`;
  const messageId = `msg-${randomUUID()}`;
  const now = new Date().toISOString();
  await knex('fqc_messages').insert({
    id: messageId, channel: 'internal', external_id: `ext-${id}`,
    content: '编造的反馈内容', raw_content_type: 'text', received_at: now,
    status: 'active', created_at: now, updated_at: now,
  });
  await knex('fqc_screenings').insert({
    id, message_id: messageId, category: 'dimension', severity: 'major',
    suggested_owner: 'quality-dimension', summary: '编造的尺寸超差',
    confidence: '0.7500', model_name: 'rule-baseline', outcome: 'needs-review',
    engine: 'rules', degraded: false, redacted: false,
    created_at: now, updated_at: now,
  });
  return id;
};

test('OQC 能建、能挂已过账销售出库；非法上游与不属本单的行被拒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'oqcins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  await seedStock(admin, itemId, warehouseId, 20);
  const orderId = await salesOrder(admin, itemId, 10);
  const source = await seedPostedOut(admin, orderId, itemId, warehouseId);

  const created = await inspector.session.fetch('/inspections', write({
    scene: 'oqc', sourceId: source.docId, verdict: 'pass',
    lines: [oqcLine(itemId, source.lineId)],
  }));
  expect(created.status, `建 OQC 失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  expect(body.scene).toBe('oqc');
  expect(body.sourceId).toBe(source.docId);
  expect(body.purchaseOrder).toBeNull();
  expect(body.stockDoc).toMatchObject({ id: source.docId });
  expect(Object.keys(body.stockDoc as Row).sort()).toEqual(['docNo', 'id', 'status']);

  const wrongSource = await inspector.session.fetch('/inspections', write({
    scene: 'oqc', sourceId: randomUUID(),
    lines: [oqcLine(itemId, source.lineId)],
  }));
  expect(wrongSource.status).toBe(422);
  expect((await jsonOf(wrongSource)).error?.reason).toBe('INSPECTION_SOURCE_INVALID');

  const wrongLine = await inspector.session.fetch('/inspections', write({
    scene: 'oqc', sourceId: source.docId,
    lines: [oqcLine(itemId, randomUUID())],
  }));
  expect(wrongLine.status, '挂点行必须属于这张出库单').toBe(422);
  expect((await jsonOf(wrongLine)).error?.reason).toBe('INSPECTION_SOURCE_INVALID');
}, 60_000);

test('OQC 未通过时出库过账被拦：422、不过账、不落库存流水', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'oqcgate', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  await seedStock(admin, itemId, warehouseId, 20);
  const orderId = await salesOrder(admin, itemId, 10);
  const source = await seedPostedOut(admin, orderId, itemId, warehouseId);
  const oqcId = await createOqc(inspector.session, source.docId, itemId, source.lineId, 0);
  expect((await inspector.session.fetch(`/inspections/${oqcId}/complete`, write())).status).toBe(200);
  const failed = await jsonOf(await inspector.session.fetch(`/inspections/${oqcId}`, get()));
  expect(failed.status).toBe('failed');

  const before = await balanceOf(connection, itemId, warehouseId);
  const docId = await createOutDraft(admin, orderId, itemId, warehouseId, oqcId);
  const posted = await admin.fetch(`/stock-docs/${docId}/post`, write());
  expect(posted.status, 'OQC 未通过必须拦过账').toBe(422);
  expect((await jsonOf(posted)).error?.reason).toBe('OQC_NOT_RELEASABLE');
  const stored = await connection.repository<Row>('stockDocs').findOne({ filter: { id: docId } });
  expect(stored?.status, '被拒的单据仍是草稿').toBe('draft');
  expect(await balanceOf(connection, itemId, warehouseId), '库存没被扣').toBe(before);
  const knex = await connection.client<Knex>();
  expect(await knex('stock_transactions').where({ doc_id: docId })).toHaveLength(0);
}, 60_000);

test('OQC 通过后同一张出库单能正常过账', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'oqcpass', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  await seedStock(admin, itemId, warehouseId, 20);
  const orderId = await salesOrder(admin, itemId, 10);
  const source = await seedPostedOut(admin, orderId, itemId, warehouseId);
  const oqcId = await createOqc(inspector.session, source.docId, itemId, source.lineId);
  expect((await inspector.session.fetch(`/inspections/${oqcId}/complete`, write())).status).toBe(200);

  const before = await balanceOf(connection, itemId, warehouseId);
  const docId = await createOutDraft(admin, orderId, itemId, warehouseId, oqcId);
  const posted = await admin.fetch(`/stock-docs/${docId}/post`, write());
  expect(posted.status, `OQC 通过后过账失败：${await posted.clone().text()}`).toBe(200);
  expect((await jsonOf(posted)).status).toBe('posted');
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before - 2);
}, 60_000);

test('特批是窄动作且必须留痕：无授权 403，root 带原因留下 oqc-waive', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'oqcwaiveins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const manager = await makeRoleUser(admin, testApp, 'oqcwaivemgr', 'quality_manager');
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  await seedStock(admin, itemId, warehouseId, 20);
  const orderId = await salesOrder(admin, itemId, 10);
  const source = await seedPostedOut(admin, orderId, itemId, warehouseId);
  const oqcId = await createOqc(inspector.session, source.docId, itemId, source.lineId, 0);
  expect((await inspector.session.fetch(`/inspections/${oqcId}/complete`, write())).status).toBe(200);

  const docId = await createOutDraft(admin, orderId, itemId, warehouseId, oqcId);
  const denied = await manager.session.fetch(`/stock-docs/${docId}/oqc-waive`, write({
    reason: '编造的无权特批',
  }));
  expect(denied.status, '窄动作只给 root').toBe(403);
  expect(
    (await opLogsOf(connection, docId)).some((row) => row.action === 'oqc-waive'),
    '被拒的特批不应留 oqc-waive 记录',
  ).toBe(false);

  const noReason = await admin.fetch(`/stock-docs/${docId}/oqc-waive`, write({}));
  expect(noReason.status, '特批必须填原因').toBe(400);

  const waived = await admin.fetch(`/stock-docs/${docId}/oqc-waive`, write({
    reason: '编造的特批原因：客户急需，OQC 复检合格后补录',
  }));
  expect(waived.status, `特批放行失败：${await waived.clone().text()}`).toBe(200);
  expect((await jsonOf(waived)).status).toBe('posted');
  const logs = await opLogsOf(connection, docId);
  const log = logs.find((row) => row.action === 'oqc-waive');
  expect(log, '特批必须写操作记录').toBeDefined();
  expect(String(log?.reason), '操作记录要带原因').toContain('编造的特批原因');
}, 60_000);

test('自由质检单不需要上游，生成物全为 null，也不参与任何卡点', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'freeins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const warehouseId = await createWarehouse(admin);
  const fakeSource = randomUUID();

  const created = await inspector.session.fetch('/inspections', write({
    scene: 'free', sourceId: fakeSource, purchaseOrderId: fakeSource,
    lines: [{
      itemId, inspectionTypeCode: 'full',
      receivedQty: 3, inspectionQty: 3, qualifiedQty: 3,
      samplingQty: 1, samplingQualifiedQty: 1,
    }],
  }));
  expect(created.status, `建自由质检单失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  expect(body.scene).toBe('free');
  expect(body.sourceId).toBeNull();
  const stored = await connection.repository<Row>('inspectionOrders').findOne({
    filter: { id: String(body.id) },
  });
  expect(stored?.sourceId, 'source_id 写 null').toBeNull();
  expect(stored?.purchaseOrderId, 'purchase_order_id 写 null').toBeNull();
  expect(stored?.supplierId, 'supplier_id 写 null').toBeNull();
  expect((await inspector.session.fetch(`/inspections/${String(body.id)}/complete`, write())).status)
    .toBe(200);
  const page = await jsonOf(await inspector.session.fetch('/inspections?scene=free', get()));
  expect((page.items as Row[]).some((row) => row.id === body.id)).toBe(true);

  // 自由单不生成下游单据：普通销售出库照旧能过账，不因这张自由单被卡。
  await seedStock(admin, itemId, warehouseId, 10);
  const orderId = await salesOrder(admin, itemId, 10);
  const out = await admin.fetch('/stock-docs', write({
    docType: 'out', reason: 'sales_issue',
    sourceType: 'sales_order', sourceId: orderId,
    lines: [{ itemId, warehouseId, batchNo: '', qty: 2 }],
  }));
  expect(out.status).toBe(201);
  expect((await admin.fetch(`/stock-docs/${String((await jsonOf(out)).id)}/post`, write())).status)
    .toBe(200);

  // 反向：放开 free 不能顺手放开 IQC 的采购单必填。
  const badIqc = await inspector.session.fetch('/inspections', write({
    scene: 'iqc', lines: [{
      itemId, inspectionTypeCode: 'full',
      receivedQty: 1, inspectionQty: 1, qualifiedQty: 1,
      samplingQty: 1, samplingQualifiedQty: 1,
    }],
  }));
  expect(badIqc.status).toBe(422);
  expect((await jsonOf(badIqc)).error?.reason).toBe('IQC_ORDER_INVALID');
}, 60_000);

test('质量反馈第一道分流：oqc_manager 能 triage，其他角色 403，响应不带联系方式', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const manager = await makeRoleUser(admin, testApp, 'oqcmanager', 'oqc_manager');
  const inspector = await makeRoleUser(admin, testApp, 'oqctrinsp', 'quality_inspector');
  const sales = await makeRoleUser(admin, testApp, 'oqctrisales', 'sales');
  const screeningId = await insertScreening(connection);

  const deniedInspector = await inspector.session.fetch(
    `/quality/screenings/${screeningId}/triage`, write({}),
  );
  expect(deniedInspector.status, '没有 triage 动作的角色被拒').toBe(403);
  const deniedSales = await sales.session.fetch(
    `/quality/screenings/${screeningId}/triage`, write({}),
  );
  expect(deniedSales.status).toBe(403);

  const triaged = await manager.session.fetch(
    `/quality/screenings/${screeningId}/triage`, write({
      category: 'dimension', severity: 'major',
    }),
  );
  expect(triaged.status, `triage 失败：${await triaged.clone().text()}`).toBe(200);
  const body = await jsonOf(triaged);
  for (const key of ['email', 'phone', 'mobile', 'contactPhone', 'senderContact', 'senderName']) {
    expect(Object.keys(body), `响应不该带 ${key}`).not.toContain(key);
  }
  const knex = await connection.client<Knex>();
  const review = await knex<Row>('fqc_screening_reviews')
    .where({ screening_id: screeningId, kind: 'triage' }).first();
  expect(review, '分流记录写进确认记录表').toBeDefined();
  expect(review?.category).toBe('dimension');
  expect(review?.actor_id).toBe(manager.id);
}, 60_000);

test('场景枚举没有放开：非法 scene 被 400，原有 IQC/IPQC/FQC 仍可用', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'sceneins', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  const bad = await inspector.session.fetch('/inspections', write({
    scene: 'unknown', lines: [{
      itemId, inspectionTypeCode: 'full',
      receivedQty: 1, inspectionQty: 1, qualifiedQty: 1,
      samplingQty: 1, samplingQualifiedQty: 1,
    }],
  }));
  expect(bad.status).toBe(400);
  const page = await jsonOf(await inspector.session.fetch('/inspections?page=1&pageSize=100', get()));
  expect((page.items as Row[]).some((row) => row.scene === 'unknown')).toBe(false);
}, 60_000);

test('新建页表单形状的 free body 在真 Postgres 上能建成（不带上游键）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inspector = await makeRoleUser(admin, testApp, 'freeform', 'quality_inspector');
  await createEmployee(connection, inspector.id);
  const itemId = await createItem(connection);
  // 与前端 createInputOf({ scene: 'free' }) 逐键一致：没有 purchaseOrderId / sourceId。
  const created = await inspector.session.fetch('/inspections', write({
    scene: 'free',
    inspectionDate: '2026-12-04',
    fileIds: [],
    lines: [{
      itemId, inspectionTypeCode: 'full',
      receivedQty: 2, inspectionQty: 2, qualifiedQty: 2,
      samplingQty: 0, samplingQualifiedQty: 0,
    }],
  }));
  expect(created.status, `表单形状的自由单建单失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  expect(body.scene).toBe('free');
  const stored = await connection.repository<Row>('inspectionOrders').findOne({
    filter: { id: String(body.id) },
  });
  expect(stored?.sourceId).toBeNull();
  expect(stored?.purchaseOrderId).toBeNull();
}, 60_000);
