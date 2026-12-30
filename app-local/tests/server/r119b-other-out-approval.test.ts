// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createEmployee,
  createPartner,
  makeRoleUser,
  unique,
  write as sharedWrite,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-119 第二片（R119-02）：手工建的其他出库先提交审批、通过后才能过账；管理员直通；
 * 系统生成的其他出库（盘点 / 调拨 / 委外 / 旧数据导入）照旧过账。真 Postgres，数据编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const PASSWORD = 'R119b-approval-test-123!';
const TIMEOUT = 30_000;

interface ErrorBody {
  reason?: string;
  message?: string;
  localizedMessage?: { locale?: string; message?: string };
}
interface Body extends Row {
  items?: Row[];
  data?: Row;
  error?: ErrorBody;
  lines?: Row[];
}

const write = (body: unknown = {}, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'accept-language': 'zh-CN',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const uploadCsv = (text: string): RequestInit => {
  const form = new FormData();
  form.append('file', new Blob([text], { type: 'text/csv' }), 'stock-docs.csv');
  return { method: 'POST', headers: { origin: ORIGIN }, body: form };
};
const csvText = (
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string => [headers.join(','), ...rows.map((row) => row.join(','))].join('\r\n');
const zhGet = (): RequestInit => ({
  method: 'GET',
  headers: { 'accept-language': 'zh-CN' },
});

const jsonBody = async (response: Response): Promise<Body & { _text: string }> => {
  const text = await response.text();
  let parsed: Body;
  try {
    parsed = JSON.parse(text) as Body;
  } catch {
    parsed = { raw: text };
  }
  return { ...parsed, _text: text };
};

async function expectStatus(
  response: Response,
  status: number,
): Promise<Body & { _text: string }> {
  const body = await jsonBody(response);
  expect(response.status, `期望 ${status}，实际 ${response.status}：${body._text}`).toBe(status);
  return body;
}

function errorMessage(body: Body): string {
  return String(body.error?.localizedMessage?.message ?? body.error?.message ?? '');
}

/** 用种子里的业务角色造账号（仓管 / 财务等）。 */
async function makeRoleUserByRoles(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  prefix: string,
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = unique(prefix);
  const created = await expectStatus(
    await admin.fetch('/users', sharedWrite({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  const data = (created.data ?? created) as Row;
  const id = String(data.id ?? '');
  expect(id, '建用户响应应当带 id').not.toBe('');
  return {
    id,
    session: await signIn(testApp, { username, password: PASSWORD }),
  };
}

async function createWarehouseFor(admin: TestSession): Promise<string> {
  const response = await admin.fetch('/warehouses', write({
    code: unique('WH'),
    name: `审批测试仓${unique('N')}`,
  }));
  const body = await expectStatus(response, 201);
  return String(body.id);
}

async function seedStock(
  admin: TestSession,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<void> {
  const created = await expectStatus(
    await admin.fetch('/stock-docs', write({
      docType: 'in',
      reason: 'purchase_receipt',
      lines: [{ itemId, warehouseId, qty }],
    })),
    201,
  );
  await expectStatus(
    await admin.fetch(`/stock-docs/${String(created.id)}/post`, write()),
    200,
  );
}

async function balanceOf(
  connection: DatabaseConnection,
  itemId: string,
  warehouseId: string,
): Promise<number> {
  const row = await connection.repository<Row>('stockBalances').findOne({
    filter: { itemId, warehouseId, batchNo: '' },
  });
  return Number(row?.qty ?? 0);
}

async function createManualOtherOut(
  session: TestSession,
  itemId: string,
  warehouseId: string,
  qty: number,
  remark?: string,
): Promise<Body> {
  return await expectStatus(
    await session.fetch('/stock-docs', write({
      docType: 'out',
      reason: 'other_out',
      ...(remark === undefined ? {} : { remark }),
      lines: [{ itemId, warehouseId, qty }],
    })),
    201,
  );
}

async function docOf(connection: DatabaseConnection, id: string): Promise<Row | undefined> {
  return await connection.repository<Row>('stockDocs').findOne({ filter: { id } });
}

async function approvalOf(
  connection: DatabaseConnection,
  id: string,
): Promise<Row | undefined> {
  return await connection.repository<Row>('approvals').findOne({ filter: { id } });
}

async function approvalsOfDoc(
  connection: DatabaseConnection,
  docId: string,
): Promise<Row[]> {
  return await connection.query
    .selectFrom('approvals')
    .selectAll()
    .where('collectionName', '=', 'stockDocs')
    .where('dataKey', '=', docId)
    .orderBy('createdAt', 'asc')
    .execute() as Row[];
}

async function taskOf(
  connection: DatabaseConnection,
  approvalId: string,
  statuses: readonly string[] = ['pending', 'assigned'],
): Promise<Row> {
  const rows = await connection.query
    .selectFrom('approvalRecords')
    .innerJoin('approvalRounds', 'approvalRecords.roundId', 'approvalRounds.id')
    .select(['approvalRecords.id as id', 'approvalRecords.assigneeId as assigneeId'])
    .where('approvalRounds.approvalId', '=', approvalId)
    .where('approvalRecords.status', 'in', [...statuses])
    .execute();
  expect(rows, `审批单 ${approvalId} 应恰有一条待处理任务`).toHaveLength(1);
  return rows[0] as Row;
}

async function logsOf(
  connection: DatabaseConnection,
  docId: string,
): Promise<Row[]> {
  return await connection.query
    .selectFrom('operationLogs')
    .selectAll()
    .where('docType', '=', 'stockDocs')
    .where('docId', '=', docId)
    .orderBy('at', 'asc')
    .execute() as Row[];
}

async function approveAs(
  admin: TestSession,
  connection: DatabaseConnection,
  approvalId: string,
  action: 'approve' | 'reject' = 'approve',
): Promise<void> {
  const task = await taskOf(connection, approvalId);
  await expectStatus(
    await admin.fetch(`/approvals/tasks/${String(task.id)}/${action}`, write({
      comment: action === 'approve' ? '同意' : '不同意',
    })),
    200,
  );
}

async function waitForLockWait(
  connection: DatabaseConnection,
  term: string,
): Promise<number> {
  const knex = await connection.client<Knex>();
  const deadline = Date.now() + 15_000;
  let waiting = 0;
  while (Date.now() < deadline) {
    const result = await knex.raw(
      `select count(*)::int as waiting from pg_stat_activity
        where state = 'active' and wait_event_type = 'Lock' and query ilike ?`,
      [`%${term}%`],
    );
    waiting = Number((result.rows ?? result)[0]?.waiting ?? 0);
    if (waiting > 0) return waiting;
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  return waiting;
}

test('仓管建其他出库：未提交被拦（中文）→ 提交审批 → 审批中锁改与重复提交被拒 → 管理员通过 → 能过账、库存减少', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119bkeeper', ['warehouse']);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  await seedStock(admin, itemId, warehouseId, 100);
  const before = await balanceOf(connection, itemId, warehouseId);

  const created = await createManualOtherOut(keeper.session, itemId, warehouseId, 3, '其他出库测试');
  const docId = String(created.id);
  expect(created).toMatchObject({ reason: 'other_out', status: 'draft' });
  expect(created.approvalId).toBeUndefined();

  // 没提交审批直接过账：422，中文明确说先提交审批；库存不变。
  const blocked = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/post`, write()),
    422,
  );
  expect(blocked.error?.reason).toBe('STOCK_APPROVAL_REQUIRED');
  expect(blocked.error?.localizedMessage?.locale).toBe('zh-CN');
  expect(errorMessage(blocked)).toBe('这张出库单要先提交审批');
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before);
  expect((await docOf(connection, docId))?.status).toBe('draft');

  // 提交审批：200，写 approvalId，审批单 workflowKey 正确、状态 submitted，快照收窄。
  const submitted = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/submit-approval`, write()),
    200,
  );
  const approvalId = String(submitted.approvalId ?? '');
  expect(approvalId).not.toBe('');
  expect(submitted.approvalStatus).toBe('submitted');
  expect((await docOf(connection, docId))?.approvalId).toBe(approvalId);
  const approval = await approvalOf(connection, approvalId);
  expect(approval).toMatchObject({
    collectionName: 'stockDocs',
    dataKey: docId,
    workflowKey: 'stock_doc_other_out',
    status: 'submitted',
  });
  const round = await connection.query
    .selectFrom('approvalRounds')
    .select('snapshot')
    .where('approvalId', '=', approvalId)
    .executeTakeFirstOrThrow();
  const snapshotText = typeof round.snapshot === 'string'
    ? round.snapshot
    : JSON.stringify(round.snapshot);
  expect(snapshotText).not.toContain('taxIncludedPrice');
  expect(snapshotText).not.toContain('contactPhone');
  expect(snapshotText).not.toContain('contactName');
  expect(snapshotText).not.toContain('payableTotal');
  const snapshot = JSON.parse(snapshotText) as Row;
  expect(snapshot.docNo).toBe(created.docNo);
  expect(snapshot.reason).toBe('other_out');
  expect(Array.isArray(snapshot.lines)).toBe(true);
  expect((snapshot.lines as Row[])[0]).toMatchObject({ qty: 3 });

  // 审批中再点过账：审批还没通过。
  const pendingPost = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/post`, write()),
    422,
  );
  expect(pendingPost.error?.reason).toBe('STOCK_APPROVAL_NOT_APPROVED');
  expect(errorMessage(pendingPost)).toBe('审批还没通过');

  // 审批中锁改：改单被拒、重复提交被拒，都不改库。
  const lockedPatch = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}`, write({
      lines: [{ itemId, warehouseId, qty: 5 }],
    }, 'PATCH')),
    422,
  );
  expect(lockedPatch.error?.reason).toBe('STOCK_APPROVAL_PENDING');
  expect(errorMessage(lockedPatch)).toContain('审批中');
  const lockedLine = (await connection.repository<Row>('stockDocLines').findMany({
    filter: { docId },
  }))[0];
  expect(Number(lockedLine?.qty)).toBe(3);
  const duplicateSubmit = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/submit-approval`, write()),
    422,
  );
  expect(duplicateSubmit.error?.reason).toBe('STOCK_APPROVAL_PENDING');
  expect(await approvalsOfDoc(connection, docId)).toHaveLength(1);

  // 仓管无主部门 → 审批人回落到管理员（root）。
  const task = await taskOf(connection, approvalId);
  expect(String(task.assigneeId)).toBe(String(admin.user.id));

  await approveAs(admin, connection, approvalId);

  // 详情回审批状态；通过后不许再改、不能重复提交。
  const afterApprove = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}`, zhGet()),
    200,
  );
  expect(afterApprove.approvalId).toBe(approvalId);
  expect(afterApprove.approvalStatus).toBe('approved');
  const lockedApproved = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}`, write({
      lines: [{ itemId, warehouseId, qty: 4 }],
    }, 'PATCH')),
    422,
  );
  expect(lockedApproved.error?.reason).toBe('STOCK_APPROVAL_APPROVED');
  const submitApproved = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/submit-approval`, write()),
    422,
  );
  expect(submitApproved.error?.reason).toBe('STOCK_APPROVAL_APPROVED');

  // 过账成功，库存正确减少。
  const posted = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/post`, write()),
    200,
  );
  expect(posted.status).toBe('posted');
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before - 3);

  // 操作记录：提交审批、审批通过、过账各一条，单号一致。
  const logs = await logsOf(connection, docId);
  const byAction = new Map<string, Row[]>();
  for (const log of logs) {
    const action = String(log.action);
    byAction.set(action, [...(byAction.get(action) ?? []), log]);
  }
  expect(byAction.get('submit-approval')).toHaveLength(1);
  expect(byAction.get('approve')).toHaveLength(1);
  expect(byAction.get('post')).toHaveLength(1);
  expect(byAction.get('reject')).toBeUndefined();
  expect(String(byAction.get('submit-approval')![0]!.actorId)).toBe(keeper.id);
  expect(String(byAction.get('approve')![0]!.actorId)).toBe(String(admin.user.id));
  expect(String(byAction.get('post')![0]!.actorId)).toBe(keeper.id);
  for (const action of ['submit-approval', 'approve', 'post']) {
    expect(String(byAction.get(action)![0]!.docNo)).toBe(String(created.docNo));
  }
}, TIMEOUT);

test('管理员自己建的其他出库可以直接过账（直通），不生成审批单', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  await seedStock(admin, itemId, warehouseId, 50);
  const before = await balanceOf(connection, itemId, warehouseId);

  const created = await createManualOtherOut(admin, itemId, warehouseId, 7);
  const docId = String(created.id);
  expect(created.approvalId).toBeUndefined();
  const posted = await expectStatus(
    await admin.fetch(`/stock-docs/${docId}/post`, write()),
    200,
  );
  expect(posted.status).toBe('posted');
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before - 7);
  expect(await approvalsOfDoc(connection, docId)).toHaveLength(0);
}, TIMEOUT);

test('审批中的其他出库作废时同事务结束审批，审批人不能再批', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119bvoidpending', ['warehouse']);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  const created = await createManualOtherOut(keeper.session, itemId, warehouseId, 1);
  const docId = String(created.id);
  const submitted = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/submit-approval`, write()),
    200,
  );
  const approvalId = String(submitted.approvalId);
  const task = await taskOf(connection, approvalId);

  const voided = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/void`, write({
      reason: '审批中作废测试',
    })),
    200,
  );
  expect(voided.status).toBe('void');
  const approval = await approvalOf(connection, approvalId);
  expect(approval?.status).toBe('aborted');

  const records = await connection.query
    .selectFrom('approvalRecords')
    .innerJoin('approvalRounds', 'approvalRecords.roundId', 'approvalRounds.id')
    .select(['approvalRecords.status as status'])
    .where('approvalRounds.approvalId', '=', approvalId)
    .execute();
  expect(records.length).toBeGreaterThan(0);
  expect(records.every((row) => row.status === 'withdrawn')).toBe(true);

  const denied = await admin.fetch(`/approvals/tasks/${String(task.id)}/approve`, write({
    comment: '作废后不应能批',
  }));
  expect(denied.status).toBe(409);
  const deniedBody = await jsonBody(denied);
  expect(deniedBody.error?.reason).toBe('TASK_ALREADY_ACTED');

  const approvalLogs = await connection.query
    .selectFrom('operationLogs')
    .selectAll()
    .where('docType', '=', 'approval')
    .where('docId', '=', approvalId)
    .orderBy('at', 'asc')
    .execute();
  expect(approvalLogs.some((row) => row.action === 'abort')).toBe(true);
}, TIMEOUT);

test('管理员直通审批中的其他出库：同事务结束审批并记管理员直通说明，待办不能再批', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119bdirectpending', ['warehouse']);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  await seedStock(admin, itemId, warehouseId, 20);
  const before = await balanceOf(connection, itemId, warehouseId);
  const created = await createManualOtherOut(keeper.session, itemId, warehouseId, 3);
  const docId = String(created.id);
  const submitted = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/submit-approval`, write()),
    200,
  );
  const approvalId = String(submitted.approvalId);
  const task = await taskOf(connection, approvalId);

  const posted = await expectStatus(
    await admin.fetch(`/stock-docs/${docId}/post`, write()),
    200,
  );
  expect(posted.status).toBe('posted');
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before - 3);
  expect((await approvalOf(connection, approvalId))?.status).toBe('aborted');

  const approvalLogs = await connection.query
    .selectFrom('operationLogs')
    .selectAll()
    .where('docType', '=', 'approval')
    .where('docId', '=', approvalId)
    .orderBy('at', 'asc')
    .execute();
  const abortLog = approvalLogs.find((row) => row.action === 'abort');
  expect(abortLog).toBeDefined();
  expect(String(abortLog?.reason)).toContain('管理员直通');

  const denied = await admin.fetch(`/approvals/tasks/${String(task.id)}/approve`, write({
    comment: '直通后不应能批',
  }));
  expect(denied.status).toBe(409);
  expect((await jsonBody(denied)).error?.reason).toBe('TASK_ALREADY_ACTED');
}, TIMEOUT);

