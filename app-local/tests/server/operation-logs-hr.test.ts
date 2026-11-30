// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import {
  PINNED_PENDING_COUNT,
  WIRED_BATCH_ROW_COUNTS,
  WRITE_ENDPOINT_REGISTRY,
} from '../../server/operation-log-registry.js';
import {
  employeeMutationsToken,
  type DatabaseEmployeeMutations,
} from '../../server/providers/employees.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { unique, write, type Row } from '../helpers/orders.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-079 接入批次 ⑦a（人事）：员工 / 部门 / 班次 / 岗位 / 职级共 22 个写端点，
 * 逐端点验「调完恰好多一行，action / docType / docId 对得上」。敏感字段走真端点、
 * 真 Postgres：库里全文搜不到值，读端点只回 { field, changed: true }，
 * actor 只有标识与姓名两个键。业务写入失败则不留行。测试数据全部编造。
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

interface Expected {
  readonly action: string;
  readonly docType: string;
  readonly docId: string;
  readonly reason?: string;
}

const writeKey = (body: unknown, key: string, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': key,
  },
  body: JSON.stringify(body),
});
const del = (key: string): RequestInit => ({
  method: 'DELETE',
  headers: { origin: 'http://localhost', 'Idempotency-Key': key },
});

async function expectStatus(
  response: Response,
  status: number,
  label: string,
): Promise<Row> {
  const text = await response.text();
  let body: Row;
  try {
    body = JSON.parse(text) as Row;
  } catch {
    body = { raw: text };
  }
  expect(response.status, `${label}：期望 ${status}，实际 ${response.status}：${text}`).toBe(status);
  return body;
}

const dataOf = (body: Row): Row => (body.data ?? {}) as Row;

async function makeUser(admin: TestSession, prefix: string): Promise<string> {
  const name = `${prefix}${marker()}`;
  const created = await expectStatus(
    await admin.fetch('/users', write({
      name,
      username: name,
      email: `${name.toLowerCase()}@example.test`,
      password: 'R079-hr-test-123!',
    })),
    201,
    '建用户',
  );
  const id = String(dataOf(created).id ?? created.id ?? '');
  expect(id, '建用户要有 id').not.toBe('');
  return id;
}

async function makeDept(admin: TestSession): Promise<string> {
  const code = unique('HRD');
  const created = await expectStatus(
    await admin.fetch('/departments', write({
      title: `部门${code}`,
      code,
      kind: 'department',
    })),
    201,
    '建部门',
  );
  const id = String(dataOf(created).id ?? '');
  expect(id, '建部门要有 id').not.toBe('');
  return id;
}

async function makePosition(admin: TestSession): Promise<string> {
  const id = unique('HRP');
  await expectStatus(
    await admin.fetch('/positions', write({ id, title: `岗位${id}`, sortOrder: 1 })),
    201,
    '建岗位',
  );
  return id;
}

async function makeGrade(admin: TestSession): Promise<string> {
  const id = unique('HRG');
  await expectStatus(
    await admin.fetch('/job-grades', write({ id, title: `职级${id}`, rank: 1 })),
    201,
    '建职级',
  );
  return id;
}

async function hire(
  admin: TestSession,
  extra: Row = {},
): Promise<{ userId: string; employeeNo: string }> {
  const created = await expectStatus(
    await admin.fetch('/employees', write({
      name: `员工${marker()}`,
      hiredOn: '2026-01-05',
      ...extra,
    })),
    201,
    '入职',
  );
  const data = dataOf(created);
  const userId = String(data.userId ?? '');
  expect(userId, '入职要有 userId').not.toBe('');
  return { userId, employeeNo: String(data.employeeNo ?? '') };
}

async function allLogs(connection: DatabaseConnection): Promise<Row[]> {
  return (await connection.query
    .selectFrom('operationLogs')
    .selectAll()
    .execute()) as unknown as Row[];
}

