// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { DatabaseConnection } from '@nocobase/db';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import {
  PINNED_PENDING_COUNT,
  WRITE_ENDPOINT_REGISTRY,
} from '../../server/operation-log-registry.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  get,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-079 接入批次 ②（请购、请款报销与审批）：逐端点验「调用后恰好多一行操作记录，
 * action 与 docId 对得上」；业务写入回滚、敏感字段不落值、审批时间线不动各有一条。
 * 全部走真实 HTTP + 真 Postgres，测试数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 45_000;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);
type App = Parameters<typeof signIn>[0];

interface Body extends Row {
  id?: string;
  data?: Row;
  status?: string;
  docNo?: string;
  approvalId?: string | null;
  error?: { reason?: string };
  lines?: Row[];
}

const writeWithIdem = (body: unknown, key: string, method = 'POST'): RequestInit => {
  const init = write(body, method);
  return { ...init, headers: { ...(init.headers as Record<string, string>), 'Idempotency-Key': key } };
};

async function bodyOf(response: Response): Promise<Body & { _text: string }> {
  const text = await response.text();
  let parsed: Body;
  try {
    parsed = JSON.parse(text) as Body;
  } catch {
    parsed = { raw: text };
  }
  return { ...parsed, _text: text };
}

async function expectStatus(
  response: Response,
  status: number,
): Promise<Body & { _text: string }> {
  const body = await bodyOf(response);
  expect(response.status, `期望 ${status}，实际 ${response.status}：${body._text}`).toBe(status);
  return body;
}

const dataOf = (body: Body): Row => (body.data ?? {}) as Row;

async function makeUser(
  admin: TestSession,
  app: App,
  prefix: string,
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `r079${prefix.replaceAll('-', '')}${marker()}`;
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: 'R079-request-test-123!',
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  const id = String(dataOf(created).id ?? created.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(app, { username, password: 'R079-request-test-123!' }) };
}

async function makeDepartment(
  admin: TestSession,
  connection: DatabaseConnection,
  managerId: string,
): Promise<{ id: string }> {
  const code = unique('DEPT');
  const created = await expectStatus(
    await admin.fetch('/departments', write({ title: `请购部${code}`, code, kind: 'department' })),
    201,
  );
  const id = String(dataOf(created).id ?? '');
  expect(id).not.toBe('');
  await connection.query.updateTable('departments')
    .set({ managerId, active: true }).where('id', '=', id).execute();
  return { id };
}

async function logs(connection: DatabaseConnection): Promise<readonly Row[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as Row[];
}

/** 断言这次调用恰好多一行，并且动作码与单据标识都对得上。 */
async function expectOneMore(
  connection: DatabaseConnection,
  before: number,
  action: string,
  docId: string,
): Promise<Row> {
  const after = await logs(connection);
  expect(after.length, `调用后恰好多一行（action=${action}, docId=${docId}）`).toBe(before + 1);
  const row = after.find((entry) =>
    entry.action === action && entry.docId === docId);
  expect(row, `找不到 action=${action}, docId=${docId} 的那行`).toBeDefined();
  return row!;
}

/** 转单：源单 convert 一行、代建单据 create 一行；同请求、同操作人，理由互指业务单号。 */
async function expectConvertPair(
  connection: DatabaseConnection,
  before: number,
  aDocType: string,
  bDocType: string,
  aDocId: string,
  bDocId: string,
): Promise<{ a: Row; b: Row }> {
  const after = await logs(connection);
  expect(after.length, `转单后恰好多两行（${aDocType} → ${bDocType}）`).toBe(before + 2);
  const added = after.slice(before);
  const a = added.find((entry) =>
    entry.docType === aDocType && entry.action === 'convert' && String(entry.docId) === aDocId);
  const b = added.find((entry) =>
    entry.docType === bDocType && entry.action === 'create' && String(entry.docId) === bDocId);
  expect(a, `找不到 ${aDocType}/convert 那行`).toBeDefined();
  expect(b, `找不到 ${bDocType}/create 那行`).toBeDefined();
  expect(String(a!.docNo ?? ''), '源单行带业务单号').not.toBe('');
  expect(String(b!.docNo ?? ''), '代建单据行带业务单号').not.toBe('');
  expect(a!.requestId, '两行共用 requestId').toBe(b!.requestId);
  expect(a!.actorId, '两行同一个操作人').toBe(b!.actorId);
  expect(String(a!.reason ?? ''), '源单理由写明转成哪张单').toContain(String(b!.docNo));
  expect(String(b!.reason ?? ''), '代建单据理由写明来源').toContain(String(a!.docNo));
  return { a: a!, b: b! };
}

