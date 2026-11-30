// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

import type { FeedbackFilesConfig } from '../../server/config/feedback-files.js';
import {
  scanFeedbackFileCleanup,
  type CleanupObjectStore,
} from '../../server/feedback-file-cleanup.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-008 S3 验收 12–18：未挂单文件的清理扫描。
 *
 * 真 Postgres（删除条件、带条件更新、计数都依赖数据库行为），不连开发库。
 * 扫描函数直接调，不靠定时器；盘用一个假实现，记录删除调用顺序与对象在不在盘上。
 * 测试里所有标识与文件名都是编造的。
 */
const BASE_CONFIG = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};
const TIMEOUT = 40_000;
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-30T12:00:00.000Z');
const FILENAME = '客户张三-合同照片.png';

const marker = () => randomUUID().replaceAll('-', '').slice(0, 12);

/** 假盘：只记 remove 调用与对象在不在，不写真实文件。 */
function fakeObjects(initial: readonly string[] = []) {
  const present = new Set(initial);
  const removed: string[] = [];
  const events: string[] = [];
  const store: CleanupObjectStore = {
    async exists(_disk, key) {
      return present.has(key);
    },
    async remove(_disk, key) {
      removed.push(key);
      events.push(`remove:${key}`);
      present.delete(key);
    },
  };
  return { store, present, removed, events };
}

interface AddFile {
  readonly key: string;
  readonly createdAt: Date;
  readonly feedbackId?: string | null;
  readonly filename?: string;
}

async function addFiles(knex: Knex, rows: readonly AddFile[]): Promise<string[]> {
  const ids: string[] = [];
  for (const [index, row] of rows.entries()) {
    const id = `hs-s3-file-${marker()}-${index}`;
    ids.push(id);
    await knex('fqc_feedback_files').insert({
      id,
      disk: 'local',
      key: row.key,
      filename: row.filename ?? FILENAME,
      ext: 'png',
      mime_type: 'image/png',
      size: 14,
      owner_id: `hs-s3-owner-${marker()}`,
      feedback_id: row.feedbackId ?? null,
      created_at: row.createdAt,
      updated_at: row.createdAt,
    });
  }
  return ids;
}

const rowOf = async (knex: Knex, key: string) =>
  await knex('fqc_feedback_files').where({ key }).first();

const configOf = (app: { config: { get<T>(key: string): T } }) =>
  app.config.get<FeedbackFilesConfig>('feedbackFiles');

function runScan(
  connection: DatabaseConnection,
  app: { config: { get<T>(key: string): T } },
  objects: CleanupObjectStore,
  log: (message: string) => void = () => {},
  now: Date = NOW,
) {
  const storage = configOf(app);
  return scanFeedbackFileCleanup({
    connection,
    now,
    config: {
      orphanRetentionDays: storage.orphanRetentionDays,
      discardedRetentionDays: storage.discardedRetentionDays,
      cleanupBatchSize: storage.cleanupBatchSize,
      cleanupDryRun: storage.cleanupDryRun,
    },
    objects,
    log,
  });
}

