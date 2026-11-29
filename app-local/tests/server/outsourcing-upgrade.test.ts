// @vitest-environment node
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import type { DatabaseConnection } from '@nocobase/db';
import { expect, vi } from 'vitest';

import AuthzUpgradeR094Outsourcing, {
  neededGrants,
  TARGETS,
  upgradeR094Outsourcing,
  type R094OutsourceUpgradeServices,
} from '../../cli/authz/upgrade-r094-outsourcing.js';
import {
  outsourcingPermissionSets,
  persistOutsourcingGrants,
  RESOURCE,
} from '../../database/main/seeds/202611280035_seed_outsourcing_grants.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-094 第一片：新种子按「本条授权在不在」判幂等；升级命令只加不改、带 revision，
 * 声明对不上整条跳过，重跑不写、revision 不变。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const services = (
  app: { container: { resolve(token: typeof authorizationToken): AppAuthorization } },
): R094OutsourceUpgradeServices => ({ authorization: app.container.resolve(authorizationToken) });

type JsonGrant = { resource: { type: string; id: string }; actions: { action: string }[] };
const grantsOf = (set: { grants: unknown }): JsonGrant[] =>
  JSON.parse(JSON.stringify(set.grants)) as JsonGrant[];

async function stripOutsourceGrants(connection: DatabaseConnection, key: string): Promise<void> {
  const row = await connection.query
    .selectFrom('authorizationPermissionSets').select('grants')
    .where('key', '=', key).executeTakeFirstOrThrow();
  const stored = JSON.parse(String(row.grants)) as JsonGrant[];
  const next = stored.filter((grant) =>
    !(grant.resource.type === 'composite' && grant.resource.id === RESOURCE));
  await connection.query.updateTable('authorizationPermissionSets')
    .set({ grants: JSON.stringify(next) }).where('key', '=', key).execute();
}

test('R-094: 种子声明与升级命令一致，角色与动作逐项钉住', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  expect(outsourcingPermissionSets.map((set) => set.key)).toEqual([...TARGETS]);
  for (const target of TARGETS) {
    const set = await authz.permissionSets.get(target);
    expect(set, `seed 应当有 ${target}`).toBeDefined();
    const grants = grantsOf(set!);
    const wanted = neededGrants(target)[0]!;
    const found = grants.find((entry) =>
      entry.resource.type === wanted.resource.type && entry.resource.id === wanted.resource.id);
    expect(found, `${target} 缺少 ${wanted.resource.id}`).toBeDefined();
    for (const action of wanted.actions) {
      expect(found?.actions.map((entry) => entry.action)).toContain(action.action);
    }
  }
  expect(neededGrants('someone-else')).toEqual([]);
  // feeView 只给 finance：采购、计划、仓管、质量都不拿。
  expect(neededGrants('purchase')[0]?.actions.map((a) => a.action)).not.toContain('feeView');
  expect(neededGrants('planning')[0]?.actions.map((a) => a.action)).not.toContain('feeView');
  expect(AuthzUpgradeR094Outsourcing.description).toContain('feeView');
  expect(AuthzUpgradeR094Outsourcing.description).toContain('outsourcingOrders.view');
});

