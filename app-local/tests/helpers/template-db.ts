import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';

import type {
  TestApp,
  TestAppConfig,
  TestDatabase,
} from '@nocobase/app-testing/server';
import {
  createDatabaseManager,
  databaseManagerToken,
  rawRows,
  type AnyConnectionConfig,
} from '@nocobase/db';
import type { TestDatabaseEnvironment } from '@nocobase/db/testing';
import { postgres } from '@nocobase/db-postgres';
import { postgresTestConnection } from '@nocobase/db-postgres/testing';
import type { Knex } from 'knex';

import { createStandaloneServer } from '../../server/standalone.js';
import {
  stabilizeTestApp,
  type CreateTestAppHelperOptions,
} from './test-app.js';

/** The switch that turns the template path off; template mode is on by default. */
export const TEMPLATE_DB_SWITCH_ENV = 'HS_TEST_TEMPLATE_DB';
const TRACE_ENV = 'HS_TEST_TEMPLATE_DB_TRACE';
const TEMPLATE_PREFIX = 'tmpl';
const MAX_IDENTIFIER_LENGTH = 63;
const TEST_AUTH_SECRET = 'test-auth-secret-at-least-32-characters';
const CONNECTION_WAIT_MS = 5_000;
const CONNECTION_WAIT_POLL_MS = 100;
const RETRYABLE_DROP_CODES = new Set([
  // deadlock detected
  '40P01',
  // lock not available
  '55P03',
  // object in use
  '55006',
]);
const MAX_DROP_ATTEMPTS = 5;

export interface TemplateTestAppOptions extends CreateTestAppHelperOptions {
  /** Explicit override; otherwise `HS_TEST_TEMPLATE_DB` selects the path. */
  readonly template?: boolean;
}

/**
 * Everything a template's contents depend on. Connection credentials and runtime-only
 * configuration (auth secret, public origin, plugins, model flags) stay out of the key;
 * configuration that changes migrations or seeds belongs in `config`/`env`.
 */
export interface TemplateIdentity {
  readonly connections?: readonly string[];
  readonly install?: boolean;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface DatabaseStatementExecutor {
  raw(sql: string, bindings?: readonly unknown[]): Promise<unknown>;
}

export interface RemoveStaleDatabaseOptions {
  /** Injection point for self-tests; production uses a connection to the original test database. */
  readonly admin?: DatabaseStatementExecutor;
  readonly hostPrefix?: string;
  readonly currentPid?: number;
  readonly isProcessRunning?: (pid: number) => boolean;
}

export interface CloneTemplateDatabaseResult {
  readonly name: string;
  readonly connectionConfig: AnyConnectionConfig;
  drop(): Promise<void>;
}

/**
 * Reads the switch. Template mode is on by default; an explicit false value
 * (`0`, `false`, `no`, `off`) sends the whole batch back to the legacy schema path.
 */
export function templateDatabaseEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const value = env[TEMPLATE_DB_SWITCH_ENV]?.trim().toLowerCase();
  return !['0', 'false', 'no', 'off'].includes(value ?? '');
}

/** Template databases are database-level copies of one connection; other shapes keep the schema path. */
export function templateDatabaseEligible(
  options: Pick<TemplateTestAppOptions, 'connections' | 'install'>,
): boolean {
  const connections = options.connections ?? ['main'];
  return (
    options.install !== false &&
    connections.length === 1 &&
    connections[0] === 'main'
  );
}

export function templateDatabaseHostPrefix(): string {
  let hash = 0x811c9dc5;
  for (const character of hostname()) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return `nbt_${(hash >>> 0).toString(36).padStart(7, '0')}_`;
}

export function isOwnedDatabaseName(name: string, hostPrefix: string): boolean {
  return (
    name.length > hostPrefix.length &&
    name.length <= MAX_IDENTIFIER_LENGTH &&
    name.startsWith(hostPrefix) &&
    /^[a-z0-9_]+$/u.test(name)
  );
}

