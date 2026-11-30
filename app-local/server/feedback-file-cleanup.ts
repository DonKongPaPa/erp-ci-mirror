import type { DatabaseConnection } from '@nocobase/db';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';

import { recordOperation } from './helpers/record-operation.js';

/**
 * R-008 S3：未挂单文件的清理扫描（验收 12–18）。
 *
 * 没有请求主体、不经 HTTP、不读文件内容和原文：只读文件表的 id / disk / key /
 * feedbackId / createdAt 五列。接收 now，不读真实时钟，调度器只负责每天调它一次；
 * 测试直接调它，不靠定时器。
 *
 * 顺序照裁决：先带条件认领行、认领成功才删对象。带条件的删行（feedback_id
 * 仍为空、且已过保留期）受影响 1 行才算认领成功；查出候选之后被挂到单上的
 * 那一行认领失败，对象一个字节都不动，不会出现「行在、对象没了」的坏附件。
 * 认领之后对象已不在盘上当作删成功；盘上真出错只记一条带标识与键的告警，
 * 不回滚行、不中断整批（残留对象的清扫留给后续片）。
 */
export const FEEDBACK_FILE_CLEANUP_JOB = 'app.feedback-file-cleanup';
export const FEEDBACK_FILE_CLEANUP_JOB_NAME = 'scan';
export const FEEDBACK_FILE_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
/**
 * 每天固定钟点的起始锚点，取 2026-01-01 那一趟（照七天提醒的写法）。
 * 固定值让重启前后规则逐字段相同，调度器不会把下一次运行时间重置。
 */
export const FEEDBACK_FILE_CLEANUP_ANCHOR = new Date('2026-01-01T18:00:00.000Z');

/** 与 R-079 既有写法一致：服务内部作业用固定的系统账号，不冒用任何人的会话。 */
export const CLEANUP_ACTOR = Object.freeze({
  actorId: 'system',
  actorName: 'system',
});

/** 盘的删除口收窄成两个方法，扫描函数不碰 Drive 的其他能力。 */
export interface CleanupObjectStore {
  exists(disk: string, key: string): Promise<boolean>;
  remove(disk: string, key: string): Promise<void>;
}

export interface CleanupConfig {
  readonly orphanRetentionDays: number;
  readonly discardedRetentionDays: number;
  readonly cleanupBatchSize: number;
  readonly cleanupDryRun: boolean;
}

export interface CleanupCounts {
  readonly orphanDeleted: number;
  readonly discardedPurged: number;
  readonly skipped: number;
  readonly dryRun: boolean;
  readonly remaining: number;
}

export interface ScanFeedbackFileCleanupOptions {
  readonly connection: DatabaseConnection;
  /** 可控时钟；扫描函数不读真实时间。 */
  readonly now: Date;
  readonly config: CleanupConfig;
  readonly objects: CleanupObjectStore;
  readonly log?: (message: string) => void;
}

interface Candidate {
  readonly id: string;
  readonly disk: string;
  readonly key: string;
  readonly createdAt: string | Date;
}

interface DiscardedCandidate {
  readonly id: string;
  readonly disk: string;
  readonly key: string;
  readonly feedbackId: string;
  readonly discardedAt: string | Date;
}

const CLEANUP_DOC_TYPE = 'fqc';
const CLEANUP_ACTION = 'cleanup';
const COUNT_FIELDS = [
  'orphanDeleted',
  'discardedPurged',
  'skipped',
  'dryRun',
  'remaining',
] as const;

/**
 * 每跑两支合计至多处理一批候选（未挂单先取，丢弃单用余下的名额）。
 * 返回这一跑的计数，供日志与操作记录共用同一份数。
 */
