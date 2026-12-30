// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  createTestAppConfig,
  type TestApp,
} from '@nocobase/app-testing/server';
import { describe, expect, it, vi } from 'vitest';

import {
  createTestApp,
  openTestDatabaseAdmin,
  stabilizeTestApp,
  testDatabaseSchemaNames,
} from '../helpers/test-app.js';

/**
 * R-046 验收第 1、3 条与「测试助手不再强杀数据库后端」的验收第 2 条：
 * 测试应用的收尾。
 *
 * 收尾链在 `tests/helpers/test-app.ts`：先在途请求落地，再关应用；Postgres 上
 * 等占锁的会话自己放手（上限可调小，缺省 30 秒），不结束任何会话；等到就重建
 * drop，等不到就保留结构与临时目录、抛出带占用者证据的错误。
 */

type TestAppInstance = Awaited<ReturnType<typeof createPlainApp>>;

it('finishes an in-flight request before closing the application', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'r046-fake-test-app-'));
  const events: string[] = [];
  const fake = {
    server: {
      close: async () => {
        events.push('server.close');
      },
    },
    fetch: async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      events.push('request');
      return new Response('ok');
    },
    publicBasePath: '',
    config: {
      directory,
      testDatabases: {
        connections: ['main'],
        connectionConfig: () => ({}),
        drop: async () => {
          events.push('drop');
        },
      },
    },
  } as unknown as TestApp;
  const app = stabilizeTestApp(fake, { drop: fake.config.testDatabases.drop });

  const pending = app.fetch(new Request('http://localhost/in-flight'));
  await app.close();
  await pending;

  expect(events, '请求必须在关应用之前结束').toEqual([
    'request',
    'server.close',
    'drop',
  ]);
});

/**
 * 只造收尾断言需要的东西：一份隔离的 Postgres schema。迁移、seed、Vite、provider
 * 和插件都不参与这里的断言（不对应用发请求），所以不启完整服务器，只把配置交给
 * 同一条收尾链（stabilizeTestApp）。两个用例各造自己的 schema，互不共享。
 */
async function createPlainApp(
  options: { readonly schemaLockWaitMs?: number } = {},
): Promise<TestApp> {
  const config = await createTestAppConfig({ connections: ['main'], install: false });
  const server = {
    close: async () => undefined,
    fetch: async () => new Response('unused'),
  };
  return stabilizeTestApp(
    {
      server,
      application: undefined,
      publicBasePath: '',
      fetch: server.fetch,
      database: undefined,
      connection: undefined,
      config,
      request: server.fetch,
      close: async () => undefined,
    } as unknown as TestApp,
    { schemaLockWaitMs: options.schemaLockWaitMs },
  );
}

interface SchemaLock {
  readonly schema: string;
  readonly pid: number;
  readonly applicationName: string;
  readonly close: () => Promise<void>;
}

/** Starts a transaction on another connection and leaves it open, locking a table in the schema. */
async function holdSchemaLock(
  app: TestAppInstance,
  applicationName = 'teardown_lock_holder',
): Promise<SchemaLock> {
  const [schema] = testDatabaseSchemaNames(app);
  if (schema === undefined) throw new Error('The test app has no schema.');
  const admin = await openTestDatabaseAdmin(app);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: (pid: number) => void;
  const ready = new Promise<number>((resolve) => {
    started = resolve;
  });
  const transaction = admin.client
    .transaction(async (transaction) => {
      await transaction.raw("select set_config('application_name', ?, true)", [
        applicationName,
      ]);
      await transaction.raw('set local search_path to ??', [schema]);
      const { rows } = await transaction.raw('select pg_backend_pid() as pid');
      const pid = (rows as readonly { pid: number }[])[0]?.pid;
      if (pid === undefined)
        throw new Error('The lock holder has no backend pid.');
      // 夹具不装迁移，schema 里没有业务表；造一张探针表给 drop 一个真实的锁对象。
      await transaction.raw(
        'create table if not exists "__teardown_lock_probe" (id integer)',
      );
      await transaction.raw('select 1 from "__teardown_lock_probe" limit 1');
      started(pid);
      await held;
    })
    .catch(() => undefined);
  const pid = await ready;
  let closing: Promise<void> | undefined;
  return {
    schema,
    pid,
    applicationName,
    close: () =>
      (closing ??= (async () => {
        release();
        await transaction;
        await admin.close().catch(() => undefined);
      })()),
  };
}

async function inspect(
  app: TestAppInstance,
  schema: string,
  pid: number,
): Promise<{ schemaExists: boolean; holderAlive: boolean }> {
  const admin = await openTestDatabaseAdmin(app);
  try {
    const schemaRow = await admin.client.raw(
      'select 1 from pg_namespace where nspname = ?',
      [schema],
    );
    const holderRow = await admin.client.raw(
      'select 1 from pg_stat_activity where pid = ?',
      [pid],
    );
    return {
      schemaExists: (schemaRow.rows as readonly unknown[]).length > 0,
      holderAlive: (holderRow.rows as readonly unknown[]).length > 0,
    };
  } finally {
    await admin.close();
  }
}

