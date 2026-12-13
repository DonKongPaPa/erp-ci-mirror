// @vitest-environment node
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import {
  notificationServiceToken,
  type NotificationService,
} from '@nocobase/app-plugin-notification';
import { schedulerServiceToken } from '@nocobase/app-plugin-scheduler/server/tokens';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import { createJobExecutorService, type ScheduleJobOption } from '@nocobase/jobs';
import { ServiceContainer } from '@nocobase/service-provider';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FEEDBACK_REMINDER_JOB,
  scanFeedbackReminders,
  type ScanFeedbackRemindersOptions,
} from '../../server/feedback-reminder.js';
import {
  FEEDBACK_REMINDER_ANCHOR,
  FEEDBACK_REMINDER_CHANNEL,
  default as FeedbackReminderProvider,
} from '../../server/providers/feedback-reminder.js';
import {
  executionContext,
  fakeScheduler,
} from '../helpers/fake-scheduler.js';

/**
 * R-026 七天提醒的排程与收尾：声明给调度插件的 key / 标题 / cron / 时区、处理函数
 * 的接线，以及 `drain()` 不能在应用服务提供者之前兜住的在途扫描等待。
 * 假调度服务让测试从「声明后的入口」触发处理函数，门让「在途」和「装配被扣住」
 * 是真的前置条件。通知通道名不手抄：从三份样例配置里读出 `type: in-app` 的配置名再比。
 */
const APP_ROOT = fileURLToPath(new URL('../..', import.meta.url));

function inAppChannelNames(configFile: string): string[] {
  const text = readFileSync(resolve(APP_ROOT, configFile), 'utf8');
  const names: string[] = [];
  const pattern =
    /(?:^|\n)[ \t]*([A-Za-z0-9_-]+):[ \t]*\n[ \t]*type:[ \t]*in-app[ \t]*(?:\n|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) names.push(match[1]);
  return names;
}
vi.mock('../../server/feedback-reminder.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../server/feedback-reminder.js')>();
  return { ...actual, scanFeedbackReminders: vi.fn() };
});

const scan = vi.mocked(scanFeedbackReminders);

function buildProvider(
  options: {
    notifications?: boolean;
    logger?: boolean;
    scheduler?: boolean;
  } = {},
) {
  const container = new ServiceContainer();
  const warn = vi.fn();
  const connection = { label: 'feedback-reminder-connection' };
  const connectionOf = vi.fn(() => connection);
  container.instance(
    databaseManagerToken,
    { connection: connectionOf } as unknown as DatabaseManager,
  );
  const scheduler = fakeScheduler();
  if (options.scheduler !== false) {
    container.instance(schedulerServiceToken, scheduler.service);
  }
  const send = vi.fn(async () => ({
    notificationId: 'n1',
    idempotencyKey: 'k1',
    deduplicated: false,
    status: 'completed' as const,
    deliveries: [],
  }));
  const getByIdempotencyKey = vi.fn(async () => undefined);
  if (options.notifications !== false) {
    container.instance(notificationServiceToken, {
      send,
      getByIdempotencyKey,
    } as unknown as NotificationService);
  }
  if (options.logger) {
    container.instance(loggingToken, {
      getLogger: () => ({ warn }),
    } as never);
  }
  const provider = new FeedbackReminderProvider({
    container,
    appName: 'test-app',
  } as unknown as Application);
  return {
    provider,
    scheduler,
    connection,
    connectionOf,
    send,
    getByIdempotencyKey,
    warn,
  };
}