export async function scanFeedbackFileCleanup({
  connection,
  now,
  config,
  objects,
  log = () => {},
}: ScanFeedbackFileCleanupOptions): Promise<CleanupCounts> {
  const knex = await connection.client<Knex>();
  const cutoff = new Date(
    now.getTime() - config.orphanRetentionDays * 24 * 60 * 60 * 1000,
  );

  const candidates = (await knex('fqc_feedback_files')
    .select('id', 'disk', 'key', 'created_at as createdAt')
    .whereNull('feedback_id')
    .where('created_at', '<', cutoff)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(config.cleanupBatchSize)) as unknown as Candidate[];

  let orphanDeleted = 0;
  let skipped = 0;

  for (const candidate of candidates) {
    const id = String(candidate.id);
    if (config.cleanupDryRun) {
      // 试运行：只出清单，一个字节都不删。
      log(`feedback-file-cleanup: 将清理 ${id} 类别=未挂单 到期=${cutoff.toISOString()}`);
      continue;
    }

    // 先带条件认领行：只有 feedback_id 仍为空、且已过保留期的行才删得动。
    // 挂接与建单在同一事务里；撞上了认领失败（0 行），对象也不动。
    const claimed = await knex('fqc_feedback_files')
      .where({ id })
      .whereNull('feedback_id')
      .where('created_at', '<', cutoff)
      .del();
    if (claimed !== 1) {
      skipped += 1;
      continue;
    }
    // 认领成功，这一行已经不在；盘上出错也不回滚行、不中断整批。
    orphanDeleted += 1;

    const disk = String(candidate.disk);
    const key = String(candidate.key);
    try {
      // 对象已不在盘上（上一跑中途挂掉）当作删成功。
      if (await objects.exists(disk, key)) {
        await objects.remove(disk, key);
      }
      // 逐个指名：只记文件标识，不记文件名、内容、数量、人名。
      log(`feedback-file-cleanup: 已清理 ${id} 类别=未挂单`);
    } catch (error) {
      // 行已删、对象留在盘上：告警带标识与键，不记文件名、上传人。
      log(`feedback-file-cleanup: 删对象失败 ${id} key=${key}: ${String(error)}`);
    }
  }

  // 丢弃单一支：未挂单先取，余下的名额给这一支，两支合计不超过一个批量。
  const discardedCutoff = new Date(
    now.getTime() - config.discardedRetentionDays * 24 * 60 * 60 * 1000,
  );
  const budget = config.cleanupBatchSize - candidates.length;
  const discarded: DiscardedCandidate[] = budget > 0
    ? (await knex('fqc_feedback_files as f')
        .innerJoin('fqc_messages as m', 'f.feedback_id', 'm.id')
        .select(
          'f.id as id',
          'f.disk as disk',
          'f.key as key',
          'f.feedback_id as feedbackId',
          'm.discarded_at as discardedAt',
        )
        .where('m.status', 'discarded')
        .where('m.discarded_at', '<', discardedCutoff)
        .whereNull('f.purged_at')
        .orderBy('m.discarded_at', 'asc')
        .orderBy('f.id', 'asc')
        .limit(budget)
    ) as DiscardedCandidate[]
    : [];

  let discardedPurged = 0;
  for (const candidate of discarded) {
    const id = String(candidate.id);
    const feedbackId = String(candidate.feedbackId);
    if (config.cleanupDryRun) {
      log(
        `feedback-file-cleanup: 将清理 ${id} 单=${feedbackId} 类别=丢弃单 到期=${discardedCutoff.toISOString()}`,
      );
      continue;
    }

    // 先带条件认领：行留着，只写 purgedAt；仍挂在丢弃单上、且未清过的才认领得到。
    // 恢复已丢弃的单之后 status 不再是 discarded，这里就认领不到，内容保住。
    const claimed = await knex('fqc_feedback_files')
      .where({ id })
      .whereNull('purged_at')
      .whereIn(
        'feedback_id',
        knex('fqc_messages').select('id').where({ status: 'discarded' }),
      )
      .update({ purged_at: now });
    if (claimed !== 1) {
      skipped += 1;
      continue;
    }
    discardedPurged += 1;

    const disk = String(candidate.disk);
    const key = String(candidate.key);
    try {
      if (await objects.exists(disk, key)) {
        await objects.remove(disk, key);
      }
      log(`feedback-file-cleanup: 已清理 ${id} 单=${feedbackId} 类别=丢弃单`);
    } catch (error) {
      // 行已记清除、对象留在盘上：告警带标识与键，不回滚、不中断整批。
      log(
        `feedback-file-cleanup: 删对象失败 ${id} key=${key} 类别=丢弃单: ${String(error)}`,
      );
    }
  }

  const remainingRow = await knex('fqc_feedback_files')
    .whereNull('feedback_id')
    .where('created_at', '<', cutoff)
    .count<{ count: string | number }[]>({ count: '*' })
    .first();
  const remainingDiscardedRow = await knex('fqc_feedback_files as f')
    .innerJoin('fqc_messages as m', 'f.feedback_id', 'm.id')
    .where('m.status', 'discarded')
    .where('m.discarded_at', '<', discardedCutoff)
    .whereNull('f.purged_at')
    .count<{ count: string | number }[]>({ count: '*' })
    .first();
  const remaining =
    Number(remainingRow?.count ?? 0) + Number(remainingDiscardedRow?.count ?? 0);
  log(
    `feedback-file-cleanup: 剩余候选 未挂单=${String(remainingRow?.count ?? 0)} 丢弃单=${String(remainingDiscardedRow?.count ?? 0)}`,
  );

  const counts: CleanupCounts = {
    orphanDeleted,
    discardedPurged,
    skipped,
    dryRun: config.cleanupDryRun,
    remaining,
  };

  // 每一跑一条操作记录，只记计数，不记文件名、上传人、客户。
  await recordOperation(knex, CLEANUP_ACTOR, {
    docType: CLEANUP_DOC_TYPE,
    docId: null,
    docNo: null,
    action: CLEANUP_ACTION,
    changeSummary: {
      changed: COUNT_FIELDS.map((field) => ({
        field,
        after: counts[field],
      })),
    },
    requestId: `feedback-file-cleanup:${randomUUID()}`,
    whitelist: [...COUNT_FIELDS],
    sensitiveFields: [],
  });

  return counts;
}
