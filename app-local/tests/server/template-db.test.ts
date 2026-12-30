// @vitest-environment node
import type { TestApp } from '@nocobase/app-testing/server';
import { createDatabaseManager, rawRows } from '@nocobase/db';
import { postgres } from '@nocobase/db-postgres';
import { postgresTestConnection } from '@nocobase/db-postgres/testing';
import { describe, expect, it, vi } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import { createTestApp } from '../helpers/test-app.js';
import {
  TEMPLATE_DB_SWITCH_ENV,
  dropOwnedDatabase,
  isOwnedDatabaseName,
  removeStaleCloneDatabases,
  templateDatabaseEnabled,
  templateDatabaseHostPrefix,
} from '../helpers/template-db.js';

vi.setConfig({ testTimeout: 120_000 });

const CONFIG = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-auth-secret-at-least-32-characters' },
};

interface StatementCall {
  readonly sql: string;
  readonly bindings: readonly unknown[];
}

function fakeExecutor(
  rows: readonly { readonly name: string; readonly datallowconn?: boolean }[],
  calls: StatementCall[] = [],
  drops: string[] = [],
): {
  readonly raw: (
    sql: string,
    bindings?: readonly unknown[],
  ) => Promise<{ readonly rows: readonly unknown[] }>;
  readonly calls: StatementCall[];
  readonly drops: string[];
} {
  return {
    calls,
    drops,
    raw: async (sql, bindings = []) => {
      calls.push({ sql, bindings: [...bindings] });
      if (/pg_database/iu.test(sql)) return { rows };
      if (/drop database/iu.test(sql)) {
        const name = bindings[0];
        if (typeof name === 'string') drops.push(name);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
}

describe('template database cleanup safety', () => {
  it('keeps template mode on by default and turns it off only with an explicit false value', () => {
    expect(TEMPLATE_DB_SWITCH_ENV).toBe('HS_TEST_TEMPLATE_DB');
    expect(templateDatabaseEnabled({})).toBe(true);
    for (const off of ['off', '0', 'false', 'no', ' OFF ']) {
      expect(
        templateDatabaseEnabled({ [TEMPLATE_DB_SWITCH_ENV]: off }),
        `${off} must disable template mode`,
      ).toBe(false);
    }
    expect(templateDatabaseEnabled({ [TEMPLATE_DB_SWITCH_ENV]: 'on' })).toBe(
      true,
    );
  });

  it('refuses a drop for every non-local name without executing any statement', async () => {
    const calls: StatementCall[] = [];
    const executor = fakeExecutor([], calls);
    const localPrefix = templateDatabaseHostPrefix();
    const otherHash = localPrefix === 'nbt_zzzzzzz_' ? 'yyyyyyy' : 'zzzzzzz';
    const originalTestDatabase =
      process.env.POSTGRES_DATABASE ?? 'hs_erp_test_s1';
    const forbidden = [
      'postgres',
      'template0',
      'hs_erp_test_s1',
      originalTestDatabase,
      `nbt_${otherHash}_1234_0_tmpl_deadbeef`,
      `nbt_${otherHash}_1234_0_1_abcdef`,
    ];
    for (const name of forbidden) {
      await expect(dropOwnedDatabase(executor, name)).rejects.toThrow(
        'Refusing database operation',
      );
    }
    expect(calls).toEqual([]);
  });

  it('stale cleanup touches no forbidden database and drops only local dead-pid names', async () => {
    const localPrefix = templateDatabaseHostPrefix();
    const otherHash = localPrefix === 'nbt_zzzzzzz_' ? 'yyyyyyy' : 'zzzzzzz';
    const forbidden = [
      'postgres',
      'template0',
      'hs_erp_test_s1',
      `nbt_${otherHash}_99999999_0_tmpl_deadbeef`,
    ];
    const deadTemplate = `${localPrefix}99999999_0_tmpl_abcdef12`;
    const deadClone = `${localPrefix}99999999_0_7_abcdef`;
    const liveTemplate = `${localPrefix}${process.pid}_0_tmpl_12345678`;
    const invalidPid = `${localPrefix}notapid_0_tmpl_12345678`;
    expect(isOwnedDatabaseName(deadTemplate, localPrefix)).toBe(true);
    const drops: string[] = [];
    const executor = fakeExecutor(
      [...forbidden, deadTemplate, deadClone, liveTemplate, invalidPid].map(
        (name) => ({ name, datallowconn: false }),
      ),
      [],
      drops,
    );
    await removeStaleCloneDatabases(
      {},
      {
        admin: executor,
        isProcessRunning: () => false,
      },
    );
    expect(drops).toEqual([deadTemplate, deadClone]);
  });

  it('stale cleanup does nothing when the server holds only forbidden names', async () => {
    const drops: string[] = [];
    const executor = fakeExecutor(
      [
        { name: 'postgres', datallowconn: true },
        { name: 'template0', datallowconn: false },
        { name: 'hs_erp_test_s1', datallowconn: true },
        {
          name: `nbt_${templateDatabaseHostPrefix() === 'nbt_zzzzzzz_' ? 'yyyyyyy' : 'zzzzzzz'}_99999999_0_tmpl_deadbeef`,
          datallowconn: false,
        },
      ],
      [],
      drops,
    );
    await removeStaleCloneDatabases(
      {},
      {
        admin: executor,
        isProcessRunning: () => false,
      },
    );
    expect(drops).toEqual([]);
  });
});

describe('template database clone isolation', () => {
  it('gives each test application a fresh seeded clone and drops it on close', async () => {
    const first = await createTestApp({
      createServer: createStandaloneServer,
      config: CONFIG,
      template: true,
    });
    const firstDatabase = await currentDatabase(first.connection);
    expect(
      isOwnedDatabaseName(firstDatabase, templateDatabaseHostPrefix()),
    ).toBe(true);
    expect(
      first.application.config.get(
        'database.connections.main.migrations.autoRun',
      ),
    ).toBe(false);
    expect(
      first.application.config.get('database.connections.main.seeds.autoRun'),
    ).toBe(false);
    try {
      await first.connection.query
        .insertInto('authorizationPermissionSets')
        .values({
          id: 'template-self-test-set',
          key: 'template-self-test-set',
          title: '{"key":"template-self-test-set"}',
          grants: '[]',
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .execute();
    } finally {
      await first.close();
    }

    const admin = createDatabaseManager({
      default: 'main',
      connections: { main: postgres(postgresTestConnection(process.env)) },
    });
    try {
      const client = await admin.connection().client();
      const cloneRows = rawRows(
        await client.raw(
          'select datname as name from pg_database where datname = ?',
          [firstDatabase],
        ),
      );
      expect(cloneRows, 'clone database must be gone after close').toEqual([]);

      const allTemplates = rawRows(
        await client.raw(
          'select datname as name, datallowconn from pg_database order by datname',
        ),
      ) as readonly { readonly name: string; readonly datallowconn: boolean }[];
      const templateRows = allTemplates.filter((row) =>
        row.name.startsWith(`${templateDatabaseHostPrefix()}${process.pid}_`),
      );
      expect(templateRows.length).toBeGreaterThan(0);
      for (const row of templateRows) {
        expect(row.datallowconn, `${row.name} must refuse connections`).toBe(
          false,
        );
        const activity = rawRows(
          await client.raw(
            'select count(*)::int as n from pg_stat_activity where datname = ?',
            [row.name],
          ),
        ) as readonly { readonly n: number }[];
        expect(activity[0]?.n, `${row.name} must have no sessions`).toBe(0);
      }
    } finally {
      await admin.destroy();
    }

    const second = await createTestApp({
      createServer: createStandaloneServer,
      config: CONFIG,
      template: true,
    });
    const secondDatabase = await currentDatabase(second.connection);
    expect(secondDatabase).not.toBe(firstDatabase);
    try {
      const custom = await second.connection.query
        .selectFrom('authorizationPermissionSets')
        .select('key')
        .where('key', '=', 'template-self-test-set')
        .execute();
      expect(custom, 'a new clone must not see the first app write').toEqual(
        [],
      );
      const root = await second.connection.query
        .selectFrom('authorizationPermissionSets')
        .select('key')
        .where('key', '=', 'root')
        .execute();
      expect(root.map((row) => row.key)).toEqual(['root']);
    } finally {
      await second.close();
    }
  });
});

async function currentDatabase(
  connection: TestApp['connection'],
): Promise<string> {
  const knex = await connection.client();
  const rows = rawRows(await knex.raw('select current_database() as name'));
  const name = (rows[0] as { readonly name?: unknown } | undefined)?.name;
  if (typeof name !== 'string') {
    throw new Error('current_database() returned no name');
  }
  return name;
}
