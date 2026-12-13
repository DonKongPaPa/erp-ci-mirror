// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { Application } from '@nocobase/app-server/application';
import type { Knex } from 'knex';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import {
  createDictEntry,
  createEmployee,
  get,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { financeRequestsServiceToken } from '../../server/providers/finance-requests.js';

/**
 * RS-FIN-018：请款 / 报销单审批通过后自动生成支出草稿。
 * 真 Postgres、数据一律编造；与人工转支出路径并存，自动生成失败时人工路径仍可用。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PATH = '/finance-requests';
const TIMEOUT = 30_000;
const PASSWORD = 'RS-FIN-018-test-123!';
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);

interface Body extends Row {
  id?: string;
  status?: string;
  approvalId?: string | null;
  expenseRecordId?: string | null;
  amount?: number;
  reason?: string;
  request?: Row;
  lines?: Row[];
  error?: { reason?: string };
}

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

async function expectStatus(response: Response, status: number): Promise<Body & { _text: string }> {
  const body = await bodyOf(response);
  expect(response.status, `期望 ${status}，实际 ${response.status}：${body._text}`).toBe(status);
  return body;
}

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `r018${marker()}`;
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  const id = String((created.data as Row | undefined)?.id ?? created.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(testApp, { username, password: PASSWORD }) };
}

async function isolateFinance(testApp: Parameters<typeof signIn>[0], keeperId: string): Promise<void> {
  const app = (testApp as unknown as { application: Application }).application;
  const sets = app.container.resolve(authorizationToken).permissionSets;
  for (const assignment of await sets.listAssignments('finance')) {
    if (assignment.subject.type === 'user' && assignment.subject.id !== keeperId) {
      await sets.revoke(`user:${assignment.subject.id}:finance`);
    }
  }
}

/** 单节点会签：任务经办人逐个批准，避免共享 root 跨用例残留的票。 */
async function approveAll(
  approver: { readonly id: string; readonly session: TestSession },
  testApp: Parameters<typeof signIn>[0],
  approvalId: string,
  connection: Parameters<typeof createDictEntry>[0],
): Promise<void> {
  const rootSession = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const rootRow = await connection.query
    .selectFrom('user').select('id').where('username', '=', 'nocobase').executeTakeFirst();
  const rootId = String(rootRow?.id ?? '');
  expect(rootId, '默认管理员账号应存在').not.toBe('');
  for (;;) {
    const rows = await connection.query
      .selectFrom('approvalRecords')
      .innerJoin('approvalRounds', 'approvalRecords.roundId', 'approvalRounds.id')
      .select(['approvalRecords.id as id', 'approvalRecords.assigneeId as assigneeId'])
      .where('approvalRounds.approvalId', '=', approvalId)
      .where('approvalRecords.status', '=', 'pending')
      .execute();
    if (rows.length === 0) break;
    const task = rows[0]!;
    const isRoot = String(task.assigneeId) === rootId;
    expect(isRoot || String(task.assigneeId) === approver.id, `意外的审批人 ${String(task.assigneeId)}`).toBe(true);
    const session = isRoot ? rootSession : approver.session;
    await expectStatus(
      await session.fetch(`/approvals/tasks/${String(task.id)}/approve`, write({ comment: '同意' })),
      200,
    );
  }
}

async function newSubmitted(
  testApp: Parameters<typeof signIn>[0],
  connection: Parameters<typeof createDictEntry>[0],
  docType: 'payment_request' | 'expense_claim',
  extra: Record<string, unknown> | ((codes: {
    expenseType: string; project: string;
  }) => Record<string, unknown>) = {},
): Promise<{
  staff: { id: string; session: TestSession };
  approver: { id: string; session: TestSession };
  draft: Body;
  submitted: Body;
  reason: string;
  expenseType: string;
  project: string;
}> {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeUser(admin, testApp, ['staff']);
  const approver = await makeUser(admin, testApp, ['finance']);
  await isolateFinance(testApp, approver.id);
  await createEmployee(connection, staff.id);
  const expenseType = `ET-${marker()}`;
  const project = `PJ-${marker()}`;
  const reason = `RS-FIN-018-${marker()}`;
  await createDictEntry(connection, 'expense_type', expenseType);
  await createDictEntry(connection, 'project', project);
  const draft = await expectStatus(
    await staff.session.fetch(PATH, write({
      docType, amount: 128.5, reason, expenseTypeCode: expenseType, projectCode: project,
      ...(typeof extra === 'function' ? extra({ expenseType, project }) : extra),
    })),
    201,
  );
  // ① 提交后进入审批。
  const submitted = await expectStatus(
    await staff.session.fetch(`${PATH}/${String(draft.id)}/submit`, write()), 200,
  );
  expect(submitted.status).toBe('approving');
  expect(String(submitted.approvalId ?? '')).not.toBe('');
  return { staff, approver, draft, submitted, reason, expenseType, project };
}

async function expenseDraftsOf(
  connection: Parameters<typeof createDictEntry>[0],
  remark: string,
): Promise<Array<Record<string, unknown>>> {
  const knex = await connection.client<Knex>();
  return await knex('expense_records')
    .select('id', 'status', 'total_amount', 'expense_type_code', 'project_code', 'handler_user_id', 'remark')
    .where({ remark });
}

test('① 提交进入审批、②请款单批准自动生成支出草稿', async ({ testApp, connection }) => {
  const { staff, approver, draft, submitted, reason, expenseType, project } =
    await newSubmitted(testApp, connection, 'payment_request');

  await approveAll(approver, testApp, String(submitted.approvalId ?? ''), connection);

  const after = await expectStatus(
    await staff.session.fetch(`${PATH}/${String(draft.id)}`, get()), 200,
  );
  const expenseRecordId = String(after.expenseRecordId ?? '');
  expect(expenseRecordId, '批准后应自动生成支出草稿并回写 expenseRecordId').not.toBe('');
  expect(after.status).toBe('converted');

  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const record = await expectStatus(await admin.fetch(`/expenses/${expenseRecordId}`, get()), 200);
  expect(record.status).toBe('draft');
  expect(record.totalAmount).toBe(128.5);
  expect(record.expenseTypeCode).toBe(expenseType);
  expect(record.projectCode).toBe(project);
  expect(record.remark).toBe(reason);

  const drafts = await expenseDraftsOf(connection, reason);
  expect(drafts, '一张请款单只生成一张支出草稿').toHaveLength(1);
  expect(String(drafts[0]?.id)).toBe(expenseRecordId);
}, TIMEOUT);

test('②报销单批准同样自动生成支出草稿', async ({ testApp, connection }) => {
  const { staff, approver, draft, submitted, reason } =
    await newSubmitted(testApp, connection, 'expense_claim');

  await approveAll(approver, testApp, String(submitted.approvalId ?? ''), connection);

  const after = await expectStatus(
    await staff.session.fetch(`${PATH}/${String(draft.id)}`, get()), 200,
  );
  const expenseRecordId = String(after.expenseRecordId ?? '');
  expect(expenseRecordId, '报销单批准后也应自动生成支出草稿').not.toBe('');
  expect(after.status).toBe('converted');

  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const record = await expectStatus(await admin.fetch(`/expenses/${expenseRecordId}`, get()), 200);
  expect(record.status).toBe('draft');
  expect(await expenseDraftsOf(connection, reason)).toHaveLength(1);
}, TIMEOUT);

/**
 * 只认本用例单据的待办：`/approvals/tasks` 按当前会话的可见范围返回，
 * 共享测试库并发时别的用例也会有待办，不能取第一条（取到 root 的票会 404 TASK_NOT_FOUND）。
 * 按审批单 id 精确筛，断言恰好一条；失败时列出当前会话与待办里各任务属于哪张单。
 */
async function pendingTaskOf(
  session: TestSession,
  approvalId: string,
  requestId: string,
): Promise<Row> {
  const body = await expectStatus(
    await session.fetch('/approvals/tasks?scope=pending&pageSize=100', get()),
    200,
  );
  const tasks = (body.data ?? []) as Row[];
  const mine = tasks.filter((row) => String(row.approvalId ?? '') === approvalId);
  const who = session.user.username ?? session.user.id;
  const listed = tasks
    .map((row) => `${String(row.docNo ?? row.id)}（审批 ${String(row.approvalId ?? '')}）`)
    .join('，');
  expect(
    mine.length,
    `会话 ${who} 的待办里应恰好有单据 ${requestId}（审批 ${approvalId}）的一张任务；实际待办：${listed === '' ? '无' : listed}`,
  ).toBe(1);
  return mine[0]!;
}

test('③驳回不生成支出草稿；未批准时人工转支出仍被拒', async ({ testApp, connection }) => {
  const { staff, approver, draft, submitted, reason } =
    await newSubmitted(testApp, connection, 'payment_request');

  expect((await expectStatus(
    await approver.session.fetch(`${PATH}/${String(draft.id)}/create-expense`, write()), 422,
  )).error?.reason).toBe('FINANCE_REQUEST_NOT_APPROVED');

  const task = await pendingTaskOf(
    approver.session, String(submitted.approvalId ?? ''), String(draft.id),
  );
  await expectStatus(
    await approver.session.fetch(`/approvals/tasks/${String(task.id)}/reject`, write({ comment: '不批' })),
    200,
  );

  const after = await expectStatus(await staff.session.fetch(`${PATH}/${String(draft.id)}`, get()), 200);
  expect(after.status).toBe('rejected');
  expect(after.expenseRecordId ?? null).toBeNull();
  expect(await expenseDraftsOf(connection, reason)).toHaveLength(0);
  expect((await expectStatus(
    await approver.session.fetch(`${PATH}/${String(draft.id)}/create-expense`, write()), 422,
  )).error?.reason).toBe('FINANCE_REQUEST_NOT_APPROVED');
}, TIMEOUT);

test('幂等：批准后重复触发终态回调仍只有一张支出草稿', async ({ testApp, connection }) => {
  const { staff, approver, draft, submitted, reason } =
    await newSubmitted(testApp, connection, 'payment_request');
  await approveAll(approver, testApp, String(submitted.approvalId ?? ''), connection);

  const after = await expectStatus(await staff.session.fetch(`${PATH}/${String(draft.id)}`, get()), 200);
  const expenseRecordId = String(after.expenseRecordId ?? '');
  expect(expenseRecordId).not.toBe('');

  const app = (testApp as unknown as { application: Application }).application;
  const service = app.container.resolve(financeRequestsServiceToken);
  for (let i = 0; i < 2; i += 1) {
    await connection.transaction(async (tx) => {
      await service.onApprovalFinal({
        approvalId: String(submitted.approvalId ?? ''),
        collectionName: 'financeRequestDocs',
        dataKey: String(draft.id),
        status: 'approved',
        transactionHandle: tx,
      });
    });
  }

  expect(await expenseDraftsOf(connection, reason)).toHaveLength(1);
  expect((await expectStatus(
    await staff.session.fetch(`${PATH}/${String(draft.id)}`, get()), 200,
  )).expenseRecordId).toBe(expenseRecordId);
  expect((await expectStatus(
    await approver.session.fetch(`${PATH}/${String(draft.id)}/create-expense`, write()), 422,
  )).error?.reason).toBe('FINANCE_REQUEST_CONVERTED');
}, TIMEOUT);

test('②支出草稿金额与明细跟请款单一致（含多行合计）', async ({ testApp, connection }) => {
  const { staff, approver, draft, submitted, reason, expenseType, project } =
    await newSubmitted(testApp, connection, 'payment_request', ({ expenseType }) => ({
      amount: 128.5,
      lines: [
        { expenseTypeCode: expenseType, amount: 40.25 },
        { expenseTypeCode: expenseType, amount: 88.25 },
      ],
    }));
  expect((draft.lines ?? []).length, '请款单应有两行明细').toBe(2);

  await approveAll(approver, testApp, String(submitted.approvalId ?? ''), connection);

  const after = await expectStatus(await staff.session.fetch(`${PATH}/${String(draft.id)}`, get()), 200);
  const expenseRecordId = String(after.expenseRecordId ?? '');
  expect(expenseRecordId).not.toBe('');
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const record = await expectStatus(await admin.fetch(`/expenses/${expenseRecordId}`, get()), 200);
  expect(record.status).toBe('draft');
  expect(record.totalAmount).toBe(draft.amount);
  expect(record.expenseTypeCode).toBe(expenseType);
  expect(record.projectCode).toBe(project);
  expect(record.handler).toEqual({ userId: staff.id, name: expect.any(String) });
  expect(record.remark).toBe(reason);
}, TIMEOUT);

test('自动生成失败时保留人工路径：字典停用后仍可手动转支出', async ({ testApp, connection }) => {
  const { staff, approver, draft, submitted, reason, expenseType } =
    await newSubmitted(testApp, connection, 'payment_request');
  const knex = await connection.client<Knex>();
  await knex('biz_dict_entries').where({ code: expenseType }).update({ status: 'inactive' });

  await approveAll(approver, testApp, String(submitted.approvalId ?? ''), connection);

  // 自动生成因字典停用失败：审批仍完成，回写 approved、不回写支出标识。
  const after = await expectStatus(await staff.session.fetch(`${PATH}/${String(draft.id)}`, get()), 200);
  expect(after.status).toBe('approved');
  expect(after.expenseRecordId ?? null).toBeNull();
  expect(await expenseDraftsOf(connection, reason)).toHaveLength(0);

  await knex('biz_dict_entries').where({ code: expenseType }).update({ status: 'active' });
  const converted = await expectStatus(
    await approver.session.fetch(`${PATH}/${String(draft.id)}/create-expense`, write()), 200,
  );
  expect(String(converted.expenseRecordId ?? '')).not.toBe('');
  expect(converted.request?.status).toBe('converted');
  expect(await expenseDraftsOf(connection, reason)).toHaveLength(1);
}, TIMEOUT);
