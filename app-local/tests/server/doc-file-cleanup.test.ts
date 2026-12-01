// @vitest-environment node
import { randomUUID } from 'node:crypto';

import { expect } from 'vitest';

import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';

import {
  scanDocFileCleanup,
  type DocFileCleanupObjectStore,
} from '../../server/doc-file-cleanup.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-008 追加：doc_files 未绑定文件的清理。真 Postgres + 假对象盘。
 * 先带条件认领行、再删对象；试运行不删；盘上出错只告警、不中断。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const NOW = new Date('2026-12-01T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

async function insertDocFile(
  connection: DatabaseConnection,
  options: {
    readonly ownerId?: string | null;
    readonly createdAt: Date;
    readonly key?: string;
    readonly disk?: string;
  },
): Promise<string> {
  const id = randomUUID();
  await connection.query.insertInto('docFiles').values({
    id,
    ownerType: options.ownerId === null || options.ownerId === undefined ? '' : 'customer',
    ownerId: options.ownerId ?? null,
    name: `附件-${id.slice(0, 8)}.pdf`,
    contentType: 'application/pdf',
    size: 128,
    storageKey: options.key ?? `doc-files/${id}.pdf`,
    disk: options.disk ?? 'local',
    createdById: 'cleanup-test',
    createdAt: options.createdAt,
  }).execute();
  return id;
}

/**
 * 并发用例专用：created_at 由数据库自己的 now() 算，不经过应用时钟。
 * 应用与库的时钟差再大，8 天前的行也稳稳落在 7 天 cutoff 之前。
 */
async function insertDocFileAtDatabaseClock(
  connection: DatabaseConnection,
  daysAgo: number,
): Promise<string> {
  const id = randomUUID();
  const knex = await connection.client<Knex>();
  await knex('doc_files').insert({
    id,
    owner_type: '',
    owner_id: null,
    name: `附件-${id.slice(0, 8)}.pdf`,
    content_type: 'application/pdf',
    size: 128,
    storage_key: `doc-files/${id}.pdf`,
    disk: 'local',
    created_by_id: 'cleanup-test',
    created_at: knex.raw('now() - make_interval(days => ?)', [daysAgo]),
  });
  return id;
}

async function reset(connection: DatabaseConnection): Promise<void> {
  const knex = await connection.client<Knex>();
  await knex('doc_files').where({ created_by_id: 'cleanup-test' }).del();
}

const fakeObjects = (fail = false): DocFileCleanupObjectStore & {
  readonly removed: string[];
  readonly logs: string[];
} => {
  const removed: string[] = [];
  return {
    removed,
    logs: [],
    async exists() {
      return true;
    },
    async remove(disk, key) {
      if (fail) throw new Error('disk offline');
      removed.push(`${disk}/${key}`);
    },
  };
};

test('R-008 追加：未绑定超 7 天的行与对象被清理，未到期与已挂单不动', async ({
  connection,
}) => {
  await reset(connection);
  const oldId = await insertDocFile(connection, { createdAt: new Date(NOW.getTime() - 8 * DAY) });
  const freshId = await insertDocFile(connection, { createdAt: new Date(NOW.getTime() - 6 * DAY) });
  const boundId = await insertDocFile(connection, {
    ownerId: 'c1', createdAt: new Date(NOW.getTime() - 8 * DAY),
  });
  const objects = fakeObjects();
  const counts = await scanDocFileCleanup({
    connection,
    now: NOW,
    config: { retentionDays: 7, batchSize: 500, dryRun: false },
    objects,
  });
  expect(counts).toMatchObject({ deleted: 1, skipped: 0, dryRun: false });
  expect(objects.removed).toHaveLength(1);
  const knex = await connection.client<Knex>();
  const remaining = (await knex('doc_files').select('id').whereIn('id', [oldId, freshId, boundId])) as {
    readonly id: string;
  }[];
  expect(remaining.map((row) => row.id).sort()).toEqual([freshId, boundId].sort());
}, 30_000);

test('R-008 追加：试运行只出清单，行与对象都不动', async ({ connection }) => {
  await reset(connection);
  const id = await insertDocFile(connection, { createdAt: new Date(NOW.getTime() - 8 * DAY) });
  const objects = fakeObjects();
  const logs: string[] = [];
  const counts = await scanDocFileCleanup({
    connection,
    now: NOW,
    config: { retentionDays: 7, batchSize: 500, dryRun: true },
    objects,
    log: (message) => logs.push(message),
  });
  expect(counts).toMatchObject({ deleted: 0, dryRun: true });
  expect(objects.removed).toEqual([]);
  expect(logs.join('\n')).toContain(id);
  const knex = await connection.client<Knex>();
  expect(await knex('doc_files').where({ id }).first()).toBeDefined();
}, 30_000);

test('R-008 追加：盘上删除抛错只记告警，行仍删除、后续候选继续', async ({ connection }) => {
  await reset(connection);
  const first = await insertDocFile(connection, { createdAt: new Date(NOW.getTime() - 9 * DAY) });
  const second = await insertDocFile(connection, { createdAt: new Date(NOW.getTime() - 8 * DAY) });
  const logs: string[] = [];
  const counts = await scanDocFileCleanup({
    connection,
    now: NOW,
    config: { retentionDays: 7, batchSize: 500, dryRun: false },
    objects: fakeObjects(true),
    log: (message) => logs.push(message),
  });
  expect(counts.deleted).toBe(2);
  expect(logs.filter((line) => line.includes('盘上删除失败'))).toHaveLength(2);
  const knex = await connection.client<Knex>();
  expect(await knex('doc_files').whereIn('id', [first, second])).toHaveLength(0);
}, 30_000);

test('R-008 追加：候选查出后被挂到单据上，认领失败，不删行也不删对象', async ({
  connection,
}) => {
  await reset(connection);
  const id = await insertDocFile(connection, { createdAt: new Date(NOW.getTime() - 8 * DAY) });
  const objects = fakeObjects();
  const counts = await scanDocFileCleanup({
    connection,
    now: NOW,
    config: { retentionDays: 7, batchSize: 500, dryRun: false },
    objects,
    // 模拟 SELECT 与认领之间这张单挂上了文件：带条件的认领会失败。
    afterCandidates: async () => {
      const knex = await connection.client<Knex>();
      await knex('doc_files').where({ id }).update({ owner_id: 'c1', owner_type: 'customer' });
    },
  });
  expect(counts).toMatchObject({ deleted: 0, skipped: 1 });
  expect(objects.removed).toEqual([]);
  const knex = await connection.client<Knex>();
  expect(await knex('doc_files').where({ id }).first()).toBeDefined();
}, 30_000);

test('R-008 追加：正好 7 天不删，少 1ms 删（边界严格小于 cutoff）', async ({
  connection,
}) => {
  await reset(connection);
  const exactly = await insertDocFile(connection, {
    createdAt: new Date(NOW.getTime() - 7 * DAY),
  });
  const justOver = await insertDocFile(connection, {
    createdAt: new Date(NOW.getTime() - 7 * DAY - 1),
  });
  const objects = fakeObjects();
  const counts = await scanDocFileCleanup({
    connection,
    now: NOW,
    config: { retentionDays: 7, batchSize: 500, dryRun: false },
    objects,
  });
  expect(counts.deleted).toBe(1);
  expect(objects.removed).toHaveLength(1);
  const knex = await connection.client<Knex>();
  expect(await knex('doc_files').where({ id: exactly }).first()).toBeDefined();
  expect(await knex('doc_files').where({ id: justOver }).first()).toBeUndefined();
}, 30_000);

test('R-008 追加：并发两次扫描同一候选，合计只删一次、另一次记 skipped', async ({
  connection,
}) => {
  await reset(connection);
  const id = await insertDocFileAtDatabaseClock(connection, 8);
  const knex = await connection.client<Knex>();
  const clock = await knex.raw<{ rows?: { now: Date }[] }>('select now() as now');
  const now = clock.rows?.[0]?.now;
  if (!now) throw new Error('select now() 没有返回时间');
  const objects = fakeObjects();

  // 可控时序：两路都跑完候选 SELECT 之后才放行认领。
  // 慢机器上连接池把两次 SELECT 排成先后也不会让后一路「看不到候选」而 0/0。
  const seenOnSelect: string[][] = [];
  let selected = 0;
  let releaseBoth!: () => void;
  const bothSelected = new Promise<void>((resolve) => {
    releaseBoth = resolve;
  });
  const holdUntilBothSelected = async (ids: readonly string[]) => {
    seenOnSelect.push([...ids]);
    selected += 1;
    if (selected === 2) releaseBoth();
    await bothSelected;
  };

  const [left, right] = await Promise.all([
    scanDocFileCleanup({
      connection, now,
      config: { retentionDays: 7, batchSize: 500, dryRun: false },
      objects, afterCandidates: holdUntilBothSelected,
    }),
    scanDocFileCleanup({
      connection, now,
      config: { retentionDays: 7, batchSize: 500, dryRun: false },
      objects, afterCandidates: holdUntilBothSelected,
    }),
  ]);
  // 前提成立：两路都在认领之前选出了同一个候选；下面的 1/1 才是竞态的结果。
  expect(seenOnSelect).toHaveLength(2);
  expect(seenOnSelect.every((ids) => ids.includes(id))).toBe(true);
  // 每一路都只看到这一个候选：一路认领成功删掉，另一路认领落空记 skipped。
  expect(left.deleted + left.skipped).toBe(1);
  expect(right.deleted + right.skipped).toBe(1);
  expect(left.deleted + right.deleted).toBe(1);
  expect(left.skipped + right.skipped).toBe(1);
  expect(objects.removed).toHaveLength(1);
  expect(await knex('doc_files').where({ id }).first()).toBeUndefined();
}, 30_000);