/** 声明后的入口：真实调度器到点调用的就是这个函数。 */
function start(scheduler: ReturnType<typeof fakeScheduler>) {
  const target = scheduler.targets.get(FEEDBACK_REMINDER_JOB);
  if (!target) throw new Error('反馈七天提醒没有登记处理函数');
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

/** 从 provider 真实的 boot 里取出声明的规则，不手抄。 */
async function bootDefinition() {
  const { provider, scheduler } = buildProvider();
  await provider.boot();
  expect(scheduler.definitions).toHaveLength(1);
  return scheduler.definitions[0];
}

/**
 * 用同一份持久化状态先后开、关两次真实内存调度器，模拟一次优雅重启；
 * 每次都用手抄的 cron 规则再 addJob，读回下一次运行时间。
 */
async function runsAcrossRestart(
  options: ScheduleJobOption,
): Promise<readonly [number | undefined, number | undefined]> {
  const dir = await mkdtemp(resolve(tmpdir(), 'r026-s5-jobs-'));
  const bootAndRead = async () => {
    const service = createJobExecutorService(undefined, {
      appName: 'r026-s5-test',
      storagePath: dir,
    });
    const executor = service.getScheduleExecutor('app.feedback-reminder');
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

describe('通知通道名：对真实样例配置校验', () => {
  it('三份样例配置里 type: in-app 的通道名就是代码用的那个，不是 channel type', () => {
    for (const file of [
      'config.example.yml',
      'config.prod.example.yml',
      'config.test.example.yml',
    ]) {
      expect(inAppChannelNames(file)).toEqual([FEEDBACK_REMINDER_CHANNEL]);
    }
    expect(FEEDBACK_REMINDER_CHANNEL).not.toBe('in-app');
    // 变异用：把常量改回 channel type，这条与上面的配置比对都会红。
  });
});

describe('boot()：七天提醒任务的声明', () => {
  it('向调度插件声明 app.feedback-reminder：每天锚点的时分，Asia/Shanghai', async () => {
    const { provider, scheduler } = buildProvider();
    await provider.boot();

    expect(scheduler.definitions).toEqual([
      {
        key: 'app.feedback-reminder',
        title: '反馈七天提醒',
        description: expect.any(String),
        schedule: { cron: '0 2 * * *', timezone: 'Asia/Shanghai' },
        target: { type: 'app.feedback-reminder', config: {} },
      },
    ]);
    expect(scheduler.targets.has('app.feedback-reminder')).toBe(true);
  });

  it('cron 的时分就是原锚点在北京时间上的时分', () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(FEEDBACK_REMINDER_ANCHOR);
    const hour = parts.find((part) => part.type === 'hour')?.value;
    const minute = parts.find((part) => part.type === 'minute')?.value;
    expect([hour, minute]).toEqual(['02', '00']);
  });

  it('模拟重启：两次 boot 声明的规则完全相同', async () => {
    // 可控时钟在两次启动之间前进一整天：用 Date.now() 算规则（或把锚点换成
    // 启动时刻）的实现会给出不同声明；声明式 cron 两次一致。
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-26T00:00:00.000Z'));
      const first = await bootDefinition();
      vi.setSystemTime(new Date('2026-11-27T00:00:00.000Z'));
      const second = await bootDefinition();
      expect(second).toEqual(first);

      // 规则交给真实内存调度器时，下一次运行时间也不随重启改变。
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

  it('下一次运行时刻落在北京时间凌晨两点（18:00Z）这个钟点', async () => {
    // 可控时钟放在 02:00 之前，此时 cron 规则的首火就是当天 02:00。
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const [next] = await runsAcrossRestart({
        cron: '0 2 * * *',
        tz: 'Asia/Shanghai',
      });
      const date = new Date(next!);
      expect(date.toISOString()).toBe('2026-01-01T18:00:00.000Z');
      expect(date.getUTCHours()).toBe(18);
      expect(date.getUTCMinutes()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('容器没有调度服务时不声明任务，收尾也不炸', async () => {
    const { provider, scheduler } = buildProvider({ scheduler: false });
    await expect(provider.boot()).resolves.toBeUndefined();
    expect(scheduler.definitions).toEqual([]);
    expect(scheduler.targets.size).toBe(0);
    await expect(provider.shutdown()).resolves.toBeUndefined();
  });

  it('容器没有通知服务时不声明任务，收尾也不炸', async () => {
    const { provider, scheduler } = buildProvider({ notifications: false });
    await expect(provider.boot()).resolves.toBeUndefined();
    expect(scheduler.definitions).toEqual([]);
    expect(scheduler.targets.size).toBe(0);
    await expect(provider.shutdown()).resolves.toBeUndefined();
  });

  it('handler 用应用连接与通知服务调扫描函数，时钟是可读的 Date', async () => {
    const {
      provider,
      scheduler,
      connection,
      connectionOf,
      send,
      getByIdempotencyKey,
    } = buildProvider();
    scan.mockResolvedValue(undefined);
    await provider.boot();

    await expect(start(scheduler)).resolves.toEqual({
      state: 'completed',
      outcome: 'succeeded',
    });

    expect(connectionOf).toHaveBeenCalledTimes(1);
    const options = scan.mock.calls[0][0] as ScanFeedbackRemindersOptions;
    expect(options.connection).toBe(connection);
    expect(options.now).toBeInstanceOf(Date);

    const notification = {
      idempotencyKey: 'feedback-reminder:f1:1',
      to: 'user-1',
      title: '反馈单待处理提醒',
      body: '你于 2026-11-18 提交的反馈单超过七天仍未处理',
      target: { type: 'route' as const, path: '/feedbacks' },
    };
    await options.notifier.send(notification);
    expect(send).toHaveBeenCalledWith({
      idempotencyKey: notification.idempotencyKey,
      source: { type: 'feedback-reminder' },
      messages: {
        [FEEDBACK_REMINDER_CHANNEL]: {
          to: 'user-1',
          title: notification.title,
          body: notification.body,
          target: notification.target,
        },
      },
    });

    getByIdempotencyKey.mockResolvedValueOnce({
      status: 'completed',
      updatedAt: '2026-11-25T00:00:00.000Z',
    } as never);
    await expect(
      options.notifier.getByIdempotencyKey(notification.idempotencyKey),
    ).resolves.toEqual({
      status: 'completed',
      updatedAt: '2026-11-25T00:00:00.000Z',
    });
  });

  it('日志走 loggingToken.getLogger，没有 logger 时才回退 console.warn', async () => {
    const withLogger = buildProvider({ logger: true });
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      scan.mockImplementation(async (options) => {
        options.log?.('feedback-reminder: 试满五回');
      });
      await withLogger.provider.boot();
      await start(withLogger.scheduler);
      expect(withLogger.warn).toHaveBeenCalledWith(
        { event: 'feedback-reminder' },
        'feedback-reminder: 试满五回',
      );
      expect(consoleWarn).not.toHaveBeenCalled();

      scan.mockClear();
      const withoutLogger = buildProvider();
      await withoutLogger.provider.boot();
      await start(withoutLogger.scheduler);
      expect(consoleWarn).toHaveBeenCalledWith('feedback-reminder: 试满五回');
    } finally {
      consoleWarn.mockRestore();
    }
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
    expect(await outcomeOf(shuttingDown, 50)).toBe('pending');

    held.open();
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
    expect(await outcomeOf(shuttingDown, 50)).toBe('pending');

    held.open();
    await expect(running).rejects.toThrow('scan failed');
    expect(await outcomeOf(shuttingDown, 2000)).toBe('fulfilled');
  });

  it('两轮扫描同时在途，要等最后一个结束', async () => {
    const { provider, scheduler } = buildProvider();
    const first = gate();
    const second = gate();
    scan
      .mockImplementationOnce(() => first.opened)
      .mockImplementationOnce(() => second.opened);
    await provider.boot();
    const runningFirst = start(scheduler);
    const runningSecond = start(scheduler);
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2));

    const shuttingDown = provider.shutdown();
    expect(await outcomeOf(shuttingDown, 50)).toBe('pending');
    first.open();
    await expect(runningFirst).resolves.toBeDefined();
    expect(await outcomeOf(shuttingDown, 50)).toBe('pending');
    second.open();
    await expect(runningSecond).resolves.toBeDefined();
    expect(await outcomeOf(shuttingDown, 2000)).toBe('fulfilled');
  });

  it('在途扫描超过等待上限就记日志放行，不无限拖住关闭', async () => {
    const { provider, scheduler, warn } = buildProvider({ logger: true });
    const held = gate();
    scan.mockImplementation(() => held.opened);
    await provider.boot();
    const running = start(scheduler);
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1));
    // 用短上限验同一条超时分支，不真的等 60 秒。
    (provider as unknown as { idleTimeoutMs: number }).idleTimeoutMs = 300;

    try {
      const shuttingDown = provider.shutdown();
      expect(await outcomeOf(shuttingDown, 50)).toBe('pending');
      expect(await outcomeOf(shuttingDown, 2000)).toBe('fulfilled');
      expect(warn).toHaveBeenCalledWith(
        { event: 'feedback-reminder' },
        expect.stringContaining('300ms'),
      );
    } finally {
      held.open();
      await expect(running).resolves.toBeDefined();
    }
  });
});