/** 断言这次调用恰好多 N 行，且每行 action / docType / docId（以及可选 reason）都对得上。 */
async function expectAdded(
  connection: DatabaseConnection,
  before: number,
  expected: readonly Expected[],
): Promise<Row[]> {
  const after = await allLogs(connection);
  expect(after.length, `调用后恰好多 ${expected.length} 行`).toBe(before + expected.length);
  // 查询没有 ORDER BY，回滚用例留下的堆空洞会被后来的插入复用；按位置切片可能取到别的测试留下的行。
  // docId 唯一，按 action / docType / docId 定位命中的行，按 expected 顺序返回。
  const matched: Row[] = [];
  for (const item of expected) {
    const row = after.find((entry) =>
      entry.action === item.action &&
      entry.docType === item.docType &&
      String(entry.docId ?? '') === item.docId);
    expect(
      row,
      `找不到 ${item.docType}/${item.action}/${item.docId} 的那行；实际：${JSON.stringify(
        after.map((entry) => ({
          docType: entry.docType, action: entry.action, docId: entry.docId,
        })),
      )}`,
    ).toBeDefined();
    if (item.reason !== undefined) {
      expect(row!.reason, '理由按原样透传').toBe(item.reason);
    }
    matched.push(row!);
  }
  return matched;
}

/** 只多一行的端点：沿用原来的单行断言口径。 */
async function expectOneMore(
  connection: DatabaseConnection,
  before: number,
  expected: Expected,
): Promise<Row> {
  const [row] = await expectAdded(connection, before, [expected]);
  return row!;
}

test('登记表：本批 23 行全部 wired，pending 已清零', async () => {
  const prefixes = [
    '/api/employees', '/api/departments', '/api/shifts',
    '/api/positions', '/api/job-grades',
  ];
  const rows = WRITE_ENDPOINT_REGISTRY.filter((row) =>
    prefixes.some((prefix) => row.pathPattern.startsWith(prefix)));
  // D-050 给班次复制新建并停用旧的加了第 23 个写端点；pending 在后续批次已清零。
  expect(rows.length, '人事模块登记行数').toBe(23);
  expect(rows.every((row) => row.status === 'wired'), '本批 23 行都接上了').toBe(true);
  expect(PINNED_PENDING_COUNT).toBe(0);
  // 人事批不保证排在最后一张批次表（#482 之后审批指派另成一张表），按「有一张批次表的行数是 23」核对，
  // 不再依赖批次表的先后。
  expect(WIRED_BATCH_ROW_COUNTS).toContain(23);
});

// ---- 员工 5 条 ----

test('POST /employees → create / employees', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = (await allLogs(connection)).length;
  const response = await admin.fetch('/employees', write({
    name: `员工${marker()}`, hiredOn: '2026-01-06',
  }));
  const body = await expectStatus(response, 201, '入职');
  const userId = String(dataOf(body).userId ?? '');
  const rows = await expectAdded(connection, before, [
    { action: 'create', docType: 'employees', docId: userId },
    { action: 'create', docType: 'users', docId: userId, reason: '员工入职联动创建' },
  ]);
  expect(rows.every((row) => row.requestId === rows[0]!.requestId), '两行共用同一 requestId').toBe(true);
  expect(
    JSON.parse(String(rows.find((row) => row.docType === 'users')!.changeSummary)),
    '账号行的变更明细为空',
  ).toEqual(null);
}, TIMEOUT);

