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
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-SET-002：员工批量导入（真 Postgres）。
 *
 * 模板列取员工现有字段：姓名、登录名、部门、岗位、职级、入职日期、状态。
 * 工号由发号器分配，不在模板里；姓名允许同名，文件内按登录名或「姓名+部门」判重。
 * 部门/岗位/职级按编码或标题匹配且必须启用；只收在职状态。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
  scope: 'test',
});

const ORIGIN = 'http://localhost';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const upload = (text: string): RequestInit => {
  const form = new FormData();
  form.append('file', new Blob([text], { type: 'text/csv' }), 'staff.csv');
  return { method: 'POST', headers: { origin: ORIGIN }, body: form };
};
const csv = (
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string =>
  [headers.join(','), ...rows.map((row) => row.join(','))].join('\r\n');

const STAFF_HEADERS = [
  'name', 'username', 'department', 'position', 'grade', 'hiredOn', 'status',
] as const;

type Report = {
  kind?: string;
  rowCount?: number;
  wouldCreate?: number;
  wouldSkip?: number;
  wouldUpdate?: number;
  errorCount?: number;
  issues?: readonly { row?: number; code?: string; message?: string }[];
  token?: string;
  error?: { reason?: string; metadata?: Record<string, unknown> };
};
const reportOf = async (response: Response): Promise<Report> =>
  (await response.json()) as Report;
const parse = async (admin: TestSession, text: string) => {
  const response = await admin.fetch('/imports/staff/parse', upload(text));
  return { response, report: await reportOf(response) };
};
const dry = async (admin: TestSession, token: string) => {
  const response = await admin.fetch('/imports/staff/dry-run', json({ token }));
  return { response, report: await reportOf(response) };
};
const commit = async (admin: TestSession, token: string) => {
  const response = await admin.fetch('/imports/staff/commit', json({ token, mode: 'skip' }));
  return { response, report: await reportOf(response) };
};

interface Refs {
  readonly departmentCode: string;
  readonly departmentTitle: string;
  readonly positionTitle: string;
  readonly gradeTitle: string;
}
async function seedRefs(admin: TestSession): Promise<Refs> {
  const departmentCode = unique('D');
  const departmentTitle = unique('部门');
  expect((await admin.fetch('/departments', json({
    code: departmentCode, title: departmentTitle, kind: 'company',
  }))).status).toBe(201);
  const positionId = unique('POS');
  const positionTitle = unique('岗位');
  expect((await admin.fetch('/positions', json({
    id: positionId, title: positionTitle,
  }))).status).toBe(201);
  const gradeId = unique('G');
  const gradeTitle = unique('职级');
  expect((await admin.fetch('/job-grades', json({
    id: gradeId, title: gradeTitle, rank: 1,
  }))).status).toBe(201);
  return { departmentCode, departmentTitle, positionTitle, gradeTitle };
}

const countOf = async (connection: DatabaseConnection, table: string): Promise<number> => {
  const knex = await connection.client<Knex>();
  const row = await knex(table).count<{ count: string | number }[]>('* as count').first();
  return Number(row?.count ?? 0);
};

test('RS-SET-002 验收②：员工批量导入按姓名/部门/岗位/职级建账号与档案', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const refs = await seedRefs(admin);
  const name = unique('员工');
  const username = unique('staff');
  const beforeEmployees = await countOf(connection, 'employees');
  const beforeUsers = await countOf(connection, 'user');

  const text = csv(STAFF_HEADERS, [[
    name, username, refs.departmentTitle, refs.positionTitle, refs.gradeTitle,
    '2026-02-03', 'active',
  ]]);
  const parsed = await parse(admin, text);
  expect(parsed.response.status, `parse: ${JSON.stringify(parsed.report)}`).toBe(201);
  const tried = await dry(admin, String(parsed.report.token));
  expect(tried.response.status, `dry-run: ${JSON.stringify(tried.report)}`).toBe(200);
  expect(tried.report.wouldCreate).toBe(1);
  expect(tried.report.errorCount).toBe(0);
  // 试运行不写库。
  expect(await countOf(connection, 'employees')).toBe(beforeEmployees);

  const done = await commit(admin, String(parsed.report.token));
  expect(done.response.status, `commit: ${JSON.stringify(done.report)}`).toBe(201);
  expect(done.report.wouldCreate).toBe(1);
  expect(await countOf(connection, 'employees')).toBe(beforeEmployees + 1);
  expect(await countOf(connection, 'user')).toBe(beforeUsers + 1);

  const list = (await (await admin.fetch(
    `/employees?q=${encodeURIComponent(name)}`, { method: 'GET' },
  )).json()) as { data?: readonly Record<string, unknown>[] };
  const row = list.data?.[0];
  expect(row).toMatchObject({
    name,
    username: username.toLowerCase(),
    primaryDepartmentName: refs.departmentTitle,
    positionName: refs.positionTitle,
    gradeName: refs.gradeTitle,
    status: 'active',
    hiredOn: '2026-02-03',
  });
  // 工号由发号器分配，不是模板值。
  expect(String(row?.employeeNo)).toMatch(/^E\d{6}$/u);
}, 60_000);

