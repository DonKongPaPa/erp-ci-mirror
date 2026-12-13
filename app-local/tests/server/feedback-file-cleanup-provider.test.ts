// @vitest-environment node
import type { Application } from '@nocobase/app-server/application';
import { driveManagerToken } from '@nocobase/app-server/drive';
import { loggingToken } from '@nocobase/app-server/logging';
import { schedulerServiceToken } from '@nocobase/app-plugin-scheduler/server/tokens';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import { createJobExecutorService, type ScheduleJobOption } from '@nocobase/jobs';
import { ServiceContainer } from '@nocobase/service-provider';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FEEDBACK_FILE_CLEANUP_ANCHOR,
  FEEDBACK_FILE_CLEANUP_JOB,
  scanFeedbackFileCleanup,
  type ScanFeedbackFileCleanupOptions,
} from '../../server/feedback-file-cleanup.js';
import FeedbackFileCleanupProvider from '../../server/providers/feedback-file-cleanup.js';
import {
  executionContext,
  fakeScheduler,
} from '../helpers/fake-scheduler.js';

/**
 * R-008 S3 的排程与收尾：声明给调度插件的 key / 标题 / cron / 时区、配置接线、
 * 以及应用的服务提供者先于调度插件关闭时，provider 自己补的在途扫描等待。
 * 假调度服务让测试从「声明后的入口」触发处理函数，门让「在途」是真的前置条件。
 */
vi.mock('../../server/feedback-file-cleanup.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../server/feedback-file-cleanup.js')>();
  return { ...actual, scanFeedbackFileCleanup: vi.fn() };
});
const scan = vi.mocked(scanFeedbackFileCleanup);

function buildProvider(
  overrides: {
    drive?: boolean;
    logger?: boolean;
    scheduler?: boolean;
    config?: Partial<{
      orphanRetentionDays: number;
      cleanupBatchSize: number;
      cleanupDryRun: boolean;
    }>;
  } = {},
) {
  const container = new ServiceContainer();
  const warn = vi.fn();
  const connection = { label: 'cleanup-connection' };
  const connectionOf = vi.fn(() => connection);
  container.instance(
    databaseManagerToken,
    { connection: connectionOf } as unknown as DatabaseManager,
  );
  const scheduler = fakeScheduler();
  if (overrides.scheduler !== false) {
    container.instance(schedulerServiceToken, scheduler.service);
  }
  if (overrides.drive !== false) {
    container.instance(driveManagerToken, {
      use: () => ({ exists: async () => false, delete: async () => {} }),
    } as never);
  }
  if (overrides.logger) {
    container.instance(loggingToken, { getLogger: () => ({ warn }) } as never);
  }
  const provider = new FeedbackFileCleanupProvider({
    container,
    config: {
      get: (key: string) =>
        key === 'feedbackFiles'
          ? {
              orphanRetentionDays: 7,
              cleanupBatchSize: 500,
              cleanupDryRun: false,
              ...overrides.config,
            }
          : undefined,
    },
    appName: 'test-app',
  } as unknown as Application);
  return { provider, scheduler, connection, connectionOf, warn };
}

/** 声明后的入口：真实调度器到点调用的就是这个函数。 */
function start(scheduler: ReturnType<typeof fakeScheduler>) {
  const target = scheduler.targets.get(FEEDBACK_FILE_CLEANUP_JOB);
  if (!target) throw new Error('反馈附件清理没有登记处理函数');
  return target.start({}, executionContext());
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function outcomeOf<T>(
  promise: Promise<T>,
  windowMs: number,
): Promise<'fulfilled' | 'rejected' | 'pending'> {
  return Promise.race([
    promise.then(
      () => 'fulfilled' as const,
      () => 'rejected' as const,
    ),
    sleep(windowMs).then(() => 'pending' as const),
  ]);
}

function gate() {
  let release!: () => void;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, open: () => release() };
}

async function bootDefinition() {
  const { provider, scheduler } = buildProvider();
  await provider.boot();
  expect(scheduler.definitions).toHaveLength(1);
  return scheduler.definitions[0];
}