test('入职联动账号另记一行：users/create、明细空、同操作人与 requestId', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const idem = `R079HR-HIRE-${marker()}`;
  const before = (await allLogs(connection)).length;
  const body = await expectStatus(
    await admin.fetch('/employees', writeKey({
      name: `员工${marker()}`, email: `r079hr${marker()}@example.test`,
      password: 'R079-hr-test-123!', hiredOn: '2026-01-09',
    }, idem)),
    201,
    '入职',
  );
  const userId = String(dataOf(body).userId ?? '');
  const rows = await expectAdded(connection, before, [
    { action: 'create', docType: 'employees', docId: userId },
    { action: 'create', docType: 'users', docId: userId, reason: '员工入职联动创建' },
  ]);
  const account = rows.find((row) => row.docType === 'users')!;
  expect(account.actorId).toBe(admin.user.id);
  expect(account.actorName).toBe(String(admin.user.name ?? admin.user.id));
  expect(account.requestId).toBe(idem);
  expect(rows.find((row) => row.docType === 'employees')!.requestId).toBe(idem);
  expect(JSON.parse(String(account.changeSummary)), '账号行不记姓名 / 邮箱 / 口令').toBe(null);
}, TIMEOUT);

test('PATCH /employees/:userId → update / employees', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const position = await makePosition(admin);
  const employee = await hire(admin);
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/employees/${employee.userId}`, write({ positionId: position }, 'PATCH')),
    200,
    '调岗',
  );
  await expectOneMore(connection, before, {
    action: 'update', docType: 'employees', docId: employee.userId,
  });
}, TIMEOUT);

test('POST /employees/:userId/leave → leave / employees', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const employee = await hire(admin);
  const note = `R079HR_LEAVE_${marker()}`;
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/employees/${employee.userId}/leave`, write({ leftOn: '2026-03-01', note })),
    201,
    '离职',
  );
  await expectOneMore(connection, before, {
    action: 'leave', docType: 'employees', docId: employee.userId, reason: note,
  });
}, TIMEOUT);

test('POST /employees/:userId/rehire → rehire / employees', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const employee = await hire(admin);
  await expectStatus(
    await admin.fetch(`/employees/${employee.userId}/leave`, write({ leftOn: '2026-03-01' })),
    201,
    '先离职',
  );
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/employees/${employee.userId}/rehire`, write({ hiredOn: '2026-04-01' })),
    201,
    '返聘',
  );
  await expectAdded(connection, before, [
    { action: 'rehire', docType: 'employees', docId: employee.userId },
    { action: 'enable', docType: 'users', docId: employee.userId, reason: '员工返聘联动启用账号' },
  ]);
}, TIMEOUT);

test('POST /employees/link → link / employees', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const userId = await makeUser(admin, 'Link');
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch('/employees/link', write({ userId, hiredOn: '2026-01-05' })),
    201,
    '补档',
  );
  await expectOneMore(connection, before, {
    action: 'link', docType: 'employees', docId: userId,
  });
}, TIMEOUT);

// ---- 部门 9 条 ----

test('POST /departments → create / departments', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const before = (await allLogs(connection)).length;
  const code = unique('HRD');
  const body = await expectStatus(
    await admin.fetch('/departments', write({ title: `部门${code}`, code, kind: 'department' })),
    201,
    '建部门',
  );
  await expectOneMore(connection, before, {
    action: 'create', docType: 'departments', docId: String(dataOf(body).id ?? ''),
  });
}, TIMEOUT);

test('PATCH /departments/:id → update / departments', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await makeDept(admin);
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/departments/${id}`, write({ title: `改名${marker()}` }, 'PATCH')),
    200,
    '改部门',
  );
  await expectOneMore(connection, before, {
    action: 'update', docType: 'departments', docId: id,
  });
}, TIMEOUT);

test('POST /departments/:id/activate → activate / departments', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await makeDept(admin);
  await expectStatus(
    await admin.fetch(`/departments/${id}/deactivate`, write({})), 200, '先停用',
  );
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/departments/${id}/activate`, write({})), 200, '启用',
  );
  await expectOneMore(connection, before, {
    action: 'activate', docType: 'departments', docId: id,
  });
}, TIMEOUT);

test('POST /departments/:id/deactivate → deactivate / departments', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await makeDept(admin);
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/departments/${id}/deactivate`, write({})), 200, '停用',
  );
  await expectOneMore(connection, before, {
    action: 'deactivate', docType: 'departments', docId: id,
  });
}, TIMEOUT);

