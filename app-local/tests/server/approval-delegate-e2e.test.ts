// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createEmployee, get, write, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-017 转签 E2E：真 HTTP + 真 Postgres，全链不打桩。
 * A 提交 → B 待办 → B 转交 C（C 原本没有这张单的待办）→ C 待办 → C 通过 → approved。
 * 另验服务端候选人范围真的拦得住：范围外目标、金额链上的财务复核节点。
 * 数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 45_000;
const marker = (): string => randomUUID().replaceAll('-', '').slice(0, 10);
type App = Parameters<typeof signIn>[0];

interface Body extends Row {
  id?: string;
  data?: Row;
  error?: { reason?: string };
}

async function expectStatus(
  response: Response,
  status: number,
): Promise<{ body: Body; text: string }> {
  const text = await response.text();
  let body: Body;
  try {
    body = JSON.parse(text) as Body;
  } catch {
    body = { raw: text };
  }
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return { body, text };
}

async function makeUser(
  admin: TestSession,
  app: App,
  prefix: string,
): Promise<{ id: string; session: TestSession }> {
  const username = `r017dg${prefix.replaceAll('-', '')}${marker()}`;
  const password = 'R017-delegate-test-123!';
  const { body } = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password,
      roleScopes: { app: ['staff'] },
    })),
    201,
  );
  const id = String(body.data?.id ?? body.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(app, { username, password }) };
}

/** 申请人是管理员；simple 单节点审批人/候选人放在提交快照里。 */
async function submitApproval(
  admin: TestSession,
  input: {
    approvers: readonly string[];
    candidates: readonly string[];
    workflowKey?: string;
    amount?: number;
    financeApprovers?: readonly string[];
  },
): Promise<string> {
  const data: Row = {
    amount: input.amount ?? 1,
    approvers: [...input.approvers],
    candidates: [...input.candidates],
    ...(input.financeApprovers ? { financeApprovers: [...input.financeApprovers] } : {}),
  };
  const { body } = await expectStatus(
    await admin.fetch('/approvals', write({
      collectionName: 'financeRequestDocs',
      dataKey: `r017dg-${marker()}`,
      workflowKey: input.workflowKey ?? 'simple',
      data,
      submit: true,
    })),
    201,
  );
  const id = String(body.data?.id ?? '');
  expect(id).not.toBe('');
  return id;
}

async function pendingTasks(
  session: TestSession,
  approvalId: string,
): Promise<readonly Row[]> {
  const { body } = await expectStatus(
    await session.fetch('/approvals/tasks?scope=pending', get()),
    200,
  );
  return ((body.data ?? []) as Row[]).filter(
    (row) => String(row.approvalId ?? '') === approvalId,
  );
}

interface RecordView extends Row {
  id: string;
  assigneeId: string | null;
  status: string;
  origin: string | null;
  prevRecordId: string | null;
  seq: number;
}

/** 真库回查：这一单当前轮的全部审批记录，按 seq 排。 */
async function recordsOf(
  connection: DatabaseConnection,
  approvalId: string,
): Promise<readonly RecordView[]> {
  return (await connection.query
    .selectFrom('approvalRecords')
    .innerJoin('approvalRounds', 'approvalRecords.roundId', 'approvalRounds.id')
    .select([
      'approvalRecords.id as id',
      'approvalRecords.assigneeId as assigneeId',
      'approvalRecords.status as status',
      'approvalRecords.origin as origin',
      'approvalRecords.prevRecordId as prevRecordId',
      'approvalRecords.seq as seq',
    ])
    .where('approvalRounds.approvalId', '=', approvalId)
    .orderBy('approvalRecords.seq', 'asc')
    .execute()) as unknown as readonly RecordView[];
}

async function approvalRow(
  connection: DatabaseConnection,
  approvalId: string,
): Promise<Row | undefined> {
  return (await connection.query
    .selectFrom('approvals')
    .selectAll()
    .where('id', '=', approvalId)
    .executeTakeFirst()) as unknown as Row | undefined;
}

