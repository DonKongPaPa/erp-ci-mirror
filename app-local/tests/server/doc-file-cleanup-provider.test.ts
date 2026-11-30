// @vitest-environment node
import type { Application } from '@nocobase/app-server/application';
import { jobExecutorServiceToken } from '@nocobase/app-server/jobs';
import { driveManagerToken } from '@nocobase/app-server/drive';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import {
  ScheduleReceiptCode,
  type JobExecutorService,
  type ScheduleExecutionContext,
  type ScheduleExecutor,
  type ScheduleJobOption,
} from '@nocobase/jobs';
import { ServiceContainer } from '@nocobase/service-provider';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DOC_FILE_CLEANUP_ANCHOR,
  DOC_FILE_CLEANUP_INTERVAL_MS,
  DOC_FILE_CLEANUP_JOB,
  DOC_FILE_CLEANUP_JOB_NAME,
  scanDocFileCleanup,
  type ScanDocFileCleanupOptions,
} from '../../server/doc-file-cleanup.js';
import DocFileCleanupProvider from '../../server/providers/doc-file-cleanup.js';

/**
 * R-008 追加：doc_files 清理任务的排程与收尾。照 S3 的 provider 测试：
 * `every` + `startDate`、配置接线、以及 shutdown 等在途扫描结束。
 */
vi.mock('../../server/doc-file-cleanup.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../server/doc-file-cleanup.js')>();
  return { ...actual, scanDocFileCleanup: vi.fn() };
});
const scan = vi.mocked(scanDocFileCleanup);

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

function buildProvider(overrides: { drive?: boolean } = {}) {
  const container = new ServiceContainer();
  const connection = { label: 'doc-file-cleanup-connection' };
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
  const provider = new DocFileCleanupProvider({
    container,
    config: {
      get: (key: string) =>
        key === 'docFiles'
          ? { retentionDays: 5, batchSize: 9, dryRun: true }
          : undefined,
    },
    appName: 'test-app',
  } as unknown as Application);
  return { provider, executor, connection, connectionOf, getScheduleExecutor };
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

beforeEach(() => {
  scan.mockReset();
});

describe('doc-file-cleanup boot()', () => {
  it('在 app.doc-file-cleanup 作用域排每天一次的 scan 并 setup，没有 tz', async () => {
    const { provider, executor, getScheduleExecutor } = buildProvider();
    await provider.boot();
    expect(getScheduleExecutor).toHaveBeenCalledWith(DOC_FILE_CLEANUP_JOB);
    expect(executor.jobs.get(DOC_FILE_CLEANUP_JOB_NAME)).toBeDefined();
    expect(executor.jobs.get(DOC_FILE_CLEANUP_JOB_NAME)?.options).toMatchObject({
      every: DOC_FILE_CLEANUP_INTERVAL_MS,
      startDate: DOC_FILE_CLEANUP_ANCHOR,
    });
    expect(Object.hasOwn(executor.jobs.get(DOC_FILE_CLEANUP_JOB_NAME)!.options, 'tz'))
      .toBe(false);
    expect(executor.setup).toHaveBeenCalledTimes(1);
    expect(executor.events).toEqual(['addJob', 'setup']);
  });

  it('handler 把配置与盘口传给扫描函数', async () => {
    const { provider, executor, connection, connectionOf } = buildProvider();
    scan.mockResolvedValue({ deleted: 0, skipped: 0, dryRun: true, remaining: 0 });
    await provider.boot();
    await executor.jobs.get(DOC_FILE_CLEANUP_JOB_NAME)!.execute(executionContext());
    expect(connectionOf).toHaveBeenCalledTimes(1);
    const options = scan.mock.calls[0][0] as ScanDocFileCleanupOptions;
    expect(options.connection).toBe(connection);
    expect(options.now).toBeInstanceOf(Date);
    expect(options.config).toEqual({ retentionDays: 5, batchSize: 9, dryRun: true });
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

describe('doc-file-cleanup shutdown()', () => {
  it('扫描还在跑时 shutdown 不提前返回，先关调度再等', async () => {
    const { provider, executor } = buildProvider();
    const held = gate();
    scan.mockImplementation(() => held.opened);
    await provider.boot();
    expect(executor.events).toEqual(['addJob', 'setup']);
    const running = executor.jobs.get(DOC_FILE_CLEANUP_JOB_NAME)!.execute(executionContext());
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
    scan.mockRejectedValue(new Error('scan failed'));
    await provider.boot();
    await expect(
      executor.jobs.get(DOC_FILE_CLEANUP_JOB_NAME)!.execute(executionContext()),
    ).rejects.toThrow('scan failed');
    await expect(provider.shutdown()).resolves.toBeUndefined();
  });
});