export function assertOwnedDatabaseName(
  name: string,
  hostPrefix: string = templateDatabaseHostPrefix(),
): void {
  if (!isOwnedDatabaseName(name, hostPrefix)) {
    throw new Error(
      `Refusing database operation on "${name}": it does not start with this machine's prefix "${hostPrefix}".`,
    );
  }
}

/**
 * Drops one database after checking that it belongs to this machine's test database naming.
 * A rejected name executes no statement at all.
 */
export async function dropOwnedDatabase(
  admin: DatabaseStatementExecutor,
  name: string,
  hostPrefix: string = templateDatabaseHostPrefix(),
): Promise<void> {
  assertOwnedDatabaseName(name, hostPrefix);
  await admin.raw('drop database if exists ??', [name]);
}

/**
 * Removes template and clone databases left by dead processes on this machine.
 * Only names under the local host prefix whose process id no longer exists are dropped.
 */
export async function removeStaleCloneDatabases(
  env: TestDatabaseEnvironment,
  options: RemoveStaleDatabaseOptions = {},
): Promise<void> {
  const hostPrefix = options.hostPrefix ?? templateDatabaseHostPrefix();
  const currentPid = options.currentPid ?? process.pid;
  const isProcessRunning = options.isProcessRunning ?? isRunning;
  const run = async (admin: DatabaseStatementExecutor): Promise<void> => {
    const listed = rawRows(
      await admin.raw(
        'select datname as name from pg_database order by datname',
      ),
    );
    const names = listed
      .map((row) => {
        const value =
          row !== null && typeof row === 'object'
            ? (row as { readonly name?: unknown }).name
            : undefined;
        return typeof value === 'string' ? value : '';
      })
      .filter((name) => name.length > 0);
    for (const name of names) {
      if (!isOwnedDatabaseName(name, hostPrefix)) continue;
      const pidPart = name.slice(hostPrefix.length).split('_')[0] ?? '';
      const pid = Number(pidPart);
      if (
        !Number.isInteger(pid) ||
        pid <= 0 ||
        pid === currentPid ||
        isProcessRunning(pid)
      ) {
        continue;
      }
      await dropOwnedDatabase(admin, name, hostPrefix);
      if (!options.admin) {
        trace({ event: 'stale-dropped', database: name });
      }
    }
  };
  try {
    if (options.admin) {
      await run(options.admin);
    } else {
      await withAdmin(env, async (client) => run(wrapClient(client)));
    }
  } catch (error) {
    console.warn(
      `[template-db] Could not remove stale test databases: ${errorMessage(error)}`,
    );
  }
}

/**
 * Builds one template database for the identity: creates the database, runs a complete
 * application install (migrations + seeds) on it, closes every connection, then disables
 * further connections so PostgreSQL can copy it with CREATE DATABASE ... TEMPLATE.
 */
