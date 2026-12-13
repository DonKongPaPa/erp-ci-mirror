// @vitest-environment node
import type { Application } from '@nocobase/app-server/application';
import { schedulerServiceToken } from '@nocobase/app-plugin-scheduler/server/tokens';
import { ServiceContainer } from '@nocobase/service-provider';
import { describe, expect, it, vi } from 'vitest';

import SchedulerDrainProvider from '../../server/providers/scheduler-drain.js';
import { fakeScheduler } from '../helpers/fake-scheduler.js';

/**
 * R034-01 的关闭时序：调度插件 README 要求 drain 在依赖它的服务释放之前完成。
 * 应用的服务提供者反序关闭，这个提供者登记在最后，因此最先 drain；
 * 插件提供者稍后再调一次同一个 promise。这里钉住「调到了」与「没有服务时安静跳过」。
 */
function buildProvider(withScheduler: boolean) {
  const container = new ServiceContainer();
  const scheduler = fakeScheduler();
  const drain = vi.spyOn(scheduler.service, 'drain');
  if (withScheduler) container.instance(schedulerServiceToken, scheduler.service);
  const provider = new SchedulerDrainProvider({
    container,
    appName: 'scheduler-drain-test',
  } as unknown as Application);
  return { provider, drain };
}

describe('scheduler drain provider', () => {
  it('shutdown 调调度服务的 drain', async () => {
    const { provider, drain } = buildProvider(true);
    await expect(provider.shutdown()).resolves.toBeUndefined();
    expect(drain).toHaveBeenCalledTimes(1);
  });

  it('容器没有调度服务时安静跳过', async () => {
    const { provider, drain } = buildProvider(false);
    await expect(provider.shutdown()).resolves.toBeUndefined();
    expect(drain).not.toHaveBeenCalled();
  });
});
