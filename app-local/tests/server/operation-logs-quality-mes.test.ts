// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import {
  PINNED_PENDING_COUNT,
  WRITE_ENDPOINT_REGISTRY,
} from '../../server/operation-log-registry.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  jsonOf,
  ORIGIN,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-079 接入批次 ⑥a（质量与 MES 设置）：25 个写端点逐个验「调用后恰好多一行，
 * 动作码 / docType / docId 对得上」；敏感字段走真端点、白名单前后值、失败回滚各一条。
 * 全部走真实 HTTP + 真 Postgres，测试数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 60_000;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);
/** 框架的幂等键必须是毫秒时间戳 + UUID。 */
const key = () => `${Date.now()}.${randomUUID()}`;
const idemWrite = (body: unknown, key: string, method = 'POST'): RequestInit => {
  const init = write(body, method);
  return {
    ...init,
    headers: { ...(init.headers as Record<string, string>), 'Idempotency-Key': key },
  };
};

type ChangeEntry = { field: string; before?: unknown; after?: unknown; changed?: boolean };

async function bodyOf(response: Response): Promise<Row & { _text: string }> {
  const text = await response.text();
  let parsed: Row;
  try {
    parsed = JSON.parse(text) as Row;
  } catch {
    parsed = { raw: text };
  }
  return { ...parsed, _text: text };
}

async function expectStatus(
  response: Response,
  status: number,
): Promise<Row & { _text: string }> {
  const body = await bodyOf(response);
  expect(response.status, `期望 ${status}，实际 ${response.status}：${body._text}`).toBe(status);
  return body;
}

const dataOf = (body: Row): Row => (body.data ?? {}) as Row;

async function logs(connection: DatabaseConnection): Promise<readonly Row[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as Row[];
}

/** 断言这次调用多出的行数与每一行的动作码 / 单据标识都对得上。 */
async function expectMore(
  connection: DatabaseConnection,
  before: number,
  expected: readonly { action: string; docId: string; docType?: string; reason?: string }[],
  label: string,
): Promise<Row[]> {
  const after = await logs(connection);
  expect(after.length, `${label}：恰好多 ${expected.length} 行`).toBe(before + expected.length);
  // 查询没有 ORDER BY，after.slice(before) 会取到别的测试留下的占位行；按 action / docId 定位命中的行。
  const matched: Row[] = [];
  for (const want of expected) {
    const row = after.find((entry) =>
      entry.action === want.action && String(entry.docId) === want.docId);
    expect(row, `${label}：找不到 action=${want.action}, docId=${want.docId}`).toBeDefined();
    if (want.docType !== undefined) {
      expect(String(row!.docType), `${label}：docType`).toBe(want.docType);
    }
    if (want.reason !== undefined) {
      expect(String(row!.reason), `${label}：reason`).toBe(want.reason);
    }
    matched.push(row!);
  }
  return matched;
}

const summaryOf = (row: Row) => {
  const raw = row.changeSummary;
  const parsed = typeof raw === 'string' ? JSON.parse(raw) as unknown : raw;
  return (parsed ?? { changed: [] }) as { changed: ChangeEntry[] };
};

const uploadFile = (
  session: TestSession,
  name: string,
  content = 'R079 操作记录测试内容',
): Promise<Response> => {
  const form = new FormData();
  form.append('file', new File([Buffer.from(`%PDF-1.4\n${content}`)], name, { type: 'application/pdf' }));
  return session.fetch('/doc-files', {
    method: 'POST',
    headers: { origin: ORIGIN },
    body: form,
  });
};

const submittedPurchase = async (admin: TestSession, itemId: string): Promise<Row> => {
  const order = await createOrder(admin, 'purchase', {
    lines: [{ itemId, qty: 10 }],
  });
  const submitted = await admin.fetch(`/purchase-orders/${String(order.id)}/submit`, write());
  expect(submitted.status, `采购订单提交失败：${await submitted.clone().text()}`).toBe(200);
  return order;
};

const inspectionLine = (itemId: string): Row => ({
  itemId,
  inspectionTypeCode: 'full',
  receivedQty: 10,
  inspectionQty: 8,
  qualifiedQty: 7,
  samplingQty: 2,
  samplingQualifiedQty: 2,
});

// ---------------------------------------------------------------------------

