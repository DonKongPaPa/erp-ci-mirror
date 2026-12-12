// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect, test } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createEmployee, get, write, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 「我的申请」列表的窄字段（真 Postgres，数据编造）：金额取该审批最新一轮
 * approvalRounds.snapshot 的 amount，按 financeRequests.view 的全量读裁；
 * 被裁掉或快照没有这个键（purchase_request）回 null，不编 0。申请人只回姓名。
 * 单号 docNo 给「申请单」列用，仍只是一个窄字段，不带业务明细。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 60_000;
const marker = (): string => randomUUID().replaceAll('-', '').slice(0, 10);
const PASSWORD = 'Mine-fields-test-123!';

interface Body extends Row {
  data?: Row[];
  meta?: { total?: number };
}

async function jsonOf(response: Response, status: number): Promise<Body> {
  const text = await response.text();
  expect(response.status, `期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return JSON.parse(text) as Body;
}

async function makeUser(
  admin: TestSession,
  app: Parameters<typeof signIn>[0],
  roles: readonly string[],
): Promise<{ id: string; name: string; session: TestSession }> {
  const username = `mnf${marker()}`;
  const created = await jsonOf(
    await admin.fetch('/users', write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  const id = String(created.data?.id ?? created.id ?? '');
  expect(id, '建用户响应应当带 id').not.toBe('');
  return {
    id,
    name: username,
    session: await signIn(app, { username, password: PASSWORD }),
  };
}

/** 申请人自己建单，mine 端点才能按 applicantId 检出这一行。 */
async function makeApproval(
  applicant: TestSession,
  approval: { readonly collectionName: string; readonly dataKey: string; readonly workflowKey: string; readonly data: Row },
): Promise<string> {
  const body = await jsonOf(
    await applicant.fetch('/approvals', write({
      ...approval,
      submit: true,
    })),
    201,
  );
  const id = String(body.data?.id ?? '');
  expect(id, '建审批响应应当带 id').not.toBe('');
  return id;
}

async function mineRowOf(session: TestSession, approvalId: string): Promise<Row> {
  const page = await jsonOf(
    await session.fetch('/approvals/mine?pageSize=100', get()),
    200,
  );
  const row = page.data?.find((item) => String(item.id) === approvalId);
  expect(row, '我的申请里应当有这张单').toBeDefined();
  return row as Row;
}

function financeApproval(applicantId: string) {
  return {
    collectionName: 'financeRequestDocs',
    dataKey: `fr-${marker()}`,
    workflowKey: 'finance_request',
    data: {
      amount: 420,
      docNo: `QK-${marker()}`,
      handler: { userId: 'u-sample', name: '样例经办人' },
      approvers: [applicantId],
      candidates: [applicantId],
    },
  };
}

test('持有全量财务读（finance 角色）的申请人在我的申请里看到金额与姓名', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const applicant = await makeUser(admin, testApp, ['finance']);
  const approvalId = await makeApproval(applicant.session, financeApproval(applicant.id));

  const row = await mineRowOf(applicant.session, approvalId);
  expect(row.amount, '金额从最新一轮快照取回').toBe(420);
  expect(row.applicantName, '申请人/经办人只回姓名').toBe('样例经办人');
  // 这条夹具只有审批单，没有对应的业务单据行，单号按约定回 null；页面回落类型名 + 短 id。
  expect(row.docNo).toBeNull();
}, TIMEOUT);

test('只有 creatorOwn 范围（staff 角色）的申请人拿不到金额，姓名照回', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const applicant = await makeUser(admin, testApp, ['staff']);
  const approvalId = await makeApproval(applicant.session, financeApproval(applicant.id));

  const row = await mineRowOf(applicant.session, approvalId);
  expect(row.amount, '金额按财务读动作裁掉').toBeNull();
  expect(row.applicantName, '姓名不按金额权限裁').toBe('样例经办人');
}, TIMEOUT);

test('快照没有 amount 键（purchase_request 工作流）回 null，不编 0', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const applicant = await makeUser(admin, testApp, ['finance']);
  const approvalId = await makeApproval(applicant.session, {
    collectionName: 'purchaseRequests',
    dataKey: `pr-${marker()}`,
    workflowKey: 'purchase_request',
    data: {
      estimatedTotal: 88,
      requester: { userId: 'u-requester', name: '样例申请人' },
      approvers: [applicant.id],
      candidates: [applicant.id],
    },
  });

  const row = await mineRowOf(applicant.session, approvalId);
  expect(row.amount, '没有 amount 键回 null，不编 0').toBeNull();
  expect(row.applicantName).toBe('样例申请人');
}, TIMEOUT);

test('我的申请行是窄字段：恰好十二个键，不带业务明细', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const applicant = await makeUser(admin, testApp, ['finance']);
  const approvalId = await makeApproval(applicant.session, financeApproval(applicant.id));

  const row = await mineRowOf(applicant.session, approvalId);
  expect(Object.keys(row).sort()).toEqual([
    'amount',
    'applicantName',
    'collectionName',
    'createdAt',
    'currentRound',
    'dataKey',
    'docNo',
    'id',
    'lifecycleVersion',
    'status',
    'updatedAt',
    'workflowKey',
  ]);
}, TIMEOUT);

/**
 * 缺陷 1：旧快照没有 requester/handler 时申请人显示「-」。申请人是审批单自身的
 * applicantId，姓名要到员工档案对应的账号取；下面的对照说明「查不到档案就回 null」，
 * 不是给所有行都编一个名字。
 */
function noSnapshotApproval(applicantId: string) {
  return {
    collectionName: 'purchaseRequests',
    dataKey: `pr-${marker()}`,
    workflowKey: 'purchase_request',
    data: {
      estimatedTotal: 12,
      approvers: [applicantId],
      candidates: [applicantId],
    },
  };
}

test('快照没有申请人键：applicantId 有档案取档案姓名，没有档案回 null（对照）', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  const withProfile = await makeUser(admin, testApp, ['finance']);
  await createEmployee(connection, withProfile.id);
  const withId = await makeApproval(
    withProfile.session,
    noSnapshotApproval(withProfile.id),
  );
  const row = await mineRowOf(withProfile.session, withId);
  expect(row.applicantName, '姓名取 applicantId 对应员工档案的账号姓名，不靠快照').toBe(
    withProfile.name,
  );

  // 对照：同样的空快照，但 applicantId 没有档案 —— 回 null，页面显示「-」。
  const noProfile = await makeUser(admin, testApp, ['finance']);
  const withoutId = await makeApproval(
    noProfile.session,
    noSnapshotApproval(noProfile.id),
  );
  const control = await mineRowOf(noProfile.session, withoutId);
  expect(control.applicantName, '查不到员工档案时不编姓名').toBeNull();
}, TIMEOUT);