export async function buildTemplateDatabase(
  identity: TemplateIdentity,
  env: TestDatabaseEnvironment,
): Promise<string> {
  const normalized = normalizeIdentity(identity);
  if (normalized.install === false) {
    throw new Error('A template database cannot be built with install: false.');
  }
  const connectionName = normalized.connections[0];
  if (connectionName === undefined) {
    throw new Error('A template database needs exactly one connection.');
  }
  const hostPrefix = templateDatabaseHostPrefix();
  const name = templateDatabaseName(normalized, hostPrefix);
  assertOwnedDatabaseName(name, hostPrefix);
  const startedAt = process.hrtime.bigint();

  const state = await withAdmin(env, async (client) => {
    const admin = wrapClient(client);
    const rows = rawRows(
      await admin.raw(
        'select datname as name, datallowconn from pg_database where datname = ?',
        [name],
      ),
    ) as readonly {
      readonly name?: unknown;
      readonly datallowconn?: unknown;
    }[];
    if (rows.length === 0) return 'create' as const;
    if (rows[0]?.datallowconn === false) return 'reuse' as const;
    await dropOwnedDatabase(admin, name, hostPrefix);
    return 'create' as const;
  });

  if (state === 'reuse') {
    trace({
      event: 'template-reused',
      database: name,
      pid: process.pid,
      worker: workerName(),
      durationMs: elapsedMs(startedAt),
    });
    return name;
  }

  await withAdmin(env, async (client) => {
    await client.raw('create database ??', [name]);
  });

  let directory: string | undefined;
  let server: Awaited<ReturnType<typeof createStandaloneServer>> | undefined;
  let database: ReturnType<typeof databaseOfServer> | undefined;
  try {
    directory = await mkdtemp(path.join(tmpdir(), 'nocobase-template-db-'));
    const connection = postgres({
      ...postgresTestConnection(env),
      database: name,
      schema: 'public',
    });
    const configValues = configValuesFor({
      config: mergePlain(TEST_TEMPLATE_CONFIG, normalized.config ?? {}),
      connectionName,
      connection,
      templates: true,
    });
    const configPath = path.join(directory, 'config.json');
    await writeFile(configPath, `${JSON.stringify(configValues, null, 2)}\n`);
    server = await createStandaloneServer({
      viteDevUrl: false,
      configPath,
      env: {
        APP_STORAGE_DIR: path.join(directory, 'storage'),
        ...seedEnvironment(normalized.env),
        NODE_ENV: 'test',
      },
    });
    database = databaseOfServer(server);
  } catch (error) {
    if (database) await database.destroy().catch(() => undefined);
    if (server) await server.close().catch(() => undefined);
    if (directory) {
      await rm(directory, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
    await dropDatabaseWithRetry(env, name, hostPrefix).catch(() => undefined);
    throw error;
  }

  let closeError: unknown;
  try {
    await server.close();
  } catch (error) {
    closeError = error;
  }
  try {
    await database.destroy();
  } catch (error) {
    closeError ??= error;
  }
  try {
    await rm(directory, { recursive: true, force: true });
  } catch (error) {
    closeError ??= error;
  }
  if (closeError !== undefined) {
    await dropDatabaseWithRetry(env, name, hostPrefix).catch(() => undefined);
    throw closeError;
  }

  const sizeBytes = await withAdmin(env, async (client) => {
    const admin = wrapClient(client);
    await waitForNoTemplateConnections(admin, name);
    await admin.raw('alter database ?? with allow_connections false', [name]);
    const rows = rawRows(
      await admin.raw('select pg_database_size(?) as bytes', [name]),
    ) as readonly { readonly bytes?: unknown }[];
    return Number(rows[0]?.bytes ?? 0);
  });

  trace({
    event: 'template-built',
    database: name,
    pid: process.pid,
    worker: workerName(),
    durationMs: elapsedMs(startedAt),
    sizeBytes,
  });
  return name;
}

/**
 * Copies a template database into a fresh clone database. Management statements connect
 * to the original test database, never to the template.
 */
export async function cloneTemplateDatabase(
  template: string,
  env: TestDatabaseEnvironment,
  connectionName = 'main',
): Promise<CloneTemplateDatabaseResult> {
  const hostPrefix = templateDatabaseHostPrefix();
  assertOwnedDatabaseName(template, hostPrefix);
  const name = cloneDatabaseName(hostPrefix);
  assertOwnedDatabaseName(name, hostPrefix);
  const startedAt = process.hrtime.bigint();
  await withAdmin(env, async (client) => {
    await client.raw('create database ?? template ??', [name, template]);
  });
  const connectionConfig = postgres({
    ...postgresTestConnection(env),
    database: name,
    schema: 'public',
  });
  trace({
    event: 'clone-created',
    connectionName,
    template,
    database: name,
    pid: process.pid,
    worker: workerName(),
    durationMs: elapsedMs(startedAt),
  });
  let dropped: Promise<void> | undefined;
  return {
    name,
    connectionConfig,
    drop: () => {
      dropped ??= dropDatabaseWithRetry(env, name, hostPrefix);
      return dropped;
    },
  };
}

/**
 * Creates a test application on its own clone of the template database for this worker
 * and configuration identity. The clone starts without running migrations or seeds again.
 */
export async function createTemplateTestApp(
  options: TemplateTestAppOptions,
): Promise<TestApp> {
  if (!templateDatabaseEligible(options)) {
    throw new Error(
      'Template databases support a single "main" connection with install enabled.',
    );
  }
  const provisionEnv = options.env ?? process.env;
  await cleanupStaleOnce(provisionEnv);
  const identity = templateIdentityFor(options);
  const template = await getOrBuildTemplate(identity, provisionEnv);
  const startedAt = process.hrtime.bigint();
  const clone = await cloneTemplateDatabase(template, provisionEnv);
  const cloneMs = elapsedMs(startedAt);
  let config: TestAppConfig;
  try {
    config = await createCloneTestAppConfig(options, clone);
  } catch (error) {
    await clone.drop().catch(() => undefined);
    throw error;
  }
  let app: TestApp;
  try {
    app = await startCloneTestApp(options, config, clone);
  } catch (error) {
    await config.dispose().catch(() => undefined);
    throw error;
  }
  trace({
    event: 'clone-app-started',
    database: clone.name,
    template,
    cloneMs,
    startupMs: elapsedMs(startedAt) - cloneMs,
    totalMs: elapsedMs(startedAt),
    pid: process.pid,
    worker: workerName(),
  });
  return app;
}

function startCloneTestApp(
  options: TemplateTestAppOptions,
  config: TestAppConfig,
  clone: CloneTemplateDatabaseResult,
): Promise<TestApp> {
  return (async () => {
    const serverOptions = options.server ?? {};
    let server: Awaited<ReturnType<typeof options.createServer>> | undefined;
    try {
      server = await options.createServer({
        viteDevUrl: false,
        ...serverOptions,
        configPath: config.path,
        env: {
          APP_STORAGE_DIR: path.join(config.directory, 'storage'),
          ...serverOptions.env,
        },
      });
    } catch (error) {
      await server?.close().catch(() => undefined);
      throw error;
    }
    const { application } = server;
    const database = application.container.resolve(databaseManagerToken);
    const apiRoot = `http://localhost${trimTrailingSlash(application.publicBasePath)}/api`;
    const fetch = (request: Request) => server.fetch(request);
    const rawApp: TestApp = {
      server,
      application,
      publicBasePath: application.publicBasePath,
      fetch,
      database,
      connection: database.connection(),
      config,
      request: async (target: string, init?: RequestInit) =>
        fetch(
          new Request(
            target.startsWith('/') ? `${apiRoot}${target}` : target,
            init,
          ),
        ),
      close: async () => {
        try {
          await server.close();
        } finally {
          await config.dispose();
        }
      },
    };
    return stabilizeTestApp(rawApp, {
      dropDatabase: clone.drop,
      ...(options.schemaLockWaitMs === undefined
        ? {}
        : { schemaLockWaitMs: options.schemaLockWaitMs }),
    });
  })();
}

async function createCloneTestAppConfig(
  options: TemplateTestAppOptions,
  clone: CloneTemplateDatabaseResult,
): Promise<TestAppConfig> {
  const directory = await mkdtemp(path.join(tmpdir(), 'nocobase-test-app-'));
  try {
    const configPath = path.join(directory, 'config.json');
    const configValues = configValuesFor({
      config: recordOf(options.config),
      connectionName: 'main',
      connection: clone.connectionConfig,
      templates: false,
    });
    await writeFile(configPath, `${JSON.stringify(configValues, null, 2)}\n`);
    const connectionConfig = clone.connectionConfig;
    const testDatabases: TestAppConfig['testDatabases'] = {
      dialect: 'postgres',
      connections: ['main'],
      connectionConfig: (name = 'main') => {
        if (name !== 'main') {
          throw new Error(
            `Test database connection "${name}" is not provisioned.`,
          );
        }
        return connectionConfig;
      },
      open: async (): Promise<TestDatabase> => {
        const database = createDatabaseManager({
          default: 'main',
          connections: { main: connectionConfig },
        });
        try {
          const connection = database.connection('main');
          return {
            dialect: 'postgres',
            database,
            connection,
            capabilities: connection.capabilities,
            migrate: async () => undefined,
            seed: async () => undefined,
            reset: async () => undefined,
            destroy: async () => {
              try {
                await database.destroy();
              } finally {
                await clone.drop();
              }
            },
          };
        } catch (error) {
          await database.destroy().catch(() => undefined);
          throw error;
        }
      },
      drop: () => clone.drop(),
    };
    const owned = directory;
    return {
      path: configPath,
      directory: owned,
      testDatabases,
      dispose: async () => {
        try {
          await testDatabases.drop();
        } finally {
          await rm(owned, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(
      () => undefined,
    );
    throw error;
  }
}

function configValuesFor(options: {
  readonly config: Readonly<Record<string, unknown>>;
  readonly connectionName: string;
  readonly connection: AnyConnectionConfig;
  readonly templates: boolean;
}): Readonly<Record<string, unknown>> {
  const extra = recordOf(options.config);
  const extraDatabase = recordOf(extra.database);
  const extraConnections = recordOf(extraDatabase.connections);
  const extraConnection = recordOf(extraConnections[options.connectionName]);
  const {
    migrations: extraMigrations,
    seeds: extraSeeds,
    ...extraConnectionRest
  } = extraConnection;
  const autoRun = options.templates;
  const connection = {
    ...extraConnectionRest,
    ...serializableConnection(options.connection),
    migrations: { ...recordOf(extraMigrations), autoRun },
    seeds: { ...recordOf(extraSeeds), autoRun },
  };
  const database: Record<string, unknown> = {
    ...extraDatabase,
    connections: {
      ...extraConnections,
      [options.connectionName]: connection,
    },
  };
  if (extraDatabase.migrations !== undefined) {
    database.migrations = {
      ...recordOf(extraDatabase.migrations),
      autoRun,
    };
  }
  if (extraDatabase.seeds !== undefined) {
    database.seeds = { ...recordOf(extraDatabase.seeds), autoRun };
  }
  if (
    options.connectionName !== 'main' &&
    extraDatabase.default === undefined
  ) {
    database.default = options.connectionName;
  }
  const extraFoundation = recordOf(extra.foundation);
  const foundation = options.templates
    ? { ...extraFoundation, scanOnStart: false }
    : { scanOnStart: false, ...extraFoundation };
  return {
    ...extra,
    foundation,
    database,
  };
}

function templateIdentityFor(
  options: TemplateTestAppOptions,
): TemplateIdentity {
  const connections = [...(options.connections ?? ['main'])];
  const install = options.install !== false;
  const sourceConfig = recordOf(options.config);
  const serverEnv: Record<string, string | undefined> = {
    ...process.env,
    ...(options.server?.env ?? {}),
  };
  const seedConfig: Record<string, unknown> = {};

  const configUsers = recordOf(sourceConfig.users);
  const configInitialAdmin = recordOf(configUsers.initialAdmin);
  const initialAdmin = {
    ...configInitialAdmin,
    ...pickDefined({
      username: serverEnv.INITIAL_ADMIN_USERNAME,
      email: serverEnv.INITIAL_ADMIN_EMAIL,
      password: serverEnv.INITIAL_ADMIN_PASSWORD,
    }),
  };
  if (Object.keys(initialAdmin).length > 0) {
    seedConfig.users = { ...configUsers, initialAdmin };
  }

  const configApp = recordOf(sourceConfig.app);
  const envSampleData = parseEnvBoolean(serverEnv.APP_SAMPLE_DATA);
  const sampleData =
    envSampleData !== undefined
      ? envSampleData
      : typeof configApp.sampleData === 'boolean'
        ? configApp.sampleData
        : undefined;
  if (sampleData !== undefined) {
    seedConfig.app = { ...configApp, sampleData };
  }

  if (sourceConfig.database !== undefined) {
    seedConfig.database = sourceConfig.database;
  }
  if (sourceConfig.migrations !== undefined) {
    seedConfig.migrations = sourceConfig.migrations;
  }
  if (sourceConfig.seeds !== undefined) {
    seedConfig.seeds = sourceConfig.seeds;
  }

  const seedEnv: Record<string, string | undefined> = {};
  for (const key of [
    'INITIAL_ADMIN_USERNAME',
    'INITIAL_ADMIN_EMAIL',
    'INITIAL_ADMIN_PASSWORD',
    'APP_SAMPLE_DATA',
  ] as const) {
    if (serverEnv[key] !== undefined) seedEnv[key] = serverEnv[key];
  }
  return {
    connections,
    install,
    config: seedConfig,
    env: seedEnv,
  };
}

function normalizeIdentity(identity: TemplateIdentity): {
  readonly connections: readonly string[];
  readonly install: boolean;
  readonly config: Readonly<Record<string, unknown>>;
  readonly env: Readonly<Record<string, string | undefined>>;
} {
  const connections = [...(identity.connections ?? ['main'])];
  if (connections.length !== 1) {
    throw new Error('A template database needs exactly one connection.');
  }
  return {
    connections,
    install: identity.install !== false,
    config: recordOf(identity.config),
    env: recordOf(identity.env) as Readonly<Record<string, string | undefined>>,
  };
}

function templateDatabaseName(
  identity: ReturnType<typeof normalizeIdentity>,
  hostPrefix: string,
): string {
  const key = createHash('sha256')
    .update(stableStringify(identity))
    .digest('hex')
    .slice(0, 8);
  const name = `${hostPrefix}${process.pid}_${workerName()}_${TEMPLATE_PREFIX}_${key}`;
  if (name.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(`Template database name is too long: ${name}`);
  }
  return name;
}

let cloneCounter = 0;

function cloneDatabaseName(hostPrefix: string): string {
  cloneCounter += 1;
  const random = randomBytes(3).toString('hex');
  const name = `${hostPrefix}${process.pid}_${workerName()}_${cloneCounter}_${random}`;
  if (name.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(`Clone database name is too long: ${name}`);
  }
  return name;
}

function workerName(): string {
  return sanitize(
    process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? '0',
  );
}

function sanitize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/gu, '_');
}

const templates = new Map<string, Promise<string>>();

function getOrBuildTemplate(
  identity: TemplateIdentity,
  env: TestDatabaseEnvironment,
): Promise<string> {
  const normalized = normalizeIdentity(identity);
  const key = stableStringify(normalized);
  let pending = templates.get(key);
  if (!pending) {
    pending = buildTemplateDatabase(normalized, env);
    templates.set(key, pending);
    pending.catch(() => {
      if (templates.get(key) === pending) templates.delete(key);
    });
  }
  return pending;
}

const staleCleanups = new WeakMap<object, Promise<void>>();

function cleanupStaleOnce(env: TestDatabaseEnvironment): Promise<void> {
  const key = env as object;
  let pending = staleCleanups.get(key);
  if (!pending) {
    pending = removeStaleCloneDatabases(env);
    staleCleanups.set(key, pending);
  }
  return pending;
}

async function dropDatabaseWithRetry(
  env: TestDatabaseEnvironment,
  name: string,
  hostPrefix: string,
  adminOverride?: DatabaseStatementExecutor,
): Promise<void> {
  assertOwnedDatabaseName(name, hostPrefix);
  for (let attempt = 1; ; attempt += 1) {
    try {
      if (adminOverride) {
        await dropOwnedDatabase(adminOverride, name, hostPrefix);
      } else {
        await withAdmin(env, async (client) => {
          await dropOwnedDatabase(wrapClient(client), name, hostPrefix);
        });
      }
      return;
    } catch (error) {
      const code = errorCode(error);
      if (
        attempt >= MAX_DROP_ATTEMPTS ||
        code === undefined ||
        !RETRYABLE_DROP_CODES.has(code)
      ) {
        throw error;
      }
      const delay = 100 * 2 ** (attempt - 1);
      console.warn(
        `[template-db] drop database ${name} failed (${code}: ${errorMessage(error)}); no sessions are terminated; retry ${attempt}/${MAX_DROP_ATTEMPTS - 1} in ${delay}ms.`,
      );
      await sleep(delay);
    }
  }
}

async function withAdmin<T>(
  env: TestDatabaseEnvironment,
  run: (client: Knex) => Promise<T>,
): Promise<T> {
  const manager = createDatabaseManager({
    default: 'main',
    connections: { main: postgres(postgresTestConnection(env)) },
  });
  try {
    return await run(await manager.connection().client());
  } finally {
    await manager.destroy();
  }
}

function wrapClient(client: Knex): DatabaseStatementExecutor {
  return {
    raw: (sql, bindings) => client.raw(sql, bindings as never),
  };
}

async function waitForNoTemplateConnections(
  admin: DatabaseStatementExecutor,
  name: string,
): Promise<void> {
  const deadline = Date.now() + CONNECTION_WAIT_MS;
  for (;;) {
    const rows = rawRows(
      await admin.raw(
        'select pid, application_name, state from pg_stat_activity where datname = ?',
        [name],
      ),
    ) as readonly unknown[];
    if (rows.length === 0) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `Template database "${name}" still has ${rows.length} connection(s) after waiting ${CONNECTION_WAIT_MS}ms; no sessions were terminated.`,
      );
    }
    await sleep(CONNECTION_WAIT_POLL_MS);
  }
}

function databaseOfServer(
  server: Awaited<ReturnType<typeof createStandaloneServer>>,
) {
  return server.application.container.resolve(databaseManagerToken);
}

const TEST_TEMPLATE_CONFIG: Readonly<Record<string, unknown>> = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: TEST_AUTH_SECRET },
};

