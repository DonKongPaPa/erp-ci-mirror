import type { Application } from '@nocobase/app-server/application';
import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  repositoryIdempotencyToken,
  pruneMutationReceipts,
} from '@nocobase/app-server/router';
import { schedulerServiceToken } from '@nocobase/app-plugin-scheduler/server/tokens';
import { databaseManagerToken } from '@nocobase/db';
import { ServiceProvider } from '@nocobase/service-provider';
import type { Context } from 'hono';

/** 每小时整点清理一次变更回执；与它原来的每 60 分钟间隔等价。 */
export const MUTATION_RECEIPTS_JOB = 'app.mutation-receipts';
export const MUTATION_RECEIPTS_CRON = '0 * * * *';
export const MUTATION_RECEIPTS_TIMEZONE = 'Asia/Shanghai';

/** Standard data writes require an operation key; custom HTTP actions opt in explicitly. */
export default class SubmissionProvider extends ServiceProvider<Application> {
  readonly name = 'app/submission';
  /**
   * Runs the scheduler admitted before shutdown. The scheduler plugin's drain waits for
   * its target, but this application's providers shut down before the plugin's, so
   * shutdown waits here: a cleanup that still holds a connection must finish before the
   * database provider destroys the pool.
   */
  private runningJobs = 0;
  private readonly idleWaiters: Array<() => void> = [];
  override register(): void {
    this.app.container.singleton(repositoryIdempotencyToken, () => ({
      required: true,
      principal: async (context) => {
        const auth =
          (context as Context<AuthEnv>).get('auth') ??
          (await this.app.container
            .resolve(authenticationToken)
            .getSession(context.req.raw.headers, {
              disableRefresh: true,
              disableCookieCache: true,
            }));
        return auth && !auth.credential
          ? `${this.app.appName}:${auth.user.id}`
          : undefined;
      },
    }));
  }
  override async boot(): Promise<void> {
    if (
      !this.app.container.has(databaseManagerToken) ||
      !this.app.container.has(schedulerServiceToken)
    )
      return;
    const database = this.app.container.resolve(databaseManagerToken);
    const scheduler = this.app.container.resolve(schedulerServiceToken);
    scheduler.registerTarget({
      type: MUTATION_RECEIPTS_JOB,
      title: '变更回执清理',
      validate: () => ({ valid: true }),
      start: async () => {
        this.runningJobs += 1;
        try {
          await pruneMutationReceipts(database.connection());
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
      key: MUTATION_RECEIPTS_JOB,
      title: '变更回执清理',
      description: '每小时清理过期的变更回执。',
      schedule: {
        cron: MUTATION_RECEIPTS_CRON,
        timezone: MUTATION_RECEIPTS_TIMEZONE,
      },
      target: { type: MUTATION_RECEIPTS_JOB, config: {} },
    });
  }
  private whenJobsIdle(): Promise<void> {
    if (this.runningJobs === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }
  override async shutdown(): Promise<void> {
    await this.whenJobsIdle();
  }
}