describe('默认配置：保留期与边界', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config: BASE_CONFIG,
  });

  test('验收12：N天减一小时不动，N天加一小时与很久以前被清；先带条件删行后删对象', async ({
    app, connection,
  }) => {
    const knex = await connection.client<Knex>();
    const storage = configOf(app);
    const n = storage.orphanRetentionDays;
    const freshKey = `fqc-feedback/hs-s3-${marker()}/fresh`;
    const dueKey = `fqc-feedback/hs-s3-${marker()}/due`;
    const oldKey = `fqc-feedback/hs-s3-${marker()}/old`;
    const disk = fakeObjects([freshKey, dueKey, oldKey]);
    await addFiles(knex, [
      { key: freshKey, createdAt: new Date(NOW.getTime() - n * DAY + 60 * 60 * 1000) },
      { key: dueKey, createdAt: new Date(NOW.getTime() - n * DAY - 60 * 60 * 1000) },
      { key: oldKey, createdAt: new Date(NOW.getTime() - 400 * DAY) },
    ]);

    // 假盘删对象时行必须已经不在：证明先带条件认领行、认领成功才删对象。
    const order: string[] = [];
    const objects: CleanupObjectStore = {
      async exists(dkey, key) {
        return disk.present.has(key);
      },
      async remove(dkey, key) {
        const still = await rowOf(knex, key);
        order.push(still === undefined ? 'row-first' : 'object-first');
        await disk.store.remove(dkey, key);
      },
    };
    const counts = await runScan(connection, app, objects);

    expect(counts.orphanDeleted).toBe(2);
    expect(order).toEqual(['row-first', 'row-first']);
    expect(await rowOf(knex, freshKey)).toBeDefined();
    expect(await rowOf(knex, dueKey)).toBeUndefined();
    expect(await rowOf(knex, oldKey)).toBeUndefined();
    expect(disk.present.has(freshKey)).toBe(true);
    expect(disk.present.has(dueKey)).toBe(false);
    expect(disk.present.has(oldKey)).toBe(false);
  }, TIMEOUT);

  test('验收13：对象已不在盘上当作删成功，文件行被删', async ({ app, connection }) => {
    const knex = await connection.client<Knex>();
    const goneKey = `fqc-feedback/hs-s3-${marker()}/gone`;
    // 盘上故意没有这个对象：先认领删行成功，删对象时发现已不在，当作删成功。
    const disk = fakeObjects([]);
    await addFiles(knex, [
      { key: goneKey, createdAt: new Date(NOW.getTime() - 30 * DAY) },
    ]);

    const counts = await runScan(connection, app, disk.store);
    expect(counts.orphanDeleted).toBe(1);
    expect(disk.removed).toEqual([]);
    expect(await rowOf(knex, goneKey)).toBeUndefined();
  }, TIMEOUT);

  test('验收14：查出候选后被挂到单上——行不删、对象也不删', async ({ app, connection }) => {
    const knex = await connection.client<Knex>();
    const firstKey = `fqc-feedback/hs-s3-${marker()}/first`;
    const attachedKey = `fqc-feedback/hs-s3-${marker()}/attached`;
    const disk = fakeObjects([firstKey, attachedKey]);
    await addFiles(knex, [
      // 按 createdAt 从早到晚处理：firstKey 先删，删它时把后一个挂到单上。
      { key: firstKey, createdAt: new Date(NOW.getTime() - 31 * DAY) },
      { key: attachedKey, createdAt: new Date(NOW.getTime() - 30 * DAY) },
    ]);

    // 两个都已进候选。扫描在删第一个对象时把第二个挂到单上：轮到它时带条件认领
    // 失败（feedback_id 已非空），这一条的行与对象都要原样留下。
    let attached = false;
    const objects: CleanupObjectStore = {
      async exists(dkey, key) {
        return disk.present.has(key);
      },
      async remove(dkey, key) {
        if (!attached) {
          attached = true;
          await knex('fqc_feedback_files')
            .where({ key: attachedKey })
            .update({ feedback_id: `hs-s3-msg-${marker()}` });
        }
        await disk.store.remove(dkey, key);
      },
    };
    const counts = await runScan(connection, app, objects);

    expect(counts.orphanDeleted).toBe(1);
    expect(counts.skipped).toBe(1);
    expect(disk.removed).toEqual([firstKey]);
    expect(disk.present.has(attachedKey)).toBe(true);
    const still = await rowOf(knex, attachedKey);
    expect(still).toBeDefined();
    expect(still.feedback_id).not.toBeNull();
  }, TIMEOUT);

  test('验收14第二例：认领行后删对象失败——行已删、记告警，其它候选照常处理', async ({
    app, connection,
  }) => {
    const knex = await connection.client<Knex>();
    const failKey = `fqc-feedback/hs-s3-${marker()}/diskfail`;
    const okKey = `fqc-feedback/hs-s3-${marker()}/ok`;
    const disk = fakeObjects([failKey, okKey]);
    const ids = await addFiles(knex, [
      // 先处理 failKey：认领行后删对象抛错；okKey 仍要照常处理完。
      { key: failKey, createdAt: new Date(NOW.getTime() - 31 * DAY) },
      { key: okKey, createdAt: new Date(NOW.getTime() - 30 * DAY) },
    ]);

    const objects: CleanupObjectStore = {
      async exists(dkey, key) {
        return disk.present.has(key);
      },
      async remove(dkey, key) {
        if (key === failKey) throw new Error('disk unavailable');
        await disk.store.remove(dkey, key);
      },
    };
    const logs: string[] = [];
    const counts = await runScan(connection, app, objects, (message) => logs.push(message));

    // 行都已认领删除；盘上出错的那条留下对象，只告警、不回滚、不中断整批。
    expect(counts.orphanDeleted).toBe(2);
    expect(await rowOf(knex, failKey)).toBeUndefined();
    expect(await rowOf(knex, okKey)).toBeUndefined();
    expect(disk.removed).toEqual([okKey]);
    expect(disk.present.has(failKey)).toBe(true);
    const alert = logs.find((line) => line.includes('删对象失败'));
    expect(alert).toBeDefined();
    expect(alert).toContain(ids[0]);
    expect(alert).toContain(failKey);
    expect(logs.join('\n')).not.toContain(FILENAME);
    expect(logs.join('\n')).not.toContain('hs-s3-owner-');
  }, TIMEOUT);

  test('验收16：挂在单上的文件不动；未到期的文件不动', async ({ app, connection }) => {
    const knex = await connection.client<Knex>();
    const n = configOf(app).orphanRetentionDays;
    const attachedKey = `fqc-feedback/hs-s3-${marker()}/attached`;
    const notDueKey = `fqc-feedback/hs-s3-${marker()}/notdue`;
    const disk = fakeObjects([attachedKey, notDueKey]);
    await addFiles(knex, [
      { key: attachedKey, createdAt: new Date(NOW.getTime() - 400 * DAY), feedbackId: `hs-s3-msg-${marker()}` },
      { key: notDueKey, createdAt: new Date(NOW.getTime() - (n - 2) * DAY) },
    ]);

    const counts = await runScan(connection, app, disk.store);
    expect(counts.orphanDeleted).toBe(0);
    expect(disk.removed).toEqual([]);
    expect(await rowOf(knex, attachedKey)).toBeDefined();
    expect(await rowOf(knex, notDueKey)).toBeDefined();
  }, TIMEOUT);

  test('验收18：真跑一次的操作记录计数与删除数一致，且没有文件名与上传人', async ({
    app, connection,
  }) => {
    const knex = await connection.client<Knex>();
    const key = `fqc-feedback/hs-s3-${marker()}/counted`;
    const disk = fakeObjects([key]);
    await addFiles(knex, [
      { key, createdAt: new Date(NOW.getTime() - 30 * DAY) },
    ]);

    const counts = await runScan(connection, app, disk.store);
    expect(counts.orphanDeleted).toBe(1);

    const rows = await knex('operation_logs')
      .where({ doc_type: 'fqc', action: 'cleanup' })
      .orderBy('at', 'desc');
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const row = rows[0];
    expect(row.actor_id).toBe('system');
    expect(row.actor_name).toBe('system');
    expect(row.request_id).toContain('feedback-file-cleanup');
    const summary = JSON.parse(String(row.change_summary)) as {
      changed: { field: string; after?: number | boolean }[];
    };
    const after = Object.fromEntries(
      summary.changed.map((entry) => [entry.field, entry.after]),
    );
    expect(after.orphanDeleted).toBe(counts.orphanDeleted);
    expect(after.discardedPurged).toBe(counts.discardedPurged);
    expect(after.skipped).toBe(counts.skipped);
    expect(after.dryRun).toBe(false);
    // 留痕里没有文件名、上传人标识或任何人员信息。
    const raw = JSON.stringify(row);
    expect(raw).not.toContain(FILENAME);
    expect(raw).not.toContain('hs-s3-owner-');
    expect(raw).not.toContain('客户张三');
  }, TIMEOUT);
});

