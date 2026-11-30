// @vitest-environment node
import type { Application } from '@nocobase/app-server/application';
import { jobExecutorServiceToken } from '@nocobase/app-server/jobs';
import { driveManagerToken } from '@nocobase/app-server/drive';
import { loggingToken } from '@nocobase/app-server/logging';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import {
  createJobExecutorService,
  ScheduleReceiptCode,
  type JobExecutorService,
  type ScheduleExecutionContext,
  type ScheduleExecutor,
  type ScheduleJobOption,
} from '@nocobase/jobs';
import { ServiceContainer } from '@nocobase/service-provider';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FEEDBACK_FILE_CLEANUP_ANCHOR,
  FEEDBACK_FILE_CLEANUP_INTERVAL_MS,
  FEEDBACK_FILE_CLEANUP_JOB,
  FEEDBACK_FILE_CLEANUP_JOB_NAME,
  scanFeedbackFileCleanup,
  type ScanFeedbackFileCleanupOptions,
} from '../../server/feedback-file-cleanup.js';
import FeedbackFileCleanupProvider from '../../server/providers/feedback-file-cleanup.js';

/**
 * R-008 S3 的排程与收尾：注册写法（`every` + `startDate`，没有 tz）、配置接线、
 * 以及 `ScheduleExecutor.shutdown()` 不等在途 handler 时 provider 自己补的等待。
 * 假执行器让 handler 由测试手动驱动，门让「在途」是真的前置条件。
 */
vi.mock('../../server/feedback-file-cleanup.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../server/feedback-file-cleanup.js')>();
  return { ...actual, scanFeedbackFileCleanup: vi.fn() };
});
const scan = vi.mocked(scanFeedbackFileCleanup);

interface CapturedJob {
  readonly name: string;
  readonly options: ScheduleJobOption;
  execute(context: ScheduleExecutionContext): Promise<void>;
}

function fakeExecutor() {
  const jobs = new Map<string, CapturedJob>();
  const events: string[] = [];
  const setup = vi.fn(async () => {
    events.push('setup');
  });
  const shutdown = vi.fn(async () => {
    events.push('shutdown');
  });
  const api: ScheduleExecutor = {
    async addJob(job) {
      events.push('addJob');
      jobs.set(job.name, { name: job.name, options: job.options, execute: job.execute });
      return { jobName: job.name, code: ScheduleReceiptCode.Upserted, message: 'ok' };
    },
    async removeJob(name) {
      jobs.delete(name);
      return { jobName: name, code: ScheduleReceiptCode.Removed, message: 'ok' };
    },
    async countJob() {
      return jobs.size;
    },
    async listJob() {
      return [];
    },
    async getJob(name) {
      const job = jobs.get(name);
      return job ? { jobName: name, options: job.options, payload: undefined } : undefined;
    },
    subscribe: () => () => {},
    setup,
    shutdown,
  };
  return { api, jobs, events, setup, shutdown };
}

function buildProvider(
  overrides: {
    drive?: boolean;
    logger?: boolean;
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
  const executor = fakeExecutor();
  const getScheduleExecutor = vi.fn(() => executor.api);
  container.instance(
    jobExecutorServiceToken,
    { getScheduleExecutor } as unknown as JobExecutorService,
  );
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
  return { provider, executor, connection, connectionOf, getScheduleExecutor, warn };
}

const executionContext = (): ScheduleExecutionContext => ({
  jobId: 'test-firing',
  scheduledAt: new Date(0),
  runAt: new Date(0),
  signal: new AbortController().signal,
});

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

async function bootOptions(): Promise<ScheduleJobOption> {
  const { provider, executor } = buildProvider();
  await provider.boot();
  return executor.jobs.get(FEEDBACK_FILE_CLEANUP_JOB_NAME)!.options;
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
      name: FEEDBACK_FILE_CLEANUP_JOB_NAME,
      options,
      payload: {},
      execute: async () => {},
    });
    await executor.setup({ consume: false });
    const job = await executor.getJob(FEEDBACK_FILE_CLEANUP_JOB_NAME);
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