test('转交全链：B 转交 C 后原记录退场、C 新增待办，C 通过进入 approved，详情一轮留下两条记录', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'b');
  const target = await makeUser(admin, testApp, 'c');
  // 在职才允许转交：C 必须有员工档案，否则 422 CANDIDATE_INACTIVE。
  await createEmployee(connection, target.id, 'active');
  const approvalId = await submitApproval(admin, {
    approvers: [approver.id], candidates: [target.id],
  });

  // 对照组：转交之前 C 名下这张单的待办必须是 0 条，否则「转交后有」是真空断言。
  expect(await pendingTasks(approver.session, approvalId)).toHaveLength(1);
  expect(await pendingTasks(target.session, approvalId), '转交前 C 没有这张单的待办').toHaveLength(0);
  expect(await recordsOf(connection, approvalId)).toHaveLength(1);

  const delegated = await expectStatus(
    await approver.session.fetch(
      `/approvals/tasks/${String((await pendingTasks(approver.session, approvalId))[0]!.id)}/delegate`,
      write({ toUserId: target.id, comment: 'B 把这一票转给 C' }),
    ),
    200,
  );
  expect(String(delegated.body.data?.status)).toBe('processing');

  const afterDelegate = await recordsOf(connection, approvalId);
  expect(afterDelegate, '原记录留在库里、另派生一条新记录').toHaveLength(2);
  const original = afterDelegate.find((row) => row.status === 'delegated');
  const derived = afterDelegate.find((row) => row.origin === 'delegated');
  expect(original, '原 B 记录收尾为 delegated，不是原地改 assignee').toBeDefined();
  expect(String(original!.assigneeId)).toBe(approver.id);
  expect(derived, '转交生成的是独立一行').toBeDefined();
  expect(String(derived!.assigneeId)).toBe(target.id);
  expect(String(derived!.status), '派生记录是可处理的待办').toBe('pending');
  expect(String(derived!.prevRecordId), '派生记录指向原记录形成链').toBe(String(original!.id));

  // 对照组之后：C 的待办从 0 变 1，B 的待办从 1 变 0。
  const targetTasks = await pendingTasks(target.session, approvalId);
  expect(targetTasks, '转交后 C 名下新增一条待办').toHaveLength(1);
  expect(await pendingTasks(approver.session, approvalId), 'B 不再持有待办').toHaveLength(0);

  const approved = await expectStatus(
    await target.session.fetch(
      `/approvals/tasks/${String(targetTasks[0]!.id)}/approve`,
      write({ comment: 'C 通过' }),
    ),
    200,
  );
  expect(String(approved.body.data?.status)).toBe('approved');
  expect(String((await approvalRow(connection, approvalId))?.status)).toBe('approved');

  const detail = await expectStatus(
    await admin.fetch(`/approvals/${approvalId}`, get()),
    200,
  );
  const records = (detail.body.data?.records ?? []) as Row[];
  expect(records.length, '详情端点这一轮能看到两条以上记录').toBeGreaterThanOrEqual(2);
  expect(new Set(records.map((row) => String(row.roundId))).size).toBe(1);
  expect(records.map((row) => String(row.origin))).toContain('delegated');
  expect(records.map((row) => String(row.status))).toContain('approved');
}, TIMEOUT);

test('候选人范围外目标转交被拒：错误码 CANDIDATE_OUT_OF_SCOPE，库里一行不变', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'scope-b');
  const inScope = await makeUser(admin, testApp, 'scope-c');
  const outsider = await makeUser(admin, testApp, 'scope-x');
  const approvalId = await submitApproval(admin, {
    approvers: [approver.id], candidates: [inScope.id],
  });
  const before = await recordsOf(connection, approvalId);
  const taskId = String((await pendingTasks(approver.session, approvalId))[0]!.id);

  const denied = await expectStatus(
    await approver.session.fetch(
      `/approvals/tasks/${taskId}/delegate`,
      write({ toUserId: outsider.id, comment: '转给范围外的人' }),
    ),
    422,
  );
  expect(denied.body.error?.reason, '错误码照服务端契约').toBe('CANDIDATE_OUT_OF_SCOPE');
  expect(await recordsOf(connection, approvalId)).toEqual(before);
  expect(await pendingTasks(approver.session, approvalId)).toHaveLength(1);
  expect(await pendingTasks(outsider.session, approvalId), '范围外的人没拿到待办').toHaveLength(0);
}, TIMEOUT);

test('金额链的财务复核节点不允许转交：候选人范围为空，转交被拒', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const manager = await makeUser(admin, testApp, 'fin-b');
  const finance = await makeUser(admin, testApp, 'fin-f');
  const candidate = await makeUser(admin, testApp, 'fin-c');
  const approvalId = await submitApproval(admin, {
    workflowKey: 'leave', amount: 200,
    approvers: [manager.id], financeApprovers: [finance.id],
    candidates: [candidate.id],
  });
  const financeTasks = await pendingTasks(finance.session, approvalId);
  expect(financeTasks, '金额超过阈值，财务节点有自己的待办').toHaveLength(1);
  const before = await recordsOf(connection, approvalId);

  const denied = await expectStatus(
    await finance.session.fetch(
      `/approvals/tasks/${String(financeTasks[0]!.id)}/delegate`,
      write({ toUserId: candidate.id, comment: '财务复核想转交' }),
    ),
    422,
  );
  expect(denied.body.error?.reason, '没配候选人范围就是空范围，转交被拒').toBe('CANDIDATE_OUT_OF_SCOPE');
  expect(await recordsOf(connection, approvalId)).toEqual(before);
  expect(await pendingTasks(candidate.session, approvalId), '财务节点没有可转交的人').toHaveLength(0);
}, TIMEOUT);

/**
 * 缺陷 2：候选人范围之外先拦（CANDIDATE_OUT_OF_SCOPE），在名单里但已离职才报
 * CANDIDATE_INACTIVE。顺序不能反 —— 否则离职状态会借「不在范围」的错泄露。
 */