test('管理员从 oqc-waive 入口过账手工其他出库也直通审批', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  await seedStock(admin, itemId, warehouseId, 20);
  const before = await balanceOf(connection, itemId, warehouseId);
  const created = await createManualOtherOut(admin, itemId, warehouseId, 2);
  const docId = String(created.id);
  await connection.query
    .updateTable('stock_docs')
    .set({ oqcInspectionId: `oqc-${randomUUID()}` })
    .where('id', '=', docId)
    .execute();
  const waived = await expectStatus(
    await admin.fetch(`/stock-docs/${docId}/oqc-waive`, write({
      reason: '管理员直通特批测试',
    })),
    200,
  );
  expect(waived.status).toBe('posted');
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before - 2);
  const logs = await logsOf(connection, docId);
  expect(logs.some((row) => row.action === 'oqc-waive')).toBe(true);
}, TIMEOUT);

test('被驳回后可改、可重新提交，通过后能过账；驳回状态过账被拦并提示中文', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119breject', ['warehouse']);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  await seedStock(admin, itemId, warehouseId, 40);
  const before = await balanceOf(connection, itemId, warehouseId);

  const created = await createManualOtherOut(keeper.session, itemId, warehouseId, 2);
  const docId = String(created.id);
  const submitted = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/submit-approval`, write()),
    200,
  );
  const firstApprovalId = String(submitted.approvalId);
  await approveAs(admin, connection, firstApprovalId, 'reject');

  const detail = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}`, zhGet()),
    200,
  );
  expect(detail.approvalStatus).toBe('rejected');

  const blocked = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/post`, write()),
    422,
  );
  expect(blocked.error?.reason).toBe('STOCK_APPROVAL_REJECTED');
  expect(errorMessage(blocked)).toBe('审批被驳回，请修改后重新提交');

  // 驳回后可以改单。
  const patched = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}`, write({
      lines: [{ itemId, warehouseId, qty: 4 }],
      remark: '驳回后修改',
    }, 'PATCH')),
    200,
  );
  expect(patched.remark).toBe('驳回后修改');

  // 重新提交生成新的审批单，旧审批单保留。
  const resubmitted = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/submit-approval`, write()),
    200,
  );
  const secondApprovalId = String(resubmitted.approvalId);
  expect(secondApprovalId).not.toBe(firstApprovalId);
  expect(resubmitted.approvalStatus).toBe('submitted');
  const approvals = await approvalsOfDoc(connection, docId);
  expect(approvals).toHaveLength(2);
  expect((await approvalOf(connection, firstApprovalId))?.status).toBe('rejected');
  expect((await approvalOf(connection, secondApprovalId))?.status).toBe('submitted');

  await approveAs(admin, connection, secondApprovalId, 'approve');
  const posted = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/post`, write()),
    200,
  );
  expect(posted.status).toBe('posted');
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before - 4);

  const logs = await logsOf(connection, docId);
  const actions = logs.map((log) => String(log.action));
  expect(actions.filter((action) => action === 'submit-approval')).toHaveLength(2);
  expect(actions.filter((action) => action === 'reject')).toHaveLength(1);
  expect(actions.filter((action) => action === 'approve')).toHaveLength(1);
  expect(actions.filter((action) => action === 'post')).toHaveLength(1);
}, TIMEOUT);