describe('boot()：清理任务的排程', () => {
  it('在 app.feedback-file-cleanup 作用域排每天一次的 scan 并 setup，没有 tz', async () => {
    const { provider, executor, getScheduleExecutor } = buildProvider();
    await provider.boot();
    expect(getScheduleExecutor).toHaveBeenCalledWith('app.feedback-file-cleanup');
    expect(executor.jobs.get(FEEDBACK_FILE_CLEANUP_JOB_NAME)).toBeDefined();
    expect(executor.jobs.get(FEEDBACK_FILE_CLEANUP_JOB_NAME)?.options).toMatchObject({
      every: FEEDBACK_FILE_CLEANUP_INTERVAL_MS,
      startDate: FEEDBACK_FILE_CLEANUP_ANCHOR,
    });
    expect(Object.hasOwn(executor.jobs.get(FEEDBACK_FILE_CLEANUP_JOB_NAME)!.options, 'tz')).toBe(false);
    expect(executor.setup).toHaveBeenCalledTimes(1);
    expect(executor.events).toEqual(['addJob', 'setup']);
  });

  it('固定锚点：重启前后规则相同，下一次运行时间不被重置', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-26T00:00:00.000Z'));
      const first = await bootOptions();
      vi.setSystemTime(new Date('2026-11-27T00:00:00.000Z'));
      const second = await bootOptions();
      expect(second).toEqual(first);
      const [before, after] = await runsAcrossRestart(second);
      expect(before).toBeDefined();
      expect(after).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handler 把配置与盘口传给扫描函数，时钟是可读的 Date', async () => {
    const { provider, executor, connection, connectionOf } = buildProvider({
      config: {
        orphanRetentionDays: 3,
        discardedRetentionDays: 12,
        cleanupBatchSize: 9,
        cleanupDryRun: true,
      },
    });
    scan.mockResolvedValue({
      orphanDeleted: 0, discardedPurged: 0, skipped: 0, dryRun: true, remaining: 0,
    });
    await provider.boot();
    await executor.jobs.get(FEEDBACK_FILE_CLEANUP_JOB_NAME)!.execute(executionContext());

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

  it('缺盘服务时不排任务，收尾也不炸', async () => {
    const { provider, executor, getScheduleExecutor } = buildProvider({ drive: false });
    await expect(provider.boot()).resolves.toBeUndefined();
    expect(getScheduleExecutor).not.toHaveBeenCalled();
    expect(executor.events).toEqual([]);
    await expect(provider.shutdown()).resolves.toBeUndefined();
  });
});

describe('shutdown()：等在途扫描结束', () => {
  it('扫描还在跑时 shutdown 不提前返回，先关调度再等', async () => {
    const { provider, executor } = buildProvider();
    const held = gate();
    scan.mockImplementation(() => held.opened);
    await provider.boot();
    expect(executor.events).toEqual(['addJob', 'setup']);
    const running = executor.jobs
      .get(FEEDBACK_FILE_CLEANUP_JOB_NAME)!
      .execute(executionContext());
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1));

    const shuttingDown = provider.shutdown();
    try {
      expect(await outcomeOf(shuttingDown, 50)).toBe('pending');
      expect(executor.events).toEqual(['addJob', 'setup', 'shutdown']);
    } finally {
      held.open();
    }
    await expect(running).resolves.toBeUndefined();
    expect(await outcomeOf(shuttingDown, 2000)).toBe('fulfilled');
  });

  it('扫描抛错也放行 shutdown（减法在 finally 里）', async () => {
    const { provider, executor } = buildProvider();
    const held = gate();
    scan.mockImplementation(async () => {
      await held.opened;
      throw new Error('scan failed');
    });
    await provider.boot();
    const running = executor.jobs
      .get(FEEDBACK_FILE_CLEANUP_JOB_NAME)!
      .execute(executionContext());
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