describe('批量上限：配置 cleanupBatchSize = 2', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config: {
      ...BASE_CONFIG,
      feedbackFiles: { cleanupBatchSize: 2 },
    },
  });

  test('验收15：一跑只处理一批，第二跑处理剩下的；每删一个对象一行带标识的日志且不含文件名', async ({
    app, connection,
  }) => {
    const knex = await connection.client<Knex>();
    expect(configOf(app).cleanupBatchSize).toBe(2);
    const keys = Array.from(
      { length: 5 },
      () => `fqc-feedback/hs-s3-${marker()}/batch`,
    );
    const disk = fakeObjects(keys);
    const ids = await addFiles(
      knex,
      keys.map((key, index) => ({
        key,
        createdAt: new Date(NOW.getTime() - (30 + index) * DAY),
      })),
    );

    const firstLog: string[] = [];
    const first = await runScan(connection, app, disk.store, (message) => firstLog.push(message));
    expect(first.orphanDeleted).toBe(2);
    expect(first.remaining).toBe(3);
    const deletedLines = firstLog.filter((line) => line.includes('已清理 '));
    expect(deletedLines).toHaveLength(2);
    // 每行带一个文件标识（这里就是写进文件表的 id），候选按 createdAt 从早到晚。
    expect(deletedLines[0]).toContain(ids[4]);
    expect(deletedLines[1]).toContain(ids[3]);
    // 日志带的是文件标识，不是人起的文件名。
    expect(firstLog.join('\n')).not.toContain(FILENAME);

    const secondLog: string[] = [];
    const second = await runScan(connection, app, disk.store, (message) => secondLog.push(message));
    expect(second.orphanDeleted).toBe(2);
    expect(second.remaining).toBe(1);
    const third = await runScan(connection, app, disk.store);
    expect(third.orphanDeleted).toBe(1);
    expect(third.remaining).toBe(0);
    expect(disk.removed).toHaveLength(5);

    const left = await knex('fqc_feedback_files').whereIn('key', keys);
    expect(left).toHaveLength(0);
  }, TIMEOUT);
});

