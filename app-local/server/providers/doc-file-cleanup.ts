import type { Application } from '@nocobase/app-server/application';
import { jobExecutorServiceToken } from '@nocobase/app-server/jobs';
import { loggingToken } from '@nocobase/app-server/logging';
import { driveManagerToken } from '@nocobase/app-server/drive';
import { databaseManagerToken } from '@nocobase/db';
import type { ScheduleExecutor } from '@nocobase/jobs';
import { ServiceProvider } from '@nocobase/service-provider';

import type { DocFilesCleanupConfig } from '../config/doc-files.js';
import {
  DOC_FILE_CLEANUP_ANCHOR,
  DOC_FILE_CLEANUP_INTERVAL_MS,
  DOC_FILE_CLEANUP_JOB,
  DOC_FILE_CLEANUP_JOB_NAME,
  scanDocFileCleanup,
  type DocFileCleanupObjectStore,
} from '../doc-file-cleanup.js';

/** 关进程时等在途扫描的上限；盘挂住会无限拖住关闭。 */
export const DOC_FILE_CLEANUP_SHUTDOWN_TIMEOUT_MS = 60 * 1000;

type DriveLike = {
  use(name: string): {
    exists(key: string): Promise<boolean>;
    delete(key: string): Promise<unknown>;
  };
};

/**
 * R-008 追加：`doc_files` 未绑定文件清理的定时任务，进程内、单实例、每天一次。
 * 机制与反馈附件清理一致：addJob({ every, startDate })，关闭时等在途扫描结束。
 */
export default class DocFileCleanupProvider extends ServiceProvider<Application> {
  readonly name: string = DOC_FILE_CLEANUP_JOB;
  private scan?: ScheduleExecutor;
  private runningJobs = 0;
  private readonly idleWaiters: Array<() => void> = [];
  protected idleTimeoutMs = DOC_FILE_CLEANUP_SHUTDOWN_TIMEOUT_MS;
  private log: (message: string) => void = (message) => console.warn(message);

  override async boot(): Promise<void> {
    const container = this.app.container;
    if (
      !container.has(databaseManagerToken) ||
      !container.has(jobExecutorServiceToken) ||
      !container.has(driveManagerToken)
    )
      return;
    const config = this.app.config.get<DocFilesCleanupConfig>('docFiles');
    if (config === undefined) return;

    const logger = container.has(loggingToken)
      ? container.resolve(loggingToken).getLogger('doc-file-cleanup')
      : undefined;
    if (logger) {
      this.log = (message) => logger.warn({ event: 'doc-file-cleanup' }, message);
    }

    const database = container.resolve(databaseManagerToken);
    const drive = container.resolve(driveManagerToken) as unknown as DriveLike;
    const objects: DocFileCleanupObjectStore = {
      async exists(disk, key) {
        return await drive.use(disk).exists(key);
      },
      async remove(disk, key) {
        await drive.use(disk).delete(key);
      },
    };

    this.scan = container
      .resolve(jobExecutorServiceToken)
      .getScheduleExecutor(DOC_FILE_CLEANUP_JOB);
    await this.scan.addJob({
      name: DOC_FILE_CLEANUP_JOB_NAME,
      options: {
        every: DOC_FILE_CLEANUP_INTERVAL_MS,
        startDate: DOC_FILE_CLEANUP_ANCHOR,
      },
      payload: {},
      execute: async () => {
        this.runningJobs += 1;
        try {
          await scanDocFileCleanup({
            connection: database.connection(),
            now: new Date(),
            config: {
              retentionDays: config.retentionDays,
              batchSize: config.batchSize,
              dryRun: config.dryRun,
            },
            objects,
            log: this.log,
          });
        } finally {
          this.runningJobs -= 1;
          if (this.runningJobs === 0) {
            for (const resolve of this.idleWaiters.splice(0)) resolve();
          }
        }
      },
    });
    await this.scan.setup();
  }

  private whenJobsIdle(): Promise<void> {
    if (this.runningJobs === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const state: {
        timer?: ReturnType<typeof setTimeout>;
        finish?: () => void;
      } = {};
      state.finish = () => {
        if (state.timer !== undefined) clearTimeout(state.timer);
        resolve();
      };
      state.timer = setTimeout(() => {
        const index = this.idleWaiters.indexOf(state.finish!);
        if (index >= 0) this.idleWaiters.splice(index, 1);
        this.log(`doc-file-cleanup: 关闭时等在途扫描超过 ${this.idleTimeoutMs}ms，放行`);
        resolve();
      }, this.idleTimeoutMs);
      this.idleWaiters.push(state.finish);
    });
  }

  override async shutdown(): Promise<void> {
    await this.scan?.shutdown();
    await this.whenJobsIdle();
  }
}
