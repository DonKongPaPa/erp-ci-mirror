import type { Application } from '@nocobase/app-server/application';
import { jobExecutorServiceToken } from '@nocobase/app-server/jobs';
import { loggingToken } from '@nocobase/app-server/logging';
import { driveManagerToken } from '@nocobase/app-server/drive';
import { databaseManagerToken } from '@nocobase/db';
import type { ScheduleExecutor } from '@nocobase/jobs';
import { ServiceProvider } from '@nocobase/service-provider';

import type { FeedbackFilesConfig } from '../config/feedback-files.js';
import {
  FEEDBACK_FILE_CLEANUP_ANCHOR,
  FEEDBACK_FILE_CLEANUP_INTERVAL_MS,
  FEEDBACK_FILE_CLEANUP_JOB,
  FEEDBACK_FILE_CLEANUP_JOB_NAME,
  scanFeedbackFileCleanup,
  type CleanupObjectStore,
} from '../feedback-file-cleanup.js';

/** 关进程时等在途扫描的上限；盘挂住会无限拖住关闭。 */
export const CLEANUP_SHUTDOWN_IDLE_TIMEOUT_MS = 60 * 1000;

type DriveLike = {
  use(name: string): {
    exists(key: string): Promise<boolean>;
    delete(key: string): Promise<unknown>;
  };
};

/**
 * R-008 S3：未挂单文件清理的定时任务，进程内、单实例，每天一次。
 *
 * 机制照 R-026 七天提醒：provider 注入 jobExecutorServiceToken，addJob({ every,
 * startDate }) 再 setup()，没有 tz 的写法。`ScheduleExecutor.shutdown()` 不等
 * 已经在跑的 handler，所以这里自己等在途扫描结束再让连接池销毁。
 */
export default class FeedbackFileCleanupProvider extends ServiceProvider<Application> {
  readonly name = FEEDBACK_FILE_CLEANUP_JOB;
  private scan?: ScheduleExecutor;
  private runningJobs = 0;
  private readonly idleWaiters: Array<() => void> = [];
  protected idleTimeoutMs = CLEANUP_SHUTDOWN_IDLE_TIMEOUT_MS;
  private log: (message: string) => void = (message) => console.warn(message);

  override async boot(): Promise<void> {
    const container = this.app.container;
    if (
      !container.has(databaseManagerToken) ||
      !container.has(jobExecutorServiceToken) ||
      !container.has(driveManagerToken)
    )
      return;
    const storage = this.app.config.get<FeedbackFilesConfig>('feedbackFiles');
    if (storage === undefined) return;

    const logger = container.has(loggingToken)
      ? container.resolve(loggingToken).getLogger('feedback-file-cleanup')
      : undefined;
    if (logger) {
      this.log = (message) =>
        logger.warn({ event: 'feedback-file-cleanup' }, message);
    }

    const database = container.resolve(databaseManagerToken);
    const drive = container.resolve(driveManagerToken) as unknown as DriveLike;
    const objects: CleanupObjectStore = {
      async exists(disk, key) {
        return await drive.use(disk).exists(key);
      },
      async remove(disk, key) {
        await drive.use(disk).delete(key);
      },
    };

    this.scan = container
      .resolve(jobExecutorServiceToken)
      .getScheduleExecutor(FEEDBACK_FILE_CLEANUP_JOB);
    await this.scan.addJob({
      name: FEEDBACK_FILE_CLEANUP_JOB_NAME,
      options: {
        every: FEEDBACK_FILE_CLEANUP_INTERVAL_MS,
        startDate: FEEDBACK_FILE_CLEANUP_ANCHOR,
      },
      payload: {},
      execute: async () => {
        this.runningJobs += 1;
        try {
          await scanFeedbackFileCleanup({
            connection: database.connection(),
            now: new Date(),
            config: {
              orphanRetentionDays: storage.orphanRetentionDays,
              discardedRetentionDays: storage.discardedRetentionDays,
              cleanupBatchSize: storage.cleanupBatchSize,
              cleanupDryRun: storage.cleanupDryRun,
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
        this.log(
          `feedback-file-cleanup: 关闭时等在途扫描超过 ${this.idleTimeoutMs}ms，放行`,
        );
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