test('POST /departments/:id/members → addMembers / departments', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await makeDept(admin);
  const userId = await makeUser(admin, 'Member');
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/departments/${id}/members`, write({ userIds: [userId] })), 200, '加成员',
  );
  await expectOneMore(connection, before, {
    action: 'addMembers', docType: 'departments', docId: id,
  });
}, TIMEOUT);

test('POST /departments/:id/members/:userId/primary → setPrimary / departments', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await makeDept(admin);
  const userId = await makeUser(admin, 'Primary');
  await expectStatus(
    await admin.fetch(`/departments/${id}/members`, write({ userIds: [userId] })), 200, '加成员',
  );
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/departments/${id}/members/${userId}/primary`, write({})), 200, '设主部门',
  );
  await expectOneMore(connection, before, {
    action: 'setPrimary', docType: 'departments', docId: id,
  });
}, TIMEOUT);

test('POST /departments/:id/merge → merge / departments', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const source = await makeDept(admin);
  const target = await makeDept(admin);
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/departments/${source}/merge`, write({ targetId: target })), 200, '合并部门',
  );
  await expectOneMore(connection, before, {
    action: 'merge', docType: 'departments', docId: source,
  });
}, TIMEOUT);

test('POST /departments/members/transfer → transferMembers / departments', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const from = await makeDept(admin);
  const to = await makeDept(admin);
  const userId = await makeUser(admin, 'Transfer');
  await expectStatus(
    await admin.fetch(`/departments/${from}/members`, write({ userIds: [userId] })), 200, '加成员',
  );
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch('/departments/members/transfer', write({
      userIds: [userId], fromDepartmentId: from, toDepartmentId: to,
    })),
    200,
    '调动',
  );
  await expectOneMore(connection, before, {
    action: 'transferMembers', docType: 'departments', docId: from,
  });
}, TIMEOUT);

test('DELETE /departments/:id/members/:userId → removeMember / departments', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await makeDept(admin);
  const userId = await makeUser(admin, 'Remove');
  await expectStatus(
    await admin.fetch(`/departments/${id}/members`, write({ userIds: [userId] })), 200, '加成员',
  );
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/departments/${id}/members/${userId}`, del(`r079-hr-${marker()}`)), 200, '移出',
  );
  await expectOneMore(connection, before, {
    action: 'removeMember', docType: 'departments', docId: id,
  });
}, TIMEOUT);

// ---- 班次 4 条 ----

test('POST /shifts → create / shifts', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = unique('HRS');
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch('/shifts', write({
      id, title: `班次${id}`, startMinute: 540, endMinute: 1080,
    })),
    201,
    '建班次',
  );
  await expectOneMore(connection, before, { action: 'create', docType: 'shifts', docId: id });
}, TIMEOUT);

test('PATCH /shifts/:id → update / shifts', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = unique('HRS');
  await expectStatus(
    await admin.fetch('/shifts', write({
      id, title: `班次${id}`, startMinute: 540, endMinute: 1080,
    })),
    201,
    '建班次',
  );
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/shifts/${id}`, write({ title: `改名${marker()}` }, 'PATCH')), 200, '改班次',
  );
  await expectOneMore(connection, before, { action: 'update', docType: 'shifts', docId: id });
}, TIMEOUT);

test('POST /shifts/:id/activate → activate / shifts', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = unique('HRS');
  await expectStatus(
    await admin.fetch('/shifts', write({
      id, title: `班次${id}`, startMinute: 540, endMinute: 1080,
    })),
    201,
    '建班次',
  );
  await expectStatus(
    await admin.fetch(`/shifts/${id}/deactivate`, write({})), 200, '先停用',
  );
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/shifts/${id}/activate`, write({})), 200, '启用',
  );
  await expectOneMore(connection, before, { action: 'activate', docType: 'shifts', docId: id });
}, TIMEOUT);