test('提交审批只认过账动作：只持 stockPost 的人能提交，没有 stockPost 的人 403', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);

  const docA = await createManualOtherOut(admin, itemId, warehouseId, 1);
  const docB = await createManualOtherOut(admin, itemId, warehouseId, 1);
  const postOnly = await makeRoleUser(admin, testApp, 'r119bpostonly', [
    { resource: { type: 'composite', id: 'inventory' }, actions: [{ action: 'stockPost' }] },
  ]);
  const writer = await makeRoleUser(admin, testApp, 'r119bnowrite', [
    {
      resource: { type: 'composite', id: 'inventory' },
      actions: [{ action: 'stockView' }, { action: 'stockWrite' }],
    },
  ]);

  const allowed = await expectStatus(
    await postOnly.session.fetch(`/stock-docs/${String(docA.id)}/submit-approval`, write()),
    200,
  );
  expect(String(allowed.approvalId ?? '')).not.toBe('');
  expect((await approvalOf(connection, String(allowed.approvalId)))?.status).toBe('submitted');

  const denied = await expectStatus(
    await writer.session.fetch(`/stock-docs/${String(docB.id)}/submit-approval`, write()),
    403,
  );
  expect(denied.error?.reason).not.toBe('STOCK_APPROVAL_SCOPE_INVALID');
  expect(await approvalsOfDoc(connection, String(docB.id))).toHaveLength(0);
  expect((await docOf(connection, String(docB.id)))?.approvalId).toBeNull();
}, TIMEOUT);

