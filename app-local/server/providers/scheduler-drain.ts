import type { Application } from '@nocobase/app-server/application';
import { schedulerServiceToken } from '@nocobase/app-plugin-scheduler/server/tokens';
import { ServiceProvider } from '@nocobase/service-provider';

/**
 * 调度插件 README 的关闭时序：`drain()` 要在依赖它的服务释放之前完成。
 * 插件提供者先于应用的服务提供者登记，反序关闭时它排在数据库提供者之后；
 * 这个提供者登记在应用列表的最后，反序关闭时最先执行，把 drain 提到
 * 数据库连接池销毁之前。插件提供者稍后对同一个 drain promise 再调一次，
 * 服务按契约返回同一个结果。
 */
export default class SchedulerDrainProvider extends ServiceProvider<Application> {
  readonly name = 'app.scheduler-drain';

  override async shutdown(): Promise<void> {
    const service = this.app.container.resolveIfCreated(schedulerServiceToken);
    await service?.drain();
  }
}
