// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { DatabaseConnection } from '@nocobase/db';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect, vi } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';
import {
  shiftMutationsToken,
  type ShiftRecord,
} from '../../server/providers/shifts.js';

/**
 * D-050：页面原来分两次请求（建新的、停用旧的），建成功而停用失败时会留下两条
 * 都在用的班次。现在走一条原子端点，这里在真 Postgres 上验「中途失败整体回滚」：
 * 让第二步失败，第一步的新班次不能在库里留下任何痕迹，旧班次也不能被改动。
 * R-079：同一请求动两张单据各记一行操作记录，回滚时两行一起消失。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const unique = (prefix: string) =>
  `${prefix}${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`;
const night = (id: string) => ({
  id,
  title: '夜班',
  startMinute: 1320,
  endMinute: 360,
});
const write = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
  body: JSON.stringify(body),
});
interface OpLog {
  action: string;
  docType: string;
  docId: string | null;
  reason: string | null;
  requestId: string | null;
}
const logsOf = async (connection: DatabaseConnection): Promise<OpLog[]> =>
  (await connection.query
    .selectFrom('operationLogs')
    .selectAll()
    .execute()) as unknown as OpLog[];

test('D-050 正向：建新的与停用旧的一条事务里都做成', async ({
  app,
  connection,
}) => {
  const mutations = app.container.resolve(shiftMutationsToken);
  const oldId = unique('OLD');
  const newId = unique('NEW');
  await mutations.create(night(oldId));

  const { created, previous } = await mutations.copyAndDeactivate(
    oldId,
    night(newId),
    undefined,
    'r025-d050-happy',
  );
  expect(created).toMatchObject({
    id: newId,
    active: true,
    startMinute: 1320,
    endMinute: 360,
  });
  expect(previous).toMatchObject({ id: oldId, active: false });

  const storedNew = await connection
    .repository<ShiftRecord>('shifts')
    .findOne({ filter: { id: newId } });
  const storedOld = await connection
    .repository<ShiftRecord>('shifts')
    .findOne({ filter: { id: oldId } });
  expect(storedNew).toMatchObject({ id: newId, active: true });
  expect(storedOld).toMatchObject({ id: oldId, active: false });
});

test('D-050 中途失败强制作废：第一步真的执行过，但整体回滚，新旧都没留下半截', async ({
  app,
  connection,
}) => {
  const mutations = app.container.resolve(shiftMutationsToken);
  const oldId = unique('OLD');
  const newId = unique('NEW');
  await mutations.create(night(oldId));
  const before = await connection
    .repository<ShiftRecord>('shifts')
    .findOne({ filter: { id: oldId } });
  expect(before).toBeDefined();

  const boom = new Error('forced deactivation failure');
  // create 走真实实现并留痕，证明第一步确实发生；setActive 在第二步抛错。
  const createSpy = vi.spyOn(mutations, 'create');
  const deactivateSpy = vi
    .spyOn(mutations, 'setActive')
    .mockImplementation(async () => {
      throw boom;
    });
  try {
    await expect(
      mutations.copyAndDeactivate(oldId, night(newId), undefined, 'r025-d050-rollback'),
    ).rejects.toThrow(boom);
    expect(createSpy, '第一步必须真的执行过，断言才不是空的').toHaveBeenCalledTimes(1);
    expect(createSpy.mock.calls[0]?.[0]).toMatchObject({ id: newId });
    expect(deactivateSpy).toHaveBeenCalledTimes(1);
  } finally {
    createSpy.mockRestore();
    deactivateSpy.mockRestore();
  }

  expect(
    await connection.repository<ShiftRecord>('shifts').count({ filter: { id: newId } }),
  ).toBe(0);
  expect(
    await connection.repository<ShiftRecord>('shifts').findOne({ filter: { id: oldId } }),
  ).toEqual(before);
});

test('D-050 中途失败（旧班次已停用）：规则在第二步拒掉，新班次一并回滚', async ({
  app,
  connection,
}) => {
  const mutations = app.container.resolve(shiftMutationsToken);
  const oldId = unique('OLD');
  const newId = unique('NEW');
  await mutations.create(night(oldId));
  await mutations.setActive(oldId, false);

  await expect(
    mutations.copyAndDeactivate(oldId, night(newId), undefined, 'r025-d050-inactive'),
  ).rejects.toMatchObject({ code: 'already-inactive' });
  expect(
    await connection.repository<ShiftRecord>('shifts').count({ filter: { id: newId } }),
  ).toBe(0);
  const old = await connection
    .repository<ShiftRecord>('shifts')
    .findOne({ filter: { id: oldId } });
  expect(old?.active).toBe(false);
});

test('D-050/R-079: 调复制端点恰好多两行操作记录，动作、docId 与理由都对得上', async ({
  testApp,
  connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const oldId = unique('OLD');
  const newId = unique('NEW');
  expect((await admin.fetch('/shifts', write(night(oldId)))).status).toBe(201);

  const before = (await logsOf(connection)).length;
  const response = await admin.fetch(`/shifts/${oldId}/copy`, write(night(newId)));
  expect(response.status).toBe(201);
  const after = await logsOf(connection);
  expect(after.length, '同一次请求动两张单据，恰好多两行').toBe(before + 2);

  const copy = after.find(
    (row) => row.action === 'copy' && row.docType === 'shifts' && row.docId === newId,
  );
  expect(copy, '新班次要有 copy 那一行').toBeDefined();
  expect(copy!.reason).toBe(`复制自 ${oldId}`);
  expect(copy!.requestId).toBeTruthy();

  const deactivate = after.find(
    (row) =>
      row.action === 'deactivate' && row.docType === 'shifts' && row.docId === oldId,
  );
  expect(deactivate, '旧班次要有 deactivate 那一行').toBeDefined();
  expect(deactivate!.reason).toBeNull();
});

test('D-050/R-079: 复制中途失败时业务与两行操作记录一起回滚', async ({
  app,
  connection,
}) => {
  const mutations = app.container.resolve(shiftMutationsToken);
  const oldId = unique('OLD');
  const newId = unique('NEW');
  await mutations.create(night(oldId));
  const before = (await logsOf(connection)).length;
  const actor = { id: 'r025-actor', name: 'R025', requestId: unique('REQ') };

  const createSpy = vi.spyOn(mutations, 'create');
  const deactivateSpy = vi
    .spyOn(mutations, 'setActive')
    .mockImplementation(async () => {
      throw new Error('forced deactivation failure');
    });
  try {
    await expect(
      mutations.copyAndDeactivate(oldId, night(newId), undefined, actor),
    ).rejects.toThrow('forced deactivation failure');
    expect(createSpy, '第一步真的执行过，回滚断言才不是空的').toHaveBeenCalledTimes(1);
  } finally {
    createSpy.mockRestore();
    deactivateSpy.mockRestore();
  }

  expect((await logsOf(connection)).length, '两行操作记录都不留下').toBe(before);
  expect(
    await connection.repository<ShiftRecord>('shifts').count({ filter: { id: newId } }),
  ).toBe(0);
  expect(
    (await connection.repository<ShiftRecord>('shifts').findOne({ filter: { id: oldId } }))
      ?.active,
  ).toBe(true);
});