describe('试运行：配置 cleanupDryRun = true', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config: {
      ...BASE_CONFIG,
      feedbackFiles: { cleanupDryRun: true },
    },
  });

  test('验收17：同样的候选一个都不删、盘上一个字节不动，日志有清单，操作记录标明试运行', async ({
    app, connection,
  }) => {
    const knex = await connection.client<Knex>();
    const key = `fqc-feedback/hs-s3-${marker()}/dry`;
    const disk = fakeObjects([key]);
    await addFiles(knex, [
      { key, createdAt: new Date(NOW.getTime() - 30 * DAY) },
    ]);

    const logs: string[] = [];
    const counts = await runScan(connection, app, disk.store, (message) => logs.push(message));

    expect(counts.orphanDeleted).toBe(0);
    expect(counts.dryRun).toBe(true);
    expect(disk.removed).toEqual([]);
    expect(disk.present.has(key)).toBe(true);
    expect(await rowOf(knex, key)).toBeDefined();
    expect(logs.some((line) => line.includes('将清理') && line.includes('未挂单'))).toBe(true);
    expect(logs.join('\n')).not.toContain(FILENAME);

    const rows = await knex('operation_logs')
      .where({ doc_type: 'fqc', action: 'cleanup' })
      .orderBy('at', 'desc');
    const summary = JSON.parse(String(rows[0].change_summary)) as {
      changed: { field: string; after?: number | boolean }[];
    };
    const after = Object.fromEntries(summary.changed.map((e) => [e.field, e.after]));
    expect(after.dryRun).toBe(true);
    expect(after.orphanDeleted).toBe(0);
  }, TIMEOUT);
});

describe('保留天数取配置：orphanRetentionDays = 1', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config: {
      ...BASE_CONFIG,
      feedbackFiles: { orphanRetentionDays: 1 },
    },
  });

  test('验收12配置：改成 1 天，原本未到期的文件也被清', async ({ app, connection }) => {
    const knex = await connection.client<Knex>();
    expect(configOf(app).orphanRetentionDays).toBe(1);
    const key = `fqc-feedback/hs-s3-${marker()}/shortdays`;
    const disk = fakeObjects([key]);
    // 默认 7 天时这是未到期的；配置 1 天时就是到期的。
    await addFiles(knex, [
      { key, createdAt: new Date(NOW.getTime() - 3 * DAY) },
    ]);

    const counts = await runScan(connection, app, disk.store);
    expect(counts.orphanDeleted).toBe(1);
    expect(await rowOf(knex, key)).toBeUndefined();
  }, TIMEOUT);
});

/** S4：丢弃单的附件——清内容、行留在并记 purgedAt。消息与文件都是编造数据。 */
async function addMessage(
  knex: Knex,
  options: {
    readonly id: string;
    readonly status: 'open' | 'discarded';
    readonly discardedAt: Date | null;
    readonly at: Date;
  },
): Promise<void> {
  await knex('fqc_messages').insert({
    id: options.id,
    channel: 'web',
    content: 'r008-s4 丢弃单',
    raw_content_type: 'text',
    received_at: options.at,
    status: options.status,
    discarded_at: options.discardedAt,
    created_at: options.at,
    updated_at: options.at,
  });
}