test('提交审批只认手工其他出库草稿：其他原因被拒', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);

  const inbound = await expectStatus(
    await admin.fetch('/stock-docs', write({
      docType: 'in',
      reason: 'other_in',
      lines: [{ itemId, warehouseId, qty: 1 }],
    })),
    201,
  );
  const inboundSubmit = await expectStatus(
    await admin.fetch(`/stock-docs/${String(inbound.id)}/submit-approval`, write()),
    422,
  );
  expect(inboundSubmit.error?.reason).toBe('STOCK_APPROVAL_SCOPE_INVALID');
  expect(errorMessage(inboundSubmit)).toBe('只有手工新建的其他出库单可以提交审批。');
}, TIMEOUT);

test('冒充委外来源的建单/改单被拒，旧来源行过账仍被 422 拦', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119bspoof', ['warehouse']);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  await seedStock(admin, itemId, warehouseId, 20);
  const before = await balanceOf(connection, itemId, warehouseId);

  const created = await admin.fetch('/stock-docs', write({
    docType: 'out',
    reason: 'other_out',
    sourceType: 'outsourcingOrder',
    sourceId: `os-${randomUUID()}`,
    lines: [{ itemId, warehouseId, qty: 2 }],
  }));
  const createdBody = await expectStatus(created, 422);
  expect(createdBody.error?.reason).toBe('STOCK_SOURCE_SYSTEM_RESERVED');
  expect(errorMessage(createdBody)).toBe('这个来源只能由系统写入，不能手工设置。');

  const withReservedField = await expectStatus(
    await admin.fetch('/stock-docs', write({
      docType: 'out',
      reason: 'other_out',
      sourceSystem: 'legacy',
      outsourcingOrderId: `os-${randomUUID()}`,
      lines: [{ itemId, warehouseId, qty: 1 }],
    })),
    422,
  );
  expect(withReservedField.error?.reason).toBe('STOCK_SOURCE_SYSTEM_RESERVED');

  const manual = await createManualOtherOut(keeper.session, itemId, warehouseId, 2);
  const manualId = String(manual.id);
  const patchedType = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${manualId}`, write({
      sourceType: 'outsourcingOrder',
      sourceId: `os-${randomUUID()}`,
    }, 'PATCH')),
    422,
  );
  expect(patchedType.error?.reason).toBe('STOCK_SOURCE_SYSTEM_RESERVED');
  const patchedField = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${manualId}`, write({
      sourceSystem: 'legacy',
      outsourcingOrderId: `os-${randomUUID()}`,
    }, 'PATCH')),
    422,
  );
  expect(patchedField.error?.reason).toBe('STOCK_SOURCE_SYSTEM_RESERVED');
  const manualPost = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${manualId}/post`, write()),
    422,
  );
  expect(manualPost.error?.reason).toBe('STOCK_APPROVAL_REQUIRED');
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before);

  // 哪怕库里有伪造 source_type='outsourcingOrder' 但没有系统写入的 outsourcing_order_id，
  // 仍按手工其他出库处理，不能用公开来源字段绕过审批。
  const spoofedId = `spoof-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id: spoofedId,
    docNo: unique('CK-SPOOF'),
    docType: 'out',
    reason: 'other_out',
    status: 'draft',
    createdById: keeper.id,
    sourceType: 'outsourcingOrder',
    sourceId: `os-${randomUUID()}`,
    createdAt: now,
    updatedAt: now,
  }).execute();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `spoof-line-${randomUUID()}`,
    docId: spoofedId,
    itemId,
    warehouseId,
    batchNo: '',
    qty: 2,
  }).execute();
  const spoofedPost = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${spoofedId}/post`, write()),
    422,
  );
  expect(spoofedPost.error?.reason).toBe('STOCK_APPROVAL_REQUIRED');
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before);
}, TIMEOUT);

test('系统生成的其他出库不走审批：盘点、调拨、委外、旧数据导入都能照旧过账且没有 approvalId', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119bsyskeeper', ['warehouse']);
  const finance = await makeRoleUserByRoles(admin, testApp, 'r119bsysfinance', ['finance']);
  await createEmployee(connection, finance.id);
  const itemId = await createItem(connection);
  const productId = await createItem(connection);
  const warehouseA = await createWarehouseFor(admin);
  const warehouseB = await createWarehouseFor(admin);
  await seedStock(admin, itemId, warehouseA, 200);

  // 盘点盘亏：仓管建单、财务监盘结束；生成的 other_out 由财务触发过账。
  const stocktaking = await expectStatus(
    await keeper.session.fetch('/stocktakings', write({
      warehouseId: warehouseA,
      lines: [{ itemId, actualQty: 190 }],
    })),
    201,
  );
  const finished = await expectStatus(
    await finance.session.fetch(`/stocktakings/${String(stocktaking.id)}/finish`, write({
      supervisorUserId: finance.id,
    })),
    200,
  );
  const lossDocId = String(finished.lossDocId ?? '');
  expect(lossDocId).not.toBe('');
  const lossDoc = await docOf(connection, lossDocId);
  expect(lossDoc).toMatchObject({ reason: 'other_out', status: 'posted', approvalId: null });
  expect(lossDoc?.stocktakingId).toBe(String(stocktaking.id));
  expect(await approvalsOfDoc(connection, lossDocId)).toHaveLength(0);

  // 调拨调出：仓管过账调拨单，同事务生成并过账的 other_out 不需要审批。
  const transfer = await expectStatus(
    await keeper.session.fetch('/transfers', write({
      transferInWarehouseId: warehouseB,
      transferOutWarehouseId: warehouseA,
      lines: [{ itemId, qty: 5 }],
    })),
    201,
  );
  await expectStatus(
    await keeper.session.fetch(`/transfers/${String(transfer.id)}/post`, write()),
    200,
  );
  const transferOut = await connection.query
    .selectFrom('stock_docs')
    .selectAll()
    .where('transferDocId', '=', String(transfer.id))
    .where('reason', '=', 'other_out')
    .executeTakeFirstOrThrow();
  expect(transferOut.status).toBe('posted');
  expect(transferOut.approvalId).toBeNull();
  expect(await approvalsOfDoc(connection, String(transferOut.id))).toHaveLength(0);

  // 委外发料：委外单生成 other_out 草稿，仓管按普通过账动作过账（非 root、无 approvalId）。
  const supplier = await createPartner(admin, { isSupplier: true });
  const outsource = await expectStatus(
    await admin.fetch('/outsourcing-orders', write({
      recordDate: '2026-12-23',
      sourceWarehouseId: warehouseA,
      targetWarehouseId: warehouseB,
      partnerId: supplier.id,
      processingFee: 100,
      remark: '审批排除测试',
      productLines: [{ itemId: productId, qty: 5 }],
      materialLines: [{ itemId, qty: 5 }],
    })),
    201,
  );
  const issue = await connection.query
    .selectFrom('stock_docs')
    .selectAll()
    .where('outsourcingOrderId', '=', String(outsource.id))
    .where('reason', '=', 'other_out')
    .executeTakeFirstOrThrow();
  expect(issue.approvalId).toBeNull();
  const issueSubmit = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${String(issue.id)}/submit-approval`, write()),
    422,
  );
  expect(issueSubmit.error?.reason).toBe('STOCK_APPROVAL_SCOPE_INVALID');
  await expectStatus(
    await keeper.session.fetch(`/stock-docs/${String(issue.id)}/post`, write()),
    200,
  );
  const postedIssue = await docOf(connection, String(issue.id));
  expect(postedIssue?.status).toBe('posted');
  expect(postedIssue?.approvalId).toBeNull();

  // 旧数据导入：source_system=legacy 的 other_out 草稿，仓管照旧过账。
  const legacyId = `legacy-${randomUUID()}`;
  const now = new Date();
  await connection.query.insertInto('stock_docs').values({
    id: legacyId,
    docNo: unique('CK-LEGACY'),
    docType: 'out',
    reason: 'other_out',
    status: 'draft',
    createdById: 'legacy-importer',
    sourceSystem: 'legacy',
    sourceKey: legacyId,
    createdAt: now,
    updatedAt: now,
  }).execute();
  await connection.query.insertInto('stock_doc_lines').values({
    id: `legacy-line-${randomUUID()}`,
    docId: legacyId,
    itemId,
    warehouseId: warehouseA,
    batchNo: '',
    qty: 1,
  }).execute();
  await expectStatus(
    await keeper.session.fetch(`/stock-docs/${legacyId}/post`, write()),
    200,
  );
  const postedLegacy = await docOf(connection, legacyId);
  expect(postedLegacy?.status).toBe('posted');
  expect(postedLegacy?.approvalId).toBeNull();
}, TIMEOUT);