test('登记表：本批 25 行与 R-004 问答一行全部 wired，十批并入后待接入清零', async () => {
  const prefixes = [
    '/api/quality/', '/api/inspections', '/api/process-routes',
    '/api/process-documents', '/api/operations', '/api/work-centers',
    '/api/operation-prices',
  ];
  const rows = WRITE_ENDPOINT_REGISTRY.filter((row) =>
    prefixes.some((prefix) => row.pathPattern.startsWith(prefix)));
  // R-004 的 POST /api/quality/ask 也是 /api/quality/ 前缀，由末批 ASK_WIRED 单独接入。
  // R-023 复刻补齐第三批另加 /api/operations/bulk-update 与 /api/operations/reorder 两行。
  // 2026-12-04：再核时 29 行 —— R-117（31c0d4d6）登记了 POST /api/quality/screenings/:screeningId/triage，
  // 当时的闸门没选中本文件，钉值一直停在 28。全部 wired 的关系不变。
  // 2026-12-04（settings-fixes 片）：RS-MFG-004 又加了 POST /api/operations/import，当前 30 行；
  // 2026-12-22（R-070 补记）：再加 POST /api/inspections/:id/revoke-complete，当前 31 行；
  // R-001 S1：再加 POST /api/quality/wechat-groups 与 PATCH /api/quality/wechat-groups/:id，当前 33 行。
  // 这条钉值按前缀数行、会随别的批正常增长，改计数时只更新数，不放宽「全部 wired」与待接入为零。
  expect(rows, `${prefixes.join(',')} 共 33 行`).toHaveLength(33);
  expect(rows.every((row) => row.status === 'wired'), '这 33 行全部 wired').toBe(true);
  // 最后一批：十批显式接入加兜底之后待接入为零；这里只验关系，不写死中途的数。
  expect(PINNED_PENDING_COUNT).toBe(0);
  expect(WRITE_ENDPOINT_REGISTRY.filter((row) => row.status === 'pending')).toHaveLength(PINNED_PENDING_COUNT);
});

