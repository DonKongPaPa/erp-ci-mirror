import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { userManagementServiceToken } from '@nocobase/app-plugin-users/server';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * 2026-12-13 加片（R-011 的落地：登录可选）。
 *
 * 建员工时标「不登录」= 档案在职 + 账号停用。验收第 1、2、3、5、7 条；
 * 第 4 条（同成同败）加在 `employees-concurrency.test.ts` 的既有用例旁边。
 * 员工能把人放进单据：`/person-options` 照旧列在职员工，内部领用的领用人校验只看档案在职。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R011-nologin-123!';
const json = (body: unknown, method = 'POST') => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});

interface Row {
  [key: string]: unknown;
}

const unique = (prefix: string): string =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10)}`;

const expectJson = async (response: Response, status: number): Promise<unknown> => {
  const text = await response.text();
  if (response.status !== status) {
    throw new Error(`expected ${status}, got ${response.status}: ${text}`);
  }
  return JSON.parse(text) as unknown;
};

const dataOf = async (response: Response, status: number): Promise<Row> =>
  ((await expectJson(response, status)) as { data: Row }).data;

const itemsOf = async (response: Response, status: number): Promise<Row[]> =>
  ((await expectJson(response, status)) as { items?: Row[] }).items ?? [];

const hire = async (
  session: TestSession,
  input: Record<string, unknown> = {},
): Promise<Row> => {
  const name = unique('NoLogin');
  return await dataOf(
    await session.fetch('/employees', json({
      name,
      username: name,
      hiredOn: '2026-01-05',
      ...input,
    })),
    201,
  );
};

const department = async (admin: TestSession): Promise<Row> => {
  const tag = unique('D');
  return await dataOf(
    await admin.fetch('/departments', json({ title: tag, code: tag, kind: 'company' })),
    201,
  );
};

const userOf = async (
  app: Parameters<Parameters<typeof test>[0]>['app'],
  userId: string,
): Promise<{ readonly disabledAt: Date | null }> =>
  await app.container.resolve(userManagementServiceToken).get(userId) as never;

const membershipsOf = async (
  connection: DatabaseConnection,
  userId: string,
): Promise<Row[]> =>
  await connection.repository<Row>('departmentMembers').findMany({ filter: { userId } });

const makeUser = async (
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  roles: readonly string[] = [],
): Promise<{ id: string; session: TestSession }> => {
  const username = unique('r011nlu');
  const created = await dataOf(
    await admin.fetch('/users', json({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [...roles] },
    })),
    201,
  );
  return {
    id: String(created.id),
    session: await signIn(testApp, { username, password: PASSWORD }),
  };
};

const grant = async (
  app: Parameters<Parameters<typeof test>[0]>['app'],
  userId: string,
  grants: readonly Record<string, unknown>[],
): Promise<void> => {
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const key = unique('r011nlset');
  await sets.create({ key, grants: grants as never });
  await sets.assign({ subject: { type: 'user', id: userId }, permissionSet: key });
};

const employeeGrant = (actions: readonly string[]) => ({
  resource: { type: 'composite', id: 'employees' },
  actions: actions.map((action) => ({
    action,
    policy: {
      type: 'composite',
      scopes: {
        employees: 'allRecords',
        employeeChanges: 'allRecords',
        positions: 'allRecords',
        jobGrades: 'allRecords',
      },
    },
  })),
});

const userGrant = (actions: readonly string[]) => ({
  resource: { type: 'user', id: '*' },
  actions: actions.map((action) => ({ action })),
});

test('R-011 加片验收1: 不登录的员工在职、在主部门里、登录被拒且详情回 loginEnabled=false', async ({
  testApp,
  app,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const dept = await department(admin);
  const profile = await hire(admin, {
    name: unique('Hidden'),
    loginEnabled: false,
    password: PASSWORD,
    primaryDepartmentId: dept.id,
  });
  const userId = String(profile.userId);

  expect(profile.status).toBe('active');
  expect(profile.loginEnabled).toBe(false);
  expect(profile.primaryDepartmentName).toBe(String(dept.title));
  const memberships = await membershipsOf(connection, userId);
  expect(memberships).toHaveLength(1);
  expect(memberships[0]?.departmentId).toBe(String(dept.id));
  expect(memberships[0]?.isPrimary).toBe(true);
  expect((await userOf(app, userId)).disabledAt).not.toBeNull();

  // 入职时给的口令也登不进来：账号已停用，框架回 ACCOUNT_DISABLED。
  await expect(
    signIn(testApp, { username: String(profile.username), password: PASSWORD }),
  ).rejects.toThrow(/ACCOUNT_DISABLED/);

  const detail = await dataOf(await admin.fetch(`/employees/${userId}`), 200);
  expect(detail.loginEnabled).toBe(false);
});

test('R-011 加片验收2: 不登录的员工能被选进单据（人员选项与领用人校验）', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const dept = await department(admin);
  const name = unique('Taker');
  const profile = await hire(admin, {
    name,
    loginEnabled: false,
    primaryDepartmentId: dept.id,
  });
  const userId = String(profile.userId);

  const options = await itemsOf(
    await admin.fetch(`/person-options?q=${encodeURIComponent(name)}`),
    200,
  );
  expect(options.some((row) => row.userId === userId)).toBe(true);

  const warehouse = (await expectJson(
    await admin.fetch('/warehouses', json({ code: unique('WH').toUpperCase(), name: '测试仓' })),
    201,
  )) as Row;
  const itemId = await createItem(connection);
  const doc = (await expectJson(
    await admin.fetch('/stock-docs', json({
      docType: 'out',
      reason: 'internal_use',
      takerDepartmentId: dept.id,
      takerUserId: userId,
      docDate: '2026-12-13',
      lines: [{ itemId, warehouseId: String(warehouse.id), qty: 1 }],
    })),
    201,
  )) as Row;
  expect((doc.taker as Row).userId).toBe(userId);
});

test('R-011 加片验收3: 不带 loginEnabled 时字段与现在逐字段相同，账号照常可登录', async ({
  testApp,
  app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const name = unique('DefaultLogin');
  const profile = await hire(admin, { name, username: name.toLowerCase(), password: PASSWORD });
  const userId = String(profile.userId);

  // 列表的九列 + userId + loginEnabled；详情再多兼职部门、上级姓名、离职日期。
  expect(Object.keys(profile).sort()).toEqual([
    'employeeNo', 'gradeName', 'hiredOn', 'loginEnabled', 'name',
    'positionName', 'primaryDepartmentName', 'reportsToName',
    'secondaryDepartmentNames', 'status', 'userId', 'username', 'leftOn',
  ].sort());
  expect(profile).toMatchObject({
    name,
    username: name.toLowerCase(),
    primaryDepartmentName: null,
    positionName: null,
    gradeName: null,
    status: 'active',
    hiredOn: '2026-01-05',
    secondaryDepartmentNames: [],
    reportsToName: null,
    leftOn: null,
    loginEnabled: true,
  });
  expect((await userOf(app, userId)).disabledAt).toBeNull();
  const session = await signIn(testApp, {
    username: String(profile.username),
    password: PASSWORD,
  });
  expect(session.cookie).toBeTruthy();
});

test('R-011 加片验收5: 能建员工的人才能定这个开关，不新增授权动作', async ({
  testApp,
  app,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  // 只有查看员工：既不能建人，也就不能定这个开关；三张表一行都不多。
  const viewer = await makeUser(admin, testApp);
  await grant(app, viewer.id, [employeeGrant(['view'])]);
  const before = {
    users: await connection.repository<Row>('user').count(),
    profiles: await connection.repository<Row>('employees').count(),
    changes: await connection.repository<Row>('employeeChanges').count(),
  };
  const denied = await viewer.session.fetch('/employees', json({
    name: unique('Denied'),
    hiredOn: '2026-01-05',
    loginEnabled: false,
  }));
  expect(denied.status).toBe(403);
  expect(await connection.repository<Row>('user').count()).toBe(before.users);
  expect(await connection.repository<Row>('employees').count()).toBe(before.profiles);
  expect(await connection.repository<Row>('employeeChanges').count()).toBe(before.changes);

  // 有管理员工、有建账号与分配角色，但没有用户的「停用账号」：照旧能建不登录的员工。
  // 开关沿用入职的授权，不新增动作，也不额外要求 disable。
  const operator = await makeUser(admin, testApp);
  await grant(app, operator.id, [
    employeeGrant(['view', 'manage']),
    userGrant(['create', 'assign-role']),
  ]);
  const created = await dataOf(
    await operator.session.fetch('/employees', json({
      name: unique('OperatorHire'),
      hiredOn: '2026-01-05',
      loginEnabled: false,
    })),
    201,
  );
  expect(created.loginEnabled).toBe(false);
});

test('R-011 加片验收7: 不登录的员工照常办离职，账号仍是停用', async ({
  testApp,
  app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const profile = await hire(admin, { loginEnabled: false, password: PASSWORD });
  const userId = String(profile.userId);

  const left = await dataOf(
    await admin.fetch(`/employees/${userId}/leave`, json({ leftOn: '2026-03-01' })),
    201,
  );
  expect(left.status).toBe('left');
  expect(left.loginEnabled).toBe(false);
  expect((await userOf(app, userId)).disabledAt).not.toBeNull();
});

test('R-011 加片验收7: 复聘不登录的员工会让他变成可登录，原口令可以登录', async ({
  testApp,
  app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const profile = await hire(admin, { loginEnabled: false, password: PASSWORD });
  const userId = String(profile.userId);
  await admin.fetch(`/employees/${userId}/leave`, json({ leftOn: '2026-03-01' }));

  const rehired = await dataOf(
    await admin.fetch(`/employees/${userId}/rehire`, json({ hiredOn: '2026-04-01' })),
    201,
  );
  expect(rehired.status).toBe('active');
  expect(rehired.loginEnabled).toBe(true);
  expect((await userOf(app, userId)).disabledAt).toBeNull();
  const session = await signIn(testApp, {
    username: String(profile.username),
    password: PASSWORD,
  });
  expect(session.cookie).toBeTruthy();
});

test('R-011 加片: 员工列表按姓名片段、用户名、工号搜得到不登录的人，邮箱不参与', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const tag = randomUUID().replaceAll('-', '').slice(0, 10);
  const name = `SearchTarget${tag}`;
  const username = `searchuser${tag}`;
  const mailTag = `mailonly${tag}`;
  const profile = await hire(admin, {
    name,
    username,
    email: `${mailTag}@example.test`,
    loginEnabled: false,
  });
  const userId = String(profile.userId);

  const search = async (q: string): Promise<Row[]> =>
    ((await expectJson(
      await admin.fetch(`/employees?q=${encodeURIComponent(q)}`),
      200,
    )) as { data: Row[] }).data;

  // 不登录的人账号停用，但列表搜索不能排除他：按姓名片段与用户名各搜一次，都恰好是他。
  for (const q of [name.slice(0, 10), username.slice(0, 10)]) {
    const rows = await search(q);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.userId).toBe(userId);
  }
  const byNumber = await search(String(profile.employeeNo));
  expect(byNumber).toHaveLength(1);
  expect(byNumber[0]?.userId).toBe(userId);

  // 邮箱不参与匹配（R-028）：拿只出现在邮箱里的片段搜，回空。
  expect(await search(mailTag)).toEqual([]);
});