async function pendingTask(session: TestSession): Promise<Row> {
  const body = await expectStatus(
    await session.fetch('/approvals/tasks?scope=pending', get()),
    200,
  );
  const rows = (body.data ?? []) as Row[];
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/** 审批人解析会带上 root；把所有待办逐个批完，单据才真的approved。 */
async function approveAll(
  approvalId: string,
  admin: TestSession,
  approver: TestSession,
  approverId: string,
  connection: DatabaseConnection,
): Promise<void> {
  for (;;) {
    const rows = await connection.query
      .selectFrom('approvalRecords')
      .innerJoin('approvalRounds', 'approvalRecords.roundId', 'approvalRounds.id')
      .select(['approvalRecords.id as id', 'approvalRecords.assigneeId as assigneeId'])
      .where('approvalRounds.approvalId', '=', approvalId)
      .where('approvalRecords.status', '=', 'pending')
      .execute();
    if (rows.length === 0) return;
    const row = rows[0]!;
    const session = String(row.assigneeId) === approverId ? approver : admin;
    await expectStatus(
      await session.fetch(`/approvals/tasks/${String(row.id)}/approve`, write()),
      200,
    );
  }
}

async function makeDirectApproval(
  admin: TestSession,
  approverId: string,
  candidateId: string,
  submit: boolean,
): Promise<string> {
  const created = await expectStatus(
    await admin.fetch('/approvals', write({
      collectionName: 'purchaseRequests',
      dataKey: `r079-${marker()}`,
      workflowKey: 'simple',
      data: { amount: 1, approvers: [approverId], candidates: [candidateId] },
      submit,
    })),
    201,
  );
  const id = String(dataOf(created).id ?? '');
  expect(id).not.toBe('');
  return id;
}

// R-017 指派片另加一条 /api/approvals/:id/assign，本片 再添请购单撤回一条（各自单独的表），
// 本前缀下变成 22 条；守门只认这里写死的数字，新增端点必须同步改这一处。
test('登记表：本批 22 条全部 wired，剩下的恰好是钉住的待接入条数', async () => {
  const prefixes = ['/api/purchase-requests', '/api/finance-requests', '/api/approvals'];
  const rows = WRITE_ENDPOINT_REGISTRY.filter((row) =>
    prefixes.some((prefix) => row.pathPattern.startsWith(prefix)));
  expect(rows).toHaveLength(22);
  expect(rows.every((row) => row.status === 'wired'), '本批 22 条全部 wired').toBe(true);
  expect(WRITE_ENDPOINT_REGISTRY.filter((row) => row.status === 'pending')).toHaveLength(PINNED_PENDING_COUNT);
});

test('请购单六端点：建单/改单/改明细/提交/作废各一行，转订单源单与新单各一行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'pr-planner', ['planning']);
  const approver = await makeUser(admin, testApp, 'pr-approver', ['staff']);
  const buyer = await makeUser(admin, testApp, 'pr-buyer', ['purchase']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const item = await createItem(connection);

  const path = '/purchase-requests';
  let before = (await logs(connection)).length;
  const idemCreate = `r079-create-${marker()}`;
  const draft = await expectStatus(
    await planner.session.fetch(path, writeWithIdem(
      { departmentId: department.id, description: '旺季备货' }, idemCreate)),
    201,
  );
  const id = String(draft.id ?? '');
  expect(id).not.toBe('');
  let row = await expectOneMore(connection, before, 'create', id);
  expect(row.docType).toBe('purchaseRequests');
  expect(row.docNo).toBe(draft.docNo);
  expect(row.requestId, 'requestId 取 Idempotency-Key').toBe(idemCreate);

  before = (await logs(connection)).length;
  await expectStatus(
    await planner.session.fetch(`${path}/${id}`, write({ description: '改过的说明' }, 'PATCH')),
    200,
  );
  row = await expectOneMore(connection, before, 'update', id);
  const summary = JSON.parse(String(row.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
  };
  expect(summary.changed).toEqual(expect.arrayContaining([
    { field: 'description', before: '旺季备货', after: '改过的说明' },
  ]));

  before = (await logs(connection)).length;
  await expectStatus(
    await planner.session.fetch(`${path}/${id}/lines`, write({
      lines: [{ itemId: item, qty: 12, expectedPrice: 5 }],
    })),
    200,
  );
  row = await expectOneMore(connection, before, 'set_lines', id);
  expect(String(row.changeSummary)).toContain('estimatedTotal');

  before = (await logs(connection)).length;
  const idemSubmit = `r079-submit-${marker()}`;
  const submitted = await expectStatus(
    await planner.session.fetch(`${path}/${id}/submit`, writeWithIdem({}, idemSubmit)),
    200,
  );
  expect(String(submitted.approvalId ?? '')).not.toBe('');
  const submitRow = await expectOneMore(connection, before, 'submit', id);
  expect(submitRow.requestId, '提交那次请求的 requestId').toBe(idemSubmit);

  // 作废用第二张草稿，避免同一单据上多个动作混在一起数不清。
  before = (await logs(connection)).length;
  const voidDraft = await expectStatus(
    await planner.session.fetch(path, write({ departmentId: department.id })),
    201,
  );
  const voidId = String(voidDraft.id ?? '');
  const afterCreate = (await logs(connection)).length;
  expect(afterCreate).toBe(before + 1);
  before = afterCreate;
  await expectStatus(
    await planner.session.fetch(`${path}/${voidId}/void`, write({ reason: 'R080 测试作废原因' })),
    200,
  );
  row = await expectOneMore(connection, before, 'void', voidId);
  expect(String(row.reason ?? '')).not.toBe('');

  const task = await pendingTask(approver.session);
  before = (await logs(connection)).length;
  await expectStatus(
    await approver.session.fetch(`/approvals/tasks/${String(task.id)}/approve`, write({ comment: '同意' })),
    200,
  );
  await expectOneMore(connection, before, 'approve', String(submitted.approvalId ?? ''));

  before = (await logs(connection)).length;
  const converted = await expectStatus(
    await buyer.session.fetch(`${path}/${id}/create-order`, write()),
    200,
  );
  expect(String(converted.purchaseOrderId ?? '')).not.toBe('');
  await expectConvertPair(connection, before, 'purchaseRequests', 'purchaseOrders', id,
    String(converted.purchaseOrderId));
}, TIMEOUT);

test('请款报销五端点：建单/改单/提交/作废各一行，转报销源单与新单各一行', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeUser(admin, testApp, 'fr-staff', ['staff']);
  const approver = await makeUser(admin, testApp, 'fr-approver', ['finance']);
  await createEmployee(connection, staff.id);
  await createEmployee(connection, approver.id);

  const path = '/finance-requests';
  let before = (await logs(connection)).length;
  const draft = await expectStatus(
    await staff.session.fetch(path, write({
      docType: 'payment_request', amount: 100, reason: '差旅报销',
    })),
    201,
  );
  const id = String(draft.id ?? '');
  expect(id).not.toBe('');
  await expectOneMore(connection, before, 'create', id);

  before = (await logs(connection)).length;
  await expectStatus(
    await staff.session.fetch(`${path}/${id}`, write({ amount: 120 }, 'PATCH')),
    200,
  );
  let row = await expectOneMore(connection, before, 'update', id);
  const summary = JSON.parse(String(row.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
  };
  expect(summary.changed).toEqual(expect.arrayContaining([
    { field: 'amount', before: 100, after: 120 },
  ]));

  before = (await logs(connection)).length;
  const submitted = await expectStatus(
    await staff.session.fetch(`${path}/${id}/submit`, write()),
    200,
  );
  expect(submitted.status).toBe('approving');
  await expectOneMore(connection, before, 'submit', id);

  before = (await logs(connection)).length;
  const voidDraft = await expectStatus(
    await staff.session.fetch(path, write({ docType: 'payment_request', amount: 50 })),
    201,
  );
  const voidId = String(voidDraft.id ?? '');
  const afterCreate = (await logs(connection)).length;
  expect(afterCreate).toBe(before + 1);
  before = afterCreate;
  await expectStatus(
    await staff.session.fetch(`${path}/${voidId}/void`, write({ reason: 'R080 测试作废原因' })),
    200,
  );
  row = await expectOneMore(connection, before, 'void', voidId);
  expect(String(row.reason ?? '')).not.toBe('');

  before = (await logs(connection)).length;
  await approveAll(String(submitted.approvalId ?? ''), admin, approver.session, approver.id, connection);
  const afterApprove = (await logs(connection)).length;
  expect(afterApprove, '每个审批动作各记一条').toBeGreaterThan(before);
  // RS-FIN-018：批准时自动生成草稿；convert/create 两行随审批一批写入，以系统身份记录。
  const after = await expectStatus(await staff.session.fetch(`${path}/${id}`, get()), 200);
  const expenseRecordId = String(after.expenseRecordId ?? '');
  expect(expenseRecordId).not.toBe('');
  const all = await logs(connection);
  const source = all.find((entry) =>
    entry.docType === 'financeRequests' && entry.action === 'convert' && String(entry.docId) === id);
  const expense = all.find((entry) =>
    entry.docType === 'expenses' && entry.action === 'create' && String(entry.docId) === expenseRecordId);
  expect(source, '自动生成应写源单 convert 记录').toBeDefined();
  expect(expense, '自动生成应写支出 create 记录').toBeDefined();
  expect(String(source!.actorId)).toBe('system');
  expect(String(expense!.actorId)).toBe('system');
  expect(source!.requestId).toBe(expense!.requestId);
  expect(String(source!.reason ?? '')).toContain(String(expense!.docNo ?? ''));
  expect(String(expense!.reason ?? '')).toContain(String(source!.docNo ?? ''));
}, TIMEOUT);

test('审批撤回/中止：不带原因 400 且不多行，带原因 200 且原因可读回', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'ap-approver', ['staff']);
  const candidate = await makeUser(admin, testApp, 'ap-candidate', ['staff']);

  let before = (await logs(connection)).length;
  const draftId = await makeDirectApproval(admin, approver.id, candidate.id, false);
  await expectOneMore(connection, before, 'create', draftId);

  before = (await logs(connection)).length;
  await expectStatus(
    await admin.fetch(`/approvals/${draftId}`, write({
      data: { amount: 1, approvers: [approver.id], candidates: [candidate.id] },
      submit: true,
    }, 'PATCH')),
    200,
  );
  await expectOneMore(connection, before, 'update', draftId);

  // 撤回：不带原因 400、不多行；带原因 200、原因可读回。
  const withdrawId = await makeDirectApproval(admin, approver.id, candidate.id, true);
  before = (await logs(connection)).length;
  const deniedWithdraw = await admin.fetch(`/approvals/${withdrawId}/withdraw`, write());
  expect(deniedWithdraw.status, '撤回不带原因应 400').toBe(400);
  expect((await bodyOf(deniedWithdraw)).error?.reason).toBe('OPLOG_REASON_REQUIRED');
  expect((await logs(connection)).length, '400 时不多行').toBe(before);
  const withdrawReason = '填错金额，撤回重填';
  await expectStatus(
    await admin.fetch(`/approvals/${withdrawId}/withdraw`, write({ reason: withdrawReason })),
    200,
  );
  let row = await expectOneMore(connection, before, 'withdraw', withdrawId);
  expect(row.reason, '撤回原因写进 reason 列').toBe(withdrawReason);
  expect(row.docType).toBe('approval');

  // 中止：不带原因 400、不多行；带原因 200、原因可读回。
  const abortId = await makeDirectApproval(admin, approver.id, candidate.id, true);
  before = (await logs(connection)).length;
  const deniedAbort = await admin.fetch(`/approvals/${abortId}/abort`, write());
  expect(deniedAbort.status, '中止不带原因应 400').toBe(400);
  expect((await bodyOf(deniedAbort)).error?.reason).toBe('OPLOG_REASON_REQUIRED');
  expect((await logs(connection)).length, '400 时不多行').toBe(before);
  const abortReason = '业务取消，不再审批';
  await expectStatus(
    await admin.fetch(`/approvals/${abortId}/abort`, write({ reason: abortReason })),
    200,
  );
  row = await expectOneMore(connection, before, 'abort', abortId);
  expect(row.reason, '中止原因写进 reason 列').toBe(abortReason);
  expect(row.docType).toBe('approval');
}, TIMEOUT);

