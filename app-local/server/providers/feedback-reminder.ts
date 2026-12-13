import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import {
  notificationServiceToken,
  type NotificationService,
} from '@nocobase/app-plugin-notification';
import { schedulerServiceToken } from '@nocobase/app-plugin-scheduler/server/tokens';
import { databaseManagerToken } from '@nocobase/db';
import { ServiceProvider } from '@nocobase/service-provider';

import {
  FEEDBACK_REMINDER_JOB,
  scanFeedbackReminders,
  type ReminderNotifier,
} from '../feedback-reminder.js';

/**
 * 站内通知的通道名是配置里的名字，不是 channel type。三份样例配置
 * （config(.prod|.test).example.yml）都把 `inbox` 配成 `type: in-app`；
 * 通知服务按配置名查通道，写成 type 会被拒发。
 */
export const FEEDBACK_REMINDER_CHANNEL = 'inbox';
/**
 * 每天固定时刻（北京时间 02:00 = 18:00Z）的起始锚点，取 2026-01-01 那一趟。
 * 固定值有三个理由：错开工作时段；重启前后规则逐字段相同，调度器不会把
 * 下一次运行时间重置到新起点；它不是启动时刻，所以配了它就不会一启动就扫。
 * 绝不能用 `Date.now() + 间隔` —— 每次启动值都不同，频繁重启会把扫描一直往后推。
 */
export const FEEDBACK_REMINDER_ANCHOR = new Date('2026-01-01T18:00:00.000Z');
/**
 * 声明的调度规则：每天锚点的时分（北京时间 02:00 = 锚点的 18:00Z），
 * 声明式写法固定钟点，重启不会把下一次运行时间往后推。
 */
export const FEEDBACK_REMINDER_CRON = '0 2 * * *';
export const FEEDBACK_REMINDER_TIMEZONE = 'Asia/Shanghai';
/** 关进程时等在途扫描的上限；通知服务挂住会无限拖住关闭。 */
export const SHUTDOWN_IDLE_TIMEOUT_MS = 60 * 1000;

/** 把通知服务的接口收窄成扫描函数需要的两件事；收件人解析留在服务端。 */
function toNotifier(notifications: NotificationService): ReminderNotifier {
  return {
    async send(message) {
      const result = await notifications.send({
        idempotencyKey: message.idempotencyKey,
        source: { type: 'feedback-reminder' },
        messages: {
          [FEEDBACK_REMINDER_CHANNEL]: {
            to: message.to,
            title: message.title,
            body: message.body,
            target: message.target,
          },
        },
      });
      return { status: result.status, updatedAt: new Date().toISOString() };
    },
    async getByIdempotencyKey(key) {
      const snapshot = await notifications.getByIdempotencyKey(key);
      return snapshot
        ? { status: snapshot.status, updatedAt: snapshot.updatedAt }
        : undefined;
    },
  };
}

/**
 * R-026 七天提醒的定时任务：进程内、单实例。排程声明给调度插件，
 * 每天北京时间 02:00 扫一次。调度插件的 drain 会等在途目标，但应用的
 * 服务提供者先于插件提供者关闭，所以这里仍自己等在途扫描结束再让连接池
 * 销毁，等待有上限，超时记日志放行。
 */
export default class FeedbackReminderProvider extends ServiceProvider<Application> {
  readonly name = 'app.feedback-reminder';
  private runningJobs = 0;
  private readonly idleWaiters: Array<() => void> = [];
  protected idleTimeoutMs = SHUTDOWN_IDLE_TIMEOUT_MS;
  private log: (message: string) => void = (message) => console.warn(message);

  override async boot(): Promise<void> {
    const container = this.app.container;
    if (
      !container.has(databaseManagerToken) ||
      !container.has(schedulerServiceToken) ||
      !container.has(notificationServiceToken)
    )
      return;
    const logger = container.has(loggingToken)
      ? container.resolve(loggingToken).getLogger('feedback-reminder')
      : undefined;
    if (logger) {
      this.log = (message) =>
        logger.warn({ event: 'feedback-reminder' }, message);
    }
    const database = container.resolve(databaseManagerToken);
    const notifications = container.resolve(notificationServiceToken);
    const scheduler = container.resolve(schedulerServiceToken);
    scheduler.registerTarget({
      type: FEEDBACK_REMINDER_JOB,
      title: '反馈七天提醒',
      validate: () => ({ valid: true }),
      start: async () => {
        this.runningJobs += 1;
        try {
          await scanFeedbackReminders({
            connection: database.connection(),
            notifier: toNotifier(notifications),
            now: new Date(),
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
      key: FEEDBACK_REMINDER_JOB,
      title: '反馈七天提醒',
      description: '每天扫描超过七天未处理的反馈单，给处理人发一条站内提醒。',
      schedule: {
        cron: FEEDBACK_REMINDER_CRON,
        timezone: FEEDBACK_REMINDER_TIMEZONE,
      },
      target: { type: FEEDBACK_REMINDER_JOB, config: {} },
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
          `feedback-reminder: 关闭时等在途扫描超过 ${this.idleTimeoutMs}ms，放行`,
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