test('在职目标转交成功：目标在候选人名单且有 active 档案', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'elig-b');
  const target = await makeUser(admin, testApp, 'elig-c');
  await createEmployee(connection, target.id, 'active');
  const approvalId = await submitApproval(admin, {
    approvers: [approver.id], candidates: [target.id],
  });
  const taskId = String((await pendingTasks(approver.session, approvalId))[0]!.id);

  const delegated = await expectStatus(
    await approver.session.fetch(
      `/approvals/tasks/${taskId}/delegate`,
      write({ toUserId: target.id, comment: '转给在职同事' }),
    ),
    200,
  );
  expect(String(delegated.body.data?.status)).toBe('processing');
  const derived = (await recordsOf(connection, approvalId)).find(
    (row) => row.origin === 'delegated',
  );
  expect(String(derived?.assigneeId), '派生待办落在在职目标名下').toBe(target.id);
}, TIMEOUT);

test('离职目标 422 CANDIDATE_INACTIVE；同一名单里另一个在职目标仍能成功（对照）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'elig2-b');
  const left = await makeUser(admin, testApp, 'elig2-left');
  const active = await makeUser(admin, testApp, 'elig2-active');
  await createEmployee(connection, left.id, 'left');
  await createEmployee(connection, active.id, 'active');
  const approvalId = await submitApproval(admin, {
    approvers: [approver.id], candidates: [left.id, active.id],
  });
  const taskId = String((await pendingTasks(approver.session, approvalId))[0]!.id);
  const before = await recordsOf(connection, approvalId);

  const denied = await expectStatus(
    await approver.session.fetch(
      `/approvals/tasks/${taskId}/delegate`,
      write({ toUserId: left.id, comment: '转给已离职的人' }),
    ),
    422,
  );
  expect(denied.body.error?.reason).toBe('CANDIDATE_INACTIVE');
  const localized = denied.body.error?.localizedMessage as
    | { locale?: unknown; message?: unknown }
    | undefined;
  expect(typeof localized?.message, '文案走服务端 locale，不是错误码原文').toBe('string');
  expect(String(localized?.message)).not.toContain('CANDIDATE_INACTIVE');
  expect(await recordsOf(connection, approvalId), '被拒时一张任务都不派生').toEqual(before);
  expect(await pendingTasks(left.session, approvalId), '离职的人没有拿到待办').toHaveLength(0);

  // 对照组：名单里的另一个人在职，同一张单同一步转交必须成功；删掉在职校验时
  // 上一条会变绿，但这一条仍在，只有把校验接错到「名单里谁都不能转」才会红。
  const allowed = await expectStatus(
    await approver.session.fetch(
      `/approvals/tasks/${taskId}/delegate`,
      write({ toUserId: active.id, comment: '转给在职同事' }),
    ),
    200,
  );
  expect(String(allowed.body.data?.status)).toBe('processing');
  const derived = (await recordsOf(connection, approvalId)).find(
    (row) => row.origin === 'delegated',
  );
  expect(String(derived?.assigneeId), '在职目标成功派生待办').toBe(active.id);
}, TIMEOUT);

test('名单外且已离职：报 CANDIDATE_OUT_OF_SCOPE，不泄露离职状态', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'elig3-b');
  const inScope = await makeUser(admin, testApp, 'elig3-c');
  const outsider = await makeUser(admin, testApp, 'elig3-x');
  await createEmployee(connection, inScope.id, 'active');
  await createEmployee(connection, outsider.id, 'left');
  const approvalId = await submitApproval(admin, {
    approvers: [approver.id], candidates: [inScope.id],
  });
  const taskId = String((await pendingTasks(approver.session, approvalId))[0]!.id);
  const before = await recordsOf(connection, approvalId);

  const denied = await expectStatus(
    await approver.session.fetch(
      `/approvals/tasks/${taskId}/delegate`,
      write({ toUserId: outsider.id, comment: '转给名单外的人' }),
    ),
    422,
  );
  expect(denied.body.error?.reason, '范围校验先于在职校验').toBe('CANDIDATE_OUT_OF_SCOPE');
  expect(await recordsOf(connection, approvalId)).toEqual(before);
}, TIMEOUT);

test('候选人列表不出现已离职的人：与转交口径一致', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const approver = await makeUser(admin, testApp, 'elig4-b');
  const active = await makeUser(admin, testApp, 'elig4-c');
  const left = await makeUser(admin, testApp, 'elig4-left');
  await createEmployee(connection, active.id, 'active');
  await createEmployee(connection, left.id, 'left');
  const approvalId = await submitApproval(admin, {
    approvers: [approver.id], candidates: [active.id, left.id],
  });
  const taskId = String((await pendingTasks(approver.session, approvalId))[0]!.id);

  const listed = await expectStatus(
    await approver.session.fetch(
      `/approvals/tasks/${taskId}/candidates?type=delegate&q=&page=1&pageSize=20`,
      get(),
    ),
    200,
  );
  expect(new Set((listed.body.data ?? []).map((row) => String(row.id))), '离职的人不在候选人列表').toEqual(
    new Set([active.id]),
  );
}, TIMEOUT);