test('审批五个任务动作各多一行；审批通过不改审批时间线条数', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'ac-approver', ['staff']);
  const candidate = await makeUser(admin, testApp, 'ac-candidate', ['staff']);
  // 转交与加签的目标要在职，否则服务端按新规则回 422。
  await createEmployee(connection, candidate.id, 'active');

  let before = (await logs(connection)).length;
  const approvedId = await makeDirectApproval(admin, approver.id, candidate.id, true);
  const afterCreate = (await logs(connection)).length;
  expect(afterCreate).toBe(before + 1);
  before = afterCreate;
  const task = await pendingTask(approver.session);
  // 基线在审批单与任务建好之后再取：审批动作本身不应增删时间线行。
  const beforeRound = (await connection.query.selectFrom('approvalRounds').selectAll().execute()).length;
  const beforeRecord = (await connection.query.selectFrom('approvalRecords').selectAll().execute()).length;
  await expectStatus(
    await approver.session.fetch(`/approvals/tasks/${String(task.id)}/approve`, write({ comment: '同意' })),
    200,
  );
  const approveLog = await expectOneMore(connection, before, 'approve', approvedId);
  // 审批意见进 changeSummary，不占 reason 列；撤回 / 中止的原因写在 reason 列，两者并存互不覆盖。
  expect(String(approveLog.changeSummary ?? ''), '审批意见进 changeSummary').toContain('同意');
  expect(approveLog.reason ?? null, '审批意见不写进 reason 列').toBeNull();
  expect((await connection.query.selectFrom('approvalRounds').selectAll().execute()).length,
    '审批轮次条数不变').toBe(beforeRound);
  expect((await connection.query.selectFrom('approvalRecords').selectAll().execute()).length,
    '审批任务条数不变').toBe(beforeRecord);

  const actions = [
    { action: 'reject', body: { comment: '否决' } },
    { action: 'return', body: { comment: '补材料' } },
  ] as const;
  for (const entry of actions) {
    const id = await makeDirectApproval(admin, approver.id, candidate.id, true);
    const afterSetup = (await logs(connection)).length;
    const task = await pendingTask(approver.session);
    const beforeAction = (await logs(connection)).length;
    expect(beforeAction).toBe(afterSetup);
    await expectStatus(
      await approver.session.fetch(`/approvals/tasks/${String(task.id)}/${entry.action}`, write(entry.body)),
      200,
    );
    await expectOneMore(connection, beforeAction, entry.action, id);
  }

  const delegateId = await makeDirectApproval(admin, approver.id, candidate.id, true);
  (await logs(connection)).length;
  const delegateTask = await pendingTask(approver.session);
  before = (await logs(connection)).length;
  await expectStatus(
    await approver.session.fetch(`/approvals/tasks/${String(delegateTask.id)}/delegate`, write({
      toUserId: candidate.id, comment: '交给同事',
    })),
    200,
  );
  await expectOneMore(connection, before, 'delegate', delegateId);

  const addSignId = await makeDirectApproval(admin, approver.id, candidate.id, true);
  const addSignTask = await pendingTask(approver.session);
  before = (await logs(connection)).length;
  await expectStatus(
    await approver.session.fetch(`/approvals/tasks/${String(addSignTask.id)}/add-sign`, write({
      userIds: [candidate.id], comment: '加签',
    })),
    200,
  );
  await expectOneMore(connection, before, 'add_sign', addSignId);
}, TIMEOUT);