test('POST /shifts/:id/deactivate → deactivate / shifts', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = unique('HRS');
  await expectStatus(
    await admin.fetch('/shifts', write({
      id, title: `班次${id}`, startMinute: 540, endMinute: 1080,
    })),
    201,
    '建班次',
  );
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/shifts/${id}/deactivate`, write({})), 200, '停用',
  );
  await expectOneMore(connection, before, {
    action: 'deactivate', docType: 'shifts', docId: id,
  });
}, TIMEOUT);

// ---- 岗位 2 条 ----

test('POST /positions → create / positions', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = unique('HRP');
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch('/positions', write({ id, title: `岗位${id}` })), 201, '建岗位',
  );
  await expectOneMore(connection, before, {
    action: 'create', docType: 'positions', docId: id,
  });
}, TIMEOUT);

test('PATCH /positions/:id → update / positions', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await makePosition(admin);
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/positions/${id}`, write({ title: `改名${marker()}` }, 'PATCH')), 200, '改岗位',
  );
  await expectOneMore(connection, before, {
    action: 'update', docType: 'positions', docId: id,
  });
}, TIMEOUT);

// ---- 职级 2 条 ----

test('POST /job-grades → create / jobGrades', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = unique('HRG');
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch('/job-grades', write({ id, title: `职级${id}` })), 201, '建职级',
  );
  await expectOneMore(connection, before, {
    action: 'create', docType: 'jobGrades', docId: id,
  });
}, TIMEOUT);

test('PATCH /job-grades/:id → update / jobGrades', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await makeGrade(admin);
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch(`/job-grades/${id}`, write({ rank: 9 }, 'PATCH')), 200, '改职级',
  );
  await expectOneMore(connection, before, {
    action: 'update', docType: 'jobGrades', docId: id,
  });
}, TIMEOUT);

// ---- requestId 口径 ----

test('requestId：Idempotency-Key 优先，没有则取 x-request-id', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const idem = `R079HR-IDEM-${marker()}`;
  const shiftId = unique('HRS');
  const before = (await allLogs(connection)).length;
  await expectStatus(
    await admin.fetch('/shifts', writeKey({
      id: shiftId, title: `班次${marker()}`, startMinute: 540, endMinute: 1080,
    }, idem)),
    201,
    '带幂等键建班次',
  );
  let row = await expectOneMore(connection, before, {
    action: 'create', docType: 'shifts', docId: shiftId,
  });
  expect(row.requestId).toBe(idem);

  const xid = `R079HR-XREQ-${marker()}`;
  const before2 = (await allLogs(connection)).length;
  const created = await expectStatus(
    await admin.fetch('/positions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost',
        'x-request-id': xid,
      },
      body: JSON.stringify({ id: unique('HRP'), title: `岗位${marker()}` }),
    }),
    201,
    '只带 x-request-id 建岗位',
  );
  row = await expectOneMore(connection, before2, {
    action: 'create', docType: 'positions',
    docId: String(dataOf(created).id ?? ''),
  });
  expect(row.requestId).toBe(xid);
}, TIMEOUT);

// ---- 敏感字段与操作人形状 ----