function serializableConnection(
  config: AnyConnectionConfig,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(config).filter(
      ([key, value]) => key !== 'databaseDriver' && typeof value !== 'function',
    ),
  );
}

function mergePlain(
  base: Readonly<Record<string, unknown>>,
  extra: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const existing = result[key];
    if (isPlainRecord(existing) && isPlainRecord(value)) {
      result[key] = mergePlain(existing, value);
    } else if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

function seedEnvironment(
  env: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {
    INITIAL_ADMIN_USERNAME: undefined,
    INITIAL_ADMIN_EMAIL: undefined,
    INITIAL_ADMIN_PASSWORD: undefined,
    APP_SAMPLE_DATA: undefined,
  };
  if (env) {
    for (const [key, value] of Object.entries(env)) {
      if (value !== undefined) result[key] = value;
    }
  }
  return result;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isPlainRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => value[key] !== undefined)
        .map((key) => [key, canonicalize(value[key])]),
    );
  }
  return value;
}

function recordOf(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {};
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pickDefined(
  value: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

function parseEnvBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return undefined;
}

function isRunning(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    return code === 'EPERM';
  }
}

function trimTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value;
}

function elapsedMs(startedAt: bigint): number {
  return Number((process.hrtime.bigint() - startedAt) / 1000n) / 1000;
}

function trace(event: Readonly<Record<string, unknown>>): void {
  if (!process.env[TRACE_ENV]) return;
  console.warn(`[template-db] ${JSON.stringify(event)}`);
}

function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined;
  const candidate = error as {
    readonly code?: unknown;
    readonly cause?: unknown;
    readonly errors?: unknown;
  };
  if (typeof candidate.code === 'string') return candidate.code;
  for (const nested of [
    candidate.cause,
    ...(Array.isArray(candidate.errors) ? candidate.errors : []),
  ]) {
    const code = errorCode(nested);
    if (code) return code;
  }
  return undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