describe('Postgres test-app teardown', () => {
  it('waits for the session that locks its schema to release, then drops without terminating it', async () => {
    const app = await createPlainApp();
    const lock = await holdSchemaLock(app);
    let closing: Promise<void> | undefined;
    try {
      const warnings: string[] = [];
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation((...values: unknown[]) => {
          warnings.push(values.map(String).join(' '));
        });
      try {
        closing = app.close();
        await vi.waitFor(
          () => {
            expect(warnings.join('\n')).toContain('[r046] schema');
          },
          { interval: 25, timeout: 2_000 },
        );
        // 等待期间：没有杀连接，schema 与持锁会话都还在。
        await expect(inspect(app, lock.schema, lock.pid)).resolves.toEqual({
          schemaExists: true,
          holderAlive: true,
        });
      } finally {
        warn.mockRestore();
      }
      const output = warnings.join('\n');
      expect(output, '等待占用者释放要打到测试输出里').toContain(
        'lock-holding session',
      );
      expect(output).toContain('no sessions are terminated');
      await lock.close();
      await expect(closing).resolves.toBeUndefined();
      closing = undefined;
      await expect(inspect(app, lock.schema, lock.pid)).resolves.toEqual({
        schemaExists: false,
        holderAlive: false,
      });
    } finally {
      await lock.close();
      await closing?.catch(() => undefined);
      await app.close().catch(() => undefined);
    }
  });

  it('fails with the lock holder evidence after the wait limit and leaves schema and holder alive', async () => {
    // createTestApp 的选项要能调小等待上限；应用本身不启动（只验收尾链与真实 schema）。
    const fakeDatabase = {
      connection: () => ({}),
      destroy: async () => undefined,
    };
    const fakeApplication = {
      container: { resolve: () => fakeDatabase },
      publicBasePath: '',
    };
    const app = await createTestApp({
      createServer: (async () => ({
        application: fakeApplication,
        fetch: async () => new Response('unused'),
        close: async () => undefined,
      })) as never,
      install: false,
      schemaLockWaitMs: 400,
      config: {
        app: { publicOrigin: 'http://localhost' },
        auth: { secret: 'test-auth-secret-at-least-32-characters' },
      },
    });
    const [schema] = testDatabaseSchemaNames(app);
    if (schema === undefined) throw new Error('The test app has no schema.');
    const admin = await openTestDatabaseAdmin(app);
    const holderName = 'teardown_lock_holder';
    const tx = await admin.client.transaction();
    try {
      await tx.raw("select set_config('application_name', ?, true)", [
        holderName,
      ]);
      await tx.raw('set local search_path to ??', [schema]);
      const pidResult = await tx.raw('select pg_backend_pid() as pid');
      const pid = Number(
        (pidResult.rows as readonly { pid?: number }[])[0]?.pid,
      );
      expect(Number.isInteger(pid), '占锁连接要有后端 pid').toBe(true);
      await tx.raw(
        'create table "__teardown_lock_probe" (id integer)',
      );
      await tx.raw('select 1 from "__teardown_lock_probe" limit 1');

      const startedAt = Date.now();
      let failure: unknown;
      try {
        await app.close();
      } catch (error) {
        failure = error;
      }
      expect(failure, '清理在等待上限后必须失败').toBeInstanceOf(Error);
      expect(
        Date.now() - startedAt,
        '清理至少要等到调小的上限',
      ).toBeGreaterThanOrEqual(400);
      const message = failure instanceof Error ? failure.message : String(failure);
      expect(message).toContain('no sessions were terminated');
      expect(message).toContain(`pid=${pid}`);
      expect(message).toContain(`application_name=${holderName}`);
      expect(message).toContain('state=');
      expect(message).toContain('query=');

      // 结构还在。
      const schemaRow = await admin.client.raw(
        'select 1 from pg_namespace where nspname = ?',
        [schema],
      );
      expect(schemaRow.rows).toHaveLength(1);
      // 那个连接仍然活着：在同一个事务连接上执行 select 1 与读回未提交的探针表都成功。
      const alive = await tx.raw('select 1 as alive');
      expect((alive.rows as readonly { alive?: number }[])[0]?.alive).toBe(1);
      const probe = await tx.raw(
        'select count(*)::int as n from "__teardown_lock_probe"',
      );
      expect((probe.rows as readonly { n?: number }[])[0]?.n).toBe(0);
    } finally {
      if (!tx.isCompleted()) await tx.rollback().catch(() => undefined);
      await admin.client
        .raw('drop schema if exists ?? cascade', [schema])
        .catch(() => undefined);
      await admin.close().catch(() => undefined);
      await rm(app.config.directory, { recursive: true, force: true });
    }
  });

  it('names only the sessions that lock the closing schema and leaves other schemas untouched', async () => {
    const closing = await createPlainApp({ schemaLockWaitMs: 300 });
    const other = await createPlainApp({ schemaLockWaitMs: 300 });
    const closingLock = await holdSchemaLock(closing, 'teardown_closing_holder');
    const otherLock = await holdSchemaLock(other, 'teardown_other_holder');
    try {
      let failure: unknown;
      try {
        await closing.close();
      } catch (error) {
        failure = error;
      }
      expect(failure, '占锁时关闭必须失败').toBeInstanceOf(Error);
      const message = failure instanceof Error ? failure.message : String(failure);
      expect(message).toContain(`pid=${closingLock.pid}`);
      expect(message).toContain(
        `application_name=${closingLock.applicationName}`,
      );
      expect(message).not.toContain(`pid=${otherLock.pid}`);
      expect(message).not.toContain(
        `application_name=${otherLock.applicationName}`,
      );
      // 两个应用的 schema 与持锁会话都还在：不结束任何会话，也不碰别的 schema。
      await expect(
        inspect(closing, closingLock.schema, closingLock.pid),
      ).resolves.toEqual({
        schemaExists: true,
        holderAlive: true,
      });
      await expect(
        inspect(other, otherLock.schema, otherLock.pid),
      ).resolves.toEqual({
        schemaExists: true,
        holderAlive: true,
      });
    } finally {
      await closingLock.close();
      await otherLock.close();
      await closing.close().catch(() => undefined);
      await other.close().catch(() => undefined);
    }
  });
});