test('同事务：业务写入在提交前失败，操作记录一行不留', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, testApp, 'rb-planner', ['planning']);
  await createEmployee(connection, planner.id);
  const department = await makeDepartment(admin, connection, admin.user.id);

  // 先把附件上传成自己的，再用重复 id 让 docFiles.bind 在事务里抛错。
  const form = new FormData();
  form.append('file', new File([Buffer.from('%PDF-1.4\n附件内容')], '需求说明.pdf', { type: 'application/pdf' }));
  const file = await expectStatus(
    await planner.session.fetch('/doc-files', {
      method: 'POST',
      headers: { origin: 'http://localhost' },
      body: form,
    }),
    201,
  );
  const fileId = String(file.id ?? '');
  expect(fileId).not.toBe('');

  const before = (await logs(connection)).length;
  const failed = await expectStatus(
    await planner.session.fetch('/purchase-requests', write({
      departmentId: department.id, fileIds: [fileId, fileId],
    })),
    422,
  );
  expect(failed.error?.reason).toBe('FILE_UNAVAILABLE');
  expect((await logs(connection)).length, '建单失败不留操作记录').toBe(before);
}, TIMEOUT);

test('敏感字段：真实 PATCH 改经办人（本批端点本来就收且落库的敏感输入），库与读端点都只回「改过」', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeUser(admin, testApp, 'frs-staff', ['staff']);
  const other = await makeUser(admin, testApp, 'frs-other', ['staff']);
  await createEmployee(connection, staff.id);
  await createEmployee(connection, other.id);
  const draft = await expectStatus(
    await staff.session.fetch('/finance-requests', write({ docType: 'payment_request', amount: 100 })),
    201,
  );
  const id = String(draft.id ?? '');
  const idem = `r079-sensitive-${marker()}`;
  await expectStatus(
    await staff.session.fetch(`/finance-requests/${id}`, writeWithIdem(
      { amount: 120, handlerUserId: other.id }, idem, 'PATCH')),
    200,
  );

  const rows = await logs(connection);
  const row = rows.find((entry) => entry.docId === id && entry.action === 'update');
  expect(row, '这次 PATCH 的操作记录存在').toBeDefined();
  expect(row!.requestId, 'requestId 取 Idempotency-Key').toBe(idem);
  const summary = JSON.parse(String(row!.changeSummary)) as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
  };
  expect(summary.changed.find((entry) => entry.field === 'amount')).toEqual({
    field: 'amount', before: 100, after: 120,
  });
  // 经办人标识是请款 PATCH 原本就收、业务表本来就存的字段；登记为敏感，日志里只留「改过」。
  expect(summary.changed.find((entry) => entry.field === 'handlerUserId')).toEqual({
    field: 'handlerUserId', changed: true,
  });
  expect(JSON.stringify(rows), `操作记录库里搜不到经办人标识 ${other.id}`).not.toContain(other.id);
  const stored = await connection.query.selectFrom('financeRequestDocs')
    .select('handlerUserId').where('id', '=', id).executeTakeFirst();
  expect(String(stored?.handlerUserId), '业务表确实存了新经办人').toBe(other.id);

  const query = await expectStatus(
    await admin.fetch('/operation-logs/query?pageSize=100&docType=financeRequests', get()), 200,
  );
  const read = ((query.items ?? []) as Row[]).find((entry) => entry.requestId === idem);
  expect(read, '读端点查到这条').toBeDefined();
  const readSummary = (typeof read!.changeSummary === 'string'
    ? JSON.parse(read!.changeSummary)
    : read!.changeSummary) as {
    changed: { field: string; before?: unknown; after?: unknown; changed?: boolean }[];
  };
  expect(readSummary.changed.find((entry) => entry.field === 'handlerUserId'), '读端点只回改过').toEqual({
    field: 'handlerUserId', changed: true,
  });
  expect(JSON.stringify(read), `读端点不回经办人标识 ${other.id}`).not.toContain(other.id);
}, TIMEOUT);
