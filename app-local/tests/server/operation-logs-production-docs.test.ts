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
import { createEmployee, createPartner, createWarehouse, jsonOf, unique } from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-079 接入批次⑥b（生产单据）：21 个写端点逐条验「一次请求、业务写入同事务多一行」，
 * 代建的请购单与单台码回写各多一行；再验业务失败不留行、无理由入参的作废实际行为。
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
const REASON = 'R080 录错了重复单';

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
  const requestId = `r079b-${label}-${unique('R')}`;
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

const logsOf = async (connection: Conn, requestId: string): Promise<Row[]> => {
  const rows = await connection.query.selectFrom('operationLogs').selectAll().execute();
  return rows.filter((row) => row.requestId === requestId) as unknown as Row[];
};

/** 每个端点断言的是「本次请求里恰有一行父单据记录」，代建单据另按自己的 docType 断言。 */
async function expectLog(
  connection: Conn,
  label: string,
  requestId: string,
  action: string,
  docType: string,
  docId: string,
): Promise<Row> {
  const rows = await logsOf(connection, requestId);
  const matched = rows.filter((row) => row.action === action && row.docType === docType);
  expect(matched.length, `${label}：本次请求里 ${action}/${docType} 恰好一行；实际 ${JSON.stringify(rows.map((r) => [r.action, r.docType, r.docId]))}`).toBe(1);
  expect(String(matched[0]!.docId), `${label}：docId`).toBe(String(docId));
  expect(String(matched[0]!.actorId), `${label}：操作人来自会话`).not.toBe('');
  return matched[0]!;
}

async function seedBom(
  admin: TestSession,
  productId: string,
  itemId: string,
  version = '1',
): Promise<void> {
  const result = await call(admin, 'bom', '/boms', {
    version, productId, effectiveFrom: '2026-01-01', lines: [{ itemId, qty: 1 }],
  });
  expect(result.status, `建 BOM 失败：${result.text}`).toBe(201);
}

async function seedWorkOrder(
  admin: TestSession,
  connection: Conn,
  productId: string,
  routeId: string,
  opId: string,
  planQty: number,
): Promise<{ id: string; operationRowId: string }> {
  const created = await ok(admin, 'workorder', '/work-orders', {
    productId, planQty, demandDate: '2026-03-15', processRouteId: routeId,
    operations: [{ operationId: opId, planQty }], remark: '编造的工单',
  });
  const operations = created.body.operations as Row[] | undefined;
  expect(operations?.length, '工单带一行工序').toBe(1);
  await ok(admin, 'online', `/work-orders/${String(created.body.id)}/online`);
  return { id: String(created.body.id), operationRowId: String(operations![0]!.id) };
}