describe('默认配置：丢弃单满 90 天清内容', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config: BASE_CONFIG,
  });

  test('验收19：满 90 天清内容（行在、purgedAt 有值、对象没了）；89 天与未丢弃的不动', async ({
    app, connection,
  }) => {
    const knex = await connection.client<Knex>();
    expect(configOf(app).discardedRetentionDays).toBe(90);
    const n = configOf(app).discardedRetentionDays;
    const freshKey = `fqc-feedback/hs-s3-${marker()}/disc-fresh`;
    const dueKey = `fqc-feedback/hs-s3-${marker()}/disc-due`;
    const openKey = `fqc-feedback/hs-s3-${marker()}/disc-open`;
    const disk = fakeObjects([freshKey, dueKey, openKey]);
    const at = new Date(NOW.getTime() - 120 * DAY);
    const freshMsg = `hs-s3-msg-${marker()}-fresh`;
    const dueMsg = `hs-s3-msg-${marker()}-due`;
    const openMsg = `hs-s3-msg-${marker()}-open`;
    await addMessage(knex, {
      id: freshMsg, status: 'discarded',
      discardedAt: new Date(NOW.getTime() - (n - 1) * DAY), at,
    });
    await addMessage(knex, {
      id: dueMsg, status: 'discarded',
      discardedAt: new Date(NOW.getTime() - (n + 1) * DAY), at,
    });
    await addMessage(knex, {
      id: openMsg, status: 'open',
      discardedAt: new Date(NOW.getTime() - 400 * DAY), at,
    });
    const ids = await addFiles(knex, [
      { key: freshKey, createdAt: at, feedbackId: freshMsg },
      { key: dueKey, createdAt: at, feedbackId: dueMsg },
      { key: openKey, createdAt: at, feedbackId: openMsg },
    ]);

    const logs: string[] = [];
    const counts = await runScan(connection, app, disk.store, (line) => logs.push(line));

    expect(counts.discardedPurged).toBe(1);
    const freshRow = await rowOf(knex, freshKey);
    const dueRow = await rowOf(knex, dueKey);
    expect(freshRow?.purged_at).toBeNull();
    expect(await rowOf(knex, openKey)).toBeDefined();
    expect((await rowOf(knex, openKey)).purged_at).toBeNull();
    // 清的是内容，不是行：行还在、purgedAt 记上时间、盘上对象没了。
    expect(dueRow).toBeDefined();
    expect(dueRow.purged_at).not.toBeNull();
    expect(disk.present.has(dueKey)).toBe(false);
    expect(disk.removed).toEqual([dueKey]);
    expect(disk.present.has(freshKey)).toBe(true);
    expect(disk.present.has(openKey)).toBe(true);
    expect(logs.join('\n')).toContain(ids[1]);
    expect(logs.join('\n')).not.toContain(FILENAME);
  }, TIMEOUT);

  test('验收19：未挂单一支不受丢弃单一支影响，两支各自计数', async ({
    app, connection,
  }) => {
    const knex = await connection.client<Knex>();
    const orphanKey = `fqc-feedback/hs-s3-${marker()}/orphan`;
    const discardedKey = `fqc-feedback/hs-s3-${marker()}/disc`;
    const disk = fakeObjects([orphanKey, discardedKey]);
    const at = new Date(NOW.getTime() - 120 * DAY);
    const msgId = `hs-s3-msg-${marker()}-both`;
    await addMessage(knex, {
      id: msgId, status: 'discarded', discardedAt: new Date(NOW.getTime() - 100 * DAY), at,
    });
    await addFiles(knex, [
      { key: orphanKey, createdAt: new Date(NOW.getTime() - 30 * DAY) },
      { key: discardedKey, createdAt: at, feedbackId: msgId },
    ]);

    const counts = await runScan(connection, app, disk.store);
    expect(counts.orphanDeleted).toBe(1);
    expect(counts.discardedPurged).toBe(1);
    expect(await rowOf(knex, orphanKey)).toBeUndefined();
    const kept = await rowOf(knex, discardedKey);
    expect(kept).toBeDefined();
    expect(kept.purged_at).not.toBeNull();
    expect(disk.removed.sort()).toEqual([discardedKey, orphanKey].sort());
  }, TIMEOUT);
});

