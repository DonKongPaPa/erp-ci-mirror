// @vitest-environment node
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-001 S1：群客户对应表四个端点的授权、去重、变更记录与暴露面。
 *
 * 验收第 1 条落成这里的断言：新增 / 改客户名 / 备注 / 停用各写一行变更记录且旧值
 * 仍在、停用后行不消失、重复群 id 返回 409 且库里只有一行、质量员能看不能写、
 * 无关角色一律 403、响应与变更记录里没有正文、昵称、微信号、邮箱或手机号。
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const ORIGIN = 'http://localhost';
const PASSWORD = 'R001-wechat-groups-123!';
const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const marker = () => randomUUID().replaceAll('-', '').slice(0, 8);

const write = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: ORIGIN,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
const get = (): RequestInit => ({ method: 'GET', headers: { origin: ORIGIN } });

interface Row {
  [key: string]: unknown;
}
interface ErrorBody {
  error: { status: string; reason: string; message: string };
}

async function expectJson<T>(response: Response, status: number): Promise<T> {
  const text = await response.text();
  expect(response.status, `${text}`).toBe(status);
  return JSON.parse(text) as T;
}

async function expectError(
  response: Response,
  status: number,
): Promise<ErrorBody['error']> {
  const body = await expectJson<ErrorBody>(response, status);
  return body.error;
}

async function makeUser(
  admin: TestSession,
  testApp: Parameters<typeof signIn>[0],
  role: string,
): Promise<{ id: string; session: TestSession }> {
  const username = unique(`r001${role}`).toLowerCase();
  const created = await admin.fetch(
    '/users',
    write({
      name: username,
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
      roleScopes: { app: [role] },
    }),
  );
  const text = await created.clone().text();
  expect(created.status, `建 ${role} 账号失败：${text}`).toBe(201);
  const parsed = JSON.parse(text) as { data?: { id?: string }; id?: string };
  const id = String(parsed.data?.id ?? parsed.id ?? '');
  expect(id).not.toBe('');
  return {
    id,
    session: await signIn(testApp, { username, password: PASSWORD }),
  };
}

const groupCount = async (
  connection: DatabaseConnection,
  groupExternalId: string,
): Promise<number> =>
  connection.repository('fqcWechatGroups').count({
    filter: { groupExternalId },
  });

const changeCount = async (
  connection: DatabaseConnection,
  groupId: string,
): Promise<number> =>
  connection.repository('fqcWechatGroupChanges').count({
    filter: { groupId },
  });

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const GROUP_KEYS = [
  'id',
  'groupExternalId',
  'customerName',
  'status',
  'note',
  'updatedBy',
  'updatedAt',
].sort();
const CHANGE_KEYS = [
  'field',
  'oldValue',
  'newValue',
  'changedBy',
  'changedAt',
].sort();

