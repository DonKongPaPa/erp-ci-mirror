import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import { driveManagerToken } from '@nocobase/app-server/drive';
import { schedulerServiceToken } from '@nocobase/app-plugin-scheduler/server/tokens';
import { databaseManagerToken } from '@nocobase/db';
import { ServiceProvider } from '@nocobase/service-provider';

import type { FeedbackFilesConfig } from '../config/feedback-files.js';
import {
  FEEDBACK_FILE_CLEANUP_JOB,
  scanFeedbackFileCleanup,
  type CleanupObjectStore,
} from '../feedback-file-cleanup.js';

/** 关进程时等在途扫描的上限；盘挂住会无限拖住关闭。 */
export const CLEANUP_SHUTDOWN_IDLE_TIMEOUT_MS = 60 * 1000;

/** 每天锚点的时分（北京时间 02:00 = 原锚点的 18:00Z）。 */
export const FEEDBACK_FILE_CLEANUP_CRON = '0 2 * * *';
export const FEEDBACK_FILE_CLEANUP_TIMEZONE = 'Asia/Shanghai';

type DriveLike = {
  use(name: string): {
    exists(key: string): Promise<boolean>;
    delete(key: string): Promise<unknown>;
  };
};

/**
 * R-008 S3：未挂单文件清理的定时任务，进程内、单实例。排程声明给调度插件，
 * 每天北京时间 02:00 扫一次。调度插件的 drain 会等在途目标，但应用的
 * 服务提供者先于插件提供者关闭，所以这里仍自己等在途扫描结束再让连接池销毁。
 */
export default class FeedbackFileCleanupProvider extends ServiceProvider<Application> {
  readonly name = FEEDBACK_FILE_CLEANUP_JOB;
  private runningJobs = 0;
  private readonly idleWaiters: Array<() => void> = [];
  protected idleTimeoutMs = CLEANUP_SHUTDOWN_IDLE_TIMEOUT_MS;
  private log: (message: string) => void = (message) => console.warn(message);

  override async boot(): Promise<void> {
    const container = this.app.container;
    if (
      !container.has(databaseManagerToken) ||
      !container.has(schedulerServiceToken) ||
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

    const scheduler = container.resolve(schedulerServiceToken);
    scheduler.registerTarget({
      type: FEEDBACK_FILE_CLEANUP_JOB,
      title: '反馈附件清理',
      validate: () => ({ valid: true }),
      start: async () => {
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
        return { state: 'completed', outcome: 'succeeded' };
      },
    });
    scheduler.defineSchedule({
      key: FEEDBACK_FILE_CLEANUP_JOB,
      title: '反馈附件清理',
      description: '每天清理未挂单与已丢弃的反馈附件，保留天数与批次大小读现有配置。',
      schedule: {
        cron: FEEDBACK_FILE_CLEANUP_CRON,
        timezone: FEEDBACK_FILE_CLEANUP_TIMEZONE,
      },
      target: { type: FEEDBACK_FILE_CLEANUP_JOB, config: {} },
    });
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
    await this.whenJobsIdle();
  }
}
