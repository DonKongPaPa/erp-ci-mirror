// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';
import AuthzUpgradeR072, {
  upgradeR072,
  type R072UpgradeServices,
} from '../../cli/authz/upgrade-r072.js';
import { bizDictReaderToken } from '../../server/providers/biz-dict.js';
import { employeeServiceToken } from '../../server/providers/employee-service.js';
import { resolveTicketScope } from '../../server/ticket-scope.js';

/**
 * R-072 授权与暴露面（真 Postgres）：采购能读字典与两个选项端点、不能写；staff 全拒；
 * 无授权者带着业务上非法的请求体也先得 403。人员选项每行只有四列 —— q 不按邮箱匹配，
 * 响应里没有邮箱、手机号、工号、用户名，离职员工不在结果里。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const PASSWORD = 'R072-authz-123!';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10)}`;
const write = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET' });

interface Row {
  [key: string]: unknown;
}
const jsonOf = async (response: Response): Promise<Row & { error?: { reason: string } }> =>
  (await response.json()) as Row & { error?: { reason: string } };

type TestApp = Parameters<typeof signIn>[0];

async function makeUser(
  admin: TestSession,
  testApp: TestApp,
  prefix: string,
  roles: readonly string[],
  email?: string,
): Promise<{ session: TestSession; userId: string; username: string }> {
  const username = unique(prefix);
  const created = await admin.fetch('/users', write({
    name: username,
    username,
    email: email ?? `${username.toLowerCase()}@example.test`,
    password: PASSWORD,
    roleScopes: { app: [...roles] },
  }));
  expect(created.status, `建用户失败：${await created.clone().text()}`).toBe(201);
  const userId = String(((await jsonOf(created)).data as Row).id);
  return {
    userId,
    username,
    session: await signIn(testApp, { username, password: PASSWORD }),
  };
}

async function linkEmployee(admin: TestSession, userId: string): Promise<void> {
  const response = await admin.fetch(
    '/employees/link',
    write({ userId, hiredOn: '2026-01-01' }),
  );
  expect(response.status, `补档案失败：${await response.clone().text()}`).toBe(201);
}

test('采购：字典与选项端点可读，写字典被拒且先授权后读内容', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = (await makeUser(admin, testApp, 'r072buyer', ['purchase'])).session;

  for (const path of [
    '/biz-dict/types',
    '/biz-dict/entries?dictType=settlement',
    `/person-options?q=${encodeURIComponent('zzz-no-such-name')}`,
    '/department-options',
  ]) {
    const response = await buyer.fetch(path, get());
    expect(response.status, `${path} 应可读`).toBe(200);
  }

  // 请求体在业务上非法（给 settlement 填 rate），但授权在前：403 而不是 422。
  const invalidCreate = await buyer.fetch(
    '/biz-dict/entries',
    write({ dictType: 'settlement', code: unique('ST'), name: '无权建', rate: 13 }),
  );
  expect(invalidCreate.status).toBe(403);
  expect((await jsonOf(invalidCreate)).error?.reason).not.toBe('DICT_FIELD_NOT_APPLICABLE');

  const validCreate = await buyer.fetch(
    '/biz-dict/entries',
    write({ dictType: 'settlement', code: unique('ST'), name: '无权建' }),
  );
  expect(validCreate.status).toBe(403);
  const validPatch = await buyer.fetch(
    '/biz-dict/entries/no-such-id',
    write({ name: '无权改' }, 'PATCH'),
  );
  expect(validPatch.status).toBe(403);
});

test('staff：字典与两个选项端点一律 403，连非法请求也先被授权挡住', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = (await makeUser(admin, testApp, 'r072staff', ['staff'])).session;

  for (const response of [
    await staff.fetch('/biz-dict/types', get()),
    await staff.fetch('/biz-dict/entries?dictType=settlement', get()),
    await staff.fetch('/biz-dict/entries?dictType=bogus', get()),
    await staff.fetch('/person-options', get()),
    await staff.fetch('/department-options', get()),
    await staff.fetch(
      '/biz-dict/entries',
      write({ dictType: 'settlement', code: unique('ST'), name: '无权建', rate: 13 }),
    ),
  ]) {
    expect(response.status, 'staff 这一片不该有任何授权').toBe(403);
    expect((await jsonOf(response)).error?.reason).not.toBe('DICT_TYPE_INVALID');
  }
});

test('先授权后读内容：无授权的请求连取数服务都不调用', async ({ app, testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = (await makeUser(admin, testApp, 'r072probe', ['staff'])).session;
  const people = app.container.resolve(employeeServiceToken);
  const dictionary = app.container.resolve(bizDictReaderToken);
  const personSpy = vi.spyOn(people, 'activePersonOptions');
  const createSpy = vi.spyOn(dictionary, 'create');
  try {
    expect((await staff.fetch('/person-options', get())).status).toBe(403);
    const created = await staff.fetch(
      '/biz-dict/entries',
      write({ dictType: 'settlement', code: unique('ST'), name: '无权建' }),
    );
    expect(created.status).toBe(403);
    // 只看 403 不够：把授权挪到取数之后，这两个服务就会被调用。
    expect(personSpy, '无授权时不应读人员').not.toHaveBeenCalled();
    expect(createSpy, '无授权时不应写字典').not.toHaveBeenCalled();
  } finally {
    personSpy.mockRestore();
    createSpy.mockRestore();
  }
});

test('人员选项：只有四列，q 不按邮箱匹配，离职员工不在结果里', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = (await makeUser(admin, testApp, 'r072picker', ['purchase'])).session;

  // 只在邮箱里出现的字，姓名与用户名都不含它。
  const mailOnly = `mailonly${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  const visible = await makeUser(
    admin, testApp, 'r072visible', ['purchase'], `${mailOnly}@example.test`,
  );
  await linkEmployee(admin, visible.userId);
  const gone = await makeUser(admin, testApp, 'r072gone', ['purchase']);
  await linkEmployee(admin, gone.userId);
  const left = await admin.fetch(
    `/employees/${gone.userId}/leave`,
    write({ leftOn: '2026-11-01' }),
  );
  expect([200, 201], `离职失败：${await left.clone().text()}`).toContain(left.status);

  const found = await buyer.fetch(
    `/person-options?q=${encodeURIComponent(visible.username)}`,
    get(),
  );
  expect(found.status).toBe(200);
  const body = await jsonOf(found);
  const rows = (body.items ?? []) as Row[];
  expect(rows).toHaveLength(1);
  const row = rows[0]!;
  expect(row.userId).toBe(visible.userId);
  expect(Object.keys(row).sort()).toEqual([
    'departmentId', 'departmentName', 'name', 'userId',
  ]);
  const text = JSON.stringify(body);
  expect(text.includes(mailOnly)).toBe(false);
  expect(text.includes('@')).toBe(false);

  // 验收1：按姓名的片段匹配，不是只认全名；离职员工即使前缀相同也不回。
  const byFragment = await buyer.fetch(
    `/person-options?q=${encodeURIComponent(visible.username.slice(0, 8))}`,
    get(),
  );
  expect(byFragment.status).toBe(200);
  const fragmentIds = ((await jsonOf(byFragment)).items as Row[]).map((item) =>
    String(item.userId),
  );
  expect(fragmentIds).toContain(visible.userId);
  expect(fragmentIds).not.toContain(gone.userId);

  const byEmail = await buyer.fetch(
    `/person-options?q=${encodeURIComponent(mailOnly)}`,
    get(),
  );
  expect(byEmail.status).toBe(200);
  expect(((await jsonOf(byEmail)).items ?? [])).toHaveLength(0);

  const byLeftName = await buyer.fetch(
    `/person-options?q=${encodeURIComponent(gone.username)}`,
    get(),
  );
  expect(byLeftName.status).toBe(200);
  expect(((await jsonOf(byLeftName)).items ?? [])).toHaveLength(0);

  // 没有授权字段这一层：过宽的分页也不允许。
  const tooBig = await buyer.fetch('/person-options?q=a&pageSize=21', get());
  expect(tooBig.status).toBe(400);
});

async function createDepartment(
  admin: TestSession,
  title: string,
  parentId?: string,
): Promise<string> {
  const response = await admin.fetch(
    '/departments',
    write({ title, code: unique('D'), kind: 'department', ...(parentId === undefined ? {} : { parentId }) }),
  );
  expect(response.status, `建部门失败：${await response.clone().text()}`).toBe(201);
  return String(((await jsonOf(response)).data as Row).id);
}

async function addMembers(
  admin: TestSession,
  departmentId: string,
  userIds: readonly string[],
): Promise<void> {
  const response = await admin.fetch(
    `/departments/${departmentId}/members`,
    write({ userIds }),
  );
  expect(response.status, `加成员失败：${await response.clone().text()}`).toBe(200);
}

/** 给用户单独指一个范围的权限集（不落在业务角色上，避免种子里的「全部」并进来）。 */
async function grantOptionsScope(
  app: { container: { resolve(token: typeof authorizationToken): AppAuthorization } },
  userId: string,
  scopeKey: string,
): Promise<void> {
  const authz = app.container.resolve(authorizationToken);
  const key = `r028-${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  await authz.permissionSets.create({
    key,
    grants: [
      {
        resource: { type: 'composite', id: 'bizOptions' },
        actions: [
          {
            action: 'view',
            policy: { type: 'composite', scopes: { departmentMembers: scopeKey } },
          },
        ],
      },
    ],
  });
  await authz.permissionSets.assign({
    subject: { type: 'user', id: userId },
    permissionSet: key,
  });
}

test('验收1：q 缺失、空串、只有空白都是 400 PERSON_OPTIONS_Q_REQUIRED', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = (await makeUser(admin, testApp, 'r028q', ['purchase'])).session;
  for (const query of [
    'page=1&pageSize=20',
    'q=&page=1&pageSize=20',
    'q=%20%20&page=1&pageSize=20',
  ]) {
    const response = await buyer.fetch(`/person-options?${query}`, get());
    expect(response.status, `${query} 应当 400`).toBe(400);
    expect((await jsonOf(response)).error?.reason).toBe('PERSON_OPTIONS_Q_REQUIRED');
  }
});

/** 建三个部门（A、A 的子部门、B）与四个员工；返回各自 id，供范围测试用。 */
async function scopeFixture(admin: TestSession, testApp: TestApp) {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 8);
  const deptA = await createDepartment(admin, `A-${suffix}`);
  const deptChild = await createDepartment(admin, `A-child-${suffix}`, deptA);
  const deptB = await createDepartment(admin, `B-${suffix}`);
  const memberA = await makeUser(admin, testApp, `na${suffix}`, ['staff']);
  const memberChild = await makeUser(admin, testApp, `nc${suffix}`, ['staff']);
  const memberB = await makeUser(admin, testApp, `nb${suffix}`, ['staff']);
  await linkEmployee(admin, memberA.userId);
  await linkEmployee(admin, memberChild.userId);
  await linkEmployee(admin, memberB.userId);
  await addMembers(admin, deptA, [memberA.userId]);
  await addMembers(admin, deptChild, [memberChild.userId]);
  await addMembers(admin, deptB, [memberB.userId]);
  return { suffix, deptA, deptChild, deptB, memberA, memberChild, memberB };
}

test('验收3/3a：本部门范围真的放行，只回本部门成员；判定里成员表读不是 false', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await scopeFixture(admin, testApp);
  const viewer = await makeUser(admin, testApp, `va${f.suffix}`, ['staff']);
  await addMembers(admin, f.deptA, [viewer.userId]);
  await grantOptionsScope(app, viewer.userId, 'org.myDepartments');

  // 3a：探针里那条「配了本部门却被框架拒掉」的回归。直接看判定，而不是只看端点。
  const authz = app.container.resolve(authorizationToken);
  const decision = await authz
    .for({ principal: { type: 'user', id: viewer.userId } })
    .authorize({ resource: { type: 'composite', id: 'bizOptions' }, action: 'view' });
  expect(decision.effect).not.toBe('deny');
  const read = decision.conditions?.database?.['departmentMembers']?.read;
  expect(read, '成员表的读不能是 false').not.toBe(false);
  const scope = resolveTicketScope(read);
  expect(scope).toEqual({ kind: 'departments', ids: new Set([f.deptA]) });

  const hit = await viewer.session.fetch(
    `/person-options?q=${encodeURIComponent(`na${f.suffix}`)}&page=1&pageSize=20`,
    get(),
  );
  expect(hit.status).toBe(200);
  const ids = ((await jsonOf(hit)).items as Row[]).map((row) => String(row.userId));
  expect(ids).toContain(f.memberA.userId);
  // 对照组：范围外的人不在，证明不是「搜人坏了回空」。
  expect(ids).not.toContain(f.memberChild.userId);
  expect(ids).not.toContain(f.memberB.userId);
  const outOfScope = await viewer.session.fetch(
    `/person-options?q=${encodeURIComponent(`nb${f.suffix}`)}&page=1&pageSize=20`,
    get(),
  );
  expect(outOfScope.status).toBe(200);
  expect(((await jsonOf(outOfScope)).items as Row[])).toHaveLength(0);
});

test('验收3：本部门及下级含下级，不含兄弟部门', async ({ app, testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await scopeFixture(admin, testApp);
  const viewer = await makeUser(admin, testApp, `vb${f.suffix}`, ['staff']);
  await addMembers(admin, f.deptA, [viewer.userId]);
  await grantOptionsScope(app, viewer.userId, 'org.myDepartmentsAndBelow');

  const below = await viewer.session.fetch(
    `/person-options?q=${encodeURIComponent(`nc${f.suffix}`)}&page=1&pageSize=20`,
    get(),
  );
  expect(below.status).toBe(200);
  const ids = ((await jsonOf(below)).items as Row[]).map((row) => String(row.userId));
  expect(ids).toContain(f.memberChild.userId);
  const sibling = await viewer.session.fetch(
    `/person-options?q=${encodeURIComponent(`nb${f.suffix}`)}&page=1&pageSize=20`,
    get(),
  );
  expect(sibling.status).toBe(200);
  expect(((await jsonOf(sibling)).items as Row[])).toHaveLength(0);
});

test('验收3：配「全部」回全体在职，配部门档但调用者没有部门回空数组', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await scopeFixture(admin, testApp);
  const all = await makeUser(admin, testApp, `vall${f.suffix}`, ['staff']);
  await grantOptionsScope(app, all.userId, 'allRecords');
  const allHit = await all.session.fetch(
    `/person-options?q=${encodeURIComponent(`nb${f.suffix}`)}&page=1&pageSize=20`,
    get(),
  );
  expect(allHit.status).toBe(200);
  expect(((await jsonOf(allHit)).items as Row[]).map((row) => String(row.userId))).toContain(
    f.memberB.userId,
  );

  const noDepartment = await makeUser(admin, testApp, `vnd${f.suffix}`, ['staff']);
  await grantOptionsScope(app, noDepartment.userId, 'org.myDepartments');
  const empty = await noDepartment.session.fetch(
    `/person-options?q=${encodeURIComponent(`na${f.suffix}`)}&page=1&pageSize=20`,
    get(),
  );
  expect(empty.status).toBe(200);
  expect(((await jsonOf(empty)).items as Row[])).toHaveLength(0);
});

test('验收3：departmentId 只能在范围之内再过滤，不能借它越界', async ({ app, testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await scopeFixture(admin, testApp);
  const viewer = await makeUser(admin, testApp, `vd${f.suffix}`, ['staff']);
  await addMembers(admin, f.deptA, [viewer.userId]);
  await grantOptionsScope(app, viewer.userId, 'org.myDepartments');

  const inScope = await viewer.session.fetch(
    `/person-options?q=${encodeURIComponent(`na${f.suffix}`)}&departmentId=${f.deptA}&page=1&pageSize=20`,
    get(),
  );
  expect(inScope.status).toBe(200);
  expect(((await jsonOf(inScope)).items as Row[]).map((row) => String(row.userId))).toContain(
    f.memberA.userId,
  );

  const escapeWithName = await viewer.session.fetch(
    `/person-options?q=${encodeURIComponent(`nb${f.suffix}`)}&departmentId=${f.deptB}&page=1&pageSize=20`,
    get(),
  );
  expect(escapeWithName.status).toBe(200);
  expect(((await jsonOf(escapeWithName)).items as Row[])).toHaveLength(0);

  // 部门参数本身在范围外：即使不加关键字命中的名字，也不回人。
  const escapeByDepartment = await viewer.session.fetch(
    `/person-options?q=${encodeURIComponent('a')}&departmentId=${f.deptB}&page=1&pageSize=20`,
    get(),
  );
  expect(escapeByDepartment.status).toBe(200);
  expect(((await jsonOf(escapeByDepartment)).items as Row[])).toHaveLength(0);
});

test('验收3b：配了本部门的角色仍能从部门选项端点看到全部在用部门', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const f = await scopeFixture(admin, testApp);
  const viewer = await makeUser(admin, testApp, `vdept${f.suffix}`, ['staff']);
  await addMembers(admin, f.deptA, [viewer.userId]);
  await grantOptionsScope(app, viewer.userId, 'org.myDepartments');

  const response = await viewer.session.fetch(
    `/department-options?q=${encodeURIComponent(`B-${f.suffix}`)}`,
    get(),
  );
  expect(response.status).toBe(200);
  const ids = ((await jsonOf(response)).items as Row[]).map((row) => String(row.id));
  expect(ids).toContain(f.deptB);
});

test('验收4：没有 bizOptions.view 时 403，响应体里没有任何人名', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const staff = (await makeUser(admin, testApp, 'r028deny', ['staff'])).session;
  const hidden = await makeUser(admin, testApp, 'r028hidden', ['staff']);
  await linkEmployee(admin, hidden.userId);

  const response = await staff.fetch(
    `/person-options?q=${encodeURIComponent(hidden.username)}&page=1&pageSize=20`,
    get(),
  );
  expect(response.status).toBe(403);
  const text = await response.text();
  expect(text.includes(hidden.username)).toBe(false);
  expect(text.includes(hidden.userId)).toBe(false);
});

test('账号停用的在职员工仍能被选人端点按姓名搜到（只看员工档案在不在职）', async ({
  connection,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = (await makeUser(admin, testApp, 'r028disabled', ['purchase'])).session;
  const hidden = await makeUser(admin, testApp, 'r028noLogin', ['staff']);
  await linkEmployee(admin, hidden.userId);
  // R-011 加片：档案在职、账号停用（不登录的员工），领料单要能把他选成领用人。
  await connection.query
    .updateTable('user')
    .set({ disabledAt: new Date() })
    .where('id', '=', hidden.userId)
    .execute();

  const response = await buyer.fetch(
    `/person-options?q=${encodeURIComponent(hidden.username)}&page=1&pageSize=20`,
    get(),
  );
  expect(response.status).toBe(200);
  const body = await jsonOf(response);
  const rows = (body.items ?? []) as Row[];
  expect(rows.map((row) => String(row.userId))).toContain(hidden.userId);
  expect(rows[0] && Object.keys(rows[0]).sort()).toEqual([
    'departmentId', 'departmentName', 'name', 'userId',
  ]);
});

test('筛选回显：userId 不要求 q，只回四列，仍守范围与授权', async ({
  app,
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = (await makeUser(admin, testApp, 'r028echo', ['purchase'])).session;
  const person = await makeUser(admin, testApp, 'r028echoed', ['staff']);
  await linkEmployee(admin, person.userId);

  const echo = await buyer.fetch(
    `/person-options?userId=${person.userId}&page=1&pageSize=20`,
    get(),
  );
  expect(echo.status, `带 userId 不应要求 q：${await echo.clone().text()}`).toBe(200);
  const body = await jsonOf(echo);
  const rows = (body.items ?? []) as Row[];
  expect(rows.map((row) => String(row.userId))).toEqual([person.userId]);
  expect(Object.keys(rows[0]!).sort()).toEqual([
    'departmentId', 'departmentName', 'name', 'userId',
  ]);
  expect(JSON.stringify(body).includes('@')).toBe(false);

  // 上限 20 个：21 个直接 400，不截断、不放行。
  const tooMany = Array.from({ length: 21 }, () => randomUUID()).join(',');
  const capped = await buyer.fetch(`/person-options?userId=${tooMany}`, get());
  expect(capped.status).toBe(400);

  // 范围照旧：范围外的标识取不到姓名，范围里的能取到。
  const f = await scopeFixture(admin, testApp);
  const viewer = await makeUser(admin, testApp, `vecho${f.suffix}`, ['staff']);
  await addMembers(admin, f.deptA, [viewer.userId]);
  await grantOptionsScope(app, viewer.userId, 'org.myDepartments');
  const outOfScope = await viewer.session.fetch(
    `/person-options?userId=${f.memberB.userId}&page=1&pageSize=20`,
    get(),
  );
  expect(outOfScope.status).toBe(200);
  expect(((await jsonOf(outOfScope)).items as Row[])).toHaveLength(0);
  const inScope = await viewer.session.fetch(
    `/person-options?userId=${f.memberA.userId}&page=1&pageSize=20`,
    get(),
  );
  expect(inScope.status).toBe(200);
  expect(
    ((await jsonOf(inScope)).items as Row[]).map((row) => String(row.userId)),
  ).toEqual([f.memberA.userId]);

  // 没有 bizOptions.view：仍是 403，先授权后读内容。
  const staff = (await makeUser(admin, testApp, 'r028echostaff', ['staff'])).session;
  const denied = await staff.fetch(
    `/person-options?userId=${person.userId}`,
    get(),
  );
  expect(denied.status).toBe(403);
});

test('管理员（unrestricted）按姓名搜索仍回全体在职', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const person = await makeUser(admin, testApp, 'r028root', ['staff']);
  await linkEmployee(admin, person.userId);

  const response = await admin.fetch(
    `/person-options?q=${encodeURIComponent(person.username)}&page=1&pageSize=20`,
    get(),
  );
  expect(response.status).toBe(200);
  const ids = ((await jsonOf(response)).items as Row[]).map((row) => String(row.userId));
  expect(ids).toContain(person.userId);
});

test('部门选项只回 id 与 name，停用的部门不在结果里', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const buyer = (await makeUser(admin, testApp, 'r072dept', ['purchase'])).session;
  const title = unique('DEPT');
  const created = await admin.fetch(
    '/departments',
    write({ title, code: unique('D'), kind: 'department' }),
  );
  expect(created.status, `建部门失败：${await created.clone().text()}`).toBe(201);
  const id = String(((await jsonOf(created)).data as Row).id);

  const before = await buyer.fetch(
    `/department-options?q=${encodeURIComponent(title)}`,
    get(),
  );
  expect(before.status).toBe(200);
  const rows = ((await jsonOf(before)).items ?? []) as Row[];
  expect(rows.map((row) => String(row.id))).toContain(id);
  for (const row of rows) {
    expect(Object.keys(row).sort()).toEqual(['id', 'name']);
  }

  const deactivated = await admin.fetch(
    `/departments/${id}/deactivate`,
    write({}),
  );
  expect(deactivated.status, `停用失败：${await deactivated.clone().text()}`).toBe(200);
  const after = await buyer.fetch(
    `/department-options?q=${encodeURIComponent(title)}`,
    get(),
  );
  expect(((await jsonOf(after)).items ?? [])).toHaveLength(0);
});

/** 下面两条是升级命令的验收：旧环境补两条读授权，幂等、带 revision、声明不符整条跳过。 */
const UPGRADE_TARGETS = ['purchase', 'sales', 'warehouse'] as const;
const OTHER_ROLES = [
  'staff', 'dept_manager', 'quality_manager', 'quality_inspector', 'member',
] as const;
const NEW_IDS = ['bizDict', 'bizOptions'] as const;

interface JsonGrant {
  resource: { type: string; id: string };
  actions: { action: string }[];
}
interface Snapshot {
  grants: JsonGrant[];
  revision: string;
  title: unknown;
}
const grantsOf = (set: { grants: unknown }): JsonGrant[] =>
  JSON.parse(JSON.stringify(set.grants)) as JsonGrant[];
const snapshotOf = async (authz: AppAuthorization, key: string): Promise<Snapshot> => {
  const set = await authz.permissionSets.get(key);
  if (set === undefined) throw new Error(`permission set ${key} is missing`);
  return { grants: grantsOf(set), revision: set.revision as string, title: set.title };
};
const upgradeServices = (app: {
  container: { resolve(token: typeof authorizationToken): AppAuthorization };
}): R072UpgradeServices => ({ authorization: app.container.resolve(authorizationToken) });

/** 把三个角色的新授权整条删掉，模拟 seed 之前的旧环境（revision 不动）。 */
async function makeOld(
  connection: DatabaseConnection,
  authz: AppAuthorization,
): Promise<void> {
  for (const key of UPGRADE_TARGETS) {
    const set = await authz.permissionSets.get(key);
    if (set === undefined) throw new Error(`permission set ${key} is missing`);
    const next = grantsOf(set).filter(
      (grant) =>
        !(
          grant.resource.type === 'composite' &&
          (NEW_IDS as readonly string[]).includes(grant.resource.id)
        ),
    );
    await connection.query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify(next) })
      .where('key', '=', key)
      .execute();
  }
}

test('升级：三个角色各补两条读授权，原有授权不动；重跑不写；别的角色不动', async ({
  app,
  connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  await makeOld(connection, authz);
  const before = new Map<string, Snapshot>();
  for (const key of [...UPGRADE_TARGETS, ...OTHER_ROLES]) {
    before.set(key, await snapshotOf(authz, key));
  }

  const lines: string[] = [];
  const report = await upgradeR072(upgradeServices(app), {
    info: (line) => lines.push(line),
  });
  expect(report.changed).toEqual([...UPGRADE_TARGETS]);
  expect(report.unchanged).toEqual([]);
  expect(report.missing).toEqual([]);
  expect(report.invalid).toEqual([]);
  expect(lines.some((line) => line.includes('[r072] purchase before:'))).toBe(true);

  const after = new Map<string, Snapshot>();
  for (const key of [...UPGRADE_TARGETS, ...OTHER_ROLES]) {
    after.set(key, await snapshotOf(authz, key));
  }
  for (const key of UPGRADE_TARGETS) {
    const old = before.get(key)!;
    const now = after.get(key)!;
    expect(now.revision, `${key} 的 revision 应当更新`).not.toBe(old.revision);
    expect(now.grants.slice(0, old.grants.length)).toEqual(old.grants);
    expect(
      now.grants.slice(old.grants.length).map((grant) => grant.resource.id).sort(),
    ).toEqual([...NEW_IDS].sort());
  }
  for (const key of OTHER_ROLES) {
    expect(after.get(key), `${key} 不该被动`).toEqual(before.get(key));
  }
  // 只加不改、不写维护权。
  for (const key of UPGRADE_TARGETS) {
    for (const grant of after.get(key)!.grants.filter((entry) =>
      (NEW_IDS as readonly string[]).includes(entry.resource.id),
    )) {
      expect(grant.actions.map((action) => action.action)).toEqual(['view']);
    }
  }

  const second = await upgradeR072(upgradeServices(app), { info: () => undefined });
  expect(second.changed).toEqual([]);
  expect(second.unchanged).toEqual([...UPGRADE_TARGETS]);
  for (const key of [...UPGRADE_TARGETS, ...OTHER_ROLES]) {
    expect(await snapshotOf(authz, key), `${key} 重跑不该变化`).toEqual(after.get(key));
  }
});

test('升级：声明对不上时整条跳过、不写库', async ({ app, connection }) => {
  const authz = app.container.resolve(authorizationToken);
  await makeOld(connection, authz);
  const before = new Map<string, Snapshot>();
  for (const key of UPGRADE_TARGETS) before.set(key, await snapshotOf(authz, key));

  const real = authz.compositeResources.getAction.bind(authz.compositeResources);
  const spy = vi
    .spyOn(authz.compositeResources, 'getAction')
    .mockImplementation((id, action) =>
      id === 'bizDict' && action === 'view' ? undefined : real(id, action),
    );
  try {
    const report = await upgradeR072(upgradeServices(app), { info: () => undefined });
    expect(report.invalid).toEqual([...UPGRADE_TARGETS]);
    expect(report.changed).toEqual([]);
    for (const key of UPGRADE_TARGETS) {
      expect(await snapshotOf(authz, key), `${key} 不该被写`).toEqual(before.get(key));
    }
  } finally {
    spy.mockRestore();
  }
  expect(AuthzUpgradeR072.summary).toContain('purchase');
  expect(AuthzUpgradeR072.description).toContain('bizDict.view');
});