test('RS-SET-002：姓名必填、部门必须存在、状态只收在职，错误逐行报出且整批不入', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await seedRefs(admin);
  const beforeEmployees = await countOf(connection, 'employees');
  const beforeUsers = await countOf(connection, 'user');

  const text = csv(STAFF_HEADERS, [
    ['', unique('staff'), '', '', '', '2026-02-03', 'active'],
    [unique('员工'), unique('staff'), unique('不存在的部门'), '', '', '2026-02-03', 'active'],
    [unique('员工'), unique('staff'), '', '', '', '2026-02-03', 'left'],
    [unique('员工'), unique('staff'), '', '', '', '2026-13-40', 'active'],
  ]);
  const parsed = await parse(admin, text);
  expect(parsed.response.status).toBe(201);
  const tried = await dry(admin, String(parsed.report.token));
  expect(tried.response.status).toBe(200);
  const codes = (tried.report.issues ?? []).map((issue) => `${issue.row}:${issue.code}`);
  expect(codes).toEqual(expect.arrayContaining([
    '2:IMPORT_REQUIRED_EMPTY',
    '3:IMPORT_DEPARTMENT_NOT_FOUND',
    '4:IMPORT_VALUE_INVALID',
    '5:IMPORT_VALUE_INVALID',
  ]));
  expect(tried.report.errorCount).toBe(4);

  const done = await commit(admin, String(parsed.report.token));
  expect(done.response.status).toBe(422);
  expect(done.report.error?.reason).toBe('IMPORT_VALIDATION_FAILED');
  expect(await countOf(connection, 'employees')).toBe(beforeEmployees);
  expect(await countOf(connection, 'user')).toBe(beforeUsers);
}, 60_000);

test('RS-SET-002：登录名占用与文件内「姓名+部门」重复都拒绝，不静默跳过', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const refs = await seedRefs(admin);
  const takenUsername = unique('taken');
  expect((await admin.fetch('/users', json({
    name: takenUsername,
    username: takenUsername,
    email: `${takenUsername.toLowerCase()}@example.test`,
    password: 'Staff-import-test-123!',
    roleScopes: { app: ['staff'] },
  }))).status).toBe(201);

  // 登录名已存在：试运行就报 IMPORT_USERNAME_TAKEN，提交整批 422。
  const name = unique('员工');
  const parsed = await parse(admin, csv(STAFF_HEADERS, [[
    name, takenUsername, refs.departmentTitle, '', '', '2026-02-03', 'active',
  ]]));
  expect(parsed.response.status).toBe(201);
  const tried = await dry(admin, String(parsed.report.token));
  expect(tried.report.issues?.[0]?.code).toBe('IMPORT_USERNAME_TAKEN');
  expect((await commit(admin, String(parsed.report.token))).response.status).toBe(422);

  // 文件内同名同部门的两行：parse 阶段按重复键拒绝，不建一半。
  const duplicate = csv(STAFF_HEADERS, [
    [name, '', refs.departmentTitle, '', '', '2026-02-03', 'active'],
    [name, '', refs.departmentTitle, '', '', '2026-02-03', 'active'],
  ]);
  const rejected = await parse(admin, duplicate);
  expect(rejected.response.status).toBe(422);
  expect(rejected.report.error?.reason).toBe('IMPORT_DUPLICATE_KEY');

  // 同名不同部门允许（姓名不是唯一键）。
  const otherDeptCode = unique('D');
  const otherDeptTitle = unique('部门');
  expect((await admin.fetch('/departments', json({
    code: otherDeptCode, title: otherDeptTitle, kind: 'company',
  }))).status).toBe(201);
  const allowed = await parse(admin, csv(STAFF_HEADERS, [
    [name, '', refs.departmentTitle, '', '', '2026-02-03', 'active'],
    [name, '', otherDeptTitle, '', '', '2026-02-03', 'active'],
  ]));
  expect(allowed.response.status).toBe(201);
  const allowedTried = await dry(admin, String(allowed.report.token));
  expect(allowedTried.report.errorCount).toBe(0);
  expect(allowedTried.report.wouldCreate).toBe(2);
}, 60_000);

test('RS-SET-002：提交中途失败整批回滚，第一行也不留', async ({
  testApp, connection, app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  await seedRefs(admin);
  const first = unique('员工');
  const firstUsername = unique('staff');
  const second = unique('员工');
  const secondUsername = unique('staff');
  const text = csv(STAFF_HEADERS, [
    [first, firstUsername, '', '', '', '2026-02-03', 'active'],
    [second, secondUsername, '', '', '', '2026-02-03', 'active'],
  ]);
  const parsed = await parse(admin, text);
  expect(parsed.response.status).toBe(201);
  const token = String(parsed.report.token);
  expect((await dry(admin, token)).response.status).toBe(200);
  const beforeEmployees = await countOf(connection, 'employees');
  const beforeUsers = await countOf(connection, 'user');

  // 员工服务的测试接缝：账号建好、档案未建之间抛错。若两行不在同一条事务里，
  // 第一行的账号会留下来；这里断言整批回滚到提交前。
  const { employeeMutationsToken } = await import('../../server/providers/employees.js');
  const mutations = app.container.resolve(employeeMutationsToken);
  mutations.setFailpointForTest('after-account');
  let done: Awaited<ReturnType<typeof commit>>;
  try {
    done = await commit(admin, token);
  } finally {
    mutations.setFailpointForTest(undefined);
  }
  expect(done.response.status).toBe(422);
  expect(done.report.error?.reason).toBe('IMPORT_COMMIT_FAILED');
  expect(await countOf(connection, 'employees')).toBe(beforeEmployees);
  expect(await countOf(connection, 'user')).toBe(beforeUsers);
}, 60_000);