describe('丢弃保留期取配置：discardedRetentionDays = 10', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config: {
      ...BASE_CONFIG,
      feedbackFiles: { discardedRetentionDays: 10 },
    },
  });

  test('验收19配置：改成 10 天，丢弃 11 天的被清', async ({ app, connection }) => {
    const knex = await connection.client<Knex>();
    expect(configOf(app).discardedRetentionDays).toBe(10);
    const key = `fqc-feedback/hs-s3-${marker()}/disc-11`;
    const disk = fakeObjects([key]);
    const at = new Date(NOW.getTime() - 20 * DAY);
    const msgId = `hs-s3-msg-${marker()}-11`;
    await addMessage(knex, {
      id: msgId, status: 'discarded', discardedAt: new Date(NOW.getTime() - 11 * DAY), at,
    });
    await addFiles(knex, [{ key, createdAt: at, feedbackId: msgId }]);

    const counts = await runScan(connection, app, disk.store);
    expect(counts.discardedPurged).toBe(1);
    expect((await rowOf(knex, key)).purged_at).not.toBeNull();
  }, TIMEOUT);
});

describe('试运行对丢弃单一支同样生效', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config: {
      ...BASE_CONFIG,
      feedbackFiles: { cleanupDryRun: true, discardedRetentionDays: 10 },
    },
  });

  test('验收19试运行：丢弃候选只出清单，行与对象都不动', async ({ app, connection }) => {
    const knex = await connection.client<Knex>();
    const key = `fqc-feedback/hs-s3-${marker()}/disc-dry`;
    const disk = fakeObjects([key]);
    const at = new Date(NOW.getTime() - 20 * DAY);
    const msgId = `hs-s3-msg-${marker()}-dry`;
    await addMessage(knex, {
      id: msgId, status: 'discarded', discardedAt: new Date(NOW.getTime() - 30 * DAY), at,
    });
    await addFiles(knex, [{ key, createdAt: at, feedbackId: msgId }]);

    const logs: string[] = [];
    const counts = await runScan(connection, app, disk.store, (line) => logs.push(line));
    expect(counts.discardedPurged).toBe(0);
    expect(counts.dryRun).toBe(true);
    expect(disk.removed).toEqual([]);
    expect(disk.present.has(key)).toBe(true);
    const row = await rowOf(knex, key);
    expect(row).toBeDefined();
    expect(row.purged_at).toBeNull();
    expect(logs.some((line) => line.includes('将清理') && line.includes(msgId))).toBe(true);
  }, TIMEOUT);
});

describe('两支合计批量上限：cleanupBatchSize = 2', () => {
  const test = createAppTest({
    createServer: createStandaloneServer,
    scope: 'test',
    config: {
      ...BASE_CONFIG,
      feedbackFiles: { cleanupBatchSize: 2, discardedRetentionDays: 10 },
    },
  });

  test('验收19批量：未挂单与丢弃单合计每跑至多一批', async ({ app, connection }) => {
    const knex = await connection.client<Knex>();
    expect(configOf(app).cleanupBatchSize).toBe(2);
    const orphanKeys = Array.from({ length: 3 }, () => `fqc-feedback/hs-s3-${marker()}/orphan`);
    const discKeys = Array.from({ length: 3 }, () => `fqc-feedback/hs-s3-${marker()}/disc`);
    const disk = fakeObjects([...orphanKeys, ...discKeys]);
    const at = new Date(NOW.getTime() - 120 * DAY);
    for (const [index, key] of discKeys.entries()) {
      const msgId = `hs-s3-msg-${marker()}-${index}`;
      await addMessage(knex, {
        id: msgId, status: 'discarded', discardedAt: new Date(NOW.getTime() - 30 * DAY), at,
      });
      await addFiles(knex, [{ key, createdAt: at, feedbackId: msgId }]);
    }
    await addFiles(knex, orphanKeys.map((key) => ({
      key, createdAt: new Date(NOW.getTime() - 30 * DAY),
    })));

    const first = await runScan(connection, app, disk.store);
    expect(first.orphanDeleted + first.discardedPurged).toBeLessThanOrEqual(2);
    expect(disk.removed).toHaveLength(2);
    const second = await runScan(connection, app, disk.store);
    const third = await runScan(connection, app, disk.store);
    expect(disk.removed).toHaveLength(6);
    expect(first.orphanDeleted + second.orphanDeleted + third.orphanDeleted).toBe(3);
    expect(first.discardedPurged + second.discardedPurged + third.discardedPurged).toBe(3);
  }, TIMEOUT);
});
