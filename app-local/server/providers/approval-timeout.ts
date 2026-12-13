import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import { notificationServiceToken } from '@nocobase/app-plugin-notification/server';
import { schedulerServiceToken } from '@nocobase/app-plugin-scheduler/server/tokens';
import { databaseManagerToken } from '@nocobase/db';
import { ServiceProvider } from '@nocobase/service-provider';

import { approvalNotifierToken } from '../approval-notifications.js';
import {
  APPROVAL_REMINDER_JOB,
  scanApprovalTimeouts,
} from '../approval-timeout.js';
import { lifecycleRuntimeToken } from './lifecycles.js';

/** 每小时整点扫一次；整点规则与它原来的每 60 分钟间隔等价。 */
export const APPROVAL_REMINDER_CRON = '0 * * * *';
export const APPROVAL_REMINDER_TIMEZONE = 'Asia/Shanghai';

/**
 * R-017 M4：每小时一次的扫单，排程声明给调度插件。
 *
 * 一趟做三件事：任务级超时扫描、lifecycle 的流程级触发器 sweep（自转移催办）、
 * 三十天前已结束的效果运行记录清理。业务转移与操作记录是审计，不清理。
 */
export default class ApprovalTimeoutProvider extends ServiceProvider<Application> {
  public readonly name = 'app.approval-timeout';

  public override async boot(): Promise<void> {
    const container = this.app.container;
    if (
      !container.has(databaseManagerToken) ||
      !container.has(schedulerServiceToken) ||
      !container.has(approvalNotifierToken) ||
      // 没有通知插件的应用（例如最小运行时）发不出提醒，安静跳过。
      !container.has(notificationServiceToken) ||
      !container.has(lifecycleRuntimeToken)
    ) {
      return;
    }
    const logger = container.has(loggingToken)
      ? container.resolve(loggingToken).getLogger('approval-reminder')
      : undefined;
    const log = (message: string) => {
      if (logger) logger.warn(message);
      else console.warn(message);
    };
    const database = container.resolve(databaseManagerToken);
    const notifier = container.resolve(approvalNotifierToken);
    const runtime = container.resolve(lifecycleRuntimeToken);
    const scheduler = container.resolve(schedulerServiceToken);
    scheduler.registerTarget({
      type: APPROVAL_REMINDER_JOB,
      title: '审批超时提醒',
      validate: () => ({ valid: true }),
      start: async () => {
        try {
          const connection = database.connection();
          // 没有审批表的应用按小时扫只会反复报 RepositoryError；开扫前查一次，
          // 不在注册表里就整趟跳过，也不告警。
          if (!(await connection.collections.get('approvals')))
            return { state: 'completed', outcome: 'succeeded' };
          await runtime.runTriggers();
          await scanApprovalTimeouts({
            connection,
            notifier,
            now: new Date(),
            log,
          });
          await runtime.prune({
            olderThan: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
          });
        } catch (error) {
          log(`approval-reminder: 扫单失败: ${String(error)}`);
        }
        return { state: 'completed', outcome: 'succeeded' };
      },
    });
    scheduler.defineSchedule({
      key: APPROVAL_REMINDER_JOB,
      title: '审批超时提醒',
      description:
        '每小时扫描到期的审批任务、流程级催办触发器，并清理三十天前已结束的效果运行记录。',
      schedule: {
        cron: APPROVAL_REMINDER_CRON,
        timezone: APPROVAL_REMINDER_TIMEZONE,
      },
      target: { type: APPROVAL_REMINDER_JOB, config: {} },
    });
  }
}
