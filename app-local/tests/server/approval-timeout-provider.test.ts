// @vitest-environment node
import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import { notificationServiceToken } from '@nocobase/app-plugin-notification/server';
import { schedulerServiceToken } from '@nocobase/app-plugin-scheduler/server/tokens';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import { ServiceContainer } from '@nocobase/service-provider';
import { describe, expect, it, vi } from 'vitest';

import { approvalNotifierToken } from '../../server/approval-notifications.js';
import {
  APPROVAL_REMINDER_JOB,
  scanApprovalTimeouts,
} from '../../server/approval-timeout.js';
import ApprovalTimeoutProvider from '../../server/providers/approval-timeout.js';
import { lifecycleRuntimeToken } from '../../server/providers/lifecycles.js';
import {
  executionContext,
  fakeScheduler,
} from '../helpers/fake-scheduler.js';

/**
 * R-017 M4：定时扫单的声明与「没有 approvals 集合」的应用安静跳过。
 * 假调度服务把 provider 登记的处理函数交给测试手动触发，跑的是真实的
 * boot 与声明后的入口接线。
 */
vi.mock('../../server/approval-timeout.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../server/approval-timeout.js')>();
  return {
    ...actual,
    default: actual.default,
    scanApprovalTimeouts: vi.fn(async () => 0),
  };
});

const scan = vi.mocked(scanApprovalTimeouts);

function buildProvider(withApprovals: boolean) {
  const container = new ServiceContainer();
  const warn = vi.fn();
  const collectionsGet = vi.fn(async (_name: string) =>
    withApprovals ? { name: 'approvals' } : undefined,
  );
  const connection = { collections: { get: collectionsGet } };
  container.instance(
    databaseManagerToken,
    { connection: () => connection } as unknown as DatabaseManager,
  );
  container.instance(notificationServiceToken, {} as never);
  container.instance(approvalNotifierToken, { notify: vi.fn() } as never);
  const runtime = {
    runTriggers: vi.fn(async () => {}),
    prune: vi.fn(async () => {}),
  };
  container.instance(lifecycleRuntimeToken, runtime as never);
  container.instance(loggingToken, { getLogger: () => ({ warn }) } as never);
  const scheduler = fakeScheduler();
  container.instance(schedulerServiceToken, scheduler.service);
  const provider = new ApprovalTimeoutProvider({
    container,
    appName: 'approval-timeout-provider-test',
  } as unknown as Application);
  return { provider, scheduler, collectionsGet, runtime, warn };
}

/** 声明后的入口：真实调度器到点调用的就是这个函数。 */
function start(scheduler: ReturnType<typeof fakeScheduler>) {
  const target = scheduler.targets.get(APPROVAL_REMINDER_JOB);
  if (!target) throw new Error('审批超时提醒没有登记处理函数');
  return target.start({}, executionContext());
}

describe('approval timeout provider', () => {
  it('向调度插件声明 app.approval-reminder：每小时整点，Asia/Shanghai', async () => {
    const { provider, scheduler } = buildProvider(true);
    await provider.boot();

    expect(scheduler.definitions).toEqual([
      {
        key: 'app.approval-reminder',
        title: '审批超时提醒',
        description: expect.any(String),
        schedule: { cron: '0 * * * *', timezone: 'Asia/Shanghai' },
        target: { type: 'app.approval-reminder', config: {} },
      },
    ]);
    expect(scheduler.targets.has('app.approval-reminder')).toBe(true);
  });

  it('skips the whole sweep quietly when the app has no approvals collection', async () => {
    const { provider, scheduler, collectionsGet, runtime, warn } =
      buildProvider(false);
    scan.mockClear();
    await provider.boot();

    await expect(start(scheduler)).resolves.toEqual({
      state: 'completed',
      outcome: 'succeeded',
    });
    expect(collectionsGet).toHaveBeenCalledWith('approvals');
    expect(scan).not.toHaveBeenCalled();
    expect(runtime.runTriggers).not.toHaveBeenCalled();
    expect(runtime.prune).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('runs the sweep as usual when the approvals collection is present', async () => {
    const { provider, scheduler, runtime, warn } = buildProvider(true);
    scan.mockClear();
    await provider.boot();

    await expect(start(scheduler)).resolves.toEqual({
      state: 'completed',
      outcome: 'succeeded',
    });
    expect(scan).toHaveBeenCalledOnce();
    expect(runtime.runTriggers).toHaveBeenCalledOnce();
    expect(runtime.prune).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });
});