test('质量反馈四端点：建单 / 改字段 / 丢弃 / 上传附件各多一行，动作与单据标识对得上', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  // 建单：报告人的联系方式是本端点原本就收、fqcMessages 原本就存的字段。
  const contact = `r079-contact-${marker()}@example.test`;
  const createKey = key();
  let before = (await logs(connection)).length;
  const created = await expectStatus(
    await admin.fetch('/quality/feedbacks', idemWrite({
      channel: 'proxy',
      customerName: `客户${marker()}`,
      senderContact: contact,
      content: `R079 反馈正文 ${marker()}`,
    }, createKey)),
    201,
  );
  const feedbackId = String(dataOf(created).id ?? '');
  expect(feedbackId).not.toBe('');
  const [createRow] = await expectMore(connection, before, [
    { action: 'submit', docId: feedbackId, docType: 'fqc' },
  ], '提交反馈');
  expect(String(createRow!.requestId), 'requestId 取 Idempotency-Key').toBe(createKey);
  // 敏感值库里搜不到；changeSummary 只记「改过」。
  expect(JSON.stringify(await logs(connection)), `操作记录里搜不到联系方式 ${contact}`).not.toContain(contact);
  expect(summaryOf(createRow!).changed.find((entry) => entry.field === 'senderContact'))
    .toEqual({ field: 'senderContact', changed: true });
  expect(String(summaryOf(createRow!).changed.find((entry) => entry.field === 'content')?.after))
    .toBe(String(dataOf(created).content));

  // 改字段：白名单字段有前后值；不在白名单里的字段只回「改过」。
  before = (await logs(connection)).length;
  const note = `改过的备注 ${marker()}`;
  await expectStatus(
    await admin.fetch(`/quality/feedbacks/${feedbackId}`, write({
      note,
      customerName: `改过的客户${marker()}`,
      attachmentIds: [],
    }, 'PATCH')),
    200,
  );
  const [updateRow] = await expectMore(connection, before, [
    { action: 'update', docId: feedbackId },
  ], '改反馈');
  const changed = summaryOf(updateRow!).changed;
  expect(changed.find((entry) => entry.field === 'note')).toEqual(
    { field: 'note', before: null, after: note },
  );
  expect(changed.find((entry) => entry.field === 'attachmentIds'))
    .toEqual({ field: 'attachmentIds', changed: true });

  // 丢弃：理由从端点入参透传。
  const discardId = String(dataOf(await expectStatus(
    await admin.fetch('/quality/feedbacks', write({
      channel: 'web',
      content: `待丢弃反馈 ${marker()}`,
    })),
    201,
  )).id ?? '');
  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/quality/feedbacks/${discardId}/discard`, write({ reason: 'duplicate' })),
    200,
  );
  await expectMore(connection, before, [
    { action: 'discard', docId: discardId, reason: 'duplicate' },
  ], '丢弃反馈');

  // 附件：上传端点自身的写也留一行。
  const file = await uploadFile(admin, 'r079-feedback.pdf');
  expect(file.status, `上传附件失败：${await file.clone().text()}`).toBe(201);
  const fileId = String((await jsonOf(file)).id ?? '');
  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch('/quality/feedback-files', {
      method: 'POST',
      headers: { origin: ORIGIN },
      body: (() => {
        const form = new FormData();
        form.append('file', new File([Buffer.from('%PDF-1.4\n附件内容')], 'r079-feedback-2.pdf', { type: 'application/pdf' }));
        return form;
      })(),
    }),
    201,
  );
  const afterUpload = await logs(connection);
  expect(afterUpload.length, '上传附件恰好多一行').toBe(before + 1);
  expect(afterUpload[before]!.action).toBe('upload');
  expect(fileId).not.toBe('');
}, TIMEOUT);

test('质量接入与路由规则：投递 / 整单替换各多一行', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const departmentId = String(dataOf(await expectStatus(
    await admin.fetch('/departments', write({
      title: `R079质量部${marker()}`,
      code: unique('R079D'),
      kind: 'department',
    })),
    201,
  )).id ?? '');
  expect(departmentId).not.toBe('');

  // 路由规则整单替换：docId 用稳定键，没有稳定单据 id。
  let before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch('/quality/routing-rules', write({
      rules: [{ category: 'process', departmentId }],
    }, 'PUT')),
    200,
  );
  await expectMore(connection, before, [
    { action: 'replace', docId: 'routing-rules', docType: 'fqc' },
  ], '替换路由规则');

  // 投递：写 message 与初筛两个表，但这是同一次投递、同一个函数，记一行。
  const intakeKey = key();
  before = (await logs(connection)).length;
  const intake = await expectStatus(
    await admin.fetch('/quality/intake', idemWrite({
      channel: 'wechat',
      contentType: 'text',
      content: `R079 投递正文 ${marker()}`,
      externalId: `ext-${marker()}`,
      senderContact: `1380000${marker().slice(0, 4)}`,
    }, intakeKey)),
    201,
  );
  const screeningId = String(((dataOf(intake).screening as Row | undefined)?.id) ?? '');
  expect(screeningId).not.toBe('');
  const [intakeRow] = await expectMore(connection, before, [
    { action: 'intake', docId: screeningId, docType: 'fqc' },
  ], '客户消息投递');
  expect(String(intakeRow!.requestId)).toBe(intakeKey);
}, TIMEOUT);

test('质量初筛与工单：评审 / 派单（含代建工单）/ 改经办人 / 流转各多一行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const departmentId = String(dataOf(await expectStatus(
    await admin.fetch('/departments', write({
      title: `R079派单部${marker()}`,
      code: unique('R079D'),
      kind: 'department',
    })),
    201,
  )).id ?? '');
  await expectStatus(
    await admin.fetch('/quality/routing-rules', write({
      rules: [{ category: 'process', departmentId }],
    }, 'PUT')),
    200,
  );

  const makeScreening = async (): Promise<string> => {
    const intake = await expectStatus(
      await admin.fetch('/quality/intake', write({
        channel: 'wechat',
        contentType: 'text',
        content: `R079 派单素材 ${marker()}`,
      })),
      201,
    );
    return String(((dataOf(intake).screening as Row | undefined)?.id) ?? '');
  };

  // 评审：确认初筛。
  let screeningId = await makeScreening();
  let before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/quality/screenings/${screeningId}/review`, write({
      category: 'process', severity: 'minor',
    })),
    200,
  );
  await expectMore(connection, before, [
    { action: 'review', docId: screeningId, docType: 'fqc' },
  ], '评审初筛');

  // 派单：本端点代建工单，代建那一行也记在操作人/请求下，理由写明来源。
  screeningId = await makeScreening();
  const dispatchKey = key();
  before = (await logs(connection)).length;
  const dispatched = await expectStatus(
    await admin.fetch(`/quality/screenings/${screeningId}/dispatch`, idemWrite({
      category: 'process', severity: 'minor', departmentId,
    }, dispatchKey)),
    201,
  );
  const ticketId = String(dataOf(dispatched).id ?? '');
  expect(ticketId).not.toBe('');
  const dispatchRows = await expectMore(connection, before, [
    { action: 'dispatch', docId: screeningId },
    { action: 'create', docId: ticketId },
  ], '派单并代建工单');
  const ticketRow = dispatchRows.find((row) => row.action === 'create')!;
  expect(String(ticketRow.requestId)).toBe(dispatchKey);
  expect(String(ticketRow.reason)).toContain(screeningId);

  // 改经办人：清空经办人（null），不改状态。
  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/quality/tickets/${ticketId}/assignee`, write({ assigneeId: null })),
    200,
  );
  await expectMore(connection, before, [
    { action: 'assign', docId: ticketId, docType: 'fqc' },
  ], '改经办人');

  // 流转：open → in_progress。
  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/quality/tickets/${ticketId}/transitions`, write({ name: 'accept' })),
    200,
  );
  await expectMore(connection, before, [
    { action: 'transition', docId: ticketId, docType: 'fqc' },
  ], '工单流转');
}, TIMEOUT);

