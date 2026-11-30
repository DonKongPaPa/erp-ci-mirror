import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';

/**
 * R-008 追加：`doc_files` 未绑定文件的清理扫描。
 *
 * 照 S3 的做法：没有 HTTP、只读文件表的 id / disk / storage_key / owner_id /
 * created_at；先带条件认领行（owner_id 仍为空、且已过保留期），认领成功才删对象。
 * 对象已经不在盘上算删成功；盘上真出错只记告警，不回滚行、不中断整批。
 * 接收 now，不读真实时钟；调度器每天调一次，测试直接调。
 */
export const DOC_FILE_CLEANUP_JOB = 'app.doc-file-cleanup';
export const DOC_FILE_CLEANUP_JOB_NAME = 'scan';
export const DOC_FILE_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** 每天固定钟点的起始锚点；固定值让重启前后规则逐字段相同。 */
export const DOC_FILE_CLEANUP_ANCHOR = new Date('2026-01-01T18:30:00.000Z');

export interface DocFileCleanupObjectStore {
  exists(disk: string, key: string): Promise<boolean>;
  remove(disk: string, key: string): Promise<void>;
}

export interface DocFileCleanupConfig {
  readonly retentionDays: number;
  readonly batchSize: number;
  readonly dryRun: boolean;
}

export interface DocFileCleanupCounts {
  readonly deleted: number;
  readonly skipped: number;
  readonly dryRun: boolean;
  readonly remaining: number;
}

export interface ScanDocFileCleanupOptions {
  readonly connection: DatabaseConnection;
  readonly now: Date;
  readonly config: DocFileCleanupConfig;
  readonly objects: DocFileCleanupObjectStore;
  readonly log?: (message: string) => void;
  /**
   * 测试钩子：候选查出之后、认领之前调用，用模拟「这期间被挂到单据上」。
   * 生产不传。
   */
  readonly afterCandidates?: (ids: readonly string[]) => Promise<void>;
}

interface Candidate {
  readonly id: string;
  readonly disk: string;
  readonly storage_key: string;
  readonly created_at: string | Date;
}

export async function scanDocFileCleanup({
  connection,
  now,
  config,
  objects,
  log = () => {},
  afterCandidates,
}: ScanDocFileCleanupOptions): Promise<DocFileCleanupCounts> {
  const knex = await connection.client<Knex>();
  const cutoff = new Date(
    now.getTime() - config.retentionDays * 24 * 60 * 60 * 1000,
  );
  const candidates = (await knex('doc_files')
    .select('id', 'disk', 'storage_key', 'created_at')
    .whereNull('owner_id')
    .where('created_at', '<', cutoff)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(config.batchSize)) as Candidate[];

  await afterCandidates?.(candidates.map((candidate) => String(candidate.id)));

  let deleted = 0;
  let skipped = 0;

  for (const candidate of candidates) {
    const id = String(candidate.id);
    if (config.dryRun) {
      log(`doc-file-cleanup: 将清理 ${id} 到期=${cutoff.toISOString()}`);
      continue;
    }
    // 先带条件认领行：只有 owner_id 仍为空、且已过保留期的行才删得动。
    // 候选查出后被挂到单据上的那一行认领失败，对象一个字节都不动。
    const claimed = await knex('doc_files')
      .where({ id })
      .whereNull('owner_id')
      .where('created_at', '<', cutoff)
      .del();
    if (claimed !== 1) {
      skipped += 1;
      continue;
    }
    deleted += 1;
    const disk = String(candidate.disk);
    const key = String(candidate.storage_key);
    try {
      if (await objects.exists(disk, key)) await objects.remove(disk, key);
    } catch (error) {
      // 行已经认领删掉；盘上失败只告警，残留对象留给后续片清扫。
      log(
        `doc-file-cleanup: 盘上删除失败 disk=${disk} key=${key} id=${id} ` +
        `error=${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    deleted,
    skipped,
    dryRun: config.dryRun,
    remaining: candidates.length - deleted - skipped,
  };
}