test('导入工具建的库存单打 legacy 来源标记：other_out 免审批过账、other_in 同标；手工其他出库仍要审批', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119bimpkeeper', ['warehouse']);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  const warehouse = await connection.repository<Row>('warehouses').findOne({ filter: { id: warehouseId } });
  const warehouseCode = String(warehouse?.code ?? '');
  const legacyCode = unique('L');
  expect(warehouseCode).not.toBe('');
  await connection.query
    .updateTable('items')
    .set({ legacyCode })
    .where('id', '=', itemId)
    .execute();
  await seedStock(admin, itemId, warehouseId, 20);
  const before = await balanceOf(connection, itemId, warehouseId);

  const marker = unique('R119B-IMP');
  const headers = ['docNo', 'docType', 'docDate', 'warehouseCode', 'itemCode', 'qty', 'remark'];
  const text = csvText(headers, [
    [`CK-IMP-${marker}`, 'out', '2026-12-23', warehouseCode, legacyCode, '2', `${marker}-out`],
    [`RK-IMP-${marker}`, 'in', '2026-12-23', warehouseCode, legacyCode, '5', `${marker}-in`],
  ]);
  const parsed = await expectStatus(
    await admin.fetch('/imports/stockDocs/parse', uploadCsv(text)),
    201,
  );
  const token = String(parsed.token ?? '');
  expect(token).not.toBe('');
  const dry = await expectStatus(
    await admin.fetch('/imports/stockDocs/dry-run', write({ token })),
    200,
  );
  expect(dry.errorCount ?? 0).toBe(0);
  const committed = await expectStatus(
    await admin.fetch('/imports/stockDocs/commit', write({ token, mode: 'skip' })),
    201,
  );
  expect(committed.wouldCreate).toBe(2);

  const imported = await connection.query
    .selectFrom('stock_docs')
    .selectAll()
    .where('remark', 'like', `%${marker}%`)
    .execute();
  expect(imported).toHaveLength(2);
  const importedOut = imported.find((row) => row.reason === 'other_out');
  const importedIn = imported.find((row) => row.reason === 'other_in');
  expect(importedOut).toBeDefined();
  expect(importedIn).toBeDefined();
  expect(importedOut?.sourceSystem).toBe('legacy');
  expect(importedIn?.sourceSystem).toBe('legacy');
  expect(importedOut?.status).toBe('draft');
  expect(importedOut?.approvalId).toBeNull();

  const importedOutId = String(importedOut?.id ?? '');
  await expectStatus(
    await keeper.session.fetch(`/stock-docs/${importedOutId}/post`, write()),
    200,
  );
  const postedOut = await docOf(connection, importedOutId);
  expect(postedOut?.status).toBe('posted');
  expect(postedOut?.approvalId).toBeNull();
  expect(await approvalsOfDoc(connection, importedOutId)).toHaveLength(0);
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before - 2);

  const importedInId = String(importedIn?.id ?? '');
  await expectStatus(
    await keeper.session.fetch(`/stock-docs/${importedInId}/post`, write()),
    200,
  );
  expect((await docOf(connection, importedInId))?.status).toBe('posted');

  const manual = await createManualOtherOut(keeper.session, itemId, warehouseId, 1);
  const blocked = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${String(manual.id)}/post`, write()),
    422,
  );
  expect(blocked.error?.reason).toBe('STOCK_APPROVAL_REQUIRED');
  expect(errorMessage(blocked)).toBe('这张出库单要先提交审批');
}, TIMEOUT);

test('同一张单同时提交两次审批只生成一条审批记录', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119bconcsub', ['warehouse']);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  const created = await createManualOtherOut(keeper.session, itemId, warehouseId, 1);
  const docId = String(created.id);

  const responses = await Promise.all([
    keeper.session.fetch(`/stock-docs/${docId}/submit-approval`, write()),
    keeper.session.fetch(`/stock-docs/${docId}/submit-approval`, write()),
  ]);
  const bodies = await Promise.all(responses.map((response) => jsonBody(response)));
  const statuses = responses.map((response) => response.status).sort();
  expect(statuses, `两次并发提交应一成一拒：${bodies.map((b) => b._text).join(' | ')}`).toEqual([
    200, 422,
  ]);
  const refused = bodies.find((body) => body.error !== undefined);
  expect(refused?.error?.reason).toBe('STOCK_APPROVAL_PENDING');
  const approvals = await approvalsOfDoc(connection, docId);
  expect(approvals, '同一张单只能有一条审批记录').toHaveLength(1);
  expect(approvals[0]?.status).toBe('submitted');
  const submitLogs = (await logsOf(connection, docId))
    .filter((row) => row.action === 'submit-approval');
  expect(submitLogs).toHaveLength(1);
}, TIMEOUT);

test('审批通过与过账并发：过账等审批提交之后才继续，不会先于通过', async ({
  testApp,
  connection,
  database,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119bconcpost', ['warehouse']);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  await seedStock(admin, itemId, warehouseId, 20);
  const before = await balanceOf(connection, itemId, warehouseId);

  const created = await createManualOtherOut(keeper.session, itemId, warehouseId, 2);
  const docId = String(created.id);
  const submitted = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${docId}/submit-approval`, write()),
    200,
  );
  const approvalId = String(submitted.approvalId);

  // 用一条外部真事务模拟「审批通过」事务：改状态并持有 approvals 行锁直到放行。
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const approvalTx = database.transaction(async (tx) => {
    const knex = await tx.client<Knex>();
    await knex('approvals').where({ id: approvalId }).update({ status: 'approved' });
    locked.resolve();
    await release.promise;
  });
  let postSettled = false;
  let postResponse: Response | undefined;
  try {
    await locked.promise;
    const posting = keeper.session
      .fetch(`/stock-docs/${docId}/post`, write())
      .then((response) => {
        postResponse = response;
        return response;
      })
      .finally(() => {
        postSettled = true;
      });
    expect(
      await waitForLockWait(connection, 'approvals'),
      '过账应当停在审批行锁上等待审批提交',
    ).toBeGreaterThan(0);
    expect(postSettled, '审批事务未提交前过账不能先完成').toBe(false);
    release.resolve();
    await approvalTx;
    await posting;
  } finally {
    release.resolve();
    await approvalTx.catch(() => undefined);
  }
  const body = await expectStatus(postResponse!, 200);
  expect(body.status).toBe('posted');
  expect(await balanceOf(connection, itemId, warehouseId)).toBe(before - 2);
  expect((await approvalOf(connection, approvalId))?.status).toBe('approved');
}, TIMEOUT);