test('授权反向断言：质量员只读，销售与仓管 403，质量主管与 root 可增改；没有用户·读', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const manager = await makeUser(admin, testApp, 'quality_manager');
  const inspector = await makeUser(admin, testApp, 'quality_inspector');
  const sales = await makeUser(admin, testApp, 'sales');
  const warehouse = await makeUser(admin, testApp, 'warehouse');
  const groupExternalId = `grp-auth-${marker()}`;

  // root（管理员）能新增与修改。
  const rootCreated = await admin.fetch(
    '/quality/wechat-groups',
    write({ groupExternalId, customerName: '客户甲' }),
  );
  const rootRow = (await expectJson<{ data: Row }>(rootCreated, 201)).data;
  const groupId = String(rootRow.id);
  expect(groupId).not.toBe('');
  const rootPatched = await admin.fetch(
    `/quality/wechat-groups/${encodeURIComponent(groupId)}`,
    write({ customerName: '客户甲（root 改）' }, 'PATCH'),
  );
  expect(
    (await expectJson<{ data: Row }>(rootPatched, 200)).data.customerName,
  ).toBe('客户甲（root 改）');

  // 质量主管能新增与修改，updatedBy 是内部标识（用户 id），不是邮箱或姓名。
  const managerGroup = `grp-manager-${marker()}`;
  const created = await manager.session.fetch(
    '/quality/wechat-groups',
    write({ groupExternalId: managerGroup, customerName: '客户乙' }),
  );
  const managerRow = (await expectJson<{ data: Row }>(created, 201)).data;
  expect(managerRow.updatedBy, '维护人只回内部标识').toBe(manager.id);
  const patched = await manager.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(String(managerRow.id))}`,
    write({ customerName: '客户乙改' }, 'PATCH'),
  );
  expect(
    (await expectJson<{ data: Row }>(patched, 200)).data.customerName,
  ).toBe('客户乙改');

  // 质量员：GET 列表与变更记录 200，POST / PATCH 403。
  const inspectorList = await inspector.session.fetch(
    '/quality/wechat-groups',
    get(),
  );
  const inspectorRows = (await expectJson<{ data: Row[] }>(inspectorList, 200))
    .data;
  expect(inspectorRows.some((row) => row.id === groupId)).toBe(true);
  const inspectorChanges = await inspector.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(groupId)}/changes`,
    get(),
  );
  const inspectorChangeRows = (
    await expectJson<{ data: Row[] }>(inspectorChanges, 200)
  ).data;
  expect(inspectorChangeRows.length).toBeGreaterThanOrEqual(1);

  const inspectorPost = await inspector.session.fetch(
    '/quality/wechat-groups',
    write({ groupExternalId: `grp-insp-${marker()}`, customerName: '越权' }),
  );
  const postError = await expectError(inspectorPost, 403);
  expect(postError.status, '质量员新增被授权拒绝').toBe('PERMISSION_DENIED');
  expect(postError.reason).toBe('AUTHORIZATION_DENIED');
  const inspectorPatch = await inspector.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(groupId)}`,
    write({ customerName: '质量员改' }, 'PATCH'),
  );
  const patchError = await expectError(inspectorPatch, 403);
  expect(patchError.status).toBe('PERMISSION_DENIED');
  expect(patchError.reason).toBe('AUTHORIZATION_DENIED');

  // 销售、仓管一律 403（读与写都拒）。
  for (const role of [
    { name: 'sales', session: sales.session },
    { name: 'warehouse', session: warehouse.session },
  ] as const) {
    const list = await role.session.fetch('/quality/wechat-groups', get());
    expect(
      (await expectError(list, 403)).status,
      `${role.name} 不能读对应表`,
    ).toBe('PERMISSION_DENIED');
    const changes = await role.session.fetch(
      `/quality/wechat-groups/${encodeURIComponent(groupId)}/changes`,
      get(),
    );
    expect(
      (await expectError(changes, 403)).status,
      `${role.name} 不能读变更记录`,
    ).toBe('PERMISSION_DENIED');
    const post = await role.session.fetch(
      '/quality/wechat-groups',
      write({
        groupExternalId: `grp-${role.name}-${marker()}`,
        customerName: '越权',
      }),
    );
    expect((await expectError(post, 403)).status, `${role.name} 不能新增`).toBe(
      'PERMISSION_DENIED',
    );
    const patch = await role.session.fetch(
      `/quality/wechat-groups/${encodeURIComponent(groupId)}`,
      write({ status: 'disabled' }, 'PATCH'),
    );
    expect(
      (await expectError(patch, 403)).status,
      `${role.name} 不能修改`,
    ).toBe('PERMISSION_DENIED');
  }

  // 业务角色没有「用户 · 读」。
  for (const session of [manager.session, inspector.session, sales.session]) {
    const users = await session.fetch('/users', get());
    expect((await expectError(users, 403)).status).toBe('PERMISSION_DENIED');
  }
});

test('验收第 1 条：增 / 改 / 备注 / 停用各写变更记录，旧值仍在；重复群 id 409 只留一行；停用不消失', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const manager = await makeUser(admin, testApp, 'quality_manager');
  const groupExternalId = 'grp-demo-01';

  // 新增一行。
  const created = await manager.session.fetch(
    '/quality/wechat-groups',
    write({ groupExternalId, customerName: '客户甲' }),
  );
  const row = (await expectJson<{ data: Row }>(created, 201)).data;
  const id = String(row.id);
  expect(Object.keys(row).sort()).toEqual(GROUP_KEYS);
  expect(row).toMatchObject({
    groupExternalId,
    customerName: '客户甲',
    status: 'active',
    note: null,
    updatedBy: manager.id,
  });
  expect(JSON.stringify(row), '响应不带邮箱或微信号').not.toContain(
    '@example.test',
  );

  // 列表出现该行，只回约定的七列。
  const listed = await manager.session.fetch('/quality/wechat-groups', get());
  const rows = (await expectJson<{ data: Row[] }>(listed, 200)).data;
  const found = rows.find((entry) => entry.id === id);
  expect(found, '新增后列表出现该行').toBeDefined();
  expect(Object.keys(found!).sort()).toEqual(GROUP_KEYS);
  expect(JSON.stringify(found)).not.toContain('senderContact');
  expect(JSON.stringify(found)).not.toContain('senderName');
  expect(JSON.stringify(found)).not.toContain('content');

  // 变更记录多一行（登记人与时间）；响应只回五项。
  const changesOf = async (): Promise<Row[]> => {
    const response = await manager.session.fetch(
      `/quality/wechat-groups/${encodeURIComponent(id)}/changes`,
      get(),
    );
    return (await expectJson<{ data: Row[] }>(response, 200)).data;
  };
  const afterCreate = await changesOf();
  expect(afterCreate).toHaveLength(1);
  expect(Object.keys(afterCreate[0]!).sort()).toEqual(CHANGE_KEYS);
  expect(afterCreate[0]).toMatchObject({
    field: 'created',
    oldValue: null,
    newValue: '客户甲',
    changedBy: manager.id,
  });
  expect(String(afterCreate[0]!.changedAt)).not.toBe('');
  for (const key of ['content', 'senderName', 'senderContact', 'wechatId']) {
    expect(JSON.stringify(afterCreate)).not.toContain(key);
  }

  // 重复群 id 返回 409，库里只有一行、变更记录没有多写。
  const duplicate = await manager.session.fetch(
    '/quality/wechat-groups',
    write({ groupExternalId, customerName: '重复客户' }),
  );
  const duplicateError = await expectError(duplicate, 409);
  expect(duplicateError.status).toBe('ALREADY_EXISTS');
  expect(duplicateError.reason).toBe('WECHAT_GROUP_DUPLICATE');
  expect(await groupCount(connection, groupExternalId)).toBe(1);
  expect(await changeCount(connection, id)).toBe(1);
  const listAfterDuplicate = await manager.session.fetch(
    '/quality/wechat-groups',
    get(),
  );
  const duplicateRows = (
    await expectJson<{ data: Row[] }>(listAfterDuplicate, 200)
  ).data;
  expect(
    duplicateRows.filter((entry) => entry.groupExternalId === groupExternalId),
  ).toHaveLength(1);

  // 改客户名：列表更新，变更记录多一行且旧值仍在。
  await sleep(5);
  const renamed = await manager.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(id)}`,
    write({ customerName: '客户乙' }, 'PATCH'),
  );
  expect(
    (await expectJson<{ data: Row }>(renamed, 200)).data.customerName,
  ).toBe('客户乙');
  const afterRename = await changesOf();
  expect(afterRename).toHaveLength(2);
  expect(afterRename[0]).toMatchObject({
    field: 'customerName',
    oldValue: '客户甲',
    newValue: '客户乙',
    changedBy: manager.id,
  });
  expect(afterRename.some((entry) => entry.oldValue === '客户甲')).toBe(true);
  expect(
    Date.parse(String(afterRename[0]!.changedAt)) >=
      Date.parse(String(afterRename[1]!.changedAt)),
    '变更记录按 changedAt 倒序',
  ).toBe(true);

  // 备注：设置一行、清掉一行；旧值都在。
  await sleep(5);
  const notated = await manager.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(id)}`,
    write({ note: '内部备注' }, 'PATCH'),
  );
  expect((await expectJson<{ data: Row }>(notated, 200)).data.note).toBe(
    '内部备注',
  );
  await sleep(5);
  const cleared = await manager.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(id)}`,
    write({ note: null }, 'PATCH'),
  );
  expect((await expectJson<{ data: Row }>(cleared, 200)).data.note).toBeNull();
  const afterNotes = await changesOf();
  expect(afterNotes).toHaveLength(4);
  expect(afterNotes[0]).toMatchObject({
    field: 'note',
    oldValue: '内部备注',
    newValue: null,
  });
  expect(afterNotes[1]).toMatchObject({
    field: 'note',
    oldValue: null,
    newValue: '内部备注',
  });

  // 停用：列表显示 disabled，行不消失；变更记录写 status active -> disabled。
  await sleep(5);
  const disabled = await manager.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(id)}`,
    write({ status: 'disabled' }, 'PATCH'),
  );
  expect((await expectJson<{ data: Row }>(disabled, 200)).data.status).toBe(
    'disabled',
  );
  const listedDisabled = await manager.session.fetch(
    '/quality/wechat-groups',
    get(),
  );
  const disabledRows = (await expectJson<{ data: Row[] }>(listedDisabled, 200))
    .data;
  const stillThere = disabledRows.find((entry) => entry.id === id);
  expect(stillThere, '停用后行不消失').toBeDefined();
  expect(stillThere?.status).toBe('disabled');
  const afterDisable = await changesOf();
  expect(afterDisable).toHaveLength(5);
  expect(afterDisable[0]).toMatchObject({
    field: 'status',
    oldValue: 'active',
    newValue: 'disabled',
    changedBy: manager.id,
  });
  expect(await changeCount(connection, id)).toBe(5);

  // 没有删除端点：DELETE 不成功，行还在。
  const deleted = await manager.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(id)}`,
    { method: 'DELETE', headers: { origin: ORIGIN } },
  );
  expect(deleted.status).toBe(404);
  expect(await groupCount(connection, groupExternalId)).toBe(1);

  // 操作记录：每次写都有一条（docType wechatGroups），且不含敏感字样。
  const logs = (await connection.query
    .selectFrom('operationLogs')
    .select(['action', 'docType', 'docId', 'changeSummary'])
    .where('docId', '=', id)
    .execute()) as unknown as Row[];
  expect(logs.map((entry) => entry.action)).toEqual(
    expect.arrayContaining(['create', 'update']),
  );
  expect(logs.every((entry) => entry.docType === 'wechatGroups')).toBe(true);
  expect(logs.length).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify(logs)).not.toContain('@example.test');

  // 空 PATCH 400；未知 id 404；不存在群的变更记录 404。
  const emptyPatch = await manager.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(id)}`,
    write({}, 'PATCH'),
  );
  expect((await expectError(emptyPatch, 400)).reason).toBe('EMPTY_UPDATE');
  const missingPatch = await manager.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(`missing-${marker()}`)}`,
    write({ customerName: '无' }, 'PATCH'),
  );
  expect((await expectError(missingPatch, 404)).reason).toBe(
    'WECHAT_GROUP_NOT_FOUND',
  );
  const missingChanges = await manager.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(`missing-${marker()}`)}/changes`,
    get(),
  );
  expect((await expectError(missingChanges, 404)).reason).toBe(
    'WECHAT_GROUP_NOT_FOUND',
  );
});

test('列表支持按 status 与 groupExternalId 过滤；updatedBy 是内部标识、不暴露人员信息', async ({
  testApp,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const manager = await makeUser(admin, testApp, 'quality_manager');
  const prefix = `grp-filter-${marker()}`;
  const activeId = `${prefix}-active`;
  const disabledId = `${prefix}-disabled`;

  const createdActive = await manager.session.fetch(
    '/quality/wechat-groups',
    write({ groupExternalId: activeId, customerName: '客户丙' }),
  );
  const activeRow = (await expectJson<{ data: Row }>(createdActive, 201)).data;
  const createdDisabled = await manager.session.fetch(
    '/quality/wechat-groups',
    write({ groupExternalId: disabledId, customerName: '客户丁' }),
  );
  const disabledRow = (await expectJson<{ data: Row }>(createdDisabled, 201))
    .data;
  await manager.session.fetch(
    `/quality/wechat-groups/${encodeURIComponent(String(disabledRow.id))}`,
    write({ status: 'disabled' }, 'PATCH'),
  );

  const list = async (query: string): Promise<Row[]> => {
    const response = await manager.session.fetch(
      `/quality/wechat-groups${query}`,
      get(),
    );
    return (await expectJson<{ data: Row[] }>(response, 200)).data;
  };
  const disabled = await list('?status=disabled');
  expect(disabled.some((row) => row.id === disabledRow.id)).toBe(true);
  expect(disabled.every((row) => row.status === 'disabled')).toBe(true);
  expect(disabled.some((row) => row.id === activeRow.id)).toBe(false);

  const active = await list('?status=active');
  expect(active.some((row) => row.id === activeRow.id)).toBe(true);
  expect(active.every((row) => row.status === 'active')).toBe(true);
  expect(active.some((row) => row.id === disabledRow.id)).toBe(false);

  const byExternalId = await list(
    `?groupExternalId=${encodeURIComponent(activeId)}`,
  );
  expect(byExternalId).toHaveLength(1);
  expect(byExternalId[0]?.id).toBe(activeRow.id);

  const combined = await list(
    `?status=active&groupExternalId=${encodeURIComponent(disabledId)}`,
  );
  expect(combined).toEqual([]);

  const responseText = JSON.stringify(byExternalId);
  expect(responseText).not.toContain('@example.test');
  expect(responseText).not.toContain('senderContact');
  expect(responseText).not.toContain('wechat');
});