test('敏感字段：真端点建员工再改，库里不存值，读端点只回 { field, changed: true }', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const secret = marker();
  const mail = `HRSECRET${secret}@example.test`;
  const password = `HRSECRET_PW_${secret}`;
  const name = `HRSECRET_NAME_${secret}`;
  const hired = await expectStatus(
    await admin.fetch('/employees', write({
      name, email: mail, password, hiredOn: '2026-01-07',
    })),
    201,
    '带联系方式与口令入职',
  );
  const firstId = String(dataOf(hired).userId ?? '');
  expect(firstId).not.toBe('');

  const manager = await hire(admin);
  await expectStatus(
    await admin.fetch(`/employees/${firstId}`, write({ reportsToUserId: manager.userId }, 'PATCH')),
    200,
    '改上级',
  );

  // 库里全文搜不到这些值：助手只记「改过」，不存值、不存 hash、不存片段。
  // 被写对象的 userId 是 docId（业务标识），本来就该存；它只作为 changeSummary 里的
  // reportsToUserId 字段受「只记改过」约束，下面单独断言。
  const dump = JSON.stringify(await allLogs(connection));
  for (const value of [mail, password, name]) {
    expect(dump, `operation_logs 不该出现 ${value}`).not.toContain(value);
  }

  const queried = await expectStatus(
    await admin.fetch(`/operation-logs/query?docType=employees&action=create`, {
      method: 'GET',
    }),
    200,
    '全局查询',
  );
  const items = (queried.items ?? []) as Row[];
  const mine = items.find((entry) => entry.docId === firstId);
  expect(mine, '查到这次入职的记录').toBeDefined();
  expect(Object.keys(mine!.actor as object).sort(), 'actor 只有标识与姓名两个键').toEqual([
    'actorId', 'actorName',
  ]);
  expect(Object.keys(mine as object).sort()).toEqual([
    'action', 'actor', 'at', 'changeSummary', 'docId', 'docNo', 'docType', 'id', 'reason', 'requestId',
  ]);
  const summary = mine!.changeSummary as { changed: Row[] };
  for (const field of ['name', 'email', 'password', 'employeeNo']) {
    expect(
      summary.changed.find((entry) => entry.field === field),
      `${field} 只读到「改过」`,
    ).toEqual({ field, changed: true });
  }

  const patched = await expectStatus(
    await admin.fetch(`/operation-logs/query?docType=employees&action=update`, {
      method: 'GET',
    }),
    200,
    '查调岗记录',
  );
  const patchItems = (patched.items ?? []) as Row[];
  const patchRow = patchItems.find((entry) => entry.docId === firstId)!;
  const patchSummary = patchRow.changeSummary as { changed: Row[] };
  expect(
    patchSummary.changed.find((entry) => entry.field === 'reportsToUserId'),
    '人员标识只读到「改过」',
  ).toEqual({ field: 'reportsToUserId', changed: true });
}, TIMEOUT);

// ---- 失败回滚 ----

test('失败回滚：业务写入失败不留行；同一事务在日志之后回滚也不留行', async ({ testApp, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const position = await makePosition(admin);

  // 建账号失败（用户名重复）：业务写入没发生，一行日志都不留。
  const username = `dup${marker()}`;
  await expectStatus(
    await admin.fetch('/users', write({
      name: username, username, email: `${username}@example.test`, password: 'R079-hr-test-123!',
    })),
    201,
    '先建用户',
  );
  // 兜底批已把 POST /users 接上，所以基线要在建用户之后取。
  const before = (await allLogs(connection)).length;
  const conflict = await admin.fetch('/employees', write({
    name: username, username, hiredOn: '2026-01-08',
  }));
  expect(conflict.status, `用户名重复应失败：${await conflict.clone().text()}`).toBe(409);
  expect((await allLogs(connection)).length, '业务失败一行都不留').toBe(before);

  // 更严的一条：日志已写进事务，随后事务回滚，日志必须一起消失。
  const app: Application = (testApp as unknown as { application: Application }).application;
  const database: DatabaseManager = app.container.resolve(databaseManagerToken);
  const mutations: DatabaseEmployeeMutations = app.container.resolve(employeeMutationsToken);
  const rollbackRequest = `R079HR-ROLLBACK-${marker()}`;
  await expect(
    database.transaction(async (tx) => {
      await mutations.updatePosition(position, { title: `回滚${marker()}` }, tx, {
        id: String(admin.user.id),
        name: String(admin.user.name ?? admin.user.id),
        requestId: rollbackRequest,
      });
      throw new Error('forced rollback after operation log');
    }),
  ).rejects.toThrow('forced rollback after operation log');
  expect((await allLogs(connection)).length, '事务回滚后日志一起消失').toBe(before);
  expect(
    (await allLogs(connection)).some((entry) => entry.requestId === rollbackRequest),
    '回滚的请求标识不该留在库里',
  ).toBe(false);
}, TIMEOUT);