it('21 个生产单据端点在同事务各记一行；代建单据与失败路径按口径', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const knex = await connection.client<Knex>();

  // ---- 公共夹具：物料、BOM、工艺路线、班次、在职经办人 ----
  const unit = unique('U').slice(0, 20);
  await ok(admin, 'unit', '/units', { code: unit, name: '编造的单位' });
  const product = await ok(admin, 'item-product', '/items', {
    name: unique('成品'), itemType: 'product', unitCode: unit,
  });
  const material = await ok(admin, 'item-material', '/items', {
    name: unique('配件'), itemType: 'material', unitCode: unit,
  });
  const shortItem = await ok(admin, 'item-short', '/items', {
    name: unique('缺件'), itemType: 'material', unitCode: unit,
  });
  await seedBom(admin, String(product.body.id), String(material.body.id));

  const routeId = randomUUID();
  const operationId = randomUUID();
  await connection.query.insertInto('process_routes').values({
    id: routeId, docNo: `GY-${unique('R')}`, name: '编造的工艺路线',
    productId: product.body.id, active: true, createdById: 'r079-test',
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
  await createEmployee(connection, admin.user.id);

  const reportBody = (operationRowId: string, qty: number, extra: Row = {}) => ({
    workOrderOperationId: operationRowId, shiftId,
    employeeUserId: admin.user.id, goodQty: qty, badQty: 0, ...extra,
  });

  // ---- 生产工单 6 条 ----
  // create 单列一次：其余流转会再写记录，不能混进它的 requestId。
  const woCreate = await ok(admin, 'wo-create', '/work-orders', {
    productId: product.body.id, planQty: 4, demandDate: '2026-03-15',
    processRouteId: routeId, operations: [{ operationId, planQty: 4 }],
  });
  const wo1 = String(woCreate.body.id);
  const op1 = String((woCreate.body.operations as Row[])[0]!.id);
  await expectLog(connection, 'POST work-orders', woCreate.requestId, 'create', 'workOrders', wo1);
  await ok(admin, 'wo1-online', `/work-orders/${wo1}/online`);

  // online 在 seedWorkOrder 里已经调过，这里再建一张专测 online 的工单并验其 requestId。
  const woOnline = await ok(admin, 'wo-online', '/work-orders', {
    productId: product.body.id, planQty: 1, processRouteId: routeId,
    operations: [{ operationId, planQty: 1 }],
  });
  const wo2 = String(woOnline.body.id);
  const op2 = String((woOnline.body.operations as Row[])[0]!.id);
  const online = await ok(admin, 'wo-online-call', `/work-orders/${wo2}/online`);
  await expectLog(connection, 'POST work-orders/:id/online', online.requestId, 'online', 'workOrders', wo2);

  const gen = await ok(admin, 'wo-units', `/work-orders/${wo1}/product-units`, { qty: 2 });
  await expectLog(connection, 'POST work-orders/:id/product-units', gen.requestId, 'generate', 'workOrders', wo1);
  const codes = gen.body.codes as string[];
  expect(codes.length).toBe(2);

  // 过账报工把工序做满，工单才能 complete；这一步也覆盖报工过账与单台码回写。
  const reportFull = await ok(admin, 'report-full', '/work-reports',
    reportBody(op1, 4, { productUnitCode: codes[0] }));
  await expectLog(connection, 'POST work-reports', reportFull.requestId, 'create', 'workReports', String(reportFull.body.id));
  const postFull = await ok(admin, 'report-full-post', `/work-reports/${String(reportFull.body.id)}/post`);
  await expectLog(connection, 'POST work-reports/:id/post', postFull.requestId, 'post', 'workReports', String(reportFull.body.id));
  await expectLog(connection, '报工过账回写单台码', postFull.requestId, 'report', 'productUnits',
    String((await knex('product_units').select('id').where({ unit_code: codes[0] }).first())!.id));

  const complete = await ok(admin, 'wo-complete', `/work-orders/${wo1}/complete`);
  await expectLog(connection, 'POST work-orders/:id/complete', complete.requestId, 'complete', 'workOrders', wo1);
  const close = await ok(admin, 'wo-close', `/work-orders/${wo1}/close`);
  await expectLog(connection, 'POST work-orders/:id/close', close.requestId, 'close', 'workOrders', wo1);

  const reportOne = await ok(admin, 'report-one', '/work-reports', reportBody(op2, 1));
  await ok(admin, 'report-one-post', `/work-reports/${String(reportOne.body.id)}/post`);
  const reopen = await ok(admin, 'wo-reopen', `/work-orders/${wo2}/operations/${op2}/reopen`);
  await expectLog(connection, 'POST work-orders/:id/operations/:operationId/reopen', reopen.requestId, 'reopen', 'workOrders', wo2);

  // ---- 报工 3 条（create 已验；补丁与过账用第三张工单） ----
  const wo3 = await seedWorkOrder(admin, connection, String(product.body.id), routeId, operationId, 10);
  const draft = await ok(admin, 'report-draft', '/work-reports', reportBody(wo3.operationRowId, 2));
  await expectLog(connection, 'POST work-reports', draft.requestId, 'create', 'workReports', String(draft.body.id));
  const patched = await ok(admin, 'report-patch', `/work-reports/${String(draft.body.id)}`,
    { goodQty: 3 }, 'PATCH');
  await expectLog(connection, 'PATCH work-reports/:id', patched.requestId, 'update', 'workReports', String(draft.body.id));
  const posted = await ok(admin, 'report-post', `/work-reports/${String(draft.body.id)}/post`);
  await expectLog(connection, 'POST work-reports/:id/post', posted.requestId, 'post', 'workReports', String(draft.body.id));

  // ---- 单台码作废 1 条 ----
  const unitRow = await knex('product_units').select('id').where({ unit_code: codes[1] }).first();
  const voidUnit = await ok(admin, 'unit-void', `/product-units/${String(unitRow!.id)}/void`, { reason: REASON });
  await expectLog(connection, 'POST product-units/:id/void', voidUnit.requestId, 'void', 'productUnits', String(unitRow!.id));

  // ---- 委外加工单 4 条；建单生成领料出库草稿、完成生成回厂入库草稿 ----
  const partner = await createPartner(admin, { isSupplier: true });
  const sourceWarehouse = await createWarehouse(admin);
  const targetWarehouse = await createWarehouse(admin);
  const issueBody = { docType: 'in', reason: 'other_in',
    lines: [{ itemId: material.body.id, warehouseId: sourceWarehouse.id, qty: 100 }] };
  const stockIn = await ok(admin, 'stock-in', '/stock-docs', issueBody);
  await ok(admin, 'stock-in-post', `/stock-docs/${String(stockIn.body.id)}/post`);

  const outsourceBody = {
    recordDate: '2026-03-15', sourceWarehouseId: sourceWarehouse.id,
    targetWarehouseId: targetWarehouse.id, partnerId: partner.id,
    remark: '编造的委外单',
    productLines: [{ itemId: product.body.id, qty: 2 }],
    materialLines: [{ itemId: material.body.id, qty: 1 }],
  };
  const outCreate = await ok(admin, 'out-create', '/outsourcing-orders', outsourceBody);
  const outId = String(outCreate.body.id);
  await expectLog(connection, 'POST outsourcing-orders', outCreate.requestId, 'create', 'outsourcingOrders', outId);
  const outPatch = await ok(admin, 'out-patch', `/outsourcing-orders/${outId}`, { remark: '编造的更正' }, 'PATCH');
  await expectLog(connection, 'PATCH outsourcing-orders/:id', outPatch.requestId, 'update', 'outsourcingOrders', outId);

  // 领料出库草稿过账后委外单才是 issued；库存单据本身的留痕由库存片负责。
  const issueDoc = await knex('stock_docs').select('id')
    .where({ outsourcing_order_id: outId, reason: 'other_out' }).first();
  expect(issueDoc, '建委外单生成领料出库草稿').toBeDefined();
  await expectLog(connection, '委外保存代建领料出库单', outCreate.requestId, 'create', 'stockDocs', String(issueDoc!.id));
  const generatedIssue = (await logsOf(connection, outCreate.requestId)).find((row) => row.docType === 'stockDocs')!;
  expect(String(generatedIssue.reason ?? '')).toContain('保存生成');
  await ok(admin, 'out-issue-post', `/stock-docs/${String(issueDoc!.id)}/post`);
  const outComplete = await ok(admin, 'out-complete', `/outsourcing-orders/${outId}/complete`);
  await expectLog(connection, 'POST outsourcing-orders/:id/complete', outComplete.requestId, 'complete', 'outsourcingOrders', outId);
  const receiptDoc = await knex('stock_docs').select('id')
    .where({ outsourcing_order_id: outId, reason: 'other_in' }).first();
  expect(receiptDoc, '委外完成生成回厂入库草稿').toBeDefined();
  await expectLog(connection, '委外完成代建回厂入库单', outComplete.requestId, 'create', 'stockDocs', String(receiptDoc!.id));
  const generatedReceipt = (await logsOf(connection, outComplete.requestId)).find((row) => row.docType === 'stockDocs')!;
  expect(String(generatedReceipt.reason ?? '')).toContain('完成生成');

  const outDraft = await ok(admin, 'out-draft', '/outsourcing-orders', outsourceBody);
  const outVoid = await ok(admin, 'out-void', `/outsourcing-orders/${String(outDraft.body.id)}/void`, { reason: REASON });
  await expectLog(connection, 'POST outsourcing-orders/:id/void', outVoid.requestId, 'void', 'outsourcingOrders', String(outDraft.body.id));
  const voidRow = (await logsOf(connection, outVoid.requestId))
    .find((row) => row.action === 'void' && row.docType === 'outsourcingOrders')!;
  expect(voidRow.reason).toBe(REASON);

  // ---- 缺料查询 4 条；转请购另记一行请购单 ----
  const shortProduct = await ok(admin, 'short-product', '/items', {
    name: unique('缺料成品'), itemType: 'product', unitCode: unit,
  });
  await seedBom(admin, String(shortProduct.body.id), String(shortItem.body.id));
  const deptTag = unique('D');
  const dept = await ok(admin, 'dept', '/departments', {
    title: `编造的计划部${deptTag}`, code: deptTag, kind: 'department',
  });
  const deptId = String((dept.body.data as Row | undefined)?.id ?? dept.body.id ?? '');
  await knex('departments').where({ id: deptId }).update({ active: true });

  const shortCreate = await ok(admin, 'short-create', '/material-shortages', {
    queryDate: '2026-03-15', products: [{ productId: shortProduct.body.id, sets: 2 }],
  });
  const shortId = String(shortCreate.body.id);
  await expectLog(connection, 'POST material-shortages', shortCreate.requestId, 'create', 'materialShortages', shortId);
  const shortPatch = await ok(admin, 'short-patch', `/material-shortages/${shortId}`, {
    products: [{ productId: shortProduct.body.id, sets: 3 }],
  }, 'PATCH');
  await expectLog(connection, 'PATCH material-shortages/:id', shortPatch.requestId, 'update', 'materialShortages', shortId);
  const convert = await ok(admin, 'short-convert', `/material-shortages/${shortId}/convert`,
    { departmentId: deptId });
  await expectLog(connection, 'POST material-shortages/:id/convert', convert.requestId, 'convert', 'materialShortages', shortId);
  const requestIds = convert.body.purchaseRequestIds as string[];
  expect(requestIds?.length, '转出一张请购单').toBe(1);
  await expectLog(connection, '缺料转请购代建行', convert.requestId, 'create', 'purchaseRequests', requestIds[0]!);
  const generated = (await logsOf(connection, convert.requestId)).find((row) => row.docType === 'purchaseRequests')!;
  expect(String(generated.reason ?? '')).toContain('转请购生成');

  const shortDraft = await ok(admin, 'short-draft', '/material-shortages', {
    queryDate: '2026-03-15', products: [{ productId: shortProduct.body.id, sets: 1 }],
  });
  const shortVoid = await ok(admin, 'short-void', `/material-shortages/${String(shortDraft.body.id)}/void`, { reason: REASON });
  await expectLog(connection, 'POST material-shortages/:id/void', shortVoid.requestId, 'void', 'materialShortages', String(shortDraft.body.id));

  // ---- 报表规则 1 条（登记表按运行时路径 /report-rules/:code） ----
  const rules = await ok(admin, 'rules-list', '/report-rules', {}, 'GET');
  const ruleCode = String(((rules.body.items as Row[] | undefined) ?? [])[0]?.code ?? '');
  expect(ruleCode, '至少有一条报表规则').not.toBe('');
  const rulePatch = await ok(admin, 'rule-patch', `/report-rules/${ruleCode}`, { value: '12' }, 'PATCH');
  await expectLog(connection, 'PATCH report-rules/:code', rulePatch.requestId, 'update', 'mesSettings', String(rulePatch.body.id));

  // ---- 打印痕迹 1 条：R-076 原表不动，操作记录另记一行 ----
  const printDoc = await ok(admin, 'print-doc', '/stock-docs', {
    docType: 'out', reason: 'internal_use',
    lines: [{ itemId: material.body.id, warehouseId: targetWarehouse.id, qty: 2 }],
  });
  const printNo = String(printDoc.body.docNo);
  const printMark = await ok(admin, 'print-mark', `/doc-print/internal-use/${printNo}/print-mark`);
  await expectLog(connection, 'POST doc-print/:docType/:docNo/print-mark', printMark.requestId, 'printMark',
    'docPrintInternalIssue', String(printDoc.body.id));

  // ---- 附件 1 条 ----
  const form = new FormData();
  form.set('file', new File([Buffer.from('%PDF-1.4 r079')], 'r079.pdf', { type: 'application/pdf' }));
  const uploadId = `r079b-docfile-${unique('R')}`;
  const uploaded = await admin.fetch('/doc-files', {
    method: 'POST',
    headers: { origin: ORIGIN, 'Idempotency-Key': uploadId },
    body: form,
  });
  expect(uploaded.status, `上传附件：${await uploaded.clone().text()}`).toBe(201);
  const fileRow = await jsonOf(uploaded);
  await expectLog(connection, 'POST doc-files', uploadId, 'upload', 'docFiles', String(fileRow.id));

  // ---- 失败回滚：业务写入在提交前失败，不留行 ----
  const before = (await connection.query.selectFrom('operationLogs').selectAll().execute()).length;
  const failed = await call(admin, 'rollback', `/work-orders/${wo1}/online`);
  expect(failed.status, '已关闭的工单不能再上线').toBeGreaterThanOrEqual(400);
  expect((await logsOf(connection, failed.requestId)).length, '业务失败则一行不留').toBe(0);
  expect((await connection.query.selectFrom('operationLogs').selectAll().execute()).length, '总数不变').toBe(before);

  // ---- R-080：无理由入参的作废 → 400 规则码，业务回滚且一行不留 ----
  const fresh = await ok(admin, 'fresh-unit', `/work-orders/${wo3.id}/product-units`, { qty: 1 });
  const freshCode = (fresh.body.codes as string[])[0]!;
  const freshRow = await knex('product_units').select('id').where({ unit_code: freshCode }).first();
  const beforeNoReason = (await connection.query.selectFrom('operationLogs').selectAll().execute()).length;
  const noReason = await call(admin, 'no-reason', `/product-units/${String(freshRow!.id)}/void`);
  expect(noReason.status, `实际状态码 ${noReason.status}: ${noReason.text}`).toBe(400);
  expect((noReason.body as { error?: { reason?: string } }).error?.reason).toBe('OPLOG_REASON_REQUIRED');
  expect((await logsOf(connection, noReason.requestId)).length, '失败一行不留').toBe(0);
  expect((await connection.query.selectFrom('operationLogs').selectAll().execute()).length, '总数不变').toBe(beforeNoReason);

}, 180_000);