test('审批链沿用现有解析：仓管有主部门时派给部门主管，不是回落到管理员', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119bdeptkeeper', ['warehouse']);
  const manager = await makeRoleUserByRoles(admin, testApp, 'r119bdeptmanager', ['staff']);
  await createEmployee(connection, keeper.id);
  await createEmployee(connection, manager.id);
  const departmentCode = unique('D119');
  const departmentResponse = await expectStatus(
    await admin.fetch('/departments', write({
      title: `审批测试部${departmentCode}`,
      code: departmentCode,
      kind: 'department',
    })),
    201,
  );
  const departmentData = (departmentResponse.data ?? departmentResponse) as Row;
  const departmentId = String(departmentData.id);
  await connection.query.updateTable('departments')
    .set({ managerId: manager.id, active: true })
    .where('id', '=', departmentId)
    .execute();
  await connection.query.insertInto('departmentMembers').values({
    id: `dm-${randomUUID()}`,
    departmentId,
    userId: keeper.id,
    isPrimary: true,
    createdAt: new Date(),
  }).execute();
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  const created = await createManualOtherOut(keeper.session, itemId, warehouseId, 1);
  const submitted = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${String(created.id)}/submit-approval`, write()),
    200,
  );
  const task = await taskOf(connection, String(submitted.approvalId));
  expect(String(task.assigneeId)).toBe(manager.id);
}, TIMEOUT);

test('审批详情与待办能按 stockDocs 解析出出库单号（不露出裸 id）', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const keeper = await makeRoleUserByRoles(admin, testApp, 'r119bdocno', ['warehouse']);
  const warehouseId = await createWarehouseFor(admin);
  const itemId = await createItem(connection);
  const created = await createManualOtherOut(keeper.session, itemId, warehouseId, 1);
  const submitted = await expectStatus(
    await keeper.session.fetch(`/stock-docs/${String(created.id)}/submit-approval`, write()),
    200,
  );
  const approvalId = String(submitted.approvalId);
  const tasks = await expectStatus(
    await admin.fetch('/approvals/tasks?scope=pending&page=1&pageSize=100', zhGet()),
    200,
  );
  const row = (tasks.data ?? []).find((entry) => String(entry.approvalId) === approvalId);
  expect(row, '管理员待办里应有这张审批').toBeDefined();
  expect(row?.docNo).toBe(created.docNo);
  expect(row?.collectionName).toBe('stockDocs');
  const detail = await expectStatus(
    await admin.fetch(`/approvals/${encodeURIComponent(approvalId)}`, zhGet()),
    200,
  );
  const detailData = (detail.data ?? detail) as Row;
  expect(detailData.collectionName).toBe('stockDocs');
}, TIMEOUT);
