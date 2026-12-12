// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { DatabaseConnection } from '@nocobase/db';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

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
 * 本片：请购单在审批中撤回重填。验的是真 HTTP + 真 Postgres：状态流转、原因、
 * 「只有申请人本人」、撤回后改字段的前后值、审批详情读得到的完整链。
 * 测试数据一律编造。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PATH = '/purchase-requests';
const TIMEOUT = 40_000;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 10);
type App = Parameters<typeof signIn>[0];

interface Body extends Row {
  id?: string;
  data?: Row;
  items?: Row[];
  status?: string;
  approvalId?: string | null;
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

const writeWithId = (body: unknown, requestId: string, method = 'POST'): RequestInit => {
  const init = write(body, method);
  return {
    ...init,
    // write() 默认带 Idempotency-Key，而 actorOf 优先取它；这里覆盖成可断言的值。
    headers: { ...(init.headers as Record<string, string>), 'Idempotency-Key': requestId },
  };
};
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function expectStatus(response: Response, status: number): Promise<Body & { _text: string }> {
  const body = await bodyOf(response);
  expect(response.status, `期望 ${status}，实际 ${response.status}：${body._text}`).toBe(status);
  return body;
}

async function makeUser(
  admin: TestSession,
  app: App,
  roles: readonly string[],
): Promise<{ id: string; session: TestSession }> {
  const username = `r109${marker()}`;
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: 'R109-request-test-123!',
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  const id = String((created.data as Body | undefined)?.id ?? created.id ?? '');
  expect(id).not.toBe('');
  return { id, session: await signIn(app, { username, password: 'R109-request-test-123!' }) };
}

async function makeDepartment(
  admin: TestSession,
  connection: DatabaseConnection,
  managerId: string,
): Promise<{ id: string; title: string }> {
  const tag = unique('DEPT');
  const title = `请购部${tag}`;
  const created = await expectStatus(
    await admin.fetch('/departments', write({ title, code: tag, kind: 'department' })),
    201,
  );
  const id = String((created.data as Body | undefined)?.id ?? created.id ?? '');
  expect(id).not.toBe('');
  await connection.query.updateTable('departments')
    .set({ managerId, active: true }).where('id', '=', id).execute();
  return { id, title };
}

async function logs(connection: DatabaseConnection): Promise<readonly Row[]> {
  return (await connection.query.selectFrom('operationLogs').selectAll().execute()) as unknown as Row[];
}

interface Fixture {
  readonly admin: TestSession;
  readonly planner: { id: string; session: TestSession };
  readonly other: { id: string; session: TestSession };
  readonly approver: { id: string; session: TestSession };
  readonly department: { id: string; title: string };
  readonly secondDepartment: { id: string; title: string };
  readonly requestId: string;
  readonly approvalId: string;
}

async function submittedFixture(app: App, connection: DatabaseConnection): Promise<Fixture> {
  const admin = await signIn(app, DEFAULT_ADMIN_CREDENTIALS);
  const planner = await makeUser(admin, app, ['planning']);
  const other = await makeUser(admin, app, ['planning']);
  const approver = await makeUser(admin, app, ['staff']);
  await createEmployee(connection, planner.id);
  await createEmployee(connection, other.id);
  const department = await makeDepartment(admin, connection, approver.id);
  const secondDepartment = await makeDepartment(admin, connection, approver.id);
  const item = await createItem(connection);

  const draft = await expectStatus(
    await planner.session.fetch(PATH, write({
      departmentId: department.id,
      description: '旺季备货',
    })),
    201,
  );
  const requestId = String(draft.id ?? '');
  expect(requestId).not.toBe('');
  await expectStatus(
    await planner.session.fetch(`${PATH}/${requestId}/lines`, write({
      lines: [{ itemId: item, qty: 4, expectedPrice: 3 }],
    })),
    200,
  );
  const submitted = await expectStatus(
    await planner.session.fetch(`${PATH}/${requestId}/submit`, write()),
    200,
  );
  expect(submitted.status).toBe('approving');
  const approvalId = String(submitted.approvalId ?? '');
  expect(approvalId).not.toBe('');
  return {
    admin, planner, other, approver, department, secondDepartment, requestId, approvalId,
  };
}

const summaryOf = (row: Row) =>
  typeof row.changeSummary === 'string'
    ? JSON.parse(row.changeSummary) as {
        changed: { field: string; before?: unknown; after?: unknown; changed?: true }[];
      }
    : row.changeSummary as {
        changed: { field: string; before?: unknown; after?: unknown; changed?: true }[];
      };

test('① 审批中的请购单撤回成功：状态回 draft，操作记录带 action=withdraw 与原因', async ({
  testApp, connection,
}) => {
  const f = await submittedFixture(testApp, connection);
  const before = (await logs(connection)).length;
  const reason = '部门填错，撤回重填';
  const withdrawn = await expectStatus(
    await f.planner.session.fetch(`${PATH}/${f.requestId}/withdraw`, write({ reason })),
    200,
  );
  expect(withdrawn.status).toBe('draft');
  expect(String(withdrawn.approvalId ?? '')).toBe(f.approvalId);

  const after = await logs(connection);
  expect(after.length).toBeGreaterThan(before);
  const requestLog = after.filter((row) =>
    row.action === 'withdraw' && row.docType === 'purchaseRequests' && row.docId === f.requestId);
  expect(requestLog).toHaveLength(1);
  expect(String(requestLog[0]!.reason)).toBe(reason);
  expect(summaryOf(requestLog[0]!).changed).toEqual(
    expect.arrayContaining([{ field: 'status', before: 'approving', after: 'draft' }]),
  );
  const approvalLog = after.filter((row) =>
    row.action === 'withdraw' && row.docType === 'approval' && row.docId === f.approvalId);
  expect(approvalLog).toHaveLength(1);
  expect(String(approvalLog[0]!.reason)).toBe(reason);

  const read = await expectStatus(
    await f.admin.fetch(`/operation-logs/doc/approval/${f.approvalId}?page=1&pageSize=100`, get()),
    200,
  );
  expect((read.items ?? []).some((row) =>
    row.action === 'withdraw' && row.reason === reason)).toBe(true);
}, TIMEOUT);

test('② 不填原因撤回 → 400，状态与操作记录都不动', async ({ testApp, connection }) => {
  const f = await submittedFixture(testApp, connection);
  const before = (await logs(connection)).length;
  const denied = await expectStatus(
    await f.planner.session.fetch(`${PATH}/${f.requestId}/withdraw`, write()), 400,
  );
  expect(denied._text).toContain('OPLOG_REASON_REQUIRED');
  expect((await logs(connection)).length).toBe(before);
  const still = await expectStatus(
    await f.planner.session.fetch(`${PATH}/${f.requestId}`, get()), 200,
  );
  expect(still.status).toBe('approving');
}, TIMEOUT);

test('③ 别人撤回 → 403，单据仍审批中', async ({ testApp, connection }) => {
  const f = await submittedFixture(testApp, connection);
  const before = (await logs(connection)).length;
  const denied = await f.other.session.fetch(`${PATH}/${f.requestId}/withdraw`, write({ reason: '不是我的单' }));
  expect(denied.status, '别人撤回应 403，不是「路由不存在」').toBe(403);
  expect((await logs(connection)).length).toBe(before);
  const still = await expectStatus(
    await f.planner.session.fetch(`${PATH}/${f.requestId}`, get()), 200,
  );
  expect(still.status).toBe('approving');
  // 反向对照组：同一张单由申请人撤回成功，证明端点在、被拦的是「别人」。
  await expectStatus(
    await f.planner.session.fetch(`${PATH}/${f.requestId}/withdraw`, write({ reason: '本人撤回' })),
    200,
  );
}, TIMEOUT);

test('④ 已审批通过的单不能撤回；撤回后能改字段并重新提交', async ({ testApp, connection }) => {
  const f = await submittedFixture(testApp, connection);
  const tasks = await expectStatus(
    await f.approver.session.fetch('/approvals/tasks?scope=pending', get()), 200,
  );
  expect(tasks.data).toHaveLength(1);
  await expectStatus(
    await f.approver.session.fetch(`/approvals/tasks/${String(tasks.data?.[0]?.id)}/approve`,
      write({ comment: '同意' })),
    200,
  );
  const denied = await f.planner.session.fetch(
    `${PATH}/${f.requestId}/withdraw`, write({ reason: '已批还想撤' }),
  );
  expect([403, 422]).toContain(denied.status);

  // 另一张单走撤回 → 改字段 → 再提交：同一张审批单继续，状态回到审批中。
  const fresh = await submittedFixture(testApp, connection);
  await expectStatus(
    await fresh.planner.session.fetch(`${PATH}/${fresh.requestId}/withdraw`,
      write({ reason: '重填' })),
    200,
  );
  const edited = await expectStatus(
    await fresh.planner.session.fetch(`${PATH}/${fresh.requestId}`,
      write({ description: '改过的说明' }, 'PATCH')),
    200,
  );
  expect(edited.status).toBe('draft');
  expect(edited.description).toBe('改过的说明');
  const resubmitted = await expectStatus(
    await fresh.planner.session.fetch(`${PATH}/${fresh.requestId}/submit`, write()), 200,
  );
  expect(resubmitted.status).toBe('approving');
  expect(String(resubmitted.approvalId ?? '')).toBe(fresh.approvalId);
}, TIMEOUT);

test('⑤ 撤回后改部门/请购人：变更明细看得出改成了什么（不是只有「已修改」）', async ({
  testApp, connection,
}) => {
  const f = await submittedFixture(testApp, connection);
  await expectStatus(
    await f.planner.session.fetch(`${PATH}/${f.requestId}/withdraw`, write({ reason: '改人和部门' })),
    200,
  );
  const before = (await logs(connection)).length;
  await expectStatus(
    await f.planner.session.fetch(`${PATH}/${f.requestId}`, write({
      departmentId: f.secondDepartment.id,
      requesterUserId: f.other.id,
    }, 'PATCH')),
    200,
  );
  const after = await logs(connection);
  expect(after.length).toBeGreaterThan(before);
  for (const docType of ['purchaseRequests', 'approval']) {
    const docId = docType === 'approval' ? f.approvalId : f.requestId;
    const row = after.filter((entry) =>
      entry.action === 'update' && entry.docType === docType && entry.docId === docId).at(-1);
    expect(row, `${docType} 的修改记录`).toBeDefined();
    const changed = summaryOf(row!).changed;
    expect(changed).toEqual(expect.arrayContaining([
      { field: 'requesterUserId', before: f.planner.id, after: f.other.id },
      { field: 'deptName', before: f.department.title, after: f.secondDepartment.title },
    ]));
    const dept = changed.find((entry) => entry.field === 'departmentId');
    expect(dept).toEqual({ field: 'departmentId', changed: true });
    expect(JSON.stringify(changed)).not.toContain('"before":"' + f.department.id + '"');
  }
}, TIMEOUT);

test('⑥⑦ 审批详情读得到「撤回 → 修改 → 再提交」三条记录，顺序正确', async ({
  testApp, connection,
}) => {
  const f = await submittedFixture(testApp, connection);
  const ids = { w: `r109-w-${marker()}`, e: `r109-e-${marker()}`, s: `r109-s-${marker()}` };
  await expectStatus(
    await f.planner.session.fetch(`${PATH}/${f.requestId}/withdraw`,
      writeWithId({ reason: '撤回重填' }, ids.w)),
    200,
  );
  // 操作记录的 at 精确到秒；隔一秒再发下一请求，顺序断言才不会受同秒并列影响。
  await sleep(1100);
  await expectStatus(
    await f.planner.session.fetch(`${PATH}/${f.requestId}`,
      writeWithId({
        departmentId: f.secondDepartment.id,
        requesterUserId: f.other.id,
      }, ids.e, 'PATCH')),
    200,
  );
  await sleep(1100);
  await expectStatus(
    await f.planner.session.fetch(`${PATH}/${f.requestId}/submit`, writeWithId({}, ids.s)), 200,
  );
  const read = await expectStatus(
    await f.admin.fetch(`/operation-logs/doc/approval/${f.approvalId}?page=1&pageSize=100`, get()),
    200,
  );
  const rows = (read.items ?? []).slice()
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const relevant = rows.filter((row) => ['withdraw', 'update'].includes(String(row.action)));
  expect(relevant.length).toBeGreaterThanOrEqual(3);
  const withdrawAt = relevant.findIndex((row) =>
    row.action === 'withdraw' && row.reason === '撤回重填' && row.requestId === ids.w);
  const editAt = relevant.findIndex((row) =>
    row.action === 'update' && row.requestId === ids.e &&
    JSON.stringify(summaryOf(row).changed).includes('deptName'));
  const resubmitAt = relevant.findIndex((row) => {
    if (row.action !== 'update' || row.requestId !== ids.s) return false;
    return summaryOf(row).changed.some((entry) =>
      entry.field === 'status' && entry.before === 'draft' && entry.after === 'submitted');
  });
  expect(withdrawAt).toBeGreaterThanOrEqual(0);
  expect(editAt).toBeGreaterThan(withdrawAt);
  expect(resubmitAt).toBeGreaterThan(editAt);
  const edit = relevant[editAt]!;
  expect(summaryOf(edit).changed).toEqual(expect.arrayContaining([
    { field: 'deptName', before: f.department.title, after: f.secondDepartment.title },
  ]));
}, TIMEOUT);