test('R-094: 新种子按本条授权判幂等，缺的补、有的跳过、整份授权被改过也只补本条', async () => {
  const makeQuery = (rows: ReadonlyMap<string, string>) => {
    const stored = new Map(rows);
    const writes: { key: string; grants: string }[] = [];
    const query = {
      selectFrom: () => ({
        select: () => ({
          where: (_c: string, _op: string, key: string) => ({
            executeTakeFirst: async () => {
              const value = stored.get(key);
              return value === undefined ? undefined : { key, grants: value };
            },
          }),
        }),
      }),
      updateTable: () => ({
        set: (value: { grants: string; updatedAt: Date }) => ({
          where: (_c: string, _op: string, key: string) => ({
            execute: async () => {
              writes.push({ key, grants: value.grants });
              stored.set(key, value.grants);
            },
          }),
        }),
      }),
    } as unknown as Parameters<typeof persistOutsourcingGrants>[0];
    return { query, writes, stored };
  };
  const otherGrant: JsonGrant = {
    resource: { type: 'collection', id: 'expenseClaims' },
    actions: [{ action: 'create' }],
  };
  const financeMissing = JSON.stringify([otherGrant]);
  const state = makeQuery(new Map([
    ['finance', financeMissing],
    ['planning', JSON.stringify([otherGrant, {
      resource: { type: 'composite', id: 'outsourcingOrders' },
      actions: [{ action: 'view' }],
    }])],
  ]));
  expect(await persistOutsourcingGrants(state.query)).toEqual({
    granted: ['planning', 'finance'],
    skipped: ['purchase', 'warehouse', 'quality_inspector'],
  });
  const financeGrants = JSON.parse(state.stored.get('finance') ?? '[]') as JsonGrant[];
  expect(financeGrants).toHaveLength(2);
  expect(financeGrants[0]).toEqual(otherGrant);
  expect(financeGrants[1]?.actions.map((a) => a.action)).toEqual(['view', 'feeView']);
  const planningGrants = JSON.parse(state.stored.get('planning') ?? '[]') as JsonGrant[];
  // 只补缺的 create/update/complete，不重写整份授权（原有 ×其他、已有 view 都原样在）。
  expect(planningGrants).toHaveLength(3);
  expect(planningGrants[2]?.actions.map((a) => a.action)).toEqual(['create', 'update', 'complete']);
  const before = state.writes.length;
  expect(await persistOutsourcingGrants(state.query)).toEqual({
    granted: [], skipped: [...TARGETS],
  });
  expect(state.writes, '重跑不写').toHaveLength(before);
  const absent = makeQuery(new Map());
  expect((await persistOutsourcingGrants(absent.query)).granted).toEqual([]);
  expect(absent.writes, '不建角色').toHaveLength(0);
});

test('R-094: 缺动作时只补，重跑不写且 revision 不变；声明对不上整条跳过', async ({
  app, connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  for (const target of TARGETS) await stripOutsourceGrants(connection, target);
  const beforeStaff = (await authz.permissionSets.list()).find((set) => set.key === 'staff');
  const beforeRevision = (await authz.permissionSets.get('warehouse'))?.revision;

  const report = await upgradeR094Outsourcing(services(app), { info: () => {} });
  expect(report.changed.sort()).toEqual([...TARGETS].sort());
  expect(report.unchanged).toEqual([]);
  expect(report.invalid).toEqual([]);
  expect(report.missing).toEqual([]);
  for (const target of TARGETS) {
    const grants = grantsOf((await authz.permissionSets.get(target))!);
    const wanted = neededGrants(target)[0]!;
    expect(grants.some((entry) =>
      entry.resource.id === wanted.resource.id &&
      wanted.actions.every((action) => entry.actions.some((have) => have.action === action.action)),
    ), `${target} 的委外动作没补上`).toBe(true);
  }
  expect((await authz.permissionSets.list()).find((set) => set.key === 'staff')).toEqual(beforeStaff);
  expect((await authz.permissionSets.get('warehouse'))?.revision).not.toBe(beforeRevision);

  const revision = (await authz.permissionSets.get('warehouse'))?.revision;
  const again = await upgradeR094Outsourcing(services(app), { info: () => {} });
  expect(again.unchanged.sort()).toEqual([...TARGETS].sort());
  expect(again.changed).toEqual([]);
  expect((await authz.permissionSets.get('warehouse'))?.revision).toBe(revision);

  await stripOutsourceGrants(connection, 'finance');
  const before = grantsOf((await authz.permissionSets.get('finance'))!);
  const financeRevision = (await authz.permissionSets.get('finance'))?.revision;
  const getAction = vi.spyOn(authz.compositeResources, 'getAction').mockReturnValue(undefined);
  try {
    const invalid = await upgradeR094Outsourcing(services(app), { info: () => {} });
    expect(invalid.invalid).toEqual([...TARGETS]);
    expect(invalid.changed).toEqual([]);
  } finally {
    getAction.mockRestore();
  }
  expect(grantsOf((await authz.permissionSets.get('finance'))!)).toEqual(before);
  expect((await authz.permissionSets.get('finance'))?.revision).toBe(financeRevision);
});