async function runsAcrossRestart(
  options: ScheduleJobOption,
): Promise<readonly [number | undefined, number | undefined]> {
  const dir = await mkdtemp(resolve(tmpdir(), 'r008-s3-jobs-'));
  const bootAndRead = async () => {
    const service = createJobExecutorService(undefined, {
      appName: 'r008-s3-test',
      storagePath: dir,
    });
    const executor = service.getScheduleExecutor(FEEDBACK_FILE_CLEANUP_JOB);
    await executor.addJob({
      name: 'scan',
      options,
      payload: {},
      execute: async () => {},
    });
    await executor.setup({ consume: false });
    const job = await executor.getJob('scan');
    await executor.shutdown();
    await service.shutdown();
    return job?.nextRunAt?.getTime();
  };
  try {
    return [await bootAndRead(), await bootAndRead()];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

beforeEach(() => {
  scan.mockReset();
});

describe('boot()：清理任务的声明', () => {
  it('向调度插件声明 app.feedback-file-cleanup：每天锚点的时分，Asia/Shanghai', async () => {
    const { provider, scheduler } = buildProvider();
    await provider.boot();

    expect(scheduler.definitions).toEqual([
      {
        key: 'app.feedback-file-cleanup',
        title: '反馈附件清理',
        description: expect.any(String),
        schedule: { cron: '0 2 * * *', timezone: 'Asia/Shanghai' },
        target: { type: 'app.feedback-file-cleanup', config: {} },
      },
    ]);
    expect(scheduler.targets.has('app.feedback-file-cleanup')).toBe(true);
  });

  it('cron 的时分就是原锚点在北京时间上的时分', () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(FEEDBACK_FILE_CLEANUP_ANCHOR);
    const hour = parts.find((part) => part.type === 'hour')?.value;
    const minute = parts.find((part) => part.type === 'minute')?.value;
    expect([hour, minute]).toEqual(['02', '00']);
  });

  it('固定规则：重启前后声明相同，下一次运行时间不被重置', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-26T00:00:00.000Z'));
      const first = await bootDefinition();
      vi.setSystemTime(new Date('2026-11-27T00:00:00.000Z'));
      const second = await bootDefinition();
      expect(second).toEqual(first);
      const [before, after] = await runsAcrossRestart({
        cron: '0 2 * * *',
        tz: 'Asia/Shanghai',
      });
      expect(before).toBeDefined();
      expect(after).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handler 把配置与盘口传给扫描函数，时钟是可读的 Date', async () => {
    const { provider, scheduler, connection, connectionOf } = buildProvider({
      config: {
        orphanRetentionDays: 3,
        discardedRetentionDays: 12,
        cleanupBatchSize: 9,
        cleanupDryRun: true,
      },
    });
    scan.mockResolvedValue({
      orphanDeleted: 0,
      discardedPurged: 0,
      skipped: 0,
      dryRun: true,
      remaining: 0,
    });
    await provider.boot();
    await expect(start(scheduler)).resolves.toEqual({
      state: 'completed',
      outcome: 'succeeded',
    });

    expect(connectionOf).toHaveBeenCalledTimes(1);
    const options = scan.mock.calls[0][0] as ScanFeedbackFileCleanupOptions;
    expect(options.connection).toBe(connection);
    expect(options.now).toBeInstanceOf(Date);
    expect(options.config).toEqual({
      orphanRetentionDays: 3,
      discardedRetentionDays: 12,
      cleanupBatchSize: 9,
      cleanupDryRun: true,
    });
    expect(typeof options.objects.exists).toBe('function');
    expect(typeof options.objects.remove).toBe('function');
  });

  it('缺盘服务时不声明任务，收尾也不炸', async () => {
    const { provider, scheduler } = buildProvider({ drive: false });
    await expect(provider.boot()).resolves.toBeUndefined();
    expect(scheduler.definitions).toEqual([]);
    expect(scheduler.targets.size).toBe(0);
    await expect(provider.shutdown()).resolves.toBeUndefined();
  });

  it('缺调度服务时不声明任务，收尾也不炸', async () => {
    const { provider, scheduler } = buildProvider({ scheduler: false });
    await expect(provider.boot()).resolves.toBeUndefined();
    expect(scheduler.definitions).toEqual([]);
    expect(scheduler.targets.size).toBe(0);
    await expect(provider.shutdown()).resolves.toBeUndefined();
  });
});

describe('shutdown()：等在途扫描结束', () => {
  it('扫描还在跑时 shutdown 不提前返回，等它结束', async () => {
    const { provider, scheduler } = buildProvider();
    const held = gate();
    scan.mockImplementation(() => held.opened);
    await provider.boot();
    const running = start(scheduler);
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1));

    const shuttingDown = provider.shutdown();
    try {
      expect(await outcomeOf(shuttingDown, 50)).toBe('pending');
    } finally {
      held.open();
    }
    await expect(running).resolves.toEqual({
      state: 'completed',
      outcome: 'succeeded',
    });
    expect(await outcomeOf(shuttingDown, 2000)).toBe('fulfilled');
  });

  it('扫描抛错也放行 shutdown（减法在 finally 里）', async () => {
    const { provider, scheduler } = buildProvider();
    const held = gate();
    scan.mockImplementation(async () => {
      await held.opened;
      throw new Error('scan failed');
    });
    await provider.boot();
    const running = start(scheduler);
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1));

    const shuttingDown = provider.shutdown();
    try {
      expect(await outcomeOf(shuttingDown, 50)).toBe('pending');
    } finally {
      held.open();
    }
    await expect(running).rejects.toThrow('scan failed');
    expect(await outcomeOf(shuttingDown, 2000)).toBe('fulfilled');
  });
});