test('检验单五端点：建 / 改 / 完成 / 撤回完成 / 作废各多一行；同事务失败回滚', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const order = await submittedPurchase(admin, itemId);

  // 建单。
  let before = (await logs(connection)).length;
  const created = await expectStatus(
    await admin.fetch('/inspections', write({
      purchaseOrderId: order.id,
      lines: [inspectionLine(itemId)],
    })),
    201,
  );
  const inspectionId = String(created.id ?? '');
  expect(inspectionId).not.toBe('');
  await expectMore(connection, before, [
    { action: 'create', docId: inspectionId, docType: 'inspectionOrders' },
  ], '建检验单');

  // 改草稿行。
  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/inspections/${inspectionId}`, write({
      remark: `复检说明 ${marker()}`,
    }, 'PATCH')),
    200,
  );
  await expectMore(connection, before, [
    { action: 'update', docId: inspectionId, docType: 'inspectionOrders' },
  ], '改检验单');

  // 完成。
  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/inspections/${inspectionId}/complete`, write()),
    200,
  );
  await expectMore(connection, before, [
    { action: 'complete', docId: inspectionId, docType: 'inspectionOrders' },
  ], '完成检验单');

  // 撤回完成（R-070 补记：动作码 revokeComplete，理由透传）。
  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/inspections/${inspectionId}/revoke-complete`, write({
      reason: 'R070 误点完成，撤回重做',
    })),
    200,
  );
  await expectMore(connection, before, [
    {
      action: 'revokeComplete', docId: inspectionId, docType: 'inspectionOrders',
      reason: 'R070 误点完成，撤回重做',
    },
  ], '撤回完成检验单');

  // 作废（R-080：理由从端点入参透传）。
  const voidOrder = await submittedPurchase(admin, itemId);
  const voidCreated = await expectStatus(
    await admin.fetch('/inspections', write({
      purchaseOrderId: voidOrder.id,
      lines: [inspectionLine(itemId)],
    })),
    201,
  );
  const voidId = String(voidCreated.id ?? '');
  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/inspections/${voidId}/void`, write({ reason: 'R080 录错了重复单' })),
    200,
  );
  await expectMore(connection, before, [
    { action: 'void', docId: voidId, docType: 'inspectionOrders', reason: 'R080 录错了重复单' },
  ], '作废检验单');

  // 失败回滚：建单时重复绑定同一个附件，docFiles.bind 在事务里失败，操作记录跟着回滚。
  const file = await uploadFile(admin, 'r079-inspection.pdf');
  expect(file.status, `上传附件失败：${await file.clone().text()}`).toBe(201);
  const fileId = String((await jsonOf(file)).id ?? '');
  const rollbackOrder = await submittedPurchase(admin, itemId);
  before = (await logs(connection)).length;
  const failed = await expectStatus(
    await admin.fetch('/inspections', write({
      purchaseOrderId: rollbackOrder.id,
      lines: [inspectionLine(itemId)],
      fileIds: [fileId, fileId],
    })),
    422,
  );
  expect(String(failed.error?.reason)).toBe('FILE_UNAVAILABLE');
  expect((await logs(connection)).length, '业务写入失败不留操作记录').toBe(before);
}, TIMEOUT);

