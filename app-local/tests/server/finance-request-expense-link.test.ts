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

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';
import {
  createDictEntry,
  createEmployee,
  get,
  write,
  type Row,
} from '../helpers/orders.js';

/**
 * RS-FIN-003③：请款单转支出时带出来源请款单号，支出列表与详情都读得到。
 *
 * 转出的支出是 `bindMode=none` 且不建明细行（R-066；finance-request-api.test.ts 断言 lines=0），
 * 行上的 `source_request_doc_no` 没有承载行。支出记录沿 R-066 的既有回链
 * `finance_request_docs.expense_record_id` 带出来源单号，不落新列、不改表结构。
 * 手工新建的支出没有来源请款单，该字段为 null。
 *
 * 真 Postgres，数据一律编造；不连开发库，不碰 hs-erp-pg。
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
const PASSWORD = 'expense-link-test-123!';
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);

interface Body extends Row {
  id?: string;
  docNo?: string;
  status?: string;
  approvalId?: string | null;
  expenseRecordId?: string | null;
  amount?: number;
  reason?: string;
  request?: Row;
  lines?: Row[];
  items?: Row[];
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
  const username = `link${marker()}`;
  const email = `${username}@example.test`;
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email,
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

/** 建一张已提交的请款单；类型与项目都建真字典项。 */
async function newSubmitted(
  testApp: Parameters<typeof signIn>[0],
  connection: Parameters<typeof createDictEntry>[0],
): Promise<{
  staff: { id: string; session: TestSession };
  approver: { id: string; session: TestSession };
  draft: Body;
  submitted: Body;
  reason: string;
  expenseType: string;
}> {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = await makeUser(admin, testApp, ['staff']);
  const approver = await makeUser(admin, testApp, ['finance']);
  await isolateFinance(testApp, approver.id);
  await createEmployee(connection, staff.id);
  const expenseType = `ET-LINK-${marker()}`;
  const project = `PJ-LINK-${marker()}`;
  const reason = `RS-FIN-003-link-${marker()}`;
  await createDictEntry(connection, 'expense_type', expenseType);
  await createDictEntry(connection, 'project', project);
  const draft = await expectStatus(
    await staff.session.fetch(PATH, write({
      docType: 'payment_request',
      amount: 176.25,
      reason,
      expenseTypeCode: expenseType,
      projectCode: project,
    })),
    201,
  );
  const submitted = await expectStatus(
    await staff.session.fetch(`${PATH}/${String(draft.id)}/submit`, write()), 200,
  );
  return { staff, approver, draft, submitted, reason, expenseType };
}

/** 支出列表与详情都读同一张支出；返回两处的来源请款单号供断言。 */
async function readExpense(
  admin: TestSession,
  reason: string,
  expenseId: string,
): Promise<{ detail: Body; listRow: Body & { _text: string } }> {
  const detail = await expectStatus(await admin.fetch(`/expenses/${expenseId}`, get()), 200);
  const list = await expectStatus(
    await admin.fetch(`/expenses?q=${encodeURIComponent(reason)}&pageSize=100`, get()),
    200,
  );
  const listRow = (list.items ?? []).find((item) => String(item.id) === expenseId);
  expect(listRow, `支出列表里应有 ${expenseId}`).toBeDefined();
  return { detail, listRow: listRow! as Body & { _text: string } };
}

test('RS-FIN-003③：人工转支出后，支出列表与详情都读得到来源请款单号', async ({
  testApp, connection,
}) => {
  const { approver, draft, submitted, reason, expenseType } = await newSubmitted(testApp, connection);
  const knex = await connection.client<Knex>();
  // 停用字典让审批后的自动生成失败，保留人工 create-expense 路径（与 RS-FIN-018 的兜底测试同一手法）。
  await knex('biz_dict_entries').where({ code: expenseType }).update({ status: 'inactive' });
  await approveAll(approver, testApp, String(submitted.approvalId ?? ''), connection);

  const approved = await expectStatus(
    await approver.session.fetch(`${PATH}/${String(draft.id)}`, get()), 200,
  );
  expect(approved.status).toBe('approved');
  expect(approved.expenseRecordId ?? null).toBeNull();

  await knex('biz_dict_entries').where({ code: expenseType }).update({ status: 'active' });
  const converted = await expectStatus(
    await approver.session.fetch(`${PATH}/${String(draft.id)}/create-expense`, write()), 200,
  );
  const expenseId = String(converted.expenseRecordId ?? '');
  expect(expenseId).not.toBe('');

  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { detail, listRow } = await readExpense(admin, reason, expenseId);
  expect(detail.sourceRequestDocNo, '详情应带出来源请款单号').toBe(draft.docNo);
  expect(listRow.sourceRequestDocNo, '支出列表应带出来源请款单号').toBe(draft.docNo);
  // 转出的支出没有明细行，这正是需要记录级带出的原因（R-066 的既有口径不改）。
  expect(detail.lines, '转出的支出应没有明细行').toHaveLength(0);
}, TIMEOUT);

test('RS-FIN-003③：审批通过自动转支出后，支出列表与详情同样读得到来源请款单号', async ({
  testApp, connection,
}) => {
  const { approver, draft, submitted, reason } = await newSubmitted(testApp, connection);
  await approveAll(approver, testApp, String(submitted.approvalId ?? ''), connection);

  const after = await expectStatus(
    await approver.session.fetch(`${PATH}/${String(draft.id)}`, get()), 200,
  );
  expect(after.status).toBe('converted');
  const expenseId = String(after.expenseRecordId ?? '');
  expect(expenseId).not.toBe('');

  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { detail, listRow } = await readExpense(admin, reason, expenseId);
  expect(detail.sourceRequestDocNo, '详情应带出来源请款单号').toBe(draft.docNo);
  expect(listRow.sourceRequestDocNo, '支出列表应带出来源请款单号').toBe(draft.docNo);
  expect(detail.lines, '转出的支出应没有明细行').toHaveLength(0);
}, TIMEOUT);

test('RS-FIN-003③反向：手工新建的支出没有来源请款单号', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const reason = `RS-FIN-003-manual-${marker()}`;
  const created = await expectStatus(
    await admin.fetch('/expenses', write({
      expenseDate: '2026-12-13', bindMode: 'none', amount: 12.5, remark: reason,
    })),
    201,
  );
  const expenseId = String(created.id ?? '');
  expect(expenseId).not.toBe('');

  const { detail, listRow } = await readExpense(admin, reason, expenseId);
  expect(detail.sourceRequestDocNo, '手工新建的支出应为空').toBeNull();
  expect(listRow.sourceRequestDocNo, '手工新建的支出在列表里也应为空').toBeNull();
}, TIMEOUT);