test('MES 设置八端点：工作中心 / 工序 / 路线 / 步骤 / 工价各多一行，工价敏感值不落库', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);

  let before = (await logs(connection)).length;
  const center = await expectStatus(
    await admin.fetch('/work-centers', write({ code: unique('WC'), name: 'R079工作中心', workerCount: 7 })),
    201,
  );
  await expectMore(connection, before, [
    { action: 'create', docId: String(center.id), docType: 'workCenters' },
  ], '建工作中心');

  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/work-centers/${String(center.id)}`, write({ name: '改名工作中心' }, 'PATCH')),
    200,
  );
  await expectMore(connection, before, [
    { action: 'update', docId: String(center.id) },
  ], '改工作中心');

  before = (await logs(connection)).length;
  const operation = await expectStatus(
    await admin.fetch('/operations', write({ code: unique('OP'), name: 'R079工序', sortOrder: 3 })),
    201,
  );
  await expectMore(connection, before, [
    { action: 'create', docId: String(operation.id), docType: 'operations' },
  ], '建工序');

  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/operations/${String(operation.id)}`, write({ name: '改名工序' }, 'PATCH')),
    200,
  );
  await expectMore(connection, before, [
    { action: 'update', docId: String(operation.id) },
  ], '改工序');

  before = (await logs(connection)).length;
  const route = await expectStatus(
    await admin.fetch('/process-routes', write({ name: 'R079工艺路线', productId: itemId })),
    201,
  );
  await expectMore(connection, before, [
    { action: 'create', docId: String(route.id), docType: 'processRoutes' },
  ], '建工艺路线');

  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/process-routes/${String(route.id)}`, write({ name: '改名工艺路线' }, 'PATCH')),
    200,
  );
  await expectMore(connection, before, [
    { action: 'update', docId: String(route.id) },
  ], '改工艺路线');

  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/process-routes/${String(route.id)}/steps`, write({
      steps: [{ operationId: operation.id, stepNo: 1 }],
    }, 'PATCH')),
    200,
  );
  await expectMore(connection, before, [
    { action: 'replace', docId: String(route.id) },
  ], '替换路线步骤');

  // 工价：单价是本端点原本就收、operation_prices 原本就存的字段；登记为敏感，只记「改过」。
  const unitPrice = 12345.67;
  const priceKey = key();
  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch('/operation-prices', idemWrite({
      itemId, operationId: operation.id, unitPrice, note: 'R079 工价',
    }, priceKey)),
    201,
  );
  const [priceRow] = await expectMore(connection, before, [
    { action: 'upsert', docId: itemId },
  ], '写工价');
  expect(String(priceRow!.requestId)).toBe(priceKey);
  expect(summaryOf(priceRow!).changed.find((entry) => entry.field === 'unitPrice'))
    .toEqual({ field: 'unitPrice', changed: true });
  expect(JSON.stringify(await logs(connection)), '操作记录里搜不到工价单价').not.toContain('12345.67');
  const stored = await connection.query.selectFrom('operationPrices')
    .select('unitPrice').where('itemId', '=', itemId)
    .where('operationId', '=', String(operation.id)).executeTakeFirst();
  expect(Number(stored?.unitPrice), '业务表确实存了单价').toBe(unitPrice);
  expect(summaryOf(priceRow!).changed.find((entry) => entry.field === 'note')?.after).toBe('R079 工价');
}, TIMEOUT);

test('工艺文件三端点：建版本 / 追加变更（理由透传）/ 停用各多一行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const itemId = await createItem(connection);
  const fileId = String((await jsonOf(await uploadFile(admin, 'r079-doc.pdf'))).id ?? '');
  expect(fileId).not.toBe('');

  let before = (await logs(connection)).length;
  const doc = await expectStatus(
    await admin.fetch('/process-documents', idemWrite({
      itemId, fileId, category: 'drawing', name: 'R079装配图.pdf',
    }, key())),
    201,
  );
  const docId = String(doc.id ?? '');
  expect(docId).not.toBe('');
  await expectMore(connection, before, [
    { action: 'create', docId, docType: 'processDocuments' },
  ], '建工艺文件版本');

  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/process-documents/${docId}/changes`, idemWrite({
      reason: '修订尺寸标注',
    }, key())),
    201,
  );
  await expectMore(connection, before, [
    { action: 'append', docId, reason: '修订尺寸标注' },
  ], '追加变更记录');

  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/process-documents/${docId}/disable`, idemWrite(
      {}, key())),
    200,
  );
  await expectMore(connection, before, [
    { action: 'disable', docId },
  ], '停用工艺文件');
  const disabled = (await logs(connection)).at(-1)!;
  expect(disabled.reason, '停用不需要理由，reason 留空').toBeNull();
}, TIMEOUT);
